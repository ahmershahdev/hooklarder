import { createServer } from 'node:http';
import { once } from 'node:events';
import { Binary } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import type { StoredEvent } from '../../packages/storage/events.js';
import { sendWebhook } from './http.js';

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
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

describe('webhook delivery', () => {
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
    expect(await sendWebhook({ provider: 'github', secret: 'fixture', target, allowPrivate: true }, event, 'delivery-id'))
      .toBe(204);
    expect(requests).toEqual([{
      body: Buffer.from([255, 0, 10]), eventId: 'event-id', deliveryId: 'delivery-id',
      provider: 'push', cookie: undefined, internal: undefined,
    }]);
  });

  it.each(['127.0.0.1', '169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '168.63.129.16'])(
    'blocks private and metadata address %s by default', async (host) => {
      await expect(sendWebhook({ provider: 'github', secret: 'fixture', target: 'http://' + host }, event, 'id'))
        .rejects.toThrow('Destination address is blocked');
    },
  );
});
