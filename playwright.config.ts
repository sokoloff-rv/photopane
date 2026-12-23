import { defineConfig, devices } from '@playwright/test';

// Browser tests (npm run test:e2e): the editor in Chromium and WebKit. The app is built once with the test access
// switched on (VITE_TEST_HOOKS=1, see src/testhooks.ts) into node_modules/.cache/pp-test-<port> and served from there: a built page starts
// several times faster than the dev server's, and it is the bundled code that is tested. Nothing here uses the
// network or a video card.
const port = Number(process.env.PP_TEST_PORT) || 5394;
const ci = !!process.env.CI;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 2 : undefined,
  timeout: 60_000,
  // (less than the job's timeout-minutes in .github/workflows/tests.yml)
  globalTimeout: ci ? 35 * 60_000 : undefined,
  reporter: ci ? [['github'], ['list'], ['./tests/e2e/watch-reporter.ts']] : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    trace: 'on-first-retry',
  },
  // (Desktop Chrome has one device pixel to a CSS pixel, Desktop Safari two, as a Mac's screen: both are wanted)
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `node tests/e2e/serve.mjs ${port}`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
