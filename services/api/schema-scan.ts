import { setTimeout as delay } from 'node:timers/promises';
import type { BaselineStore } from '../../packages/storage/baselines.js';

export async function runSchemaScan(store: BaselineStore, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    try {
      await store.scan();
    } catch {
      console.error('Schema scan failed; retrying');
    }
    await delay(1000);
  }
}
