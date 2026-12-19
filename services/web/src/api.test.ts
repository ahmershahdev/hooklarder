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

it('uses session CSRF credentials and forwards the cancellation signal', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  await api('baselines/id/reset', '', signal, { csrfToken: 'fixture', version: 0 });
  expect(fetcher).toHaveBeenCalledWith('/api/baselines/id/reset', {
    method: 'POST', headers: { 'X-CSRF-Token': 'fixture', 'If-Match': '"0"' },
    signal, cache: 'no-store', credentials: 'same-origin',
  });
});

it.each([[401, 'invalid or expired'], [409, 'record changed'], [429, 'Too many requests'], [503, 'Request failed (503)']])(
  'reports API response %s', async (status, message) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(api('events', 'fixture')).rejects.toThrow(message);
  },
);

it.each(['operator', 'viewer'])('accepts the role %s', async (role) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { headers: { 'X-HookLarder-Role': role } })));
  await expect(accessRole('fixture')).resolves.toBe(role);
});

it('rejects unknown and missing roles', async () => {
  for (const headers of [new Headers({ 'X-HookLarder-Role': 'administrator' }), new Headers()]) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { headers })));
    await expect(accessRole('fixture')).rejects.toThrow('did not provide an access role');
  }
});
