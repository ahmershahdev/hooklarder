import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const upstream = process.env.API_INTERNAL_URL;
const proxy = upstream ? { '/api': { target: upstream, changeOrigin: true } } : undefined;

export default defineConfig({
  html: { cspNonce: '__HOOKLARDER_NONCE__' },
  ...(proxy ? { server: { proxy }, preview: { proxy } } : {}),
  root: fileURLToPath(new URL('.', import.meta.url)),
  build: {
    outDir: fileURLToPath(new URL('../../dist/services/web/client', import.meta.url)),
    emptyOutDir: true,
  },
});
