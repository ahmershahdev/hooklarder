import { MongoClient } from 'mongodb';
import { parsePort } from '../../packages/config/port.js';
import { DeliveryStore } from '../../packages/storage/deliveries.js';
import { createApi } from './app.js';

const uri = process.env.MONGODB_URI;
const token = process.env.HOOKLARDER_API_TOKEN;
if (!uri || !token) throw new Error('MONGODB_URI and HOOKLARDER_API_TOKEN are required');
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
try {
  await client.connect();
  const store = new DeliveryStore(client.db(process.env.MONGODB_DATABASE ?? 'hooklarder'));
  const app = await createApi(store, token);
  const stop = async () => { await app.close(); await client.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await app.listen(parsePort(process.env.API_PORT, 3002), '0.0.0.0');
} catch (error) {
  await client.close();
  throw error;
}
