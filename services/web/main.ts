import { fileURLToPath } from 'node:url';
import { parsePort } from '../../packages/config/port.js';
import { createWebServer } from './server.js';

const apiOrigin = process.env.API_INTERNAL_URL;
const publicOrigin = process.env.HOOKLARDER_WEB_ORIGIN;
if (!apiOrigin || !publicOrigin) throw new Error('API_INTERNAL_URL and HOOKLARDER_WEB_ORIGIN are required');

const server = createWebServer({
  directory: fileURLToPath(new URL('./client/', import.meta.url)),
  apiOrigin, publicOrigin,
});
server.listen(parsePort(process.env.WEB_PORT, 3000), '0.0.0.0');
const shutdown = () => server.close();
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
