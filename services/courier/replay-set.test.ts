import { afterEach, expect, it, vi } from 'vitest';
import { ApiClient } from '../../packages/config/api-client.js';
import { replaySavedSet, replaySucceeded } from './replay-set.js';
import type { BulkResult } from '../../packages/storage/bulk.js';

afterEach(() => vi.unstubAllGlobals());

const completed: BulkResult = {
  id: 'run', status: 'completed', rate: 1, total: 2, scheduled: 2, skipped: 0, sample: [],
  delivered: 2, dead: 0, pending: 0, handlerErrors: 0,
};

it('creates a fresh run with its stable idempotency key and waits for terminal delivery', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ...completed, status: 'running' }), { status: 202 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...completed, delivered: 1, pending: 1 })))
    .mockResolvedValueOnce(new Response(JSON.stringify(completed)));
  vi.stubGlobal('fetch', fetcher);
  const result = await replaySavedSet(new ApiClient('http://localhost:3002', 't'.repeat(32)), 'saved', 'task-run', 1000, 0, () => {});
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', headers: { 'idempotency-key': 'task-run' } });
  expect(replaySucceeded(result)).toBe(true);
});

it('fails the replay check on any failed handler attempt, dead or skipped delivery, or empty set', () => {
  expect(replaySucceeded({ ...completed, handlerErrors: 1 })).toBe(false);
  expect(replaySucceeded({ ...completed, dead: 1, delivered: 1 })).toBe(false);
  expect(replaySucceeded({ ...completed, skipped: 1, delivered: 1 })).toBe(false);
  expect(replaySucceeded({ ...completed, total: 0, delivered: 0 })).toBe(false);
});

it('fails an empty saved set before polling', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...completed, total: 0 })));
  vi.stubGlobal('fetch', fetcher);
  await expect(replaySavedSet(new ApiClient('http://localhost:3002', 't'.repeat(32)), 'saved', 'run', 1000, 0, () => {}))
    .rejects.toThrow('Saved set is empty');
  expect(fetcher).toHaveBeenCalledOnce();
});

it('fails a paused replay without accepting partial completion', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(completed)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...completed, status: 'paused' }))));
  await expect(replaySavedSet(new ApiClient('http://localhost:3002', 't'.repeat(32)), 'saved', 'run', 1000, 0, () => {}))
    .rejects.toThrow('Replay run was paused');
});

it('reports the run identifier on timeout', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(completed)))
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ ...completed, status: 'running' })))));
  await expect(replaySavedSet(new ApiClient('http://localhost:3002', 't'.repeat(32)), 'saved', 'run', 30, 100, () => {}))
    .rejects.toThrow('Replay run timed out: run');
});
