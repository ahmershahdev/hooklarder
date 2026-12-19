import { randomUUID } from 'node:crypto';
import { Binary, MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeliveryStore } from './deliveries.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB delivery outbox', () => {
  let client: MongoClient;
  let db: Db;
  let store: DeliveryStore;
  const eventId = randomUUID();
  const now = new Date('2026-01-01T00:00:00Z');

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
    db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    store = new DeliveryStore(db);
    await store.initialize();
  });

  beforeEach(async () => {
    await store.events.deleteMany({});
    await store.deliveries.deleteMany({});
    await store.events.insertOne({
      _id: eventId, source: 'example', body: new Binary(Buffer.from('{}')),
      rawHeaders: [], receivedAt: now,
    });
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  it('recovers stored events and creates one original delivery across scanners', async () => {
    await Promise.all([store.enqueueOriginals(), store.enqueueOriginals()]);
    expect(await store.pending()).toMatchObject([{ _id: eventId, eventId, status: 'queued' }]);
    await store.published(eventId, now);
    await store.enqueueOriginals();
    expect(await store.pending()).toEqual([]);
    expect(await store.deliveries.countDocuments()).toBe(1);
    expect((await store.events.findOne({ _id: eventId }))?.body.value()).toEqual(Buffer.from('{}'));
  });

  it('excludes competing workers and prevents stale leases from completing', async () => {
    await store.enqueueOriginals();
    const claims = await Promise.all([store.claim(eventId, now, 1000), store.claim(eventId, now, 1000)]);
    const first = claims.find((claim) => claim !== null)!;
    expect(claims.filter(Boolean)).toHaveLength(1);
    const second = await store.claim(eventId, new Date(now.getTime() + 1001), 1000);
    expect(second?.attempts).toBe(2);
    expect(await store.finish(first, { status: 'delivered' })).toBe(false);
    expect(await store.finish(second!, { status: 'delivered', statusCode: 200 })).toBe(true);
    expect(await store.claim(eventId, new Date(now.getTime() + 3000))).toBeNull();
  });

  it('enforces retry time and records dead-letter history', async () => {
    await store.enqueueOriginals();
    const first = (await store.claim(eventId, now))!;
    const next = new Date(now.getTime() + 1000);
    await store.finish(first, { status: 'retrying', statusCode: 503, nextAttemptAt: next }, now);
    expect(await store.claim(eventId, now)).toBeNull();
    const second = (await store.claim(eventId, next))!;
    await store.finish(second, { status: 'dead', error: 'Network error' }, next);
    expect(await store.deadLetters()).toMatchObject([{
      eventId, status: 'dead', attempts: 2,
      history: [{ number: 1, statusCode: 503 }, { number: 2, error: 'Network error' }],
    }]);
  });
  it('keeps an existing idempotent replay available after payload expiry', async () => {
    const id = await store.replay(eventId, 'previous-run');
    await store.events.updateOne({ _id: eventId }, { $set: { expiredAt: new Date() } });
    expect(await store.replay(eventId, 'previous-run')).toBe(id);
    expect(await store.replay(eventId, 'new-run')).toBeNull();
    expect(await store.deliveries.countDocuments()).toBe(1);
  });

  it('creates new replay deliveries without modifying the original event', async () => {
    const before = await store.events.findOne({ _id: eventId });
    await store.enqueueOriginals();
    const [one, two] = await Promise.all([store.replay(eventId, 'key'), store.replay(eventId, 'key')]);
    expect(one).toBe(two);
    expect(one).not.toBe(eventId);
    const another = await store.replay(eventId);
    expect(another).not.toBe(one);
    expect(await store.pending()).toHaveLength(3);
    expect(await store.events.findOne({ _id: eventId })).toEqual(before);
    expect(await store.replay(randomUUID())).toBeNull();
  });

  it('rejects a completion without a valid lease and returns retained payloads', async () => {
    await store.enqueueOriginals();
    const queued = (await store.deliveries.findOne({ _id: eventId }))!;
    expect(await store.finish(queued, { status: 'delivered' })).toBe(false);
    expect(await store.getEvent(eventId)).toMatchObject({ _id: eventId });
    expect(await store.getEvent(randomUUID())).toBeNull();
  });
});
