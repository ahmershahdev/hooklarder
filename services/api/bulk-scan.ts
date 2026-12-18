import { setTimeout as delay } from 'node:timers/promises';
import type { BulkStore } from '../../packages/storage/bulk.js';

export async function runBulkReplay(store: BulkStore, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      await store.tick();
      await delay(100);
    } catch {
      console.error('Bulk replay scheduling failed; retrying');
      await delay(1000);
    }
  }
}
