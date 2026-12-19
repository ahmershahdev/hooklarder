import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApi } from './app.js';

const token = randomBytes(32).toString('base64url');
const eventId = randomUUID();
let app: INestApplication | undefined;

async function start(replay: (id: string, key?: string) => Promise<string | null>, limit = 120) {
  app = await createApi({ replay }, token, limit);
  await app.listen(0, '127.0.0.1');
  return (await app.getUrl()) + '/api/events/' + eventId + '/replay';
}

function post(url: string, extra: Record<string, string> = {}) {
  return fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + token, ...extra } });
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('replay API', () => {
  it('queues a new delivery for an existing event and prevents response caching', async () => {
    const replay = vi.fn().mockResolvedValue('new-delivery');
    const url = await start(replay);
    const response = await post(url, { 'idempotency-key': 'request-1' });
    expect(response.status).toBe(202);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ id: 'new-delivery', eventId });
    expect(replay).toHaveBeenCalledWith(eventId, 'request-1');
  });

  it('rejects requests without credentials and never accepts cookies as authentication', async () => {
    const replay = vi.fn();
    const url = await start(replay);
    expect((await fetch(url, { method: 'POST', headers: { cookie: 'token=' + token } })).status).toBe(401);
    expect((await post(url, { authorization: 'Bearer invalid' })).status).toBe(401);
    expect(replay).not.toHaveBeenCalled();
  });

  it('rejects invalid IDs and idempotency keys before querying storage', async () => {
    const replay = vi.fn();
    const url = await start(replay);
    expect((await post(url.replace(eventId, '%24ne'))).status).toBe(400);
    expect((await post(url, { 'idempotency-key': 'invalid key' })).status).toBe(400);
    expect(replay).not.toHaveBeenCalled();
  });

  it('returns not found and unavailable errors', async () => {
    const replay = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error());
    const url = await start(replay);
    expect((await post(url)).status).toBe(404);
    expect((await post(url)).status).toBe(503);
  });

  it('allows viewer reads and rejects mutations at the API authorization boundary', async () => {
    const viewer = randomBytes(32).toString('base64url');
    const replay = vi.fn().mockResolvedValue('delivery');
    app = await createApi({ replay }, token, 120, undefined, undefined,
      { list: vi.fn().mockResolvedValue({ events: [] }), detail: vi.fn(), exportEvent: vi.fn() }, undefined, undefined, viewer);
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/events';
    const headers = { authorization: 'Bearer ' + viewer };
    const read = await fetch(url, { headers });
    expect(read.status).toBe(200);
    expect(read.headers.get('x-hooklarder-role')).toBe('viewer');
    expect((await fetch(url + '/' + eventId + '/replay', { method: 'POST', headers })).status).toBe(403);
    expect(replay).not.toHaveBeenCalled();
    expect((await post(url + '/' + eventId + '/replay')).status).toBe(202);
  });

  it('limits repeated requests and includes a retry time', async () => {
    const replay = vi.fn().mockResolvedValue('delivery');
    const url = await start(replay, 1);
    expect((await post(url)).status).toBe(202);
    const response = await post(url);
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(replay).toHaveBeenCalledOnce();
  });

  it('registers authenticated duplicate history only when a store is supplied', async () => {
    const listDuplicates = vi.fn().mockResolvedValue([]);
    app = await createApi({ replay: vi.fn() }, token, 120, undefined, undefined, undefined, undefined, { listDuplicates });
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/duplicates?limit=12';
    expect((await fetch(url)).status).toBe(401);
    expect(await (await fetch(url, { headers: { authorization: 'Bearer ' + token } })).json()).toEqual([]);
    expect(listDuplicates).toHaveBeenCalledWith(12);
  });
});
