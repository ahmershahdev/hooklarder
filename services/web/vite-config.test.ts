import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { build, createServer, preview } from 'vite';

afterEach(() => vi.unstubAllEnvs());

async function configuration(mode: string) {
  vi.resetModules();
  const { default: config } = await import('./vite.config.js');
  return config({ command: 'build', mode, isSsrBuild: false, isPreview: false });
}

it('builds compressed immutable console assets and serves the local token session', async () => {
  vi.stubEnv('API_INTERNAL_URL', 'http://127.0.0.1:1');
  const directory = await mkdtemp(join(tmpdir(), 'hooklarder-vite-'));
  const config = await configuration('production');
  expect(config.server?.proxy?.['/api']).toMatchObject({ target: 'http://127.0.0.1:1' });
  expect(config.html?.cspNonce).toBe('__HOOKLARDER_NONCE__');
  try {
    await build({ ...config, configFile: false, logLevel: 'silent', build: { ...config.build, outDir: directory } });
    const assets = await readdir(join(directory, 'assets'));
    const originals = assets.filter((file) => /\.(js|css)$/.test(file));
    expect(originals.length).toBeGreaterThan(0);
    for (const file of originals) {
      const bytes = await readFile(join(directory, 'assets', file));
      expect(brotliDecompressSync(await readFile(join(directory, 'assets', file + '.br')))).toEqual(bytes);
      expect(gunzipSync(await readFile(join(directory, 'assets', file + '.gz')))).toEqual(bytes);
    }
    expect(await readFile(join(directory, 'geist-license.txt'), 'utf8')).toContain('SIL OPEN FONT LICENSE');
    const dev = await createServer({ ...config, configFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } });
    try {
      await dev.listen();
      const address = dev.httpServer?.address();
      if (!address || typeof address === 'string') throw new Error('Development server unavailable');
      const response = await fetch(`http://127.0.0.1:${address.port}/auth/session`);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ mode: 'token' });
    } finally { await dev.close(); }
    const built = await preview({ ...config, configFile: false, logLevel: 'silent', build: { ...config.build, outDir: directory },
      preview: { host: '127.0.0.1', port: 0 } });
    try {
      const address = built.httpServer.address();
      if (!address || typeof address === 'string') throw new Error('Preview server unavailable');
      const response = await fetch(`http://127.0.0.1:${address.port}/auth/session`);
      expect(await response.json()).toEqual({ mode: 'token' });
    } finally {
      await built.close();
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);

it('builds the public site without private app assets or runtime nonce placeholders', async () => {
  vi.stubEnv('API_INTERNAL_URL', undefined);
  const directory = await mkdtemp(join(tmpdir(), 'hooklarder-public-vite-'));
  const config = await configuration('public-site');
  expect(config.server).toBeUndefined();
  expect(config.html).toBeUndefined();
  try {
    await build({ ...config, configFile: false, logLevel: 'silent', build: { ...config.build, outDir: directory } });
    const files = await readdir(directory);
    expect(files).toContain('index.html');
    expect(files).not.toContain('app');
    expect((await readdir(join(directory, 'assets'))).some((file) => /\.(br|gz)$/.test(file))).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);
