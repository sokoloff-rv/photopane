import type { Page } from '@playwright/test';
import { test, expect, dialog, clickAt } from './helpers';
import { standIn } from './cloudstub';

/**
 * Crop past the canvas, the new area on a layer of its own, by «Extend with AI» or «Content-Aware»; then the picture is made
 * smaller, larger, or turned. Each layer is resampled by itself, and between the two there was a half transparent line, a
 * light one in a JPEG (Solo #13127). Right after the crop the picture is to the last byte what it is without the new layer.
 */
type Rect = { x: number; y: number; w: number; h: number };
/** How many History steps were made so far. */
const made = (page: Page) => page.evaluate(() => window.__photopane.app.doc!.history.made);
const idle = async (page: Page) => { await expect(page.locator('.busy')).toHaveCount(0, { timeout: 40_000 }); await page.evaluate(() => window.__photopane.settle()); };

/** A picture w × h in stripes, so that a pixel taken from elsewhere shows. */
const picture = (page: Page, w: number, h: number) => page.evaluate(async ([w, h]) => {
  const pp = window.__photopane;
  await pp.newDocument({ width: w, height: h, background: '#0f7a40' });
  const l = pp.app.doc!.layers[0], g = l.content.ctx;
  for (let x = 0; x < w; x += 7) { g.fillStyle = `hsl(${x * 13},60%,${30 + x % 40}%)`; g.fillRect(x, 0, 4, h); }
  l.content.markDirty({ x: 0, y: 0, w, h }); l.touch(); pp.app.commit('h.layerProps');
}, [w, h] as const);

/** The frame set and applied; `fill`: how the new area is made. */
async function crop(page: Page, rect: Rect, fill: 'ai' | 'content' | 'transparent', ratio = 'free') {
  await page.evaluate(async ([rect, fill, ratio]) => {
    const pp = window.__photopane;
    await pp.setTool('crop', { fill, ratio, portrait: false, deletePixels: true });
    (pp.app.tool as unknown as { rect: unknown }).rect = rect;
    pp.app.update('overlay', 'options');
  }, [rect, fill, ratio] as const);
  const n = await made(page);
  await page.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
  if (fill === 'ai') await dialog(page, 'Extend with AI').locator('.dlg-foot .btn.primary').click();
  // (the crop, and the area a service draws as a step of its own)
  await expect.poll(() => made(page), { timeout: 40_000 }).toBe(n + (fill === 'ai' ? 2 : 1));
  await idle(page);
}
/** The same crop with nothing in the new area, kept in the page to compare with, and undone. */
async function plain(page: Page, rect: Rect) {
  await crop(page, rect, 'transparent');
  await page.evaluate(async () => { const pp = window.__photopane; (window as unknown as { plain: unknown }).plain = pp.pixels(); pp.undo(); await pp.settle(); });
}
/** How many pixels that are opaque in the plain crop are not the same now, and how many of the picture are not opaque now. */
const against = (page: Page) => page.evaluate(() => {
  const now = window.__photopane.pixels(), was = (window as unknown as { plain: typeof now }).plain, a = new Uint32Array(was.data.buffer, was.data.byteOffset, was.data.length / 4), b = new Uint32Array(now.data.buffer, now.data.byteOffset, now.data.length / 4);
  let changed = 0, open = 0;
  for (let i = 0; i < b.length; i++) { if (was.data[i * 4 + 3] === 255 && a[i] !== b[i]) changed++; if (now.data[i * 4 + 3] < 255) open++; }
  return { size: [now.width - was.width, now.height - was.height], changed, open };
});
/** The least opaque pixel of the picture, but for `edge` pixels along its sides. */
const least = (page: Page, edge = 0) => page.evaluate(edge => {
  const { width: w, height: h, data } = window.__photopane.pixels();
  let min = 255;
  for (let y = edge; y < h - edge; y++) for (let x = edge; x < w - edge; x++) min = Math.min(min, data[(y * w + x) * 4 + 3]);
  return min;
}, edge);
/** Image → Image Size, the width typed. */
async function resize(page: Page, w: number) {
  await page.evaluate(() => window.__photopane.setTool('move'));
  await page.keyboard.press('Control+Alt+i');
  const win = dialog(page, 'Image Size');
  await win.locator('.form-row', { hasText: 'Width' }).locator('.num-input').fill(String(w));
  await page.keyboard.press('Tab');
  await win.locator('.dlg-foot .btn.primary').click();
  await expect(page.locator('.dlg')).toHaveCount(0);
  await page.evaluate(() => window.__photopane.settle());
  expect(await page.evaluate(() => window.__photopane.document().width)).toBe(w);
}
/**
 * The least opaque pixel this browser leaves of an opaque picture on one layer, with no join at all, once it is resized:
 * 255, or 254 where its own resampling rounds so (WebKit on Linux). No less is to be found along a join.
 */
async function opaque(page: Page) {
  let min = 255;
  for (const w of [500, 1127]) {
    await picture(page, 751, 502);
    await resize(page, w);
    min = Math.min(min, await least(page));
  }
  expect(min).toBeGreaterThanOrEqual(254);
  return min;
}
const undo = (page: Page) => page.evaluate(async () => { window.__photopane.undo(); await window.__photopane.settle(); });
const NONE = { size: [0, 0], changed: 0, open: 0 };

for (const [fill, how] of [['ai', 'Extend with AI'], ['content', 'Content-Aware']] as const) test.describe(how, () => {
  test('a photo extended on every side, then resized: no line along the join, smaller or larger', async ({ app }) => {
    const whole = await opaque(app);
    await picture(app, 600, 400);
    await standIn(app);
    const rect = { x: -76, y: -51, w: 751, h: 502 };
    await plain(app, rect);
    await crop(app, rect, fill);
    expect(await against(app)).toEqual(NONE);
    for (const w of [500, 333, 1127, 1502]) {
      await resize(app, w);
      expect(await least(app), `${w} px wide`).toBeGreaterThanOrEqual(whole);
      await undo(app);
    }
  });

  test('cropped to a size in pixels after that, or turned a little: no line either', async ({ app }) => {
    const whole = await opaque(app);
    await picture(app, 600, 400);
    await standIn(app);
    await crop(app, { x: -76, y: 0, w: 751, h: 400 }, fill);
    await crop(app, { x: 13, y: 7, w: 730, h: 383 }, 'transparent', 'px:1200x630');
    expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; })).toEqual([1200, 630]);
    expect(await least(app)).toBeGreaterThanOrEqual(whole);
    await undo(app);
    await app.evaluate(() => window.__photopane.setTool('move'));
    await app.evaluate(() => window.__photopane.run('rotArbitrary'));
    await dialog(app).locator('input').first().fill('2');
    await app.keyboard.press('Tab');
    await dialog(app).locator('.dlg-foot .btn.primary').click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.document().width)).toBeGreaterThan(751);
    // (the corners turned in are empty: a band down the middle is looked at, both joins cross it)
    expect(await app.evaluate(() => {
      const { width: w, height: h, data } = window.__photopane.pixels();
      let min = 255;
      for (let y = (h >> 1) - 60; y < (h >> 1) + 60; y++) for (let x = 40; x < w - 40; x++) min = Math.min(min, data[(y * w + x) * 4 + 3]);
      return min;
    })).toBeGreaterThanOrEqual(whole);
  });
});

test('Extend with AI: as wide as a photo of 24 MP, reduced to 1080 px: no line', async ({ app }) => {
  const whole = await opaque(app);
  await picture(app, 6000, 600);
  await standIn(app);
  await crop(app, { x: -731, y: 0, w: 7500, h: 600 }, 'ai');
  await resize(app, 1080);
  expect(await least(app)).toBeGreaterThanOrEqual(whole);
});

test('Extend with AI: a photo with a slanting edge past the canvas, which comes back: the join along it has no line either', async ({ app }) => {
  const whole = await opaque(app);
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: 'transparent' });
    await pp.addLayer({ name: 'Photo', x: -50, y: -50, width: 600, height: 400, fill: 'rgba(0,0,0,0)' });
    const l = pp.app.doc!.layers.find(l => l.name === 'Photo')!, g = l.content.ctx;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(530, 0); g.lineTo(480, 400); g.lineTo(0, 400); g.closePath(); g.fillStyle = '#c03030'; g.fill();
    l.content.markDirty({ x: 0, y: 0, w: 600, h: 400 }); l.touch(); pp.app.commit('h.layerProps');
  });
  await standIn(app);
  const rect = { x: 0, y: 0, w: 601, h: 300 };
  await plain(app, rect);
  await crop(app, rect, 'ai');
  expect(await against(app)).toEqual(NONE);
  for (const w of [401, 251]) {
    await resize(app, w);
    expect(await least(app), `${w} px wide`).toBeGreaterThanOrEqual(whole);
    await undo(app);
  }
});

test('Extend with AI: in the picture\'s soft edge and its transparent parts nothing is drawn, as before', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: 'transparent' });
    await pp.addLayer({ name: 'Photo', width: 400, height: 300, fill: 'rgb(200,60,60)' });
    const l = pp.app.doc!.layers.find(l => l.name === 'Photo')!, g = l.content.ctx;
    g.clearRect(396, 0, 4, 150); g.clearRect(396, 150, 4, 150);
    g.fillStyle = 'rgba(200,60,60,0.5)'; g.fillRect(396, 150, 4, 150);
    l.content.markDirty({ x: 0, y: 0, w: 400, h: 300 }); l.touch(); pp.app.commit('h.layerProps');
  });
  await standIn(app);
  const rect = { x: 0, y: 0, w: 500, h: 300 };
  await crop(app, rect, 'ai');
  const layer = await app.evaluate(() => {
    const pp = window.__photopane, p = pp.pixels({ layer: pp.layers().find(l => l.name === 'AI extension')!.id }), at = (x: number, y: number) => p.data[(y * p.width + x) * 4 + 3];
    return [[370, 100], [390, 100], [398, 100], [398, 200], [390, 200], [400, 200], [450, 100]].map(([x, y]) => at(x, y));
  });
  expect(layer).toEqual([0, 255, 0, 0, 255, 255, 255]);
});

test('Content-Aware: brought to a size in pixels by the same crop: no line', async ({ app }) => {
  const whole = await opaque(app);
  await picture(app, 600, 400);
  await crop(app, { x: -81, y: 0, w: 762, h: 400 }, 'content', 'px:1200x630');
  expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; })).toEqual([1200, 630]);
  expect(await least(app)).toBeGreaterThanOrEqual(whole);
});

test('Content-Aware: a photo in Multiply does not show what goes on under it', async ({ app }) => {
  await picture(app, 300, 200);
  await app.evaluate(() => { const pp = window.__photopane; pp.app.doc!.layers[0].blend = 'multiply'; pp.app.doc!.layers[0].touch(); pp.app.commit('h.layerProps'); });
  const rect = { x: -40, y: 0, w: 380, h: 200 };
  await plain(app, rect);
  await crop(app, rect, 'content');
  expect(await against(app)).toEqual(NONE);
});

test.describe('Content-Aware goes on from the opaque picture, not from what is half transparent (Solo #13143)', () => {
  /** After the crop: the least opaque pixel of the new area, and how many pixels of the old picture are not to the last byte what the plain crop makes them. */
  const area = (page: Page, inner: Rect) => page.evaluate(r => {
    const now = window.__photopane.pixels(), was = (window as unknown as { plain: typeof now }).plain, w = now.width;
    let least = 255, changed = 0;
    for (let i = 0; i < now.data.length; i += 4) {
      const x = i / 4 % w, y = Math.floor(i / 4 / w);
      if (x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h) least = Math.min(least, now.data[i + 3]);
      else if ([0, 1, 2, 3].some(c => now.data[i + c] !== was.data[i + c])) changed++;
    }
    return { least, changed };
  }, inner);
  const WHERE = [['one side', { x: 0, y: 0, w: 260, h: 150 }], ['two sides', { x: 0, y: -40, w: 260, h: 190 }]] as const;
  /** Extended by one side and by two: the new area is opaque, the picture stays as it was. */
  async function opaqueArea(page: Page) {
    for (const [sides, rect] of WHERE) {
      await plain(page, rect);
      await crop(page, rect, 'content');
      expect(await area(page, { x: 0, y: -rect.y, w: 200, h: 150 }), sides).toEqual({ least: 255, changed: 0 });
      await undo(page);
    }
  }

  for (const [where, at] of [['in the middle of the edge', [50, 40]], ['along all of the edge', [0, 150]], ['in the corner', [0, 40]]] as const) {
    test(`a sticker ${where}, its shadow falling past it`, async ({ app }) => {
      await picture(app, 200, 150);
      await app.evaluate(([y, height]) => window.__photopane.addLayer({ name: 'Sticker', x: 160, y, width: 40, height, fill: '#d02020', effects: { dropShadow: [{ enabled: true, angle: 180, distance: 8, size: 20 }] } }), at);
      await opaqueArea(app);
    });
  }

  for (const [edge, width] of [['a soft edge all round', 12], ['a half transparent line along its edge', 1]] as const) {
    test(`a photo with ${edge}`, async ({ app }) => {
      await picture(app, 200, 150);
      await app.evaluate(async n => {
        const pp = window.__photopane, l = pp.app.doc!.layers[0], g = l.content.ctx, px = g.getImageData(0, 0, 200, 150);
        for (let i = 0; i < px.data.length; i += 4) { const x = i / 4 % 200, y = Math.floor(i / 800); px.data[i + 3] = Math.min(255, 255 * (Math.min(x, y, 199 - x, 149 - y) + 0.5) / n); }
        g.putImageData(px, 0, 0);
        l.content.markDirty({ x: 0, y: 0, w: 200, h: 150 }); l.touch(); pp.app.commit('h.layerProps');
        await pp.settle();
      }, width);
      await opaqueArea(app);
    });
  }

  test('a photo at 90 % opacity, with nothing opaque in it, is still gone on from as it is', async ({ app }) => {
    await picture(app, 200, 150);
    await app.evaluate(() => { const pp = window.__photopane; pp.app.doc!.layers[0].opacity = 0.9; pp.app.doc!.layers[0].touch(); pp.app.commit('h.layerProps'); });
    await crop(app, WHERE[0][1], 'content');
    expect(Math.abs(await least(app) - 230)).toBeLessThanOrEqual(1);
  });
});

test.describe('Content-Aware goes on from what lies under a caption, not from its letters (Solo #13166)', () => {
  /** Magenta letters 40 px high from (x, y) on: no colour of the picture comes near theirs. */
  async function caption(page: Page, x: number, y: number, text = 'WORDS') {
    await page.evaluate(() => { const pp = window.__photopane; pp.app.fg = { r: 255, g: 0, b: 255 }; void pp.setTool('text', { size: 40 }); });
    await clickAt(page, x, y);
    await page.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  }
  /** A photo of 300 × 200 in greens, darker to the right, with a grain. */
  const photo = (page: Page) => page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200 });
    const l = pp.app.doc!.layers[0], px = l.content.ctx.createImageData(300, 200);
    for (let i = 0; i < 60000; i++) { const x = i % 300, y = Math.floor(i / 300), n = (x * 7 + y * 13 + (x * y) % 11) % 17; px.data.set([20 + n, 170 - x / 4 + n, 60 + y / 5 + n, 255], i * 4); }
    l.content.ctx.putImageData(px, 0, 0);
    l.content.markDirty({ x: 0, y: 0, w: 300, h: 200 }); l.touch(); pp.app.commit('h.layerProps');
    await pp.settle();
  });
  /** How many pixels of the new layer, the lowest one, are nearer the letters' colour than the photo's; and the picture's least opaque pixel. */
  const letters = (page: Page) => page.evaluate(() => {
    const pp = window.__photopane, p = pp.pixels({ layer: pp.layers()[0].id }).data, all = pp.pixels().data;
    let n = 0, least = 255;
    for (let i = 0; i < p.length; i += 4) { if (p[i + 3] && p[i] > p[i + 1]) n++; least = Math.min(least, all[i + 3]); }
    return { layer: pp.layers()[0].name, letters: n, least };
  });
  const CLEAN = { layer: 'Content-Aware Fill', letters: 0, least: 255 };
  /** The local models stood in for by one that gives back what it is shown, the area in its mean colour; `window.__shown`: how many letters' pixels it was shown. */
  const model = (page: Page, id: 'migan' | 'lama') => page.evaluate(id => {
    const pp = window.__photopane, w = window as any;
    pp.stubModels();
    w.__shown = 0; w.__runs = 0;
    pp.app.settings.ai = { ...pp.app.settings.ai, fillMethod: id };
    pp.internals.ortclient.setWorkerFactory(() => {
      const me = {
        onmessage: null as ((e: { data: unknown }) => void) | null, onerror: null,
        postMessage(req: { id: number; kind: string; inputs?: { type: string; dims: number[]; data: ArrayBuffer }[] }) {
          let outputs: unknown[] | undefined;
          if (req.inputs) {
            const { type, dims, data } = req.inputs[0], P = 512 * 512, k = type === 'uint8' ? 1 : 255;
            const out = (type === 'uint8' ? new Uint8Array(data) : new Float32Array(data)).map((v: number) => v * k);
            w.__runs++;
            for (let i = 0; i < P; i++) if (out[i] > out[P + i]) w.__shown++;
            outputs = [{ name: 'output', type, dims, data: out.buffer }];
          }
          setTimeout(() => me.onmessage?.({ data: { id: req.id, ok: true, outputs } }), 0);
        },
        terminate() {},
      };
      return me as unknown as Worker;
    });
  }, id);

  const RIGHT = { x: 0, y: 0, w: 390, h: 200 }, ROUND = { x: -50, y: -40, w: 420, h: 280 };
  for (const method of ['patch', 'migan', 'lama'] as const) {
    test(`near the edge, and past it: no letters in the new area, the photo and the caption as they were (${method})`, async ({ app }) => {
      if (method !== 'patch') await model(app, method);
      for (const [what, x] of [['near the edge', 140], ['past the edge', 210]] as const) {
        await photo(app);
        await caption(app, x, 110);
        for (const rect of [RIGHT, ROUND]) {
          await plain(app, rect);
          if (method !== 'patch') {
            // (the first time the model is asked about)
            const ok = dialog(app).locator('.dlg-foot .btn.primary');
            void ok.click({ timeout: 4000 }).catch(() => {});
          }
          await crop(app, rect, 'content');
          expect(await against(app), what).toEqual(NONE);
          expect(await letters(app), what).toEqual(CLEAN);
          await undo(app);
        }
      }
      if (method !== 'patch') expect(await app.evaluate(() => [(window as any).__shown, (window as any).__runs > 0])).toEqual([0, true]);
    });
  }

  test('in a group with the photo, with a shadow and a picture clipped to it; resized after that, no line along the join', async ({ app }) => {
    const whole = await opaque(app);
    await photo(app);
    await caption(app, 210, 110);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(undefined, { effects: { dropShadow: [{ enabled: true, distance: 6, size: 12 }] } });
      await pp.addLayer({ name: 'Red', fill: '#ff0000', clipped: true });
      const d = pp.app.doc!;
      d.picked = new Set(d.layers.map(l => l.id));
      await pp.run('groupLayers');
    });
    expect(await app.evaluate(() => window.__photopane.layers().map(l => [l.depth, l.kind, l.clipped]))).toEqual([[0, 'group', false], [1, 'raster', false], [1, 'text', false], [1, 'raster', true]]);
    await plain(app, ROUND);
    await crop(app, ROUND, 'content');
    expect(await against(app)).toEqual(NONE);
    expect(await letters(app)).toEqual(CLEAN);
    for (const w of [300, 633]) {
      await resize(app, w);
      expect(await least(app), `${w} px wide`).toBeGreaterThanOrEqual(whole);
      await undo(app);
    }
  });

  test('any other layer that is seen is gone on from, clipped to one below or not; a hidden one is not (as Learn says)', async ({ app }) => {
    for (const clipped of [false, true]) {
      await photo(app);
      await app.evaluate(clipped => window.__photopane.addLayer({ name: 'Block', x: 260, y: 50, width: 40, height: 100, fill: '#ff00ff', clipped }), clipped);
      await crop(app, RIGHT, 'content');
      expect((await letters(app)).letters).toBeGreaterThan(1000);
      await undo(app);
      await app.evaluate(() => window.__photopane.setLayer(window.__photopane.layers().find(l => l.name === 'Block')!.id, { visible: false }));
      await crop(app, RIGHT, 'content');
      expect(await letters(app)).toEqual(CLEAN);
    }
  });

  test('a hidden caption changes nothing; a picture of nothing but type goes on as it is', async ({ app }) => {
    await photo(app);
    await crop(app, RIGHT, 'content');
    const bare = await app.evaluate(() => { const pp = window.__photopane; const p = pp.pixels().data; (window as any).bare = p; return p.length; });
    await undo(app);
    await caption(app, 140, 110);
    await app.evaluate(() => window.__photopane.setLayer(undefined, { visible: false }));
    await crop(app, RIGHT, 'content');
    expect(await app.evaluate(() => { const p = window.__photopane.pixels().data, b = (window as any).bare as Uint8ClampedArray; let n = 0; for (let i = 0; i < b.length; i++) if (p[i] !== b[i]) n++; return [p.length, n]; })).toEqual([bare, 0]);

    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 60, background: null }));
    await caption(app, 2, 45, '\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588\u2588');
    await crop(app, { x: 0, y: 0, w: 230, h: 60 }, 'content');
    expect((await letters(app)).letters).toBeGreaterThan(0);
  });
});
