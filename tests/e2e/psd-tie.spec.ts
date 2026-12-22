import { test, expect, expectColor, dialog, quartersFile, memoryFile, waitForWrites, decode, b64, unb64 } from './helpers';
import { psdFile, psdResource, rawPsd, alphaNames } from '../helpers/psd';
import { exifSegment, withSegment, findExif } from '../helpers/exif';
import { readPsd } from 'ag-psd';
import type { Page } from '@playwright/test';

/*
 * A document kept in a PSD (opened from one, or saved as one at least once) stays tied to it: Ctrl+S always writes
 * there, a JPEG, PNG, WebP or PDF is a file apart, and the document counts as unsaved until its PSD is written.
 */

const doc = (page: Page) => page.evaluate(() => window.__photopane.document());
const writes = (page: Page, name: string) => page.evaluate(n => window.__photopane.file(n)?.writes ?? 0, name);
const bytes = async (page: Page, name: string) => (await memoryFile(page, name))!.bytes;
const names = (page: Page) => page.evaluate(() => window.__photopane.documents().map(d => d.name));
const open = (page: Page, file: Uint8Array | string, name: string, o: { file?: boolean } = {}) =>
  page.evaluate(([b, n, o]) => window.__photopane.openFile(b, n, o), [typeof file === 'string' ? file : b64(file), name, o] as const);
/** A change of the picture: a small square in the active layer. */
const change = (page: Page, at = 0, color = '#c02adc') =>
  page.evaluate(([at, color]) => window.__photopane.fillRect(undefined, { x: at, y: 0, w: 4, h: 4 }, color), [at, color] as const);
/** What the tab shown says: the document's name with its mark of unsaved changes, and the extension. */
const tab = (page: Page) => page.locator('.tab.on').evaluate(e => [e.querySelector('.tab-name')!.textContent, e.querySelector<HTMLElement>('.tab-ext')?.dataset.ext ?? null]);
const layerNames = (file: Uint8Array) =>
  readPsd(file, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).children!.map(l => l.name);
const isPsd = (file: Uint8Array) => String.fromCharCode(...file.subarray(0, 4)) === '8BPS';
const message = (page: Page, text: string) => page.locator('.toast', { hasText: text });

/** The save window that is open: another format or name chosen, then Save. */
async function confirmSave(page: Page, format?: string, name?: string) {
  const save = dialog(page, 'Save As');
  if (format) await save.getByRole('button', { name: format, exact: true }).click();
  if (name) await save.locator('input.text-input').fill(name);
  await save.getByRole('button', { name: 'Save', exact: true }).click();
}
async function saveAs(page: Page, format: string, name?: string) {
  await page.keyboard.press('Control+Shift+s');
  await confirmSave(page, format, name);
  await expect(page.locator('.dlg')).toHaveCount(0);
}
/** A PSD of one plain layer (nothing a flat file loses) that had an alpha channel, which PhotoPane does not keep. */
const plainWithLosses = () => rawPsd({
  width: 8, height: 6, mode: 3, composite: [10, 20, 30, 0], resources: [alphaNames('Transparency')],
  layers: [{ name: 'A', left: 0, top: 0, width: 8, height: 6, channels: [[-1, 255], [0, 200], [1, 30], [2, 30]] }],
});

test.beforeEach(async ({ app }) => { await app.evaluate(() => window.__photopane.savePicker('memory')); });

test.describe('a document kept in a PSD', () => {
  test('opened from one: each flat format is saved apart, and Ctrl+S still writes the PSD, with its layers', async ({ app }) => {
    await open(app, psdFile(), 'photo.psd');
    await change(app);
    for (const [format, ext] of [['JPEG', 'jpg'], ['PNG', 'png'], ['WebP', 'webp'], ['PDF', 'pdf']]) {
      await app.keyboard.press('Control+Shift+s');
      const save = dialog(app, 'Save As');
      // (the PSD is offered each time, not the format last saved in)
      await expect(save.locator('.seg-btn.on')).toHaveText('PSD');
      await expect(save).toContainText('Ctrl+S will save right back into it');
      await save.getByRole('button', { name: format, exact: true }).click();
      await expect(save).toContainText('Saves a separate file. The document stays linked to photo.psd, so Ctrl+S still saves as PSD.');
      await save.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(message(app, `Saved to photo.${ext}. Ctrl+S still saves to photo.psd`)).toBeVisible();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await writes(app, `photo.${ext}`)).toBe(1);
      expect(isPsd(await bytes(app, `photo.${ext}`))).toBe(false);
      // the document is as it was: its PSD has not been written
      expect(await doc(app)).toMatchObject({ name: 'photo', fileName: 'photo.psd', hasFile: true, dirty: true, layerCount: 2 });
      expect(await tab(app)).toEqual(['photo •', '.psd']);
      expect(await writes(app, 'photo.psd')).toBe(0);
    }
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.psd');
    await expect.poll(() => tab(app)).toEqual(['photo', '.psd']);
    await expect(app.locator('.dlg')).toHaveCount(0);
    const psd = await bytes(app, 'photo.psd');
    expect(isPsd(psd)).toBe(true);
    expect(layerNames(psd)).toHaveLength(2);
    expect(await writes(app, 'photo.jpg')).toBe(1);
  });

  test('a photo saved as a PSD once is kept there: a JPEG saved after it takes neither its place nor its metadata', async ({ app }) => {
    const EXIF = 1058;
    const jpeg = withSegment(unb64(await quartersFile(app, 64, 48, 'image/jpeg')), exifSegment({ orientation: 1 }));
    await open(app, jpeg, 'photo.jpg');
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#000000' }));
    await saveAs(app, 'PSD');
    expect(await doc(app)).toMatchObject({ fileName: 'photo.psd', dirty: false, hasExif: true });
    // (nothing changed since: the document stays saved, and a JPEG beside it changes nothing)
    await saveAs(app, 'JPEG', 'small');
    expect(findExif(await bytes(app, 'small.jpg')), 'the Keep metadata box is not ticked').toBeNull();
    expect(await doc(app)).toMatchObject({ fileName: 'photo.psd', dirty: false, hasExif: true });

    await change(app, 20);
    await saveAs(app, 'JPEG', 'small');
    expect(await doc(app)).toMatchObject({ fileName: 'photo.psd', dirty: true });
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.psd', 2);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    await expect(app.locator('.dlg')).toHaveCount(0);
    const psd = await bytes(app, 'photo.psd');
    expect(layerNames(psd)).toEqual(['Background', 'Mark']);
    expect(psdResource(psd, EXIF), 'the PSD keeps the shooting data').not.toBeNull();
    // the JPEG it was opened from is as it was
    expect(await writes(app, 'photo.jpg')).toBe(0);
  });

  test('saved as another PSD, it moves there', async ({ app }) => {
    await open(app, psdFile(), 'photo.psd');
    await change(app);
    await saveAs(app, 'PSD', 'second');
    await expect(message(app, 'Saved')).toHaveText('Saved');
    expect(await doc(app)).toMatchObject({ name: 'second', fileName: 'second.psd', dirty: false });
    await change(app, 10);
    await saveAs(app, 'PNG', 'flat');
    await expect(message(app, 'Saved to flat.png. Ctrl+S still saves to second.psd')).toBeVisible();
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'second.psd', 2);
    expect(await writes(app, 'photo.psd')).toBe(0);
  });

  test('a copy of it (Duplicate) has no file, and is not tied: saved as a JPEG, it is that JPEG', async ({ app }) => {
    await open(app, psdFile(), 'photo.psd');
    await app.evaluate(() => { const a = window.__photopane.app; a.duplicateDoc(a.doc!); });
    await expect.poll(() => tab(app)).toEqual(['photo (copy) •', null]);
    await saveAs(app, 'JPEG');
    await expect(message(app, 'Saved')).toHaveText('Saved');
    expect(await doc(app)).toMatchObject({ fileName: 'photo (copy).jpg', dirty: false });
    expect(await writes(app, 'photo.psd')).toBe(0);
  });

  test('with what PhotoPane does not keep: Ctrl+S offers a PSD until one is saved, and a JPEG saved there changes nothing', async ({ app }) => {
    // (one plain layer, and JPEG the format last saved in: a PSD is offered all the same)
    await app.evaluate(() => { window.__photopane.app.settings.saveFmt = 'jpeg'; });
    expect((await open(app, plainWithLosses(), 'mask.psd')).psdLosses).toEqual(['alpha']);
    await change(app);
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As').locator('.seg-btn.on')).toHaveText('PSD');
    await dialog(app, 'Save As').getByRole('button', { name: 'JPEG', exact: true }).click();
    await expect(dialog(app, 'Save As')).toContainText('The document stays linked to mask.psd, and Ctrl+S will offer to save a PSD.');
    await confirmSave(app, 'JPEG', 'mask');
    await expect(message(app, 'Saved to mask.jpg. Ctrl+S will offer to save a PSD')).toBeVisible();
    expect(await doc(app)).toMatchObject({ fileName: 'mask.psd', dirty: true, psdLosses: ['alpha'] });

    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('alpha channels');
    await expect(save.locator('.seg-btn.on')).toHaveText('PSD');
    expect(await writes(app, 'mask.psd')).toBe(0);
    await confirmSave(app);
    await waitForWrites(app, 'mask (copy).psd');
    await expect.poll(() => doc(app)).toMatchObject({ fileName: 'mask (copy).psd', dirty: false, psdLosses: [] });
  });

  test('in a browser that only downloads files: Ctrl+S offers the PSD, and a JPEG downloaded leaves the document unsaved', async ({ app }) => {
    const downloads = () => app.evaluate(() => window.__photopane.downloads().map(d => d.name));
    await app.evaluate(() => { window.__photopane.savePicker('none'); window.__photopane.app.settings.saveFmt = 'jpeg'; });
    await open(app, await quartersFile(app, 64, 48), 'photo.png', { file: false });
    await change(app);
    await saveAs(app, 'PSD');
    await expect.poll(downloads).toEqual(['photo.psd']);
    expect(await doc(app)).toMatchObject({ fileName: 'photo.psd', hasFile: false, dirty: false });

    await change(app, 10);
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As').locator('.seg-btn.on')).toHaveText('PSD');
    await expect(dialog(app, 'Save As')).toContainText('Ctrl+S will open this window again');
    await dialog(app, 'Save As').getByRole('button', { name: 'JPEG', exact: true }).click();
    await expect(dialog(app, 'Save As')).toContainText('The document stays linked to photo.psd, and Ctrl+S will offer to save a PSD.');
    await confirmSave(app, 'JPEG');
    await expect.poll(downloads).toEqual(['photo.psd', 'photo.jpg']);
    await expect(message(app, 'Saved to photo.jpg. Ctrl+S will offer to save a PSD')).toBeVisible();
    expect(await doc(app)).toMatchObject({ fileName: 'photo.psd', dirty: true });

    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As').locator('.seg-btn.on')).toHaveText('PSD');
    await confirmSave(app);
    await expect.poll(downloads).toEqual(['photo.psd', 'photo.jpg', 'photo.psd']);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
  });
});

test.describe('what is picked in the system\'s save window', () => {
  /** The system's window gives the file of this name, one there is already or a new one, whatever name it was offered. */
  const pick = (page: Page, name: string) => page.evaluate(name => {
    const w = window as any, make = (window.__photopane.savePicker('memory'), w.showSaveFilePicker);
    w.showSaveFilePicker = async () => window.__photopane.file(name)?.handle ?? make({ suggestedName: name });
  }, name);

  test('the document\'s own PSD picked for a JPEG, in Save As or Export As, gets a PSD, never a picture without layers', async ({ app }) => {
    await open(app, psdFile(), 'photo.psd');
    await pick(app, 'photo.psd');
    await change(app);
    await saveAs(app, 'JPEG');
    expect(await writes(app, 'photo.psd')).toBe(1);
    expect(layerNames(await bytes(app, 'photo.psd'))).toHaveLength(2);
    expect(await doc(app)).toMatchObject({ fileName: 'photo.psd', dirty: false });

    await app.evaluate(() => window.__photopane.run('export'));
    const exp = dialog(app, 'Export As');
    await exp.getByRole('button', { name: 'JPEG', exact: true }).click();
    await exp.locator('.btn.primary').click();
    await waitForWrites(app, 'photo.psd', 2);
    expect(layerNames(await bytes(app, 'photo.psd'))).toHaveLength(2);
  });

  for (const name of ['final.jpg', 'final']) {
    test(`a PSD named "${name}" there is a file apart: the document stays with its own PSD, unsaved, and the message says so`, async ({ app }) => {
      await open(app, psdFile(), 'photo.psd');
      await change(app);
      await pick(app, name);
      await saveAs(app, 'PSD', 'final');
      await expect(message(app, `The PSD was written to ${name}. To open that file, add .psd to its name. Ctrl+S still saves to photo.psd`)).toBeVisible();
      expect(layerNames(await bytes(app, name))).toHaveLength(2);
      expect(await doc(app)).toMatchObject({ name: 'photo', fileName: 'photo.psd', hasFile: true, dirty: true });
      expect(await tab(app)).toEqual(['photo •', '.psd']);
      expect(await writes(app, 'photo.psd')).toBe(0);
      await app.keyboard.press('Control+s');
      await waitForWrites(app, 'photo.psd');
      await expect.poll(async () => (await doc(app)).dirty).toBe(false);
      expect(await writes(app, name)).toBe(1);
    });
  }

  test('a new document closed with its PSD named "final.jpg" there stays open, unsaved', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 40, height: 30, name: 'Fresh' }));
    await change(app);
    await pick(app, 'final.jpg');
    await app.evaluate(() => window.__photopane.run('close'));
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'PSD');
    await expect(message(app, 'The PSD was written to final.jpg. To open that file, add .psd to its name. Ctrl+S will offer to save a PSD')).toBeVisible();
    expect(await doc(app)).toMatchObject({ name: 'Fresh', fileName: null, hasFile: false, dirty: true });
  });

  test('a photo\'s own JPEG picked for its PSD is not written over by Ctrl+S as a JPEG: the save window opens, with PSD', async ({ app }) => {
    await open(app, await quartersFile(app, 64, 48, 'image/jpeg'), 'photo.jpg');
    // (its layers agreed to be flattened into the JPEG before: Ctrl+S would not ask again)
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#000000' }));
    await app.keyboard.press('Control+s');
    await dialog(app).locator('.btn.primary', { hasText: 'Flatten and Save' }).click();
    await waitForWrites(app, 'photo.jpg');
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    await pick(app, 'photo.jpg');
    await saveAs(app, 'PSD');
    await expect(message(app, 'The PSD was written to photo.jpg. To open that file, add .psd to its name. Ctrl+S will offer to save a PSD')).toBeVisible();
    expect(await doc(app)).toMatchObject({ name: 'photo', hasFile: false, dirty: true });
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As').locator('.seg-btn.on')).toHaveText('PSD');
    expect(await writes(app, 'photo.jpg')).toBe(2);
    expect(layerNames(await bytes(app, 'photo.jpg'))).toEqual(['Background', 'Mark']);
  });
});

test('an extension typed in the name field that is the format\'s own is not doubled; another one is a part of the name', async ({ app }) => {
  await open(app, psdFile(), 'photo.psd');
  await saveAs(app, 'PSD', 'second.psd');
  expect(await doc(app)).toMatchObject({ name: 'second', fileName: 'second.psd' });
  await saveAs(app, 'JPEG', 'small.JPEG');
  await saveAs(app, 'PNG', 'small.jpg');
  // (typed back to its own name: its own file, written in place)
  await saveAs(app, 'PSD', 'second.psd');
  await waitForWrites(app, 'second.psd', 2);
  expect((await app.evaluate(() => window.__photopane.fileNames())).sort()).toEqual(['photo.psd', 'second.psd', 'small.jpg', 'small.jpg.png']);
});

test.describe('closing a document kept in a PSD', () => {
  const question = (page: Page, name: string) => dialog(page, 'PhotoPane').filter({ hasText: `Save changes to the document "${name}" before closing?` });
  const answer = (page: Page, name: string, button: string) => question(page, name).getByRole('button', { name: button, exact: true }).click();
  /** The next write into a file ends only once `release` is called, as a large PSD on a slow disk. */
  const holdWrite = (page: Page, name: string) => page.evaluate(name => {
    const h = window.__photopane.file(name)!.handle, begin = h.createWritable;
    const held = new Promise<void>(r => { (window as any).__release = r; });
    h.createWritable = async () => { const ws = await begin(); return { write: ws.write, close: async () => { await held; await ws.close(); } }; };
  }, name);
  const release = (page: Page) => page.evaluate(() => (window as any).__release());

  test('after a JPEG alone was saved, it asks; Save writes the PSD, with no more windows, and closes', async ({ app }) => {
    await open(app, psdFile(), 'photo.psd');
    await change(app);
    await saveAs(app, 'JPEG');
    await app.evaluate(() => window.__photopane.run('close'));
    await answer(app, 'photo', 'Save');
    await expect.poll(() => names(app)).toEqual([]);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await writes(app, 'photo.psd')).toBe(1);
    expect(layerNames(await bytes(app, 'photo.psd'))).toHaveLength(2);
    expect(await writes(app, 'photo.jpg')).toBe(1);
  });

  test('while the last PSD is written on quitting the editor is held: nothing changes in a document saved before it', async ({ app }) => {
    const one = await open(app, psdFile(), 'one.psd');
    await change(app);
    await open(app, psdFile(), 'two.psd');
    await change(app);
    await holdWrite(app, 'two.psd');
    await app.evaluate(() => window.__photopane.settle());
    const place = (await app.locator('.tab', { hasText: 'one' }).boundingBox())!;
    await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
    await answer(app, 'one', 'Save');
    await answer(app, 'two', 'Save');
    // a click on the first document's tab, and a command there, while the second one is written
    await app.mouse.click(place.x + 20, place.y + place.height / 2);
    await app.keyboard.press('Control+i');
    await expect(app.locator('.busy-card')).toBeVisible();
    await expect(app.locator('.busy-card')).toContainText('Saving the file…');
    await expect(app.locator('.tab.on .tab-base')).toHaveText('two');
    expect(await writes(app, 'two.psd'), 'still being written').toBe(0);
    await release(app);
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
    expect(await app.evaluate(() => window.__photopane.documents().map(d => [d.name, d.dirty]))).toEqual([['one', false], ['two', false]]);
    expect(await writes(app, 'two.psd')).toBe(1);
    // written, the editor is free again
    await expect(app.locator('.busy')).toHaveCount(0);
    await app.mouse.click(place.x + 20, place.y + place.height / 2);
    await app.keyboard.press('Control+i');
    await expect.poll(async () => (await app.evaluate(id => window.__photopane.document(id), one.id)).dirty).toBe(true);
  });

  test('while a tab\'s PSD is written before it closes, the editor is held: a second Ctrl+W asks nothing; Ctrl+S holds nothing', async ({ app }) => {
    await open(app, psdFile(), 'keep.psd');
    await open(app, psdFile(), 'photo.psd');
    await change(app);
    await holdWrite(app, 'photo.psd');
    await app.keyboard.press('Control+s');
    // (longer than the card of a held editor waits to show)
    await app.waitForTimeout(500);
    await expect(app.locator('.busy')).toHaveCount(0);
    expect(await writes(app, 'photo.psd')).toBe(0);
    await release(app);
    await waitForWrites(app, 'photo.psd');
    await change(app, 10);
    await holdWrite(app, 'photo.psd');
    await app.evaluate(() => window.__photopane.run('close'));
    await answer(app, 'photo', 'Save');
    await app.keyboard.press('Control+w');
    await expect(app.locator('.busy-card')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await names(app)).toEqual(['keep', 'photo']);
    await release(app);
    await expect.poll(() => names(app)).toEqual(['keep']);
    await expect(app.locator('.busy, .dlg')).toHaveCount(0);
    expect(await writes(app, 'photo.psd')).toBe(2);
  });

  test('a write that fails leaves it open and unsaved', async ({ app }) => {
    await open(app, psdFile(), 'photo.psd');
    await change(app);
    await app.evaluate(() => { window.__photopane.file('photo.psd')!.failWith = 'The disk is full'; window.__photopane.run('close'); });
    await answer(app, 'photo', 'Save');
    await expect(app.locator('.toast.error')).toContainText('photo.psd: The disk is full');
    expect(await doc(app)).toMatchObject({ name: 'photo', dirty: true });
    await expect(app.locator('.busy'), 'the editor is free').toHaveCount(0);
  });

  test('with what PhotoPane does not keep: a JPEG saved in the window that opens does not close it, its layers are still there', async ({ app }) => {
    await open(app, psdFile({ adjustment: true }), 'art.psd');
    await change(app);
    const layers = (await doc(app)).layerCount;
    await app.evaluate(() => window.__photopane.run('close'));
    await answer(app, 'art', 'Save');
    await confirmSave(app, 'JPEG', 'art');
    await expect(message(app, 'Saved to art.jpg. Ctrl+S will offer to save a PSD')).toBeVisible();
    expect(await writes(app, 'art.jpg')).toBe(1);
    expect(await doc(app)).toMatchObject({ name: 'art', dirty: true, layerCount: layers });
    // closed again, it asks again; a PSD saved there closes it
    await app.evaluate(() => window.__photopane.run('close'));
    await answer(app, 'art', 'Save');
    await confirmSave(app);
    await waitForWrites(app, 'art (copy).psd');
    await expect.poll(() => names(app)).toEqual([]);
    expect(await writes(app, 'art.psd')).toBe(0);
  });

  test('Close Others and quitting: each is saved into its own PSD; a JPEG saved for one that needs the window stops there', async ({ app }) => {
    await open(app, psdFile(), 'one.psd');
    await change(app);
    await open(app, psdFile({ adjustment: true }), 'art.psd');
    await change(app);
    await open(app, psdFile(), 'two.psd');
    await change(app);
    await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
    await answer(app, 'one', 'Save');
    await answer(app, 'art', 'Save');
    await confirmSave(app, 'JPEG', 'art');
    expect(await app.evaluate(() => (window as any).__quit), 'the app stays open').toBe(false);
    expect(await writes(app, 'one.psd')).toBe(1);
    expect(await app.evaluate(() => window.__photopane.documents().map(d => [d.name, d.dirty]))).toEqual([['one', false], ['art', true], ['two', true]]);

    await app.locator('.tab', { hasText: 'one' }).click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Close Others' }).click();
    await answer(app, 'art', "Don't Save");
    await answer(app, 'two', 'Save');
    await expect.poll(() => names(app)).toEqual(['one']);
    expect(await writes(app, 'two.psd')).toBe(1);
    expect(await writes(app, 'art.psd')).toBe(0);
  });

  test('two tabs of one PSD closed together: the second does not replace the first one\'s version unseen', async ({ app }) => {
    const first = await open(app, psdFile(), 'shot.psd');
    await change(app, 0, '#ff0000');
    await open(app, psdFile(), 'shot.psd', { file: false });
    await app.evaluate(async id => {
      const pp = window.__photopane, d = pp.app.doc!;
      d.fileHandle = pp.app.docs.find(x => x.id === id)!.fileHandle;
      await pp.addLayer({ name: 'Second', x: 0, y: 0, width: 4, height: 4, fill: '#00ff00' });
      await pp.newDocument({ width: 20, height: 20, name: 'Keep' });
      await pp.settle();
    }, first.id);
    await app.locator('.tab', { hasText: 'Keep' }).click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Close Others' }).click();
    await answer(app, 'shot', 'Save');
    await waitForWrites(app, 'shot.psd');
    await answer(app, 'shot', 'Save');
    // the save window, and the question before the same file is written again
    await confirmSave(app);
    const warn = dialog(app, 'PhotoPane').filter({ hasText: '"shot.psd" has just been saved from another tab.' });
    await warn.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await writes(app, 'shot.psd')).toBe(1);
    await confirmSave(app, 'PSD', 'shot 2');
    await expect.poll(() => names(app)).toEqual(['Keep']);
    expect(layerNames(await bytes(app, 'shot.psd'))).toHaveLength(2);
    expect(layerNames(await bytes(app, 'shot 2.psd'))).toHaveLength(3);
  });
});

test('in the desktop app on a Mac: the JPEG saved is in Open Recent as a file of its own, and the message names ⌘S', async ({ app }) => {
  await app.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel', configurable: true });
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined, configurable: true });
  });
  await app.reload();
  await app.waitForFunction(() => !!window.__photopane);
  const psd = '/Users/me/Pics/photo.psd', jpg = '/Users/me/Pics/photo.jpg';
  // (the desktop bridge with a disk in memory; the system's save window gives the JPEG)
  await app.evaluate(async ([b, psd, jpg]) => {
    const w = window as any;
    w.__disk = { [psd]: window.__photopane.bytes(b).slice() };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 0,
      invoke: async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
        if (cmd === 'plugin:fs|read_file') return w.__disk[args.path].slice().buffer;
        if (cmd === 'plugin:dialog|save') { w.__offered = args.options.defaultPath; return jpg; }
        if (cmd === 'plugin:fs|write_file') { w.__disk[decodeURIComponent(options!.headers!.path)] = new Uint8Array(args).slice(); return undefined; }
        if (cmd === 'plugin:fs|rename') { w.__disk[args.newPath] = w.__disk[args.oldPath]; delete w.__disk[args.oldPath]; return undefined; }
        if (cmd === 'plugin:fs|remove') { delete w.__disk[args.path]; return undefined; }
        return undefined;
      },
    };
    await window.__photopane.internals.desktop.openPaths([psd]);
  }, [b64(psdFile()), psd, jpg] as const);
  const disk = (path: string) => app.evaluate(p => { const f = (window as any).__disk[p]; return f ? window.__photopane.base64(f) : null; }, path);
  await expect.poll(() => names(app)).toEqual(['photo']);
  const before = await disk(psd);
  await change(app);
  await app.evaluate(() => window.__photopane.run('saveAs'));
  await confirmSave(app, 'JPEG');
  await expect(message(app, 'Saved to photo.jpg. ⌘S still saves to photo.psd')).toBeVisible();
  expect(await app.evaluate(() => (window as any).__offered), 'offered beside the PSD').toBe(jpg);
  await expect.poll(() => app.evaluate(() => JSON.parse(localStorage.getItem('pp.recentFiles')!))).toEqual([jpg, psd]);
  expect(await disk(psd)).toBe(before);
  const flat = await decode(app, unb64((await disk(jpg))!), [[30, 25]]);
  expect([flat.width, flat.height]).toEqual([40, 30]);
  expectColor(flat.colors[0], [200, 200, 200, 255], 6);

  await app.keyboard.press('Meta+s');
  await expect.poll(async () => (await doc(app)).dirty).toBe(false);
  expect(isPsd(unb64((await disk(psd))!))).toBe(true);
  expect(await disk(psd)).not.toBe(before);
  await expect.poll(() => app.evaluate(() => JSON.parse(localStorage.getItem('pp.recentFiles')!))).toEqual([psd, jpg]);
});
