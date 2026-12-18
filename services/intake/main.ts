import { parsePort } from '../../packages/config/port.js';
import { connectEvents } from '../../packages/storage/events.js';
import { createIntake } from './app.js';

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI is required');

const store = await connectEvents(uri, process.env.MONGODB_DATABASE ?? 'hooklarder');
const app = await createIntake(store);
app.enableShutdownHooks();
await app.listen(parsePort(process.env.INTAKE_PORT, 3001), '0.0.0.0');
