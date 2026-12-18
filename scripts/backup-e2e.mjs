import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';
import { log } from 'node:console';
import { compose, archive, address, restoreProject, waitFor, secret, token, cleanup } from './compose-fixture.mjs';

const fetch = globalThis.fetch;
const headers = { authorization: 'Bearer ' + token };
const target = restoreProject();

async function json(url, options = {}) {
  const response = await fetch(url, { ...options, signal: globalThis.AbortSignal.timeout(15_000) });
  assert.ok(response.ok, 'Unexpected response ' + response.status);
  return response.json();
}

async function send(intake, body) {
  const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  return json(intake, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-hooklarder-signature': signature }, body,
  });
}

async function delivered(api, id) {
  const detail = await json(api + '/api/events/' + id, { headers });
  return detail.status === 'delivered' ? detail : undefined;
}

const bodies = [
  Buffer.from('{"type":"payment.succeeded","id":"original","amount":4200}\n'),
  Buffer.from('{"type":"payment.succeeded","id":"changed","amount":"4200"}\n'),
  Buffer.from('{"type":"payment.succeeded","id":"inflight","amount":"4200"}\n'),
  Buffer.from('{"type":"payment.succeeded","id":"outbox","amount":"4200"}\n'),
];

try {
  compose('build', 'intake');
  compose('up', '--no-build', '-d', '--wait');
  const intake = address('intake', '3001') + '/hooks/test';
  const api = address('api', '3002');
  const handler = address('handler', '3000');
  await waitFor(async () => (await fetch(intake)).status === 404, 'source intake readiness');
  await waitFor(async () => (await json(api + '/api/events?limit=1', { headers })).events.length === 0, 'source API readiness');

  const first = await send(intake, bodies[0]);
  await waitFor(() => delivered(api, first.id), 'first delivery');
  const baseline = await waitFor(async () => (await json(api + '/api/baselines', { headers }))[0], 'first baseline');
  const changed = await send(intake, bodies[1]);
  await waitFor(() => delivered(api, changed.id), 'changed delivery');
  const alert = await waitFor(async () => (await json(api + '/api/alerts', { headers })).find((item) => item.first.breaking), 'format alert');
  assert.equal((await fetch(handler + '/hold', { method: 'POST' })).status, 204);
  const inflight = await send(intake, bodies[2]);
  await waitFor(async () => (await json(handler + '/received')).some((item) => item.eventId === inflight.id), 'in-flight handler request');
  compose('kill', 'courier');
  const outbox = await send(intake, bodies[3]);

  compose('stop', '-t', '90', 'intake', 'api', 'web', 'courier');
  compose('stop', '-t', '90', 'nats');
  const database = archive(['exec', '-T', 'mongo', 'sh', '-c',
    'mongodump --username hooklarder --password "$MONGO_APP_PASSWORD" --authenticationDatabase hooklarder --db hooklarder --archive --gzip']);
  const queue = archive(['run', '--rm', '-T', '--no-deps', '--entrypoint', 'tar', 'nats', '-czf', '-', '-C', '/data', '.']);
  for (const file of [database, queue]) assert.equal(file.subarray(0, 2).toString('hex'), '1f8b');

  target.compose('up', '-d', '--wait', 'mongo');
  target.archive(['exec', '-T', 'mongo', 'sh', '-c',
    'mongorestore --username hooklarder --password "$MONGO_APP_PASSWORD" --authenticationDatabase hooklarder --nsInclude "hooklarder.*" --archive --gzip'], database);
  target.archive(['run', '--rm', '-T', '--no-deps', '--entrypoint', 'tar', 'nats', '-xzf', '-', '-C', '/data'], queue);
  target.compose('up', '--no-build', '-d', '--wait');
  const restoredIntake = target.address('intake', '3001') + '/hooks/test';
  const restoredApi = target.address('api', '3002');
  const restoredHandler = target.address('handler', '3000');
  await waitFor(async () => (await fetch(restoredIntake)).status === 404, 'restored intake readiness');
  const historical = await waitFor(() => delivered(restoredApi, first.id), 'historical delivery');
  assert.deepEqual(historical.payload.value, JSON.parse(bodies[0]));
  const restoredBaseline = await json(restoredApi + '/api/baselines/' + baseline._id, { headers });
  assert.equal(restoredBaseline.eventId, first.id);
  assert.equal(restoredBaseline.version, baseline.version);
  assert.ok((await json(restoredApi + '/api/alerts', { headers })).some((item) => item._id === alert._id));
  await waitFor(async () => await delivered(restoredApi, inflight.id) && await delivered(restoredApi, outbox.id),
    'in-flight and unpublished deliveries after restore', 180_000, 2000);

  const duplicate = await send(restoredIntake, bodies[0]);
  assert.deepEqual(duplicate, { id: first.id, duplicate: true });
  const receivedBeforeReplay = await json(restoredHandler + '/received');
  assert.ok(receivedBeforeReplay.every((item) => item.eventId !== first.id && item.eventId !== changed.id));
  const replay = await json(restoredApi + '/api/events/' + first.id + '/replay', {
    method: 'POST', headers: { ...headers, 'idempotency-key': 'restored-original' },
  });
  const received = await waitFor(async () => {
    const entries = await json(restoredHandler + '/received');
    return entries.some((entry) => entry.deliveryId === replay.id) ? entries : undefined;
  }, 'restored replay');
  await waitFor(async () => (await json(restoredApi + '/api/events/' + first.id, { headers })).deliveries.some((delivery) =>
    delivery.id === replay.id && delivery.status === 'delivered'), 'persisted restored replay');
  for (const [id, expected] of [[inflight.id, bodies[2]], [outbox.id, bodies[3]], [replay.id, bodies[0]]]) {
    assert.equal(received.find((entry) => entry.deliveryId === id)?.body, expected.toString('base64'));
  }
  log('Restored encrypted events, schema history, deduplication, JetStream in-flight work, MongoDB outbox and replay');
} finally {
  try {
    target.down();
  } finally {
    cleanup();
  }
}
