import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createApi } from './app.js';

it('returns authenticated alerts and validates query limits', async () => {
  const token = randomBytes(32).toString('base64url');
  const list = vi.fn().mockResolvedValue([]);
  const app = await createApi({ replay: vi.fn() }, token, 120, undefined, { list });
  try {
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/alerts';
    expect((await fetch(url)).status).toBe(401);
    const headers = { authorization: 'Bearer ' + token };
    expect((await fetch(url + '?limit=1000', { headers })).status).toBe(400);
    expect((await fetch(url + '?limit=5', { headers })).status).toBe(200);
    expect(list).toHaveBeenCalledExactlyOnceWith(5);
  } finally {
    await app.close();
  }
});
