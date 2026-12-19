import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '../../packages/config/api-client.js';
import { forwardEvents, type ForwardResult } from './forward.js';

const servers: Server[] = [];
async function listen(server: Server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture unavailable');
  return address.port;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('forwards selected original bytes with stable IDs and reports handler failures', async () => {
  const first = randomUUID();
  const second = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const bytes = Buffer.from([255, 0, 10, 123]);
  const apiPort = await listen(createServer((request, response) => {
    expect(request.headers.authorization).toBe('Bearer ' + token);
    response.setHeader('Content-Type', 'application/json');
    if (request.method === 'GET') {
      expect(request.url).toContain('source=fixture');
      response.end(JSON.stringify({ events: [{ id: first }, { id: second }] }));
    } else {
      const id = request.url!.split('/')[3];
      response.end(JSON.stringify({ id, source: 'fixture', receivedAt: new Date(), body: bytes.toString('base64'),
        rawHeaders: ['Content-Type', 'application/octet-stream', 'Cookie', 'fixture'] }));
    }
  }));
  const received: Buffer[] = [];
  const handlerPort = await listen(createServer(async (request, response) => {
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers['x-hooklarder-event-id']).toBe(received.length ? second : first);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    received.push(Buffer.concat(chunks));
    response.writeHead(received.length === 1 ? 204 : 503).end();
  }));
  const reports: ForwardResult[] = [];
  const summary = await forwardEvents(new ApiClient('http://127.0.0.1:' + apiPort, token), {
    port: handlerPort, path: '/hook', limit: 10, filters: new URLSearchParams({ source: 'fixture' }),
  }, (result) => reports.push(result));
  expect(received).toEqual([bytes, bytes]);
  expect(summary).toEqual({ delivered: 1, failed: 1 });
  expect(reports).toEqual([{ id: first, statusCode: 204 }, { id: second, statusCode: 503 }]);
});

it('rejects external forward targets before any network request', async () => {
  const client = new ApiClient('http://127.0.0.1:1', randomBytes(32).toString('base64url'));
  await expect(forwardEvents(client, { port: 3000, path: '//invalid.test', limit: 1, filters: new URLSearchParams() }, () => {}))
    .rejects.toThrow('Invalid local destination');
});

it.each([{ path: '/hook#fragment' }, { path: '/\\example.test' }, { limit: 0 }, { limit: 501 }])('rejects invalid forwarding options', async (options) => {
  const client = new ApiClient('http://127.0.0.1:1', randomBytes(32).toString('base64url'));
  const request = vi.spyOn(client, 'request');
  await expect(forwardEvents(client, { port: 3000, path: '/', limit: 1, filters: new URLSearchParams(), ...options }, () => {}))
    .rejects.toThrow(/Invalid local destination|Invalid event limit/);
  expect(request).not.toHaveBeenCalled();
});

it.each([{ id: 'different', body: 'e30=', rawHeaders: [] }, { id: 'fixture', body: 'invalid', rawHeaders: [] },
  { id: 'fixture', body: 'e30=', rawHeaders: ['broken'] }])('refuses invalid exported bytes and metadata', async (exported) => {
  const client = new ApiClient('http://127.0.0.1:1', randomBytes(32).toString('base64url'));
  vi.spyOn(client, 'request').mockResolvedValue({ ...exported, source: 'fixture', receivedAt: new Date() });
  const report = vi.fn();
  expect(await forwardEvents(client, { port: 80, path: '/', limit: 1, eventId: 'FIXTURE', filters: new URLSearchParams() }, report))
    .toEqual({ delivered: 0, failed: 1 });
  expect(report).toHaveBeenCalledWith({ id: 'fixture', error: expect.stringMatching(/Invalid event export|Invalid exported payload/) });
});

it('returns a continuation cursor at the limit and rejects repeated cursors', async () => {
  const client = new ApiClient('http://127.0.0.1:1', randomBytes(32).toString('base64url'));
  const request = vi.spyOn(client, 'request').mockResolvedValueOnce({ events: [{ id: 'fixture' }], nextCursor: 'next' })
    .mockRejectedValueOnce('unexpected');
  const report = vi.fn();
  expect(await forwardEvents(client, { port: 3000, path: '/', limit: 1, filters: new URLSearchParams() }, report))
    .toEqual({ delivered: 0, failed: 1, nextCursor: 'next' });
  expect(report).toHaveBeenCalledWith({ id: 'fixture', error: 'Forwarding failed' });
  request.mockResolvedValue({ events: [], nextCursor: 'next' });
  await expect(forwardEvents(client, { port: 3000, path: '/', limit: 1, filters: new URLSearchParams() }, report))
    .rejects.toThrow('repeated cursor');
});

it('bounds pagination to one hundred pages even if filtering returns no events', async () => {
  const client = new ApiClient('http://127.0.0.1:1', randomBytes(32).toString('base64url'));
  let pages = 0;
  const request = vi.spyOn(client, 'request').mockImplementation(async <T>() => ({ events: [], nextCursor: 'cursor-' + ++pages }) as T);
  const report = vi.fn();
  expect(await forwardEvents(client, { port: 3000, path: '/', limit: 1, filters: new URLSearchParams() }, report))
    .toEqual({ delivered: 0, failed: 0, nextCursor: 'cursor-100' });
  expect(request).toHaveBeenCalledTimes(100);
});
