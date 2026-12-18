import { encryptionKey } from '../../packages/storage/encryption.js';
import { loadSources } from '../../packages/config/sources.js';
import { parsePort } from '../../packages/config/port.js';
import { connectEvents } from '../../packages/storage/events.js';
import { createIntake } from './app.js';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');

const key = encryptionKey(process.env.HOOKLARDER_ENCRYPTION_KEY);
const sources = loadSources(process.env.HOOKLARDER_SOURCES);
const store = await connectEvents(uri, process.env.MONGODB_DATABASE ?? 'hooklarder', key);
await store.initializeDedup(sources);
const app = await createIntake(store, sources, {
  requestsPerMinute: Number(process.env.HOOKLARDER_INTAKE_REQUESTS_PER_MINUTE ?? 6000),
  concurrent: Number(process.env.HOOKLARDER_INTAKE_CONCURRENT ?? 128),
});
app.enableShutdownHooks();
await app.listen(parsePort(process.env.INTAKE_PORT, 3001), '0.0.0.0');
