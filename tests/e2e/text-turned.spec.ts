import { test, expect, clickAt } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Type turned and squeezed with Free Transform: the size field says how large its letters are now, and opened again from
 * a PSD it is found by all of its letters and stays in its place.
 */
const field = (page: Page, label: string) => page.locator('.optionsbar .num-field', { has: page.locator('.num-label', { hasText: label }) }).locator('input.num-input').first();

/** The type layer: how many layers there are, whether it is still shown as the file has it, its pixels' box (the ink alone) and its size. */
const words = (page: Page) => page.evaluate(() => {
  const d = window.__photopane.app.doc!, l = d.layers.find(l => l.kind === 'text')!, c = l.content;
  const p = c.canvas.getContext('2d')!.getImageData(0, 0, c.w, c.h).data;
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
  for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (p[(y * c.w + x) * 4 + 3] > 100) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { layers: d.layers.length, asInFile: !!l.text!.psdPixels, ink: [x0 + c.x, y0 + c.y, x1 + c.x, y1 + c.y], size: l.text!.size };
});

/** «PERSONAL WORDS» of 100 px, turned by -10° and made 60 % as wide and 70 % as high. */
async function turnedWords(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 1000, height: 500, background: '#ffffff' });
    await pp.setTool('text', { font: 'Arial', size: 100 });
    pp.app.viewport.setZoom(0.8);
    await pp.settle();
  });
  await clickAt(app, 60, 300);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await app.keyboard.type('PERSONAL WORDS');
  await app.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  await app.evaluate(async () => { const pp = window.__photopane; await pp.run('freeTransform'); await pp.settle(); });
  // (each side by itself: Free Transform starts with the proportions kept)
  const link = app.getByRole('button', { name: 'Keep proportions' });
  if (await link.getAttribute('aria-pressed') === 'true') await link.click();
  await field(app, 'W').fill('60'); await field(app, 'W').press('Tab');
  await field(app, 'H').fill('70'); await field(app, 'H').press('Tab');
  await field(app, 'Angle').fill('-10'); await field(app, 'Angle').press('Enter');
  await app.evaluate(() => window.__photopane.settle());
  if (await app.evaluate(() => window.__photopane.transform()?.active)) await app.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(() => !!window.__photopane.transform()?.active)).toBe(false);
}

/** Saved to a PSD and opened again, the type layer chosen, the Type tool in hand. */
const reopen = (app: Page) => app.evaluate(async () => {
  const pp = window.__photopane;
  await pp.openFile(await pp.exportBytes('psd'), 'again.psd');
  pp.app.viewport.setZoom(0.8);
  await pp.setTool('text');
  await pp.setActiveLayer(pp.app.doc!.layers.find(l => l.kind === 'text')!.id);
  await pp.settle();
});

test('type made smaller with Free Transform: the size field shows the size its letters have, turned and stretched too', async ({ app }) => {
  await turnedWords(app);
  expect((await words(app)).size).toBeCloseTo(70, 1);
  // (what is left to the matrix: the turn, and the width to the height, 60 : 70)
  const m = await app.evaluate(() => window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!.tf!.m);
  expect([Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]), Math.atan2(m[1], m[0]) * 180 / Math.PI].map(v => +v.toFixed(2))).toEqual([0.86, 1, -10]);
  await app.evaluate(async () => { const pp = window.__photopane; await pp.setTool('text'); await pp.settle(); });
  await expect(field(app, 'Size')).toHaveValue(/^70(\.0)?$/);
  // the size set anew is the letters' size: twice as large, they are twice as high
  const before = await words(app);
  await field(app, 'Size').fill('140'); await field(app, 'Size').press('Enter');
  await expect.poll(async () => (await words(app)).size).toBe(140);
  const after = await words(app);
  expect((after.ink[3] - after.ink[1]) / (before.ink[3] - before.ink[1])).toBeCloseTo(2, 1);
});

test('turned type of a PSD PhotoPane saved is found by its last letters as by its first, and is edited there', async ({ app }) => {
  await turnedWords(app);
  for (const [fx, fy] of [[0.96, 0.12], [0.5, 0.5], [0.04, 0.88]]) {
    await reopen(app);
    const w = await words(app);
    expect(w).toMatchObject({ layers: 2, asInFile: true });
    const [x0, y0, x1, y1] = w.ink;
    await clickAt(app, x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    expect(await app.evaluate(() => { const d = window.__photopane.app.doc!; return [d.layers.length, d.active?.text?.text]; }), `a click at ${fx} of its width`).toEqual([2, 'PERSONAL WORDS']);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  }
});

test('type of a PSD PhotoPane saved stays in its place when the alignment it has is chosen again', async ({ app }) => {
  await turnedWords(app);
  await reopen(app);
  const was = await words(app);
  await app.locator('.optionsbar [data-tip^="Align left"], .optionsbar [aria-label^="Align left"], .optionsbar [title^="Align left"]').first().click();
  await expect.poll(async () => (await words(app)).asInFile).toBe(false);
  const now = await words(app);
  now.ink.forEach((v, i) => expect(Math.abs(v - was.ink[i]), `side ${i}: ${was.ink} → ${now.ink}`).toBeLessThanOrEqual(1));
});

// (it was read as not turned, and a click on it began a new text beside it)
test('type upside down in a PSD PhotoPane saved is found by a click on its letters', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 700, height: 400, background: '#ffffff' });
    await pp.setTool('text', { font: 'Arial', size: 100 });
    pp.app.viewport.setZoom(0.8);
    await pp.settle();
  });
  await clickAt(app, 60, 150);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await app.keyboard.type('HELLO');
  await app.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  await app.evaluate(async () => { const pp = window.__photopane; await pp.run('rot180'); await pp.settle(); });
  const was = await words(app);
  expect(was.ink[0], 'turned with the picture, it is at the right').toBeGreaterThan(250);
  for (const [fx, fy] of [[0.1, 0.5], [0.9, 0.5]]) {
    await reopen(app);
    const w = await words(app);
    expect(w).toMatchObject({ layers: 2, asInFile: true, ink: was.ink });
    const [x0, y0, x1, y1] = w.ink;
    await clickAt(app, x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    expect(await app.evaluate(() => { const d = window.__photopane.app.doc!; return [d.layers.length, d.active?.text?.text]; }), `a click at ${fx} of its width`).toEqual([2, 'HELLO']);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  }
});

/** «illustration» of 100 px, as wide as a typewriter's letters are. */
async function wideWord(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 900, height: 300, background: '#ffffff' });
    await pp.setTool('text', { font: 'Courier New', size: 100 });
    pp.app.viewport.setZoom(0.8);
    await pp.settle();
  });
  await clickAt(app, 60, 150);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await app.keyboard.type('illustration');
  await app.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
}

// (the frame was worked out by the font there is instead, narrower: a click on the letters past it began a new text)
for (const turned of [false, true]) test(`type of a PSD PhotoPane saved, whose font is not here, is found by all the letters seen${turned ? ', turned too' : ''}`, async ({ app }) => {
  const make = async () => {
    await wideWord(app);
    if (turned) {
      await app.evaluate(async () => { const pp = window.__photopane; await pp.run('freeTransform'); await pp.settle(); });
      await field(app, 'Angle').fill('-10'); await field(app, 'Angle').press('Enter');
      if (await app.evaluate(() => window.__photopane.transform()?.active)) await app.keyboard.press('Enter');
      await expect.poll(() => app.evaluate(() => !!window.__photopane.transform()?.active)).toBe(false);
    }
    await app.evaluate(() => { window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!.font = 'No Such Font'; });
  };
  await make();
  for (const fx of [0.03, 0.6, 0.97]) {
    await reopen(app);
    const later = app.getByRole('button', { name: 'Later', exact: true });
    if (await later.isVisible()) await later.click();
    const w = await words(app), [x0, , x1] = w.ink;
    expect(w).toMatchObject({ layers: 2, asInFile: true });
    expect(x1 - x0, 'as wide as it was').toBeGreaterThan(600);
    // (a point on a letter there)
    const [x, y] = await app.evaluate(at => {
      const c = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.content, p = c.canvas.getContext('2d')!.getImageData(0, 0, c.w, c.h).data;
      const ink: [number, number][] = [];
      for (let x = 0; x < c.w; x++) for (let y = 0; y < c.h; y++) if (p[(y * c.w + x) * 4 + 3] > 200) ink.push([x + c.x, y + c.y]);
      return ink.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
    }, x0 + (x1 - x0) * fx);
    await clickAt(app, x, y);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    expect(await app.evaluate(() => { const d = window.__photopane.app.doc!; return [d.layers.length, d.active?.text?.text]; }), `a click at ${fx} of its width`).toEqual([2, 'illustration']);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    // (what was edited is as the font here draws it: the file again)
    if (fx < 0.9) await make();
  }
});

// (it went to the left by the room the file leaves around its pixels)
test('type not turned, of a PSD PhotoPane saved, stays in its place too when the alignment it has is chosen again', async ({ app }) => {
  await wideWord(app);
  await reopen(app);
  const was = await words(app);
  await app.locator('.optionsbar [data-tip^="Align left"], .optionsbar [aria-label^="Align left"], .optionsbar [title^="Align left"]').first().click();
  await expect.poll(async () => (await words(app)).asInFile).toBe(false);
  const now = await words(app);
  now.ink.forEach((v, i) => expect(Math.abs(v - was.ink[i]), `side ${i}: ${was.ink} → ${now.ink}`).toBeLessThanOrEqual(1));
});

// (the rectangle the file gives a line has room to spare all round: taken for its frame, it covers the lines beside it)
test('of two lines close together in a PSD PhotoPane saved, a click takes the one it is on, the smaller one under the title too', async ({ app }) => {
  const at = async (text: string, x: number, y: number, size: number) => {
    await app.evaluate(async size => { await window.__photopane.setTool('text', { font: 'Arial', size }); await window.__photopane.settle(); }, size);
    await clickAt(app, x, y);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type(text);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  };
  await app.evaluate(async () => { const pp = window.__photopane; await pp.newDocument({ width: 700, height: 400, background: '#ffffff' }); pp.app.viewport.setZoom(0.8); await pp.settle(); });
  await at('Small print', 60, 290, 30);
  await at('First line', 60, 100, 80);
  await at('Second line', 60, 230, 80);
  // (set close by their pixels: the second line 96 px under the first, the small print right under it)
  const place = await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc!, ls = d.layers.filter(l => l.kind === 'text'), of = (t: string) => ls.find(l => l.text!.text === t)!;
    const move = (l: (typeof ls)[0], y: number) => { const dy = Math.round(y - l.text!.ay); l.text!.ay += dy; l.content.y += dy; l.touch(); };
    move(of('First line'), 40); move(of('Second line'), 136); move(of('Small print'), 232);
    pp.app.commit('h.move');
    await pp.settle();
    return ls.map(l => l.text!.text);
  });
  expect(place).toHaveLength(3);
  for (const text of ['First line', 'Second line', 'Small print']) {
    await reopen(app);
    const [x, y] = await app.evaluate(text => {
      const l = window.__photopane.app.doc!.layers.find(l => l.text?.text === text)!, c = l.content, p = c.canvas.getContext('2d')!.getImageData(0, 0, c.w, c.h).data;
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
      for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (p[(y * c.w + x) * 4 + 3] > 100) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return [c.x + (x0 + x1) / 2, c.y + (y0 + y1) / 2];
    }, text);
    await clickAt(app, x, y);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    expect(await app.evaluate(() => { const d = window.__photopane.app.doc!; return [d.layers.length, d.active?.text?.text]; }), text).toEqual([4, text]);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  }
});
