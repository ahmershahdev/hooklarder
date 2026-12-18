import type { Db, Filter, Document } from 'mongodb';
import type { Delivery, DeliveryStatus } from './deliveries.js';
import { forwardableHeaders } from '../config/delivery-headers.js';
import { readEventBody } from './encryption.js';
import { parseEventBody, type StoredEvent } from './events.js';
import { parsePointer } from '../config/pointer.js';
import { payloadExpired } from './retention.js';
import { PolicyStore, redactPayload, redactsPath, type SourcePolicy } from './policies.js';
import { getEventType } from './baselines.js';

export interface EventCursor { receivedAt: Date; id: string }
export type Scalar = string | number | boolean | null;

export interface EventFilters {
  source?: string;
  eventType?: string;
  from?: Date;
  to?: Date;
  status?: DeliveryStatus;
  field?: string[];
  value?: Scalar;
  cursor?: EventCursor;
}

export interface EventSummary {
  id: string;
  source: string;
  eventType: string;
  receivedAt: Date;
  status: DeliveryStatus;
  attempts: number;
  deliveryId?: string;
  bodyBytes: number;
}

export interface DeliveryTimeline {
  id: string;
  createdAt: Date;
  status: DeliveryStatus;
  attempts: number;
  history: Delivery['history'];
  nextAttemptAt?: Date;
}

export interface RawEventExport {
  id: string;
  source: string;
  receivedAt: Date;
  body: string;
  rawHeaders: string[];
}

export interface EventDetail extends EventSummary {
  payload: { kind: 'json'; value: unknown } | { kind: 'unavailable' };
  deliveries: DeliveryTimeline[];
}

export interface EventPage { events: EventSummary[]; nextCursor?: string }

export function encodeCursor(cursor: EventCursor): string {
  return Buffer.from(JSON.stringify([cursor.receivedAt.toISOString(), cursor.id])).toString('base64url');
}

export function decodeCursor(value: string): EventCursor {
  if (value.length > 512 || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error('Invalid search cursor');
  const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' ||
      typeof parsed[1] !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(parsed[1])) throw new Error('Invalid search cursor');
  const receivedAt = new Date(parsed[0]);
  if (!Number.isFinite(receivedAt.getTime())) throw new Error('Invalid search cursor');
  return { receivedAt, id: parsed[1] };
}

export { parsePointer };

function fieldValue(payload: unknown, path: string[]): unknown {
  let value = payload;
  for (const part of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return undefined;
    if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function summarizeEvent(event: StoredEvent, eventType: string, latest?: Pick<Delivery, '_id' | 'status' | 'attempts'>): EventSummary {
  return {
    id: event._id, source: event.source, eventType, receivedAt: event.receivedAt,
    status: latest?.status ?? 'queued', attempts: latest?.attempts ?? 0,
    ...(latest ? { deliveryId: latest._id } : {}), bodyBytes: event.body.value().byteLength,
  };
}

type SearchEvent = StoredEvent & { latest: Pick<Delivery, '_id' | 'status' | 'attempts'>[] };

export class EventSearch {
  constructor(private readonly database: Db, private readonly key?: Buffer) {}

  private async retainedEvent(id: string): Promise<{ event: StoredEvent; policy: SourcePolicy | undefined } | null> {
    const event = await this.database.collection<StoredEvent>('events').findOne({ _id: id, expiredAt: { $exists: false } });
    if (!event) return null;
    const policy = await new PolicyStore(this.database).get(event.source);
    return payloadExpired(event, policy) ? null : { event, policy };
  }

  async exportEvent(id: string): Promise<RawEventExport | null> {
    const retained = await this.retainedEvent(id);
    if (!retained) return null;
    const { event } = retained;
    return {
      id: event._id, source: event.source, receivedAt: event.receivedAt,
      body: readEventBody(event, this.key).toString('base64'), rawHeaders: forwardableHeaders(event.rawHeaders),
    };
  }

  async detail(id: string): Promise<EventDetail | null> {
    const retained = await this.retainedEvent(id);
    if (!retained) return null;
    const { event, policy } = retained;
    let value: unknown;
    try { value = parseEventBody(event, this.key); } catch { value = undefined; }
    const deliveries = await this.database.collection<Delivery>('deliveries')
      .find({ eventId: id }).sort({ createdAt: -1, _id: -1 }).limit(100).toArray();
    return {
      ...summarizeEvent(event, getEventType(event, value), deliveries[0]),
      payload: value === undefined ? { kind: 'unavailable' } : { kind: 'json', value: redactPayload(value, policy) },
      deliveries: deliveries.map((delivery) => ({
        id: delivery._id, createdAt: delivery.createdAt, status: delivery.status,
        attempts: delivery.attempts, history: delivery.history,
        ...(delivery.nextAttemptAt ? { nextAttemptAt: delivery.nextAttemptAt } : {}),
      })),
    };
  }

  async list(filters: EventFilters, limit = 50): Promise<EventPage> {
    const match: Filter<StoredEvent> = { expiredAt: { $exists: false } };
    if (filters.source) match.source = filters.source;
    if (filters.from || filters.to) match.receivedAt = {
      ...(filters.from ? { $gte: filters.from } : {}), ...(filters.to ? { $lte: filters.to } : {}),
    };
    if (filters.cursor) match.$or = [
      { receivedAt: { $lt: filters.cursor.receivedAt } },
      { receivedAt: filters.cursor.receivedAt, _id: { $lt: filters.cursor.id } },
    ];
    const pipeline: Document[] = [
      { $match: match },
      { $sort: { receivedAt: -1, _id: -1 } },
      { $lookup: { from: 'deliveries', localField: '_id', foreignField: 'eventId', as: 'latest',
        pipeline: [{ $sort: { createdAt: -1, _id: -1 } }, { $limit: 1 }, { $project: { status: 1, attempts: 1 } }] } },
    ];
    if (filters.status) pipeline.push({ $match: filters.status === 'queued'
      ? { $or: [{ 'latest.0.status': 'queued' }, { 'latest.0': { $exists: false } }] }
      : { 'latest.0.status': filters.status } });
    pipeline.push({ $limit: 501 });

    const policies = await new PolicyStore(this.database).list();
    const events: EventSummary[] = [];
    let last: EventCursor | undefined;
    let scanned = 0;
    let bytes = 0;
    for await (const event of this.database.collection<StoredEvent>('events').aggregate<SearchEvent>(pipeline)) {
      if (events.length >= limit || scanned >= 500 || bytes >= 16 * 1024 * 1024) {
        return { events, ...(last ? { nextCursor: encodeCursor(last) } : {}) };
      }
      last = { receivedAt: event.receivedAt, id: event._id };
      scanned++;
      bytes += event.body.value().byteLength;
      const policy = policies.get(event.source);
      if (payloadExpired(event, policy)) continue;
      let payload: unknown;
      try { payload = parseEventBody(event, this.key); } catch { payload = undefined; }
      const eventType = getEventType(event, payload);
      if (filters.eventType && filters.eventType !== eventType) continue;
      if (filters.field && (redactsPath(policy, filters.field) ||
          fieldValue(payload, filters.field) !== filters.value)) continue;
      events.push(summarizeEvent(event, eventType, event.latest[0]));
    }
    return { events };
  }
}
