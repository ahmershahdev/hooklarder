import { randomBytes, randomUUID } from 'node:crypto';
import { Binary, MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoEventStore, type StoredEvent } from './events.js';
import { dedupKey } from './dedup.js';
import { DeliveryStore } from './deliveries.js';
import { PolicyStore } from './policies.js';
import { RetentionStore } from './retention.js';
import type { SourceConfig } from '../config/sources.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

describe.skipIf(!uri)('per-source payload retention', () => {
  let client: MongoClient;
  const database = 'hooklarder_test_' + randomUUID().replaceAll('-', '');

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
  });

  afterAll(async () => {
    await client?.db(database).dropDatabase();
    await client?.close();
  });

  it('erases expired bytes, preserves dedup identity and prevents replay', async () => {
    const db = client.db(database);
    const store = new MongoEventStore(client, database, randomBytes(32));
    const source = { provider: 'generic' as const, secret: 'fixture', retentionDays: 1 };
    await new PolicyStore(db).sync(new Map<string, SourceConfig>([['short', source], ['unlimited', { provider: 'generic', secret: 'fixture' }]]));
    const old: StoredEvent = {
      _id: randomUUID(), source: 'short', receivedAt: new Date('2025-01-01'),
      body: new Binary(Buffer.from('secret')), rawHeaders: ['x-token', 'secret'],
    };
    const fresh = { ...old, _id: randomUUID(), receivedAt: new Date('2025-01-03') };
    const unlimited = { ...old, _id: randomUUID(), source: 'unlimited' };
    await store.insert(old, dedupKey(old, source));
    await store.insert(fresh);
    await store.insert(unlimited);
    const retention = new RetentionStore(db);
    await Promise.all([retention.prune(new Date('2025-01-03')), retention.prune(new Date('2025-01-03'))]);
    const expired = await store.events.findOne({ _id: old._id });
    expect(expired?.body.value().byteLength).toBe(0);
    expect(expired?.rawHeaders).toEqual([]);
    expect(expired?.encryption).toBeUndefined();
    expect(expired?.expiredAt).toBeDefined();
    expect((await store.events.findOne({ _id: fresh._id }))?.encryption).toBeDefined();
    expect((await store.events.findOne({ _id: unlimited._id }))?.encryption).toBeDefined();
    expect(await new DeliveryStore(db).replay(old._id)).toBeNull();
    expect(await store.insert({ ...old, _id: randomUUID() }, dedupKey(old, source))).toEqual({ id: old._id, duplicate: true });
    await retention.prune(new Date('2025-01-03'));
    expect((await store.events.findOne({ _id: unlimited._id }))?.expiredAt).toBeUndefined();
  });
});
