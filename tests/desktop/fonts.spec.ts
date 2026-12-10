import { test, expect, chromium, type Browser } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { textPsdFile } from '../helpers/psd';
import { localPort, stopApp } from './launch';

const run = promisify(execFile);
/** the font of the PSD's text: on no computer */
const PS_NAME = 'QzxTestFace-Regular';

/**
 * A PSD whose font the web view cannot see by name: PhotoPane asks for access to the computer's fonts in its own
 * window, and gives it itself (allow_local_fonts, main.rs). Left to WebView2, the access was asked a second time, in a
 * window of the web view's own on behalf of "http://tauri.localhost", and the fonts were read only once that was
 * answered: with no one to answer it here, the result never came. In a fresh WebView2 profile, where nothing has been
 * asked or given yet.
 */
test('Windows desktop: the fonts of a PSD are read right after PhotoPane\'s own question, which is remembered', async () => {
  test.skip(process.platform !== 'win32', 'Requires the Windows PhotoPane executable and WebView2.');
  const executable = resolve(process.env.PP_DESKTOP_EXE || 'src-tauri/target/release/photopane.exe');
  const buildHint = `Cannot use the Windows executable at "${executable}". Build PhotoPane or set PP_DESKTOP_EXE.`;
  const binary = await stat(executable).catch(err => { throw new Error(buildHint, { cause: err }); });
  if (!binary.isFile()) throw new Error(buildHint);

  const { stdout } = await run('tasklist.exe', ['/FI', 'IMAGENAME eq photopane.exe', '/FO', 'CSV', '/NH']);
  // Tauri would hand the test launch to the running app, which may have the user's own documents open.
  expect(stdout.toLowerCase(), 'Close PhotoPane before running the desktop test').not.toContain('"photopane.exe"');

  const work = await mkdtemp(join(tmpdir(), 'photopane-desktop-'));
  const appPath = join(work, 'photopane.exe');
  const psd = join(work, 'fonts.psd');
  let browser: Browser | undefined;
  try {
    await copyFile(executable, appPath);
    // (the portable version: the app's data stays in this test's folder)
    await mkdir(join(work, 'PhotoPane Data'));
    await writeFile(psd, textPsdFile({ font: PS_NAME }));
    const port = await localPort();
    const endpoint = `http://127.0.0.1:${port}`;
    // Keep requests offline even before Playwright has connected, including the native updater.
    const offlineProxy = 'http://127.0.0.1:1';
    const app = spawn(appPath, [psd], {
      cwd: work, stdio: 'ignore',
      env: {
        ...process.env,
        HTTP_PROXY: offlineProxy, HTTPS_PROXY: offlineProxy, NO_PROXY: 'localhost,127.0.0.1',
        WEBVIEW2_USER_DATA_FOLDER: join(work, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --proxy-server=${offlineProxy}`,
      },
    });
    let spawnError: Error | undefined;
    app.on('error', (err: Error) => { spawnError = err; });
    const appClosed = new Promise<void>(done => app.once('close', () => done()));
    try {
      await expect.poll(async () => {
        if (spawnError) throw spawnError;
        if (app.exitCode !== null) throw new Error(`PhotoPane exited before WebView2 was ready (${app.exitCode})`);
        return fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(750) }).then(r => r.ok, () => false);
      }, { message: 'PhotoPane WebView2 startup', timeout: 25_000 }).toBe(true);
      browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
      const context = browser.contexts()[0];
      await context.addInitScript(() => {
        localStorage.setItem('pp.lang', 'en');
        localStorage.setItem('pp.settings', JSON.stringify({ autoUpdate: false }));
      });
      const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 5000 });
      const errors: Error[] = [];
      page.on('pageerror', e => errors.push(e));
      const tab = page.locator('.tab-name', { hasText: /^fonts/ });
      await expect(tab).toBeVisible();
      // (in English from here on; the file opens again, as PhotoPane was started with it)
      await page.reload();
      await expect(tab).toBeVisible();

      const question = page.locator('.dlg', { has: page.locator('.dlg-title', { hasText: /^Document fonts$/ }) });
      await expect(question).toBeVisible();
      await expect(question).toContainText(PS_NAME);
      await expect(question).not.toContainText(/browser/i);
      const permission = () => page.evaluate(async () => (await navigator.permissions.query({ name: 'local-fonts' as PermissionName })).state);
      expect(await permission()).toBe('prompt');
      await question.getByRole('button', { name: 'Allow font access', exact: true }).click();
      // the fonts were read at once (the font is on no computer): WebView2 asked nothing
      const notFound = page.locator('.toast', { hasText: `Fonts not found on this computer: ${PS_NAME}` });
      await expect(notFound).toBeVisible();
      await expect(question).toHaveCount(0);
      expect(await permission()).toBe('granted');

      // the web view's profile keeps it: the file opened again asks nothing, its fonts are looked for at once
      await page.reload();
      await expect(tab).toBeVisible();
      await expect(notFound).toBeVisible();
      await expect(question).toHaveCount(0);
      expect(errors.map(String)).toEqual([]);
    } finally {
      await stopApp(app, appClosed).catch(err => console.error('PhotoPane test cleanup:', err));
      await browser?.close().catch(() => {});
    }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(err => console.error('PhotoPane test cleanup:', err));
  }
});
