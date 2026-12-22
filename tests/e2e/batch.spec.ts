import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, dialog, quartersFile, b64, unb64, decode, expectColor, QUARTERS } from './helpers';
import { exifSegment, withSegment, findExif, readExifSegment } from '../helpers/exif';

test('a browser without access to folders: the Batch window says so at once, in place of buttons that would do nothing, and names where it works', async ({ app, browserName }) => {
  // (Safari's engine has no such windows; Chromium has them, and they are taken away here)
  const has = () => app.evaluate(() => ['showDirectoryPicker', 'showOpenFilePicker'].map(k => k in window));
  expect(await has()).toEqual(browserName === 'webkit' ? [false, false] : [true, true]);
  const win = dialog(app, 'Batch Processing'), why = win.getByText('This browser gives no access to folders and files. Batch processing works in Chrome, Edge, and the PhotoPane desktop app.');
  const choose = win.getByRole('button', { name: /^Choose/ }), start = win.getByRole('button', { name: 'Process', exact: true });
  if (browserName !== 'webkit') {
    await app.evaluate(() => window.__photopane.run('batch'));
    await expect(choose).toHaveCount(2);
    await expect(why).toHaveCount(0);
    await expect(start).toBeEnabled();
    await app.keyboard.press('Escape');
    await expect(win).toHaveCount(0);
    await app.evaluate(() => { for (const k of ['showDirectoryPicker', 'showOpenFilePicker']) delete (window as unknown as Record<string, unknown>)[k]; });
    expect(await has()).toEqual([false, false]);
  }
  await app.evaluate(() => window.__photopane.run('batch'));
  await expect(why).toBeVisible();
  await expect(choose).toHaveCount(0);
  await expect(start).toBeDisabled();
  await expect(win).not.toContainText('once you choose the files');
  // (Enter in a field says it too)
  await win.locator('.batch-num').first().press('Enter');
  await expect(app.locator('.toast', { hasText: 'This browser gives no access to folders and files.' })).toBeVisible();
  await expect(win).toBeVisible();
});

test.describe('batch processing: one real picture', () => {
  test('a JPEG is reduced to the long side with its metadata and resolution kept; another format is written as that format', async ({ app }) => {
    const src = withSegment(unb64(await quartersFile(app, 200, 120, 'image/jpeg')), exifSegment({ orientation: 1, ppi: 240 }));
    const out = await app.evaluate(async b => {
      const pp = window.__photopane, { processImage, BATCH_DEFAULTS } = pp.internals.batch;
      const ops = { ...BATCH_DEFAULTS, resize: true, long: 100 };
      const jpeg = await processImage(pp.bytes(b), 'photo.JPG', ops);
      const png = await processImage(pp.bytes(b), 'photo.JPG', { ...ops, format: 'png' as const });
      return { jpeg: { name: jpeg.name, data: pp.base64(jpeg.data) }, png: { name: png.name, data: pp.base64(png.data) } };
    }, b64(src));
    expect(out.jpeg.name).toBe('photo.JPG');
    const jpeg = unb64(out.jpeg.data);
    const d = await decode(app, jpeg, [[10, 10], [90, 50]]);
    expect([d.width, d.height]).toEqual([100, 60]);
    expect(Math.abs(d.colors[0][0] - 224) < 16 && d.colors[0][2] < 60, `red quarter: ${d.colors[0]}`).toBe(true);
    const meta = readExifSegment(findExif(jpeg)!);
    expect([meta.make, meta.ppi, meta.nextIfd]).toEqual(['PhotoPane Test Camera', 240, 0]);

    expect(out.png.name).toBe('photo.png');
    const png = unb64(out.png.data);
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect((await decode(app, png)).width).toBe(100);
  });

  test('Batch Processing shows the updated resize labels and the info hint beside Correction', async ({ app }) => {
    await app.evaluate(() => window.__photopane.run('batch'));
    const dlg = dialog(app, 'Batch Processing');
    await expect(dlg.locator('.check', { hasText: 'Reduce by the long side' })).toBeVisible();
    await expect(dlg.locator('.check', { hasText: 'If the original is smaller, enlarge it' })).toBeVisible();
    const info = dlg.locator('.batch-info');
    await expect(info).toBeVisible();
    await expect(info).toHaveAttribute('data-tip', 'You can choose one of the presets saved earlier in Image → Adjust');

    // Russian labels and tooltip
    await app.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await app.evaluate(() => window.__photopane.run('batch'));
    const ruDlg = dialog(app, 'Пакетная обработка');
    await expect(ruDlg.locator('.check', { hasText: 'Уменьшить по длинной стороне' })).toBeVisible();
    await expect(ruDlg.locator('.check', { hasText: 'Если исходное изображение меньше, то увеличить' })).toBeVisible();
    await expect(ruDlg.locator('.batch-info')).toHaveAttribute(
      'data-tip',
      'Вы можете выбрать один из предварительно созданных пресетов в разделе Изображение → Коррекция',
    );
  });
});

/**
 * The browser cannot drive the system picker: the folder picker returns handles backed by the test's own folder
 * `source` (its files as they are now), the results going into `output` inside it.
 */
async function serveFolder(app: Page, source: string, output: string) {
  const filePath = (destination: boolean, name: string) => {
    if (!/^[a-z]+(?: \(\d+\))?\.png$/.test(name)) throw new Error(`Unexpected batch file name: ${name}`);
    return join(destination ? output : source, name);
  };
  await app.exposeFunction('readBatchFile', async (destination: boolean, name: string) => {
    try {
      return (await readFile(filePath(destination, name))).toString('base64');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  });
  await app.exposeFunction('writeBatchFile', (destination: boolean, name: string, data: string) =>
    writeFile(filePath(destination, name), unb64(data)));
  const entries = (await readdir(source, { withFileTypes: true })).map(e => ({ name: e.name, isFile: e.isFile() }));
  await app.evaluate(entries => {
    const disk = window as unknown as {
      readBatchFile(destination: boolean, name: string): Promise<string | null>;
      writeBatchFile(destination: boolean, name: string, data: string): Promise<void>;
    };
    const read = async (destination: boolean, name: string) => {
      const data = await disk.readBatchFile(destination, name);
      if (data === null) throw new DOMException(name, 'NotFoundError');
      return data;
    };
    const file = (destination: boolean, name: string) => ({
      kind: 'file',
      async getFile() {
        const data = await read(destination, name);
        return new File([window.__photopane.bytes(data) as BlobPart], name);
      },
      async createWritable() {
        let bytes: Uint8Array;
        return {
          async write(data: Uint8Array) { bytes = data; },
          async close() { await disk.writeBatchFile(destination, name, window.__photopane.base64(bytes)); },
        };
      },
    });
    const folder = {
      name: 'Photos',
      async *entries() {
        for (const { name, isFile } of entries) yield [name, isFile ? file(false, name) : { kind: 'directory' }];
      },
      async getDirectoryHandle(name: string, options: { create: boolean }) {
        if (name !== 'processed' || !options.create) throw new Error(`Unexpected output folder: ${name}`);
        return {
          async getFileHandle(name: string, options?: { create: boolean }) {
            if (!options?.create) await read(true, name);
            return file(true, name);
          },
        };
      },
    };
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => folder });
  }, entries);
}

test('Batch Processing resizes a folder into a separate folder, keeping originals and existing results', async ({ app }, testInfo) => {
  const source = testInfo.outputPath('Photos');
  const output = join(source, 'processed');
  await mkdir(output, { recursive: true });
  const originals = {
    'landscape.png': unb64(await quartersFile(app, 64, 48)),
    'portrait.png': unb64(await quartersFile(app, 48, 64)),
  };
  for (const [name, data] of Object.entries(originals)) await writeFile(join(source, name), data);
  await writeFile(join(output, 'landscape.png'), originals['landscape.png']);
  await writeFile(join(source, 'ignored.txt'), 'not an image');
  await serveFolder(app, source, output);

  await app.getByRole('button', { name: 'File', exact: true }).click();
  await app.locator('.menu.open .mi-label', { hasText: /^Batch Processing/ }).click();
  const batch = dialog(app, 'Batch Processing');
  await batch.getByRole('button', { name: 'Choose folder' }).click();
  await expect(batch.getByText('Images in "Photos": 2')).toBeVisible();
  await expect(batch.getByText('Files will be saved to: Photos/processed')).toBeVisible();
  const size = batch.locator('.batch-row', { hasText: 'Reduce by the long side' }).getByRole('textbox');
  await size.fill('32');
  await size.press('Tab');
  await batch.getByRole('button', { name: 'Process', exact: true }).click();
  // (processing is work, not a reaction of the interface: each picture is decoded, resized on the video card, set up on
  // first use, encoded and written through this test's files, which took up to ten seconds on a busy machine; so its
  // result, the files, is waited for, and the message comes right after the last one is written)
  await expect.poll(async () => (await readdir(output)).sort(), { timeout: 30_000 }).toEqual(['landscape (2).png', 'landscape.png', 'portrait.png']);
  await expect(app.locator('.toast', { hasText: 'Done. Images processed: 2' })).toBeVisible();

  for (const [name, bytes] of Object.entries(originals)) {
    expect(await readFile(join(source, name))).toEqual(bytes);
  }
  expect(await readFile(join(output, 'landscape.png'))).toEqual(originals['landscape.png']);
  const landscape = await decode(app, await readFile(join(output, 'landscape (2).png')), [[4, 4], [27, 19]]);
  const portrait = await decode(app, await readFile(join(output, 'portrait.png')), [[4, 4], [19, 27]]);
  expect([landscape.width, landscape.height]).toEqual([32, 24]);
  expect([portrait.width, portrait.height]).toEqual([24, 32]);
  for (const image of [landscape, portrait]) {
    expectColor(image.colors[0], QUARTERS.red);
    expectColor(image.colors[1], QUARTERS.yellow);
  }
});

test.describe('batch processing: a remembered long side it cannot make', () => {
  // (4294967297 px, from a settings file of an earlier 0.9.2 build: a canvas given that size wraps around to 1 px, and
  // the batch wrote 1 × 1 pictures, over the originals too)
  test('is refused before anything is written over the original', async ({ app }) => {
    const square = await quartersFile(app, 64, 64);
    const r = await app.evaluate(async b => {
      const pp = window.__photopane, { runBatch, BATCH_DEFAULTS } = pp.internals.batch;
      const written: { name: string; size: number }[] = [];
      const items = ['a.png', 'b.png'].map(name => ({
        name, read: async () => pp.bytes(b), write: async (data: Uint8Array, out: string) => { written.push({ name: out, size: data.length }); },
      }));
      const src = { kind: 'folder' as const, folder: 'Photos', items, outLabel: '', openOutput: async () => { throw new Error('no folder'); } };
      const ops = { ...BATCH_DEFAULTS, resize: true, enlarge: true, overwrite: true, long: 4294967297 };
      const res = await runBatch(src, ops, null, () => {}, () => false);
      return { written, done: res.done, errors: res.errors };
    }, square);
    expect(r.written).toEqual([]);
    expect(r.done).toBe(0);
    expect(r.errors.map(e => e.name)).toEqual(['a.png', 'b.png']);
    expect(r.errors[0].message).toContain('4294967297');
  });

  test('the window shows and uses the default instead, and no picture comes out 1 × 1', async ({ app }, testInfo) => {
    const source = testInfo.outputPath('Photos');
    const output = join(source, 'processed');
    await mkdir(output, { recursive: true });
    const originals = { 'square.png': unb64(await quartersFile(app, 64, 64)), 'wide.png': unb64(await quartersFile(app, 64, 48)) };
    for (const [name, data] of Object.entries(originals)) await writeFile(join(source, name), data);
    await serveFolder(app, source, output);
    await app.evaluate(() => {
      window.__photopane.app.settings.batch = { resize: true, enlarge: true, overwrite: false, long: 4294967297, quality: 1e9, format: 'png' };
    });

    await app.getByRole('button', { name: 'File', exact: true }).click();
    await app.locator('.menu.open .mi-label', { hasText: /^Batch Processing/ }).click();
    const batch = dialog(app, 'Batch Processing');
    await batch.getByRole('button', { name: 'Choose folder' }).click();
    await expect(batch.getByText('Images in "Photos": 2')).toBeVisible();
    await expect(batch.locator('.batch-row', { hasText: 'Reduce by the long side' }).getByRole('textbox')).toHaveValue('2000');
    await expect(batch.locator('.batch-quality input')).toHaveValue('90');
    await batch.getByRole('button', { name: 'Process', exact: true }).click();
    await expect.poll(async () => (await readdir(output)).sort(), { timeout: 30_000 }).toEqual(['square.png', 'wide.png']);
    await expect(app.locator('.toast', { hasText: 'Done. Images processed: 2' })).toBeVisible();

    for (const [name, bytes] of Object.entries(originals)) expect(await readFile(join(source, name))).toEqual(bytes);
    const square = await decode(app, await readFile(join(output, 'square.png')));
    const wide = await decode(app, await readFile(join(output, 'wide.png')));
    expect([square.width, square.height]).toEqual([2000, 2000]);
    expect([wide.width, wide.height]).toEqual([2000, 1500]);
    expect(await app.evaluate(() => (window.__photopane.app.settings.batch as { long: number }).long)).toBe(2000);
  });
});
