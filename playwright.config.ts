import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5273',
    acceptDownloads: true,
    trace: 'on-first-retry',
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
      },
    },
  ],
  webServer: [
    {
      command: 'node e2e/server-runner.mjs',
      url: 'http://127.0.0.1:3241/health',
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'npm exec --workspace=@apitester/web -- vite --config ../../e2e/vite-e2e.config.ts',
      url: 'http://127.0.0.1:5273',
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
