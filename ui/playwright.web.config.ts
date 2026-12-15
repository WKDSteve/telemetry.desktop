// Playwright setup of the tests of the web variant: the `e2e-web` specs open the single-file page from disk in the
// system's Chrome (`channel`), so nothing is downloaded. `pnpm web:build` makes the file first.

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e-web',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  reporter: 'list',
  outputDir: 'test-results-web',
  use: {
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'off',
    video: 'off',
  },
});
