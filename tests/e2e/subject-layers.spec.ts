import type { Page } from '@playwright/test';
import { test, expect, dialog, expectColor } from './helpers';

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
});
