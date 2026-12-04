import { test, expect, expectColor, quartersFile, memoryFile, waitForWrites, decode, dialog, b64 } from './helpers';
import { psdFile, bmpFile } from '../helpers/psd';

const doc = (page: import('@playwright/test').Page) => page.evaluate(() => window.__photopane.document());
const writes = (page: import('@playwright/test').Page, name: string) => page.evaluate(n => window.__photopane.file(n)?.writes ?? 0, name);

test.describe('Ctrl+S into a flat file of a picture with layers', () => {
  test('asks once whether to flatten; Cancel writes nothing, Flatten and Save writes, and then it is not asked again', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#000000' }));

    await app.keyboard.press('Control+s');
    const ask = dialog(app);
    await expect(ask.locator('.dlg-text')).toContainText('PNG files don\'t keep layers');
    await expect(ask.locator('.dlg-text')).toContainText('picture.png');
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await writes(app, 'picture.png')).toBe(0);
    expect((await doc(app)).dirty).toBe(true);

    await app.keyboard.press('Control+s');
    await dialog(app).locator('.btn.primary', { hasText: 'Flatten and Save' }).click();
    await waitForWrites(app, 'picture.png');
    const d = await doc(app);
    expect(d).toMatchObject({ dirty: false, layerCount: 2 });       // the open picture keeps its layers
    const flatFile = await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[5, 5], [30, 5]]);
    expectColor(flatFile.colors[0], [0, 0, 0, 255], 0);
    expectColor(flatFile.colors[1], [224, 32, 32, 255], 0);

    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png', 2);
    await expect(app.locator('.dlg')).toHaveCount(0);
  });

  test('Save As in the question opens the save window with PSD chosen, and a flat format chosen there is agreed to', async ({ app }) => {
    await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'photo.jpg'); }, await quartersFile(app, 64, 48, 'image/jpeg'));
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#000000', opacity: 0.5 }));
    await app.keyboard.press('Control+s');
    await dialog(app).locator('.btn', { hasText: 'Save As' }).click();
    const save = dialog(app, 'Save As');
    await expect(save.locator('.seg-btn.on')).toHaveText('PSD');
    expect(await writes(app, 'photo.jpg')).toBe(0);

    // PNG picked for it all the same: written flat, and Ctrl+S into that file asks nothing more
    await save.locator('.seg-btn', { hasText: 'PNG' }).click();
    await save.locator('input.text-input').fill('flat');
    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'flat.png');
    expect(await doc(app)).toMatchObject({ fileName: 'flat.png', name: 'flat', dirty: false, layerCount: 2 });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'flat.png', 2);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await writes(app, 'photo.jpg')).toBe(0);
  });

  test('a single layer is asked about when it has something a flat file loses', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    // an effect only hidden with its eye still belongs to the layer
    await app.evaluate(() => {
      const pp = window.__photopane, l = pp.app.doc!.active!;
      l.effects.stroke[0]._hidden = true;
      pp.app.commit('h.layerProps');
    });
    await app.keyboard.press('Control+s');
    await expect(dialog(app).locator('.btn.primary')).toHaveText('Flatten and Save');
    await app.keyboard.press('Escape');
    expect(await writes(app, 'picture.png')).toBe(0);
  });
});

test.describe('Ctrl+S on a PSD with what PhotoPane cannot keep', () => {
  test('opens Save As with a copy\'s name and what would be lost, instead of writing over the original', async ({ app }) => {
    const d = await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'art.psd'); }, b64(psdFile({ adjustment: true })));
    expect(d.psdLosses).toEqual(['adjustment']);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('adjustment layers');
    await expect(save.locator('input.text-input')).toHaveValue('art (copy)');
    await expect(save.locator('.seg-btn.on')).toHaveText('PSD');
    expect(await writes(app, 'art.psd')).toBe(0);

    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'art (copy).psd');
    expect(await writes(app, 'art.psd')).toBe(0);
    expect(await doc(app)).toMatchObject({ fileName: 'art (copy).psd', psdLosses: [], dirty: false });
    // the copy is the picture's file now: Ctrl+S writes there, nothing asked
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 4, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'art (copy).psd', 2);
    await expect(app.locator('.dlg')).toHaveCount(0);
  });

  test('a layer style that only lists an effect it does not use is no loss; the same effect in use is', async ({ app }) => {
    const unused = await app.evaluate(b => window.__photopane.openFile(b, 'style.psd'), b64(psdFile({ shadow: 'off' })));
    expect(unused.psdLosses).toEqual([]);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'style.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);

    const used = await app.evaluate(b => window.__photopane.openFile(b, 'style-on.psd'), b64(psdFile({ shadow: 'on' })));
    expect(used.psdLosses).toEqual(['blend']);
  });

  test('a plain PSD is written in place', async ({ app }) => {
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'plain.psd'), b64(psdFile()));
    expect(d).toMatchObject({ psdLosses: [], layerCount: 2, width: 40, height: 30 });
    await app.evaluate(() => window.__photopane.setLayer(undefined, { opacity: 0.5 }));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'plain.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
  });
});

test.describe('Ctrl+S: where the picture is written', () => {
  test('a BMP, which PhotoPane does not write, gets the save window instead of another format under its name', async ({ app }) => {
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'old.bmp'), b64(bmpFile()));
    expect(d).toMatchObject({ width: 2, height: 2, layerCount: 1 });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 1, h: 1 }, '#000000'));
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As').locator('input.text-input')).toHaveValue('old');
    expect(await writes(app, 'old.bmp')).toBe(0);
  });

  test('a picture without a file gets the save window', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 30, height: 20 }));
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As')).toBeVisible();
  });

  test('a change made while the file is being written keeps the picture marked unsaved', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await app.evaluate(() => { window.__photopane.file('picture.png')!.writeDelay = 400; });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    // (the file is being written: one more change)
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 10, y: 0, w: 3, h: 3 }, '#000000'));
    await waitForWrites(app, 'picture.png');
    await expect(app.locator('.toast', { hasText: 'Saved' })).toBeVisible();
    expect((await doc(app)).dirty).toBe(true);
    // the file has the first change only; saved again with nothing changed meanwhile, the picture is saved
    const first = await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[1, 1], [11, 1]]);
    expectColor(first.colors[0], [255, 255, 255, 255], 0);
    expectColor(first.colors[1], [224, 32, 32, 255], 0);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png', 2);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
  });

  test('a step undone while the file is being written keeps the picture marked unsaved too', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await app.evaluate(() => { window.__photopane.file('picture.png')!.writeDelay = 400; });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await app.keyboard.press('Control+z');
    await waitForWrites(app, 'picture.png');
    await expect(app.locator('.toast', { hasText: 'Saved' })).toBeVisible();
    expect((await doc(app)).dirty).toBe(true);
  });

  test('a write that fails says so and leaves the picture unsaved', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await app.evaluate(() => { window.__photopane.file('picture.png')!.failWith = 'The disk is full'; });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await expect(app.locator('.toast.error')).toContainText('The disk is full');
    expect(await doc(app)).toMatchObject({ dirty: true });
    expect(await writes(app, 'picture.png')).toBe(0);
  });

  test('after Save As fell back to a download, Ctrl+S asks again and does not write into the file the picture came from', async ({ app }) => {
    await app.evaluate(b => { window.__photopane.savePicker('none'); return window.__photopane.openFile(b, 'photo.jpg'); }, await quartersFile(app, 64, 48, 'image/jpeg'));
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PNG' }).click();
    await save.locator('input.text-input').fill('other');
    await save.locator('.btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.downloads().map(d => d.name))).toEqual(['other.png']);
    expect(await doc(app)).toMatchObject({ fileName: 'other.png', hasFile: false, dirty: false });

    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As')).toBeVisible();
    expect(await writes(app, 'photo.jpg')).toBe(0);
  });
});
