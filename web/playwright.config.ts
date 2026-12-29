import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: 'e2e', timeout: 60_000, workers: 1, use: { baseURL: process.env.BASE_URL ?? 'http://localhost:3007', screenshot: 'only-on-failure', launchOptions: { executablePath: process.env.CHROME_PATH } } });
