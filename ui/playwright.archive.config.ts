// The acceptance sheet against a real telemetry archive (e2e-archive): local only, never in the hosted CI, because the
// archive is private. `pnpm web:build` makes the page first. Without an archive the sheet ends n/a.

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e-archive',
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  reporter: 'list',
  outputDir: 'test-results-archive',
  use: {
    channel: 'chrome',
    // No traces or screenshots: they would copy private data into the repository's working tree.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
