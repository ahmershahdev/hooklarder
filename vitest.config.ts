import { configDefaults, defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

export default defineConfig({
  test: {
    maxWorkers: 4,
    projects: [
      { test: { name: 'node', exclude: [...configDefaults.exclude, '**/*.browser.test.tsx'] } },
      {
        optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
        test: {
          name: 'browser',
          testTimeout: 45_000,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
          include: ['services/web/src/**/*.browser.test.tsx'],
          browser: { enabled: true, headless: true, provider: playwright(), instances: [{ browser: 'chromium' }] },
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/**/*.{ts,tsx}', 'services/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', '**/*.d.ts'],
      reporter: ['text', 'json-summary', 'json', 'html'],
      thresholds: process.env.CI || (process.env.HOOKLARDER_TEST_MONGODB_URI && process.env.HOOKLARDER_TEST_NATS_URL) ? {
        branches: 100,
        statements: 100,
        functions: 100,
        lines: 100,
        perFile: true,
      } : { branches: 71, statements: 70, functions: 67, lines: 71 },
    },
  },
});
