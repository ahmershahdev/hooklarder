import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createWebServer, noncePlaceholder } from './server.js';

let directory: string;
let backend: Server;
let web: Server;
let url: string;
const calls: { path?: string; authorization?: string; version?: string }[] = [];
const publicOrigin = 'https://hooklarder.example.test';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  return 'http://127.0.0.1:' + address.port;
}

beforeEach(async () => {
  calls.length = 0;
  directory = await mkdtemp(join(tmpdir(), 'hooklarder-web-'));
  await mkdir(join(directory, 'assets'));
  await mkdir(join(directory, 'app'));
  await mkdir(join(directory, 'docs'));
  await writeFile(join(directory, 'app/index.html'), '<script nonce="' + noncePlaceholder + '"></script>');
  await writeFile(join(directory, 'index.html'), '<h1>HookLarder</h1>');
  await writeFile(join(directory, 'docs/index.html'), '<h1>Documentation</h1>');
  await writeFile(join(directory, '404.html'), '<h1>Lost your way?</h1>');
  await writeFile(join(directory, 'robots.txt'), 'Disallow: /app');
  await writeFile(join(directory, 'assets/app-fixture.js'), 'export {};');
  await writeFile(join(directory, 'assets/app-fixture.js.br'), brotliCompressSync('export {};'));
  await writeFile(join(directory, 'assets/app-fixture.js.gz'), gzipSync('export {};'));
  backend = createServer((request, response) => {
    calls.push({ ...(request.url ? { path: request.url } : {}),
      ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
      ...(request.headers['if-match'] ? { version: request.headers['if-match'] } : {}) });
    if (request.url === '/api/empty') response.writeHead(204).end();
    else response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  });
  web = createWebServer({ directory, apiOrigin: await listen(backend), publicOrigin, requestsPerMinute: 2 });
  url = await listen(web);
});

it('negotiates precompressed assets and keeps encoded variants out of public paths', async () => {
  const path = url + '/assets/app-fixture.js';
  const brotli = await fetch(path, { headers: { 'accept-encoding': 'br, gzip' } });
  expect(brotli.headers.get('content-encoding')).toBe('br');
  expect(brotli.headers.get('vary')).toBe('Accept-Encoding');
  expect(await brotli.text()).toBe('export {};');
  const gzip = await fetch(path, { headers: { 'accept-encoding': 'br;q=0, gzip;q=1' } });
  expect(gzip.headers.get('content-encoding')).toBe('gzip');
  expect(await gzip.text()).toBe('export {};');
  const identity = await fetch(path, { headers: { 'accept-encoding': 'identity' } });
  expect(identity.headers.get('content-encoding')).toBeNull();
  expect(await identity.text()).toBe('export {};');
  expect((await fetch(path, { headers: { 'accept-encoding': '*;q=0' } })).status).toBe(406);
  expect((await fetch(path + '.br')).status).toBe(404);
  expect((await fetch(url + '/app', { headers: { 'accept-encoding': 'br' } })).headers.get('content-encoding')).toBeNull();
});

it('returns a branded 404 with a nonindexable HTML response', async () => {
  const missing = await fetch(url + '/missing');
  expect(missing.status).toBe(404);
  expect(missing.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  expect(missing.headers.get('content-type')).toContain('text/html');
  expect(await missing.text()).toContain('Lost your way?');
});

afterEach(async () => {
  vi.useRealTimers();
  for (const server of [web, backend]) {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await rm(directory, { recursive: true, force: true });
});

it.each(['file:///tmp/fixture', 'https://example.test/path', 'https://user@example.test', 'https://example.test/?q=1'])('rejects an invalid origin', (invalid) => {
  expect(() => createWebServer({ directory, apiOrigin: invalid, publicOrigin })).toThrow('HTTP(S) origins');
});

it('serves a token-mode session with no caching and resets the shared rate window', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const session = await fetch(url + '/auth/session');
  expect(await session.json()).toEqual({ mode: 'token' });
  expect(session.headers.get('cache-control')).toBe('no-store');
  expect((await fetch(url + '/auth/unknown')).status).toBe(404);
  expect((await fetch(url + '/auth/session')).status).toBe(429);
  vi.setSystemTime(new Date(Date.now() + 60_001));
  expect((await fetch(url + '/auth/session', { method: 'POST', body: '{}' })).status).toBe(400);
  expect((await fetch(url + '/auth/session')).status).toBe(200);
});

it('rejects unsupported proxy methods and request bodies', async () => {
  expect((await fetch(url + '/api/events', { method: 'PUT' })).status).toBe(405);
  expect((await fetch(url + '/api/events', { method: 'POST', headers: { origin: publicOrigin }, body: 'fixture' })).status).toBe(400);
  expect(calls).toEqual([]);
});

it('finishes an upstream response without a body', async () => {
  const response = await fetch(url + '/api/empty');
  expect(response.status).toBe(204);
  expect(await response.text()).toBe('');
});

it('serves HEAD responses and reports unavailable resources without disclosing paths', async () => {
  const head = await fetch(url + '/', { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
  const missing = await fetch(url + '/unknown', { method: 'HEAD' });
  expect(missing.status).toBe(404);
  expect(await missing.text()).toBe('');
  expect((await fetch(url, { method: 'POST' })).status).toBe(405);
  expect((await fetch(url + '/favicon.svg')).status).toBe(404);
  await mkdir(join(directory, 'favicon.svg'));
  const broken = await fetch(url + '/favicon.svg');
  expect(broken.status).toBe(503);
  expect(await broken.json()).toEqual({ message: 'Resource unavailable' });
});

it('handles missing request metadata and destroys a response whose headers were already sent', async () => {
  const server = createWebServer({ directory, apiOrigin: 'http://127.0.0.1:1', publicOrigin: 'http://localhost' });
  const handle = server.listeners('request')[0] as (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  const mockResponse = () => ({ setHeader: vi.fn(), writeHead: vi.fn().mockReturnThis(), end: vi.fn(), destroy: vi.fn(), headersSent: false });
  const response = mockResponse();
  await handle({ method: 'GET', headers: {}, socket: {} } as IncomingMessage, response as unknown as ServerResponse);
  expect(response.writeHead).toHaveBeenCalledWith(200, expect.anything());
  expect(response.setHeader).not.toHaveBeenCalledWith('Strict-Transport-Security', expect.anything());
  const auth = mockResponse();
  await handle({ method: 'GET', url: '/auth/session', headers: {}, socket: {} } as IncomingMessage, auth as unknown as ServerResponse);
  expect(auth.writeHead).toHaveBeenCalledWith(200, expect.anything());
  const broken = { ...mockResponse(), headersSent: true };
  await handle({ method: 'GET', url: '/favicon.svg', headers: {}, socket: {} } as IncomingMessage, broken as unknown as ServerResponse);
  expect(broken.destroy).toHaveBeenCalledOnce();
});

it('uses unique response nonces and immutable caching only on hashed assets', async () => {
  const first = await fetch(url + '/app');
  const second = await fetch(url + '/app');
  const nonce = first.headers.get('content-security-policy')?.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  expect(await first.text()).toContain('nonce="' + nonce + '"');
  expect(second.headers.get('content-security-policy')).not.toBe(first.headers.get('content-security-policy'));
  expect(first.headers.get('cache-control')).toBe('no-store');
  expect(first.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  const landing = await fetch(url);
  expect(await landing.text()).toContain('HookLarder');
  expect(landing.headers.get('x-robots-tag')).toBeNull();
  expect((await fetch(url + '/docs/')).status).toBe(200);
  expect(await (await fetch(url + '/robots.txt')).text()).toContain('Disallow: /app');
  const asset = await fetch(url + '/assets/app-fixture.js');
  expect(asset.headers.get('cache-control')).toContain('immutable');
  expect((await fetch(url + '/assets/%2e%2e/package.json')).status).toBe(404);
});

it('proxies same-origin requests without caching, rejecting cross-origin changes and rate limiting', async () => {
  const path = '/api/events/id/replay';
  const rejected = await fetch(url + path, { method: 'POST', headers: { origin: 'https://other.example.test' } });
  expect(rejected.status).toBe(403);
  expect(calls).toEqual([]);
  const accepted = await fetch(url + path, { method: 'POST', headers: {
    origin: publicOrigin, authorization: 'Bearer fixture', 'if-match': '"3"',
  } });
  expect(accepted.status).toBe(200);
  expect(accepted.headers.get('cache-control')).toBe('no-store');
  expect(calls).toEqual([{ path, authorization: 'Bearer fixture', version: '"3"' }]);
  const limited = await fetch(url + '/api/events');
  expect(limited.status).toBe(429);
  expect(limited.headers.get('retry-after')).toBeTruthy();
});
