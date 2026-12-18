import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { env, platform } from 'node:process';
import { log } from 'node:console';

const docker = (platform === 'win32'
  ? ['C:/Program Files/Docker/Docker/resources/bin/docker.exe',
    ...(env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin/docker.exe')] : [])]
  : ['/usr/bin/docker', '/usr/local/bin/docker', '/opt/homebrew/bin/docker'])
  .find((location) => isAbsolute(location) && existsSync(location));
if (!docker) throw new Error('Docker CLI not found in a standard installation directory');

const project = 'hooklarder-test-' + randomBytes(6).toString('hex');
const image = 'hooklarder-test:' + project;
const secret = randomBytes(32).toString('hex');
const token = randomBytes(32).toString('hex');
const environment = {
  ...env,
  HOOKLARDER_IMAGE: image,
  MONGO_ADMIN_PASSWORD: randomBytes(32).toString('hex'),
  MONGO_APP_PASSWORD: randomBytes(32).toString('hex'),
  NATS_PASSWORD: randomBytes(32).toString('hex'),
  HOOKLARDER_API_TOKEN: token,
  HOOKLARDER_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  HOOKLARDER_SOURCES: JSON.stringify({
    test: { provider: 'generic', secret, target: 'http://handler:3000/webhook', allowPrivate: true },
  }),
  INTAKE_HOST_PORT: '0',
  API_HOST_PORT: '0',
  WEB_HOST_PORT: '0',
};

function compose(...args) {
  return execFileSync(docker, ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'tests/compose.yaml', ...args],
    { env: environment, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 360_000 }).trim();
}

async function waitFor(check, description, timeout = 100_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch {
      // The service may still be restarting.
    }
    await delay(1000);
  }
  throw new Error('Timed out waiting for ' + description);
}

function address(service, port) {
  const binding = /^127\.0\.0\.1:(\d+)$/.exec(compose('port', service, port));
  if (!binding) throw new Error('Expected a loopback-bound test port');
  return 'http://127.0.0.1:' + binding[1];
}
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
} finally {
  compose('down', '--volumes', '--remove-orphans');
  try {
    execFileSync(docker, ['image', 'rm', image], { stdio: 'ignore' });
  } catch {
    // The build may have failed before creating an image.
  }
}
