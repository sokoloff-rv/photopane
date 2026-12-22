import { test, expect, expectColor, quartersFile, memoryFile, waitForWrites, decode, dialog, b64 } from './helpers';
import { psdFile, psdGuides, bmpFile, rawPsd, alphaNames } from '../helpers/psd';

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

  test('a saved selection named "Transparency" counts as lost: Ctrl+S offers a copy instead of writing over the file', async ({ app }) => {
    // (an opaque file with layers, its merged image keeping a saved selection named "Transparency"; nothing in the file
    // says it is the merged image's transparency)
    const bytes = rawPsd({
      width: 8, height: 6, mode: 3, composite: [10, 20, 30, 0], resources: [alphaNames('Transparency')],
      layers: [{ name: 'A', left: 0, top: 0, width: 8, height: 6, channels: [[-1, 255], [0, 200], [1, 30], [2, 30]] }],
    });
    const d = await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'mask.psd'); }, b64(bytes));
    expect(d.psdLosses).toEqual(['alpha']);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('alpha channels');
    await expect(save.locator('input.text-input')).toHaveValue('mask (copy)');
    expect(await writes(app, 'mask.psd')).toBe(0);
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

  test('a glow drawn with a gradient is no loss (the gradient is kept for the file), nor is a glow of one color or one not in use', async ({ app }) => {
    const open = (o: { glow: 'gradient' | 'noise' | 'solid' | 'listed'; inner?: boolean }, name: string) =>
      app.evaluate(([b, name]) => window.__photopane.openFile(b, name), [b64(psdFile(o)), name] as const);
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    expect((await open({ glow: 'gradient', inner: true }, 'inner.psd')).psdLosses).toEqual([]);
    expect((await open({ glow: 'noise' }, 'noise.psd')).psdLosses).toEqual([]);
    expect((await open({ glow: 'gradient' }, 'glow.psd')).psdLosses).toEqual([]);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'glow.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);

    expect((await open({ glow: 'listed' }, 'listed.psd')).psdLosses).toEqual([]);
    const solid = await open({ glow: 'solid' }, 'solid.psd');
    expect(solid.psdLosses).toEqual([]);
    expect((await app.evaluate(() => window.__photopane.layer())).effects.outerGlow).toMatchObject({ enabled: true, color: { r: 255, g: 230, b: 40 } });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'solid.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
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

  // (the first write into the file is held back until `release()`, as a large PSD on a slow disk; `started`: writes
  // begun, `finished`: the order they ended in)
  const slowFirstWrite = (page: import('@playwright/test').Page, name: string) => page.evaluate(name => {
    const h = window.__photopane.file(name)!.handle, open = h.createWritable;
    const w = window as any;
    w.__writes = { started: 0, finished: [] as number[] };
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    w.__releaseFirstWrite = release;
    h.createWritable = async () => {
      const k = w.__writes.started++, ws = await open();
      return { write: ws.write, close: async () => { if (k === 0) await held; await ws.close(); w.__writes.finished.push(k); } };
    };
  }, name);

  // (the same for the file the save window makes: `started` counts its writes too)
  const slowNewFile = (page: import('@playwright/test').Page) => page.evaluate(() => {
    const w = window as any, pick = (window.__photopane.savePicker('memory'), w.showSaveFilePicker);
    w.__writes = { started: 0 };
    const held = new Promise<void>(r => { w.__releaseFirstWrite = r; });
    w.showSaveFilePicker = async (o: unknown) => {
      const h = await pick(o), open = h.createWritable;
      h.createWritable = async () => {
        const k = w.__writes.started++, ws = await open();
        return { write: ws.write, close: async () => { if (k === 0) await held; await ws.close(); } };
      };
      return h;
    };
  });
  const writing = (page: import('@playwright/test').Page) => page.waitForFunction(() => (window as any).__writes.started === 1);
  const release = (page: import('@playwright/test').Page) => page.evaluate(() => (window as any).__releaseFirstWrite());
  /** A vertical guide pulled out of the left ruler, to about x. */
  async function pullGuide(page: import('@playwright/test').Page, x: number) {
    const [from, to] = await page.evaluate(async x => {
      const pp = window.__photopane;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      const r = pp.app.viewport.el.getBoundingClientRect(), p = pp.toScreen(x, 24);
      return [{ x: r.left + 8, y: p.y }, p];
    }, x);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await doc(page)).guides.v.length).toBe(1);
  }

  test('a guide set while a PNG is being written leaves the picture saved, as the file keeps no guides; a change of the picture beside it does not', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'picture.png');
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await expect(app.locator('.tab-name', { hasText: 'picture' })).toContainText('•');
    await app.keyboard.press('Control+s');
    await writing(app);
    await pullGuide(app, 40);
    expect(await writes(app, 'picture.png'), 'still being written').toBe(0);
    await release(app);
    await waitForWrites(app, 'picture.png');
    await expect(app.locator('.toast', { hasText: 'Saved' })).toBeVisible();
    expect((await doc(app)).dirty).toBe(false);
    await expect(app.locator('.tab-name', { hasText: 'picture' })).not.toContainText('•');

    // another picture, with one more change of it after the guide
    await app.evaluate(b => window.__photopane.openFile(b, 'second.png'), await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'second.png');
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await writing(app);
    await pullGuide(app, 40);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 10, y: 0, w: 3, h: 3 }, '#000000'));
    await release(app);
    await waitForWrites(app, 'second.png');
    await expect.poll(() => app.evaluate(() => (window as any).__writes.finished)).toEqual([0]);
    await app.evaluate(() => window.__photopane.settle());
    expect((await doc(app)).dirty, 'the change after the guide is not in the file').toBe(true);
  });

  for (const [format, ext] of [['JPEG', 'jpg'], ['WebP', 'webp']] as const) {
    test(`a guide set while Save As writes a ${format} leaves the picture saved`, async ({ app }) => {
      await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
      await slowNewFile(app);
      await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
      await app.keyboard.press('Control+Shift+s');
      const save = dialog(app, 'Save As');
      await save.locator('.seg-btn', { hasText: format }).click();
      await save.locator('input.text-input').fill('other');
      await save.locator('.btn.primary').click();
      await writing(app);
      // (the save window covers the rulers: the guide is set as one pulled out of a ruler is)
      await app.evaluate(() => { const a = window.__photopane.app, d = a.doc!; d.addGuide('v', 40); a.guidesEdited(d, 'h.newGuide'); });
      await release(app);
      await waitForWrites(app, `other.${ext}`);
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await doc(app)).toMatchObject({ fileName: `other.${ext}`, dirty: false, guides: { v: [40] } });
    });
  }

  test('a guide set while Save As writes a PSD, which keeps guides, leaves the picture unsaved; Ctrl+S then writes it', async ({ app }) => {
    // (opened and not changed: nothing but the guide is there to save)
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await slowNewFile(app);
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PSD' }).click();
    await save.locator('.btn.primary').click();
    await writing(app);
    await app.evaluate(() => { const a = window.__photopane.app, d = a.doc!; d.addGuide('v', 40); a.guidesEdited(d, 'h.newGuide'); });
    expect((await doc(app)).dirty, 'still the PNG, which keeps no guides').toBe(false);
    await release(app);
    await waitForWrites(app, 'picture.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await doc(app)).toMatchObject({ fileName: 'picture.psd', dirty: true, guides: { v: [40] } });
    expect(psdGuides((await memoryFile(app, 'picture.psd'))!.bytes)?.guides ?? []).toEqual([]);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.psd', 2);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    expect(psdGuides((await memoryFile(app, 'picture.psd'))!.bytes)!.guides!.map(g => g.location)).toEqual([40]);
  });

  test('a second Ctrl+S waits for the first write and then writes the picture as it is: the file ends with the newest', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'picture.png');
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writes.started === 1);
    // (the first file is being written: one more change, saved again)
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 10, y: 0, w: 3, h: 3 }, '#000000'));
    await app.keyboard.press('Control+s');
    await app.waitForTimeout(300);
    await app.evaluate(() => (window as any).__releaseFirstWrite());
    await waitForWrites(app, 'picture.png', 2);
    const file = await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[1, 1], [11, 1]]);
    expectColor(file.colors[0], [255, 255, 255, 255], 0);
    expectColor(file.colors[1], [0, 0, 0, 255], 0);
    expect(await app.evaluate(() => (window as any).__writes.finished)).toEqual([0, 1]);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
  });

  test('Save As over the picture\'s own file waits for a Ctrl+S still being written, and ends with the newest picture', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'picture.png');
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writes.started === 1);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 10, y: 0, w: 3, h: 3 }, '#000000'));
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PNG' }).click();
    await expect(save.locator('input.text-input')).toHaveValue('picture');
    await save.locator('.btn.primary').click();
    await app.waitForTimeout(300);
    await app.evaluate(() => (window as any).__releaseFirstWrite());
    await waitForWrites(app, 'picture.png', 2);
    await expect(app.locator('.dlg')).toHaveCount(0);
    const file = await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[1, 1], [11, 1]]);
    expectColor(file.colors[0], [255, 255, 255, 255], 0);
    expectColor(file.colors[1], [0, 0, 0, 255], 0);
    expect(await app.evaluate(() => (window as any).__writes.finished)).toEqual([0, 1]);
    expect(await doc(app)).toMatchObject({ fileName: 'picture.png', dirty: false });
  });

  test('a tab closed while its Ctrl+S is being written: Save, over its own file, writes after it, then the tab closes', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'picture.png');
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writes.started === 1);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 10, y: 0, w: 3, h: 3 }, '#000000'));
    await app.evaluate(() => window.__photopane.run('close'));
    const ask = dialog(app, 'PhotoPane');
    await expect(ask.locator('.dlg-text')).toContainText('picture');
    await ask.locator('.btn.primary').click();
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PNG' }).click();
    await expect(save.locator('input.text-input')).toHaveValue('picture');
    await save.locator('.btn.primary').click();
    await app.waitForTimeout(300);
    expect(await app.evaluate(() => window.__photopane.documents().length), 'open while its file waits').toBe(1);
    await app.evaluate(() => (window as any).__releaseFirstWrite());
    await waitForWrites(app, 'picture.png', 2);
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().length)).toBe(0);
    const file = await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[1, 1], [11, 1]]);
    expectColor(file.colors[0], [255, 255, 255, 255], 0);
    expectColor(file.colors[1], [0, 0, 0, 255], 0);
    expect(await app.evaluate(() => (window as any).__writes.finished)).toEqual([0, 1]);
  });

  test('Save As to another file while a Ctrl+S is being written: each file gets its own picture, the tab ends on the new one', async ({ app }) => {
    await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'picture.png'); }, await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'picture.png');
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writes.started === 1);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 10, y: 0, w: 3, h: 3 }, '#000000'));
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PNG' }).click();
    await save.locator('input.text-input').fill('other');
    await save.locator('.btn.primary').click();
    await app.waitForTimeout(300);
    expect(await writes(app, 'other.png'), 'the new file waits for its turn').toBe(0);
    await app.evaluate(() => (window as any).__releaseFirstWrite());
    await waitForWrites(app, 'other.png');
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await writes(app, 'picture.png')).toBe(1);
    // the old file has the picture as it was at Ctrl+S, the new one as it was at Save As
    const old = await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[1, 1], [11, 1]]);
    expectColor(old.colors[0], [255, 255, 255, 255], 0);
    expectColor(old.colors[1], [224, 32, 32, 255], 0);
    const now = await decode(app, (await memoryFile(app, 'other.png'))!.bytes, [[1, 1], [11, 1]]);
    expectColor(now.colors[0], [255, 255, 255, 255], 0);
    expectColor(now.colors[1], [0, 0, 0, 255], 0);
    expect(await doc(app)).toMatchObject({ fileName: 'other.png', name: 'other', dirty: false });
  });

  test('a Ctrl+S waiting behind another tab\'s slow write asks to write into its file at once, while the key still counts', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await slowFirstWrite(app, 'picture.png');
    // (a file opened for reading: the browser asks before it is written, and only while the user's key or click counts)
    const other = await app.evaluate(b => window.__photopane.openFile(b, 'other.png'), await quartersFile(app, 64, 48));
    await app.evaluate(() => {
      const w = window as any, h = window.__photopane.file('other.png')!.handle, open = h.createWritable;
      const perm = w.__perm = { state: 'prompt', asked: 0, askedWhileHeld: false };
      h.queryPermission = async () => perm.state;
      h.requestPermission = async () => { perm.asked++; perm.askedWhileHeld = w.__writes.finished.length === 0; perm.state = 'granted'; return perm.state; };
      h.createWritable = async () => {
        if (perm.state !== 'granted') throw new DOMException('The request is not allowed.', 'NotAllowedError');
        return open();
      };
    });
    const first = (await app.evaluate(() => window.__photopane.documents()))[0].id;
    await app.evaluate(id => window.__photopane.activate(id), first);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writes.started === 1);
    await app.evaluate(id => window.__photopane.activate(id), other.id);
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#000000'));
    await app.keyboard.press('Control+s');
    await app.waitForTimeout(300);
    expect(await app.evaluate(() => (window as any).__perm)).toEqual({ state: 'granted', asked: 1, askedWhileHeld: true });
    expect(await writes(app, 'other.png')).toBe(0);
    await app.evaluate(() => (window as any).__releaseFirstWrite());
    await waitForWrites(app, 'other.png');
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    expect(await app.locator('.toast.error').count()).toBe(0);
  });

  test('a write that fails says so and leaves the picture unsaved', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
    await app.evaluate(() => { window.__photopane.file('picture.png')!.failWith = 'The disk is full'; });
    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    await expect(app.locator('.toast.error')).toContainText('The disk is full');
    expect(await doc(app)).toMatchObject({ dirty: true });
    expect(await writes(app, 'picture.png')).toBe(0);
    // (the failed write does not hold up the next one)
    await app.evaluate(() => { window.__photopane.file('picture.png')!.failWith = null; });
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png');
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
  });

  for (const [what, command, title] of [['Save As', 'saveAs', 'Save As'], ['Export', 'export', 'Export']]) {
    test(`${what} into the picture's own file, picked in the browser's window, that fails: the file is empty, so the picture is unsaved, and a message says so`, async ({ app }) => {
      await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 64, 48));
      // (the window empties the file picked in it as it closes, before the page is told which it is)
      await app.evaluate(() => {
        const w = window as any, f = window.__photopane.file('picture.png')!, begin = f.handle.createWritable, held = new Promise<void>(r => { w.__release = r; });
        f.failWith = 'The disk is full';
        w.showSaveFilePicker = async () => {
          f.bytes = new Uint8Array(0);
          return { ...f.handle, createWritable: async () => { w.__writing = true; await held; return begin(); } };
        };
      });
      await app.evaluate(c => window.__photopane.run(c), command);
      const save = dialog(app, title);
      await save.getByRole('button', { name: 'PNG', exact: true }).click();
      await save.locator('input.text-input').fill('another');
      await save.locator('.btn.primary').click();
      // (Save As: from the start, as the page may be closed before the file is written)
      await app.waitForFunction(() => (window as any).__writing === true);
      expect((await doc(app)).dirty).toBe(command === 'saveAs');
      await app.evaluate(() => (window as any).__release());
      await expect(app.locator('.toast.error')).toHaveText(['Error: The disk is full', '"picture.png" could not be written and is empty now. The document is marked as unsaved: save it again.']);
      expect((await memoryFile(app, 'picture.png'))!.bytes).toHaveLength(0);
      await save.getByRole('button', { name: 'Cancel', exact: true }).click();
      expect(await doc(app)).toMatchObject({ fileName: 'picture.png', hasFile: true, dirty: true });
      await expect(app.locator('.tab.on .tab-name')).toHaveText('picture •');
      // (closing it asks)
      await app.evaluate(() => window.__photopane.run('close'));
      await dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "picture" before closing?' }).getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);

      await app.evaluate(() => { window.__photopane.file('picture.png')!.failWith = null; });
      await app.keyboard.press('Control+s');
      await waitForWrites(app, 'picture.png');
      await expect.poll(async () => (await doc(app)).dirty).toBe(false);
      expectColor((await decode(app, (await memoryFile(app, 'picture.png'))!.bytes, [[2, 2]])).colors[0], [224, 32, 32, 255], 0);
    });
  }

  test('a picture dropped into the browser\'s window, saved over the file it came from, that fails: it is unsaved, and a message says so', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    await app.locator('.viewport:not(.hidden)').drop({ files: { name: 'dropped.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') } });
    await expect(app.locator('.tab.on .tab-name')).toHaveText('dropped');
    // (which file it came from the program is not told)
    expect(await doc(app)).toMatchObject({ hasFile: false, dirty: false });
    await app.evaluate(() => {
      const pp = window.__photopane, w = window as any;
      pp.savePicker('memory');
      const pick = w.showSaveFilePicker;
      w.showSaveFilePicker = async (o: { suggestedName?: string }) => { const h = await pick(o); pp.file(o.suggestedName!)!.failWith = 'The disk is full'; return h; };
    });
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await save.getByRole('button', { name: 'PNG', exact: true }).click();
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(app.locator('.toast.error')).toHaveText(['Error: The disk is full', '"dropped.png" could not be written and is empty now. The document is marked as unsaved: save it again.']);
    await save.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.tab.on .tab-name')).toHaveText('dropped •');
    await app.evaluate(() => window.__photopane.run('close'));
    await expect(dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "dropped" before closing?' })).toBeVisible();
  });

  test('Save As under the picture\'s own name, or Ctrl+S, that fails leaves the file as it was: a picture with no changes stays saved', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), png);
    await app.evaluate(() => { window.__photopane.file('picture.png')!.failWith = 'The disk is full'; });
    await app.keyboard.press('Control+s');
    await expect(app.locator('.toast.error')).toHaveText(['Error: The disk is full']);
    await app.evaluate(() => { window.__photopane.file('picture.png')!.failWith = 'The disk is gone'; });
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.getByRole('button', { name: 'PNG', exact: true }).click();
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(app.locator('.toast.error').last()).toHaveText('Error: The disk is gone');
    expect(await writes(app, 'picture.png')).toBe(0);
    await save.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await app.locator('.toast', { hasText: 'is empty now' }).count()).toBe(0);
    expect(b64((await memoryFile(app, 'picture.png'))!.bytes)).toBe(png);
    expect(await doc(app)).toMatchObject({ hasFile: true, dirty: false });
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
