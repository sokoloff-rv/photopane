import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// Free Transform in strong perspective: where the box squeezes the picture many times over, Enter keeps thin details
// (a line 1 px wide) that the preview shows. Each pixel of the result was one sample of the picture, which fell
// between the line's pixels: the line was gone after Enter, while the preview (made at a reduced size, sampling other
// points) showed it. Real mouse and keys; the pictures are read through the test access.

const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const row = (app: Page, n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });

/**
 * The red of the line in the picture as shown: how many pixels, in how many rows, the middle of the line in each row,
 * and the strongest red over the grey. (Red: red above green, which the grey has equal)
 */
const redLine = (app: Page) => app.evaluate(() => {
  const p = window.__photopane.pixels();
  let n = 0, most = 0;
  const mid: Record<number, number> = {};
  for (let y = 0; y < p.height; y++) {
    let s = 0, c = 0;
    for (let x = 0; x < p.width; x++) {
      const o = (y * p.width + x) * 4, red = p.data[o] - p.data[o + 1];
      if (p.data[o + 3] > 0 && red > 8) { n++; s += x; c++; most = Math.max(most, red); }
    }
    if (c) mid[y] = s / c;
  }
  return { n, rows: Object.keys(mid).length, mid, most };
});

/** The picture as shown, kept in the page (to be compared with it later, see shownSince). */
const keepShown = (app: Page) => app.evaluate(() => { (window as unknown as { kept: Uint8ClampedArray }).kept = window.__photopane.pixels().data.slice(); });
/**
 * The picture as shown against the one kept, both reduced by `by` (blocks of by × by averaged, as a preview made at
 * a reduced size shows the picture): the mean difference over all channels, in levels; the largest one within the
 * box, where both are opaque (along its edges a preview made at a reduced size has its own soft edge); and how many
 * pixels are not transparent in each.
 */
const shownSince = (app: Page, by: number) => app.evaluate(by => {
  const p = window.__photopane.pixels(), a = (window as unknown as { kept: Uint8ClampedArray }).kept, b = p.data;
  const W = Math.floor(p.width / by), H = Math.floor(p.height / by);
  let inside = 0, sum = 0, seen = 0, made = 0;
  for (let i = 3; i < a.length; i += 4) { if (a[i]) seen++; if (b[i]) made++; }
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const s = [0, 0, 0, 0, 0, 0, 0, 0];
    let opaque = true;
    for (let y = 0; y < by; y++) for (let x = 0; x < by; x++) {
      const o = ((Y * by + y) * p.width + X * by + x) * 4;
      for (let c = 0; c < 4; c++) { s[c] += a[o + c]; s[4 + c] += b[o + c]; }
      if (a[o + 3] < 255 || b[o + 3] < 255) opaque = false;
    }
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(s[c] - s[4 + c]) / (by * by);
      sum += d;
      if (opaque) inside = Math.max(inside, d);
    }
  }
  return { mean: sum / (W * H * 4), inside, seen, made };
}, by);

test.describe('Free Transform: thin details in strong perspective', () => {
  // one after another: on a large picture WebKit takes some 3 GB for each, and two of them side by side is where
  // GitHub's machine was stopped, more than once
  test.describe.configure({ mode: 'default' });

  for (const one of [false, true]) {
    test(`a line 1 px wide, squeezed tenfold, stays after Enter as the preview shows it${one ? ' (in the same layer as what is around it)' : ''}`, async ({ app }) => {
      // a transparent 1500 × 1800 picture: a grey rectangle 1250 × 1600 at (100, 100), and a red line 1 × 300 at
      // (725, 300), on a layer of its own the size of the picture or on the rectangle's layer
      const line = await app.evaluate(async one => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 1500, height: 1800, background: null });
        const r = await pp.addLayer({ name: 'Rect', x: 100, y: 100, width: 1250, height: 1600, fill: 'rgb(128,128,128)' });
        const l = one ? r : await pp.addLayer({ name: 'Line' });
        await pp.fillRect(l.id, { x: 725, y: 300, w: 1, h: 300 }, 'rgb(255,0,0)');
        await pp.run('snap');
        await pp.setTool('move');
        pp.app.viewport.setZoom(0.4);
        await pp.select(null);
        await pp.settle();
        return l.id;
      }, one);
      if (one) await row(app, 'Rect').click();
      else {
        await row(app, 'Rect').click();
        await row(app, 'Line').click({ modifiers: ['ControlOrMeta'] });
      }
      const before = await redLine(app);
      expect(before).toMatchObject({ n: 300, rows: 300 });
      await app.keyboard.press('Control+t');
      await expect.poll(() => toolId(app)).toBe('transform');
      await settle(app);
      await app.locator('.optionsbar button[data-mode="perspective"]').click();
      // Perspective: the top left corner dragged from (100, 100) to (662, 100), the top right one goes to (788, 100):
      // the top side 126 px wide of 1250, the line near it squeezed about ten times across
      const a = await app.evaluate(() => window.__photopane.toScreen(100, 100));
      const b = await app.evaluate(() => window.__photopane.toScreen(662, 100));
      await app.mouse.move(a.x, a.y);
      await app.mouse.down();
      await app.mouse.move(b.x, b.y, { steps: 10 });
      await app.mouse.up();
      await settle(app);
      const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
      [[662, 100], [788, 100], [1350, 1700], [100, 1700]].forEach(([x, y], i) => {
        expect(Math.abs(quad[i][0] - x) + Math.abs(quad[i][1] - y), `corner ${i}: ${quad[i]}`).toBeLessThanOrEqual(1);
      });
      // → held down (pressed and repeated: the box 2 px right): while it repeats the preview is drawn quickly, one
      // sample per pixel; let go, it is drawn as Enter makes it, which differs
      await app.keyboard.down('ArrowRight');
      await app.keyboard.down('ArrowRight');
      await settle(app);
      expect((await app.evaluate(() => window.__photopane.transform()!)).quad[0][0]).toBeCloseTo(quad[0][0] + 2, 3);
      await keepShown(app);
      await app.keyboard.up('ArrowRight');
      await settle(app);
      expect((await shownSince(app, 1)).mean, 'the preview made again once the key is let go').toBeGreaterThan(0);
      // ← held down the same way (the box back where the handle left it), and the window losing the keyboard before
      // the key is let go (its keyup never comes): the preview is made again as Enter makes it all the same
      await app.keyboard.down('ArrowLeft');
      await app.keyboard.down('ArrowLeft');
      await settle(app);
      expect((await app.evaluate(() => window.__photopane.transform()!)).quick).toBe(true);
      await keepShown(app);
      await app.evaluate(() => window.dispatchEvent(new Event('blur')));
      await settle(app);
      expect((await app.evaluate(() => window.__photopane.transform()!)).quick).toBe(false);
      expect((await shownSince(app, 1)).mean, 'the preview made again once the window lost the keyboard').toBeGreaterThan(0);
      await app.keyboard.up('ArrowLeft');
      await settle(app);
      // → held again, and a press of the mouse inside the box, not moved, before it is let go: drawn as Enter makes
      // it from the press on
      await app.keyboard.down('ArrowRight');
      await app.keyboard.down('ArrowRight');
      await settle(app);
      expect((await app.evaluate(() => window.__photopane.transform()!)).quick).toBe(true);
      await keepShown(app);
      const inside = await app.evaluate(() => window.__photopane.toScreen(725, 1200));
      await app.mouse.move(inside.x, inside.y);
      await app.mouse.down();
      await app.mouse.up();
      await settle(app);
      expect((await app.evaluate(() => window.__photopane.transform()!)).quick).toBe(false);
      expect((await shownSince(app, 1)).mean, 'the preview made again on the press').toBeGreaterThan(0);
      await app.keyboard.up('ArrowRight');
      await settle(app);
      // the preview, once the handle (and the key) is let go: drawn as Enter makes it, at a reduced size (half: the box
      // is about 1250 × 1600 pixels)
      const shown = await redLine(app);
      await keepShown(app);
      expect(await app.evaluate(() => window.__photopane.transformKeptPixels())).toBeGreaterThan(0);
      const steps = (await app.evaluate(() => window.__photopane.history())).index;
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      expect((await app.evaluate(() => window.__photopane.history())).index).toBe(steps + 1);
      // (the pixels read for the preview and for Enter are not kept once it is applied)
      expect(await app.evaluate(() => window.__photopane.transformKeptPixels())).toBe(0);
      const made = await redLine(app);
      // the line is there after Enter, fainter, down the whole of its squeezed length (about 47 rows, as shown)
      expect(made.rows, 'rows of the line after Enter').toBeGreaterThanOrEqual(40);
      expect(made.most, 'its red over the grey').toBeGreaterThan(20);
      if (!one) expect(await app.evaluate(id => { const d = window.__photopane.pixels({ layer: id }).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }, line)).toBeGreaterThan(40);
      // where the preview shows it
      expect(shown.rows, 'rows of the line in the preview').toBeGreaterThanOrEqual(15);
      for (const [y, x] of Object.entries(shown.mid)) if (made.mid[+y] !== undefined) expect(Math.abs(made.mid[+y] - x), `the line's middle in row ${y}`).toBeLessThanOrEqual(2);
      // and the whole picture as the preview shows it, compared at the preview's size
      const diff = await shownSince(app, 2);
      expect(diff.mean).toBeLessThan(1);
      expect(diff.inside).toBeLessThan(16);
      expect(Math.abs(diff.made - diff.seen) / diff.seen).toBeLessThan(0.01);
    });
  }

  // (beyond the samples a pixel takes, a reduced copy of the picture is sampled: a line squeezed some 57 times was gone
  // after Enter, while the preview showed three faint pixels of it; and a preview, made at a reduced size, counts its
  // own larger pixels: squeezed about ten times, the line was missing from the preview while Enter made it)
  for (const [x, y, h, to, what] of [[1993, 50, 550, 1965, 'some 57 times'], [1997, 20, 300, 1800, 'about ten times']] as const) {
    test(`on a large picture, a line 1 px wide squeezed ${what}: the preview shows it and Enter keeps it, in the same rows`, async ({ app }) => {
      // (WebKit on GitHub's machine takes up to 57 seconds for it, of the minute a test has)
      test.setTimeout(120_000);
      const line = await app.evaluate(async ([x, y, h]) => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 4000, height: 4000, background: null });
        await pp.addLayer({ name: 'Grey', fill: 'rgb(128,128,128)' });
        const l = await pp.addLayer({ name: 'Line' });
        await pp.fillRect(l.id, { x, y, w: 1, h }, 'rgb(255,0,0)');
        await pp.run('snap');
        await pp.setTool('move');
        pp.app.viewport.setZoom(0.15);
        await pp.select(null);
        await pp.settle();
        return l.id;
      }, [x, y, h] as const);
      await row(app, 'Grey').click();
      await row(app, 'Line').click({ modifiers: ['ControlOrMeta'] });
      await app.keyboard.press('Control+t');
      await expect.poll(() => toolId(app)).toBe('transform');
      await settle(app);
      await app.locator('.optionsbar button[data-mode="perspective"]').click();
      const a = await app.evaluate(() => window.__photopane.toScreen(0, 0));
      const b = await app.evaluate(t => window.__photopane.toScreen(t, 0), to);
      await app.mouse.move(a.x, a.y);
      await app.mouse.down();
      await app.mouse.move(b.x, b.y, { steps: 10 });
      await app.mouse.up();
      await settle(app);
      const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
      expect(Math.abs(quad[0][0] - to) + Math.abs(quad[0][1]), `corner: ${quad[0]}`).toBeLessThanOrEqual(8);
      /** Rows near the top, about the picture's middle, that have red over the grey in the picture as shown. */
      const redRows = () => app.evaluate(() => {
        const p = window.__photopane.pixels({ x: 1800, y: 0, w: 400, h: 200 }), rows: number[] = [];
        for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
          const o = (y * p.width + x) * 4;
          if (p.data[o] - p.data[o + 1] > 0) { rows.push(y); break; }
        }
        return rows;
      });
      const shown = await redRows();
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      const made = await redRows();
      expect(made.length, 'rows of the line after Enter').toBeGreaterThan(5);
      expect(await app.evaluate(id => { const d = window.__photopane.pixels({ layer: id, x: 1800, y: 0, w: 400, h: 200 }).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; }, line)).toBeGreaterThan(5);
      // the preview has it too, over the same rows (its own pixels are larger: a row or two either way)
      expect(shown.length, 'rows of the line in the preview').toBeGreaterThan(0);
      expect(Math.abs(shown[0] - made[0]), `first row: shown ${shown[0]}, made ${made[0]}`).toBeLessThanOrEqual(6);
      expect(Math.abs(shown[shown.length - 1] - made[made.length - 1]), `last row: shown ${shown.at(-1)}, made ${made.at(-1)}`).toBeLessThanOrEqual(6);
    });
  }

  test('the pixels read for the preview are not kept once the transform is cancelled', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 800, height: 600, background: null });
      await pp.addLayer({ name: 'Grey', fill: 'rgb(128,128,128)' });
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(0.5);
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(300, 0));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 5 });
    await app.mouse.up();
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.transformKeptPixels())).toBeGreaterThan(0);
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    expect(await app.evaluate(() => window.__photopane.transformKeptPixels())).toBe(0);
  });
});
