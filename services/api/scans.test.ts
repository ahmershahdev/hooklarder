import { afterEach, expect, it, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import type { BulkStore } from '../../packages/storage/bulk.js';
import type { BaselineStore } from '../../packages/storage/baselines.js';
import type { AlertStore } from '../../packages/storage/alerts.js';
import type { RetentionStore } from '../../packages/storage/retention.js';
import { runBulkReplay } from './bulk-scan.js';
import { runSchemaScan } from './schema-scan.js';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));

afterEach(() => { vi.resetAllMocks(); vi.restoreAllMocks(); });

it('continues scheduling after a transient failure and stops on shutdown', async () => {
  const shutdown = new AbortController();
  const tick = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.mocked(delay).mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => { shutdown.abort(); });
  await runBulkReplay({ tick } as unknown as BulkStore, shutdown.signal);
  expect(tick).toHaveBeenCalledTimes(2);
  expect(delay).toHaveBeenNthCalledWith(1, 1000);
  expect(delay).toHaveBeenNthCalledWith(2, 100);
  expect(log).toHaveBeenCalledWith('Bulk replay scheduling failed; retrying');
});

it('retries schema scans after a failed retention operation', async () => {
  const shutdown = new AbortController();
  const prune = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const scan = vi.fn().mockResolvedValue(undefined);
  const alertScan = vi.fn().mockResolvedValue(undefined);
  const expireSamples = vi.fn().mockResolvedValue(undefined);
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.mocked(delay).mockImplementationOnce(async () => undefined).mockImplementationOnce(async () => { shutdown.abort(); });
  await runSchemaScan({ scan } as unknown as BaselineStore, { scan: alertScan, expireSamples } as unknown as AlertStore,
    shutdown.signal, { prune } as unknown as RetentionStore);
  expect(prune).toHaveBeenCalledTimes(2);
  expect(scan).toHaveBeenCalledOnce();
  expect(alertScan).toHaveBeenCalledOnce();
  expect(expireSamples).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith('Schema scan failed; retrying');
});
