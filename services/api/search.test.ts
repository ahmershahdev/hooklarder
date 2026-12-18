import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createApi } from './app.js';
import { parseEventFilters } from './search.js';

describe('event search filter validation', () => {
  it('parses explicit fields without accepting database operators', () => {
    expect(parseEventFilters({ source: 'stripe', type: 'payment.succeeded', status: 'delivered',
      from: '2026-01-01T00:00:00Z', field: '/data/amount', value: '25' })).toMatchObject({
      source: 'stripe', eventType: 'payment.succeeded', status: 'delivered',
      from: new Date('2026-01-01T00:00:00Z'), field: ['data', 'amount'], value: 25,
    });
  });

  it.each([{ source: { $ne: '' } }, { 'source[$ne]': '' }, { status: 'invalid' },
    { field: '/data' }, { field: '/data', value: '{"$gt":0}' }, { from: 'invalid' }, { cursor: 'bad' },
  ])('rejects invalid filters', (query) => {
    expect(() => parseEventFilters(query)).toThrow();
  });
});

it('passes authenticated event filters through the HTTP endpoint', async () => {
  const token = randomBytes(32).toString('base64url');
  const list = vi.fn().mockResolvedValue({ events: [] });
  const app = await createApi({ replay: vi.fn() }, token, 120, undefined, undefined, { list });
  try {
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/events?source=example&limit=20';
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
    expect(await response.json()).toEqual({ events: [] });
    expect(list).toHaveBeenCalledWith({ source: 'example' }, 20);
  } finally {
    await app.close();
  }
});
