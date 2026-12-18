import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { AuthGateway } from './auth.js';
import { pipeline } from 'node:stream/promises';
import { encodedAsset } from './encoding.js';

export const noncePlaceholder = '__HOOKLARDER_NONCE__';

interface WebOptions {
  directory: string;
  apiOrigin: string;
  publicOrigin: string;
  requestsPerMinute?: number;
  auth?: AuthGateway;
}

const types: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8', png: 'image/png', woff2: 'font/woff2',
};

function origin(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash) throw new Error('Web and API configuration must contain HTTP(S) origins');
  return url.origin;
}

function securityHeaders(response: ServerResponse, nonce: string) {
  response.setHeader('Content-Security-Policy', [
    "default-src 'none'", "script-src 'nonce-" + nonce + "' 'strict-dynamic'",
    "style-src 'self'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'",
    "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'self'",
  ].join('; '));
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

function fail(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify({ message }));
}

function proxyRateLimit(requestsPerMinute: number) {
  const counts = new Map<string, number>();
  let reset = Date.now() + 60_000;
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const now = Date.now();
    if (now >= reset) {
      counts.clear();
      reset = now + 60_000;
    }
    const ip = request.socket.remoteAddress ?? 'unknown';
    const count = counts.get(ip) ?? 0;
    if (count >= requestsPerMinute || (!counts.has(ip) && counts.size >= 10_000)) {
      response.setHeader('Retry-After', String(Math.ceil((reset - now) / 1000)));
      fail(response, 429, 'Too many requests');
      return false;
    }
    counts.set(ip, count + 1);
    return true;
  };
}

async function proxy(request: IncomingMessage, response: ServerResponse, path: string, apiOrigin: string, publicOrigin: string, authorization?: string) {
  if (request.method !== 'GET' && request.method !== 'POST') return fail(response, 405, 'Method not allowed');
  if (request.method === 'POST' && request.headers.origin !== publicOrigin) return fail(response, 403, 'Invalid request origin');
  if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0) !== 0) {
    return fail(response, 400, 'Request body is not supported');
  }
  const headers = new Headers();
  const credential = authorization ?? request.headers.authorization;
  if (typeof credential === 'string') headers.set('authorization', credential);
  for (const name of ['idempotency-key', 'if-match']) {
    const value = request.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
  const result = await fetch(new URL(path, apiOrigin), {
    method: request.method, headers, redirect: 'manual', signal,
  });
  for (const name of ['content-type', 'retry-after', 'www-authenticate', 'x-hooklarder-role']) {
    const value = result.headers.get(name);
    if (value) response.setHeader(name, value);
  }
  response.writeHead(result.status);
  if (result.body) await pipeline(result.body, response, { signal });
  else response.end();
}

function route(path: string): string | undefined {
  if (path === '/') return 'index.html';
  if (path === '/app' || path === '/app/') return 'app/index.html';
  if (path === '/docs' || path === '/docs/') return 'docs/index.html';
  if (['/favicon.svg', '/robots.txt', '/sitemap.xml', '/llms.txt', '/llms-full.txt', '/geist-license.txt', '/og-image.png'].includes(path)) {
    return path.slice(1);
  }
  if (/^\/assets\/[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]+\.(js|css|svg|png|woff2)$/.test(path)) return path.slice(1);
  return undefined;
}

export function createWebServer(options: WebOptions) {
  const apiOrigin = origin(options.apiOrigin);
  const publicOrigin = origin(options.publicOrigin);
  const rateLimit = proxyRateLimit(options.requestsPerMinute ?? 120);
  return createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, async (request, response) => {
    const nonce = randomBytes(18).toString('base64');
    securityHeaders(response, nonce);
    if (publicOrigin.startsWith('https:')) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const url = new URL(request.url ?? '/', publicOrigin);
      if (url.pathname.startsWith('/auth/')) {
        response.setHeader('X-Robots-Tag', 'noindex, nofollow');
        if (!rateLimit(request, response)) return;
        if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0) !== 0) {
          return fail(response, 400, 'Request body is not supported');
        }
        if (options.auth) await options.auth.handle(request, response, url);
        else if (request.method === 'GET' && url.pathname === '/auth/session') {
          response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end('{"mode":"token"}');
        } else fail(response, 404, 'Authentication endpoint not found');
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        response.setHeader('X-Robots-Tag', 'noindex, nofollow');
        if (!rateLimit(request, response)) return;
        const access = options.auth?.authorize(request);
        if (access && 'status' in access) return fail(response, access.status, access.message);
        await proxy(request, response, url.pathname + url.search, apiOrigin, publicOrigin, access?.authorization);
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return fail(response, 405, 'Method not allowed');
      const filename = route(url.pathname);
      if (!filename) {
        const body = (await readFile(join(options.directory, '404.html'), 'utf8')).replaceAll(noncePlaceholder, nonce);
        response.setHeader('X-Robots-Tag', 'noindex, nofollow');
        response.writeHead(404, { 'Content-Type': types.html }).end(request.method === 'HEAD' ? undefined : body);
        return;
      }
      const extension = filename.split('.').at(-1)!;
      const path = join(options.directory, filename);
      const compressible = filename.startsWith('assets/') && ['js', 'css'].includes(extension);
      let body: Buffer;
      if (compressible) {
        response.setHeader('Vary', 'Accept-Encoding');
        const asset = await encodedAsset(path, request.headers['accept-encoding']);
        if (!asset) return fail(response, 406, 'No acceptable content encoding');
        body = asset.body;
        if (asset.encoding !== 'identity') response.setHeader('Content-Encoding', asset.encoding);
      } else body = await readFile(path);
      if (extension === 'html') {
        body = Buffer.from(body.toString('utf8').replaceAll(noncePlaceholder, nonce));
        if (filename === 'app/index.html') response.setHeader('X-Robots-Tag', 'noindex, nofollow');
      } else {
        response.setHeader('Cache-Control', filename.startsWith('assets/')
          ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
      }
      response.writeHead(200, { 'Content-Type': types[extension]!, 'Content-Length': body.length });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (response.headersSent) response.destroy();
      else fail(response, (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 503, 'Resource unavailable');
    }
  });
}
