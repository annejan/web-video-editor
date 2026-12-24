import { defineConfig } from '@playwright/test';

const url = `http://localhost:${process.env['VIDR_PORT'] ?? 4173}/editor/`;

/** Only the runner and the checks are Playwright's: see browser.ts for how Firefox is driven. */
export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results/firefox',
  globalSetup: '../e2e/media.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  // Each worker has a Firefox of its own.
  workers: 3,
  use: { baseURL: url },
  webServer: {
    command: 'npm run build && npm run preview',
    cwd: '../..',
    url,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
