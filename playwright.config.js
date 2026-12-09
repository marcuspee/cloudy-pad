import { defineConfig } from '@playwright/test';

// Uses the Chrome already installed at $CHROME_PATH. Never downloads browsers.
export default defineConfig({
  testDir: 'tests',
  timeout: 90_000,
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'off',
    launchOptions: {
      executablePath: process.env.CHROME_PATH,
      args: ['--no-sandbox'],
    },
  },
  webServer: {
    command: 'node tests/server.mjs',
    url: 'http://127.0.0.1:4173/',
    reuseExistingServer: true,
  },
});
