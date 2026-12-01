import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['backend/src/**/*.integration.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
