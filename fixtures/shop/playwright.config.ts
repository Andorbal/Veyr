import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:4311' },
  webServer: {
    command: 'node src/server.ts',
    env: { PORT: '4311' },
    url: 'http://127.0.0.1:4311/api/products',
    reuseExistingServer: false,
  },
});
