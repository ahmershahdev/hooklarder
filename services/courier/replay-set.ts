import { setTimeout as delay } from 'node:timers/promises';
import type { ApiClient } from '../../packages/config/api-client.js';
import type { BulkResult, BulkSummary } from '../../packages/storage/bulk.js';

export async function replaySavedSet(client: ApiClient, savedSet: string, runKey: string,
  timeoutMs: number, pollMs: number, report: (run: BulkSummary) => void): Promise<BulkResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  let runId = 'starting';
  try {
    const run = await client.request<BulkSummary>('/api/bulk-replays/' + encodeURIComponent(savedSet) + '/run', 'POST', runKey, signal);
    runId = run.id;
    report(run);
    if (!run.total) throw new Error('Saved set is empty');
    while (!signal.aborted) {
      const result = await client.request<BulkResult>('/api/bulk-replays/' + encodeURIComponent(runId) + '/result', 'GET', undefined, signal);
      if (result.status === 'paused') throw new Error('Replay run was paused');
      if (result.status === 'completed' && result.pending === 0) return result;
      await delay(pollMs, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  throw new Error('Replay run timed out: ' + runId);
}

export function replaySucceeded(result: BulkResult): boolean {
  return result.status === 'completed' && result.total > 0 && result.delivered === result.total &&
    result.dead === 0 && result.pending === 0 && result.skipped === 0 && result.handlerErrors === 0;
}
