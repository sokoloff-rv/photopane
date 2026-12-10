import { test, expect, chromium, type Browser, type Page } from '@playwright/test';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const width = 64, height = 48;
const original = [30, 70, 140, 255];
const inverted = [225, 185, 115, 255];
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const run = promisify(execFile);

function syntheticPng() {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6; // 8-bit RGBA
  const stride = 1 + width * 4;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) rows.fill(Buffer.from(original), y * stride + 1, (y + 1) * stride);
  // the top left pixel is transparent: a PNG keeps that, a JPEG under the PNG's name would not
  rows.fill(0, 1, 5);
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A PNG file's size, colour type and pixels (8-bit RGB or RGBA, not interlaced, as a canvas writes it), read here
 * rather than by the app: what is on the disk. Fails for anything that is not a PNG.
 */
function readPng(file: Buffer) {
  expect(file.subarray(0, 8), 'PNG signature').toEqual(PNG_SIGNATURE);
  let ihdr: Buffer | undefined;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= file.length;) {
    const size = file.readUInt32BE(at), type = file.toString('latin1', at + 4, at + 8);
    const data = file.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + size;
  }
  if (!ihdr) throw new Error('PNG without IHDR');
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4), colorType = ihdr[9];
  expect({ depth: ihdr[8], interlace: ihdr[12] }).toEqual({ depth: 8, interlace: 0 });
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`PNG colour type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat)), stride = w * channels, px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error(`PNG filter ${filter}`);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const predicted = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      px[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predicted) & 255;
    }
  }
  const pixel = (x: number, y: number) => {
    const i = (y * w + x) * channels;
    return channels === 4 ? [...px.subarray(i, i + 4)] : [...px.subarray(i, i + 3), 255];
  };
  return { width: w, height: h, colorType, pixel };
}

/** The largest difference of two colours in one channel. */
const difference = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

async function localPort() {
  const server = createServer();
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(err => {
        if (err) reject(err);
        else if (!address || typeof address === 'string') reject(new Error('Could not allocate a WebView2 port'));
        else resolve(address.port);
      });
    });
  });
}

async function shownColor(page: Page, expected: number[]) {
  await expect.poll(() => page.locator('.vp-main:visible').evaluate((canvas: HTMLCanvasElement, target) => {
    const data = canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
    return Math.max(...data.map((value, channel) => Math.abs(value - target[channel])));
  }, expected)).toBeLessThanOrEqual(2);
}

async function stopApp(app: ChildProcess, closed: Promise<void>) {
  if (app.pid && app.exitCode === null && app.signalCode === null) {
    // Stop the copy launched by this test and its WebView2 processes before removing the profile.
    try {
      await run('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { timeout: 5000 });
    } catch (err) {
      if (app.exitCode === null && app.signalCode === null) {
        if (app.kill()) await closed;
        throw err;
      }
    }
  }
  await closed;
}

test('Windows desktop Ctrl+S updates the original PNG and PhotoPane can reopen it', async () => {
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
  const files = join(work, 'images');
  const photo = join(files, 'native-save.png');
  let browser: Browser | undefined;
  let testFailed = false;
  const cleanupErrors: unknown[] = [];
  const cleanup = async (operation: Promise<unknown>) => {
    try { await operation; } catch (err) { cleanupErrors.push(err); }
  };
  try {
    await copyFile(executable, appPath);
    // The portable directory also keeps the Rust side's app data in this test directory.
    await mkdir(join(work, 'PhotoPane Data'));
    await mkdir(files);
    const input = syntheticPng();
    // (the reader of the saved file reads the test's own one right)
    const fixture = readPng(input);
    expect(fixture.pixel(0, 0)).toEqual([0, 0, 0, 0]);
    expect(fixture.pixel(width >> 1, height >> 1)).toEqual(original);
    await writeFile(photo, input);
    const port = await localPort();
    const endpoint = `http://127.0.0.1:${port}`;
    // Keep requests offline even before Playwright has connected, including the native updater.
    const offlineProxy = 'http://127.0.0.1:1';
    const app = spawn(appPath, [photo], {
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
      await expect(page.locator('.tab-name', { hasText: /^native-save$/ })).toBeVisible();
      await page.reload();
      const tab = page.locator('.tab-name', { hasText: /^native-save/ });
      await expect(tab).toHaveText('native-save');
      await shownColor(page, original);

      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      await page.locator('.menu.open .mi-label', { hasText: /^Invert/ }).click();
      await page.locator('.dlg', { has: page.locator('.dlg-title', { hasText: /^Invert$/ }) })
        .getByRole('button', { name: 'OK', exact: true }).click();
      await expect(tab).toHaveText('native-save •');
      await expect(readFile(photo)).resolves.toEqual(input);
      await page.keyboard.press('Control+s');
      await expect(page.locator('.toast', { hasText: /^Saved$/ })).toBeVisible();
      await expect(tab).toHaveText('native-save');
      await expect(readdir(files)).resolves.toEqual(['native-save.png']);
      const saved = await readFile(photo);
      expect(saved).not.toEqual(input);
      // a PNG still (not another format under its name), with its transparency and the inverted colour
      const png = readPng(saved);
      expect({ width: png.width, height: png.height, colorType: png.colorType }).toEqual({ width, height, colorType: 6 });
      expect(png.pixel(0, 0)[3]).toBe(0);
      expect(difference(png.pixel(width >> 1, height >> 1), inverted)).toBeLessThanOrEqual(2);

      // Startup opens the same file from disk again using the native filesystem plugin.
      await page.reload();
      await expect(tab).toHaveText('native-save');
      await shownColor(page, inverted);
      expect(errors.map(String)).toEqual([]);
    } finally {
      await cleanup(stopApp(app, appClosed));
      if (browser) await cleanup(browser.close());
    }
  } catch (err) {
    testFailed = true;
    throw err;
  } finally {
    await cleanup(rm(work, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }));
    if (cleanupErrors.length) {
      const message = `PhotoPane test cleanup failed: ${cleanupErrors.map(String).join('\n')}`;
      if (testFailed) console.error(message);
      else throw new AggregateError(cleanupErrors, message);
    }
  }
});
