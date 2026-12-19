import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { log } from 'node:console';
import { argv } from 'node:process';
import { compose, address, waitFor, secret, token, cleanup, dockerInfo } from './compose-fixture.mjs';

const stress = argv.includes('--stress');
const concurrency = stress ? 64 : 16;
const steadyEvents = stress ? 2000 : 500;
const outageEvents = stress ? 250 : 100;
const fetch = globalThis.fetch;

function round(value) {
  return Math.round(value * 100) / 100;
}

function percentiles(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p) => round(sorted[Math.ceil(p * sorted.length) - 1]);
  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

async function sendBatch(url, count, prefix) {
  const records = new Map();
  let next = 0;
  const started = performance.now();
  const wallStarted = Date.now();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < count) {
      const id = prefix + '-' + next++;
      const body = Buffer.from(JSON.stringify({ type: 'benchmark.event', id, payload: 'x'.repeat(256) }));
      const signature = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
      const wall = Date.now();
      const before = performance.now();
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-hooklarder-signature': signature },
        body, signal: globalThis.AbortSignal.timeout(15_000),
      });
      assert.equal(response.status, 201);
      const { id: eventId } = await response.json();
      assert.ok(!records.has(eventId));
      records.set(eventId, { body: body.toString('base64'), bodyBytes: body.length, sent: wall,
        acknowledgementMs: performance.now() - before });
    }
  }));
  return { records, wallStarted, seconds: (performance.now() - started) / 1000 };
}

async function receiveBatch(handler, records) {
  const received = await waitFor(async () => {
    const response = await fetch(handler + '/received', { signal: globalThis.AbortSignal.timeout(10_000) });
    if (!response.ok) return undefined;
    const relevant = (await response.json()).filter((item) => records.has(item.eventId));
    return new Set(relevant.map((item) => item.eventId)).size === records.size ? relevant : undefined;
  }, 'all benchmark events at the handler', 180_000, 500);
  const first = new Map();
  for (const item of received) {
    assert.equal(item.body, records.get(item.eventId).body);
    assert.equal(item.deliveryId, item.eventId);
    if (!first.has(item.eventId)) first.set(item.eventId, item.receivedAt);
  }
  return { first, repeats: received.length - first.size };
}

async function waitDelivered(count) {
  await waitFor(() => {
    const result = compose('exec', '-T', 'mongo', 'mongosh', '--quiet', 'hooklarder', '--eval',
      'db.auth("hooklarder", process.env.MONGO_APP_PASSWORD); print(db.deliveries.countDocuments({status:"delivered"}))');
    return Number(result.split(/\r?\n/).at(-1)) === count;
  }, 'persisted delivery outcomes', 180_000, 500);
}

try {
  compose('build', 'intake');
  compose('up', '--no-build', '-d', '--wait');
  const intake = address('intake', '3001') + '/hooks/test';
  const api = address('api', '3002');
  const handler = address('handler', '3000');
  await waitFor(async () => (await fetch(intake)).status === 404, 'intake readiness');
  await waitFor(async () => (await fetch(api + '/api/events?limit=1', {
    headers: { authorization: 'Bearer ' + token },
  })).status === 200, 'API readiness');

  const steady = await sendBatch(intake, steadyEvents, 'steady');
  const arrival = await receiveBatch(handler, steady.records);
  await waitDelivered(steadyEvents);
  const lastArrival = Math.max(...arrival.first.values());
  const acceptedMs = [...steady.records.values()].map((record) => record.acknowledgementMs);
  const handlerMs = [...arrival.first].map(([id, time]) => time - steady.records.get(id).sent);

  compose('kill', 'courier');
  const outage = await sendBatch(intake, outageEvents, 'outage');
  const before = await (await fetch(handler + '/received')).json();
  assert.ok(before.every((item) => !outage.records.has(item.eventId)));
  const restart = performance.now();
  compose('start', 'courier');
  const recovered = await receiveBatch(handler, outage.records);
  await waitDelivered(steadyEvents + outageEvents);
  const recoverySeconds = (performance.now() - restart) / 1000;

  const [cpus, memory, engine] = dockerInfo().split(' ');
  const payloadSizes = [...steady.records.values()].map((record) => record.bodyBytes);
  log('BENCHMARK ' + JSON.stringify({
    environment: { dockerCpus: Number(cpus), dockerMemoryGiB: round(Number(memory) / 2 ** 30),
      dockerVersion: JSON.parse(engine) },
    concurrency, steadyEvents, outageEvents, payloadBytes: { min: Math.min(...payloadSizes), max: Math.max(...payloadSizes) },
    intake: { eventsPerSecond: round(steadyEvents / steady.seconds), latencyMs: percentiles(acceptedMs) },
    delivery: { eventsPerSecond: round(steadyEvents / ((lastArrival - steady.wallStarted) / 1000)),
      handlerArrivalMs: percentiles(handlerMs), repeats: arrival.repeats },
    recovery: { acceptedWhileStopped: outage.records.size, delivered: recovered.first.size,
      repeats: recovered.repeats, seconds: round(recoverySeconds) },
  }));
} finally {
  cleanup();
}
