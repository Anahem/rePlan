import { defineConfig, devices } from '@playwright/test';
import { AUTH_STATE_FILE, E2E_ORIGIN, E2E_PORT, E2E_SETUP_TOKEN } from './e2e/constants';

const iphone = { ...devices['iPhone 15'], browserName: 'chromium' as const };

// End-to-end tests run against the production server serving the built PWA
// (`pnpm test:e2e` from the repo root builds first). One in-memory database is
// shared by every test, so they run one at a time.
export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  fullyParallel: false,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    // WebAuthn needs a host name, not an IP: localhost is a secure context.
    baseURL: E2E_ORIGIN,
  },
  projects: [
    {
      // First-run setup: registers the passkey and saves the signed-in state.
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: iphone,
    },
    {
      // iPhone viewport, touch and user agent. Chromium stands in for WebKit
      // in the cloud and CI (DECISIONS.md #7).
      name: 'iphone',
      use: { ...iphone, storageState: AUTH_STATE_FILE },
      dependencies: ['setup'],
    },
  ],
  webServer: {
    command: 'node ../server/dist/index.js',
    url: `${E2E_ORIGIN}/api/health`,
    // Always a fresh in-memory database, so setup runs from scratch.
    reuseExistingServer: false,
    env: {
      PORT: String(E2E_PORT),
      DATA_DIR: ':memory:',
      LOG_LEVEL: 'warn',
      ORIGIN: E2E_ORIGIN,
      SETUP_TOKEN: E2E_SETUP_TOKEN,
      AI_MOCK: '1',
    },
  },
});
