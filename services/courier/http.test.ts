import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Binary } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredEvent } from '../../packages/storage/events.js';
import { sendWebhook } from './http.js';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));

const lookupAll = vi.mocked(lookup as (host: string, options: { all: true }) => Promise<LookupAddress[]>);

const event: StoredEvent = {
  _id: 'event-id', source: 'example', receivedAt: new Date(),
  body: new Binary(Buffer.from([255, 0, 10])),
  rawHeaders: [
    'Content-Type', 'application/octet-stream', 'Host', 'original.example',
    'X-GitHub-Event', 'push', 'Content-Length', '999', 'Cookie', 'fixture',
    'Connection', 'X-Internal', 'X-Internal', 'fixture',
  ],
};

let server: ReturnType<typeof createServer> | undefined;

afterEach(async () => {
  vi.resetAllMocks();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

describe('webhook delivery', () => {
  it.each([undefined, 'file:///tmp/fixture', 'https://user:secret@example.test', 'https://example.test/#fragment'])('rejects an invalid destination before lookup', async (target) => {
    await expect(sendWebhook(target === undefined ? {} : { target }, event, 'id')).rejects.toThrow(/Destination is missing|Invalid destination URL/);
    expect(lookup).not.toHaveBeenCalled();
  });
  it('sends the original bytes and stable identifiers to an allowed handler', async () => {
    const requests: { body: Buffer; eventId: string | undefined; deliveryId: string | undefined;
      provider: string | undefined; cookie: string | undefined; internal: string | string[] | undefined }[] = [];
    server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push({
        body: Buffer.concat(chunks),
        eventId: request.headers['x-hooklarder-event-id'] as string | undefined,
        deliveryId: request.headers['x-hooklarder-delivery-id'] as string | undefined,
        provider: request.headers['x-github-event'] as string | undefined,
        cookie: request.headers.cookie,
        internal: request.headers['x-internal'],
      });
      response.writeHead(204).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test server');
    const target = 'http://127.0.0.1:' + address.port;
    expect(await sendWebhook({ target, allowPrivate: true }, event, 'delivery-id'))
      .toBe(204);
    expect(requests).toEqual([{
      body: Buffer.from([255, 0, 10]), eventId: 'event-id', deliveryId: 'delivery-id',
      provider: 'push', cookie: undefined, internal: undefined,
    }]);
  });

  it('does not follow redirects, even from an explicitly permitted handler', async () => {
    const paths: (string | undefined)[] = [];
    server = createServer((request, response) => {
      paths.push(request.url);
      response.writeHead(307, { Location: '/internal' }).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test server');
    const target = 'http://127.0.0.1:' + address.port + '/hook';
    expect(await sendWebhook({ target, allowPrivate: true }, event, 'id')).toBe(307);
    expect(paths).toEqual(['/hook']);
  });

  it('pins each request to the checked DNS result and rechecks changes before the next delivery', async () => {
    const hosts: (string | undefined)[] = [];
    server = createServer((request, response) => {
      hosts.push(request.headers.host);
      response.writeHead(204).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test server');
    lookupAll.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]).mockResolvedValueOnce([
      { address: '8.8.8.8', family: 4 }, { address: '169.254.169.254', family: 4 },
    ]);
    const target = 'http://handler.test:' + address.port;
    const source = { provider: 'github' as const, secret: 'fixture', target };
    expect(await sendWebhook({ ...source, allowPrivate: true }, event, 'id')).toBe(204);
    expect(hosts).toEqual(['handler.test:' + address.port]);
    expect(lookup).toHaveBeenCalledTimes(1);
    await expect(sendWebhook(source, event, 'id')).rejects.toThrow('Destination address is blocked');
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(hosts).toHaveLength(1);
  });

  it('rejects missing DNS results and bounds stalled resolution', async () => {
    const source = { provider: 'github' as const, secret: 'fixture', target: 'https://handler.test' };
    lookupAll.mockResolvedValueOnce([]);
    await expect(sendWebhook(source, event, 'id')).rejects.toThrow('Destination address is blocked');
    vi.useFakeTimers();
    try {
      lookupAll.mockReturnValueOnce(new Promise(() => {}));
      const assertion = expect(sendWebhook(source, event, 'id')).rejects.toThrow('Destination lookup timed out');
      await vi.advanceTimersByTimeAsync(5000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['127.0.0.1', '169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '168.63.129.16', '100.64.0.1', '0.0.0.0', '[fd00::1]', '[fe80::1]'])(
    'blocks private and metadata address %s by default', async (host) => {
      await expect(sendWebhook({ target: 'http://' + host }, event, 'id'))
        .rejects.toThrow('Destination address is blocked');
    },
  );
});
