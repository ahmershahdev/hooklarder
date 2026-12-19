import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inferShape } from '../../packages/schema/shape.js';
import { createApi } from './app.js';

const token = randomBytes(32).toString('base64url');
const id = randomBytes(32).toString('hex');
const eventId = randomUUID();
const shape = inferShape({ id: 1 });
const baseline = { _id: id, source: 'examples', eventType: 'push', version: 1, eventId, shape, updatedAt: new Date() };
let app: INestApplication | undefined;

async function start() {
  const store = {
    summaries: vi.fn().mockResolvedValue([baseline]),
    getBaseline: vi.fn().mockResolvedValue(baseline),
    historySummaries: vi.fn().mockResolvedValue([]),
    getObservation: vi.fn().mockResolvedValue(null),
    approve: vi.fn().mockResolvedValue({ result: 'updated', baseline: { ...baseline, version: 2 } }),
    reset: vi.fn().mockResolvedValue({ result: 'conflict' }),
  };
  app = await createApi({ replay: vi.fn() }, token, 120, store);
  await app.listen(0, '127.0.0.1');
  const url = (await app.getUrl()) + '/api/baselines';
  return { store, url };
}

function request(url: string, method = 'GET', tag?: string) {
  return fetch(url, { method, headers: {
    authorization: 'Bearer ' + token, ...(tag ? { 'if-match': tag } : {}),
  } });
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('baseline API', () => {
  it('lists baselines and returns their details and history', async () => {
    const { store, url } = await start();
    expect((await request(url + '?limit=10')).status).toBe(200);
    expect(store.summaries).toHaveBeenCalledWith(10);
    const detail = await request(url + '/' + id);
    expect(await detail.json()).toMatchObject({ _id: id, shape });
    expect((await request(url + '/' + id + '/observations')).status).toBe(200);
    expect(store.historySummaries).toHaveBeenCalledWith(id, 50);
  });

  it('requires the observed baseline version when approving a candidate', async () => {
    const { store, url } = await start();
    const approval = url + '/' + id + '/approve/' + eventId;
    expect((await request(approval, 'POST')).status).toBe(400);
    const response = await request(approval, 'POST', '"1"');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ version: 2 });
    expect(store.approve).toHaveBeenCalledWith(id, eventId, 1);
  });

  it('reports conflicts on stale reset requests and rejects invalid identifiers', async () => {
    const { store, url } = await start();
    expect((await request(url + '/' + id + '/reset', 'POST', '"1"')).status).toBe(409);
    expect((await request(url + '/%24ne')).status).toBe(400);
    expect(store.reset).toHaveBeenCalledOnce();
    expect(store.getBaseline).not.toHaveBeenCalled();
  });

  it('reports missing baselines and observations and validates observation details', async () => {
    const { store, url } = await start();
    store.getBaseline.mockResolvedValueOnce(null);
    expect((await request(url + '/' + id)).status).toBe(404);
    const observationUrl = url + '/' + id + '/observations/' + eventId;
    expect((await request(observationUrl)).status).toBe(404);
    store.getObservation.mockResolvedValueOnce({ _id: eventId, shape });
    expect(await (await request(observationUrl)).json()).toMatchObject({ _id: eventId, shape });
    store.approve.mockResolvedValueOnce({ result: 'not-found' });
    expect((await request(url + '/' + id + '/approve/' + eventId, 'POST', '"1"')).status).toBe(404);
  });
});
