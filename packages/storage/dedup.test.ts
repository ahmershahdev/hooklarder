import { randomBytes, randomUUID } from 'node:crypto';
import { Binary, MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readEventBody } from './encryption.js';
import { dedupKey } from './dedup.js';
import { MongoEventStore, type StoredEvent } from './events.js';
import type { SourceConfig } from '../config/sources.js';

const source: SourceConfig = { provider: 'github', secret: 'fixture' };
const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

function event(body: string, id?: string): StoredEvent {
  return {
    _id: randomUUID(), source: 'github', receivedAt: new Date(),
    body: new Binary(Buffer.from(body)), rawHeaders: id ? ['x-github-delivery', id] : [],
  };
}

it('prefers a provider identifier and falls back to an exact byte hash', () => {
  expect(dedupKey(event('{}', 'fixture'), source).hash).toBe(dedupKey(event('{ }', 'fixture'), source).hash);
  expect(dedupKey(event('{}'), source).hash).not.toBe(dedupKey(event('{ }'), source).hash);
  expect(dedupKey(event('{}'), source).reason).toBe('body-hash');
});

it.each([
  ['generic', ['x-hooklarder-provider-event-id', 'fixture']],
  ['shopify', ['x-shopify-event-id', 'fixture']],
  ['shopify', ['x-shopify-webhook-id', 'fixture']],
  ['standard', ['webhook-id', 'fixture']],
] as const)('uses the %s provider identifier', (provider, rawHeaders) => {
  expect(dedupKey({ ...event('{}'), rawHeaders: [...rawHeaders] }, { provider, secret: 'fixture' }).reason)
    .toBe('provider-id');
});

it.each(['{}', 'null', '{"id":42}', 'invalid'])('uses the body hash when Stripe lacks a valid identifier', (body) => {
  expect(dedupKey(event(body), { provider: 'stripe', secret: 'fixture' }).reason).toBe('body-hash');
});

it('uses the Stripe payload identifier and falls back for unconfigured providers and malformed identifiers', () => {
  expect(dedupKey(event('{"id":"evt_fixture"}'), { provider: 'stripe', secret: 'fixture' }).reason).toBe('provider-id');
  expect(dedupKey(event('{}')).reason).toBe('body-hash');
  expect(dedupKey(event('{}', 'invalid id'), source).reason).toBe('body-hash');
  expect(dedupKey(event('{}', 'x'.repeat(257)), source).reason).toBe('body-hash');
});

describe.skipIf(!uri)('MongoDB duplicate detection', () => {
  let client: MongoClient;
  let db: Db;
  let store: MongoEventStore;

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
    db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    store = new MongoEventStore(client, db.databaseName);
  });

  beforeEach(async () => {
    for (const name of ['events', 'eventKeys', 'duplicates', 'storageMigrations']) await db.collection(name).deleteMany({});
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  it('stores one immutable event across simultaneous provider retries', async () => {
    const first = event('{}', 'fixture');
    const second = event('{ }', 'fixture');
    const results = await Promise.all([store.insert(first, dedupKey(first, source)), store.insert(second, dedupKey(second, source))]);
    expect(results.map((result) => result?.id)).toEqual([results[0]?.id, results[0]?.id]);
    expect(results.filter((result) => result?.duplicate)).toHaveLength(1);
    expect(await store.events.countDocuments()).toBe(1);
    expect(await store.listDuplicates()).toMatchObject([{ eventId: results[0]?.id, reason: 'provider-id' }]);
  });

  it('stores ciphertext using the reserved identifier and returns the original body', async () => {
    const key = randomBytes(32);
    const encrypted = new MongoEventStore(client, db.databaseName, key);
    const first = event('{"secret":"fixture"}', 'encrypted');
    const retry = event('{ }', 'encrypted');
    const results = await Promise.all([
      encrypted.insert(first, dedupKey(first, source)), encrypted.insert(retry, dedupKey(retry, source)),
    ]);
    const stored = await encrypted.events.findOne({ _id: results[0]!.id });
    expect(stored?.encryption).toBeDefined();
    expect(readEventBody(stored!, key)).toEqual(Buffer.from(results[0]?.duplicate ? '{ }' : '{"secret":"fixture"}'));
    expect(stored?.body.value()).not.toEqual(first.body.value());
    expect(await encrypted.events.countDocuments()).toBe(1);
  });

  it('migrates historical plaintext bytes without changing the event identity', async () => {
    const original = event('{"secret":"historic"}', 'historic');
    await store.insert(original);
    const key = randomBytes(32);
    const encrypted = new MongoEventStore(client, db.databaseName, key);
    await encrypted.initializeDedup(new Map([['github', source]]));
    const migrated = await encrypted.events.findOne({ _id: original._id });
    expect(migrated?.encryption).toBeDefined();
    expect(readEventBody(migrated!, key)).toEqual(Buffer.from(original.body.value()));
    expect(await encrypted.insert(original, dedupKey(original, source))).toEqual({ id: original._id, duplicate: true });
  });

  it('discovers identifiers for events stored before duplicate detection was added', async () => {
    const original = event('{}', 'historic');
    await store.insert(original);
    await store.initializeDedup(new Map([['github', source]]));
    const retry = event('{ }', 'historic');
    expect(await store.insert(retry, dedupKey(retry, source))).toEqual({ id: original._id, duplicate: true });
    expect(await store.events.findOne({ _id: original._id })).toEqual(original);
  });
});
