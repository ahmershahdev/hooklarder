import { randomUUID } from 'node:crypto';
import { Binary, Collection, MongoClient, type Db } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaselineStore, decodeObservation, getEventType } from './baselines.js';
import type { StoredEvent } from './events.js';
import { inferShape } from '../schema/shape.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

function event(source: string, type: string, payload: unknown, receivedAt = new Date()): StoredEvent {
  return {
    _id: randomUUID(), source, receivedAt, rawHeaders: ['x-hooklarder-event-type', type],
    body: new Binary(Buffer.from(JSON.stringify(payload))),
  };
}

it('decodes uninspectable observations and defaults invalid event types', () => {
  const record = { _id: 'fixture', source: 'source', eventType: 'webhook', receivedAt: new Date(), status: 'uninspectable' as const };
  expect(decodeObservation(record)).toEqual(record);
  expect(getEventType(event('source', 'invalid type!', {}), { type: 'invalid type!' })).toBe('webhook');
});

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
  afterEach(() => vi.restoreAllMocks());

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

  it('returns versioned summaries, details and precise missing-record responses', async () => {
    const original = event('source', 'payment', { id: 1 });
    await store.observe(original);
    const baseline = (await store.list())[0]!;
    expect(await store.getBaseline(baseline._id)).toEqual(baseline);
    expect(await store.getBaseline('missing')).toBeNull();
    expect(await store.getObservation(baseline._id, original._id)).toMatchObject({ shape: inferShape({ id: 1 }) });
    expect(await store.getObservation(baseline._id, 'missing')).toBeNull();
    expect((await store.summaries(10))[0]).not.toHaveProperty('shape');
    expect((await store.historySummaries(baseline._id, 10))[0]).not.toHaveProperty('before');
    expect(await store.approve(baseline._id, 'missing', 1)).toEqual({ result: 'not-found' });
    expect(await store.reset('missing', 1)).toEqual({ result: 'not-found' });
  });

  it('rejects oversized inferred shapes without storing a baseline', async () => {
    const payload = Object.fromEntries(Array.from({ length: 4096 }, (_, i) => [String(i).padStart(2048, 'x'), 0]));
    const large = event('source', 'payment', payload);
    await store.observe(large);
    expect(await store.observations.findOne({ _id: large._id })).toMatchObject({ status: 'uninspectable' });
    expect(await store.baselines.countDocuments()).toBe(0);
  });

  it('skips events removed between enumeration and observation', async () => {
    const original = event('source', 'payment', { id: 1 });
    await db.collection<StoredEvent>('events').insertOne(original);
    const find = vi.spyOn(Collection.prototype, 'findOne').mockResolvedValueOnce(null);
    await store.scan();
    expect(find).toHaveBeenCalled();
    find.mockRestore();
    expect(await store.observations.countDocuments()).toBe(0);
  });

  it('detects baseline creation and concurrent replacement failures', async () => {
    const original = event('source', 'payment', { id: 1 });
    const update = vi.spyOn(store.baselines, 'findOneAndUpdate');
    update.mockResolvedValueOnce(null);
    await expect(store.observe(original)).rejects.toThrow('Baseline creation failed');
    await store.observe(original);
    const baseline = (await store.list())[0]!;
    await store.reset(baseline._id, baseline.version, new Date(0));
    const current = (await store.baselines.findOne({ _id: baseline._id }))!;
    update.mockResolvedValueOnce(current).mockResolvedValueOnce(null);
    const fresh = event('source', 'payment', { id: 2 });
    await store.observe(fresh);
    expect(await store.observations.findOne({ _id: fresh._id })).toMatchObject({ status: 'observed' });
    update.mockResolvedValueOnce(current).mockResolvedValueOnce(null);
    vi.spyOn(store.baselines, 'findOne').mockResolvedValueOnce(null);
    await expect(store.observe(event('source', 'payment', { id: 3 }))).rejects.toThrow('Baseline unavailable');
  });
});
