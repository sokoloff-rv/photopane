import { test, expect, chromium, type Browser } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { localPort, stopApp } from './launch';

const run = promisify(execFile);

/** Puts into the system clipboard a w × h picture, or text (what it held before is replaced). */
async function systemClipboard(what: { picture: [number, number] } | { text: string }) {
  const script = 'picture' in what
    ? `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = New-Object System.Drawing.Bitmap ${what.picture[0]}, ${what.picture[1]}; [System.Windows.Forms.Clipboard]::SetImage($b); $b.Dispose()`
    : `Set-Clipboard -Value '${what.text.replace(/'/g, "''")}'`;
  await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { timeout: 15_000 });
}

/**
 * The clipboard in the Windows app, in a fresh WebView2 profile, where nothing has been asked or given yet. File → New
 * offers the size of the picture in the clipboard first, read by PhotoPane itself (clipboard_image_size, main.rs).
 * File → New from Clipboard reads it through the page, which PhotoPane allows its own web origin to
 * (allow_clipboard_read, main.rs): left to WebView2, the reading was asked for in a window of the web view's own, on
 * behalf of "http://tauri.localhost", and with no one to answer it here, no picture ever came. The test replaces what
 * the system clipboard holds.
 */
test('Windows desktop: File → New offers the clipboard picture\'s size first, and New from Clipboard reads it with nothing asked', async () => {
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
  let browser: Browser | undefined;
  try {
    await copyFile(executable, appPath);
    // (the portable version: the app's data stays in this test's folder)
    await mkdir(join(work, 'PhotoPane Data'));
    await systemClipboard({ picture: [250, 40] });
    const port = await localPort();
    const endpoint = `http://127.0.0.1:${port}`;
    // Keep requests offline even before Playwright has connected, including the native updater.
    const offlineProxy = 'http://127.0.0.1:1';
    const app = spawn(appPath, [], {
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
      // (in English from here on)
      await page.reload();
      await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
      await page.bringToFront();

      // PhotoPane's own page may read the clipboard: given by PhotoPane at start, nothing asked
      const permission = () => page.evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-read' as PermissionName })).state);
      await expect.poll(permission, { message: 'clipboard-read allowed to the page' }).toBe('granted');

      const newDocument = page.locator('.dlg', { has: page.locator('.dlg-title', { hasText: /^New Document$/ }) });
      const width = newDocument.locator('.form-row', { has: page.locator('label', { hasText: /^Width$/ }) }).locator('input.num-input');
      await page.keyboard.press('Control+n');
      await expect(newDocument).toBeVisible();
      await expect(newDocument.locator('.preset-row .chip').first()).toHaveText('Clipboard 250×40');
      await expect(width).toHaveValue('250');
      await page.keyboard.press('Escape');
      await expect(newDocument).toHaveCount(0);

      // File → New from Clipboard: the picture, read at once
      await page.keyboard.press('Control+Alt+n');
      await expect(page.locator('.tab-name', { hasText: /^Untitled/ })).toHaveCount(1);
      await page.keyboard.press('Control+Alt+i');
      const imageSize = page.locator('.dlg', { has: page.locator('.dlg-title', { hasText: /^Image Size$/ }) });
      await expect(imageSize).toContainText('250 × 40 px');
      await page.keyboard.press('Escape');
      await expect(imageSize).toHaveCount(0);

      // text copied since: no Clipboard preset
      await systemClipboard({ text: 'words' });
      await page.keyboard.press('Control+n');
      await expect(newDocument).toBeVisible();
      await expect(newDocument.locator('.preset-row .chip').first()).toHaveText('Full HD 1920×1080');
      await expect(newDocument.locator('.preset-row .chip.clip')).toHaveCount(0);
      await page.keyboard.press('Escape');
      expect(errors.map(String)).toEqual([]);
    } finally {
      await stopApp(app, appClosed).catch(err => console.error('PhotoPane test cleanup:', err));
      await browser?.close().catch(() => {});
    }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(err => console.error('PhotoPane test cleanup:', err));
  }
});
