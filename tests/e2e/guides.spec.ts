import { test, expect, expectColor, dialog, memoryFile, waitForWrites, b64 } from './helpers';
import { psdGuides } from '../helpers/psd';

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
