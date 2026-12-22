import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// The Crop tool's frame with Alt held: dragged by a handle, it changes about its centre (the opposite edge goes the
// other way by as much), and a new frame is drawn from its centre.

type Box = { x: number; y: number; w: number; h: number };
const frame = (page: Page) => page.evaluate(() => window.__photopane.cropFrame()) as Promise<Box>;
const lines = (page: Page) => page.evaluate(() => window.__photopane.snapLines());
async function moveTo(page: Page, p: [number, number]) {
  const s = await page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), p);
  await page.mouse.move(s.x, s.y, { steps: 4 });
}
async function press(page: Page, from: [number, number], to: [number, number]) {
  await moveTo(page, from);
  await page.mouse.down();
  await moveTo(page, to);
}
async function release(page: Page) {
  await page.mouse.up();
  await page.evaluate(() => window.__photopane.settle());
}
const centre = (r: Box) => [r.x + r.w / 2, r.y + r.h / 2];
/** Within a picture pixel (the pointer is on a whole screen pixel, which may be half a picture pixel off). */
const near = (v: number, want: number, off = 1) => Math.abs(v - want) <= off;

/** A 600 × 400 picture at 100 %, the Crop tool with these options, and (free) a frame drawn from (200, 120) to (400, 280). */
async function start(page: Page, options: Record<string, unknown> = {}, snap = false) {
  await page.evaluate(async ([options, snap]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 600, height: 400 });
    if (!snap) await pp.run('snap');
    await pp.run('actual');
    await pp.setTool('crop', { ratio: 'free', portrait: false, fill: 'transparent', ...(options as object) });
  }, [options, snap] as const);
}
async function drawn(page: Page): Promise<Box> {
  await page.keyboard.press('Escape');
  await press(page, [200, 120], [400, 280]);
  await release(page);
  const f = await frame(page);
  expect([f.x, f.y, f.w, f.h].every((v, i) => near(v, [200, 120, 200, 160][i])), JSON.stringify(f)).toBe(true);
  return f;
}

test.describe('Crop with Alt held', () => {
  test('a side handle moves the opposite side the other way by as much; the other two stay', async ({ app }) => {
    await start(app);
    const f = await drawn(app);
    await app.keyboard.down('Alt');
    await press(app, [f.x + f.w, f.y + f.h / 2], [f.x + f.w + 50, f.y + f.h / 2 + 30]);
    let r = await frame(app);
    expect(near(r.w, f.w + 100, 2), JSON.stringify(r)).toBe(true);
    expect(centre(r)).toEqual(centre(f));
    expect([r.y, r.h]).toEqual([f.y, f.h]);
    // inwards, on in the same drag
    await moveTo(app, [f.x + f.w - 40, f.y + f.h / 2]);
    r = await frame(app);
    expect(near(r.w, f.w - 80, 2), JSON.stringify(r)).toBe(true);
    expect(centre(r)).toEqual(centre(f));
    await release(app);
    await app.keyboard.up('Alt');
    // the top one
    const g = await frame(app);
    await app.keyboard.down('Alt');
    await press(app, [g.x + g.w / 2, g.y], [g.x + g.w / 2, g.y - 25]);
    r = await frame(app);
    expect(near(r.h, g.h + 50, 2), JSON.stringify(r)).toBe(true);
    expect(centre(r)).toEqual(centre(g));
    expect([r.x, r.w]).toEqual([g.x, g.w]);
    await release(app);
    await app.keyboard.up('Alt');
  });

  test('a corner changes both ways about the centre, and past the centre the frame opens on the other side', async ({ app }) => {
    await start(app);
    const f = await drawn(app);
    await app.keyboard.down('Alt');
    await press(app, [f.x, f.y], [f.x - 30, f.y + 20]);
    let r = await frame(app);
    expect(near(r.w, f.w + 60, 2) && near(r.h, f.h - 40, 2), JSON.stringify(r)).toBe(true);
    expect(centre(r)).toEqual(centre(f));
    // over the centre, 20 px to its right and 10 below: 40 × 20 around it
    const [cx, cy] = centre(f);
    await moveTo(app, [cx + 20, cy + 10]);
    r = await frame(app);
    expect(near(r.w, 40, 2) && near(r.h, 20, 2), JSON.stringify(r)).toBe(true);
    expect(centre(r)).toEqual(centre(f));
    await release(app);
    await app.keyboard.up('Alt');
  });

  test('Alt and Shift pressed and let go in the middle of a drag apply at once, with the mouse still', async ({ app }) => {
    await start(app);
    const f = await drawn(app);
    await press(app, [f.x + f.w, f.y + f.h], [f.x + f.w + 40, f.y + f.h + 10]);
    const plain = await frame(app);
    expect([plain.x, plain.y]).toEqual([f.x, f.y]);
    await app.keyboard.down('Alt');
    let r = await frame(app);
    expect(centre(r)).toEqual(centre(f));
    expect(near(r.w, f.w + 80, 2) && near(r.h, f.h + 20, 2), JSON.stringify(r)).toBe(true);
    // Shift too: the proportions (5 : 4) about the centre
    await app.keyboard.down('Shift');
    r = await frame(app);
    expect(near(r.w, f.w + 80, 2) && near(r.h, (f.w + 80) * f.h / f.w, 2), JSON.stringify(r)).toBe(true);
    expect(centre(r).every((v, i) => near(v, centre(f)[i], 0.5)), JSON.stringify(r)).toBe(true);
    await app.keyboard.up('Shift');
    await app.keyboard.up('Alt');
    expect(await frame(app)).toEqual(plain);
    await release(app);
    expect(await frame(app)).toEqual(plain);
    // (with nothing dragged the keys do nothing)
    await app.keyboard.press('Alt');
    expect(await frame(app)).toEqual(plain);
  });

  for (const ratio of ['16:9', 'px:1200x630']) {
    test(`the proportions of a preset (${ratio}) are kept about the centre, by a corner and by a side`, async ({ app }) => {
      await start(app, { ratio });
      const k = ratio === '16:9' ? 16 / 9 : 1200 / 630;
      const f = await frame(app);
      const [cx, cy] = centre(f);
      await app.keyboard.down('Alt');
      await press(app, [f.x + f.w, f.y + f.h], [cx + 150, cy + 20]);
      let r = await frame(app);
      expect(near(r.w, 300, 2) && near(r.h, r.w / k, 1), JSON.stringify(r)).toBe(true);
      expect(centre(r).every((v, i) => near(v, [cx, cy][i], 0.5)), JSON.stringify(r)).toBe(true);
      await release(app);
      const g = await frame(app);
      await press(app, [g.x + g.w / 2, g.y], [g.x + g.w / 2, cy - 60]);
      r = await frame(app);
      expect(near(r.h, 120, 2) && near(r.w, r.h * k, 2), JSON.stringify(r)).toBe(true);
      expect(centre(r).every((v, i) => near(v, centre(g)[i], 0.5)), JSON.stringify(r)).toBe(true);
      await release(app);
      await app.keyboard.up('Alt');
    });
  }

  test('a new frame is drawn from its centre; the crop cuts it out', async ({ app }) => {
    await start(app);
    await app.keyboard.press('Escape');
    await app.keyboard.down('Alt');
    await press(app, [300, 200], [380, 150]);
    const r = await frame(app);
    expect([r.x, r.y, r.w, r.h].every((v, i) => near(v, [220, 150, 160, 100][i], 2)), JSON.stringify(r)).toBe(true);
    // let go of in the middle, the frame goes from corner to corner again
    await app.keyboard.up('Alt');
    const c = await frame(app);
    expect([c.x, c.y, c.w, c.h].every((v, i) => near(v, [300, 150, 80, 50][i], 2)), JSON.stringify(c)).toBe(true);
    await app.keyboard.down('Alt');
    expect(await frame(app)).toEqual(r);
    await release(app);
    await app.keyboard.up('Alt');
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; })).toEqual([r.w, r.h]);
  });

  test('the side dragged sticks to a guide and the opposite one mirrors it; so do the edges the proportions move', async ({ app }) => {
    await start(app, {}, true);
    await app.evaluate(() => { const d = window.__photopane.app.doc!; d.guides.v.push(471); d.guides.h.push(67); });
    const f = await drawn(app);
    await app.keyboard.down('Alt');
    await press(app, [f.x + f.w, f.y + f.h / 2], [468, f.y + f.h / 2]);
    let r = await frame(app);
    expect(r.x + r.w).toBe(471);
    expect(centre(r)).toEqual(centre(f));
    expect(await lines(app)).toEqual([{ x: 471 }]);
    await release(app);
    await app.keyboard.up('Alt');

    // a square about the picture's middle (300, 200): a side dragged to 431 puts its top on the guide at 67 when it is
    // 266 wide, and its right edge is then at 433
    await app.locator('.optionsbar select.crop-preset').selectOption('1:1');
    await expect.poll(() => frame(app)).toEqual({ x: 100, y: 0, w: 400, h: 400 });
    await app.keyboard.down('Alt');
    await press(app, [500, 200], [431, 200]);
    r = await frame(app);
    expect(r).toEqual({ x: 167, y: 67, w: 266, h: 266 });
    expect(await lines(app)).toEqual([{ y: 67 }]);
    await release(app);
    // by a corner too (first away from every line: they hold from 14 picture pixels away in WebKit, shown at 50 % here)
    await press(app, [433, 333], [450, 300]);
    r = await frame(app);
    expect(near(r.w, 300, 2) && r.w === r.h, JSON.stringify(r)).toBe(true);
    await moveTo(app, [431, 300]);
    expect(await frame(app)).toEqual({ x: 167, y: 67, w: 266, h: 266 });
    expect(await lines(app)).toEqual([{ y: 67 }]);
    await release(app);
    await app.keyboard.up('Alt');
  });
});
