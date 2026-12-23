import { test, expect, pixel, clickAt } from './helpers';
import type { Page } from '@playwright/test';

// A colour is picked from the picture's pixel seen under the pointer at any zoom. With a fractional zoom the picture is
// drawn a whole number of screen pixels wide and high, so its pixels are not exactly at the nominal zoom: near the
// edge between two of them the colour of the one next to it was taken. The Magic Wand and the Paint Bucket begin from
// that pixel, and the status bar names it. Real mouse, both axes.

type Pt = [number, number];
type RGB3 = [number, number, number];
const BLUE: RGB3 = [20, 40, 220], RED: RGB3 = [220, 20, 20], GREEN: RGB3 = [20, 170, 40];

const colors = (app: Page) => app.evaluate(() => {
  const { fg, bg } = window.__photopane.colors();
  return { fg: fg.map(Math.round), bg: bg.map(Math.round) };
});

/** The pointer's place in the picture, as the status bar tells it. */
const status = (app: Page) => app.evaluate(() => [...document.querySelectorAll('.statusbar .st-item')].map(e => e.textContent!).find(s => /^X -?\d+ +Y -?\d+$/.test(s)) ?? '');

/**
 * Where screen pixels (the device's), counted from the picture's top left corner, are in the window, and the colour
 * seen on each. `whole`: the browser tells the pointer's place in whole CSS pixels only (WebKit), so the screen pixel
 * nearest to the asked one that a CSS pixel begins in is taken.
 */
const seen = (app: Page, at: Pt[], whole = false) => app.evaluate(([at, whole]) => {
  const v = window.__photopane.app.viewport, d = v.doc!, k = v.dpr, r = v.overlay.getBoundingClientRect();
  const g = v.main.getContext('2d')!;
  const axis = (i: number, from: number, pan: number) => {
    const canvas = Math.round(from * k + 0.001), start = canvas + Math.round(pan * k);
    const css = whole ? Math.floor((start + i) / k) : (start + i) / k;
    return { css, canvas: Math.floor(css * k + 0.001) - canvas };
  };
  return (at as [number, number][]).map(([i, j]) => {
    const x = axis(i, r.left, d.panX), y = axis(j, r.top, d.panY);
    return { at: [i, j], x: x.css, y: y.css, color: [...g.getImageData(x.canvas, y.canvas, 1, 1).data] };
  });
}, [at, whole] as const);

for (const dpr of [null, 1.25, 1.5]) test.describe(dpr ? `display scaling ${dpr * 100} %` : 'the browser\'s own display', () => {
  if (dpr) test.use({ deviceScaleFactor: dpr });
  test('the Eyedropper takes the pixel seen under the pointer, up to the last one', async ({ app, browserName }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 102, height: 77, background: '#000000' });
      // every pixel unlike the ones around it
      const l = pp.app.doc!.active!, g = l.content.ctx, img = g.createImageData(102, 77);
      for (let y = 0; y < 77; y++) for (let x = 0; x < 102; x++) img.data.set([(x * 37) % 256, (y * 37) % 256, ((x + y) * 90) % 256, 255], (y * 102 + x) * 4);
      g.putImageData(img, 0, 0);
      l.content.markDirty({ x: 0, y: 0, w: 102, h: 77 }); l.touch(); pp.app.doc!.invalidate();
      await pp.setTool('eyedropper', { sample: 1, allLayers: true });
    });
    for (const percent of [223, 267, 333, 485]) {
      await app.evaluate(async z => { window.__photopane.app.viewport.setDeviceZoom(z); await window.__photopane.settle(); }, percent / 100);
      // from the first corner to the last, along both axes at once
      const n = 40, w = Math.round(1.02 * percent), h = Math.round(0.77 * percent);
      const at = Array.from({ length: n }, (_, t): Pt => [Math.round(t * (w - 1) / (n - 1)), Math.round(t * (h - 1) / (n - 1))]);
      const wrong: unknown[] = [], points = (await seen(app, at, browserName === 'webkit')).filter(p => p.color[3] === 255);
      expect(points.length).toBeGreaterThanOrEqual(n - 1);
      await app.mouse.move(points[0].x, points[0].y);
      await app.mouse.down();
      for (const p of points) {
        await app.mouse.move(p.x, p.y);
        const { fg } = await colors(app);
        if (fg.some((c, i) => Math.abs(c - p.color[i]) > 3)) wrong.push({ at: p.at, seen: p.color, picked: fg });
        // (the status bar names the same pixel)
        const [x, y] = (await status(app)).match(/-?\d+/g)!.map(Number);
        if (Math.abs((x * 37) % 256 - p.color[0]) > 3 || Math.abs((y * 37) % 256 - p.color[1]) > 3) wrong.push({ at: p.at, seen: p.color, status: [x, y] });
      }
      await app.mouse.up();
      expect.soft(wrong, `at ${percent} %`).toEqual([]);
    }
  });
});

test.describe('the Eyedropper\'s sample', () => {
  /** The foreground colour after a click on this pixel of the picture, green before it. */
  const picked = async (app: Page, x: number, y: number) => {
    await app.evaluate(async green => { await window.__photopane.setColors({ fg: green }); await window.__photopane.settle(); }, GREEN);
    await clickAt(app, x + 0.5, y + 0.5);
    return (await colors(app)).fg;
  };

  test('with Current Layer: beside a small layer, on any side of it, the colour stays; on it, it is taken', async ({ app }) => {
    await app.evaluate(async ([blue, red]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 80, background: `rgb(${blue})` });
      await pp.addLayer({ name: 'Small', x: 40, y: 30, width: 20, height: 20, fill: `rgb(${red})` });
      pp.app.viewport.setDeviceZoom(4);
    }, [BLUE, RED]);
    for (const sample of [1, 3, 5]) {
      await app.evaluate(sample => window.__photopane.setTool('eyedropper', { sample, allLayers: false }), sample);
      for (const [x, y] of [[20, 40], [80, 40], [50, 15], [50, 65], [20, 15], [80, 65]]) expect.soft(await picked(app, x, y), `${sample} px at ${x}, ${y}`).toEqual(GREEN);
      for (const [x, y] of [[50, 40], [40, 30], [59, 49]]) expect.soft(await picked(app, x, y), `${sample} px at ${x}, ${y}`).toEqual(RED);
    }
  });

  test('3 × 3 and 5 × 5 at the picture\'s edge are cut by it, the same on every side', async ({ app }) => {
    // blue, with a red line one pixel wide along each edge
    await app.evaluate(async ([blue, red]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 80, background: `rgb(${red})` });
      await pp.fillRect(undefined, { x: 1, y: 1, w: 98, h: 78 }, `rgb(${blue})`);
      pp.app.viewport.setDeviceZoom(4);
    }, [BLUE, RED]);
    const part = (red: number) => BLUE.map((b, i) => b + (RED[i] - b) * red);
    for (const allLayers of [true, false]) for (const [sample, of] of [[3, 2], [5, 3]]) {
      await app.evaluate(o => window.__photopane.setTool('eyedropper', o), { sample, allLayers });
      // (of the columns or rows left by the edge one is red)
      for (const [x, y] of [[0, 40], [99, 40], [50, 0], [50, 79]]) {
        const c = await picked(app, x, y);
        c.forEach((v, i) => expect.soft(Math.abs(v - part(1 / of)[i]), `${sample} px at ${x}, ${y}: ${c}`).toBeLessThanOrEqual(2));
      }
    }
  });
});

test.describe('the first red pixel after the blue ones, at 223 %', () => {
  test.use({ deviceScaleFactor: 1 });

  /** A blue picture 102 × 102, its last three columns and rows red: on the screen they begin at 220 pixels. */
  async function edges(app: Page) {
    await app.evaluate(async ([blue, red, green]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 102, height: 102, background: `rgb(${blue})` });
      await pp.fillRect(undefined, { x: 99, y: 0, w: 3, h: 102 }, `rgb(${red})`);
      await pp.fillRect(undefined, { x: 0, y: 99, w: 102, h: 3 }, `rgb(${red})`);
      await pp.setColors({ fg: green, bg: green });
      pp.app.viewport.setDeviceZoom(2.23);
      await pp.settle();
    }, [BLUE, RED, GREEN]);
    const at: Pt[] = [[220, 30], [219, 30], [30, 220], [30, 219], [226, 226]];
    const points = (await seen(app, at)).map((p, i) => ({ x: p.x, y: p.y, color: i % 2 ? BLUE : RED, seen: p.color }));
    for (const p of points) for (let c = 0; c < 3; c++) expect(Math.abs(p.seen[c] - p.color[c]), 'the picture on the screen').toBeLessThanOrEqual(3);
    return points;
  }

  test('the Eyedropper: the foreground colour, with Alt the background one', async ({ app }) => {
    const points = await edges(app);
    await app.evaluate(() => window.__photopane.setTool('eyedropper', { sample: 1, allLayers: true }));
    for (const p of points) {
      await app.mouse.click(p.x, p.y);
      expect.soft((await colors(app)).fg).toEqual(p.color);
    }
    await app.keyboard.down('Alt');
    for (const p of points) {
      await app.mouse.click(p.x, p.y);
      expect.soft((await colors(app)).bg).toEqual(p.color);
    }
    await app.keyboard.up('Alt');
  });

  test('Alt with the Brush', async ({ app }) => {
    const points = await edges(app);
    await app.evaluate(() => window.__photopane.setTool('brush'));
    await app.keyboard.down('Alt');
    for (const p of points) {
      await app.mouse.click(p.x, p.y);
      expect.soft((await colors(app)).fg).toEqual(p.color);
    }
    await app.keyboard.up('Alt');
  });

  test('the Magic Wand selects the area of the pixel clicked', async ({ app }) => {
    const points = await edges(app);
    await app.evaluate(() => window.__photopane.setTool('wand', { mode: 'new', tolerance: 0, contiguous: true, allLayers: false, antialias: false }));
    for (const p of points) {
      await app.evaluate(() => window.__photopane.select(null));
      await app.mouse.click(p.x, p.y);
      // (the red corner reaches along the whole picture, the blue square ends where it begins)
      const side = p.color === RED ? 102 : 99;
      expect.soft(await app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 0, y: 0, w: side, h: side });
    }
  });

  test('the Paint Bucket fills the area of the pixel clicked', async ({ app }) => {
    const points = await edges(app);
    await app.evaluate(() => window.__photopane.setTool('bucket', { opacity: 100, tolerance: 0, contiguous: true, allLayers: false, antialias: false }));
    for (const p of points) {
      await app.mouse.click(p.x, p.y);
      const after = { red: await pixel(app, 100, 50), blue: await pixel(app, 50, 50) };
      expect.soft(after).toEqual(p.color === RED ? { red: [...GREEN, 255], blue: [...BLUE, 255] } : { red: [...RED, 255], blue: [...GREEN, 255] });
      await app.evaluate(() => window.__photopane.undo());
    }
  });

  test('a click on the picture while the colour window is open', async ({ app }) => {
    const points = await edges(app);
    await app.locator('.swatch.fg').click();
    const field = app.locator('.dlg .cp input[maxlength="7"]');
    // (the window off the picture)
    const title = (await app.locator('.dlg .dlg-title').boundingBox())!;
    await app.mouse.move(title.x + 5, title.y + 5);
    await app.mouse.down();
    await app.mouse.move(title.x + 505, title.y + 5, { steps: 4 });
    await app.mouse.up();
    expect((await app.locator('.dlg').boundingBox())!.x).toBeGreaterThan(Math.max(...points.map(p => p.x)));
    for (const p of points) {
      await app.mouse.click(p.x, p.y);
      expect.soft((await field.inputValue()).replace('#', '').toLowerCase()).toBe(p.color.map(c => c.toString(16).padStart(2, '0')).join(''));
    }
  });
});
