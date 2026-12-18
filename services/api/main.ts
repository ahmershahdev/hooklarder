import { encryptionKey } from '../../packages/storage/encryption.js';
import { MongoClient } from 'mongodb';
import { parsePort } from '../../packages/config/port.js';
import { MongoEventStore } from '../../packages/storage/events.js';
import { BulkStore } from '../../packages/storage/bulk.js';
import { runBulkReplay } from './bulk-scan.js';
import { EventSearch } from '../../packages/storage/search.js';
import { AlertStore } from '../../packages/storage/alerts.js';
import { BaselineStore } from '../../packages/storage/baselines.js';
import { RetentionStore } from '../../packages/storage/retention.js';
import { runSchemaScan } from './schema-scan.js';
import { DeliveryStore } from '../../packages/storage/deliveries.js';
import { createApi } from './app.js';

const uri = process.env.MONGODB_URI;
const token = process.env.HOOKLARDER_API_TOKEN;
if (!uri || !token) throw new Error('MONGODB_URI and HOOKLARDER_API_TOKEN are required');
const key = encryptionKey(process.env.HOOKLARDER_ENCRYPTION_KEY);
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
try {
  await client.connect();
  const database = client.db(process.env.MONGODB_DATABASE ?? 'hooklarder');
  const store = new DeliveryStore(database);
  const baselines = new BaselineStore(database, key);
  await baselines.initialize();
  const alerts = new AlertStore(database, key);
  await alerts.initialize();
  const bulk = new BulkStore(database, key);
  await bulk.initialize();
  const app = await createApi(store, token, undefined, baselines, alerts, new EventSearch(database, key), bulk, new MongoEventStore(client, database.databaseName), process.env.HOOKLARDER_VIEWER_TOKEN || undefined);
  await app.listen(parsePort(process.env.API_PORT, 3002), '0.0.0.0');

  const shutdown = new AbortController();
  const scanner = runSchemaScan(baselines, alerts, shutdown.signal, new RetentionStore(database));
  const scheduler = runBulkReplay(bulk, shutdown.signal);
  const stop = async () => {
    shutdown.abort();
    await app.close();
    await Promise.all([scanner, scheduler]);
    await client.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  await client.close();
  throw error;
}
