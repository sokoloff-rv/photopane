import { defineConfig } from '@playwright/test';

// The Windows executable and WebView2 are supplied by the desktop build, separately from the browser suite.
export default defineConfig({
  testDir: '.',
  outputDir: '../../node_modules/.cache/pp-desktop-results',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { actionTimeout: 5000 },
});
