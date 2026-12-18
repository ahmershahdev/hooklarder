import { test as base } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { URL } from 'node:url';
import { inferShape } from '../../dist/packages/schema/shape.js';
import { createWebServer } from '../../dist/services/web/server.js';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function close(server) {
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function startWeb(apiOrigin) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const reservation = createServer();
    const origin = await listen(reservation);
    await close(reservation);
    const server = createWebServer({ directory: resolve('dist/services/web/client'), apiOrigin,
      publicOrigin: origin, requestsPerMinute: 600 });
    server.listen(Number(new URL(origin).port), '127.0.0.1');
    try {
      await once(server, 'listening');
      return { origin, server };
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('Could not bind web fixture');
}

export const test = base.extend({
  workspace: async ({ request }, use) => {
    const operator = randomBytes(32).toString('hex');
    const viewer = randomBytes(32).toString('hex');
    const id = randomUUID();
    const original = randomUUID();
    const baselineId = randomUUID();
    const now = '2026-01-02T12:00:00.000Z';
    const before = inferShape({ amount: 4200 });
    const after = inferShape({ amount: '4200' });
    const event = { id, eventType: 'payment.succeeded', source: 'checkout', receivedAt: now,
      bodyBytes: 36, status: 'delivered', attempts: 1 };
    const detail = { ...event, payload: { kind: 'json', value: { amount: '4200', email: '[REDACTED]' } },
      deliveries: [{ id, status: 'delivered', createdAt: now, attempts: 1,
        history: [{ number: 1, statusCode: 204, completedAt: now }] }] };
    const baseline = { _id: baselineId, source: 'checkout', eventType: event.eventType,
      eventId: original, version: 1, shape: before, updatedAt: now };
    const observation = { _id: id, source: 'checkout', eventType: event.eventType, receivedAt: now,
      status: 'observed', baselineVersion: 1, shape: after, before: { eventId: original, shape: before } };
    const replays = [];
    const api = createServer((req, res) => {
      const role = req.headers.authorization === 'Bearer ' + operator ? 'operator' :
        req.headers.authorization === 'Bearer ' + viewer ? 'viewer' : '';
      const send = (status, data) => res.writeHead(status, { 'content-type': 'application/json',
        'x-hooklarder-role': role }).end(JSON.stringify(data));
      if (!role) return send(401, {});
      const path = new URL(req.url, 'http://fixture.test');
      if (req.method === 'POST') {
        if (role !== 'operator') return send(403, {});
        if (path.pathname === '/api/events/' + id + '/replay' && req.headers['idempotency-key']) {
          replays.push(req.headers['idempotency-key']);
          return send(202, { id: randomUUID() });
        }
        return send(404, {});
      }
      switch (path.pathname) {
        case '/api/events': return send(200, { events: [event] });
        case '/api/events/' + id: return send(200, detail);
        case '/api/baselines': return send(200, [baseline]);
        case '/api/baselines/' + baselineId: return send(200, baseline);
        case '/api/baselines/' + baselineId + '/observations': return send(200, [observation]);
        case '/api/baselines/' + baselineId + '/observations/' + id: return send(200, observation);
        case '/api/alerts': return send(200, [{
          _id: id, count: 1, lastSeen: now,
          first: { source: 'checkout', eventType: event.eventType, breaking: true, changeCount: 1,
            changes: [{ path: ['amount'], kind: 'types',
              beforeSample: { available: true, present: true, json: '4200', truncated: false },
              afterSample: { available: true, present: true, json: '"4200"', truncated: false } }] },
        }]);
        default: return send(404, {});
      }
    });
    const apiOrigin = await listen(api);
    try {
      const { origin, server } = await startWeb(apiOrigin);
      try {
        if (!(await request.get(origin)).ok()) throw new Error('Web fixture unavailable');
        await use({ origin, operator, viewer, replays });
      } finally {
        await close(server);
      }
    } finally {
      await close(api);
    }
  },
});
