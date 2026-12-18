import { MongoClient } from 'mongodb';
import { DeliveryStore } from '../../packages/storage/deliveries.js';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
try {
  await client.connect();
  const store = new DeliveryStore(client.db(process.env.MONGODB_DATABASE ?? 'hooklarder'));
  console.log(JSON.stringify(await store.deadLetters(), null, 2));
} finally {
  await client.close();
}
