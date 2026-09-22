import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/public',
  retries: 0,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:5175',
    launchOptions: process.env['PLAYWRIGHT_CHROME_PATH'] ? { executablePath: process.env['PLAYWRIGHT_CHROME_PATH'] } : undefined,
  },
  webServer: {
    command: 'npm run dev --prefix frontend -- --host 127.0.0.1 --port 5175',
    url: 'http://127.0.0.1:5175/track/test-token',
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
  },
});
