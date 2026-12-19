import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createApi } from './app.js';

it('requires a preview and valid state transition for bulk replays', async () => {
  const token = randomBytes(32).toString('base64url');
  const id = randomUUID();
  const job = { id, status: 'preview' };
  const store = {
    preview: vi.fn().mockResolvedValue(job), get: vi.fn().mockResolvedValue(job),
    runSaved: vi.fn().mockResolvedValue({ ...job, status: 'running' }), result: vi.fn().mockResolvedValue(job),
    list: vi.fn().mockResolvedValue([job]), transition: vi.fn().mockResolvedValueOnce({ ...job, status: 'running' })
      .mockResolvedValueOnce(null),
  };
  const app = await createApi({ replay: vi.fn() }, token, 120, undefined, undefined, undefined, store);
  try {
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/bulk-replays';
    const headers = { authorization: 'Bearer ' + token };
    const post = (path: string) => fetch(url + path, { method: 'POST', headers });
    expect((await post('/preview?rate=30')).status).toBe(400);
    expect((await post('/preview?source=example&rate=2')).status).toBe(201);
    expect(store.preview).toHaveBeenCalledWith({ source: 'example' }, 2);
    expect((await post('/' + id + '/start')).status).toBe(200);
    expect(store.transition).toHaveBeenCalledWith(id, 'preview', 'running');
    expect((await post('/' + id + '/resume')).status).toBe(409);
    expect((await post('/' + id + '/run')).status).toBe(400);
    expect((await fetch(url + '/' + id + '/run', { method: 'POST',
      headers: { ...headers, 'idempotency-key': 'task-run' } })).status).toBe(202);
    expect(store.runSaved).toHaveBeenCalledWith(id, 'task-run');
    expect((await fetch(url + '/' + id + '/result', { headers })).status).toBe(200);
    expect((await fetch(url, { headers })).status).toBe(200);
    expect((await fetch(url + '/' + id, { headers })).status).toBe(200);
    store.get.mockResolvedValueOnce(null);
    expect((await fetch(url + '/' + id, { headers })).status).toBe(404);
    store.result.mockResolvedValueOnce(null);
    expect((await fetch(url + '/' + id + '/result', { headers })).status).toBe(404);
    store.runSaved.mockResolvedValueOnce(null);
    expect((await fetch(url + '/' + id + '/run', { method: 'POST',
      headers: { ...headers, 'idempotency-key': 'missing' } })).status).toBe(404);
    store.preview.mockRejectedValueOnce(new RangeError('Too many events'));
    expect((await post('/preview')).status).toBe(400);
    store.preview.mockRejectedValueOnce(new Error('Offline'));
    expect((await post('/preview')).status).toBe(500);
    store.transition.mockResolvedValueOnce(null);
    store.get.mockResolvedValueOnce(null);
    expect((await post('/' + id + '/pause')).status).toBe(404);
  } finally {
    await app.close();
  }
});
