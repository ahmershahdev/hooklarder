import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

let holding = false;
let failNext = false;
const requests = [];
const pending = new Set();

createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/hold') {
    holding = true;
    response.writeHead(204).end();
  } else if (request.method === 'POST' && request.url === '/release') {
    holding = false;
    for (const waiting of pending) waiting.writeHead(204).end();
    pending.clear();
    response.writeHead(204).end();
  } else if (request.method === 'POST' && request.url === '/fail-next') {
    failNext = true;
    response.writeHead(204).end();
  } else if (request.method === 'GET' && request.url === '/received') {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(requests));
  } else if (request.method === 'POST' && request.url === '/webhook') {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push({
      eventId: request.headers['x-hooklarder-event-id'],
      deliveryId: request.headers['x-hooklarder-delivery-id'],
      body: Buffer.concat(chunks).toString('base64'),
      receivedAt: Date.now(),
    });
    if (holding) {
      pending.add(response);
      response.once('close', () => pending.delete(response));
    } else if (failNext) {
      failNext = false;
      response.writeHead(503).end();
    } else response.writeHead(204).end();
  } else response.writeHead(404).end();
}).listen(3000, '0.0.0.0');
