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
      thresholds: process.env.CI ? {
        branches: 68,
        statements: 71,
        functions: 73,
        lines: 73,
      } : { branches: 52, statements: 50, functions: 47, lines: 51 },
    },
  },
});
