import type { Page } from '@playwright/test';
import { test, expect, dialog } from './helpers';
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
