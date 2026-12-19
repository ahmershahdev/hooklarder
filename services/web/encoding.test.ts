import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodedAsset } from './encoding.js';

let directory: string;
let asset: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hooklarder-encoding-'));
  asset = join(directory, 'asset.js');
  await writeFile(asset, 'plain');
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

it.each([undefined, '', 'gzip;q=invalid', '*;q=0.5', 'br;q=1'])('falls back to the original for %s', async (header) => {
  expect(await encodedAsset(asset, header)).toEqual({ body: Buffer.from('plain'), encoding: 'identity' });
});

it('honors quality values, wildcard support and explicit rejection', async () => {
  await writeFile(asset + '.br', 'brotli');
  await writeFile(asset + '.gz', 'gzip');
  await expect(encodedAsset(asset, 'br;q=0.4, gzip;q=1, identity;q=0')).resolves.toMatchObject({ encoding: 'gzip' });
  await expect(encodedAsset(asset, '*;q=1')).resolves.toMatchObject({ encoding: 'br' });
  await expect(encodedAsset(asset, '*;q=0')).resolves.toBeUndefined();
});

it('propagates a missing original and unrelated filesystem errors', async () => {
  await expect(encodedAsset(join(directory, 'missing'), 'br')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(encodedAsset(directory, undefined)).rejects.toBeDefined();
});
