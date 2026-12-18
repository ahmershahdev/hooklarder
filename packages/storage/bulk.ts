import { randomUUID } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { DeliveryStore } from './deliveries.js';
import { decodeCursor, EventSearch, type EventFilters } from './search.js';

export type BulkStatus = 'preview' | 'running' | 'paused' | 'completed';

interface BulkJob {
  _id: string;
  eventIds: string[];
  status: BulkStatus;
  rate: number;
  nextIndex: number;
  skipped: number;
  createdAt: Date;
  updatedAt: Date;
  nextAt: Date;
  leaseToken?: string;
  leaseUntil?: Date;
}

export interface BulkSummary {
  id: string;
  status: BulkStatus;
  rate: number;
  total: number;
  scheduled: number;
  skipped: number;
  sample: string[];
}

function summarize(job: BulkJob): BulkSummary {
  return {
    id: job._id, status: job.status, rate: job.rate, total: job.eventIds.length,
    scheduled: job.nextIndex - job.skipped, skipped: job.skipped, sample: job.eventIds.slice(0, 10),
  };
}

export class BulkStore {
  private readonly jobs: Collection<BulkJob>;
  private readonly search: EventSearch;
  private readonly deliveries: DeliveryStore;

  constructor(database: Db, key?: Buffer) {
    this.jobs = database.collection<BulkJob>('bulkReplays', {
      writeConcern: { w: 'majority', journal: true, wtimeoutMS: 5000 },
    });
    this.search = new EventSearch(database, key);
    this.deliveries = new DeliveryStore(database);
  }

  async initialize(): Promise<void> {
    await this.jobs.createIndex({ status: 1, nextAt: 1 });
  }

  async preview(filters: EventFilters, rate: number): Promise<BulkSummary> {
    if (!Number.isInteger(rate) || rate < 1 || rate > 10) throw new RangeError('Invalid replay rate');
    const eventIds: string[] = [];
    let query = filters;
    for (let page = 0; page < 20; page++) {
      const result = await this.search.list(query, 100);
      eventIds.push(...result.events.map((event) => event.id));
      if (eventIds.length > 500) throw new RangeError('Narrow filters to at most 500 events');
      if (!result.nextCursor) {
        const now = new Date();
        const job: BulkJob = { _id: randomUUID(), eventIds, status: 'preview', rate,
          nextIndex: 0, skipped: 0, createdAt: now, updatedAt: now, nextAt: now };
        await this.jobs.insertOne(job);
        return summarize(job);
      }
      query = { ...filters, cursor: decodeCursor(result.nextCursor) };
    }
    throw new RangeError('Narrow filters to preview fewer stored events');
  }

  async list(limit: number): Promise<BulkSummary[]> {
    return (await this.jobs.find().sort({ createdAt: -1 }).limit(limit).toArray()).map(summarize);
  }

  async get(id: string): Promise<BulkSummary | null> {
    const job = await this.jobs.findOne({ _id: id });
    return job ? summarize(job) : null;
  }

  async transition(id: string, from: BulkStatus, to: BulkStatus): Promise<BulkSummary | null> {
    const job = await this.jobs.findOne({ _id: id, status: from });
    if (!job) return null;
    const now = new Date();
    const status = to === 'running' && job.nextIndex >= job.eventIds.length ? 'completed' : to;
    const updated = await this.jobs.findOneAndUpdate({ _id: id, status: from }, {
      $set: { status, updatedAt: now },
    }, { returnDocument: 'after' });
    return updated ? summarize(updated) : null;
  }

  async tick(now = new Date()): Promise<void> {
    const job = await this.jobs.findOneAndUpdate({
      status: 'running', nextAt: { $lte: now },
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
    }, { $set: { leaseToken: randomUUID(), leaseUntil: new Date(now.getTime() + 60_000) } },
    { sort: { nextAt: 1 }, returnDocument: 'after' });
    if (!job?.leaseToken) return;
    const eventId = job.eventIds[job.nextIndex];
    if (!eventId) {
      await this.jobs.updateOne({ _id: job._id, leaseToken: job.leaseToken }, {
        $set: { status: 'completed', updatedAt: now }, $unset: { leaseToken: '', leaseUntil: '' },
      });
      return;
    }
    const deliveryId = await this.deliveries.replay(eventId, 'bulk-' + job._id + '-' + job.nextIndex);
    const completedAt = new Date();
    await this.jobs.updateOne({ _id: job._id, leaseToken: job.leaseToken }, {
      $inc: { nextIndex: 1, skipped: deliveryId ? 0 : 1 },
      $set: { updatedAt: completedAt, nextAt: new Date(completedAt.getTime() + 1000 / job.rate) },
      $unset: { leaseToken: '', leaseUntil: '' },
    });
    await this.jobs.updateOne({
      _id: job._id, nextIndex: { $gte: job.eventIds.length }, status: { $in: ['running', 'paused'] },
    }, { $set: { status: 'completed' } });
  }
}
