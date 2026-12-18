import { Binary, MongoClient, type Collection } from 'mongodb';

export interface StoredEvent {
  _id: string;
  source: string;
  receivedAt: Date;
  rawHeaders: string[];
  body: Binary;
}

export interface EventStore {
  insert(event: StoredEvent): Promise<void>;
}

export class MongoEventStore implements EventStore {
  readonly events: Collection<StoredEvent>;

  constructor(private readonly client: MongoClient, database: string) {
    this.events = client.db(database).collection<StoredEvent>('events', {
      writeConcern: { w: 'majority', journal: true, wtimeoutMS: 5000 },
    });
  }

  async insert(event: StoredEvent): Promise<void> {
    await this.events.insertOne(event);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}

export async function connectEvents(uri: string, database: string): Promise<MongoEventStore> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  return new MongoEventStore(client, database);
}

export function parseEventBody(event: StoredEvent): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(event.body.value()));
}
