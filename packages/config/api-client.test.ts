import { afterEach, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { ApiClient } from './api-client.js';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn().mockResolvedValue(undefined) }));

const origin = 'https://example.test';
const token = 'a'.repeat(32);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each([
  [undefined, token], [origin, undefined], [origin, 'short'],
])('rejects missing or invalid API credentials', (url, credential) => {
  expect(() => new ApiClient(url, credential)).toThrow('valid HOOKLARDER_API_TOKEN');
});

it.each(['file:///tmp/api', 'https://user@example.test', 'https://user:pass@example.test',
  'https://example.test/path', 'https://example.test/?q=1', 'https://example.test/#fragment'])('rejects invalid origin %s', (url) => {
  expect(() => new ApiClient(url, token)).toThrow('HTTP(S) origin');
});

it.each(['/status', 'https://elsewhere.test/api/events', '//elsewhere.test/api/events'])('rejects off-origin or non-API paths', async (path) => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  await expect(new ApiClient(origin, token).request(path)).rejects.toThrow('Invalid API request path');
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([['0', 0], ['-2', 0], ['120', 60_000], ['invalid', 1000], [null, 1000]])(
  'honors bounded retry delays for %s', async (retryAfter, milliseconds) => {
    const headers = retryAfter === null ? {} : { 'Retry-After': retryAfter };
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers }))
      .mockResolvedValueOnce(new Response('{"ok":true}'));
    vi.stubGlobal('fetch', fetcher);
    await expect(new ApiClient(origin, token).request('/api/events')).resolves.toEqual({ ok: true });
    expect(delay).toHaveBeenCalledWith(milliseconds, undefined, {});
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

it('keeps the caller signal and idempotency key on retries and stops after three attempts', async () => {
  const fetcher = vi.fn().mockImplementation(() => Promise.resolve(new Response('busy', { status: 429 })));
  vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  await expect(new ApiClient(origin, token).request('/api/replay', 'POST', 'request-key', signal))
    .rejects.toThrow('API request failed (429)');
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(delay).toHaveBeenCalledTimes(2);
  expect(delay).toHaveBeenCalledWith(1000, undefined, { signal });
  for (const [, options] of fetcher.mock.calls) {
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: {
      authorization: `Bearer ${token}`, 'idempotency-key': 'request-key',
    } });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  }
});

it('does not retry other response failures', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetcher);
  await expect(new ApiClient(origin, token).request('/api/events')).rejects.toThrow('API request failed (503)');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(delay).not.toHaveBeenCalled();
});
