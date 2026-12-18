import { createHash } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { inferShape, type Shape } from '../../packages/schema/shape.js';
import { parseEventBody, type StoredEvent } from './events.js';

export interface Baseline {
  _id: string;
  source: string;
  eventType: string;
  version: number;
  updatedAt: Date;
  eventId?: string;
  shape?: Shape;
}

export interface Observation {
  _id: string;
  source: string;
  eventType: string;
  receivedAt: Date;
  status: 'observed' | 'uninspectable';
  baselineId?: string;
  baselineVersion?: number;
  shape?: Shape;
  before?: { eventId: string; shape: Shape };
}

type BaselineRecord = Omit<Baseline, 'shape'> & { shape?: string };
export type ObservationRecord = Omit<Observation, 'shape' | 'before'> & {
  shape?: string;
  before?: { eventId: string; shape: string };
};

function decodeBaseline(record: BaselineRecord): Baseline {
  const { shape, ...baseline } = record;
  return { ...baseline, ...(shape ? { shape: JSON.parse(shape) as Shape } : {}) };
}

export function decodeObservation(record: ObservationRecord): Observation {
  const { shape, before, ...observation } = record;
  return {
    ...observation,
    ...(shape ? { shape: JSON.parse(shape) as Shape } : {}),
    ...(before ? { before: { eventId: before.eventId, shape: JSON.parse(before.shape) as Shape } } : {}),
  };
}

export type BaselineSummary = Omit<Baseline, 'shape'>;
export type ObservationSummary = Omit<Observation, 'shape' | 'before'>;

export type BaselineUpdate =
  | { result: 'updated'; baseline: Baseline }
  | { result: 'not-found' | 'conflict' };

const writeConcern = { w: 'majority' as const, journal: true, wtimeoutMS: 5000 };

function validEventType(value: unknown): value is string {
  return typeof value === 'string' && /^[\p{L}\p{N}_.:/-]{1,128}$/u.test(value);
}

export function getEventType(event: StoredEvent, payload: unknown): string {
  for (const header of ['x-github-event', 'x-shopify-topic', 'x-hooklarder-event-type']) {
    for (let index = 0; index < event.rawHeaders.length; index += 2) {
      const value = event.rawHeaders[index + 1];
      if (event.rawHeaders[index]?.toLowerCase() === header && validEventType(value)) return value;
    }
  }
  if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'type')) {
    const value = (payload as Record<string, unknown>).type;
    if (validEventType(value)) return value;
  }
  return 'webhook';
}

export class BaselineStore {
  readonly baselines: Collection<BaselineRecord>;
  readonly observations: Collection<ObservationRecord>;
  private readonly events: Collection<StoredEvent>;

  constructor(database: Db, private readonly key?: Buffer) {
    this.baselines = database.collection<BaselineRecord>('schemaBaselines', { writeConcern });
    this.observations = database.collection<ObservationRecord>('schemaObservations', { writeConcern });
    this.events = database.collection<StoredEvent>('events');
  }

  async initialize(): Promise<void> {
    await this.events.createIndex({ receivedAt: 1, _id: 1 });
    await this.baselines.createIndex({ source: 1, eventType: 1 }, { unique: true });
    await this.observations.createIndex({ baselineId: 1, receivedAt: -1 });
  }

  async scan(limit = 20): Promise<void> {
    const events = await this.events.aggregate<Pick<StoredEvent, '_id'>>([
      { $match: { expiredAt: { $exists: false } } },
      { $sort: { receivedAt: 1, _id: 1 } },
      { $project: { _id: 1 } },
      { $lookup: { from: 'schemaObservations', localField: '_id', foreignField: '_id', as: 'observations',
        pipeline: [{ $project: { _id: 1 } }] } },
      { $match: { 'observations.0': { $exists: false } } },
      { $limit: limit },
    ]).toArray();
    for (const { _id } of events) {
      const event = await this.events.findOne({ _id });
      if (event) await this.observe(event);
    }
  }

  async observe(event: StoredEvent): Promise<void> {
    if (await this.observations.findOne({ _id: event._id }, { projection: { _id: 1 } })) return;
    let payload: unknown;
    let shape: string;
    try {
      payload = parseEventBody(event, this.key);
      shape = JSON.stringify(inferShape(payload));
      if (Buffer.byteLength(shape) > 6 * 1024 * 1024) throw new RangeError('Shape exceeds storage limit');
    } catch {
      await this.observations.updateOne({ _id: event._id }, { $setOnInsert: {
        source: event.source, eventType: getEventType(event, undefined), receivedAt: event.receivedAt,
        status: 'uninspectable',
      } }, { upsert: true });
      return;
    }
    const type = getEventType(event, payload);
    const baselineId = createHash('sha256').update(JSON.stringify([event.source, type])).digest('hex');
    const baseline = await this.ensureBaseline(baselineId, event, type, shape);
    const before = baseline.shape && baseline.eventId ? { eventId: baseline.eventId, shape: baseline.shape } : undefined;
    await this.observations.updateOne({ _id: event._id }, { $setOnInsert: {
      source: event.source, eventType: type, receivedAt: event.receivedAt, status: 'observed',
      baselineId, baselineVersion: baseline.version, shape, ...(before ? { before } : {}),
    } }, { upsert: true });
  }

  private async ensureBaseline(id: string, event: StoredEvent, type: string, shape: string): Promise<BaselineRecord> {
    const baseline = await this.baselines.findOneAndUpdate({ _id: id }, { $setOnInsert: {
      source: event.source, eventType: type, version: 1, updatedAt: new Date(), eventId: event._id, shape,
    } }, { upsert: true, returnDocument: 'after' });
    if (!baseline) throw new Error('Baseline creation failed');
    if (baseline.shape || event.receivedAt < baseline.updatedAt) return baseline;
    const updated = await this.baselines.findOneAndUpdate({
      _id: id, version: baseline.version, shape: { $exists: false },
    }, { $set: { eventId: event._id, shape, updatedAt: new Date() }, $inc: { version: 1 } },
    { returnDocument: 'after' });
    const current = updated ?? await this.baselines.findOne({ _id: id });
    if (!current) throw new Error('Baseline unavailable');
    return current;
  }

  async list(limit = 100): Promise<Baseline[]> {
    return (await this.baselines.find().sort({ updatedAt: -1 }).limit(limit).toArray()).map(decodeBaseline);
  }

  async history(id: string, limit = 100): Promise<Observation[]> {
    return (await this.observations.find({ baselineId: id }).sort({ receivedAt: -1 }).limit(limit).toArray()).map(decodeObservation);
  }

  async summaries(limit: number): Promise<BaselineSummary[]> {
    return this.baselines.find<BaselineSummary>({}, { projection: { shape: 0 } })
      .sort({ updatedAt: -1 }).limit(limit).toArray();
  }

  async getBaseline(id: string): Promise<Baseline | null> {
    const record = await this.baselines.findOne({ _id: id });
    return record ? decodeBaseline(record) : null;
  }

  async historySummaries(id: string, limit: number): Promise<ObservationSummary[]> {
    return this.observations.find<ObservationSummary>({ baselineId: id }, { projection: { shape: 0, before: 0 } })
      .sort({ receivedAt: -1 }).limit(limit).toArray();
  }

  async getObservation(id: string, eventId: string): Promise<Observation | null> {
    const record = await this.observations.findOne({ _id: eventId, baselineId: id });
    return record ? decodeObservation(record) : null;
  }

  async approve(id: string, eventId: string, version: number): Promise<BaselineUpdate> {
    const observation = await this.observations.findOne({ _id: eventId, baselineId: id });
    if (!observation?.shape) return { result: 'not-found' };
    const baseline = await this.baselines.findOneAndUpdate({ _id: id, version }, {
      $set: { shape: observation.shape, eventId, updatedAt: new Date() }, $inc: { version: 1 },
    }, { returnDocument: 'after' });
    return this.updateResult(id, baseline);
  }

  async reset(id: string, version: number, now = new Date()): Promise<BaselineUpdate> {
    const baseline = await this.baselines.findOneAndUpdate({ _id: id, version }, {
      $unset: { shape: '', eventId: '' }, $set: { updatedAt: now }, $inc: { version: 1 },
    }, { returnDocument: 'after' });
    return this.updateResult(id, baseline);
  }

  private async updateResult(id: string, baseline: BaselineRecord | null): Promise<BaselineUpdate> {
    if (baseline) return { result: 'updated', baseline: decodeBaseline(baseline) };
    return { result: await this.baselines.findOne({ _id: id }) ? 'conflict' : 'not-found' };
  }
}
