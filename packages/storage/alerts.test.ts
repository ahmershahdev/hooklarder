import { randomBytes, randomUUID } from 'node:crypto';
import { Binary, MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RetentionStore } from './retention.js';
import { PolicyStore } from './policies.js';
import { AlertStore } from './alerts.js';
import { BaselineStore } from './baselines.js';
import type { StoredEvent } from './events.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

describe.skipIf(!uri)('MongoDB schema alerts', () => {
  let client: MongoClient;
  let db: Db;
  let baselines: BaselineStore;
  let alerts: AlertStore;

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
    db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    baselines = new BaselineStore(db);
    alerts = new AlertStore(db);
    await baselines.initialize();
    await alerts.initialize();
  });

  beforeEach(async () => {
    for (const collection of ['events', 'schemaBaselines', 'schemaObservations', 'schemaInspections', 'sourcePolicies']) {
      await db.collection(collection).deleteMany({});
    }
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  async function observe(payload: unknown, time: number): Promise<StoredEvent> {
    const event: StoredEvent = {
      _id: randomUUID(), source: 'fixture', receivedAt: new Date(time),
      rawHeaders: ['x-github-event', 'push'], body: new Binary(Buffer.from(JSON.stringify(payload))),
    };
    await db.collection<StoredEvent>('events').insertOne(event);
    await baselines.observe(event);
    return event;
  }

  it('groups recurring changes and preserves the first event and its samples', async () => {
    const original = await observe({ id: 1, old: true }, 1);
    const changed = await observe({ id: '1', new: false }, 2);
    await observe({ id: '2', new: true }, 3);
    await Promise.all([alerts.scan(), alerts.scan()]);
    await alerts.scan();
    expect(await alerts.list()).toMatchObject([{
      count: 2, lastSeen: new Date(3), first: {
        _id: changed._id, baselineEventId: original._id, changeCount: 3, breaking: true,
        changes: [
          { path: ['id'], severity: 'breaking', beforeSample: { json: '1' }, afterSample: { json: '"1"' } },
          { path: ['new'], severity: 'compatible', beforeSample: { present: false }, afterSample: { json: 'false' } },
          { path: ['old'], severity: 'breaking', beforeSample: { json: 'true' }, afterSample: { present: false } },
        ],
      },
    }]);
  });

  it('encrypts samples at rest and decrypts the same alerts for readers', async () => {
    const encrypted = new AlertStore(db, randomBytes(32));
    await observe({ id: 1 }, 1);
    const changed = await observe({ id: 'fixture' }, 2);
    await encrypted.scan();
    const stored = await db.collection<{ _id: string; changes: unknown[]; encryptedChanges?: unknown }>('schemaInspections').findOne({ _id: changed._id });
    expect(stored?.changes).toEqual([]);
    expect(stored?.encryptedChanges).toBeDefined();
    expect(await encrypted.list()).toMatchObject([{
      first: { changes: [{ beforeSample: { json: '1' }, afterSample: { json: '"fixture"' } }] },
    }]);
  });

  it('masks existing alert samples immediately after a policy change', async () => {
    await observe({ id: 1 }, 1);
    await observe({ id: 'secret' }, 2);
    await alerts.scan();
    await new PolicyStore(db).sync(new Map([['fixture', {
      provider: 'generic', secret: 'fixture', redactFields: ['/id'],
    }]]));
    expect(await alerts.list()).toMatchObject([{ first: {
      changes: [{ beforeSample: { available: false }, afterSample: { available: false } }],
    } }]);
  });

  it('removes encrypted samples when referenced payloads expire', async () => {
    const encrypted = new AlertStore(db, randomBytes(32));
    await observe({ id: 1 }, 1);
    const changed = await observe({ id: 'secret' }, 86_400_001);
    await encrypted.scan();
    await new PolicyStore(db).sync(new Map([['fixture', {
      provider: 'generic', secret: 'fixture', retentionDays: 1,
    }]]));
    await new RetentionStore(db).prune(new Date(86_400_002));
    expect(await encrypted.list()).toMatchObject([{ first: {
      changes: [{ beforeSample: { available: false }, afterSample: { available: false } }],
    } }]);
    await encrypted.expireSamples();
    const record = await db.collection<{ _id: string; encryptedChanges?: unknown; samplesExpired?: boolean }>('schemaInspections')
      .findOne({ _id: changed._id });
    expect(record?.encryptedChanges).toBeUndefined();
    expect(record?.samplesExpired).toBe(true);
  });

  it('picks a newly observed type within heterogeneous array elements', async () => {
    await observe({ entries: [{ id: 1 }, { id: 2 }] }, 1);
    const changed = await observe({ entries: [{ id: 3 }, { id: '4' }] }, 2);
    await alerts.scan();
    expect(await alerts.list()).toMatchObject([{
      first: { _id: changed._id, changes: [
        { path: ['entries', null, 'id'], beforeSample: { json: '1' }, afterSample: { json: '"4"' } },
      ] },
    }]);
  });

  it('ignores omissions of previously optional fields or allowed types', async () => {
    await observe({ items: [{ id: 1, note: 'a' }, { id: null }] }, 1);
    await observe({ items: [{ id: 2 }] }, 2);
    await alerts.scan();
    expect(await alerts.list()).toEqual([]);
  });
});
