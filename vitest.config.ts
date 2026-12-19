import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    maxWorkers: 4,
    coverage: {
      provider: 'v8',
      include: ['packages/**/*.{ts,tsx}', 'services/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', '**/*.d.ts'],
      reporter: ['text', 'json-summary', 'json', 'html'],
      thresholds: {
        branches: 49,
        statements: 48,
        functions: 47,
        lines: 49,
      },
    },
  },
});
