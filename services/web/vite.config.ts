import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const upstream = process.env.API_INTERNAL_URL;
const proxy = upstream ? { '/api': { target: upstream, changeOrigin: true } } : undefined;

export default defineConfig({
  plugins: [{
    name: 'geist-license',
    generateBundle() {
      const license = createRequire(import.meta.url).resolve('@fontsource-variable/geist/LICENSE');
      this.emitFile({ type: 'asset', fileName: 'geist-license.txt', source: readFileSync(license) });
    },
  }],
  html: { cspNonce: '__HOOKLARDER_NONCE__' },
  ...(proxy ? { server: { proxy }, preview: { proxy } } : {}),
  root: fileURLToPath(new URL('.', import.meta.url)),
  build: {
    rolldownOptions: { input: {
      home: fileURLToPath(new URL('./index.html', import.meta.url)),
      docs: fileURLToPath(new URL('./docs/index.html', import.meta.url)),
      console: fileURLToPath(new URL('./app/index.html', import.meta.url)),
    } },
    outDir: fileURLToPath(new URL('../../dist/services/web/client', import.meta.url)),
    emptyOutDir: true,
  },
});
