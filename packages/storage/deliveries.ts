import { createHash, randomUUID } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { PolicyStore } from './policies.js';
import { payloadExpired } from './retention.js';
import type { StoredEvent } from './events.js';

export type DeliveryStatus = 'queued' | 'delivering' | 'retrying' | 'delivered' | 'dead';

export interface Attempt {
  number: number;
  completedAt: Date;
  statusCode?: number;
  error?: string;
}

export interface Delivery {
  _id: string;
  eventId: string;
  createdAt: Date;
  status: DeliveryStatus;
  attempts: number;
  history: Attempt[];
  publishedAt?: Date;
  leaseToken?: string;
  leaseUntil?: Date;
  nextAttemptAt?: Date;
}

export type Outcome = Omit<Attempt, 'number' | 'completedAt'> & {
  status: 'retrying' | 'delivered' | 'dead';
  nextAttemptAt?: Date;
};

export function replayDeliveryId(eventId: string, key: string): string {
  return 'replay-' + createHash('sha256').update(eventId).update(':').update(key).digest('hex');
}

export class DeliveryStore {
  readonly deliveries: Collection<Delivery>;
  readonly events: Collection<StoredEvent>;

  constructor(private readonly database: Db) {
    this.events = database.collection<StoredEvent>('events');
    this.deliveries = database.collection<Delivery>('deliveries', {
      writeConcern: { w: 'majority', journal: true, wtimeoutMS: 5000 },
    });
  }

  async initialize(): Promise<void> {
    await this.events.createIndex({ receivedAt: 1, _id: 1 });
    await this.deliveries.createIndex({ status: 1, publishedAt: 1, createdAt: 1 });
    await this.deliveries.createIndex({ eventId: 1, createdAt: -1 });
  }

  async enqueueOriginals(limit = 100): Promise<void> {
    const events = await this.events.aggregate<Pick<StoredEvent, '_id' | 'receivedAt'>>([
      { $match: { expiredAt: { $exists: false } } },
      { $sort: { receivedAt: 1, _id: 1 } },
      { $project: { _id: 1, receivedAt: 1 } },
      { $lookup: { from: 'deliveries', localField: '_id', foreignField: '_id', as: 'original' } },
      { $match: { 'original.0': { $exists: false } } },
      { $limit: limit },
    ]).toArray();

    for (const event of events) {
      await this.deliveries.updateOne({ _id: event._id }, {
        $setOnInsert: {
          eventId: event._id,
          createdAt: event.receivedAt,
          status: 'queued',
          attempts: 0,
          history: [],
        },
      }, { upsert: true });
    }
  }

  async replay(eventId: string, key?: string): Promise<string | null> {
    const id = key ? replayDeliveryId(eventId, key) : randomUUID();
    if (key && await this.deliveries.findOne({ _id: id, eventId }, { projection: { _id: 1 } })) return id;
    const event = await this.events.findOne({ _id: eventId, expiredAt: { $exists: false } },
      { projection: { source: 1, receivedAt: 1 } });
    if (!event || payloadExpired(event, await new PolicyStore(this.database).get(event.source))) return null;
    await this.deliveries.updateOne({ _id: id }, {
      $setOnInsert: {
        eventId,
        createdAt: new Date(),
        status: 'queued',
        attempts: 0,
        history: [],
      },
    }, { upsert: true });
    return id;
  }

  async pending(limit = 100): Promise<Delivery[]> {
    return this.deliveries.find({ status: 'queued', publishedAt: { $exists: false } })
      .sort({ createdAt: 1 }).limit(limit).toArray();
  }

  async published(id: string, now = new Date()): Promise<void> {
    await this.deliveries.updateOne({ _id: id, publishedAt: { $exists: false } }, {
      $set: { publishedAt: now },
    });
  }

  async claim(id: string, now: Date, leaseMs = 60_000): Promise<Delivery | null> {
    return this.deliveries.findOneAndUpdate({
      _id: id,
      $or: [
        { status: 'queued' },
        { status: 'retrying', nextAttemptAt: { $lte: now } },
        { status: 'delivering', leaseUntil: { $lte: now } },
      ],
    }, {
      $set: { status: 'delivering', leaseToken: randomUUID(), leaseUntil: new Date(now.getTime() + leaseMs) },
      $inc: { attempts: 1 },
    }, { returnDocument: 'after' });
  }

  async finish(delivery: Delivery, outcome: Outcome, now = new Date()): Promise<boolean> {
    if (!delivery.leaseToken) return false;
    const attempt: Attempt = { number: delivery.attempts, completedAt: now };
    if (outcome.statusCode !== undefined) attempt.statusCode = outcome.statusCode;
    if (outcome.error !== undefined) attempt.error = outcome.error;
    const result = await this.deliveries.updateOne({
      _id: delivery._id, status: 'delivering', leaseToken: delivery.leaseToken,
    }, {
      $set: { status: outcome.status, ...(outcome.nextAttemptAt ? { nextAttemptAt: outcome.nextAttemptAt } : {}) },
      $unset: { leaseToken: '', leaseUntil: '', ...(outcome.nextAttemptAt ? {} : { nextAttemptAt: '' }) },
      $push: { history: attempt },
    });
    return result.modifiedCount === 1;
  }

  async getDelivery(id: string): Promise<Delivery | null> {
    return this.deliveries.findOne({ _id: id });
  }

  async getEvent(id: string): Promise<StoredEvent | null> {
    const event = await this.events.findOne({ _id: id, expiredAt: { $exists: false } });
    return event && !payloadExpired(event, await new PolicyStore(this.database).get(event.source)) ? event : null;
  }

  async deadLetters(limit = 100): Promise<Delivery[]> {
    return this.deliveries.find({ status: 'dead' }).sort({ createdAt: -1 }).limit(limit).toArray();
  }
}
