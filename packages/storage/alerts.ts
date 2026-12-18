import { createHash } from 'node:crypto';
import type { Collection, Db } from 'mongodb';
import { compareShapes, type Change, type Path } from '../../packages/schema/compare.js';
import { decodeObservation, type Observation, type ObservationRecord } from './baselines.js';
import { parseEventBody, type StoredEvent } from './events.js';
import { payloadExpired } from './retention.js';
import { PolicyStore, redactsPath, type SourcePolicy } from './policies.js';
import { encryptBytes, decryptBytes, type EncryptedBytes } from './encryption.js';

export type Sample = { available: false } | { available: true; present: false } |
  { available: true; present: true; json: string; truncated: boolean };

function describeChange(change: Change) {
  return {
    path: change.path, kind: change.kind, severity: change.severity,
    beforeTypes: change.before?.variants.map((variant) => variant.kind) ?? [],
    afterTypes: change.after?.variants.map((variant) => variant.kind) ?? [],
  };
}

type AlertChange = ReturnType<typeof describeChange> & { beforeSample: Sample; afterSample: Sample };

interface Inspection {
  _id: string;
  source: string;
  eventType: string;
  receivedAt: Date;
  baselineId?: string;
  baselineVersion?: number;
  baselineEventId?: string;
  changes: AlertChange[];
  changeCount: number;
  breaking: boolean;
  fingerprint?: string;
}

type InspectionRecord = Inspection & { encryptedChanges?: EncryptedBytes; samplesExpired?: boolean };

export interface Alert {
  _id: string;
  first: Inspection;
  count: number;
  lastSeen: Date;
}

function* valuesAt(value: unknown, path: Path, index = 0): Generator<unknown> {
  if (index === path.length) {
    yield value;
    return;
  }
  const segment = path[index];
  if (segment === null && Array.isArray(value)) {
    for (const item of value) yield* valuesAt(item, path, index + 1);
  } else if (typeof segment === 'string' && value && typeof value === 'object' &&
      !Array.isArray(value) && Object.hasOwn(value, segment)) {
    yield* valuesAt((value as Record<string, unknown>)[segment], path, index + 1);
  }
}

function sample(payload: unknown, path: Path, preferred: string[]): Sample {
  if (payload === undefined) return { available: false };
  let first: Sample | undefined;
  for (const value of valuesAt(payload, path)) {
    const json = JSON.stringify(value) ?? 'null';
    const rendered: Sample = { available: true, present: true, json: json.slice(0, 1024), truncated: json.length > 1024 };
    first ??= rendered;
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (!preferred.length || preferred.includes(kind)) return rendered;
  }
  return first ?? { available: true, present: false };
}

function addSamples(change: Change, before: unknown, after: unknown): AlertChange {
  const description = describeChange(change);
  return {
    ...description,
    beforeSample: sample(before, change.path, description.beforeTypes.filter((kind) => !description.afterTypes.includes(kind))),
    afterSample: sample(after, change.path, description.afterTypes.filter((kind) => !description.beforeTypes.includes(kind))),
  };
}

function clearSamples(changes: AlertChange[]): AlertChange[] {
  return changes.map((change) => ({ ...change, beforeSample: { available: false }, afterSample: { available: false } }));
}

function maskSamples(changes: AlertChange[], policy: SourcePolicy | undefined): AlertChange[] {
  return changes.map((change) => redactsPath(policy, change.path)
    ? { ...change, beforeSample: { available: false }, afterSample: { available: false } }
    : change);
}

function readSample(event: StoredEvent | null, key?: Buffer): unknown {
  if (!event) return undefined;
  try {
    return parseEventBody(event, key);
  } catch {
    return undefined;
  }
}

export class AlertStore {
  private readonly inspections: Collection<InspectionRecord>;
  private readonly observations: Collection<ObservationRecord>;
  private readonly events: Collection<StoredEvent>;

  constructor(private readonly database: Db, private readonly key?: Buffer) {
    this.inspections = database.collection<InspectionRecord>('schemaInspections', {
      writeConcern: { w: 'majority', journal: true, wtimeoutMS: 5000 },
    });
    this.observations = database.collection<ObservationRecord>('schemaObservations');
    this.events = database.collection<StoredEvent>('events');
  }

  async initialize(): Promise<void> {
    await this.inspections.createIndex({ fingerprint: 1, receivedAt: 1 });
    await this.observations.createIndex({ status: 1, receivedAt: 1 });
    if (this.key) {
      const plaintext = { encryptedChanges: { $exists: false }, 'changes.0': { $exists: true }, samplesExpired: { $ne: true } };
      for await (const record of this.inspections.find(plaintext)) {
        await this.inspections.updateOne({ _id: record._id, ...plaintext }, { $set: {
          encryptedChanges: encryptBytes(Buffer.from(JSON.stringify(record.changes)), this.key, Buffer.from(record._id)),
          changes: [],
        } });
      }
    }
  }

  async scan(limit = 20): Promise<void> {
    const observations = await this.observations.aggregate<Pick<ObservationRecord, '_id'>>([
      { $match: { status: 'observed' } },
      { $sort: { receivedAt: 1, _id: 1 } },
      { $project: { _id: 1 } },
      { $lookup: { from: 'schemaInspections', localField: '_id', foreignField: '_id', as: 'inspections',
        pipeline: [{ $project: { _id: 1 } }] } },
      { $match: { 'inspections.0': { $exists: false } } },
      { $limit: limit },
    ]).toArray();
    for (const { _id } of observations) {
      const observation = await this.observations.findOne({ _id });
      if (observation) await this.inspect(decodeObservation(observation));
    }
  }

  private async inspect(observation: Observation): Promise<void> {
    const { before, shape, baselineId, baselineVersion } = observation;
    // One payload cannot prove that previously allowed variants or optional fields disappeared.
    const changes = before && shape
      ? compareShapes(before.shape, shape).filter((change) => change.severity === 'breaking' || change.kind === 'added')
      : [];
    const inspection: Omit<Inspection, '_id'> = {
      source: observation.source, eventType: observation.eventType, receivedAt: observation.receivedAt,
      changes: [], changeCount: changes.length, breaking: changes.some((change) => change.severity === 'breaking'),
    };
    if (changes.length && before && baselineId && baselineVersion !== undefined) {
      const hash = createHash('sha256').update(JSON.stringify([baselineId, baselineVersion]));
      for (const change of changes) hash.update(JSON.stringify(describeChange(change)));
      const [previous, current] = await Promise.all([
        this.events.findOne({ _id: before.eventId }), this.events.findOne({ _id: observation._id }),
      ]);
      const priorPayload = readSample(previous, this.key);
      const currentPayload = readSample(current, this.key);
      inspection.baselineId = baselineId;
      inspection.baselineVersion = baselineVersion;
      inspection.baselineEventId = before.eventId;
      inspection.fingerprint = hash.digest('hex');
      inspection.changes = changes.slice(0, 200).map((change) => addSamples(change, priorPayload, currentPayload));
    }
    if (inspection.changes.length) {
      const policies = await new PolicyStore(this.database).list();
      inspection.changes = maskSamples(inspection.changes, policies.get(observation.source));
    }
    const document: Omit<InspectionRecord, '_id'> = this.key && inspection.changes.length
      ? { ...inspection, changes: [], encryptedChanges: encryptBytes(
        Buffer.from(JSON.stringify(inspection.changes)), this.key, Buffer.from(observation._id),
      ) }
      : inspection;
    await this.inspections.updateOne({ _id: observation._id }, { $setOnInsert: document }, { upsert: true });
  }

  private getChanges(record: InspectionRecord): AlertChange[] {
    return record.encryptedChanges
      ? JSON.parse(decryptBytes(record.encryptedChanges, this.key, Buffer.from(record._id)).toString('utf8')) as AlertChange[]
      : record.changes;
  }

  async expireSamples(limit = 100): Promise<void> {
    const records = await this.inspections.aggregate<InspectionRecord>([
      { $match: { fingerprint: { $exists: true }, samplesExpired: { $ne: true } } },
      { $lookup: { from: 'events', localField: '_id', foreignField: '_id', as: 'expired',
        pipeline: [{ $match: { expiredAt: { $exists: true } } }, { $project: { _id: 1 } }] } },
      { $lookup: { from: 'events', localField: 'baselineEventId', foreignField: '_id', as: 'expiredBaseline',
        pipeline: [{ $match: { expiredAt: { $exists: true } } }, { $project: { _id: 1 } }] } },
      { $match: { $or: [{ 'expired.0': { $exists: true } }, { 'expiredBaseline.0': { $exists: true } }] } },
      { $limit: limit },
    ]).toArray();
    for (const record of records) {
      await this.inspections.updateOne({ _id: record._id, samplesExpired: { $ne: true } }, {
        $set: { changes: clearSamples(this.getChanges(record)), samplesExpired: true },
        $unset: { encryptedChanges: '' },
      });
    }
  }

  async list(limit = 100): Promise<Alert[]> {
    const records = await this.inspections.aggregate<Omit<Alert, 'first'> & { first: InspectionRecord }>([
      { $match: { fingerprint: { $exists: true } } },
      { $sort: { receivedAt: 1, _id: 1 } },
      { $group: { _id: '$fingerprint', first: { $first: '$$ROOT' }, count: { $sum: 1 }, lastSeen: { $max: '$receivedAt' } } },
      { $sort: { lastSeen: -1, _id: 1 } },
      { $limit: limit },
    ]).toArray();
    const policies = await new PolicyStore(this.database).list();
    const ids = records.flatMap(({ first }) => [first._id, ...(first.baselineEventId ? [first.baselineEventId] : [])]);
    const expired = new Set((await this.events.find({ _id: { $in: ids } },
      { projection: { _id: 1, source: 1, receivedAt: 1, expiredAt: 1 } }).toArray())
      .filter((event) => payloadExpired(event, policies.get(event.source))).map(({ _id }) => _id));
    return records.map((record) => {
      const first = { ...record.first };
      delete first.encryptedChanges;
      delete first.samplesExpired;
      const isExpired = record.first.samplesExpired || expired.has(first._id) || expired.has(first.baselineEventId ?? '');
      const changes = this.getChanges(record.first);
      return { ...record, first: { ...first,
        changes: isExpired ? clearSamples(changes) : maskSamples(changes, policies.get(first.source)) } };
    });
  }
}
