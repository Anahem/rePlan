import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;

// End-to-end tests run against the production server serving the built PWA
// (`pnpm test:e2e` from the repo root builds first).
export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
  },
  projects: [
    {
      // iPhone viewport, touch and user agent. Chromium stands in for WebKit
      // in the cloud and CI (DECISIONS.md #7).
      name: 'iphone',
      use: { ...devices['iPhone 15'], browserName: 'chromium' },
    },
  ],
  webServer: {
    command: 'node ../server/dist/index.js',
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    env: { PORT: String(PORT), DATA_DIR: ':memory:', LOG_LEVEL: 'warn' },
  },
});
