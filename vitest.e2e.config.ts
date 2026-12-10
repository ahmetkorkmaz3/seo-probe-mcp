import { defineConfig } from 'vitest/config';

// The e2e tests start a real Chrome and the built server. Run `npm run build` first.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.test.ts'],
    testTimeout: 120_000,
    fileParallelism: false,
  },
});
