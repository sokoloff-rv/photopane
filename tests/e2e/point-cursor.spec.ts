import { cursorCss } from '../../src/ui/cursors';
import { test, expect, quartersFile } from './helpers';
import type { Page } from '@playwright/test';

// The cursor over a point that is grabbed and moved on its own: the arrow with the icon of what happens to the point —
// Perspective's over a corner moved in perspective, Distort's over a corner distorted or a side moved (skewed), Perspective
// Crop's over a corner of its frame. Real mouse and keys; the cursor is the one the canvas shows.

type Pt = [number, number];
type Badge = 'perspective' | 'distort' | 'perspCrop';

const overlay = (app: Page) => app.locator('.vp-overlay').first();
/** The cursor the canvas shows now (computed). */
const cursor = (app: Page) => overlay(app).evaluate(el => getComputedStyle(el).cursor);
/** The arrow with a badge as the browser computes it (set on an element of its own, so it reads as the canvas's would). */
const badge = (app: Page, name: Badge) => app.evaluate(name => {
  const probe = document.createElement('div');
  probe.style.cursor = window.__photopane.badgeCursor(name);
  document.body.append(probe);
  const c = getComputedStyle(probe).cursor;
  probe.remove();
  return c;
}, name);
const badges = async (app: Page) => ({ perspective: await badge(app, 'perspective'), distort: await badge(app, 'distort'), perspCrop: await badge(app, 'perspCrop') });

/**
 * The cursor the canvas shows, drawn at 1× and 2×: how many pixels of its badge (the lower right, right of and below
 * the arrow) are dark and how many light, all of them opaque, and the arrow's body.
 */
const drawn = (app: Page) => overlay(app).evaluate(async el => {
  // (the picture's own brackets stay as they are in the address: it ends at the closing quote)
  const url = /url\("([^"]+)"\)/.exec(getComputedStyle(el).cursor)![1];
  const img = new Image();
  img.src = url;
  await img.decode();
  return [1, 2].map(k => {
    const c = document.createElement('canvas');
    c.width = c.height = 32 * k;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, 32 * k, 32 * k);
    const d = g.getImageData(0, 0, 32 * k, 32 * k).data;
    let dark = 0, light = 0;
    for (let y = 14 * k; y < 32 * k; y++) for (let x = 14 * k; x < 32 * k; x++) {
      const i = (y * 32 * k + x) * 4, v = (d[i] + d[i + 1] + d[i + 2]) / 3;
      if (d[i + 3] < 200) continue;
      if (v < 60) dark++; else if (v > 200) light++;
    }
    const a = (Math.floor(8.5 * k) * 32 * k + Math.floor(3.5 * k)) * 4;
    return { dark: dark / (k * k), light: light / (k * k), arrow: [(d[a] + d[a + 1] + d[a + 2]) / 3, d[a + 3]] };
  });
});
/** The cursor shown has the arrow and a badge really drawn: black lines in a white halo, at 1× and 2×. */
async function expectBadgeDrawn(app: Page) {
  for (const [i, p] of (await drawn(app)).entries()) {
    const k = i + 1;
    expect(p.arrow[0], `${k}×: the arrow is dark`).toBeLessThan(60);
    expect(p.arrow[1]).toBeGreaterThan(200);
    expect(p.dark, `${k}×: the badge's black lines`).toBeGreaterThan(25);
    expect(p.light, `${k}×: the badge's white halo`).toBeGreaterThan(25);
  }
}
const at = (app: Page, [x, y]: Pt) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);

/** The pointer brought onto a picture point from a little way off, with keys held (pressed first, let go after). */
async function hover(app: Page, p: Pt, keys: string[] = []) {
  for (const k of keys) await app.keyboard.down(k);
  const s = await at(app, p);
  await app.mouse.move(s.x - 30, s.y + 30);
  await app.mouse.move(s.x, s.y, { steps: 4 });
  await app.evaluate(() => window.__photopane.settle());
  const c = await cursor(app);
  for (const k of [...keys].reverse()) await app.keyboard.up(k);
  return c;
}

/** A transparent 400 × 300 picture with a layer 100 × 60 at (150, 120), Free Transform begun on it; View → Snap off. */
async function transformDoc(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: null });
    const l = await pp.addLayer({ name: 'Shape', x: 150, y: 120, width: 100, height: 60 });
    await pp.fillRect(l.id, { x: 150, y: 120, w: 100, h: 60 }, 'rgb(220,40,40)');
    await pp.run('snap');
    await pp.setTool('move');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  });
  await app.keyboard.press('Control+t');
  await expect.poll(() => toolId(app)).toBe('transform');
  await app.evaluate(() => window.__photopane.settle());
}
const TL: Pt = [150, 120], TR: Pt = [250, 120], BR: Pt = [250, 180], R: Pt = [250, 150], B: Pt = [200, 180], MID: Pt = [200, 150], OUT: Pt = [320, 60];

test.describe('Free Transform: the cursor over the handles', () => {
  test('scaling, moving and turning keep their cursors; with the keys a handle shows what it will do', async ({ app }) => {
    await transformDoc(app);
    const b = await badges(app);
    expect(b.perspective).not.toBe(b.distort);
    expect(await hover(app, TL)).toBe(cursorCss('nwse-resize'));
    expect(await hover(app, TR)).toBe(cursorCss('nesw-resize'));
    expect(await hover(app, BR)).toBe(cursorCss('nwse-resize'));
    expect(await hover(app, R)).toBe(cursorCss('ew-resize'));
    expect(await hover(app, B)).toBe(cursorCss('ns-resize'));
    expect(await hover(app, MID)).toBe(cursorCss('move'));
    const turn = await hover(app, OUT);
    expect(turn, 'turning keeps its own cursor').toMatch(/^url\(.*crosshair$/);
    expect(Object.values(b)).not.toContain(turn);
    // Ctrl: a corner is distorted, a side skewed
    expect(await hover(app, TR, ['Control'])).toBe(b.distort);
    expect(await hover(app, R, ['Control'])).toBe(b.distort);
    // Ctrl+Alt+Shift: a corner in perspective; a side is still moved as with Ctrl
    expect(await hover(app, BR, ['Control', 'Alt', 'Shift'])).toBe(b.perspective);
    expect(await hover(app, R, ['Control', 'Alt', 'Shift'])).toBe(b.distort);
    // and the keys let go, the corner scales again
    expect(await hover(app, TR)).toBe(cursorCss('nesw-resize'));
  });

  test('Ctrl pressed and let go over a corner, the mouse still, changes the cursor at once; so does a new transform', async ({ app }) => {
    await transformDoc(app);
    const b = await badges(app);
    expect(await hover(app, TR)).toBe(cursorCss('nesw-resize'));
    await app.keyboard.down('Control');
    await expect.poll(() => cursor(app), 'Ctrl pressed: the corner would be distorted').toBe(b.distort);
    await app.keyboard.down('Alt');
    await app.keyboard.down('Shift');
    await expect.poll(() => cursor(app), 'Ctrl+Alt+Shift: in perspective').toBe(b.perspective);
    await app.keyboard.up('Shift');
    await app.keyboard.up('Alt');
    await app.keyboard.up('Control');
    await expect.poll(() => cursor(app), 'the keys let go: the corner scales again').toBe(cursorCss('nesw-resize'));
    // a press with Ctrl drags the corner alone: the drag keeps its cursor
    await app.keyboard.down('Control');
    await app.mouse.down();
    const s = await at(app, TR);
    await app.mouse.move(s.x + 10, s.y - 10, { steps: 3 });
    expect(await cursor(app)).toBe(b.distort);
    await app.mouse.up();
    await app.keyboard.up('Control');
    // Distort chosen, the corner shows its cursor; Escape, and Free Transform begun again with the mouse still over
    // the (restored) corner: it scales, the cursor says so
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await app.locator('.optionsbar button[data-mode="distort"]').click();
    expect(await hover(app, TR)).toBe(b.distort);
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await expect.poll(() => cursor(app), 'a new transform, the mouse not moved').toBe(cursorCss('nesw-resize'));
  });

  for (const mode of ['distort', 'perspective'] as const) {
    test(`in ${mode === 'distort' ? 'Distort' : 'Perspective'} a corner shows its badge, drawn; a side is moved; moving and turning keep theirs`, async ({ app }) => {
      await transformDoc(app);
      const b = await badges(app);
      await app.locator(`.optionsbar button[data-mode="${mode}"]`).click();
      await expect.poll(() => app.evaluate(() => window.__photopane.transform()!.mode)).toBe(mode);
      for (const p of [TL, TR, BR]) expect(await hover(app, p), `corner ${p}`).toBe(b[mode]);
      await expectBadgeDrawn(app);
      expect(await hover(app, R)).toBe(b.distort);
      await expectBadgeDrawn(app);
      expect(await hover(app, MID)).toBe(cursorCss('move'));
      expect(await hover(app, OUT)).toMatch(/^url\(.*crosshair$/);
    });
  }
});

test.describe('Perspective Crop: the cursor over the frame', () => {
  test('a corner shows the tool\'s badge, drawn; inside the frame moves it; Escape gives the tool\'s cursor at once', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 160, 120));
    await app.evaluate(() => window.__photopane.setTool('perspCrop'));
    const q = (await app.evaluate(() => window.__photopane.perspCropCorners()))!;
    expect(q).toHaveLength(4);
    const { perspCrop } = await badges(app);
    for (const c of q) expect(await hover(app, [c.x, c.y]), `corner ${c.x}, ${c.y}`).toBe(perspCrop);
    await expectBadgeDrawn(app);
    expect(await hover(app, [80, 3]), 'outside the frame').toBe(perspCrop);
    expect(await hover(app, [80, 60])).toBe(cursorCss('move'));

    // Escape takes the frame away with the pointer inside it: the tool's own cursor at once, the mouse still
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.perspCropCorners())).toBeNull();
    await expect.poll(() => cursor(app)).toBe(perspCrop);
  });
});
