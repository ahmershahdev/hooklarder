import { setTimeout as delay } from 'node:timers/promises';
import type { RetentionStore } from '../../packages/storage/retention.js';
import type { AlertStore } from '../../packages/storage/alerts.js';
import type { BaselineStore } from '../../packages/storage/baselines.js';

export async function runSchemaScan(store: BaselineStore, alerts: AlertStore, signal: AbortSignal, retention?: RetentionStore): Promise<void> {
  while (!signal.aborted) {
    try {
      await retention?.prune();
      await store.scan();
      await alerts.scan();
      await alerts.expireSamples();
    } catch {
      console.error('Schema scan failed; retrying');
    }
    await delay(1000);
  }
}
