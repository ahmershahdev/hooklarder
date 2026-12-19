import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';
import { log } from 'node:console';
import { compose, address, waitFor, secret, token, cleanup } from './compose-fixture.mjs';

const fetch = globalThis.fetch;

async function status(id) {
  return compose('exec', '-T', '-e', 'HOOKLARDER_TEST_DELIVERY_ID=' + id, 'mongo', 'mongosh', '--quiet', 'hooklarder', '--eval',
    'db.auth("hooklarder", process.env.MONGO_APP_PASSWORD); print(db.deliveries.findOne({_id: process.env.HOOKLARDER_TEST_DELIVERY_ID})?.status)');
}

try {
  compose('build', 'intake');
  compose('up', '--no-build', '-d', '--wait');
  const handler = address('handler', '3000');
  const headers = { authorization: 'Bearer ' + token };
  const web = address('web', '3000');
  await waitFor(async () => {
    const result = await fetch(web + '/app');
    return result.status === 200 && result.headers.get('content-security-policy')?.includes('strict-dynamic');
  }, 'web CSP readiness');
  await waitFor(async () => (await fetch(web + '/api/events?limit=1', { headers })).status === 200, 'web API proxy readiness');
  const received = async () => (await fetch(handler + '/received')).json();

  for (const service of ['courier', 'intake', 'api', 'nats', 'mongo']) {
    const hookUrl = address('intake', '3001') + '/hooks/test';
    let api = address('api', '3002');
    await waitFor(async () => (await fetch(hookUrl)).status === 404, 'intake readiness');
    await waitFor(async () => (await fetch(api + '/api/events/invalid/replay')).status === 401, 'API readiness');
    assert.equal((await fetch(handler + '/hold', { method: 'POST' })).status, 204);
    const body = Buffer.from(JSON.stringify({ interruptedService: service }) + '\n');
    const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    const response = await fetch(hookUrl, {
      method: 'POST', headers: { 'x-hooklarder-signature': signature, 'content-type': 'application/json' }, body,
    });
    assert.equal(response.status, 201);
    const { id: eventId } = await response.json();
    await waitFor(async () => (await received()).some((request) => request.eventId === eventId), 'in-flight delivery');
    compose('kill', service);
    await fetch(handler + '/release', { method: 'POST' });
    compose('start', service);
    api = address('api', '3002');
    await waitFor(async () => (await status(eventId)).endsWith('delivered'), 'original delivery recovery');

    const replay = await waitFor(async () => {
      const result = await fetch(api + '/api/events/' + eventId + '/replay', {
        method: 'POST', headers: { ...headers, 'idempotency-key': 'after-' + service },
      });
      return result.status === 202 ? result.json() : undefined;
    }, 'replay acceptance');
    assert.notEqual(replay.id, eventId);
    await waitFor(async () => (await status(replay.id)).endsWith('delivered'), 'replay delivery');
    const matching = (await received()).filter((request) => request.eventId === eventId);
    assert.ok(matching.some((request) => request.deliveryId === eventId));
    assert.ok(matching.some((request) => request.deliveryId === replay.id));
    assert.ok(matching.every((request) => request.body === body.toString('base64')));
    if (service === 'courier') assert.ok(matching.filter((request) => request.deliveryId === eventId).length >= 2);
    log('Recovered delivery after killing ' + service);
  }

  const api = address('api', '3002');
  const previewResponse = await fetch(api + '/api/bulk-replays/preview?source=test&rate=10', { method: 'POST', headers });
  assert.equal(previewResponse.status, 201);
  const preview = await previewResponse.json();
  function replaySet(key) {
    return compose('exec', '-T', '-e', 'HOOKLARDER_API_URL=http://api:3002', 'api',
      'node', 'dist/services/courier/replay-set-main.js', '--saved-set', preview.id, '--run-key', key,
      '--timeout-seconds', '60', '--poll-seconds', '1');
  }
  assert.match(replaySet('compose-success'), /Delivered: 5 Dead: 0 Skipped: 0 Handler errors: 0/);
  assert.equal((await fetch(handler + '/fail-next', { method: 'POST' })).status, 204);
  assert.throws(() => replaySet('compose-handler-error'), (error) =>
    error.status === 1 && /Handler errors: 1/.test(error.stdout));
  log('Saved set succeeded, then failed on a retried handler error');

  compose('--profile', 'actors', 'up', '--no-build', '-d', '--scale', 'actor=5', 'actor');
  try {
    compose('--profile', 'actors', 'wait', 'actor');
    const output = compose('--profile', 'actors', 'logs', '--no-color', 'actor');
    assert.equal(output.match(/Completed actor /g)?.length, 5);
    log(output);
  } catch (error) {
    log(compose('--profile', 'actors', 'logs', '--no-color', 'actor'));
    throw error;
  }
} finally {
  cleanup();
}
