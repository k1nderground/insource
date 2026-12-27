import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'scripts/e2e',
  testMatch: [
    'chat.spec.mjs',
    'support.spec.mjs',
    'exports.spec.mjs',
    'notifications.spec.mjs',
    'subscriptions.spec.mjs',
    'payments.spec.mjs',
    'workspace.spec.mjs',
    'organization-ui.spec.mjs',
    'workbench.spec.mjs',
  ],
  workers: 1,
  retries: 0,
  timeout: 90000,
  reporter: 'list',
  outputDir: '.test-runtime/playwright',
  use: {
    actionTimeout: 10000,
    navigationTimeout: 15000,
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    headless: true,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
