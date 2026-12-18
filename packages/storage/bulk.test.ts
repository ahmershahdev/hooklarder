import { randomUUID } from 'node:crypto';
import { Binary, MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BulkStore } from './bulk.js';
import { DeliveryStore } from './deliveries.js';
import type { StoredEvent } from './events.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB bulk replay jobs', () => {
  let client: MongoClient;
  let db: Db;
  let bulk: BulkStore;
  let deliveries: DeliveryStore;

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
    db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    bulk = new BulkStore(db);
    deliveries = new DeliveryStore(db);
    await bulk.initialize();
    await deliveries.initialize();
  });

  beforeEach(async () => {
    await db.collection('events').deleteMany({});
    await deliveries.deliveries.deleteMany({});
    await db.collection('bulkReplays').deleteMany({});
    await db.collection<StoredEvent>('events').insertMany(['example', 'example', 'other'].map((source) => ({
      _id: randomUUID(), source, receivedAt: new Date(), rawHeaders: [], body: new Binary(Buffer.from('{}')),
    })));
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  it('previews a snapshot without scheduling and pauses and resumes at the configured rate', async () => {
    const preview = await bulk.preview({ source: 'example' }, 1);
    expect(preview).toMatchObject({ status: 'preview', total: 2, scheduled: 0, rate: 1 });
    expect(await deliveries.deliveries.countDocuments()).toBe(0);
    await bulk.transition(preview.id, 'preview', 'running');
    await Promise.all([bulk.tick(), bulk.tick()]);
    expect(await bulk.get(preview.id)).toMatchObject({ scheduled: 1, status: 'running' });
    await bulk.tick();
    expect(await deliveries.deliveries.countDocuments()).toBe(1);
    expect(await bulk.transition(preview.id, 'running', 'paused')).toMatchObject({ status: 'paused' });
    await bulk.tick(new Date(Date.now() + 2000));
    expect(await deliveries.deliveries.countDocuments()).toBe(1);
    await bulk.transition(preview.id, 'paused', 'running');
    await bulk.tick(new Date(Date.now() + 2000));
    expect(await bulk.get(preview.id)).toMatchObject({ scheduled: 2, status: 'completed' });
    expect(await deliveries.deliveries.countDocuments()).toBe(2);
  });

  it('creates idempotent independent runs and tracks exact delivery outcomes', async () => {
    const saved = await bulk.preview({ source: 'example' }, 1);
    const [first, second] = await Promise.all([bulk.runSaved(saved.id, 'task-1'), bulk.runSaved(saved.id, 'task-1')]);
    expect(first?.id).toBe(second?.id);
    expect(first?.id).not.toBe(saved.id);
    await bulk.tick();
    expect(await bulk.result(first!.id)).toMatchObject({ scheduled: 1, pending: 1 });
    const delivery = (await deliveries.deliveries.findOne({}))!;
    const claim = (await deliveries.claim(delivery._id, new Date()))!;
    await deliveries.finish(claim, { status: 'retrying', statusCode: 503, nextAttemptAt: new Date() });
    const retry = (await deliveries.claim(delivery._id, new Date()))!;
    await deliveries.finish(retry, { status: 'delivered', statusCode: 204 });
    await bulk.tick(new Date(Date.now() + 2000));
    const next = (await deliveries.deliveries.findOne({ _id: { $ne: delivery._id } }))!;
    const nextClaim = (await deliveries.claim(next._id, new Date()))!;
    await deliveries.finish(nextClaim, { status: 'dead', statusCode: 500 });
    expect(await bulk.result(first!.id)).toMatchObject({ status: 'completed', delivered: 1, dead: 1, pending: 0, handlerErrors: 2 });
    const rerun = await bulk.runSaved(saved.id, 'task-2');
    expect(rerun?.id).not.toBe(first?.id);
    expect(await bulk.get(saved.id)).toMatchObject({ status: 'preview', scheduled: 0 });
  });

  it('skips an event removed after preview and completes without changing stored events', async () => {
    const preview = await bulk.preview({ source: 'example' }, 1);
    await db.collection<StoredEvent>('events').deleteOne({ _id: preview.sample[0]! });
    await bulk.transition(preview.id, 'preview', 'running');
    await bulk.tick();
    await bulk.tick(new Date(Date.now() + 2000));
    expect(await bulk.get(preview.id)).toMatchObject({ scheduled: 1, skipped: 1, status: 'completed' });
  });
});
