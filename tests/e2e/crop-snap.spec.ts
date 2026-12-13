import { test, expect, pixels } from './helpers';
import type { Page } from '@playwright/test';

// The Crop tool's frame sticks to where the picture's content ends, when it has transparent margins around it.

// (A screen pixel is one picture pixel in Chromium and two in WebKit here, where the picture is shown at 50 %: things
// stick from 7 picture pixels away in the one, from 14 in the other. Points "near" are 2 or 3 pixels off, points "away"
// more than 16 from everything.)

type Box = { x: number; y: number; w: number; h: number };
/** The smart line's colour (see Viewport.renderOverlay). */
const LINE = [255, 45, 146, 255];

/**
 * A 300 × 200 picture on a transparent background with one layer filled over `content`, and the Crop tool chosen
 * (free, its frame around the whole picture).
 */
async function contentDoc(page: Page, content: Box, size: [number, number] = [300, 200]) {
  await page.evaluate(async ([c, size]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: size[0], height: size[1], background: null });
    await pp.addLayer({ name: 'Content' });
    await pp.fillRect(undefined, c, '#c03030');
    await pp.setTool('crop', { ratio: 'free', portrait: false, fill: 'transparent' });
  }, [content, size] as const);
}
/** Is the smart line drawn through document point (x, y), level (`along` 'y') or upright ('x')? Looked for within two screen pixels. */
const lineAt = (page: Page, x: number, y: number, along: 'x' | 'y') => page.evaluate(([x, y, along, want]) => {
  for (let d = -2; d <= 2; d++) {
    const c = window.__photopane.overlayPixel(x as number, y as number, along === 'x' ? d : 0, along === 'y' ? d : 0);
    if (c.every((v, i) => Math.abs(v - (want as number[])[i]) <= 2)) return true;
  }
  return false;
}, [x, y, along, LINE] as const);
/** Transparent bands above and below the content (uneven: the content's middle is not the picture's). */
const BANDS: Box = { x: 0, y: 31, w: 300, h: 119 };
/** Content inset on every side. */
const INSET: Box = { x: 41, y: 31, w: 218, h: 119 };

const frame = (page: Page) => page.evaluate(() => window.__photopane.cropFrame());
const lines = (page: Page) => page.evaluate(() => window.__photopane.snapLines());
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
/** The mouse pressed at a document point and dragged to another, the button still held. */
async function press(page: Page, from: [number, number], to: [number, number]) {
  const a = await at(page, ...from), b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
}
/** The held mouse dragged on to a document point. */
async function dragOn(page: Page, to: [number, number]) {
  const b = await at(page, ...to);
  await page.mouse.move(b.x, b.y, { steps: 4 });
}
async function release(page: Page) {
  await page.mouse.up();
  await page.evaluate(() => window.__photopane.settle());
}
/** Within a picture pixel (the pointer is on a whole screen pixel, which may be half a picture pixel off). */
const near = (v: number, want: number) => Math.abs(v - want) <= 1;
/** How many rows of a picture are transparent all along, at its top and at its bottom; and columns, left and right. */
function margins(p: { width: number; height: number; data: number[] }) {
  const rowEmpty = (y: number) => { for (let x = 0; x < p.width; x++) if (p.data[(y * p.width + x) * 4 + 3]) return false; return true; };
  const colEmpty = (x: number) => { for (let y = 0; y < p.height; y++) if (p.data[(y * p.width + x) * 4 + 3]) return false; return true; };
  let top = 0, bottom = 0, left = 0, right = 0;
  while (top < p.height && rowEmpty(top)) top++;
  while (bottom < p.height - top && rowEmpty(p.height - 1 - bottom)) bottom++;
  while (left < p.width && colEmpty(left)) left++;
  while (right < p.width - left && colEmpty(p.width - 1 - right)) right++;
  return { top, bottom, left, right };
}

test.describe('Crop: the frame sticks to the edges of the content', () => {
  test('an edge dragged near where the content ends stops exactly there, with its line shown; applied, no transparent rows are left', async ({ app }) => {
    await contentDoc(app, BANDS);
    expect(margins(await pixels(app))).toMatchObject({ top: 31, bottom: 50 });
    expect(await frame(app)).toEqual({ x: 0, y: 0, w: 300, h: 200 });

    // the top edge, let go of 3 px under the content's first row
    await press(app, [150, 0], [150, 34]);
    expect(await frame(app)).toEqual({ x: 0, y: 31, w: 300, h: 169 });
    expect(await lines(app)).toEqual([{ y: 31 }]);
    // (the line is drawn across the whole window: read beside the picture, where the frame's own edge is not over it)
    await app.evaluate(() => window.__photopane.settle());
    expect(await lineAt(app, -12, 31, 'y'), 'the line along the content\'s top').toBe(true);
    expect(await lineAt(app, -12, 20, 'y'), 'no line elsewhere').toBe(false);
    // dragged on, further than it sticks from: the edge follows the pointer again
    await dragOn(app, [150, 48]);
    expect(near((await frame(app))!.y, 48), JSON.stringify(await frame(app))).toBe(true);
    expect(await lines(app)).toEqual([]);
    // and back, from the other side
    await dragOn(app, [150, 28]);
    expect(await frame(app)).toEqual({ x: 0, y: 31, w: 300, h: 169 });
    await release(app);
    expect(await lines(app), 'no line once the button is let go').toEqual([]);

    // the bottom edge
    await press(app, [150, 200], [150, 153]);
    expect(await frame(app)).toEqual({ x: 0, y: 31, w: 300, h: 119 });
    expect(await lines(app)).toEqual([{ y: 150 }]);
    await release(app);

    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().height)).toBe(119);
    const after = await pixels(app);
    expect([after.width, after.height]).toEqual([300, 119]);
    expect(margins(after)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.crop');
  });

  test('with View → Snap off the edge stays where the pointer is', async ({ app }) => {
    await contentDoc(app, BANDS);
    await app.evaluate(() => window.__photopane.run('snap'));
    await press(app, [150, 0], [150, 34]);
    const f = (await frame(app))!;
    expect(f.y !== 31 && near(f.y, 34), JSON.stringify(f)).toBe(true);
    expect(await lines(app)).toEqual([]);
    await release(app);
    // a new frame and a frame moved whole do not stick either
    await app.keyboard.press('Escape');
    await press(app, [60, 34], [200, 153]);
    const n = (await frame(app))!;
    expect(n.y !== 31 && n.y + n.h !== 150, JSON.stringify(n)).toBe(true);
    await release(app);
    await press(app, [130, 90], [130, 93]);
    const m = (await frame(app))!;
    expect(m.y, JSON.stringify(m)).not.toBe(31);
    expect(await lines(app)).toEqual([]);
    await release(app);
  });

  test('a new frame drawn from near one corner of the content to near the other lies exactly around it', async ({ app }) => {
    await contentDoc(app, INSET);
    await app.keyboard.press('Escape');
    expect(await frame(app)).toBeNull();
    await press(app, [38, 34], [262, 147]);
    expect(await frame(app)).toEqual({ x: 41, y: 31, w: 218, h: 119 });
    expect(await lines(app)).toEqual([{ x: 259 }, { y: 150 }]);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).toBe(218);
    const after = await pixels(app);
    expect([after.width, after.height]).toEqual([218, 119]);
    expect(margins(after)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
  });

  test('a frame begun outside the picture sticks to the content with the corner dragged', async ({ app }) => {
    await contentDoc(app, INSET);
    await app.keyboard.press('Escape');
    await press(app, [-30, -25], [256, 153]);
    const f = (await frame(app))!;
    expect(near(f.x, -30) && near(f.y, -25), JSON.stringify(f)).toBe(true);
    expect([f.x + f.w, f.y + f.h]).toEqual([259, 150]);
    await release(app);
  });

  test('a frame moved whole sticks by its edges, not by its middle', async ({ app }) => {
    // content from 160 to 440 across and from 120 to 280 down, in a picture of 600 × 400
    await contentDoc(app, { x: 160, y: 120, w: 280, h: 160 }, [600, 400]);
    await app.keyboard.press('Escape');
    // (drawn away from everything it could stick to)
    await press(app, [20, 20], [120, 80]);
    await release(app);
    const f0 = (await frame(app))!;
    expect(near(f0.x, 20) && near(f0.y, 20) && near(f0.w, 100) && near(f0.h, 60), JSON.stringify(f0)).toBe(true);
    const cx = f0.x + f0.w / 2, cy = f0.y + f0.h / 2;
    /** The pointer's place that puts the frame's left top corner at (x, y). */
    const to = (x: number, y: number): [number, number] => [cx + x - f0.x, cy + y - f0.y];
    // moved right: its left edge comes within reach of the content's left edge
    await press(app, [cx, cy], to(163, f0.y));
    expect(await frame(app)).toEqual({ ...f0, x: 160 });
    expect(await lines(app)).toEqual([{ x: 160 }]);
    await app.evaluate(() => window.__photopane.settle());
    expect(await lineAt(app, 160, -12, 'x'), 'the line along the content\'s left edge').toBe(true);
    // moved down as well: the top edge sticks too, each way on its own
    await dragOn(app, to(163, 117));
    expect(await frame(app)).toEqual({ ...f0, x: 160, y: 120 });
    expect(await lines(app)).toEqual([{ x: 160 }, { y: 120 }]);
    // its right edge to the content's right edge, its bottom edge to the content's bottom
    await dragOn(app, to(440 - f0.w - 2, 280 - f0.h + 3));
    expect(await frame(app)).toEqual({ ...f0, x: 440 - f0.w, y: 280 - f0.h });
    expect(await lines(app)).toEqual([{ x: 440 }, { y: 280 }]);
    // its middle over the content's left edge: nothing to stick to there (its own edges are far from every line)
    await dragOn(app, to(160 - f0.w / 2, f0.y));
    const f = (await frame(app))!;
    expect(near(f.x + f.w / 2, 160) && near(f.y, f0.y), JSON.stringify(f)).toBe(true);
    expect(await lines(app)).toEqual([]);
    await release(app);
  });

  test('with a fixed ratio the dragged edge sticks and the frame keeps its ratio; so does an edge the ratio moves', async ({ app }) => {
    await contentDoc(app, BANDS);
    await app.locator('.optionsbar select.crop-preset').selectOption('1:1');
    await expect.poll(() => frame(app)).toEqual({ x: 50, y: 0, w: 200, h: 200 });
    // the top edge dragged to the content's top: the frame stays square about its middle line
    await press(app, [150, 0], [150, 34]);
    const f = (await frame(app))!;
    expect([f.y, f.h, f.w]).toEqual([31, 169, 169]);
    expect(near(f.x + f.w / 2, 150), JSON.stringify(f)).toBe(true);
    expect(await lines(app)).toEqual([{ y: 31 }]);
    await release(app);

    // a side dragged: the ratio moves the top and the bottom, and the top stops on the content's top
    await app.locator('.optionsbar select.crop-preset').selectOption('free');
    await app.locator('.optionsbar select.crop-preset').selectOption('1:1');
    await expect.poll(() => frame(app)).toEqual({ x: 50, y: 0, w: 200, h: 200 });
    // (the frame is 138 high about the picture's middle when its top is on row 31: its left side is then at 112)
    await press(app, [50, 100], [114, 100]);
    expect(await frame(app)).toEqual({ x: 112, y: 31, w: 138, h: 138 });
    expect(await lines(app)).toEqual([{ y: 31 }]);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).toBe(138);
    expect(margins(await pixels(app)).top).toBe(0);
  });

  test('the content is that of all the visible layers together, and follows the picture as it changes', async ({ app }) => {
    // one layer's content begins at row 60; a second layer has a stripe higher up, from row 30; a third covers the
    // whole picture, too faint to see (2 %)
    await contentDoc(app, { x: 0, y: 60, w: 300, h: 90 });
    const stripe = await app.evaluate(async () => {
      const pp = window.__photopane;
      const stripe = await pp.addLayer({ name: 'Stripe' });
      await pp.fillRect(stripe.id, { x: 100, y: 30, w: 80, h: 6 }, '#3030c0');
      await pp.addLayer({ name: 'Veil', fill: '#000000', opacity: 0.02 });
      // (the tool chosen again: its frame around the whole picture)
      await pp.setTool('move');
      await pp.setTool('crop');
      return stripe.id;
    });
    const veil = (await app.evaluate(() => window.__photopane.pixel(5, 5)))[3];
    expect(veil > 0 && veil <= 8, `the veil is there, hardly: alpha ${veil}`).toBe(true);
    // the top of the stripe is the content's top now; the first layer's top is nothing to stick to
    await press(app, [150, 0], [150, 32]);
    expect(await frame(app)).toEqual({ x: 0, y: 30, w: 300, h: 170 });
    expect(await lines(app)).toEqual([{ y: 30 }]);
    await dragOn(app, [150, 63]);
    let f = (await frame(app))!;
    expect(near(f.y, 63) && f.y !== 60, JSON.stringify(f)).toBe(true);
    expect(await lines(app)).toEqual([]);
    await release(app);

    // the stripe hidden: the first layer's top it is
    await app.evaluate(async id => {
      const pp = window.__photopane;
      await pp.setLayer(id, { visible: false });
      await pp.setTool('move');
      await pp.setTool('crop');
    }, stripe);
    await press(app, [150, 0], [150, 32]);
    f = (await frame(app))!;
    expect(near(f.y, 32) && f.y !== 30, JSON.stringify(f)).toBe(true);
    expect(await lines(app)).toEqual([]);
    await dragOn(app, [150, 63]);
    expect(await frame(app)).toEqual({ x: 0, y: 60, w: 300, h: 140 });
    expect(await lines(app)).toEqual([{ y: 60 }]);
    await release(app);
  });

  test('a picture that fills its canvas gives the frame nothing more to stick to', async ({ app }) => {
    await contentDoc(app, { x: 0, y: 0, w: 300, h: 200 });
    await press(app, [150, 0], [150, 34]);
    expect(near((await frame(app))!.y, 34), JSON.stringify(await frame(app))).toBe(true);
    expect(await lines(app)).toEqual([]);
    // (the picture's own edge still holds the frame's edge)
    await dragOn(app, [150, 3]);
    expect(await frame(app)).toEqual({ x: 0, y: 0, w: 300, h: 200 });
    expect(await lines(app)).toEqual([{ y: 0 }]);
    await release(app);
  });
});
