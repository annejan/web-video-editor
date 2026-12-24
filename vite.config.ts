import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { releaseInfo, releaseInfoPlugin } from './build/release-info.ts';

// The exact policy vidr.nl sends. `vite preview` serves the build under it, so the
// end-to-end tests fail if the app starts to need something the site forbids.
export const PRODUCTION_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export default defineConfig({
  base: '/editor/',
  plugins: [react(), releaseInfoPlugin()],
  define: { __RELEASE__: JSON.stringify(releaseInfo) },
  build: {
    target: 'es2023',
    // Never inline assets as data: URLs, the policy blocks them.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  // VIDR_PORT lets several checkouts run their end-to-end tests at the same time.
  preview: { port: Number(process.env['VIDR_PORT'] ?? 4173), strictPort: true, headers: PRODUCTION_HEADERS },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
