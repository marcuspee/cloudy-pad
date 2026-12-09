import { defineConfig } from '@playwright/test';

// Uses the Chrome already installed at $CHROME_PATH. Never downloads browsers.
// By default the tests start their own static server. Set PAD_URL to test an
// already running site instead, e.g. the Docker container:
//   PAD_URL=http://localhost:8080 npm test
const external = process.env.PAD_URL;

export default defineConfig({
  testDir: 'tests',
  timeout: 90_000,
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: external ?? 'http://127.0.0.1:4173',
    trace: 'off',
    launchOptions: {
      executablePath: process.env.CHROME_PATH,
      args: ['--no-sandbox'],
    },
  },
  webServer: external
    ? undefined
    : {
        command: 'node tests/server.mjs',
        url: 'http://127.0.0.1:4173/',
        reuseExistingServer: true,
      },
});
