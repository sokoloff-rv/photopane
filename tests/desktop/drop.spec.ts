import { test, expect, chromium, type Browser } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { localPort, stopApp } from './launch';

const run = promisify(execFile);

test('Windows desktop: files dropped on the window keep their files, Ctrl+S writes into them', async () => {
  test.skip(process.platform !== 'win32', 'Requires the Windows PhotoPane executable and WebView2.');
  const executable = resolve(process.env.PP_DESKTOP_EXE || 'src-tauri/target/release/photopane.exe');
  const buildHint = `Cannot use the Windows executable at "${executable}". Build PhotoPane or set PP_DESKTOP_EXE.`;
  const binary = await stat(executable).catch(err => { throw new Error(buildHint, { cause: err }); });
  if (!binary.isFile()) throw new Error(buildHint);
  const { stdout } = await run('tasklist.exe', ['/FI', 'IMAGENAME eq photopane.exe', '/FO', 'CSV', '/NH']);
  // Tauri would hand the test launch to the running app, which may have the user's own documents open.
  expect(stdout.toLowerCase(), 'Close PhotoPane before running the desktop test').not.toContain('"photopane.exe"');

  const work = await mkdtemp(join(tmpdir(), 'photopane-desktop-'));
  // (the app's own folder for temporary files: this test's others, themselves in the system's one, are not in it)
  const files = join(work, 'Мои фото, 2026'), temp = join(work, 'temp');
  const photo = join(files, 'a photo.png'), other = join(files, 'other.png'), copy = join(temp, 'from an archive.png');
  let browser: Browser | undefined;
  try {
    const appPath = join(work, 'photopane.exe');
    await copyFile(executable, appPath);
    // (the portable version: the app's data stays in this test's folder)
    for (const dir of [join(work, 'PhotoPane Data'), files, temp]) await mkdir(dir);
    const port = await localPort();
    const endpoint = `http://127.0.0.1:${port}`;
    const offlineProxy = 'http://127.0.0.1:1';
    const app = spawn(appPath, [], {
      cwd: work, stdio: 'ignore',
      env: {
        ...process.env, TEMP: temp, TMP: temp,
        HTTP_PROXY: offlineProxy, HTTPS_PROXY: offlineProxy, NO_PROXY: 'localhost,127.0.0.1',
        WEBVIEW2_USER_DATA_FOLDER: join(work, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --proxy-server=${offlineProxy}`,
      },
    });
    const appClosed = new Promise<void>(done => app.once('close', () => done()));
    try {
      await expect.poll(() => fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(750) }).then(r => r.ok, () => false),
        { message: 'PhotoPane WebView2 startup', timeout: 25_000 }).toBe(true);
      browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
      const context = browser.contexts()[0];
      await context.addInitScript(() => {
        localStorage.setItem('pp.lang', 'en');
        localStorage.setItem('pp.settings', JSON.stringify({ autoUpdate: false }));
      });
      const page = context.pages()[0] ?? await context.waitForEvent('page', { timeout: 5000 });
      await page.reload();
      await expect(page.getByRole('button', { name: 'File', exact: true })).toBeVisible();
      const png = Buffer.from(await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 64; c.height = 48;
        const g = c.getContext('2d')!;
        g.fillStyle = '#1e468c'; g.fillRect(0, 0, 64, 48);
        return c.toDataURL('image/png').split(',')[1];
      }), 'base64');
      for (const f of [photo, other, copy]) await writeFile(f, png);

      // dropped as from Explorer: the web view gets the files by their paths, the page without them
      const devtools = await context.newCDPSession(page);
      const area = (await page.locator('.viewport:not(.hidden)').boundingBox())!;
      const at = { x: Math.round(area.x + area.width / 2), y: Math.round(area.y + area.height / 2) };
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
        await devtools.send('Input.dispatchDragEvent', { type, ...at, data: { items: [], files: [photo, copy, other], dragOperationsMask: 1 } });
      }
      const names = page.locator('.tabs-list .tab-name');
      // the tab says which are tied to their files; the temporary copy is not, and is unsaved
      await expect(names).toHaveText(['a photo', 'from an archive •', 'other']);
      expect(await page.locator('.tab').evaluateAll(l => l.map(e => e.querySelector('.tab-ext')?.getAttribute('data-ext') ?? ''))).toEqual(['.png', '', '.png']);

      const invert = async () => {
        await page.getByRole('button', { name: 'Filters', exact: true }).click();
        await page.locator('.menu.open .mi-label', { hasText: /^Invert/ }).click();
        await page.locator('.dlg', { has: page.locator('.dlg-title', { hasText: /^Invert$/ }) }).getByRole('button', { name: 'OK', exact: true }).click();
      };
      await names.first().click();
      await invert();
      await expect(names.first()).toHaveText('a photo •');
      await page.keyboard.press('Control+s');
      await expect(names.first()).toHaveText('a photo');
      await expect(page.locator('.dlg')).toHaveCount(0);
      const color = async (file: string) => page.evaluate(async b => {
        const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b)).blob());
        const c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height;
        const g = c.getContext('2d')!;
        g.drawImage(bmp, 0, 0);
        return [bmp.width, bmp.height, ...g.getImageData(32, 24, 1, 1).data];
      }, (await readFile(file)).toString('base64'));
      const saved = await color(photo);
      expect(saved.slice(0, 2)).toEqual([64, 48]);
      [225, 185, 115, 255].forEach((v, i) => expect(Math.abs(saved[2 + i] - v)).toBeLessThanOrEqual(2));
      expect(await readFile(other)).toEqual(png);
      expect((await readdir(files)).sort()).toEqual(['a photo.png', 'other.png']);

      // Ctrl+S in the copy's document asks where to
      await names.nth(1).click();
      await invert();
      await page.keyboard.press('Control+s');
      await expect(page.locator('.dlg-title', { hasText: 'Save As' })).toBeVisible();
      expect(await readFile(copy)).toEqual(png);
    } finally {
      await stopApp(app, appClosed);
      await browser?.close().catch(() => {});
    }
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  }
});
