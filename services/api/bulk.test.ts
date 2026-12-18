import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createApi } from './app.js';

it('requires a preview and valid state transition for bulk replays', async () => {
  const token = randomBytes(32).toString('base64url');
  const id = randomUUID();
  const job = { id, status: 'preview' };
  const store = {
    preview: vi.fn().mockResolvedValue(job), get: vi.fn().mockResolvedValue(job),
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
  } finally {
    await app.close();
  }
});
