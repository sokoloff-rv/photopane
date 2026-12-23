import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// Free Transform, Perspective on a large picture: once the handle is let go, the preview is as sharp as while it was
// dragged and as the result of Enter, at 100 % and zoomed in. (It was the transform worked out at a reduced size,
// about half a million pixels, and stretched over the picture: on a 12-megapixel photo some five times coarser on
// each side, blurred and blocky until Enter.) Thin details squeezed by the perspective stay where Enter keeps them,
// and single arrow-key steps stay quick. Real mouse and keys; the screen and the picture are read through the test
// access.

const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const row = (app: Page, n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });

/** A 4000 × 3000 picture like a photo: soft gradients and blurred patches, with thin light and dark lines over them. */
async function photo(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    const W = 4000, H = 3000;
    await pp.newDocument({ width: W, height: H, background: null });
    const L = await pp.addLayer({ name: 'Photo', fill: 'rgb(128,128,128)' });
    const l = pp.app.doc!.find(L.id)!, g = l.content.ctx;
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#5d8fd6'); sky.addColorStop(0.55, '#e9d8b4'); sky.addColorStop(1, '#4b6b3a');
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 30; i++) {
      const x = (i * 997) % W, y = (i * 613) % H, r = 120 + (i * 37) % 200, c = g.createRadialGradient(x, y, 0, x, y, r);
      c.addColorStop(0, `hsla(${(i * 47) % 360},55%,50%,0.8)`); c.addColorStop(1, `hsla(${(i * 47) % 360},55%,50%,0)`);
      g.fillStyle = c; g.fillRect(x - r, y - r, 2 * r, 2 * r);
    }
    g.fillStyle = '#fff';
    for (let x = 5; x < W; x += 23) g.fillRect(x, 0, 1, H);
    g.fillStyle = '#111';
    for (let y = 7; y < H; y += 9) g.fillRect(0, y, W, 1);
    for (let x = 11; x < W; x += 41) g.fillRect(x, 0, 2, H);
    l.content.markDirtyDoc({ x: 0, y: 0, w: W, h: H }); l.touch();
    pp.app.commit('cmd.fill');
    await pp.run('snap');
    await pp.setTool('move');
    await pp.settle();
  });
}

/** The view at `zoom`, the picture's top left corner near the view's top left corner. */
const viewAt = (app: Page, zoom: number) => app.evaluate(async z => {
  const pp = window.__photopane, v = pp.app.viewport;
  v.setZoom(z);
  v.centerOn({ x: v.w / (2 * z) - 30 / z, y: v.h / (2 * z) - 30 / z });
  pp.app.update('view');
  await pp.settle();
}, zoom);

/** What the screen shows, once it shows the full picture (not the quick preview of a change under way). */
async function screenNow(app: Page, full = true) {
  // (what was asked for just now is drawn first: until then the screen is the one before, and says it is ready)
  if (full) await settle(app);
  if (full) await expect.poll(() => app.evaluate(() => window.__photopane.screenPixels().live), { timeout: 10_000 }).toBe(false);
  return app.evaluate(() => {
    const p = window.__photopane.screenPixels();
    // sharpness: the mean difference in brightness between neighbouring pixels
    const d = p.data, w = p.width, h = p.height, L = (i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let s = 0, n = 0;
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const i = (y * w + x) * 4; s += Math.abs(L(i) - L(i + 4)) + Math.abs(L(i) - L(i + 4 * w)); n++; }
    (window as unknown as { shots: Uint8ClampedArray[] }).shots ??= [];
    const shots = (window as unknown as { shots: Uint8ClampedArray[] }).shots;
    shots.push(d.slice());
    return { sharp: s / n, live: p.live, index: shots.length - 1 };
  });
}
/** The mean difference over all channels between two screens kept by screenNow. */
const screenDiff = (app: Page, a: number, b: number) => app.evaluate(([a, b]) => {
  const s = (window as unknown as { shots: Uint8ClampedArray[] }).shots, x = s[a], y = s[b];
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
  return sum / x.length;
}, [a, b] as const);

test.describe('Free Transform: the preview once a Perspective handle is let go', () => {
  test.describe.configure({ timeout: 120_000 });

  for (const zoom of [1, 3]) {
    test(`on a large picture at ${zoom * 100} %: as sharp once let go as while dragged, and as after Enter`, async ({ app }) => {
      await photo(app);
      await app.keyboard.press('Control+t');
      await expect.poll(() => toolId(app)).toBe('transform');
      await settle(app);
      await app.locator('.optionsbar button[data-mode="perspective"]').click();
      await viewAt(app, zoom);
      // the top left corner dragged 240 picture pixels to the right (the top side 480 px narrower), and held
      const a = await app.evaluate(() => window.__photopane.toScreen(0, 0));
      await app.mouse.move(a.x, a.y);
      await app.mouse.down();
      for (let i = 1; i <= 8; i++) await app.mouse.move(a.x + 240 * zoom * i / 8, a.y);
      await settle(app);
      const held = await screenNow(app, false);
      expect(held.live, 'the quick preview while the handle is held').toBe(true);
      await app.mouse.up();
      const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
      expect(Math.abs(quad[0][0] - 240) + Math.abs(quad[1][0] - 3760), `the top corners: ${quad[0]}, ${quad[1]}`).toBeLessThanOrEqual(2);
      const shown = await screenNow(app);
      // as sharp as while dragged (it was about a third of it at 100 %, four fifths at 300 %), and the same picture
      expect(shown.sharp / held.sharp, `sharpness let go ${shown.sharp.toFixed(2)}, while dragged ${held.sharp.toFixed(2)}`).toBeGreaterThan(0.97);
      expect(shown.sharp / held.sharp).toBeLessThan(1.03);
      expect(await screenDiff(app, held.index, shown.index), 'the screen let go against while dragged').toBeLessThan(5);
      // and as Enter makes it
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      const made = await screenNow(app);
      expect(shown.sharp / made.sharp, `sharpness of the preview ${shown.sharp.toFixed(2)}, after Enter ${made.sharp.toFixed(2)}`).toBeGreaterThan(0.95);
      expect(shown.sharp / made.sharp).toBeLessThan(1.05);
      expect(await screenDiff(app, shown.index, made.index), 'the screen before and after Enter').toBeLessThan(6);
    });
  }

  // (a red line 1 × 7 px on a layer of its own, squeezed some eight times near the narrow top: the preview, worked out
  // at a reduced size, showed nothing of it where Enter keeps four faint pixels)
  test('a thin line squeezed by the perspective shows where Enter keeps it, about as strong', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 4000, height: 3000, background: null });
      await pp.addLayer({ name: 'Grey', fill: 'rgb(128,128,128)' });
      const l = await pp.addLayer({ name: 'Line' });
      await pp.fillRect(l.id, { x: 1000, y: 100, w: 1, h: 7 }, 'rgb(255,0,0)');
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(0.25);
      await pp.select(null);
      await pp.settle();
    });
    await row(app, 'Grey').click();
    await row(app, 'Line').click({ modifiers: ['ControlOrMeta'] });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(1750, 0));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 10 });
    await app.mouse.up();
    await screenNow(app);
    const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
    expect(Math.abs(quad[0][0] - 1750) + Math.abs(quad[0][1]), `corner: ${quad[0]}`).toBeLessThanOrEqual(8);
    /** The red over the grey near where the line lands: its sum, how many pixels, and its middle. */
    const red = () => app.evaluate(() => {
      const p = window.__photopane.pixels({ x: 1840, y: 0, w: 60, h: 40 });
      let sum = 0, n = 0, sx = 0, sy = 0;
      for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
        const o = (y * p.width + x) * 4, r = p.data[o] - p.data[o + 1];
        if (r > 2) { sum += r; n++; sx += x * r; sy += y * r; }
      }
      return { sum, n, x: 1840 + sx / sum, y: sy / sum };
    });
    const shown = await red();
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    const made = await red();
    expect(made.n, 'pixels of the line after Enter').toBeGreaterThan(0);
    expect(shown.n, 'pixels of the line in the preview').toBeGreaterThan(0);
    expect(Math.abs(shown.x - made.x), `middle across: shown ${shown.x}, made ${made.x}`).toBeLessThanOrEqual(1.5);
    expect(Math.abs(shown.y - made.y), `middle down: shown ${shown.y}, made ${made.y}`).toBeLessThanOrEqual(1.5);
    expect(shown.sum / made.sum, `red in all: shown ${shown.sum}, made ${made.sum}`).toBeGreaterThan(0.5);
    expect(shown.sum / made.sum).toBeLessThan(2);
  });

  // (where the tiles would be more than they may, by the line where the perspective turns over, the preview is worked
  // out as Enter works it out; the tiles and those parts meet without a seam)
  for (const cells of [undefined, 1]) {
    test(`the preview ${cells === undefined ? 'drawn in tiles' : 'worked out exactly'}: opaque without seams, as Enter makes it`, async ({ app }) => {
      await app.evaluate(async cells => {
        const pp = window.__photopane;
        pp.meshCells(cells);
        await pp.newDocument({ width: 800, height: 600, background: null });
        const L = await pp.addLayer({ name: 'Lines', fill: 'rgb(200,200,200)' });
        const l = pp.app.doc!.find(L.id)!, g = l.content.ctx;
        g.fillStyle = '#222';
        for (let x = 3; x < 800; x += 13) g.fillRect(x, 0, 1, 600);
        for (let y = 5; y < 600; y += 11) g.fillRect(0, y, 800, 1);
        l.content.markDirtyDoc({ x: 0, y: 0, w: 800, h: 600 }); l.touch();
        pp.app.commit('cmd.fill');
        await pp.run('snap');
        await pp.setTool('move');
        // (at 100 %, all of it in view: what is worked out exactly is worked out at the picture's own size)
        pp.app.viewport.setZoom(1);
        pp.app.viewport.centerOn({ x: 400, y: 300 });
        await pp.settle();
      }, cells);
      await app.keyboard.press('Control+t');
      await expect.poll(() => toolId(app)).toBe('transform');
      await settle(app);
      await app.locator('.optionsbar button[data-mode="perspective"]').click();
      const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(330, 0));
      await app.mouse.move(a.x, a.y);
      await app.mouse.down();
      await app.mouse.move(b.x, b.y, { steps: 8 });
      await app.mouse.up();
      await screenNow(app);
      const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
      expect(Math.abs(quad[0][0] - 330) + Math.abs(quad[1][0] - 470), `the top corners: ${quad[0]}, ${quad[1]}`).toBeLessThanOrEqual(2);
      const tiles = (await app.evaluate(() => window.__photopane.transform()!)).tiles!;
      if (cells === 1) expect(tiles.ok).toBe(0); else expect(tiles.exact.length).toBe(0);
      /** The picture as shown: kept, and how many pixels well inside the box (the trapezoid shrunk by 4 px) are not opaque. */
      const look = (key: string) => app.evaluate(key => {
        const p = window.__photopane.pixels();
        (window as unknown as Record<string, Uint8ClampedArray>)[key] = p.data.slice();
        let holes = 0;
        for (let y = 4; y < 596; y++) {
          // the sides run from (330, 0) to (0, 600) and from (470, 0) to (800, 600)
          const left = 330 - 330 * y / 600 + 4, right = 470 + 330 * y / 600 - 4;
          for (let x = Math.ceil(left); x <= Math.floor(right); x++) if (p.data[(y * p.width + x) * 4 + 3] < 255) holes++;
        }
        return holes;
      }, key);
      expect(await look('shown'), 'pixels not opaque inside the box in the preview').toBe(0);
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      expect(await look('made'), 'pixels not opaque inside the box after Enter').toBe(0);
      const diff = await app.evaluate(() => {
        const w = window as unknown as Record<string, Uint8ClampedArray>, a = w.shown, b = w.made;
        let sum = 0, max = 0;
        for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; if (d > max) max = d; }
        return { mean: sum / a.length, max };
      });
      // (worked out exactly: the same pixels; in tiles: within a quarter of a pixel of where Enter puts each)
      if (cells === 1) expect(diff.max, 'the preview against Enter, largest difference').toBeLessThanOrEqual(2);
      expect(diff.mean, 'the preview against Enter, mean difference').toBeLessThan(cells === 1 ? 0.1 : 6);
    });
  }

  // (a part of the picture drawn in tiles and a part worked out exactly, side by side inside it: no step between them)
  test('tiles and parts worked out exactly side by side inside the picture: both as Enter makes them, no step between', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.meshCells(300);
      await pp.newDocument({ width: 800, height: 600, background: null });
      const L = await pp.addLayer({ name: 'Smooth' });
      const l = pp.app.doc!.find(L.id)!, g = l.content.ctx;
      const grad = g.createLinearGradient(0, 0, 800, 600);
      grad.addColorStop(0, 'rgb(20,60,200)'); grad.addColorStop(0.5, 'rgb(230,200,40)'); grad.addColorStop(1, 'rgb(200,30,60)');
      g.fillStyle = grad; g.fillRect(0, 0, 800, 600);
      l.content.markDirtyDoc({ x: 0, y: 0, w: 800, h: 600 }); l.touch();
      pp.app.commit('cmd.fill');
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      pp.app.viewport.centerOn({ x: 400, y: 300 });
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(300, 0));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 8 });
    await app.mouse.up();
    await screenNow(app);
    const tiles = (await app.evaluate(() => window.__photopane.transform()!)).tiles!;
    // pixels side by side across the edge of a part worked out exactly, well inside the box (its sides from (300, 0)
    // to (0, 600) and from (500, 0) to (800, 600)): one drawn exactly, the other by a tile
    const inside = (x: number, y: number) => y > 4 && y < 596 && x > 300 - 300 * y / 600 + 4 && x < 500 + 300 * y / 600 - 4;
    const exactAt = (x: number, y: number) => tiles.exact.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
    const pairs: [number, number, number, number][] = [];
    for (const r of tiles.exact) for (const [x, y, x2, y2] of [[r.x + r.w - 1, r.y + (r.h >> 1), r.x + r.w, r.y + (r.h >> 1)], [r.x + (r.w >> 1), r.y + r.h - 1, r.x + (r.w >> 1), r.y + r.h]]) {
      if (inside(x, y) && inside(x2, y2) && !exactAt(x2, y2)) pairs.push([x, y, x2, y2]);
    }
    expect(tiles.ok, 'tiles drawn').toBeGreaterThan(0);
    expect(pairs.length, `edges between the two inside the box (${tiles.exact.length} parts worked out exactly)`).toBeGreaterThan(0);
    const read = () => app.evaluate(pairs => pairs.map(([x, y, x2, y2]) => [window.__photopane.pixel(x, y), window.__photopane.pixel(x2, y2)]), pairs);
    const shown = await read();
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    const made = await read();
    shown.forEach(([e, t], i) => {
      const [me, mt] = made[i];
      for (let c = 0; c < 4; c++) {
        expect(Math.abs(e[c] - me[c]), `worked out exactly at ${pairs[i].slice(0, 2)}: ${e} against ${me}`).toBeLessThanOrEqual(2);
        // (a tile may be up to a pixel off where it is not fine enough: some levels of the gradient)
        expect(Math.abs(t[c] - mt[c]), `in a tile at ${pairs[i].slice(2)}: ${t} against ${mt}`).toBeLessThanOrEqual(8);
        expect(Math.abs((e[c] - t[c]) - (me[c] - mt[c])), `the step across at ${pairs[i]}`).toBeLessThanOrEqual(8);
      }
    });
  });

  // (rows of 1 px, black and white, squeezed less and less down the picture: where a pixel takes in more than 1.5 rows
  // the tiles were drawn from a copy reduced twice down, flat grey, right beside tiles striped from the picture itself,
  // a step; now the two are mixed by how far between, and the stripes fade out gradually)
  test('rows of 1 px squeezed less and less: no step where the preview turns to a reduced copy', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 4000, height: 3000, background: null });
      const L = await pp.addLayer({ name: 'Rows', fill: 'rgb(255,255,255)' });
      const l = pp.app.doc!.find(L.id)!, g = l.content.ctx;
      g.fillStyle = '#000';
      for (let y = 0; y < 3000; y += 2) g.fillRect(0, y, 4000, 1);
      l.content.markDirtyDoc({ x: 0, y: 0, w: 4000, h: 3000 }); l.touch();
      pp.app.commit('cmd.fill');
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(0.25);
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(1000, 0));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 10 });
    await app.mouse.up();
    const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
    expect(Math.abs(quad[0][0] - 1000) + Math.abs(quad[1][0] - 3000), `the top corners: ${quad[0]}, ${quad[1]}`).toBeLessThanOrEqual(4);
    // looked at at 100 %
    await app.evaluate(async () => { const pp = window.__photopane, v = pp.app.viewport; v.setZoom(1); v.centerOn({ x: 2000, y: 400 }); pp.app.update('view'); await pp.settle(); });
    await screenNow(app);
    // the stripes' contrast in bands of 8 rows, down the columns 1900–2100 from row 100 to 700: from one band to the
    // next it changes by a little only
    const contrast = () => app.evaluate(() => {
      const p = window.__photopane.pixels({ x: 1900, y: 100, w: 200, h: 600 }), W = 200, c: number[] = [];
      for (let y0 = 0; y0 + 8 <= 600; y0 += 8) {
        let s = 0;
        for (let x = 0; x < W; x++) for (let y = y0; y < y0 + 7; y++) s += Math.abs(p.data[(y * W + x) * 4] - p.data[((y + 1) * W + x) * 4]);
        c.push(s / (W * 7));
      }
      return c;
    });
    const bands = await contrast();
    let jump = 0, at = 0;
    for (let i = 1; i < bands.length; i++) if (Math.abs(bands[i] - bands[i - 1]) > jump) { jump = Math.abs(bands[i] - bands[i - 1]); at = 100 + 8 * i; }
    // (the stripes beat with the pixels, as after Enter: some change; the step was from flat grey to full stripes)
    expect(jump, `the largest change of contrast between bands, at row ${at}: ${bands.map(Math.round).join(' ')}`).toBeLessThan(70);
    // and the stripes are there where Enter keeps them (rows 500–700): not turned flat grey (which has no step either)
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    const made = await contrast();
    const mean = (c: number[]) => c.reduce((s, v) => s + v, 0) / c.length, shown = mean(bands.slice(50)), kept = mean(made.slice(50));
    expect(kept, `Enter's stripes in rows 500–700: ${made.slice(50).map(Math.round).join(' ')}`).toBeGreaterThan(20);
    expect(shown / kept, `the preview's stripes there, ${shown.toFixed(1)}, against Enter's, ${kept.toFixed(1)}`).toBeGreaterThan(0.5);
  });

  // (a corner pushed far in with Distort: while the handle was held, tiles beyond the most a frame takes were drawn by a
  // plain transform far from the mapping there, and showed another part of the picture: blue where Enter makes red)
  test.describe('on a large screen', () => {
    test.use({ viewport: { width: 3800, height: 2200 }, deviceScaleFactor: 1 });
    test('a corner pushed far in, held: the preview shows no part of the picture that is not there after Enter', async ({ app }) => {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 4000, height: 3000, background: null });
        const L = await pp.addLayer({ name: 'RedBlue', fill: 'rgb(220,30,30)' });
        await pp.fillRect(L.id, { x: 0, y: 1500, w: 4000, h: 1500 }, 'rgb(30,30,220)');
        await pp.run('snap');
        await pp.setTool('move');
        const v = pp.app.viewport, d = pp.app.doc!;
        v.setZoom(1); d.panX = 0; d.panY = 0; pp.app.update('view');
        await pp.settle();
      });
      await app.keyboard.press('Control+t');
      await expect.poll(() => toolId(app)).toBe('transform');
      await settle(app);
      await app.locator('.optionsbar button[data-mode="distort"]').click();
      await app.evaluate(async () => { const pp = window.__photopane, d = pp.app.doc!; d.panX = 0; d.panY = 0; pp.app.update('view'); await pp.settle(); });
      const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(2000, 1550));
      await app.mouse.move(a.x + 1, a.y + 1);
      await app.mouse.down();
      await app.mouse.move(b.x, b.y, { steps: 10 });
      await settle(app);
      const held = await app.evaluate(() => { const p = window.__photopane.screenPixels(); (window as unknown as { held: Uint8ClampedArray }).held = p.data.slice(); return p.live; });
      expect(held, 'the quick preview while the handle is held').toBe(true);
      await app.mouse.up();
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await screenNow(app);
      // pixels red in the one and blue in the other, away (8 px) from where red meets blue after Enter: none; nor any that
      // show nothing while held, though both colours are there after Enter
      const { wrong, missing, red, blue } = await app.evaluate(() => {
        const p = window.__photopane.screenPixels(), a = (window as unknown as { held: Uint8ClampedArray }).held, b = p.data, w = p.width, h = p.height;
        const kind = (d: Uint8ClampedArray, o: number) => (d[o + 3] < 200 ? 0 : d[o] > d[o + 2] + 100 ? 1 : d[o + 2] > d[o] + 100 ? 2 : 0);
        let wrong = 0, missing = 0;
        const all = [0, 0, 0];
        for (let y = 12; y < h - 12; y++) for (let x = 12; x < w - 12; x++) {
          const o = (y * w + x) * 4, kb = kind(b, o), ka = kind(a, o);
          all[kb]++;
          if (!kb || ka === kb) continue;
          let edge = false;
          for (const [dx, dy] of [[-8, 0], [8, 0], [0, -8], [0, 8], [-8, -8], [8, 8], [-8, 8], [8, -8]]) if (kind(b, ((y + dy) * w + x + dx) * 4) !== kb) edge = true;
          if (!edge) { if (ka) wrong++; else missing++; }
        }
        return { wrong, missing, red: all[1], blue: all[2] };
      });
      expect(Math.min(red, blue), 'pixels of each colour after Enter').toBeGreaterThan(100_000);
      expect(wrong, 'pixels of the other colour in the preview held').toBe(0);
      expect(missing, 'pixels of the picture not there in the preview held').toBe(0);
    });
  });

  // (the parts worked out exactly once let go were counted by their own pixels, but each square's box was worked out
  // whole, the gaps between them too: far more than the most pixels. The most is made small here, 20000, so that a
  // window of the tests' size shows it)
  test('a corner pushed in on a large picture, let go: what is worked out exactly stays within the most pixels, gaps and all', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.exactPixels(20_000);
      await pp.newDocument({ width: 6000, height: 4000, background: null });
      await pp.addLayer({ name: 'Grey', fill: 'rgb(128,128,128)' });
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(0.15);
      pp.app.viewport.centerOn({ x: 3000, y: 2000 });
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="distort"]').click();
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 0)), b = await app.evaluate(() => window.__photopane.toScreen(1800, 2720));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 10 });
    await app.mouse.up();
    await app.evaluate(async () => { const pp = window.__photopane, v = pp.app.viewport; v.setZoom(1); v.centerOn({ x: 1800, y: 2720 }); pp.app.update('view'); await pp.settle(); });
    await screenNow(app);
    const t = (await app.evaluate(() => window.__photopane.transform()!)).tiles!;
    // (the parts' own pixels, under the most; the boxes around them by squares of 128 px, over it)
    const counted = t.exact.reduce((n, r) => n + r.w * r.h, 0), by = new Map<string, { x: number; y: number; w: number; h: number }>();
    for (const r of t.exact) {
      const k = `${Math.floor(r.x / 128)},${Math.floor(r.y / 128)}`, b = by.get(k);
      if (!b) { by.set(k, { ...r }); continue; }
      const x = Math.min(b.x, r.x), y = Math.min(b.y, r.y);
      b.w = Math.max(b.x + b.w, r.x + r.w) - x; b.h = Math.max(b.y + b.h, r.y + r.h) - y; b.x = x; b.y = y;
    }
    const boxes = [...by.values()].reduce((n, b) => n + b.w * b.h, 0);
    expect(counted, 'the parts\' own pixels').toBeLessThan(20_000);
    expect(boxes, 'the boxes around them').toBeGreaterThan(20_000);
    expect(t.warped, 'pixels worked out exactly').toBeLessThanOrEqual(20_000);
    expect(t.warped).toBeGreaterThan(0);
  });

  // (a frame crossed so that its fold runs along the layer's right side, just out of view: what is drawn there exactly was
  // left out until it came into view, and the shadow it casts into view was cut)
  test('a shadow cast into view by the fold of a crossed frame out of view: the preview shows all of it, as after Enter', async ({ app }) => {
    const id = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 2048, height: 1280, background: null });
      const l = await pp.addLayer({ name: 'Square', x: 128, y: 128, width: 1024, height: 1024, fill: 'rgb(40,90,200)' });
      await pp.setLayer(l.id, { effects: { dropShadow: [{ enabled: true, color: { r: 0, g: 0, b: 0 }, angle: 180, distance: 128, size: 0, spread: 0, opacity: 1 }] } });
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(0.5);
      await pp.settle();
      return l.id;
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(128, 128), window.__photopane.toScreen(128, 1152)]);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 8 });
    await app.mouse.up();
    expect((await app.evaluate(() => window.__photopane.transform()!)).quad).toEqual([[128, 1152], [1152, 128], [1152, 1152], [128, 128]]);
    // zoomed in, the view beginning past the layer (its right side is at 1152, the shadow's at 1280); one step down
    await app.evaluate(async () => {
      const pp = window.__photopane, v = pp.app.viewport, d = pp.app.doc!;
      v.setZoom(2); d.panX = -1180 * d.zoom; d.panY = v.h / 2 - 640 * d.zoom;
      pp.app.update('view');
      await pp.settle();
    });
    await app.keyboard.press('ArrowDown');
    await screenNow(app);
    /** How much of the strip of the shadow in view is solid, of 100 × 200 pixels. */
    const strip = (layer?: number) => app.evaluate(layer => { const d = window.__photopane.pixels({ x: 1180, y: 541, w: 100, h: 200, layer }).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 200) n++; return n; }, layer);
    const shown = await strip();
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await screenNow(app);
    const made = await strip();
    expect(await strip(id), 'the layer itself is out of view').toBe(0);
    expect(made, 'the shadow after Enter').toBeGreaterThan(5000);
    expect(Math.abs(shown - made), `solid pixels of the shadow: ${shown} in the preview, ${made} after Enter`).toBeLessThanOrEqual(made / 100);
  });

  // (the screen's preview of the part in view started at document row 64, on the line where the perspective turns
  // over: the mapping's constant term was 0, divided by, and the layer vanished while its handle was held)
  test('the preview starting on the line where the perspective turns over: the layer stays while its handle is held', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1024, height: 1600, background: null });
      await pp.addLayer({ name: 'Band', x: 0, y: 320, width: 1024, height: 256, fill: 'rgb(220,40,40)' });
      await pp.run('snap');
      await pp.setTool('move');
      const v = pp.app.viewport, d = pp.app.doc!;
      v.setZoom(1);
      d.panX = 20; d.panY = -65;
      pp.app.update('view');
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await app.evaluate(async () => { const pp = window.__photopane, d = pp.app.doc!; d.panX = 20; d.panY = -65; pp.app.update('view'); await pp.settle(); });
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 320)), b = await app.evaluate(() => window.__photopane.toScreen(256, 320));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 8 });
    await settle(app);
    const quad = (await app.evaluate(() => window.__photopane.transform()!)).quad;
    expect(Math.abs(quad[0][0] - 256) + Math.abs(quad[1][0] - 768), `the top corners: ${quad[0]}, ${quad[1]}`).toBeLessThanOrEqual(2);
    // the middle of the band, as the screen shows it while held: red
    const shown = await app.evaluate(() => {
      const p = window.__photopane.screenPixels(), v = window.__photopane.app.viewport, s = v.toScreen(512, 448), k = v.dpr;
      const o = (Math.round(s.y * k) * p.width + Math.round(s.x * k)) * 4;
      return { live: p.live, rgba: [...p.data.slice(o, o + 4)] };
    });
    await app.mouse.up();
    expect(shown.live, 'the quick preview while the handle is held').toBe(true);
    expect(shown.rgba[0], `the band's middle on the screen: ${shown.rgba}`).toBeGreaterThan(180);
    expect(shown.rgba[1]).toBeLessThan(90);
  });

  test('single arrow-key steps after letting go: each drawn sharp at once, in reasonable time', async ({ app }) => {
    await photo(app);
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await viewAt(app, 1);
    const a = await app.evaluate(() => window.__photopane.toScreen(0, 0));
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(a.x + 240, a.y, { steps: 8 });
    await app.mouse.up();
    const first = await screenNow(app);
    await app.evaluate(() => {
      const v = window.__photopane.app.viewport, w = window as unknown as { renders: number[] }, r0 = v.render.bind(v);
      w.renders = [];
      v.render = () => { const t = performance.now(); r0(); w.renders.push(performance.now() - t); };
    });
    const x0 = (await app.evaluate(() => window.__photopane.transform()!)).quad[0][0];
    for (let i = 1; i <= 3; i++) {
      await app.keyboard.press(i % 2 ? 'ArrowRight' : 'ArrowLeft');
      const now = await screenNow(app);
      expect((await app.evaluate(() => window.__photopane.transform()!)).quad[0][0]).toBe(x0 + (i % 2));
      expect(now.sharp / first.sharp, `step ${i}: sharpness ${now.sharp.toFixed(2)} of ${first.sharp.toFixed(2)}`).toBeGreaterThan(0.97);
    }
    // (a step draws the 12-megapixel picture again: well under a second even on a busy machine without a video card)
    const renders = await app.evaluate(() => (window as unknown as { renders: number[] }).renders);
    expect(renders.length).toBeGreaterThan(0);
    expect(Math.max(...renders), `the longest redraw: ${Math.max(...renders).toFixed(0)} ms`).toBeLessThan(1500);
  });
});
