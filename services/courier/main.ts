import { encryptionKey } from '../../packages/storage/encryption.js';
import { connect } from '@nats-io/transport-node';
import { MongoClient } from 'mongodb';
import { loadSources } from '../../packages/config/sources.js';
import { DeliveryStore } from '../../packages/storage/deliveries.js';
import { runCourier } from './queue.js';
import { connectionOptions } from './connection.js';

const mongoUri = process.env.MONGODB_URI;
const natsUrl = process.env.NATS_URL;
if (!mongoUri || !natsUrl) throw new Error('MONGODB_URI and NATS_URL are required');
const key = encryptionKey(process.env.HOOKLARDER_ENCRYPTION_KEY);
const sources = loadSources(process.env.HOOKLARDER_SOURCES);
const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5000 });
const shutdown = new AbortController();

process.once('SIGINT', () => shutdown.abort());
process.once('SIGTERM', () => shutdown.abort());
try {
  await client.connect();
  const connection = await connect(connectionOptions(natsUrl));
  try {
    const store = new DeliveryStore(client.db(process.env.MONGODB_DATABASE ?? 'hooklarder'));
    await runCourier(connection, store, sources, shutdown.signal, key);
  } finally {
    await connection.close();
  }
} finally {
  await client.close();
}
