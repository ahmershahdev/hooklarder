import { randomUUID } from 'node:crypto';
import { Binary, MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaselineStore } from './baselines.js';
import type { StoredEvent } from './events.js';
import { inferShape } from '../schema/shape.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

function event(source: string, type: string, payload: unknown, receivedAt = new Date()): StoredEvent {
  return {
    _id: randomUUID(), source, receivedAt, rawHeaders: ['x-hooklarder-event-type', type],
    body: new Binary(Buffer.from(JSON.stringify(payload))),
  };
}

describe.skipIf(!uri)('MongoDB schema baselines', () => {
  let client: MongoClient;
  let db: Db;
  let store: BaselineStore;

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
    db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    store = new BaselineStore(db);
    await store.initialize();
  });

  beforeEach(async () => {
    await store.baselines.deleteMany({});
    await store.observations.deleteMany({});
    await db.collection('events').deleteMany({});
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  it('keeps separate baselines for sources and event types and records each event once', async () => {
    const events = [
      event('first', 'invoice.created', { id: 1 }),
      event('first', 'invoice.paid', { paid: true }),
      event('second', 'invoice.created', { ref: 'x' }),
    ];
    await db.collection<StoredEvent>('events').insertMany(events);
    await Promise.all([store.scan(), store.scan()]);
    await store.scan();
    expect(await store.baselines.countDocuments()).toBe(3);
    expect(await store.observations.countDocuments()).toBe(3);
    expect((await store.list()).find((baseline) => baseline.source === 'first' && baseline.eventType === 'invoice.paid'))
      .toMatchObject({ shape: inferShape({ paid: true }), version: 1 });
  });

  it('retains the approved shape until a version-checked approval', async () => {
    const original = event('source', 'payment', { id: 1 });
    const changed = event('source', 'payment', { id: '1' });
    await store.observe(original);
    await store.observe(changed);
    const baseline = (await store.list())[0]!;
    expect(baseline.eventId).toBe(original._id);
    expect((await store.history(baseline._id)).find((observation) => observation._id === changed._id)).toMatchObject({
      baselineVersion: 1, before: { eventId: original._id, shape: inferShape({ id: 1 }) },
    });
    expect(await store.approve(baseline._id, changed._id, 1)).toMatchObject({
      result: 'updated', baseline: { eventId: changed._id, version: 2, shape: inferShape({ id: '1' }) },
    });
    expect(await store.approve(baseline._id, original._id, 1)).toEqual({ result: 'conflict' });
  });

  it('resets safely without adopting observations received before the reset', async () => {
    const original = event('source', 'payment', { id: 1 });
    await store.observe(original);
    const baseline = (await store.list())[0]!;
    const resetAt = new Date();
    expect(await store.reset(baseline._id, 1, resetAt)).toMatchObject({ result: 'updated', baseline: { version: 2 } });
    await store.observe(event('source', 'payment', { old: true }, new Date(resetAt.getTime() - 1)));
    expect((await store.list())[0]?.shape).toBeUndefined();
    const fresh = event('source', 'payment', { new: true }, new Date(resetAt.getTime() + 1));
    await store.observe(fresh);
    expect((await store.list())[0]).toMatchObject({ version: 3, eventId: fresh._id, shape: inferShape({ new: true }) });
  });

  it('records non-JSON events as uninspectable without creating a baseline', async () => {
    const invalid = { ...event('source', 'payment', {}), body: new Binary(Buffer.from([255])) };
    await store.observe(invalid);
    expect(await store.observations.findOne({ _id: invalid._id })).toMatchObject({ status: 'uninspectable' });
    expect(await store.baselines.countDocuments()).toBe(0);
  });
});
