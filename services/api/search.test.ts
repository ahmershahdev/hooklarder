import { randomBytes, randomUUID } from 'node:crypto';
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
    { source: 'invalid source' }, { type: 'invalid type' }, { from: '2026-01-02', to: '2026-01-01' },
  ])('rejects invalid filters', (query) => {
    expect(() => parseEventFilters(query)).toThrow();
  });

  it('accepts valid date range and scalar filters', () => {
    expect(parseEventFilters({ from: '2026-01-01', to: '2026-01-02' })).toEqual({
      from: new Date('2026-01-01'), to: new Date('2026-01-02'),
    });
    expect(parseEventFilters({ field: '/note', value: 'plain text' })).toEqual({ field: ['note'], value: 'plain text' });
  });
});

it('passes authenticated event filters through the HTTP endpoint', async () => {
  const token = randomBytes(32).toString('base64url');
  const list = vi.fn().mockResolvedValue({ events: [] });
  const detail = vi.fn().mockResolvedValue(null);
  const viewer = randomBytes(32).toString('base64url');
  const exportEvent = vi.fn().mockResolvedValue({ body: 'Zml4dHVyZQ==' });
  const app = await createApi({ replay: vi.fn() }, token, 120, undefined, undefined,
    { list, detail, exportEvent }, undefined, undefined, viewer);
  try {
    await app.listen(0, '127.0.0.1');
    const url = (await app.getUrl()) + '/api/events?source=example&limit=20';
    expect((await fetch(url)).status).toBe(401);
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
    expect(await response.json()).toEqual({ events: [] });
    expect(list).toHaveBeenCalledWith({ source: 'example' }, 20);
    const id = randomUUID();
    const detailUrl = (await app.getUrl()) + '/api/events/' + id;
    expect((await fetch(detailUrl)).status).toBe(401);
    const headers = { authorization: 'Bearer ' + token };
    expect((await fetch(detailUrl, { headers })).status).toBe(404);
    expect(detail).toHaveBeenCalledWith(id);
    expect((await fetch(detailUrl.replace(id, '%24ne'), { headers })).status).toBe(400);
    expect((await fetch(detailUrl + '/export', { method: 'POST', headers: { authorization: 'Bearer ' + viewer } })).status).toBe(403);
    expect(exportEvent).not.toHaveBeenCalled();
    const exported = await fetch(detailUrl + '/export', { method: 'POST', headers });
    expect(exported.status).toBe(200);
    expect(exported.headers.get('cache-control')).toBe('no-store');
    expect(await exported.json()).toEqual({ body: 'Zml4dHVyZQ==' });
    expect(exportEvent).toHaveBeenCalledWith(id);
    exportEvent.mockResolvedValueOnce(null);
    expect((await fetch(detailUrl + '/export', { method: 'POST', headers })).status).toBe(404);
    detail.mockResolvedValueOnce({ id });
    expect(await (await fetch(detailUrl, { headers })).json()).toEqual({ id });
  } finally {
    await app.close();
  }
});
