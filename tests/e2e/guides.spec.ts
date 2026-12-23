import { test, expect, expectColor, dialog, drag, pixel, memoryFile, quartersFile, waitForWrites, b64 } from './helpers';
import { psdFile, psdGuides } from '../helpers/psd';

/**
 * Guides: History Undo/Redo, View → Create Guide dialog (orientation, offset, colour),
 * live offset readout beside the cursor while dragging, and smart snapping to equal margins
 * and guide intervals.
 */
type Page = import('@playwright/test').Page;
const doc = (page: Page) => page.evaluate(() => window.__photopane.document());
const hist = (page: Page) => page.evaluate(() => window.__photopane.history());
const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
const gaps = (page: Page) => page.evaluate(() => window.__photopane.snapGaps());
const lines = (page: Page) => page.evaluate(() => window.__photopane.snapLines());
const badge = (page: Page) => page.evaluate(() => window.__photopane.app.viewport.guideDragBadge);

async function pullFromRuler(page: Page, axis: 'v' | 'h', x: number, y: number, opts: { hold?: boolean; ctrl?: boolean } = {}) {
  const v = await page.evaluate(() => {
    const r = window.__photopane.app.viewport.el.getBoundingClientRect();
    return { left: r.left, top: r.top };
  });
  const to = await at(page, x, y);
  const start = axis === 'v' ? { x: v.left + 8, y: to.y } : { x: to.x, y: v.top + 8 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  if (opts.ctrl) await page.keyboard.down('Control');
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await settle(page);
  if (!opts.hold) {
    await page.mouse.up();
    if (opts.ctrl) await page.keyboard.up('Control');
    await settle(page);
  }
}

test.describe('Guides', () => {
  test('creating, moving, deleting and clearing guides are recorded in History and can be undone/redone', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      pp.app.settings.snap = false;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });

    // Pull a new vertical guide from the left ruler -> History step h.newGuide
    await pullFromRuler(app, 'v', 80, 150);
    expect((await doc(app)).guides).toEqual({ h: [], v: [80] });
    expect((await hist(app)).steps).toEqual(['h.new', 'h.newGuide']);

    // Undo removes the newly created guide; Redo restores it
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides).toEqual({ h: [], v: [] });
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await doc(app)).guides).toEqual({ h: [], v: [80] });

    // Clicking a guide without moving adds no History step
    const onGuide = await at(app, 80, 150);
    await app.mouse.move(onGuide.x, onGuide.y);
    await app.mouse.down();
    await app.mouse.up();
    await settle(app);
    expect((await hist(app)).steps).toEqual(['h.new', 'h.newGuide']);

    // Moving the guide creates h.moveGuide; Undo puts it back
    const moved = await at(app, 140, 150);
    await app.mouse.move(onGuide.x, onGuide.y);
    await app.mouse.down();
    await app.mouse.move(moved.x, moved.y, { steps: 6 });
    await app.mouse.up();
    await settle(app);
    expect((await doc(app)).guides.v).toEqual([140]);
    expect((await hist(app)).steps).toEqual(['h.new', 'h.newGuide', 'h.moveGuide']);
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([80]);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([140]);

    // Dragging the guide off the canvas deletes it with h.deleteGuide; Undo brings it back
    const off = await at(app, -20, 150);
    await app.mouse.move(moved.x, moved.y);
    await app.mouse.down();
    await app.mouse.move(off.x, off.y, { steps: 6 });
    await app.mouse.up();
    await settle(app);
    expect((await doc(app)).guides.v).toEqual([]);
    expect((await hist(app)).steps).toEqual(['h.new', 'h.newGuide', 'h.moveGuide', 'h.deleteGuide']);
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([140]);

    // View → Clear Guides records cmd.clearGuides; Undo restores guides
    await app.evaluate(() => window.__photopane.run('clearGuides'));
    expect((await doc(app)).guides).toEqual({ h: [], v: [] });
    expect((await hist(app)).steps.at(-1)).toBe('cmd.clearGuides');
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([140]);
  });

  test('View → Create Guide sits in one group with Clear Guides, defaults empty offset to 0, and supports custom colour', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 300, height: 200, background: '#ffffff' });
      pp.app.settings.showGuides = false;
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });

    // Check menu structure: Create Guide and Clear Guides are adjacent in the same separator group
    await app.locator('.menu-btn', { hasText: 'View' }).click();
    const groups = await app.locator('.menu.open .menu-drop').evaluate(drop => {
      const out: string[][] = [[]];
      for (const child of Array.from(drop.children)) {
        if (child.classList.contains('menu-sep')) out.push([]);
        else out[out.length - 1].push(child.querySelector('.mi-label')?.textContent?.trim() ?? '');
      }
      return out;
    });
    expect(groups).toContainEqual(['Create Guide', 'Clear Guides']);

    // Open Create Guide and press Create with empty offset -> vertical guide at 0 with default cyan colour
    await app.locator('.menu.open .menu-item', { hasText: 'Create Guide' }).click();
    const dlg1 = dialog(app, 'Create Guide');
    await expect(dlg1.locator('input.text-input')).toHaveValue('');
    await dlg1.locator('.btn.primary').click();
    await expect(dlg1).toHaveCount(0);
    await settle(app);

    const d1 = await doc(app);
    expect(d1.guides).toEqual({ h: [], v: [0] });
    expect(d1.guideColors.v).toEqual([{ r: 0, g: 212, b: 255 }]);
    expect(await app.evaluate(() => window.__photopane.app.settings.showGuides)).toBe(true);
    expect((await hist(app)).steps.at(-1)).toBe('h.newGuide');

    // Undo removes the guide created via dialog
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides).toEqual({ h: [], v: [] });

    // Create a horizontal guide at 60 px with custom red colour (#ff2020)
    await app.evaluate(() => window.__photopane.run('newGuide'));
    const dlg2 = dialog(app, 'Create Guide');
    await dlg2.locator('.seg-btn', { hasText: 'Horizontal' }).click();
    await dlg2.locator('input.text-input').fill('120/2');
    await dlg2.locator('.opt-swatch').click();
    const picker = dialog(app, 'Color');
    const hex = picker.locator('input[maxlength="7"], input.cp-hex, .cp-hex input').first();
    await hex.fill('#ff2020');
    await hex.blur();
    await picker.locator('.btn.primary').click();
    await expect(picker).toHaveCount(0);
    await dlg2.locator('.btn.primary').click();
    await expect(dlg2).toHaveCount(0);
    await settle(app);

    const d2 = await doc(app);
    expect(d2.guides).toEqual({ h: [60], v: [] });
    expect(d2.guideColors.h).toEqual([{ r: 255, g: 32, b: 32 }]);

    // The horizontal guide is drawn on the overlay in red
    const px = await app.evaluate(() => window.__photopane.overlayPixel(100, 60));
    expectColor(px.slice(0, 3), [255, 32, 32], 12, 'custom red guide');
    expect(px[3]).toBeGreaterThan(150);

    // Save to PSD and reopen: custom colour survives
    await app.keyboard.press('Control+Shift+s');
    const saveDlg = dialog(app, 'Save As');
    await saveDlg.locator('.seg-btn', { hasText: 'PSD' }).click();
    await saveDlg.locator('.btn.primary').click();
    await expect(saveDlg).toHaveCount(0);
    await waitForWrites(app, 'Untitled.psd');
    const bytes = (await memoryFile(app, 'Untitled.psd'))!.bytes;
    const saved = psdGuides(bytes)!;
    expect(saved.guides).toEqual([{ location: 60, direction: 'horizontal', color: { r: 255, g: 32, b: 32 } }]);

    const reopened = await app.evaluate(b => window.__photopane.openFile(b, 'reopened.psd'), b64(bytes));
    expect(reopened.guides).toEqual({ h: [60], v: [] });
    expect(reopened.guideColors.h).toEqual([{ r: 255, g: 32, b: 32 }]);
  });

  test('an ordinary guide looks the same after the PSD it is saved in is opened again', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      pp.app.settings.snap = false;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });
    await pullFromRuler(app, 'v', 120, 150);
    // (away from the guide, which is drawn thicker under the pointer)
    const away = await at(app, 300, 250);
    /** The guide's line where it is most opaque, within a screen pixel of its place. */
    const drawn = async () => {
      await app.mouse.move(away.x, away.y);
      await settle(app);
      return app.evaluate(() => { const pp = window.__photopane; return [-2, -1, 0, 1, 2].map(k => pp.overlayPixel(120, 60, k)).sort((a, b) => b[3] - a[3])[0]; });
    };
    const before = await drawn();
    expect(before[3]).toBeGreaterThan(150);
    expect((await doc(app)).guideColors.v).toEqual([{ r: 0, g: 212, b: 255 }]);

    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PSD' }).click();
    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'Untitled.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
    const bytes = (await memoryFile(app, 'Untitled.psd'))!.bytes;
    await app.evaluate(b => window.__photopane.openFile(b, 'reopened.psd'), b64(bytes));
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setZoom(1); await pp.settle(); });
    expect(await doc(app)).toMatchObject({ fileName: 'reopened.psd', guides: { h: [], v: [120] }, guideColors: { v: [{ r: 0, g: 212, b: 255 }] } });
    expectColor(await drawn(), before, 3, 'the guide, opened again');
  });

  test('shows the offset readout beside the cursor while dragging a guide and hides it on release', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      pp.app.settings.snap = false;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });

    expect(await badge(app)).toBeNull();
    await pullFromRuler(app, 'v', 125, 150, { hold: true });
    expect(await badge(app)).toBe('X: 125 px');

    // Badge pixels are drawn near the pointer (+16, +16 CSS px offset -> sample inside the pill at any DPR)
    const pillPx = await app.evaluate(() => {
      const pp = window.__photopane, d = Math.round(24 * pp.dpr());
      return pp.overlayPixel(125, 150, d, d);
    });
    expect(pillPx[3], 'dark badge background').toBeGreaterThan(150);

    await app.mouse.up();
    await settle(app);
    expect(await badge(app)).toBeNull();
    const afterPx = await app.evaluate(() => {
      const pp = window.__photopane, d = Math.round(24 * pp.dpr());
      return pp.overlayPixel(125, 150, d, d);
    });
    expect(afterPx[3], 'badge cleared after release').toBe(0);

    // Grabbing an existing guide with Move tool also displays the readout
    const onH = await at(app, 125, 150);
    await app.mouse.move(onH.x, onH.y);
    await app.mouse.down();
    await settle(app);
    expect(await badge(app)).toBe('X: 125 px');
    await app.mouse.up();
    await settle(app);
    expect(await badge(app)).toBeNull();
  });

  test('snaps dragged guides to matching cross-axis margins, symmetric margins and equal guide intervals', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      pp.app.settings.snap = true;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      pp.app.doc!.addGuide('h', 60);
      pp.app.guidesEdited(pp.app.doc!, 'h.newGuide');
      await pp.settle();
    });

    // Cross-axis equal margin: horizontal guide at 60 -> vertical guide dragged near 63 snaps to 60 with pink 60 gaps
    await pullFromRuler(app, 'v', 63, 150, { hold: true });
    expect((await doc(app)).guides.v).toEqual([60]);
    expect(await lines(app)).toEqual([{ x: 60 }]);
    expect((await gaps(app)).map(g => [g.axis, g.from, g.to])).toEqual([['y', 0, 60], ['x', 0, 60]]);
    await app.mouse.up();
    await settle(app);

    // Holding Ctrl disables snapping freely
    await pullFromRuler(app, 'v', 337, 150, { ctrl: true });
    expect((await doc(app)).guides.v).toEqual([60, 337]);
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([60]);

    // Symmetric margin on same axis: vertical guide at 60 -> near 337 (400 - 60 = 340) snaps to 340
    await pullFromRuler(app, 'v', 337, 150, { hold: true });
    expect((await doc(app)).guides.v).toEqual([60, 340]);
    expect((await gaps(app)).map(g => [g.axis, g.from, g.to])).toEqual([['x', 0, 60], ['x', 340, 400]]);
    await app.mouse.up();
    await settle(app);

    // Equal step repetition: guides at 60 and 120 -> dragging near 183 snaps to 180
    await app.evaluate(() => {
      const pp = window.__photopane, d = pp.app.doc!;
      d.guides = { h: [], v: [60, 120] };
      pp.app.guidesEdited(d, 'h.newGuide');
    });
    await pullFromRuler(app, 'v', 183, 150, { hold: true });
    expect((await doc(app)).guides.v).toEqual([60, 120, 180]);
    expect((await gaps(app)).map(g => [g.axis, g.from, g.to])).toEqual([['x', 60, 120], ['x', 120, 180]]);
    await app.mouse.up();
    await settle(app);
  });
});

test.describe('Guides beside what the layers show, and through a crop', () => {
  test('a guide sticks in the middle between layers standing in a staggered row, past a nearer one that leaves the way clear', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 800, height: 400, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 40, y: 20, width: 100, height: 360, fill: '#cc3333' });
      await pp.addLayer({ name: 'B', x: 180, y: 40, width: 20, height: 100, fill: '#33aa55' });
      await pp.addLayer({ name: 'C', x: 320, y: 250, width: 40, height: 130, fill: '#3355cc' });
      pp.app.settings.snap = true;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    // the middle between A's right edge (140) and C's left one (320), below B
    await pullFromRuler(app, 'v', 233, 300, { hold: true });
    expect((await doc(app)).guides.v).toEqual([230]);
    expect((await gaps(app)).map(g => [g.axis, g.from, g.to, g.at])).toEqual([['x', 140, 230, 315], ['x', 230, 320, 315]]);
    await app.mouse.up();
    await settle(app);
    expect((await doc(app)).guides.v).toEqual([230]);
  });

  for (const px of [false, true]) {
    test(`Crop over the whole picture${px ? ' to a size in pixels' : ''}, cutting away what a layer has beyond it, leaves the guides their colours`, async ({ app }) => {
      const red = { r: 255, g: 32, b: 32 };
      await app.evaluate(async ([red, px]) => {
        const pp = window.__photopane, a = pp.app;
        await pp.newDocument({ width: 200, height: 150, background: '#ffffff' });
        await pp.addLayer({ name: 'Out', x: 150, y: 40, width: 120, height: 60, fill: '#cc3333' });
        a.doc!.addGuide('v', 60, red); a.doc!.addGuide('h', 40);
        a.guidesEdited(a.doc!, 'h.newGuide');
        await pp.setTool('crop', { deletePixels: true, portrait: false, ...(px ? { ratio: 'custom', customKind: 'px', customW: 400, customH: 300 } : { ratio: 'free' }) });
      }, [red, px] as const);
      const frame = () => app.evaluate(() => window.__photopane.cropFrame());
      if (!(await frame())) await drag(app, [0, 0], [200, 150]);
      expect(await frame()).toEqual({ x: 0, y: 0, w: 200, h: 150 });
      await app.keyboard.press('Enter');
      await expect.poll(async () => (await hist(app)).steps.at(-1)).toBe('tool.crop');
      const k = px ? 2 : 1, d = await doc(app);
      expect(d).toMatchObject({ width: 200 * k, height: 150 * k, guides: { v: [60 * k], h: [40 * k] } });
      expect(await app.evaluate(() => { const l = window.__photopane.layers().find(l => l.name === 'Out')!; return l.x + l.width; }), 'cut at the edge').toBe(200 * k);
      expect(d.guideColors.v).toEqual([red]);
      expect(d.guideColors.h).toEqual([{ r: 0, g: 212, b: 255 }]);
    });
  }

  test.describe('stay where they were in the picture when the canvas changes around them, those within it (Solo #13140)', () => {
    const red = { r: 255, g: 32, b: 32 }, plain = { r: 0, g: 212, b: 255 };
    /** A picture 200 × 150 with guides at 60 (red) and 180 across it, and at 40 down it. */
    const guided = (page: Page) => page.evaluate(async red => {
      const pp = window.__photopane, d = (await pp.newDocument({ width: 200, height: 150, background: '#ffffff' }), pp.app.doc!);
      d.addGuide('v', 60, red); d.addGuide('v', 180); d.addGuide('h', 40);
      pp.app.guidesEdited(d, 'h.newGuide');
    }, red);
    const was = { width: 200, height: 150, guides: { v: [60, 180], h: [40] }, guideColors: { v: [red, plain], h: [plain] } };
    /** The size and the guides now; undone, all as it was; redone, as now again. */
    async function changed(page: Page, now: Partial<typeof was>) {
      await expect.poll(() => doc(page)).toMatchObject(now);
      await page.evaluate(() => window.__photopane.undo());
      expect(await doc(page)).toMatchObject(was);
      await page.evaluate(() => window.__photopane.redo());
      expect(await doc(page)).toMatchObject(now);
    }
    /** The Crop tool's frame dragged out between two points, and applied. */
    async function crop(page: Page, from: [number, number], to: [number, number], options: Record<string, unknown> = { ratio: 'free' }) {
      await page.evaluate(options => window.__photopane.setTool('crop', { fill: 'transparent', portrait: false, deletePixels: true, ...options }), options);
      await page.keyboard.press('Escape');
      await page.evaluate(async () => { const pp = window.__photopane; pp.app.settings.snap = false; pp.app.viewport.setZoom(2); await pp.settle(); });
      await drag(page, from, to);
      expect(await page.evaluate(() => window.__photopane.cropFrame())).toEqual({ x: from[0], y: from[1], w: to[0] - from[0], h: to[1] - from[1] });
      await page.keyboard.press('Enter');
    }

    test('Crop past the edge of the picture', async ({ app }) => {
      await guided(app);
      await crop(app, [-20, -10], [220, 160]);
      await changed(app, { width: 240, height: 170, guides: { v: [80, 200], h: [50] }, guideColors: { v: [red, plain], h: [plain] } });
    });

    test('Crop into the picture: one that is cut off goes', async ({ app }) => {
      await guided(app);
      await crop(app, [10, 0], [150, 100]);
      await changed(app, { width: 140, height: 100, guides: { v: [50], h: [40] }, guideColors: { v: [red], h: [plain] } });
    });

    test('Crop to a size in pixels: they are scaled with the picture', async ({ app }) => {
      await guided(app);
      await crop(app, [10, 20], [110, 120], { ratio: 'custom', customKind: 'px', customW: 300, customH: 300 });
      await changed(app, { width: 300, height: 300, guides: { v: [150], h: [60] }, guideColors: { v: [red], h: [plain] } });
    });

    test('Crop to Selection and Canvas Size', async ({ app }) => {
      await guided(app);
      await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [20, 30, 100, 100] }); await pp.run('cropToSel'); });
      await expect.poll(() => doc(app)).toMatchObject({ width: 100, height: 100, guides: { v: [40], h: [10] }, guideColors: { v: [red], h: [plain] } });
      await app.evaluate(() => window.__photopane.undo());
      expect(await doc(app)).toMatchObject(was);
      await app.evaluate(() => window.__photopane.run('canvasSize'));
      await dialog(app, 'Canvas Size').locator('.form-row', { has: app.locator('label', { hasText: /^Width$/ }) }).locator('input.num-input').fill('300');
      await app.keyboard.press('Tab');
      await dialog(app, 'Canvas Size').locator('.btn.primary').click();
      await changed(app, { width: 300, height: 150, guides: { v: [110, 230], h: [40] }, guideColors: { v: [red, plain], h: [plain] } });
    });
  });
});

test.describe('A guide in the middle of other work is a History step of its own, which changes the guides alone', () => {
  const BLUE = [32, 64, 224, 255], RED = [224, 32, 32, 255], CLEAR = [0, 0, 0, 0];
  /** The picture at a point is of this colour (waited for: what a key press changes is drawn a moment later). */
  const shows = (page: Page, x: number, y: number, color: number[], what: string) =>
    expect.poll(async () => Math.max(...(await pixel(page, x, y)).map((v, i) => Math.abs(v - color[i]))), { message: what }).toBeLessThanOrEqual(3);
  const undo = (page: Page) => page.keyboard.press('Control+z');
  const redo = (page: Page) => page.keyboard.press('Control+Shift+z');
  const at100 = (page: Page) => page.evaluate(async () => {
    const pp = window.__photopane;
    pp.app.settings.snap = false;
    if (!pp.app.settings.rulers) await pp.run('rulers');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  });
  /** A blue picture of 400 × 300 with a red square of 40 at (30, 30), at 100 %, nothing sticking. */
  async function redOnBlue(page: Page) {
    await page.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#2040e0' });
      await pp.fillRect(undefined, { x: 30, y: 30, w: 40, h: 40 }, '#e02020');
    });
    await at100(page);
  }

  test('between two moves of a selected piece: where the first one put it shows again what was there', async ({ app }) => {
    await redOnBlue(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [30, 30, 40, 40] });
      await pp.setTool('move', { autoSelect: false });
    });
    await drag(app, [50, 50], [150, 150]);
    await shows(app, 150, 150, RED, 'moved');
    // a guide pulled out, then dragged on: two steps
    await pullFromRuler(app, 'v', 330, 250);
    await drag(app, [330, 250], [350, 250]);
    expect((await doc(app)).guides).toEqual({ h: [], v: [350] });
    await drag(app, [150, 150], [250, 150]);
    await shows(app, 250, 150, RED, 'moved again');
    await shows(app, 150, 150, BLUE, 'where it lay in between');
    await shows(app, 50, 50, CLEAR, 'where it was cut from');
    expect((await hist(app)).steps).toEqual(['h.new', 'cmd.fill', 'h.move', 'h.newGuide', 'h.moveGuide', 'h.move']);

    // back to the guide just pulled out, and on from there: the piece still floats
    await undo(app); await undo(app);
    await shows(app, 150, 150, RED, 'the second move undone');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([330]);
    await drag(app, [150, 150], [150, 230]);
    await shows(app, 150, 230, RED, 'moved elsewhere');
    await shows(app, 150, 150, BLUE, 'where it lay in between, again');
    expect((await hist(app)).steps).toEqual(['h.new', 'cmd.fill', 'h.move', 'h.newGuide', 'h.move']);
  });

  test('between two moves of a piece of a layer mask: the mask is as it was where the first one put it', async ({ app }) => {
    await redOnBlue(app);
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.run('maskReveal');
      const d = a.doc!, l = d.active!, m = l.mask!;
      m.ctx.clearRect(30 - m.x, 30 - m.y, 40, 40);
      m.markDirty(); l.touch();
      d.editMask = true;
      a.commit('h.layerProps');
      await pp.select({ rect: [30, 30, 40, 40] });
      await pp.setTool('move', { autoSelect: false });
    });
    const mask = () => app.evaluate(() => [[50, 50], [150, 150], [250, 150]].map(([x, y]) => window.__photopane.maskValue(x, y)));
    await drag(app, [50, 50], [150, 150]);
    await expect.poll(mask).toEqual([0, 0, 255]);
    await pullFromRuler(app, 'h', 330, 250);
    await drag(app, [150, 150], [250, 150]);
    await expect.poll(mask).toEqual([0, 255, 0]);
    expect((await hist(app)).steps.slice(-3)).toEqual(['h.move', 'h.newGuide', 'h.move']);
  });

  test('during a Levels preview split by Before / after: the preview, cancelled, is not in History', async ({ app }) => {
    await redOnBlue(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.run('maskReveal');
      await pp.setTool('move', { autoSelect: false });
    });
    // the layer moved with its mask: Levels then gives the mask the whole picture's area
    await app.keyboard.press('Shift+ArrowRight');
    await app.locator('.lrow .lthumb.mask').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.editMask)).toBe(true);
    const mask = () => app.evaluate(() => { const m = window.__photopane.maskValues()!.data; return [Math.min(...m), Math.max(...m)]; });
    expect(await mask()).toEqual([255, 255]);
    await app.evaluate(() => window.__photopane.run('levels'));
    const levels = dialog(app, 'Levels');
    await levels.evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
    await levels.getByText('Before / after', { exact: true }).click();
    // the white output level taken down to about the middle
    const r = (await levels.locator('.lv-track').nth(1).boundingBox())!, y = r.y + r.height / 2;
    await app.mouse.move(r.x + r.width - 5, y);
    await app.mouse.down();
    await app.mouse.move(r.x + r.width / 2, y, { steps: 4 });
    await app.mouse.up();
    await expect.poll(async () => (await mask())[0], { message: 'the preview is in the mask' }).toBeLessThan(200);
    await pullFromRuler(app, 'v', 60, 250);
    expect((await doc(app)).guides.v).toEqual([60]);
    await levels.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(levels).toHaveCount(0);
    await expect.poll(mask).toEqual([255, 255]);
    expect((await hist(app)).steps.at(-1)).toBe('h.newGuide');
    await undo(app);
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([]);
    expect(await mask()).toEqual([255, 255]);
    await redo(app);
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([60]);
    expect(await mask(), 'redone').toEqual([255, 255]);
  });

  /**
   * The picture is kept in the page, and how far the one shown now is from it at most (in the page too: it is large),
   * once all is drawn: a step undone or redone is composited in the next frame, after the guides have changed.
   */
  const keepPicture = (page: Page) => page.evaluate(() => { (window as any).kept = window.__photopane.pixels().data; });
  const offKept = (page: Page) => page.evaluate(async () => {
    await window.__photopane.settle();
    const a = (window as any).kept as Uint8ClampedArray, b = window.__photopane.pixels().data;
    return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), Math.abs(a.length - b.length));
  });
  /** A white stroke across the blue picture (kept), then Free Transform, its box dragged 50 down, and a guide pulled out. */
  async function guideInTransform(page: Page) {
    await redOnBlue(page);
    await page.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setColors({ fg: [255, 255, 255] });
      await pp.setTool('brush', { size: 20, hardness: 100, opacity: 100 });
      await pp.stroke([[100, 120], [300, 120]]);
    });
    await keepPicture(page);
    await page.keyboard.press('Control+t');
    await expect.poll(() => page.evaluate(() => window.__photopane.tool().busy)).toBe(true);
    await drag(page, [200, 200], [200, 250]);
    await pullFromRuler(page, 'v', 80, 100);
    expect((await doc(page)).guides.v).toEqual([80]);
    expect((await hist(page)).steps).toEqual(['h.new', 'cmd.fill', 'h.brush', 'h.newGuide']);
    expect((await page.evaluate(() => window.__photopane.tool())).busy, 'the transform goes on').toBe(true);
  }
  const idle = (page: Page) => expect.poll(() => page.evaluate(() => window.__photopane.tool().busy)).toBe(false);

  for (const how of ['Escape', 'Control+z'] as const) {
    test(`during Free Transform left with ${how}: Undo takes the guide away, and only then the stroke before it`, async ({ app }) => {
      await guideInTransform(app);
      await app.keyboard.press(how);
      await idle(app);
      await settle(app);
      expect(await offKept(app), 'the transform is dropped').toBeLessThanOrEqual(1);
      expect((await doc(app)).guides.v).toEqual([80]);
      await undo(app);
      await expect.poll(async () => (await doc(app)).guides.v).toEqual([]);
      expect(await offKept(app), 'the stroke stays').toBeLessThanOrEqual(1);
      await undo(app);
      await shows(app, 200, 120, BLUE, 'the stroke undone');
      await redo(app); await redo(app);
      await expect.poll(async () => (await doc(app)).guides.v).toEqual([80]);
      expect(await offKept(app), 'both redone').toBeLessThanOrEqual(1);
    });
  }

  test('during Free Transform applied with Enter: the transform is the step after the guide and keeps it', async ({ app }) => {
    await guideInTransform(app);
    await app.keyboard.press('Enter');
    await idle(app);
    await shows(app, 200, 170, [255, 255, 255, 255], 'transformed');
    expect((await hist(app)).steps).toEqual(['h.new', 'cmd.fill', 'h.brush', 'h.newGuide', 'cmd.freeTransform']);
    expect((await doc(app)).guides.v).toEqual([80]);
    await undo(app);
    await shows(app, 200, 170, BLUE, 'the transform undone');
    expect(await offKept(app)).toBeLessThanOrEqual(1);
    expect((await doc(app)).guides.v).toEqual([80]);
    await undo(app);
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([]);
    await redo(app); await redo(app);
    await shows(app, 200, 170, [255, 255, 255, 255], 'both redone');
    expect((await doc(app)).guides.v).toEqual([80]);
  });

  test('while a new text is typed: the guide is undone after the text, which is not lost', async ({ app }) => {
    await redOnBlue(app);
    await app.evaluate(() => window.__photopane.setTool('text'));
    const p = await at(app, 150, 150);
    await app.mouse.click(p.x, p.y);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.type('Hi');
    await pullFromRuler(app, 'v', 80, 250);
    await app.evaluate(() => window.__photopane.app.tool.finish());
    await settle(app);
    const names = () => app.evaluate(() => window.__photopane.layers().map(l => l.kind));
    expect(await names()).toEqual(['raster', 'text']);
    expect((await hist(app)).steps).toEqual(['h.new', 'cmd.fill', 'h.newGuide', 'h.text']);
    await undo(app);
    await expect.poll(names).toEqual(['raster']);
    expect((await doc(app)).guides.v).toEqual([80]);
    await undo(app);
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([]);
    await redo(app); await redo(app);
    await expect.poll(names).toEqual(['raster', 'text']);
    expect((await doc(app)).guides.v).toEqual([80]);
  });

  test('undone and redone, it leaves the layers chosen since as they are: the next stroke goes to the layer chosen', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: null, name: 'Two' });
      await pp.addLayer({ name: 'Low' });
      await pp.addLayer({ name: 'High' });
      await pp.run('maskReveal');
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'Low')!.id);
      await pp.setTool('move');
    });
    await at100(app);
    const row = (name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
    const chosen = () => app.evaluate(() => {
      const a = window.__photopane.app;
      return { active: a.doc!.active!.name, mask: !!a.doc!.maskEdited, all: a.layersPanel.selected().map(l => l.name).sort(), guides: a.doc!.guides.v };
    });
    await pullFromRuler(app, 'v', 330, 250);
    expect(await chosen()).toEqual({ active: 'Low', mask: false, all: ['Low'], guides: [330] });

    // the mask of the layer above chosen
    await row('High').locator('.lthumb.mask').click();
    const mask = { active: 'High', mask: true, all: ['High'] };
    await expect.poll(chosen).toEqual({ ...mask, guides: [330] });
    await undo(app);
    await expect.poll(chosen).toEqual({ ...mask, guides: [] });
    await redo(app);
    await expect.poll(chosen).toEqual({ ...mask, guides: [330] });
    // both layers
    await row('Low').click({ modifiers: ['ControlOrMeta'] });
    const both = { active: 'Low', mask: false, all: ['High', 'Low'] };
    await expect.poll(chosen).toEqual({ ...both, guides: [330] });
    await undo(app);
    await expect.poll(chosen).toEqual({ ...both, guides: [] });
    await redo(app);
    await expect.poll(chosen).toEqual({ ...both, guides: [330] });

    // the layer above alone, the guide undone, and a stroke: it is on that layer; undone, that layer is still the one
    await row('High').click();
    await undo(app);
    const high = { active: 'High', mask: false, all: ['High'], guides: [] };
    await expect.poll(chosen).toEqual(high);
    const reds = () => app.evaluate(() => window.__photopane.layers().filter(l => l.kind === 'raster' && window.__photopane.pixel(200, 100, { layer: l.id })[3] > 200).map(l => l.name));
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setColors({ fg: [255, 0, 0] }); await pp.setTool('brush', { size: 30, hardness: 100, opacity: 100, flow: 100, pressure: false }); });
    await drag(app, [150, 100], [250, 100]);
    await settle(app);
    expect(await reds()).toEqual(['High']);
    await undo(app);
    await expect.poll(reds).toEqual([]);
    expect(await chosen()).toEqual(high);
  });

  test('undone and redone in a PNG, which keeps no guides, it leaves the picture saved; in a PSD, or with a change of the picture, it does not', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 120));
    await at100(app);
    await pullFromRuler(app, 'v', 60, 30);
    expect(await doc(app)).toMatchObject({ dirty: false, guides: { v: [60] } });
    await undo(app);
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([]);
    expect((await doc(app)).dirty, 'undone').toBe(false);
    await redo(app);
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([60]);
    expect((await doc(app)).dirty, 'redone').toBe(false);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.fillRect(undefined, { x: 0, y: 0, w: 5, h: 5 }, '#000000');
      pp.app.doc!.dirty = false;   // (as saved here)
    });
    await undo(app);
    await expect.poll(async () => (await doc(app)).dirty, { message: 'a change of the picture undone' }).toBe(true);

    await app.evaluate(b => window.__photopane.openFile(b, 'q.psd'), b64(psdFile({ guides: { guides: [{ location: 10, direction: 'vertical' }] } })));
    await at100(app);
    await app.evaluate(() => {
      const pp = window.__photopane, d = pp.app.doc!;
      d.addGuide('v', 30);
      pp.app.guidesEdited(d, 'h.newGuide');
      d.dirty = false;   // (as saved here)
    });
    await undo(app);
    await expect.poll(() => doc(app), { message: 'undone in a PSD' }).toMatchObject({ dirty: true, guides: { v: [10] } });
  });
});
