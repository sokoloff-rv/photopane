import { test, expect, expectColor, dialog, quartersFile, QUARTERS, memoryFile, waitForWrites, decode, startInDesktopApp, b64, unb64 } from './helpers';
import { psdFile } from '../helpers/psd';
import { exifSegment, withSegment, findExif, readExifSegment } from '../helpers/exif';
import type { Page } from '@playwright/test';

/*
 * Save As asks where the file goes every time, also under the picture's own name and in its own format; only Save
 * (Ctrl+S) writes into the picture's file with no question.
 */

const doc = (page: Page) => page.evaluate(() => window.__photopane.document());
const paint = (page: Page, color = '#000000') => page.evaluate(c => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 8, h: 8 }, c), color);
/** The app's save window as it opens, in this format, its name left as it is; then Save. */
async function confirmSave(page: Page, format: string, name: string, ext: string) {
  const save = dialog(page, 'Save As');
  await save.getByRole('button', { name: format, exact: true }).click();
  await expect(save.locator('input.text-input')).toHaveValue(name);
  await expect(save.locator('.save-name .mono')).toHaveText(ext);
  await save.getByRole('button', { name: 'Save', exact: true }).click();
}

/* ---------------- the desktop app ---------------- */

const DIR = 'C:\\Users\\u\\Photos\\', AWAY = 'D:\\Send\\';
/** The desktop app with a disk in memory; `__offers`: what each of the system's save windows was opened with, `__saveTo`: what it gives. */
async function desktop(page: Page, files: Record<string, string>) {
  await startInDesktopApp(page, 'Windows');
  await page.evaluate(files => {
    const w = window as any, bridge = w.__TAURI_INTERNALS__, base = bridge.invoke;
    w.__disk = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, window.__photopane.bytes(b).slice()]));
    w.__offers = [];
    w.__saveTo = null;
    bridge.invoke = async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
      if (cmd === 'plugin:fs|read_file') return w.__disk[args.path].slice().buffer;
      if (cmd === 'plugin:dialog|save') { w.__offers.push({ path: args.options.defaultPath, extensions: args.options.filters[0].extensions }); return w.__saveTo; }
      if (cmd === 'plugin:fs|write_file') {
        if (w.__full) throw new Error('The disk is full');
        w.__disk[decodeURIComponent(options!.headers!.path)] = new Uint8Array(args).slice();
        return undefined;
      }
      if (cmd === 'plugin:fs|rename') { w.__disk[args.newPath] = w.__disk[args.oldPath]; delete w.__disk[args.oldPath]; return undefined; }
      if (cmd === 'plugin:fs|remove') { delete w.__disk[args.path]; return undefined; }
      return base(cmd, args);
    };
  }, files);
}
const openPath = (page: Page, path: string) => page.evaluate(async p => { await window.__photopane.internals.desktop.openPaths([p]); await window.__photopane.settle(); }, path);
const set = (page: Page, what: Record<string, unknown>) => page.evaluate(what => { Object.assign(window, what); }, what);
const offers = (page: Page) => page.evaluate(() => (window as any).__offers as { path: string; extensions: string[] }[]);
const paths = (page: Page) => page.evaluate(() => Object.keys((window as any).__disk).sort());
const disk = (page: Page, path: string) => page.evaluate(p => window.__photopane.base64((window as any).__disk[p]), path);

test.describe('Save As in the desktop app', () => {
  for (const [format, file, type] of [['JPEG', 'photo.jpg', 'image/jpeg'], ['JPEG', 'photo.JPEG', 'image/jpeg'], ['PNG', 'photo.png', 'image/png']] as const) {
    test(`${file} saved as ${format} under its own name: the place is asked, and the file it came from stays as it was`, async ({ app }) => {
      const src = await quartersFile(app, 64, 48, type), ext = file.slice(5);
      await desktop(app, { [DIR + file]: src });
      await openPath(app, DIR + file);
      await paint(app);
      await set(app, { __saveTo: AWAY + file });
      await app.keyboard.press('Control+Shift+s');
      await confirmSave(app, format, 'photo', ext);
      await expect(app.locator('.dlg')).toHaveCount(0);
      // (offered beside itself, under the very name it has)
      const got = await offers(app);
      expect(got.map(o => o.path)).toEqual([DIR + file]);
      expect(got[0].extensions[0]).toBe(ext.slice(1).toLowerCase());
      expect(await paths(app)).toEqual([DIR + file, AWAY + file]);
      expect(await disk(app, DIR + file)).toBe(src);
      expectColor((await decode(app, unb64(await disk(app, AWAY + file)), [[3, 3]])).colors[0], [0, 0, 0, 255], 12);
      expect(await doc(app)).toMatchObject({ fileName: file, dirty: false });

      // Save writes into the file just saved, and asks nothing
      await paint(app, '#ffffff');
      await app.keyboard.press('Control+s');
      await expect.poll(async () => (await doc(app)).dirty).toBe(false);
      expect(await offers(app)).toHaveLength(1);
      expectColor((await decode(app, unb64(await disk(app, AWAY + file)), [[3, 3]])).colors[0], [255, 255, 255, 255], 12);
      expect(await disk(app, DIR + file)).toBe(src);
    });
  }

  test('a PSD under its own name: the place is asked too', async ({ app }) => {
    const src = b64(psdFile());
    await desktop(app, { [DIR + 'art.psd']: src });
    await openPath(app, DIR + 'art.psd');
    await set(app, { __saveTo: AWAY + 'art.psd' });
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PSD', 'art', '.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect((await offers(app)).map(o => o.path)).toEqual([DIR + 'art.psd']);
    expect(await paths(app)).toEqual([DIR + 'art.psd', AWAY + 'art.psd']);
    expect(await disk(app, DIR + 'art.psd')).toBe(src);
  });

  test('a PSD with what PhotoPane does not keep, its own name typed in place of the copy\'s: the place is asked, and the original keeps it all', async ({ app }) => {
    const src = b64(psdFile({ adjustment: true })), path = DIR + 'art.psd';
    await desktop(app, { [path]: src });
    await openPath(app, path);
    expect((await doc(app)).psdLosses).toEqual(['adjustment']);
    await paint(app);
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('input.text-input')).toHaveValue('art (copy)');
    await save.locator('input.text-input').fill('art');
    await confirmSave(app, 'PSD', 'art', '.psd');
    // (the system's window, where the file would be asked about, cancelled)
    await expect.poll(async () => (await offers(app)).map(o => o.path)).toEqual([path]);
    await expect(save).toBeVisible();
    expect(await disk(app, path)).toBe(src);
    expect(await doc(app)).toMatchObject({ psdLosses: ['adjustment'], dirty: true });
  });

  test('its own file picked there is written over; the system\'s window cancelled writes nothing and leaves the app\'s open', async ({ app }) => {
    const src = await quartersFile(app, 64, 48, 'image/jpeg'), path = DIR + 'photo.jpg';
    await desktop(app, { [path]: src });
    await openPath(app, path);
    await paint(app);
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'JPEG', 'photo', '.jpg');
    await expect.poll(async () => (await offers(app)).length).toBe(1);
    await expect(dialog(app, 'Save As')).toBeVisible();
    expect(await disk(app, path)).toBe(src);
    expect(await doc(app)).toMatchObject({ fileName: 'photo.jpg', hasFile: true, dirty: true });

    await set(app, { __saveTo: path });
    await dialog(app, 'Save As').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await paths(app)).toEqual([path]);
    expectColor((await decode(app, unb64(await disk(app, path)), [[3, 3]])).colors[0], [0, 0, 0, 255], 12);
    expect(await doc(app)).toMatchObject({ fileName: 'photo.jpg', dirty: false });
  });

  test('its own file picked there that cannot be written stays as it was: a picture with no changes stays saved', async ({ app }) => {
    const src = await quartersFile(app, 64, 48), path = DIR + 'photo.png';
    await desktop(app, { [path]: src });
    await openPath(app, path);
    await set(app, { __saveTo: path, __full: true });
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PNG', 'photo', '.png');
    await expect(app.locator('.toast.error')).toHaveText(['Error: The disk is full']);
    await dialog(app, 'Save As').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await disk(app, path)).toBe(src);
    expect(await doc(app)).toMatchObject({ hasFile: true, dirty: false });
  });

  for (const keep of [false, true]) {
    test(`a JPEG under its own name in another folder is a new file: written ${keep ? 'with' : 'without'} the metadata, as the box says`, async ({ app }) => {
      const src = b64(withSegment(unb64(await quartersFile(app, 64, 48, 'image/jpeg')), exifSegment({ orientation: 1 })));
      await desktop(app, { [DIR + 'photo.jpg']: src });
      await openPath(app, DIR + 'photo.jpg');
      await set(app, { __saveTo: AWAY + 'photo.jpg' });
      await app.keyboard.press('Control+Shift+s');
      const save = dialog(app, 'Save As');
      await save.getByRole('button', { name: 'JPEG', exact: true }).click();
      await expect(save.locator('input[type=checkbox]')).not.toBeChecked();
      if (keep) await save.locator('label', { hasText: 'Keep metadata' }).click();
      await confirmSave(app, 'JPEG', 'photo', '.jpg');
      await expect(app.locator('.dlg')).toHaveCount(0);
      const exif = findExif(unb64(await disk(app, AWAY + 'photo.jpg')));
      if (keep) expect(readExifSegment(exif!).make).toBe('PhotoPane Test Camera');
      else expect(exif).toBeNull();
      expect((await doc(app)).hasExif).toBe(keep);
      expect(await disk(app, DIR + 'photo.jpg')).toBe(src);
    });
  }

  test('a changed JPEG closed and saved: the place is asked before its tab closes', async ({ app }) => {
    const src = await quartersFile(app, 64, 48, 'image/jpeg');
    await desktop(app, { [DIR + 'photo.jpg']: src });
    await openPath(app, DIR + 'photo.jpg');
    await paint(app);
    await set(app, { __saveTo: AWAY + 'photo.jpg' });
    await app.evaluate(() => window.__photopane.run('close'));
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'JPEG', 'photo', '.jpg');
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().length)).toBe(0);
    expect((await offers(app)).map(o => o.path)).toEqual([DIR + 'photo.jpg']);
    expect(await disk(app, DIR + 'photo.jpg')).toBe(src);
    expect(await paths(app)).toEqual([DIR + 'photo.jpg', AWAY + 'photo.jpg']);
  });
});

test('in a browser, Save As under the picture\'s own name opens the browser\'s save window; Save does not', async ({ app }) => {
  const src = await quartersFile(app, 64, 48, 'image/jpeg');
  // (the same name in another folder: a file of its own)
  await app.evaluate(async b => {
    const pp = window.__photopane, w = window as any;
    await pp.openFile(b, 'photo.jpg');
    pp.savePicker('memory');
    const pick = w.showSaveFilePicker;
    w.__offers = [];
    w.showSaveFilePicker = async (o: any) => { w.__offers.push(o); const h = await pick({ suggestedName: 'elsewhere.jpg' }); return Object.assign(h, { name: 'photo.jpg' }); };
  }, src);
  await paint(app);
  await app.keyboard.press('Control+Shift+s');
  await confirmSave(app, 'JPEG', 'photo', '.jpg');
  await waitForWrites(app, 'elsewhere.jpg');
  await expect(app.locator('.dlg')).toHaveCount(0);
  expect(await app.evaluate(() => (window as any).__offers.map((o: any) => o.suggestedName))).toEqual(['photo.jpg']);
  expect(b64((await memoryFile(app, 'photo.jpg'))!.bytes)).toBe(src);
  const saved = await decode(app, (await memoryFile(app, 'elsewhere.jpg'))!.bytes, [[3, 3], [40, 8]]);
  expectColor(saved.colors[0], [0, 0, 0, 255], 12);
  expectColor(saved.colors[1], QUARTERS.green, 14);

  await paint(app, '#ffffff');
  await app.keyboard.press('Control+s');
  await waitForWrites(app, 'elsewhere.jpg', 2);
  expectColor((await decode(app, (await memoryFile(app, 'elsewhere.jpg'))!.bytes, [[3, 3]])).colors[0], [255, 255, 255, 255], 12);
  expect(await app.evaluate(() => (window as any).__offers.length)).toBe(1);
  expect(b64((await memoryFile(app, 'photo.jpg'))!.bytes)).toBe(src);
});
