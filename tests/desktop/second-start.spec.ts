import { test, expect, chromium, type Browser } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { localPort, stopApp } from './launch';

const run = promisify(execFile);

/**
 * A picture double-clicked in Explorer while PhotoPane runs: Windows starts the program again with its path, that copy
 * hands the path to the one running and ends. A file open already is shown in its tab, however its path is written. One
 * in the folder for temporary files (a letter's attachment) opens without a file of its own. One that another program has
 * written anew since is read again into its tab.
 */
test('Windows desktop: PhotoPane started again with a file that is open shows its tab, with another opens it', async () => {
  test.skip(process.platform !== 'win32', 'Requires the Windows PhotoPane executable and WebView2.');
  const executable = resolve(process.env.PP_DESKTOP_EXE || 'src-tauri/target/release/photopane.exe');
  const buildHint = `Cannot use the Windows executable at "${executable}". Build PhotoPane or set PP_DESKTOP_EXE.`;
  const binary = await stat(executable).catch(err => { throw new Error(buildHint, { cause: err }); });
  if (!binary.isFile()) throw new Error(buildHint);
  const { stdout } = await run('tasklist.exe', ['/FI', 'IMAGENAME eq photopane.exe', '/FO', 'CSV', '/NH']);
  // Tauri would hand the test launch to the running app, which may have the user's own documents open.
  expect(stdout.toLowerCase(), 'Close PhotoPane before running the desktop test').not.toContain('"photopane.exe"');

  const work = await mkdtemp(join(tmpdir(), 'photopane-desktop-')), files = join(work, 'Мои фото, 2026'), temp = join(work, 'temp');
  const photo = join(files, 'a photo.png'), other = join(files, 'other.png'), copy = join(temp, 'from a letter.png');
  let browser: Browser | undefined;
  try {
    const appPath = join(work, 'photopane.exe');
    await copyFile(executable, appPath);
    // (the portable version: the app's data stays in this test's folder)
    for (const dir of [join(work, 'PhotoPane Data'), files, temp]) await mkdir(dir);
    // a grey picture of 2 × 2 pixels
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGNoAAMGCAUAKg4GARWeQtcAAAAASUVORK5CYII=', 'base64');
    for (const f of [photo, other, copy]) await writeFile(f, png);
    const port = await localPort(), endpoint = `http://127.0.0.1:${port}`, offlineProxy = 'http://127.0.0.1:1';
    const start = (file: string) => spawn(appPath, [file], {
      cwd: work, stdio: 'ignore',
      env: {
        // (the app's own folder for temporary files: this test's others, themselves in the system's one, are not in it)
        ...process.env, TEMP: temp, TMP: temp,
        HTTP_PROXY: offlineProxy, HTTPS_PROXY: offlineProxy, NO_PROXY: 'localhost,127.0.0.1',
        WEBVIEW2_USER_DATA_FOLDER: join(work, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --proxy-server=${offlineProxy}`,
      },
    });
    const app = start(photo);
    const appClosed = new Promise<void>(done => app.once('close', () => done()));
    /** Started once more; it ends by itself, having told the first one. */
    const again = async (file: string) => {
      const second = start(file);
      const code = await Promise.race([new Promise<number | null>(done => second.once('close', done)), new Promise<'runs'>(done => setTimeout(() => done('runs'), 15_000))]);
      if (code === 'runs') second.kill();
      expect(code, 'the second start ends by itself').toBe(0);
    };
    try {
      await expect.poll(() => fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(750) }).then(r => r.ok, () => false),
        { message: 'PhotoPane WebView2 startup', timeout: 25_000 }).toBe(true);
      browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
      const context = browser.contexts()[0];
      const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 5000 });
      const names = page.locator('.tabs-list .tab-name'), shown = page.locator('.tabs-list .tab.on .tab-name');
      await expect(names).toHaveText(['a photo']);
      await again(other);
      await expect(names).toHaveText(['a photo', 'other']);
      await expect(shown).toHaveText('other');
      // the first one again, then as Windows may write it too
      for (const path of [photo, photo.toUpperCase(), join(files, '..', 'Мои фото, 2026', 'a photo.png').replaceAll('\\', '/')]) {
        await names.last().click();
        await expect(shown).toHaveText('other');
        await again(path);
        await expect(shown, path).toHaveText('a photo');
        await expect(names, path).toHaveText(['a photo', 'other']);
      }
      await writeFile(photo, Buffer.from(await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 5; c.height = 4;
        return c.toDataURL('image/png').split(',')[1];
      }), 'base64'));
      await names.last().click();
      await again(photo);
      await expect(shown).toHaveText('a photo');
      await expect(page.locator('.statusbar')).toContainText('5 × 4');
      await expect(names).toHaveText(['a photo', 'other']);
      await again(copy);
      await expect(names).toHaveText(['a photo', 'other', 'from a letter']);
      expect(await page.locator('.tab').evaluateAll(l => l.map(e => e.querySelector('.tab-ext')?.getAttribute('data-ext') ?? ''))).toEqual(['.png', '.png', '']);
    } finally {
      await stopApp(app, appClosed);
      await browser?.close().catch(() => {});
    }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
