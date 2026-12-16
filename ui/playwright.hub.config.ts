// Playwright setup of the tests of the page the hub serves: the `e2e-hub` specs start the program of this repository
// (`target/debug/telemetry-hub`, with the page of `pnpm build` in it) against an archive of synthetic files and open
// its page in the system's Chrome (`channel`), so nothing is downloaded.

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e-hub',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  reporter: 'list',
  outputDir: 'test-results-hub',
  use: {
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'off',
    video: 'off',
  },
});
