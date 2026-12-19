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
        branches: 80,
        statements: 82,
        functions: 91,
        lines: 85,
      } : { branches: 65, statements: 62, functions: 65, lines: 63 },
    },
  },
});
