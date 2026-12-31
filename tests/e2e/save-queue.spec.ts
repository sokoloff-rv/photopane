import { test, expect, expectColor, quartersFile, QUARTERS, memoryFile, waitForWrites, decode, dialog, drag, pixel, b64 } from './helpers';
import { psdFile, psdGuides } from '../helpers/psd';

/**
 * Ctrl+S pressed while an earlier file is still being written waits for it, and the editor goes on working meanwhile.
 * What reaches the file is the picture as it was when the keys were pressed: nothing still under way in it (the preview
 * of a correction, a transform, a stroke, a text being typed), which may be cancelled, and nothing done since.
 */
type Page = import('@playwright/test').Page;
const doc = (page: Page, id?: number) => page.evaluate(id => window.__photopane.document(id), id);
const writes = (page: Page, name: string) => page.evaluate(n => window.__photopane.file(n)?.writes ?? 0, name);
const openPicture = async (page: Page, name: string) => page.evaluate(([b, n]) => window.__photopane.openFile(b, n), [await quartersFile(page, 64, 48), name] as const);
const fill = (page: Page, x: number, color: string) => page.evaluate(([x, color]) => window.__photopane.fillRect(undefined, { x: x as number, y: 0, w: 6, h: 6 }, color as string), [x, color] as const);
/** The first write into a file ends only once `release` is called, as a large PSD on a slow disk. */
const holdFirstWrite = (page: Page, name: string) => page.evaluate(name => {
  const h = window.__photopane.file(name)!.handle, begin = h.createWritable, w = window as any;
  const held = new Promise<void>(r => { w.__release = r; });
  let n = 0;
  h.createWritable = async () => { const first = !n++, ws = await begin(); w.__writing = true; return { write: ws.write, close: async () => { if (first) await held; await ws.close(); } }; };
}, name);
const release = (page: Page) => page.evaluate(() => (window as any).__release());
/** Ctrl+S, its write begun and held. */
async function saveHeld(page: Page) {
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => (window as any).__writing === true);
}
/** Every save asked for so far is over (each says «Saved»), and the panels show it. */
async function saved(page: Page, times: number) {
  await expect(page.locator('.toast', { hasText: 'Saved' })).toHaveCount(times);
  await page.evaluate(() => window.__photopane.settle());
}
/** The colours at some points of the picture a file has: of a PSD, as the editor opens it. */
async function fileColors(page: Page, name: string, points: [number, number][]) {
  const bytes = (await memoryFile(page, name))!.bytes;
  if (!name.endsWith('.psd')) return (await decode(page, bytes, points)).colors;
  const shown = await doc(page);
  await page.evaluate(b => window.__photopane.openFile(b, 'read.psd', { file: false }), b64(bytes));
  const out = [];
  for (const [x, y] of points) out.push(await pixel(page, x, y));
  await page.evaluate(() => window.__photopane.closeDocument());
  await page.evaluate(id => window.__photopane.activate(id), shown.id);
  return out;
}

/** What may be under way in the picture as the turn of a save comes: how it is begun, and how it is dropped. */
const UNDER_WAY: { what: string; begin: (page: Page) => Promise<void>; drop: (page: Page) => Promise<void> }[] = [
  {
    what: 'a correction window open',
    begin: async page => {
      await page.evaluate(() => window.__photopane.run('invert'));
      await expect(dialog(page, 'Invert')).toBeVisible();
      await expect.poll(async () => (await pixel(page, 5, 40))[0]).toBeGreaterThan(200);
    },
    drop: async page => { await dialog(page, 'Invert').getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(page.locator('.dlg')).toHaveCount(0); },
  },
  {
    what: 'a transform under way',
    begin: async page => {
      await page.keyboard.press('Control+t');
      await drag(page, [32, 10], [32, 30]);
      await expect.poll(async () => (await pixel(page, 5, 2))[3], 'moved down').toBe(0);
    },
    drop: async page => { await page.keyboard.press('Escape'); },
  },
  {
    what: 'a brush stroke under way',
    begin: async page => {
      await page.evaluate(() => { const pp = window.__photopane; pp.app.setColor('fg', { r: 0, g: 0, b: 0 }); return pp.setTool('brush', { size: 30, hardness: 100, opacity: 100, flow: 100 }); });
      const [a, b] = await page.evaluate(() => [window.__photopane.toScreen(2, 40), window.__photopane.toScreen(20, 40)]);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 5 });
      await expect.poll(async () => (await pixel(page, 5, 40)).slice(0, 3)).toEqual([0, 0, 0]);
    },
    // (undone while the button is still down: only the stroke goes)
    drop: async page => { await page.keyboard.press('Control+z'); await page.mouse.up(); },
  },
  {
    what: 'the layer\'s opacity being dragged',
    begin: async page => {
      const at = (await page.locator('.panel.layers .num-label', { hasText: 'Opacity' }).boundingBox())!;
      await page.mouse.move(at.x + 5, at.y + 5);
      await page.mouse.down();
      await page.mouse.move(at.x - 55, at.y + 5, { steps: 4 });
      await expect.poll(async () => (await pixel(page, 60, 40))[3]).toBeLessThan(200);
    },
    // (dragged back to where it was: no step comes of it)
    drop: async page => {
      const at = (await page.locator('.panel.layers .num-label', { hasText: 'Opacity' }).boundingBox())!;
      await page.mouse.move(at.x + 5, at.y + 5, { steps: 4 });
      await page.mouse.up();
    },
  },
];

test.describe('a Ctrl+S that waits for a slow write', () => {
  for (const name of ['picture.png', 'layers.psd']) for (const { what, begin, drop } of UNDER_WAY) {
    test(`${name}, ${what}: pressed twice, the file gets nothing of it; with a change between, the change alone`, async ({ app }) => {
      await openPicture(app, 'picture.png');
      if (name.endsWith('.psd')) {
        const psd = b64(await app.evaluate(async () => Array.from(await window.__photopane.exportBytes('psd'))).then(a => new Uint8Array(a)));
        await app.evaluate(([b, n]) => window.__photopane.openFile(b, n), [psd, name] as const);
      }
      await holdFirstWrite(app, name);
      await fill(app, 0, '#ffffff');
      await saveHeld(app);
      await app.keyboard.press('Control+s');
      // (one more change, saved as well while the first file is still being written)
      await fill(app, 40, '#000000');
      await app.keyboard.press('Control+s');
      const steps = await app.evaluate(() => window.__photopane.history().steps);
      await begin(app);
      expect(await writes(app, name), 'still being written').toBe(0);
      await release(app);
      await saved(app, 3);
      // (the second had nothing new to write)
      expect(await writes(app, name)).toBe(2);
      expect((await doc(app)).dirty).toBe(false);
      await drop(app);
      await app.evaluate(() => window.__photopane.settle());
      expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(steps);
      expect((await doc(app)).dirty, 'as it is in the file').toBe(false);
      const points: [number, number][] = [[2, 2], [42, 2], [5, 40], [60, 40]];
      const got = await fileColors(app, name, points);
      for (const [i, want] of [QUARTERS.white, [0, 0, 0, 255], QUARTERS.blue, QUARTERS.yellow].entries()) {
        expectColor(got[i], want, 1, `in the file at ${points[i]}`);
        expectColor(await pixel(app, ...points[i]), want, 1, `on screen at ${points[i]}`);
      }
    });
  }

  test('a text begun meanwhile is not in the file; typed to its end, it is one more change to save', async ({ app }) => {
    await openPicture(app, 'picture.png');
    await holdFirstWrite(app, 'picture.png');
    await fill(app, 0, '#ffffff');
    await saveHeld(app);
    await fill(app, 40, '#000000');
    await app.keyboard.press('Control+s');
    await app.evaluate(() => { const pp = window.__photopane; pp.app.setColor('fg', { r: 0, g: 0, b: 0 }); return pp.setTool('text', { size: 40, font: 'Arial' }); });
    await drag(app, [2, 10], [62, 46]);
    await expect(app.locator('textarea.text-input-proxy')).toBeFocused();
    await app.keyboard.type('MMMM');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.text))).toEqual([null, 'MMMM']);
    await release(app);
    await saved(app, 2);
    const clean = await app.evaluate(async () => {
      const p = await createImageBitmap(new Blob([window.__photopane.file('picture.png')!.bytes as BlobPart])), c = document.createElement('canvas');
      c.width = p.width; c.height = p.height;
      const g = c.getContext('2d')!;
      g.drawImage(p, 0, 0);
      const px = g.getImageData(0, 12, 64, 36).data;
      let black = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 60) black++;
      return black;
    });
    expect(clean, 'pixels of the letters in the file').toBe(0);
    expect(await app.evaluate(() => window.__photopane.tool().busy), 'the text is still being typed').toBe(true);
    expect((await doc(app)).dirty).toBe(false);
    await app.keyboard.press('Escape');
    await expect.poll(async () => (await doc(app)).dirty).toBe(true);
  });

  test('a stroke dropped as a file opened meanwhile takes its place is not in the file of the picture left', async ({ app }) => {
    await openPicture(app, 'picture.png');
    const id = (await doc(app)).id;
    await holdFirstWrite(app, 'picture.png');
    await fill(app, 0, '#ffffff');
    await saveHeld(app);
    await fill(app, 40, '#000000');
    await app.keyboard.press('Control+s');
    // (another file, slow to be read, comes while the brush is held down)
    const other = await quartersFile(app, 64, 48);
    await UNDER_WAY.find(u => u.what === 'a brush stroke under way')!.begin(app);
    await app.evaluate(b => window.__photopane.openFile(b, 'other.png'), other);
    await app.mouse.up();
    expect((await doc(app)).id).not.toBe(id);
    await release(app);
    await saved(app, 2);
    const [white, black, blue] = await fileColors(app, 'picture.png', [[2, 2], [42, 2], [5, 40]]);
    expectColor(white, QUARTERS.white, 0);
    expectColor(black, [0, 0, 0, 255], 0);
    expectColor(blue, QUARTERS.blue, 0, 'where the stroke was');
    await app.evaluate(id => window.__photopane.activate(id), id);
    expect((await doc(app)).dirty).toBe(false);
    expectColor(await pixel(app, 5, 40), QUARTERS.blue, 0, 'on screen where the stroke was');
  });

  test('a change made after it was pressed is not written, and is still to be saved: closed with Don\'t Save, the file does not have it', async ({ app }) => {
    await openPicture(app, 'picture.png');
    await holdFirstWrite(app, 'picture.png');
    await fill(app, 0, '#ffffff');
    await saveHeld(app);
    await fill(app, 20, '#000000');
    await app.keyboard.press('Control+s');
    await fill(app, 40, '#000000');
    await app.evaluate(() => window.__photopane.run('close'));
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Don\'t Save', exact: true }).click();
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().length)).toBe(0);
    await release(app);
    await waitForWrites(app, 'picture.png', 2);
    const [first, second, third] = await fileColors(app, 'picture.png', [[2, 2], [22, 2], [42, 2]]);
    expectColor(first, QUARTERS.white, 0);
    expectColor(second, [0, 0, 0, 255], 0);
    expectColor(third, QUARTERS.green, 0, 'not to be saved');
  });

  test('a change undone after it was pressed is in the file, and the picture is unsaved', async ({ app }) => {
    await openPicture(app, 'picture.png');
    await holdFirstWrite(app, 'picture.png');
    await fill(app, 0, '#ffffff');
    await saveHeld(app);
    await fill(app, 40, '#000000');
    await app.keyboard.press('Control+s');
    await app.keyboard.press('Control+z');
    await expect.poll(() => pixel(app, 42, 2)).toEqual(QUARTERS.green);
    await release(app);
    await saved(app, 2);
    expectColor((await fileColors(app, 'picture.png', [[42, 2]]))[0], [0, 0, 0, 255], 0);
    expect((await doc(app)).dirty).toBe(true);
  });

  test('once the write is over, Ctrl+S writes the file again, changed or not', async ({ app }) => {
    await openPicture(app, 'picture.png');
    await fill(app, 0, '#ffffff');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png');
    await saved(app, 1);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png', 2);
  });

  test('a new guide written with a correction window open keeps its id at the next save', async ({ app }) => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    await app.evaluate(b => window.__photopane.openFile(b, 'guides.psd'), b64(psdFile({ guides: { guides: [{ location: 10, direction: 'vertical', id }] } })));
    const ids = async () => psdGuides((await memoryFile(app, 'guides.psd'))!.bytes)!.guides!.map(g => [g.location, g.id]);
    await holdFirstWrite(app, 'guides.psd');
    await fill(app, 0, '#ff0000');
    await saveHeld(app);
    await app.evaluate(() => { const a = window.__photopane.app, d = a.doc!; d.addGuide('v', 30); a.guidesEdited(d, 'h.newGuide'); });
    await app.keyboard.press('Control+s');
    await app.evaluate(() => window.__photopane.run('invert'));
    await expect(dialog(app, 'Invert')).toBeVisible();
    await release(app);
    await saved(app, 2);
    const first = await ids();
    expect(first).toEqual([[10, id], [30, expect.stringMatching(/^[0-9a-f-]{36}$/)]]);
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await fill(app, 0, '#00ff00');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'guides.psd', 3);
    expect(await ids()).toEqual(first);
  });

  test('closing the window: Save, for a PSD whose Ctrl+S is still being written, waits for it and does not write it twice', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'photo.psd'), b64(psdFile()));
    await holdFirstWrite(app, 'photo.psd');
    await fill(app, 0, '#ff0000');
    await saveHeld(app);
    await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(app.locator('.busy-card')).toBeVisible();
    await release(app);
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
    expect(await writes(app, 'photo.psd')).toBe(1);
    expect((await doc(app)).dirty).toBe(false);
  });
});

/**
 * A crop past the picture's edges, its new area filled by content: applied, with the fill held until `fill()`. The document
 * is cropped at once, its History step comes after the fill.
 */
async function cropWithFill(page: Page) {
  await page.evaluate(() => {
    const w = window as any, Real = window.Worker;
    w.Worker = function (url: URL, o: WorkerOptions) {
      const it = new Real(url, o), post = it.postMessage.bind(it) as (...a: unknown[]) => void;
      it.postMessage = (...a: unknown[]) => { w.__fill = () => post(...a); };
      return it;
    };
    const pp = window.__photopane;
    return pp.setTool('crop', { fill: 'content', ratio: 'free', deletePixels: true });
  });
  await page.evaluate(() => { const t = window.__photopane.app.tool as any; t.rect = { x: 32, y: 24, w: 64, h: 48 }; t.apply(); });
  await expect(page.locator('.busy-card')).toBeVisible();
  expectColor(await page.evaluate(() => Array.from(window.__photopane.app.doc!.composite().getContext('2d')!.getImageData(60, 40, 1, 1).data)), [0, 0, 0, 0], 0, 'cropped, not filled yet');
}
const CORNERS: [number, number][] = [[2, 2], [60, 2], [5, 40], [60, 40]];
const cornersOf = (colors: number[][], first: number[]) => {
  for (const [i, want] of [first, QUARTERS.green, QUARTERS.blue, QUARTERS.yellow].entries()) expectColor(colors[i], want, 1, `at ${CORNERS[i]}`);
};

test.describe('a crop whose new area is still being filled', () => {
  test('is not in the file of a Ctrl+S that waited; done, it is one more change to save', async ({ app }) => {
    await openPicture(app, 'picture.png');
    await holdFirstWrite(app, 'picture.png');
    await fill(app, 20, '#ffffff');
    await saveHeld(app);
    await fill(app, 0, '#ffffff');
    await app.keyboard.press('Control+s');
    await cropWithFill(app);
    await release(app);
    await saved(app, 2);
    expect((await doc(app)).dirty).toBe(false);
    cornersOf(await fileColors(app, 'picture.png', CORNERS), QUARTERS.white);
    await app.evaluate(() => (window as any).__fill());
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.crop');
    await expect(app.locator('.busy')).toHaveCount(0);
    expect((await doc(app)).dirty).toBe(true);
  });

  for (const [name, how] of [['photo.psd', 'into its PSD'], ['picture.png', 'through the save window']]) {
    test(`is not in the file saved ${how} as the app is closed meanwhile`, async ({ app }) => {
      await openPicture(app, 'picture.png');
      if (name === 'photo.psd') {
        const psd = await app.evaluate(async () => { const pp = window.__photopane; return pp.base64(await pp.exportBytes('psd')); });
        await app.evaluate(b => window.__photopane.openFile(b, 'photo.psd'), psd);
      }
      await fill(app, 0, '#ffffff');
      await cropWithFill(app);
      await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
      await dialog(app, 'PhotoPane').getByRole('button', { name: 'Save', exact: true }).click();
      if (name === 'picture.png') {
        await app.evaluate(() => window.__photopane.savePicker('memory'));
        await dialog(app, 'Save As').getByRole('button', { name: 'PNG', exact: true }).click();
        await dialog(app, 'Save As').getByRole('button', { name: 'Save', exact: true }).click();
      }
      expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
      expect(await writes(app, name)).toBe(1);
      cornersOf(await (name.endsWith('.png') ? fileColors(app, name, CORNERS) : app.evaluate(async ([name, points]) => {
        const pp = window.__photopane, c = pp.internals.psd.psdComposite(pp.file(name as string)!.bytes.slice().buffer as ArrayBuffer) as HTMLCanvasElement;
        return (points as [number, number][]).map(([x, y]) => Array.from(c.getContext('2d')!.getImageData(x, y, 1, 1).data));
      }, [name, CORNERS] as const)), QUARTERS.white);
    });
  }
});

test('a transform cancelled just before the turn of a save comes, no frame drawn since: the file does not have it', async ({ app }) => {
  await openPicture(app, 'picture.png');
  await holdFirstWrite(app, 'picture.png');
  await fill(app, 20, '#ffffff');
  await saveHeld(app);
  await fill(app, 0, '#ffffff');
  await app.keyboard.press('Control+s');
  await UNDER_WAY[1].begin(app);
  await app.evaluate(() => {
    const w = window as any, frame = window.requestAnimationFrame;
    w.requestAnimationFrame = () => 1;
    window.__photopane.app.tool.cancel();
    w.__release();
    w.__frames = () => { w.requestAnimationFrame = frame; };
  });
  await waitForWrites(app, 'picture.png', 2);
  await app.evaluate(() => (window as any).__frames());
  cornersOf(await fileColors(app, 'picture.png', CORNERS), QUARTERS.white);
});

test('Undo and Ctrl+S right after it, before the screen has shown the undone picture: the file has it undone', async ({ app }) => {
  await openPicture(app, 'picture.png');
  await fill(app, 0, '#ffffff');
  // (the picture is drawn at rest, whole)
  await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.compositeStale)).toBe(false);
  await app.evaluate(() => { const a = window.__photopane.app; a.run('undo'); a.run('save'); });
  await waitForWrites(app, 'picture.png');
  expectColor((await fileColors(app, 'picture.png', [[2, 2]]))[0], QUARTERS.red, 0);
});

test('a transform begun while the browser asks whether the file may be written is not in the file', async ({ app }) => {
  await openPicture(app, 'picture.png');
  await app.evaluate(() => {
    const h = window.__photopane.file('picture.png')!.handle, w = window as any;
    h.queryPermission = async () => 'prompt';
    h.requestPermission = () => new Promise(r => { w.__asked = true; w.__allow = () => r('granted'); });
  });
  await fill(app, 0, '#ffffff');
  await app.keyboard.press('Control+s');
  await app.waitForFunction(() => (window as any).__asked === true);
  await UNDER_WAY[1].begin(app);
  await app.evaluate(() => (window as any).__allow());
  await saved(app, 1);
  expect((await doc(app)).dirty).toBe(false);
  const [mark, side] = await fileColors(app, 'picture.png', [[2, 2], [5, 40]]);
  expectColor(mark, QUARTERS.white, 0);
  expectColor(side, QUARTERS.blue, 0);
  // (the transform goes on, and applied it is a change to save)
  await app.keyboard.press('Enter');
  await expect.poll(async () => (await doc(app)).dirty).toBe(true);
});
