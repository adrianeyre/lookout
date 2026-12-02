import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/shared', 'apps/server', 'apps/web', 'site', 'scripts'],
    // `pnpm test --coverage` (CI) writes coverage/lcov.info, which each test shard sends to
    // Codecov to merge.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      include: ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.ts'],
      exclude: ['**/*.test.{ts,tsx}', '**/pen-test/**'],
    },
  },
});
