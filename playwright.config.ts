import { defineConfig } from '@playwright/test';

const url = `http://localhost:${process.env['VIDR_PORT'] ?? 4173}/editor/`;

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/media.ts',
  timeout: 120_000,
  fullyParallel: false,
  // Each worker takes one spec file at a time; the preview server is shared.
  workers: 4,
  use: {
    baseURL: url,
    // Real Chrome: Playwright's own Chromium build has no H.264 or AAC.
    channel: 'chrome',
    headless: true,
    viewport: { width: 1600, height: 950 },
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] },
  },
  webServer: {
    command: 'npm run build && npm run preview',
    url,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
