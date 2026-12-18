import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from '@nats-io/transport-node';
import { Binary, MongoClient } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import type { SourceConfig } from '../../packages/config/sources.js';
import { DeliveryStore } from '../../packages/storage/deliveries.js';
import { runCourier } from './queue.js';

const mongoUri = process.env.HOOKLARDER_TEST_MONGODB_URI;
const natsUrl = process.env.HOOKLARDER_TEST_NATS_URL;

describe.skipIf(!mongoUri || !natsUrl)('JetStream courier', () => {
  it('delivers a stored event through JetStream and retries with identical bytes and IDs', async () => {
    const client = new MongoClient(mongoUri!);
    const db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    const eventId = randomUUID();
    const body = Buffer.from([0xff, 0, 10]);
    const requests: { body: Buffer; eventId: string | string[] | undefined;
      deliveryId: string | string[] | undefined }[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      requests.push({
        body: Buffer.concat(chunks),
        eventId: request.headers['x-hooklarder-event-id'],
        deliveryId: request.headers['x-hooklarder-delivery-id'],
      });
      response.writeHead(requests.length === 1 ? 503 : 204).end();
    });
    const shutdown = new AbortController();
    const connection = await connect({ servers: natsUrl!, waitOnFirstConnect: true, maxReconnectAttempts: 3 });
    let run: Promise<void> | undefined;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No test server address');
      const sources = new Map<string, SourceConfig>([[
        'example', { provider: 'generic', secret: 'fixture',
          target: 'http://127.0.0.1:' + address.port, allowPrivate: true },
      ]]);
      await client.connect();
      const store = new DeliveryStore(db);
      await store.events.insertOne({
        _id: eventId, source: 'example', body: new Binary(body), rawHeaders: [], receivedAt: new Date(),
      });
      run = runCourier(connection, store, sources, shutdown.signal);
      await vi.waitFor(async () => {
        expect(await store.getDelivery(eventId)).toMatchObject({
          status: 'delivered', attempts: 2, history: [{ statusCode: 503 }, { statusCode: 204 }],
        });
      }, { timeout: 15_000, interval: 100 });
      expect(requests).toEqual([
        { body, eventId, deliveryId: eventId }, { body, eventId, deliveryId: eventId },
      ]);
    } finally {
      shutdown.abort();
      try {
        await run;
      } finally {
        await connection.close();
        await db.dropDatabase();
        await client.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  }, 25_000);
});
