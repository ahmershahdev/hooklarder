import { afterEach, expect, it, vi } from 'vitest';
import { accessRole, api } from './api.js';

afterEach(() => vi.unstubAllGlobals());

it('uses same-origin requests without caching credentials or responses', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{"events":[]}'));
  vi.stubGlobal('fetch', fetcher);
  await expect(api('events?source=test', 'fixture')).resolves.toEqual({ events: [] });
  expect(fetcher).toHaveBeenCalledWith('/api/events?source=test', {
    method: 'GET', headers: { Authorization: 'Bearer fixture' }, cache: 'no-store', credentials: 'same-origin',
  });
});

it('keeps the supplied idempotency key when retrying a replay', async () => {
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response('{}', { status: 202 })));
  vi.stubGlobal('fetch', fetcher);
  await api('events/id/replay', 'fixture', undefined, { idempotencyKey: 'same-key' });
  await api('events/id/replay', 'fixture', undefined, { idempotencyKey: 'same-key' });
  expect(fetcher).toHaveBeenCalledTimes(2);
  for (const call of fetcher.mock.calls) {
    expect(call[1]).toMatchObject({ method: 'POST', headers: { 'Idempotency-Key': 'same-key' } });
  }
});

it('sends the expected baseline version on approval', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetcher);
  await api('baselines/id/reset', 'fixture', undefined, { version: 3 });
  expect(fetcher).toHaveBeenCalledWith('/api/baselines/id/reset', expect.objectContaining({
    method: 'POST', headers: { Authorization: 'Bearer fixture', 'If-Match': '"3"' },
  }));
});

it('uses the authenticated API role for token-based access', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"events":[]}', {
    headers: { 'X-HookLarder-Role': 'viewer' },
  })));
  expect(await accessRole('fixture')).toBe('viewer');
});
