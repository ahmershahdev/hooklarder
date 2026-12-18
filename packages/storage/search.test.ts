import { randomBytes, randomUUID } from 'node:crypto';
import { Binary, MongoClient, type Db } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptEvent } from './encryption.js';
import { PolicyStore } from './policies.js';
import { DeliveryStore } from './deliveries.js';
import type { StoredEvent } from './events.js';
import { decodeCursor, EventSearch, parsePointer } from './search.js';

const uri = process.env.HOOKLARDER_TEST_MONGODB_URI;

describe('search field paths', () => {
  it('decodes JSON pointer field names and rejects invalid escapes', () => {
    expect(parsePointer('/data/a~1b/~0x')).toEqual(['data', 'a/b', '~x']);
    expect(() => parsePointer('/data/~2')).toThrow();
  });
});

describe.skipIf(!uri)('MongoDB event search', () => {
  let client: MongoClient;
  let db: Db;
  let search: EventSearch;
  const first = randomUUID();

  beforeAll(async () => {
    client = new MongoClient(uri!);
    await client.connect();
    db = client.db('hooklarder_test_' + randomUUID().replaceAll('-', ''));
    const store = new DeliveryStore(db);
    await store.initialize();
    search = new EventSearch(db);
    const events: StoredEvent[] = [
      { _id: first, source: 'payments', receivedAt: new Date(3000),
        rawHeaders: [], body: new Binary(Buffer.from('{"type":"paid","payment":{"amount":42}}')) },
      { _id: randomUUID(), source: 'payments', receivedAt: new Date(2000),
        rawHeaders: [], body: new Binary(Buffer.from('{"type":"paid","payment":{"amount":43}}')) },
      { _id: randomUUID(), source: 'shop', receivedAt: new Date(1000),
        rawHeaders: [], body: new Binary(Buffer.from('{"type":"created"}')) },
    ];
    await store.events.insertMany(events);
    await store.enqueueOriginals();
    const delivery = (await store.claim(first, new Date()))!;
    await store.finish(delivery, { status: 'delivered', statusCode: 204 });
  });

  afterAll(async () => {
    await db?.dropDatabase();
    await client?.close();
  });

  it('combines source, type, time, delivery status and scalar payload filters', async () => {
    const result = await search.list({
      source: 'payments', eventType: 'paid', from: new Date(2500),
      to: new Date(3500), status: 'delivered', field: ['payment', 'amount'], value: 42,
    });
    expect(result.events).toMatchObject([{ id: first, status: 'delivered', attempts: 1 }]);
    expect((await search.list({ field: ['payment', 'amount'], value: '42' })).events).toEqual([]);
    expect((await search.list({ status: 'queued' })).events).toHaveLength(2);
  });

  it('prevents filtering by a currently redacted value', async () => {
    const policies = new PolicyStore(db);
    await policies.sync(new Map([['payments', { provider: 'generic', secret: 'fixture', redactFields: ['/payment'] }]]));
    expect((await search.list({ field: ['payment', 'amount'], value: 42 })).events).toEqual([]);
    await policies.sync(new Map([['payments', { provider: 'generic', secret: 'fixture' }]]));
    expect((await search.list({ field: ['payment', 'amount'], value: 42 })).events).toHaveLength(1);
  });

  it('returns redacted payload details and the delivery timeline without internal lease data', async () => {
    const policies = new PolicyStore(db);
    await policies.sync(new Map([['payments', {
      provider: 'generic', secret: 'fixture', redactFields: ['/payment/amount'],
    }]]));
    const detail = await search.detail(first);
    expect(detail).toMatchObject({
      id: first, eventType: 'paid', status: 'delivered',
      payload: { kind: 'json', value: { type: 'paid', payment: { amount: '[redacted]' } } },
      deliveries: [{ id: first, status: 'delivered', history: [{ statusCode: 204, number: 1 }] }],
    });
    expect(detail?.deliveries[0]).not.toHaveProperty('leaseToken');
    expect(await search.detail(randomUUID())).toBeNull();
    await policies.sync(new Map([['payments', { provider: 'generic', secret: 'fixture' }]]));
  });

  it('exports exact decrypted bytes with only forwardable headers for retained events', async () => {
    const key = randomBytes(32);
    const event: StoredEvent = {
      _id: randomUUID(), source: 'fixture', receivedAt: new Date(), body: new Binary(Buffer.from([255, 0, 10])),
      rawHeaders: ['Content-Type', 'application/octet-stream', 'Authorization', 'fixture', 'Cookie', 'fixture',
        'Connection', 'X-Internal', 'X-Internal', 'fixture'],
    };
    await db.collection<StoredEvent>('events').insertOne(encryptEvent(event, key));
    try {
      const exported = await new EventSearch(db, key).exportEvent(event._id);
      expect(exported).toMatchObject({ id: event._id, body: Buffer.from(event.body.value()).toString('base64'),
        rawHeaders: ['Content-Type', 'application/octet-stream'] });
    } finally {
      await db.collection<StoredEvent>('events').deleteOne({ _id: event._id });
    }
  });

  it('paginates deterministically without repeating events', async () => {
    const page = await search.list({}, 1);
    expect(page.events[0]?.id).toBe(first);
    const next = await search.list({ cursor: decodeCursor(page.nextCursor!) }, 2);
    expect(next.events).toHaveLength(2);
    expect(next.events.some((event) => event.id === first)).toBe(false);
  });
});
