import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { defineConfig, type Connect } from 'vite';
import { publicSiteUrl } from './site-url.js';

const upstream = process.env.API_INTERNAL_URL;
const proxy = upstream ? { '/api': { target: upstream, changeOrigin: true } } : undefined;

const tokenSession: Connect.NextHandleFunction = (_request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.end('{"mode":"token"}');
};

export default defineConfig(({ mode }) => {
  const publicSite = mode === 'public-site';
  return {
    base: publicSite ? publicSiteUrl().base : '/',
    plugins: [{
      name: 'local-token-session',
      configureServer(server) { server.middlewares.use('/auth/session', tokenSession); },
      configurePreviewServer(server) { server.middlewares.use('/auth/session', tokenSession); },
    }, {
      name: 'geist-license',
      generateBundle() {
        const license = createRequire(import.meta.url).resolve('@fontsource-variable/geist/LICENSE');
        this.emitFile({ type: 'asset', fileName: 'geist-license.txt', source: readFileSync(license) });
      },
    }, {
      name: 'precompressed-assets',
      apply: 'build',
      enforce: 'post',
      generateBundle(_options, bundle) {
        if (publicSite) return;
        for (const asset of Object.values(bundle)) {
          if (!/^assets\/.*\.(js|css)$/.test(asset.fileName)) continue;
          const source = asset.type === 'chunk' ? asset.code : asset.source;
          const bytes = Buffer.from(source);
          this.emitFile({ type: 'asset', fileName: asset.fileName + '.br', source: brotliCompressSync(bytes) });
          this.emitFile({ type: 'asset', fileName: asset.fileName + '.gz', source: gzipSync(bytes) });
        }
      },
    }],
    ...(publicSite ? {} : { html: { cspNonce: '__HOOKLARDER_NONCE__' } }),
    ...(proxy ? { server: { proxy }, preview: { proxy } } : {}),
    root: fileURLToPath(new URL('.', import.meta.url)),
    build: {
      rolldownOptions: { input: {
        home: fileURLToPath(new URL('./index.html', import.meta.url)),
        docs: fileURLToPath(new URL('./docs/index.html', import.meta.url)),
        ...(publicSite ? {} : { console: fileURLToPath(new URL('./app/index.html', import.meta.url)) }),
        notFound: fileURLToPath(new URL('./404.html', import.meta.url)),
      } },
      outDir: fileURLToPath(new URL(publicSite ? '../../dist/public-site' : '../../dist/services/web/client', import.meta.url)),
      emptyOutDir: true,
    },
  };
});
