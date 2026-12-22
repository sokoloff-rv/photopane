import type { Page } from '@playwright/test';
import { test, expect, dialog, expectColor } from './helpers';
import { pictureSent, requests, standIn } from './cloudstub';

/**
 * Remove Background and Select Subject on selected layers and regions, with the local matting models
 * stood in for (`TestApi.stubModels`): `birefnet` and `isnet` keep the left half (`x < w / 2`) of
 * whatever image they are given and mask out the right half (`x >= w / 2`).
 *
 * That makes the crop and target layer directly observable: a 60 px layer placed at x = 200..260 keeps
 * x = 200..230 only when the model receives that layer's own bounding box, not the whole 300 px canvas.
 */

const stub = (page: Page) => page.evaluate(() => { window.__photopane.stubModels(); });
const history = (page: Page) => page.evaluate(() => window.__photopane.history());

/** Select one or more layers by name in the Layers panel. */
async function choose(page: Page, ...names: string[]) {
  const row = (n: string) => page.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
  await row(names[0]).click();
  for (const n of names.slice(1)) await row(n).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(async () => (await page.evaluate(() => window.__photopane.app.layersPanel.chosen(window.__photopane.app.doc).map(l => l.name))).sort()).toEqual([...names].sort());
}

/** Run Remove Background or Select Subject through its command and confirm the dialog (and download if asked). */
async function runSubjectCommand(page: Page, cmd: 'removeBg' | 'selectSubject', title: string, o: { download?: boolean; engine?: 'local' | 'localFast' } = {}) {
  await page.evaluate(c => window.__photopane.run(c), cmd);
  const win = dialog(page, title);
  await expect(win).toBeVisible();
  if (o.engine) await win.locator('select').selectOption(o.engine);
  const steps = (await history(page)).steps.length;
  await win.locator('.btn.primary').click();
  if (o.download) {
    const ask = dialog(page, 'Model download');
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'Download', exact: true }).click();
  }
  await expect.poll(async () => (await history(page)).steps.length).toBe(steps + 1);
  await expect(page.locator('.busy')).toHaveCount(0);
  await page.evaluate(() => window.__photopane.settle());
}

/** Read the alpha of a layer's mask at document coordinates (x, y). */
const maskAlphaAt = (page: Page, name: string, x: number, y: number) =>
  page.evaluate(([n, x, y]) => {
    const d = window.__photopane.app.doc!, l = d.layers.find(k => k.name === n)!;
    const m = l.mask;
    if (!m) return -1;
    const lx = x - m.x, ly = y - m.y;
    if (lx < 0 || ly < 0 || lx >= m.w || ly >= m.h) return m.fill;
    return m.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(lx, ly, 1, 1).data[3];
  }, [name, x, y] as const);

/** Read the current document selection mask alpha at document coordinates (x, y), and its bounds. */
const selInfo = (page: Page, pts: [number, number][]) =>
  page.evaluate(pts => {
    const s = window.__photopane.app.doc!.selection;
    if (!s) return null;
    const g = s.mask.getContext('2d', { willReadFrequently: true })!;
    return {
      bounds: { ...s.bounds },
      alphas: pts.map(([x, y]) => g.getImageData(x, y, 1, 1).data[3]),
    };
  }, pts);

/** A selection drawn with rectangles, each at its own strength (0…1). */
const selectParts = (page: Page, ...parts: { rect: [number, number, number, number]; strength: number }[]) =>
  page.evaluate(async parts => {
    const pp = window.__photopane, d = pp.app.doc!;
    d.selection = pp.internals.Selection.fromDraw(d.width, d.height, g => {
      for (const p of parts) { g.fillStyle = `rgba(255,255,255,${p.strength})`; g.fillRect(...p.rect); }
    });
    pp.app.update('overlay');
    await pp.settle();
  }, parts);

test.describe('Remove Background and Select Subject on selected layers', () => {
  test('Remove Background crops to the active layer bounds instead of the whole canvas', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#ffffff' });
      await pp.addLayer({ name: 'Card', x: 200, y: 40, width: 60, height: 60, fill: 'rgb(224,32,32)' });
    });

    await runSubjectCommand(app, 'removeBg', 'Remove Background', { download: true });

    // Left half of Card (200..230) is kept; right half (230..260) is masked out to reveal white Background.
    expectColor(await app.evaluate(() => window.__photopane.pixel(210, 70)), [224, 32, 32, 255], 3, 'left half kept');
    expectColor(await app.evaluate(() => window.__photopane.pixel(245, 70)), [255, 255, 255, 255], 3, 'right half masked');
    expect(await maskAlphaAt(app, 'Card', 210, 70)).toBeGreaterThan(240);
    expect(await maskAlphaAt(app, 'Card', 245, 70)).toBeLessThan(10);
  });

  test('Remove Background preserves and masks off-canvas pixels of a layer', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: '#ffffff' });
      await pp.addLayer({ name: 'Wide', x: -40, y: 30, width: 100, height: 60, fill: 'rgb(32,96,224)' });
    });

    await runSubjectCommand(app, 'removeBg', 'Remove Background', { download: true, engine: 'localFast' });

    // Wide spans x = -40..60 (100 px wide): left half -40..10 kept (including off-canvas), right half 10..60 masked.
    expect(await maskAlphaAt(app, 'Wide', -20, 60)).toBeGreaterThan(240);
    expect(await maskAlphaAt(app, 'Wide', 5, 60)).toBeGreaterThan(240);
    expect(await maskAlphaAt(app, 'Wide', 35, 60)).toBeLessThan(10);

    // Moving the layer onto the canvas reveals the masked off-canvas half cleanly.
    await app.evaluate(async () => {
      const d = window.__photopane.app.doc!, l = d.layers.find(x => x.name === 'Wide')!;
      l.x += 60; l.mask!.x += 60; l.touch(); d.invalidate();
      await window.__photopane.settle();
    });
    expectColor(await app.evaluate(() => window.__photopane.pixel(40, 60)), [32, 96, 224, 255], 3, 'moved off-canvas left half visible');
    expectColor(await app.evaluate(() => window.__photopane.pixel(95, 60)), [255, 255, 255, 255], 3, 'moved right half masked');
  });

  test('Remove Background goes by what is on a layer, not by its transparent margins', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#ffffff' });
      // 160 × 100 at (100, 20), opaque only in 80 × 60 at (180, 40): the left half of the layer is empty
      const w = 160, h = 100, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 20; y < 80; y++) for (let x = 80; x < 160; x++) px.set([224, 32, 32, 255], (y * w + x) * 4);
      await pp.addLayer({ name: 'Padded', x: 100, y: 20, width: w, height: h, pixels: px });
    });

    await runSubjectCommand(app, 'removeBg', 'Remove Background', { download: true });

    // the left half of what is on the layer (180..220) is kept, the right half (220..260) masked
    expect(await maskAlphaAt(app, 'Padded', 190, 70)).toBeGreaterThan(240);
    expect(await maskAlphaAt(app, 'Padded', 210, 70)).toBeGreaterThan(240);
    expect(await maskAlphaAt(app, 'Padded', 230, 70)).toBeLessThan(10);
    expectColor(await app.evaluate(() => window.__photopane.pixel(210, 70)), [224, 32, 32, 255], 3, 'left half of the content kept');
    expectColor(await app.evaluate(() => window.__photopane.pixel(230, 70)), [255, 255, 255, 255], 3, 'right half of the content masked');
  });

  test('Remove Background leaves what is half transparent as it is: its own transparency counts once', async ({ app }) => {
    await stub(app);
    for (const engine of ['local', 'localFast'] as const) {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 200, height: 100, background: 'transparent' });
        // opaque above, half transparent below
        const px = new Uint8ClampedArray(200 * 100 * 4);
        for (let i = 0; i < 20_000; i++) px.set([224, 32, 32, i < 10_000 ? 255 : 128], i * 4);
        await pp.addLayer({ name: 'Glass', x: 0, y: 0, width: 200, height: 100, pixels: px });
      });
      await runSubjectCommand(app, 'removeBg', 'Remove Background', { download: true, engine });
      // (the left half is the subject)
      const seen = await app.evaluate(() => [[50, 25], [50, 75], [150, 25], [150, 75]].map(([x, y]) => window.__photopane.pixel(x, y)[3]));
      expect(seen[0]).toBe(255);
      expect(Math.abs(seen[1] - 128), `${engine}: half transparent, ${seen[1]}`).toBeLessThanOrEqual(1);
      expect(seen.slice(2)).toEqual([0, 0]);
      expect(await maskAlphaAt(app, 'Glass', 50, 75)).toBeGreaterThan(252);
    }
  });

  test('Remove Background works on multiple selected layers in one History step and undoes together', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 240, height: 120, background: '#ffffff' });
      await pp.addLayer({ name: 'Left', x: 20, y: 30, width: 60, height: 60, fill: 'rgb(224,32,32)' });
      await pp.addLayer({ name: 'Untouched', x: 100, y: 40, width: 40, height: 40, fill: 'rgb(32,32,224)' });
      await pp.addLayer({ name: 'Right', x: 160, y: 30, width: 60, height: 60, fill: 'rgb(32,192,32)' });
    });

    await choose(app, 'Left', 'Right');
    const beforeSteps = (await history(app)).steps.length;
    await runSubjectCommand(app, 'removeBg', 'Remove Background', { download: true });

    expect((await history(app)).steps.length).toBe(beforeSteps + 1);
    expectColor(await app.evaluate(() => window.__photopane.pixel(30, 60)), [224, 32, 32, 255], 3, 'Left kept');
    expectColor(await app.evaluate(() => window.__photopane.pixel(65, 60)), [255, 255, 255, 255], 3, 'Left masked');
    expectColor(await app.evaluate(() => window.__photopane.pixel(170, 60)), [32, 192, 32, 255], 3, 'Right kept');
    expectColor(await app.evaluate(() => window.__photopane.pixel(205, 60)), [255, 255, 255, 255], 3, 'Right masked');
    // Unselected layer stays completely intact with no mask.
    expect(await maskAlphaAt(app, 'Untouched', 120, 60)).toBe(-1);
    expectColor(await app.evaluate(() => window.__photopane.pixel(130, 60)), [32, 32, 224, 255], 3, 'Untouched intact');

    // One Undo removes masks from both selected layers.
    await app.evaluate(() => window.__photopane.undo());
    await app.evaluate(() => window.__photopane.settle());
    expect(await maskAlphaAt(app, 'Left', 30, 60)).toBe(-1);
    expect(await maskAlphaAt(app, 'Right', 170, 60)).toBe(-1);
    expectColor(await app.evaluate(() => window.__photopane.pixel(65, 60)), [224, 32, 32, 255], 3, 'Left restored');
    expectColor(await app.evaluate(() => window.__photopane.pixel(205, 60)), [32, 192, 32, 255], 3, 'Right restored');
  });

  test('Select Subject runs on the selected layer instead of the whole document', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#ffffff' });
      await pp.addLayer({ name: 'LeftBox', x: 20, y: 40, width: 60, height: 60, fill: 'rgb(224,32,32)' });
      await pp.addLayer({ name: 'RightBox', x: 200, y: 40, width: 60, height: 60, fill: 'rgb(32,96,224)' });
    });

    await choose(app, 'RightBox');
    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    const info = await selInfo(app, [[40, 70], [215, 70], [245, 70]]);
    expect(info).not.toBeNull();
    expect(info!.bounds.x).toBeGreaterThanOrEqual(199);
    expect(info!.bounds.x + info!.bounds.w).toBeLessThanOrEqual(232);
    expect(info!.bounds.y).toBeGreaterThanOrEqual(39);
    expect(info!.bounds.y + info!.bounds.h).toBeLessThanOrEqual(101);
    // LeftBox is not selected; left half of RightBox is selected; right half of RightBox is not.
    expect(info!.alphas[0]).toBe(0);
    expect(info!.alphas[1]).toBeGreaterThan(240);
    expect(info!.alphas[2]).toBe(0);
  });

  test('Select Subject runs per selected layer and combines subjects from all of them', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#ffffff' });
      await pp.addLayer({ name: 'LeftBox', x: 20, y: 40, width: 60, height: 60, fill: 'rgb(224,32,32)' });
      await pp.addLayer({ name: 'MiddleBox', x: 110, y: 40, width: 60, height: 60, fill: 'rgb(32,192,32)' });
      await pp.addLayer({ name: 'RightBox', x: 200, y: 40, width: 60, height: 60, fill: 'rgb(32,96,224)' });
    });

    await choose(app, 'LeftBox', 'RightBox');
    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    // Both LeftBox (left half 20..50) and RightBox (left half 200..230) are selected;
    // their right halves (65, 245) and the unselected MiddleBox (125) are not.
    const info = await selInfo(app, [[35, 70], [65, 70], [125, 70], [215, 70], [245, 70]]);
    expect(info).not.toBeNull();
    expect(info!.alphas[0]).toBeGreaterThan(240);
    expect(info!.alphas[1]).toBe(0);
    expect(info!.alphas[2]).toBe(0);
    expect(info!.alphas[3]).toBeGreaterThan(240);
    expect(info!.alphas[4]).toBe(0);
  });

  test('Select Subject restricts its search to an existing canvas selection', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#808080' });
      pp.select({ rect: [180, 40, 80, 60] });
    });

    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    // Existing selection is 180..260: left half 180..220 is selected, nothing outside it.
    const info = await selInfo(app, [[50, 70], [195, 70], [240, 70]]);
    expect(info).not.toBeNull();
    expect(info!.bounds.x).toBeGreaterThanOrEqual(179);
    expect(info!.bounds.x + info!.bounds.w).toBeLessThanOrEqual(222);
    expect(info!.alphas[0]).toBe(0);
    expect(info!.alphas[1]).toBeGreaterThan(240);
    expect(info!.alphas[2]).toBe(0);
  });

  test('Select Subject respects a clipping mask when only the clipped layer is selected', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#ffffff' });
      await pp.addLayer({ name: 'Base', x: 180, y: 40, width: 60, height: 60, fill: 'rgb(200,200,200)' });
      await pp.addLayer({ name: 'Clip', fill: 'rgb(32,192,64)' });
      pp.run('clipMask');
      await pp.settle();
    });

    await choose(app, 'Clip');
    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    // Clip is full-canvas, but clipped to Base (180..240): subject is found in 180..210, not 0..150.
    const info = await selInfo(app, [[50, 70], [195, 70], [225, 70]]);
    expect(info).not.toBeNull();
    expect(info!.bounds.x).toBeGreaterThanOrEqual(179);
    expect(info!.bounds.x + info!.bounds.w).toBeLessThanOrEqual(212);
    expect(info!.alphas[0]).toBe(0);
    expect(info!.alphas[1]).toBeGreaterThan(240);
    expect(info!.alphas[2]).toBe(0);
  });

  test('Select Subject takes a layer as it shows in its group: style, opacity, mask, what the group is clipped to', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 200, background: '#ffffff' });
      await pp.addLayer({ name: 'Stencil', width: 280, height: 200, fill: 'rgb(200,200,200)' });
      const inside = await pp.addLayer({
        name: 'Inside', x: 200, y: 40, width: 100, height: 100, fill: 'rgb(32,96,224)',
        effects: { stroke: [{ enabled: true, size: 10, position: 'outside' }] },
      });
      await pp.run('groupLayers');
      // the group: half transparent, its mask hiding what is below y = 90, clipped to Stencil (x < 280)
      const d = pp.app.doc!, group = d.layers.find(l => l.isGroup)!;
      const m = group.addMask(d.width, d.height);
      m.ctx.clearRect(0, 90, 400, 110);
      m.markDirty();
      await pp.setLayer(group.id, { opacity: 0.5, clipped: true });
      await pp.setActiveLayer(inside.id);
    });

    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    // shown at 190..280 × 30..90, the stroke included: its left half, by half
    const info = (await selInfo(app, [[194, 60], [225, 60], [245, 60], [225, 100], [185, 60]]))!;
    const near = (v: number, want: number) => expect(Math.abs(v - want), `${v}, not ${want}`).toBeLessThanOrEqual(2);
    near(info.bounds.x, 190); near(info.bounds.y, 30); near(info.bounds.w, 45); near(info.bounds.h, 60);
    near(info.alphas[0], 128); near(info.alphas[1], 128);
    expect(info.alphas.slice(2)).toEqual([0, 0, 0]);
  });

  test('Select Subject on a clipping mask keeps the soft edge of its base, and shows the model the layers as they blend', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#ffffff' });
      // a half-transparent red base, and white clipped to it in Multiply, which leaves it red
      const px = new Uint8ClampedArray(60 * 60 * 4);
      for (let i = 0; i < 3600; i++) px.set([224, 32, 32, 128], i * 4);
      await pp.addLayer({ name: 'Base', x: 180, y: 40, width: 60, height: 60, pixels: px });
      await pp.addLayer({ name: 'Clip', fill: '#ffffff', blend: 'multiply', clipped: true });
    });

    await choose(app, 'Base', 'Clip');
    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    // the left half of the base, exactly as opaque as the base is
    const info = (await selInfo(app, [[195, 70], [225, 70]]))!;
    expect(Math.abs(info.alphas[0] - 128)).toBeLessThanOrEqual(3);
    expect(info.alphas[1]).toBe(0);
    // red, over the mid-grey a transparent picture is given to the model on
    expectColor(await app.evaluate(() => window.__photopane.shownToRemover(0.5, 0.5)), [176, 80, 80], 4, 'what the model was shown');
  });

  test('Select Subject takes the strength of a feathered selection once', async ({ app }) => {
    await stub(app);
    for (const engine of ['local', 'localFast'] as const) {
      await app.evaluate(() => window.__photopane.newDocument({ width: 300, height: 150, background: '#c08040' }));
      // selected in full above, by half below
      await selectParts(app, { rect: [40, 20, 200, 50], strength: 1 }, { rect: [40, 70, 200, 50], strength: 0.5 });
      await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true, engine });

      const info = (await selInfo(app, [[90, 40], [90, 95], [190, 40], [190, 95], [20, 95]]))!;
      expect(info.alphas[0]).toBeGreaterThan(252);
      expect(Math.abs(info.alphas[1] - 128), `${engine}: selected by half, ${info.alphas[1]}`).toBeLessThanOrEqual(3);
      expect(info.alphas.slice(2)).toEqual([0, 0, 0]);
    }
  });

  test('Select Subject reads only the area of each layer, once for the window and the work', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1500, height: 1000, background: '#ffffff' });
      for (let i = 0; i < 3; i++) await pp.addLayer({ name: `Box ${i}`, x: 100 + i * 400, y: 300, width: 100, height: 80, fill: 'rgb(224,32,32)' });
      // every read of pixels from now on, in its order: how many of them
      const w = window as unknown as { reads: number[] }, proto = CanvasRenderingContext2D.prototype, real = proto.getImageData;
      w.reads = [];
      proto.getImageData = function (this: CanvasRenderingContext2D, x: number, y: number, rw: number, rh: number, o?: ImageDataSettings) {
        w.reads.push(Math.abs(rw * rh));
        return real.call(this, x, y, rw, rh, o);
      };
    });
    await choose(app, 'Box 0', 'Box 1', 'Box 2');
    await app.evaluate(() => { (window as unknown as { reads: number[] }).reads.length = 0; });

    await runSubjectCommand(app, 'selectSubject', 'Select Subject', { download: true });

    const info = (await selInfo(app, [[120, 340], [170, 340], [520, 340], [920, 340]]))!;
    expect(info.alphas.map(a => a > 240)).toEqual([true, false, true, true]);
    // up to the model's first picture (1024 × 1024): the three layers read once, and no more than their own area
    const reads = await app.evaluate(() => (window as unknown as { reads: number[] }).reads);
    const before = reads.slice(0, reads.indexOf(1024 * 1024)).reduce((a, n) => a + n, 0);
    expect(reads).toContain(1024 * 1024);
    expect(before).toBeGreaterThanOrEqual(3 * 100 * 80);
    expect(before).toBeLessThan(1.5 * 3 * 100 * 80);
  });

  test('Select Subject goes by the selection as it is when the work starts', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#c08040' });
      await pp.select({ rect: [20, 20, 80, 60] });
      await pp.run('selectSubject');
      // changed behind the window
      await pp.select({ rect: [180, 40, 80, 60] });
    });
    const win = dialog(app, 'Select Subject');
    await win.locator('.btn.primary').click();
    await dialog(app, 'Model download').locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.length).toBe(2);
    const info = (await selInfo(app, [[40, 50], [195, 70], [240, 70]]))!;
    expect(info.alphas).toEqual([0, 255, 0]);
  });

  test('a cloud service is sent nothing outside the selection, and its strength counts once', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 150, background: '#e02020' });
      // blue between the two parts of the selection: within the box around it, but not selected
      await pp.fillRect(undefined, { x: 125, y: 20, w: 30, h: 100 }, '#1428e6');
    });
    // the service stood in for: all of the picture is the subject
    await standIn(app, ['whole']);
    await selectParts(app, { rect: [40, 20, 80, 100], strength: 1 }, { rect: [160, 20, 80, 100], strength: 0.5 });
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    const win = dialog(app, 'Select Subject');
    await win.locator('select').selectOption('recraft');
    await expect(win).toContainText('Cost: 10 units ($0.01)');
    await win.locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.length).toBe(3);
    await expect(app.locator('.busy')).toHaveCount(0);

    const info = (await selInfo(app, [[80, 70], [140, 70], [200, 70], [270, 70]]))!;
    expect(info.alphas[0]).toBeGreaterThan(252);
    expect(info.alphas[1]).toBe(0);
    expect(Math.abs(info.alphas[2] - 128), `selected by half: ${info.alphas[2]}`).toBeLessThanOrEqual(3);
    expect(info.alphas[3]).toBe(0);
    // (what is selected is sent as it is, the part selected by half too, and its colour goes on over the rest)
    expect((await requests(app)).length).toBe(1);
    const { data } = await pictureSent(app);
    for (let p = 0; p < data.length; p += 4) if (data[p] < 200 || data[p + 2] > 80 || data[p + 3] < 253) throw new Error(`a pixel sent as ${data.slice(p, p + 4)}`);
  });
});

test.describe('Select Subject inside a selected area', () => {
  const menuLabels = (page: Page) => page.locator('.ctx-menu > .menu-item .mi-label').allTextContents();
  /** A right click on the picture at a document point. */
  const rightClick = async (page: Page, x: number, y: number) => {
    const p = await page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(page.locator('.ctx-menu')).toBeVisible();
  };

  test('from the menu of the selection: the model is shown the area with what is around it, the result stays inside', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 200, background: '#c08040' });
      await pp.fillRect(undefined, { x: 0, y: 0, w: 100, h: 200 }, '#2040e0');
      await pp.select({ ellipse: [100, 60, 100, 60] });
      await pp.setTool('marquee');
    });
    await rightClick(app, 150, 90);
    await app.locator('.ctx-menu > .menu-item', { hasText: 'Select Subject in This Area (AI)' }).click();
    const win = dialog(app, 'Select Subject in This Area (AI)');
    await expect(win).toContainText('Looks for the subject inside the selected area only.');
    await win.locator('.btn.primary').click();
    await dialog(app, 'Model download').locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.length).toBe(3);
    await expect(app.locator('.busy')).toHaveCount(0);

    // the box around the ellipse with 16 px more on each side (84..216 × 44..136), nothing erased in it: blue on the left
    expectColor(await app.evaluate(() => window.__photopane.shownToRemover(0.05, 0.5)), [32, 64, 224], 3, 'left of the area');
    expectColor(await app.evaluate(() => window.__photopane.shownToRemover(0.16, 0.2)), [192, 128, 64], 3, 'in the corner, outside the ellipse');
    expectColor(await app.evaluate(() => window.__photopane.shownToRemover(0.5, 0.5)), [192, 128, 64], 3, 'in the area');
    // found in its left half (up to 150); of that only what lies in the ellipse is selected
    const info = (await selInfo(app, [[120, 90], [90, 90], [103, 63], [170, 90]]))!;
    expect(info.alphas).toEqual([255, 0, 0, 0]);
    expect(info.bounds.x).toBe(100);
    expect(info.bounds.y).toBe(60);
    expect(info.bounds.h).toBe(60);
    expect(Math.abs(info.bounds.w - 50)).toBeLessThanOrEqual(1);
  });

  test('without a selection the menu and the window say nothing of an area', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 200, background: '#c08040' });
      await pp.setTool('marquee');
    });
    await rightClick(app, 150, 90);
    const labels = await menuLabels(app);
    expect(labels).toContain('Select Subject (AI)');
    expect(labels).not.toContain('Select Subject in This Area (AI)');
    await app.locator('.ctx-menu > .menu-item', { hasText: 'Select Subject (AI)' }).click();
    const win = dialog(app, 'Select Subject (AI)');
    await expect(win).toBeVisible();
    await expect(win).not.toContainText('selected area');
    await app.keyboard.press('Escape');

    // with one, the Move tool's menu has the command too
    await app.evaluate(async () => { await window.__photopane.select({ rect: [100, 60, 100, 60] }); await window.__photopane.setTool('move'); });
    await rightClick(app, 150, 90);
    expect(await menuLabels(app)).toContain('Select Subject in This Area (AI)');
  });

  test('a layer with nothing in the area is not looked at, however near its pixels are', async ({ app }) => {
    await stub(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 200, background: '#ffffff' });
      await pp.addLayer({ name: 'Box', x: 20, y: 60, width: 60, height: 60, fill: 'rgb(224,32,32)' });
      await pp.select({ rect: [85, 60, 100, 60] });
      await pp.run('selectSubject');
    });
    await expect(app.locator('.toast', { hasText: 'No subject could be detected in the selected area' })).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 85, y: 60, w: 100, h: 60 });
  });
});
