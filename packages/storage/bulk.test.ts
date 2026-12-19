import { randomUUID } from 'node:crypto';
import { Binary, Collection, MongoClient, MongoServerError, type Db } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkStore } from './bulk.js';
import { DeliveryStore } from './deliveries.js';
import type { StoredEvent } from './events.js';
import { encodeCursor, EventSearch } from './search.js';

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
  afterEach(() => vi.restoreAllMocks());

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

  it('handles empty previews and missing jobs without scheduling deliveries', async () => {
    const missing = randomUUID();
    expect(await bulk.get(missing)).toBeNull();
    expect(await bulk.result(missing)).toBeNull();
    expect(await bulk.runSaved(missing, 'run')).toBeNull();
    expect(await bulk.transition(missing, 'preview', 'running')).toBeNull();
    const empty = await bulk.preview({ source: 'missing' }, 1);
    const run = await bulk.runSaved(empty.id, 'empty');
    expect(run).toMatchObject({ status: 'completed', total: 0 });
    expect(await bulk.transition(empty.id, 'preview', 'running')).toMatchObject({ status: 'completed' });
    expect(await bulk.list(10)).toHaveLength(2);
  });

  it('limits preview sizes and search pagination independently', async () => {
    await expect(bulk.preview({}, 0)).rejects.toThrow('Invalid replay rate');
    await db.collection<StoredEvent>('events').insertMany(Array.from({ length: 501 }, () => ({
      _id: randomUUID(), source: 'many', receivedAt: new Date(), rawHeaders: [], body: new Binary(Buffer.from('{}')),
    })));
    await expect(bulk.preview({ source: 'many' }, 10)).rejects.toThrow('at most 500');
    vi.spyOn(EventSearch.prototype, 'list').mockResolvedValue({ events: [], nextCursor: encodeCursor({ receivedAt: new Date(), id: randomUUID() }) });
    await expect(bulk.preview({}, 1)).rejects.toThrow('preview fewer stored events');
  });

  it('recovers a concurrent run insertion and propagates other database failures', async () => {
    const saved = await bulk.preview({ source: 'example' }, 1);
    const run = await bulk.runSaved(saved.id, 'run');
    const update = vi.spyOn(Collection.prototype, 'findOneAndUpdate');
    update.mockRejectedValueOnce(new MongoServerError({ message: 'duplicate', code: 11000 }));
    expect(await bulk.runSaved(saved.id, 'run')).toEqual(run);
    update.mockRejectedValueOnce(new MongoServerError({ message: 'unavailable', code: 91 }));
    await expect(bulk.runSaved(saved.id, 'other')).rejects.toThrow('unavailable');
    update.mockRejectedValueOnce(new Error('offline'));
    await expect(bulk.runSaved(saved.id, 'other')).rejects.toThrow('offline');
    update.mockResolvedValueOnce(null);
    await expect(bulk.runSaved(saved.id, 'other')).rejects.toThrow('Could not create replay run');
    update.mockResolvedValueOnce(null);
    expect(await bulk.transition(saved.id, 'preview', 'running')).toBeNull();
  });

  it('finishes a running job left at the end of its saved event list', async () => {
    const preview = await bulk.preview({ source: 'example' }, 1);
    await db.collection<{ _id: string; status: string; nextIndex: number; nextAt: Date }>('bulkReplays').updateOne({ _id: preview.id }, {
      $set: { status: 'running', nextIndex: preview.total, nextAt: new Date(0) },
    });
    await bulk.tick();
    expect(await bulk.get(preview.id)).toMatchObject({ status: 'completed' });
  });
});
