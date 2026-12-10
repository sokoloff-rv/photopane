import { test, expect, expectColor, layerContent } from './helpers';
import type { Page } from '@playwright/test';

/*
 * View → Show Layer Edges: a thin frame around the pixels of the layers selected in the Layers panel, and one in a
 * lighter blue around the layer whose row the pointer is over there.
 */

const SELECTED = [10, 132, 255, 255];
const HOVERED = [140, 198, 255, 255];
const CLEAR = [0, 0, 0, 0];

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
/** The frames drawn now: their boxes (document coordinates) and whether each is the hovered layer's. */
const edges = (app: Page) => app.evaluate(() => window.__photopane.layerEdges());
/** A pixel of the overlay at document point x, y, moved by dx, dy of the screen's own pixels. */
const over = (app: Page, x: number, y: number, dx = 0, dy = 0) =>
  app.evaluate(([x, y, dx, dy]) => window.__photopane.overlayPixel(x, y, dx, dy), [x, y, dx, dy] as const);
/** The box around two boxes. */
const union = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
/** The layer's id, by its name. */
const idOf = (app: Page, name: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!.id, name);

/**
 * A 200 × 120 white picture with two layers the size of the picture: A, a red rectangle at 40, 30 (60 × 40), and B, a
 * green one at 130, 60 (40 × 40); A is selected, the Move tool chosen (it draws nothing at the pointer).
 */
async function picture(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 200, height: 120 });
    const a = await pp.addLayer({ name: 'A' });
    await pp.fillRect(a.id, { x: 40, y: 30, w: 60, h: 40 }, '#cc3333');
    const b = await pp.addLayer({ name: 'B' });
    await pp.fillRect(b.id, { x: 130, y: 60, w: 40, h: 40 }, '#33aa55');
    await pp.setActiveLayer(a.id);
    await pp.setTool('move');
  });
}
const turnOn = (app: Page) => app.evaluate(() => window.__photopane.run('layerEdges'));

/** The frame of box r drawn in `color`: a line just outside each of its four edges, nothing on the pixels inside. */
async function expectFrame(app: Page, r: { x: number; y: number; w: number; h: number }, color: number[]) {
  // (what the frames are is known at once; the overlay shows them once its next frame is drawn)
  await app.evaluate(() => window.__photopane.settle());
  const mx = r.x + Math.floor(r.w / 2), my = r.y + Math.floor(r.h / 2);
  expectColor(await over(app, r.x, my, -1, 0), color, 2, 'left edge');
  expectColor(await over(app, r.x + r.w, my, 0, 0), color, 2, 'right edge');
  expectColor(await over(app, mx, r.y, 0, -1), color, 2, 'top edge');
  expectColor(await over(app, mx, r.y + r.h, 0, 0), color, 2, 'bottom edge');
  expectColor(await over(app, r.x, my, 0, 0), CLEAR, 0, 'the first pixel inside');
  expectColor(await over(app, r.x + r.w, my, -1, 0), CLEAR, 0, 'the last pixel inside');
  // (one screen pixel wide, a faint dark line outside it, then nothing)
  const lw = Math.max(1, Math.round(await app.evaluate(() => window.__photopane.dpr())));
  const halo = await over(app, r.x, my, -lw - 1, 0);
  expect(halo[3], 'the dark line outside').toBeGreaterThan(40);
  expect(halo[3]).toBeLessThan(120);
  expectColor(await over(app, r.x, my, -2 * lw - 1, 0), CLEAR, 0, 'beyond the frame');
}

test.describe('View → Show Layer Edges', () => {
  test('the menu item turns the frames on and off, ticked while on, and is remembered after a reload', async ({ app }) => {
    await picture(app);
    const item = () => app.locator('.menu.open .menu-item', { hasText: 'Show Layer Edges' });
    await app.locator('.menu-btn', { hasText: 'View' }).click();
    // off at first, next to the guides
    await expect(item()).toHaveCount(1);
    await expect(item().locator('.mi-check svg')).toHaveCount(0);
    expect(await app.locator('.menu.open .menu-item .mi-label').allTextContents()).toContain('Show Layer Edges');
    expect(await edges(app)).toEqual([]);
    await item().click();
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await expectFrame(app, { x: 40, y: 30, w: 60, h: 40 }, SELECTED);
    await app.locator('.menu-btn', { hasText: 'View' }).click();
    await expect(item().locator('.mi-check svg')).toHaveCount(1);
    await app.keyboard.press('Escape');

    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    expect(await app.evaluate(() => window.__photopane.app.settings.layerEdges)).toBe(true);
    await picture(app);
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await app.locator('.menu-btn', { hasText: 'View' }).click();
    await expect(item().locator('.mi-check svg')).toHaveCount(1);
    await item().click();
    // off: nothing drawn, the selected row hovered or not
    await row(app, 'B').hover();
    await expect.poll(() => edges(app)).toEqual([]);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await over(app, 40, 50, -1, 0), CLEAR, 0, 'off');
    expectColor(await over(app, 130, 80, -1, 0), CLEAR, 0, 'off, hovered');
  });

  test('a frame goes around the selected layer\'s pixels, not its canvas; none for a hidden or an empty layer', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await expectFrame(app, { x: 40, y: 30, w: 60, h: 40 }, SELECTED);
    // the background layer, which fills the picture
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setActiveLayer(pp.layers()[0].id); });
    await expect.poll(() => edges(app)).toEqual([{ x: 0, y: 0, w: 200, h: 120, hover: false }]);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await over(app, 0, 60, -1, 0), SELECTED, 2, 'around the picture');
    // hidden: no frame
    const a = await idOf(app, 'A');
    await app.evaluate(async a => { const pp = window.__photopane; await pp.setLayer(a, { visible: false }); await pp.setActiveLayer(a); }, a);
    await expect.poll(() => edges(app)).toEqual([]);
    // an empty layer
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Empty' }));
    await expect.poll(() => edges(app)).toEqual([]);
  });

  test('the row the pointer is over gets a lighter frame; the selected one keeps its own', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await row(app, 'B').hover();
    await expect.poll(() => edges(app)).toEqual([{ x: 130, y: 60, w: 40, h: 40, hover: true }, { x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await expectFrame(app, { x: 130, y: 60, w: 40, h: 40 }, HOVERED);
    await expectFrame(app, { x: 40, y: 30, w: 60, h: 40 }, SELECTED);
    // the selected layer's row: one frame, its own
    await row(app, 'A').hover();
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await over(app, 130, 80, -1, 0), CLEAR, 0, 'B no longer framed');
    // the pointer away from the panel
    await row(app, 'B').hover();
    await expect.poll(() => edges(app)).toHaveLength(2);
    await app.mouse.move(5, 300);
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
  });

  test('several layers selected: a frame around each; a group\'s goes around what it holds', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await row(app, 'A').click();
    await row(app, 'B').click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }, { x: 130, y: 60, w: 40, h: 40, hover: false }]);
    await expectFrame(app, { x: 40, y: 30, w: 60, h: 40 }, SELECTED);
    await expectFrame(app, { x: 130, y: 60, w: 40, h: 40 }, SELECTED);
    await app.evaluate(() => window.__photopane.run('groupLayers'));
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 130, h: 70, hover: false }]);
    await expectFrame(app, { x: 40, y: 30, w: 130, h: 70 }, SELECTED);
  });

  test('the frame follows a brush stroke as it is painted, a layer as it is dragged, and Undo', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await app.evaluate(() => window.__photopane.setTool('brush', { size: 10, hardness: 100 }));
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    // a stroke to the right of A, outside its box: the frame grows as it is painted, before the button is let go
    let p = await at(120, 20);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(150, 20);
    await app.mouse.move(p.x, p.y, { steps: 6 });
    await expect.poll(async () => { const e = await edges(app); return e.length === 1 && e[0].x === 40 && e[0].x + e[0].w >= 150 && e[0].y <= 20; }).toBe(true);
    await app.mouse.up();
    // let go: the frame goes exactly around the pixels
    const a = await idOf(app, 'A');
    const exact = async () => { const c = await layerContent(app, a); return { x: c.x, y: c.y, w: c.w, h: c.h, hover: false }; };
    const painted = await exact();
    expect(painted.x + painted.w).toBeGreaterThan(150);
    await expect.poll(() => edges(app)).toEqual([painted]);
    await expectFrame(app, painted, SELECTED);

    // dragged with the Move tool: the frame moves along while the button is held, and stays exact after
    await app.evaluate(() => window.__photopane.setTool('move'));
    p = await at(60, 50);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(50, 70);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    // (where the layer is now: it may have snapped to the other layer's edges)
    const moved = async () => { const l = await app.evaluate(a => window.__photopane.layer(a), a); return { ...painted, x: painted.x + l.x, y: painted.y + l.y }; };
    await expect.poll(async () => (await moved()).y).toBeGreaterThan(painted.y + 10);
    await expect.poll(async () => [await edges(app), await moved()]).toEqual([[await moved()], await moved()]);
    await app.mouse.up();
    const there = await moved();
    expect(await exact()).toEqual(there);
    await expect.poll(() => edges(app)).toEqual([there]);

    // Undo twice: back where it was, and as it was before the stroke (A, chosen before the stroke, stays the active
    // layer: Undo gives back the layer a step was made on)
    await app.keyboard.press('Control+z');
    await expect.poll(() => edges(app)).toEqual([painted]);
    await app.keyboard.press('Control+z');
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await row(app, 'A').click();
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
    await expectFrame(app, { x: 40, y: 30, w: 60, h: 40 }, SELECTED);
    // and an eraser across the left half of A: the frame shrinks once it is let go
    await app.evaluate(() => window.__photopane.setTool('eraser', { size: 40, hardness: 100 }));
    p = await at(45, 0);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(45, 110);
    await app.mouse.move(p.x, p.y, { steps: 8 });
    await app.mouse.up();
    const erased = await exact();
    expect(erased.x).toBeGreaterThan(40);
    await expect.poll(() => edges(app)).toEqual([erased]);
  });

  test('with a selection on screen (its outline redrawn all the time), the frame still comes out exact after a stroke', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select('all'); await pp.setTool('brush', { size: 12, hardness: 50 }); });
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(110, 90);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(150, 110);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    await app.mouse.up();
    await app.mouse.move(5, 300);
    const c = await layerContent(app, await idOf(app, 'A'));
    // (while painted, the frame took in each dab's whole square, more than a soft brush leaves)
    await expect.poll(() => edges(app), { timeout: 3000 }).toEqual([{ x: c.x, y: c.y, w: c.w, h: c.h, hover: false }]);
  });

  test('the frame follows selected pixels as they are dragged: what is left of the layer and the piece', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    // the right half of A selected, and dragged down and to the left: the frame no longer reaches where it was
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [70, 20, 40, 60] }); });
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(85, 50);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(65, 90);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    const offset = () => app.evaluate(() => ({ ...window.__photopane.app.selOffset }));
    await expect.poll(async () => (await offset()).y).toBeGreaterThan(20);
    const o = await offset();
    expect(o.x).toBeLessThan(-10);
    // what is left (40…70) and the piece (70…100, moved)
    const want = { x: 40, y: 30, w: 60 + o.x, h: 40 + o.y, hover: false };
    await expect.poll(() => edges(app)).toEqual([want]);
    await app.mouse.up();
    const c = await layerContent(app, await idOf(app, 'A'));
    expect({ x: c.x, y: c.y, w: c.w, h: c.h, hover: false }).toEqual(want);
    await expect.poll(() => edges(app)).toEqual([want]);
  });

  test('dragged again, selected pixels a drag put down are lifted off that place: the frame leaves it', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    // the right part of A (30 wide) selected and dragged to the right
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [70, 20, 40, 60] }); });
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(85, 50);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(140, 50);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    await app.mouse.up();
    // where the piece lies now (it may have snapped): the selection moved with it
    const sel = await app.evaluate(() => window.__photopane.document().selection!);
    expect(sel.x).toBeGreaterThan(110);
    const piece = { x: sel.x, y: 30 + sel.y - 20, w: 30, h: 40 };
    const rest = { x: 40, y: 30, w: 30, h: 40 };
    await expect.poll(() => edges(app)).toEqual([{ ...union(rest, piece), hover: false }]);
    // dragged again, back to the left and down: lifted off where it lay
    p = await at(piece.x + 15, 50);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(piece.x - 35, 90);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    const offset = () => app.evaluate(() => ({ ...window.__photopane.app.selOffset }));
    await expect.poll(async () => (await offset()).y).toBeGreaterThan(20);
    const o = await offset();
    expect(o.x).toBeLessThan(-30);
    // what is left of A (40…70) and the piece where it is now, not where it lay
    const want = { ...union(rest, { ...piece, x: piece.x + o.x, y: piece.y + o.y }), hover: false };
    await expect.poll(() => edges(app)).toEqual([want]);
    await app.mouse.up();
    const c = await layerContent(app, await idOf(app, 'A'));
    expect({ x: c.x, y: c.y, w: c.w, h: c.h, hover: false }).toEqual(want);
  });

  test('Free Transform of selected pixels: the frame goes around what is left of the layer and the piece where it is', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [70, 20, 40, 60] }); });
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    // the piece (70…100) moved 60 pixels to the left, with the arrow keys
    for (let i = 0; i < 6; i++) await app.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => edges(app)).toEqual([{ x: 10, y: 30, w: 60, h: 40, hover: false }]);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    await expect.poll(() => edges(app)).toEqual([{ x: 40, y: 30, w: 60, h: 40, hover: false }]);
  });

  test('the frame follows Free Transform\'s preview, and the layer once it is applied', async ({ app }) => {
    await picture(app);
    await turnOn(app);
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    // the bottom right corner dragged out (the top left one stays, the proportions too): 60 × 40 becomes 90 × 60
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(100, 70);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(130, 90);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    const near = (e: { x: number; y: number; w: number; h: number }[]) =>
      e.length === 1 && Math.abs(e[0].x - 40) < 0.5 && Math.abs(e[0].y - 30) < 0.5 && Math.abs(e[0].w - 90) <= 1 && Math.abs(e[0].h - 60) <= 1;
    await expect.poll(async () => near(await edges(app))).toBe(true);
    await app.mouse.up();
    await expect.poll(async () => near(await edges(app))).toBe(true);
    // applied: around the new pixels (resampled: their soft edge may reach a pixel or two further)
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    const c = await layerContent(app, await idOf(app, 'A'));
    await expect.poll(() => edges(app)).toEqual([{ x: c.x, y: c.y, w: c.w, h: c.h, hover: false }]);
    for (const [v, want] of [[c.x, 40], [c.y, 30], [c.x + c.w, 130], [c.y + c.h, 90]]) expect(Math.abs(v - want)).toBeLessThanOrEqual(4);
  });

  test('a large layer with a mask, moved past each edge of the picture, keeps its frame', async ({ app }) => {
    // (a large one is read in strips of rows: rows above the picture have negative numbers. The frames are turned on
    // after the move, so the box is found from the pixels, not moved along with the layer)
    for (const keys of [['Shift+ArrowUp'], ['Shift+ArrowLeft'], ['Shift+ArrowUp', 'Shift+ArrowLeft'], ['Shift+ArrowDown', 'Shift+ArrowRight']]) {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.closeAll();
        await pp.newDocument({ width: 1600, height: 1000 });
        await pp.addLayer({ name: 'Photo', fill: '#3366cc' });
        await pp.run('maskReveal');
        await pp.setTool('move');
        if (pp.app.settings.layerEdges) await pp.run('layerEdges');
      });
      // the layer's pixels chosen, not its mask
      await row(app, 'Photo').locator('.lthumb:not(.mask)').click();
      await expect.poll(() => app.evaluate(() => window.__photopane.document().editMask)).toBe(false);
      for (const key of keys) await app.keyboard.press(key);
      const x = keys.includes('Shift+ArrowLeft') ? -10 : keys.includes('Shift+ArrowRight') ? 10 : 0;
      const y = keys.includes('Shift+ArrowUp') ? -10 : keys.includes('Shift+ArrowDown') ? 10 : 0;
      await expect.poll(() => app.evaluate(() => { const l = window.__photopane.layer(); return [l.x, l.y]; })).toEqual([x, y]);
      await turnOn(app);
      await expect.poll(() => edges(app), `after ${keys.join(', ')}`).toEqual([{ x, y, w: 1600, h: 1000, hover: false }]);
    }
  });
});
