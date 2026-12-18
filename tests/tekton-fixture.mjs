import { createServer } from 'node:http';
import { env } from 'node:process';

const token = env.FIXTURE_TOKEN;
if (!token) throw new Error('Missing fixture token');

createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.headers.authorization !== 'Bearer ' + token) return response.writeHead(401).end('{}');
  const match = /^\/api\/bulk-replays\/([0-9a-f-]{36})\/(run|result)$/.exec(request.url ?? '');
  if (!match) return response.writeHead(404).end('{}');
  const [id, action] = [match[1], match[2]];
  const failure = id.endsWith('2');
  const summary = { id, status: 'completed', rate: 10, total: 2, scheduled: 2, skipped: 0, sample: [] };
  if (request.method === 'POST' && action === 'run') {
    if (!/^[0-9a-f-]{36}$/.test(request.headers['idempotency-key'] ?? '')) return response.writeHead(400).end('{}');
    return response.writeHead(202).end(JSON.stringify(summary));
  }
  if (request.method === 'GET' && action === 'result') {
    return response.end(JSON.stringify({ ...summary, delivered: failure ? 1 : 2, dead: failure ? 1 : 0,
      pending: 0, handlerErrors: failure ? 1 : 0 }));
  }
  response.writeHead(405).end('{}');
}).listen(3000, '0.0.0.0');
