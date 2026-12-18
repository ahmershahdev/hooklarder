import { createHash, timingSafeEqual } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { Request, RequestHandler } from 'express';

const windowMs = 60_000;

export function apiSecurity(token: string, requestsPerMinute = 120, viewerToken?: string): RequestHandler {
  if (!/^[a-zA-Z0-9_-]{32,256}$/.test(token)) {
    throw new Error('HOOKLARDER_API_TOKEN must contain 32 to 256 URL-safe characters');
  }
  if (viewerToken !== undefined && (!/^[a-zA-Z0-9_-]{32,256}$/.test(viewerToken) || viewerToken === token)) {
    throw new Error('HOOKLARDER_VIEWER_TOKEN must be a distinct URL-safe API token');
  }
  const digest = createHash('sha256').update(token).digest();
  const viewerDigest = viewerToken ? createHash('sha256').update(viewerToken).digest() : undefined;
  const counts = new Map<string, number>();
  let resetAt = Date.now() + windowMs;

  return (request, response, next) => {
    response.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });

    const now = Date.now();
    if (now >= resetAt) {
      counts.clear();
      resetAt = now + windowMs;
    }
    const address = request.socket.remoteAddress ?? 'unknown';
    const count = counts.get(address) ?? 0;
    if (count >= requestsPerMinute || (!counts.has(address) && counts.size >= 10_000)) {
      response.set('Retry-After', String(Math.ceil((resetAt - now) / 1000)));
      response.status(429).json({ message: 'Too many requests' });
      return;
    }
    counts.set(address, count + 1);

    const authorization = request.get('authorization');
    const match = authorization?.match(/^Bearer ([a-zA-Z0-9_-]{32,256})$/i);
    const supplied = match?.[1] ? createHash('sha256').update(match[1]).digest() : undefined;
    const operator = supplied && timingSafeEqual(digest, supplied);
    const viewer = supplied && viewerDigest && timingSafeEqual(viewerDigest, supplied);
    if (!operator && !viewer) {
      response.set('WWW-Authenticate', 'Bearer');
      response.status(401).json({ message: 'Authentication required' });
      return;
    }
    if (!operator && request.method !== 'GET' && request.method !== 'HEAD') {
      response.status(403).json({ message: 'Operator role required' });
      return;
    }
    response.setHeader('X-HookLarder-Role', operator ? 'operator' : 'viewer');
    next();
  };
}

export function parseEventId(value: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new BadRequestException('Invalid event identifier');
  }
  return value.toLowerCase();
}

export function assertNoBody(request: Request): void {
  if (request.headers['transfer-encoding'] || Number(request.headers['content-length'] ?? 0) !== 0) {
    throw new BadRequestException('This request does not accept a body');
  }
}
