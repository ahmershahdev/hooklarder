import { randomUUID } from 'node:crypto';
import { Binary, MongoClient, MongoServerError, type Collection } from 'mongodb';
import type { SourceConfig } from '../config/sources.js';
import { dedupKey, type DedupKey, type Duplicate } from './dedup.js';
import { PolicyStore } from './policies.js';
import { encryptEvent, readEventBody, type EncryptionMetadata } from './encryption.js';

export interface StoredEvent {
  _id: string;
  source: string;
  receivedAt: Date;
  rawHeaders: string[];
  body: Binary;
  encryption?: EncryptionMetadata;
  expiredAt?: Date;
}

export interface IntakeResult { id: string; duplicate?: true }

export interface EventStore {
  insert(event: StoredEvent, key?: DedupKey): Promise<IntakeResult | void>;
}

interface EventKey { _id: string; eventId: string; source: string }


export class MongoEventStore implements EventStore {
  readonly events: Collection<StoredEvent>;
  private readonly keys: Collection<EventKey>;
  private readonly duplicates: Collection<Duplicate>;
  private readonly migrations: Collection<{ _id: string }>;

  constructor(private readonly client: MongoClient, database: string, private readonly key?: Buffer) {
    const db = client.db(database);
    const options = { writeConcern: { w: 'majority' as const, journal: true, wtimeoutMS: 5000 } };
    this.events = db.collection<StoredEvent>('events', options);
    this.keys = db.collection<EventKey>('eventKeys', options);
    this.duplicates = db.collection<Duplicate>('duplicates', options);
    this.migrations = db.collection<{ _id: string }>('storageMigrations', options);
  }

  async initializeDedup(sources: ReadonlyMap<string, SourceConfig>): Promise<void> {
    await new PolicyStore(this.client.db(this.events.dbName)).sync(sources);
    await this.duplicates.createIndex({ receivedAt: -1 });
    if (this.key) {
      const plaintext = { encryption: { $exists: false }, expiredAt: { $exists: false } };
      for await (const event of this.events.find(plaintext)) {
        const encrypted = encryptEvent(event, this.key);
        await this.events.updateOne({ _id: event._id, ...plaintext }, {
          $set: { body: encrypted.body, encryption: encrypted.encryption! },
        });
      }
    }
    if (await this.migrations.findOne({ _id: 'dedup-v1' })) return;
    for await (const event of this.events.find({ expiredAt: { $exists: false } }).sort({ receivedAt: 1, _id: 1 })) {
      await this.reserve(event, dedupKey(event, sources.get(event.source), this.key));
    }
    await this.migrations.updateOne({ _id: 'dedup-v1' }, { $setOnInsert: { _id: 'dedup-v1' } }, { upsert: true });
  }

  private async reserve(event: StoredEvent, key: DedupKey): Promise<string> {
    await this.keys.updateOne({ _id: key.hash }, {
      $setOnInsert: { eventId: event._id, source: event.source },
    }, { upsert: true });
    const reserved = await this.keys.findOne({ _id: key.hash });
    if (!reserved || reserved.source !== event.source) throw new Error('Event key unavailable');
    return reserved.eventId;
  }

  async insert(event: StoredEvent, key?: DedupKey): Promise<IntakeResult | void> {
    if (!key) {
      await this.events.insertOne(this.key ? encryptEvent(event, this.key) : event);
      return;
    }
    const id = await this.reserve(event, key);
    try {
      const stored = { ...event, _id: id };
      await this.events.insertOne(this.key ? encryptEvent(stored, this.key) : stored);
      return { id };
    } catch (error) {
      if (!(error instanceof MongoServerError) || error.code !== 11000 ||
          !await this.events.findOne({ _id: id, source: event.source }, { projection: { _id: 1 } })) throw error;
      await this.duplicates.insertOne({
        _id: randomUUID(), eventId: id, source: event.source, receivedAt: event.receivedAt,
        reason: key.reason, bodyHash: key.bodyHash,
      });
      return { id, duplicate: true };
    }
  }

  async listDuplicates(limit = 100): Promise<Duplicate[]> {
    return this.duplicates.find().sort({ receivedAt: -1 }).limit(limit).toArray();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}

export async function connectEvents(uri: string, database: string, key?: Buffer): Promise<MongoEventStore> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  return new MongoEventStore(client, database, key);
}

export function parseEventBody(event: StoredEvent, key?: Buffer): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readEventBody(event, key)));
}
