import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { env } from 'node:process';
import { log } from 'node:console';
import { setTimeout as delay } from 'node:timers/promises';

const fetch = globalThis.fetch;
const actor = 'actor-' + randomUUID();
const operator = { authorization: 'Bearer ' + env.HOOKLARDER_API_TOKEN };
const viewer = { authorization: 'Bearer ' + env.HOOKLARDER_VIEWER_TOKEN };

async function request(path, status, options = {}) {
  const response = await fetch('http://api:3002/api/' + path, {
    ...options, headers: { ...operator, ...options.headers },
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, status, `${actor}: ${path}`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

async function until(check, description) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = await check();
    if (result) return result;
    await delay(1000);
  }
  throw new Error(`${actor}: timed out waiting for ${description}`);
}

async function send(payload, valid = true) {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', valid ? env.HOOKLARDER_TEST_SECRET : 'incorrect').update(body).digest('hex');
  const response = await fetch('http://intake:3001/hooks/test', {
    method: 'POST', body,
    headers: { 'content-type': 'application/json', 'x-hooklarder-signature': 'sha256=' + signature,
      'x-hooklarder-event-type': actor },
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, valid ? 201 : 401);
  return response.json();
}

await request('events?limit=1', 401, { headers: { authorization: 'Bearer invalid' } });
await request('events?source%5B%24ne%5D=x', 400);
await send({ actor, invalid: true }, false);

const firstPayload = { actor, amount: 12 };
const arrivals = await Promise.all([send(firstPayload), send(firstPayload)]);
const first = arrivals.find((arrival) => !arrival.duplicate);
const duplicate = arrivals.find((arrival) => arrival.duplicate);
assert.ok(first && duplicate);
assert.equal(duplicate.id, first.id);
assert.equal(duplicate.duplicate, true);

const baseline = await until(async () => (await request('baselines?limit=100', 200))
  .find((item) => item.eventType === actor), 'initial baseline');
const changed = await send({ actor, amount: 'changed' });
const baselinePath = `baselines/${baseline._id}`;
await until(async () => (await request(baselinePath + '/observations', 200))
  .some((observation) => observation._id === changed.id), 'changed observation');
await request(baselinePath + '/observations/' + changed.id, 200);
await request('alerts?limit=100', 200);
const approve = { method: 'POST', headers: { 'if-match': `"${baseline.version}"` } };
const approved = await request(baselinePath + '/approve/' + changed.id, 200, approve);
await request(baselinePath + '/approve/' + changed.id, 409, approve);
await request(baselinePath + '/reset', 200, { method: 'POST', headers: { 'if-match': `"${approved.version}"` } });

const filtered = await request('events?type=' + actor, 200, { headers: viewer });
assert.equal(filtered.events.length, 2);
const eventPath = 'events/' + first.id;
const detail = await request(eventPath, 200, { headers: viewer });
assert.deepEqual(detail.payload.value, firstPayload);
const exported = await request(eventPath + '/export', 200, { method: 'POST' });
assert.equal(Buffer.from(exported.body, 'base64').toString(), JSON.stringify(firstPayload));
await request(eventPath + '/replay', 403, { method: 'POST', headers: viewer });
const replayOptions = { method: 'POST', headers: { 'idempotency-key': actor } };
const replays = await Promise.all([request(eventPath + '/replay', 202, replayOptions),
  request(eventPath + '/replay', 202, replayOptions)]);
assert.equal(replays[0].id, replays[1].id);
await until(async () => (await request(eventPath, 200)).deliveries
  .some((delivery) => delivery.id === replays[0].id && delivery.status === 'delivered'), 'replay delivery');

await send({ actor, amount: 13 });
await send({ actor, amount: 14 });
const preview = await request('bulk-replays/preview?type=' + actor + '&rate=1', 201, { method: 'POST' });
assert.equal(preview.total, 4);
const bulkPath = 'bulk-replays/' + preview.id;
await request(bulkPath + '/start', 200, { method: 'POST' });
const paused = await request(bulkPath + '/pause', 200, { method: 'POST' });
assert.equal(paused.status, 'paused');
const resumed = await request(bulkPath + '/resume', 200, { method: 'POST' });
assert.equal(resumed.status, 'running');
const results = await until(async () => {
  const result = await request(bulkPath + '/result', 200);
  return result.status === 'completed' && result.pending === 0 ? result : undefined;
}, 'bulk replay');
assert.equal(results.delivered, 4);
assert.equal(results.dead, 0);
assert.equal(results.handlerErrors, 0);
await request('duplicates?limit=100', 200);

const page = await fetch('http://web:3000/app/');
assert.equal(page.status, 200);
assert.match(page.headers.get('content-security-policy'), /'nonce-[^']+'[^;]*'strict-dynamic'/);
const freshPage = await fetch('http://web:3000/app/');
assert.notEqual(freshPage.headers.get('content-security-policy'), page.headers.get('content-security-policy'));
const crossOrigin = await fetch('http://web:3000/api/' + eventPath + '/replay', {
  method: 'POST', headers: { ...operator, origin: 'https://invalid.example' },
});
assert.equal(crossOrigin.status, 403);
log('Completed actor ' + actor);
