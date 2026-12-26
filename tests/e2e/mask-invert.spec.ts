import { test, expect, expectColor, dialog, drag, pixel, pixels, difference, unb64 } from './helpers';
import { psdMask } from '../helpers/psd';
import type { Page } from '@playwright/test';

// A layer's mask inverted as a whole (Ctrl+I, or Filters → Invert at 100 %): what it is taken for beyond its own area is
// inverted with it, so that a layer hidden so stays hidden whatever is done to it. (A thin line showed along its edges
// once it was scaled and turned.) That value is kept in PSD files. The same for a mask filled as a whole.

type Box = [x: number, y: number, w: number, h: number];
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
/** The active layer's mask beyond its own area, and the lowest and the highest value over the picture. */
const mask = (app: Page) => app.evaluate(() => {
  const pp = window.__photopane, v = pp.maskValues()!.data;
  return { beyond: pp.app.doc!.active!.mask!.fill as number, least: v.reduce((a, b) => Math.min(a, b), 255), most: v.reduce((a, b) => Math.max(a, b), 0) };
});
/** The highest alpha in the picture shown: 0 where nothing is seen. */
const seen = (app: Page) => app.evaluate(async () => {
  await window.__photopane.settle();
  const d = window.__photopane.pixels().data;
  let most = 0;
  for (let i = 3; i < d.length; i += 4) most = Math.max(most, d[i]);
  return most;
});
/** A transparent picture with one blue layer; a mask that shows it (`hide`: hides it), chosen; Move, snapping off. */
const open = (app: Page, o: { doc?: [number, number]; layer?: Box; hide?: boolean; group?: boolean } = {}) => app.evaluate(async o => {
  const pp = window.__photopane, [w, h] = o.doc ?? [400, 300];
  await pp.newDocument({ width: w, height: h, background: null });
  const [x, y, width, height] = o.layer ?? [0, 0, w, h];
  await pp.addLayer({ name: 'Photo', x, y, width, height, fill: '#2180d6' });
  if (o.group) await pp.run('groupLayers');
  await pp.run(o.hide ? 'maskHide' : 'maskReveal');
  await pp.setTool('move', { autoSelect: false });
  await pp.run('snap');
  pp.app.viewport.setZoom(1);
  await pp.settle();
}, o);
const field = (app: Page, name: string) => app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: new RegExp(`^${name}$`) }) }).locator('input.num-input');
/** The layer (its pixels chosen, not the mask) scaled to `percent` and turned by 17° with Free Transform, applied. */
async function scaleAndTurn(app: Page, percent: number) {
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; window.__photopane.app.settings.transformKeepRatio = true; });
  await app.keyboard.press('Control+t');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
  await field(app, 'W').fill(String(percent)); await field(app, 'W').press('Enter');
  await field(app, 'Angle').fill('17'); await field(app, 'Angle').press('Enter');
  await settle(app);
  const preview = await seen(app);
  await app.keyboard.press('Enter');
  await settle(app);
  expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  return preview;
}

for (const group of [false, true]) {
  test(`a ${group ? 'group' : 'layer'} hidden by its white mask inverted stays hidden once scaled and turned, with no line along its edges; Undo gives the mask back`, async ({ app }) => {
    await open(app, { group });
    await app.keyboard.press('Control+i');
    await expect.poll(() => mask(app)).toEqual({ beyond: 0, least: 0, most: 0 });
    expect(await seen(app)).toBe(0);
    expect(await scaleAndTurn(app, 60), 'while the box is changed').toBe(0);
    expect(await seen(app), 'after Enter').toBe(0);
    await app.keyboard.press('Control+z');
    await app.keyboard.press('Control+z');
    await expect.poll(() => mask(app)).toEqual({ beyond: 255, least: 255, most: 255 });
    expect(await seen(app)).toBe(255);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => mask(app)).toEqual({ beyond: 0, least: 0, most: 0 });
    // inverted once more: as it was at first
    await app.evaluate(() => { window.__photopane.app.doc!.editMask = true; });
    await app.keyboard.press('Control+i');
    await expect.poll(() => mask(app)).toEqual({ beyond: 255, least: 255, most: 255 });
  });
}

for (const group of [false, true]) {
  // (a mask made of a selection hides what lies beyond it, whatever its edge is: switched, that value showed the line here)
  test(`a mask made of the background of a ${group ? 'group' : 'layer'}, inverted to show the object instead: no line along the edges once it is scaled and turned, nothing past them comes in`, async ({ app }) => {
    // (what a group holds reaches past the picture; the mask of a layer that does is made as large as the layer)
    await open(app, group ? { layer: [-60, -40, 520, 380], group } : {});
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.run('maskDelete');
      await pp.select({ rect: [150, 100, 100, 100] });
      await pp.run('inverse');
      await pp.run('maskReveal');
      pp.app.doc!.selection = null; pp.app.doc!.editMask = true;
      await pp.settle();
    });
    expect(await mask(app)).toEqual({ beyond: 0, least: 0, most: 255 });
    await app.keyboard.press('Control+i');
    await expect.poll(() => mask(app)).toEqual({ beyond: 0, least: 0, most: 255 });
    /** The highest alpha farther than `r` from the point, where the object is not. */
    const far = (x: number, y: number, r: number) => app.evaluate(async ([x, y, r]) => {
      await window.__photopane.settle();
      const p = window.__photopane.pixels();
      let most = 0;
      for (let i = 0; i < p.width * p.height; i++) if (Math.hypot(i % p.width - x, Math.floor(i / p.width) - y) > r) most = Math.max(most, p.data[i * 4 + 3]);
      return most;
    }, [x, y, r] as const);
    await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
    for (let i = 0; i < 6; i++) await app.keyboard.press('Shift+ArrowRight');
    expect(await far(260, 150, 75), 'moved 60 px to the right').toBe(0);
    while (await app.evaluate(() => { const h = window.__photopane.history(); return h.steps[h.index] !== 'cmd.invert'; })) { await app.keyboard.press('Control+z'); await settle(app); }
    await scaleAndTurn(app, 60);
    expect(await far(200, 150, 60), 'scaled and turned').toBe(0);
    expect(await seen(app), 'the object').toBe(255);
  });
}

test('Filters → Invert does the same at 100 %; at less, cancelled, or within a selection the value beyond the mask stays', async ({ app }) => {
  await open(app);
  const invert = async (amount: number | null, button: string) => {
    await app.evaluate(() => window.__photopane.run('invert'));
    const win = dialog(app, 'Invert');
    await expect(win).toBeVisible();
    if (amount !== null) { await win.locator('input.slider-val').fill(String(amount)); await win.locator('input.slider-val').press('Tab'); }
    await win.locator('.btn', { hasText: button }).click();
    await expect(win).toHaveCount(0);
    await settle(app);
  };
  await invert(null, 'Cancel');
  expect(await mask(app), 'cancelled').toEqual({ beyond: 255, least: 255, most: 255 });
  await invert(null, 'OK');
  expect(await mask(app), 'at 100 %').toEqual({ beyond: 0, least: 0, most: 0 });
  await app.keyboard.press('Control+z');
  await invert(40, 'OK');
  expect(await mask(app), 'at 40 %').toEqual({ beyond: 255, least: 153, most: 153 });
  await app.keyboard.press('Control+z');
  // with a part of the picture selected only that is inverted
  await app.evaluate(() => window.__photopane.select({ rect: [100, 100, 50, 50] }));
  await app.keyboard.press('Control+i');
  await expect.poll(() => mask(app)).toEqual({ beyond: 255, least: 0, most: 255 });
  // the layer's own pixels inverted: its mask is not touched
  await app.keyboard.press('Control+z');
  await app.evaluate(() => { window.__photopane.app.doc!.selection = null; window.__photopane.app.doc!.editMask = false; });
  await app.keyboard.press('Control+i');
  await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.invert');
  expect(await mask(app)).toEqual({ beyond: 255, least: 255, most: 255 });
});

test('a photo larger than the picture is hidden past its edges too: moved in from there, nothing of it shows', async ({ app }) => {
  // (the layer has grown past its mask: put there after the mask was made)
  await open(app, { layer: [100, 100, 100, 100] });
  await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc!, l = d.active!;
    await pp.fillRect(l.id, { x: -300, y: -100, w: 1200, h: 600 }, '#2180d6');
    d.editMask = true;
  });
  await app.keyboard.press('Control+i');
  expect(await seen(app)).toBe(0);
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
  for (let i = 0; i < 6; i++) await app.keyboard.press('Shift+ArrowRight');
  expect(await seen(app), 'moved 60 px to the right').toBe(0);
});

test('a small layer hidden by its mask inverted can be made many times larger: it is not refused as too large', async ({ app }) => {
  await open(app, { doc: [1200, 900], layer: [500, 400, 20, 20] });
  await app.keyboard.press('Control+i');
  await scaleAndTurn(app, 5000);
  expect(await seen(app)).toBe(0);
});

test('the last open part of a mask inverted is not closed by a fold without a word', async ({ app }) => {
  await open(app, { doc: [800, 500], layer: [50, 50, 700, 400] });
  // a black spot on the white mask, then all of it inverted: the layer shows there alone
  await app.evaluate(async () => {
    const m = window.__photopane.app.doc!.active!.mask!;
    m.ctx.clearRect(250 - m.x, 70 - m.y, 100, 60); m.markDirty();
    window.__photopane.app.doc!.active!.touch(); window.__photopane.app.commit('h.brush');
  });
  await app.keyboard.press('Control+i');
  await expect.poll(() => mask(app)).toEqual({ beyond: 0, least: 0, most: 255 });
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
  const step = await app.evaluate(() => window.__photopane.history().index);
  await app.keyboard.press('Control+t');
  await app.keyboard.down('Control');
  await drag(app, [750, 450], [350, 40]);
  await app.keyboard.up('Control');
  await app.keyboard.press('Enter');
  await settle(app);
  expect(await app.evaluate(() => window.__photopane.toasts().some(t => t.error && /mask/i.test(t.text)))).toBe(true);
  expect(await app.evaluate(() => [window.__photopane.tool().id, window.__photopane.history().index])).toEqual(['transform', step]);
});

test('a white mask filled with black, then inverted, shows all of the layer again: what is painted past the mask once the layer is moved too', async ({ app }) => {
  await open(app);
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.fg = { r: 0, g: 0, b: 0 }; await pp.run('fill'); await pp.settle(); });
  expect(await mask(app)).toEqual({ beyond: 0, least: 0, most: 0 });
  await app.keyboard.press('Control+i');
  await expect.poll(() => mask(app)).toEqual({ beyond: 255, least: 255, most: 255 });
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
  for (let i = 0; i < 6; i++) await app.keyboard.press('Shift+ArrowRight');
  await app.evaluate(() => { const pp = window.__photopane; return pp.fillRect(pp.app.doc!.active!.id, { x: 10, y: 100, w: 40, h: 40 }, '#ff0000'); });
  expectColor(await pixel(app, 30, 120), [255, 0, 0, 255]);
});

/* Masks smaller than the picture, as large and larger, at both values beyond them, on a layer reaching past the picture. */
const AREAS: [string, Box][] = [['smaller', [60, 40, 90, 60]], ['equal', [0, 0, 240, 160]], ['larger', [-50, -30, 340, 220]]];
for (const [size, area] of AREAS) for (const beyond of [255, 0]) {
  test(`a mask ${size === 'equal' ? 'as large as' : size + ' than'} the picture, ${beyond ? 'white' : 'black'} beyond, inverted: the picture is its negative and the same after a PSD is saved and opened, moved too`, async ({ app }) => {
    // (white along most of its edge, unless it is smaller than the picture and black beyond: made as large first)
    const inverted = size === 'smaller' && !beyond ? 255 : 0;
    await app.evaluate(async ([area, beyond]) => {
      const pp = window.__photopane, a = pp.app, [x, y, w, h] = area;
      await pp.newDocument({ width: 240, height: 160, background: null, name: 'inverted' });
      await pp.addLayer({ name: 'Photo', x: -40, y: -40, width: 320, height: 240, fill: '#2180d6' });
      const l = a.doc!.active!;
      await pp.run('maskReveal');
      // (as a PSD brings one: of its own area, a gradient from side to side and a hole, and a value beyond)
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d')!, across = g.createLinearGradient(0, 0, w, 0);
      across.addColorStop(0, 'rgba(255,255,255,1)'); across.addColorStop(1, 'rgba(255,255,255,0.2)');
      g.fillStyle = across; g.fillRect(0, 0, w, h); g.clearRect(w / 2, h / 2, 20, 20);
      l.mask!.replace(c, x, y); l.mask!.fill = beyond as 0 | 255;
      l.touch(); a.commit('h.layerProps');
      a.doc!.editMask = true;
      await pp.setTool('move', { autoSelect: false });
      await pp.run('snap');
      await pp.settle();
    }, [area, beyond] as const);
    const before = await pixels(app);
    await app.keyboard.press('Control+i');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.invert');
    expect((await mask(app)).beyond).toBe(inverted);
    const after = await pixels(app);
    let off = 0;
    for (let i = 3; i < before.data.length; i += 4) off = Math.max(off, Math.abs(before.data[i] + after.data[i] - 255));
    expect(off, 'the negative').toBeLessThanOrEqual(1);

    /** The picture as it is, and with the layer and its mask moved by 60 px both ways. */
    const states = async () => {
      const out = [await pixels(app)];
      await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
      for (const [key, n] of [['ArrowRight', 6], ['ArrowLeft', 12]] as const) { for (let i = 0; i < n; i++) await app.keyboard.press(`Shift+${key}`); out.push(await pixels(app)); }
      return out;
    };
    const file = await app.evaluate(async () => { const pp = window.__photopane; return pp.base64(await pp.exportBytes('psd')); });
    const here = await states();
    expect(psdMask(unb64(file), 'Photo')!.defaultColor, 'in the file').toBe(inverted);
    await app.evaluate(async file => { const pp = window.__photopane; await pp.openFile(file, 'inverted.psd'); await pp.setTool('move', { autoSelect: false }); }, file);
    expect(await mask(app)).toMatchObject({ beyond: inverted });
    const there = await states();
    for (const [i, what] of ['as saved', 'moved right', 'moved left'].entries()) expect(difference(here[i], there[i]).max, what).toBeLessThanOrEqual(1);
  });
}

/* ---------- the mask filled as a whole: with no selection, or all of the picture selected ---------- */

/** What fills the mask: the keys, with the foreground or the background colour, or the Fill window. */
const FILLS = ['Alt+Backspace', 'Control+Backspace', 'the Fill window'] as const;
/** The mask filled with a grey (0 black … 255 white), all of the picture selected first if asked. */
async function fill(app: Page, how: (typeof FILLS)[number], grey: number, o: { all?: boolean; opacity?: number } = {}) {
  await app.evaluate(([grey, how]) => {
    const a = window.__photopane.app, c = { r: grey, g: grey, b: grey }, other = { r: 200, g: 30, b: 30 };
    a.doc!.editMask = true;
    a.fg = how === 'Control+Backspace' ? other : c; a.bg = how === 'Control+Backspace' ? c : other;
  }, [grey, how] as const);
  if (o.all) await app.keyboard.press('Control+a');
  if (how === 'the Fill window') {
    await app.keyboard.press('Shift+F5');
    const win = dialog(app, 'Fill');
    await win.locator('select').first().selectOption('fg');
    if (o.opacity) { await win.locator('input.num-input').fill(String(o.opacity)); await win.locator('input.num-input').press('Tab'); }
    await win.locator('.btn.primary').click();
    await expect(win).toHaveCount(0);
  } else await app.keyboard.press(how);
  await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toMatch(/^cmd\.fill(Bg|Dialog)?$/);
  if (o.all) await app.keyboard.press('Control+d');
  await settle(app);
}

for (const how of FILLS) for (const all of [false, true]) {
  test(`a layer hidden by its mask filled with black (${how}${all ? ', all of the picture selected' : ''}) stays hidden once scaled and turned; Undo gives the mask back`, async ({ app }) => {
    await open(app, { group: how === 'Control+Backspace' });
    await fill(app, how, 0, { all });
    expect(await seen(app)).toBe(0);
    expect(await scaleAndTurn(app, 60), 'while the box is changed').toBe(0);
    expect(await seen(app), 'after Enter').toBe(0);
    await app.evaluate(async () => { const pp = window.__photopane; while (pp.history().steps[pp.history().index] !== 'cmd.layerMask') await pp.run('undo'); });
    expect(await mask(app)).toEqual({ beyond: 255, least: 255, most: 255 });
    expect(await seen(app)).toBe(255);
    await app.evaluate(async () => { const pp = window.__photopane; while (!/^cmd\.fill/.test(pp.history().steps[pp.history().index])) await pp.run('redo'); });
    expect(await mask(app)).toEqual({ beyond: 0, least: 0, most: 0 });
  });

  test(`a hidden layer moved past the picture's edge, its mask filled with white, then with black (${how}${all ? ', all of the picture selected' : ''}): all of it shows, then nothing, moved back too`, async ({ app }) => {
    await open(app, { hide: true });
    const move = async (key: string, n: number) => { await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; }); for (let i = 0; i < n; i++) await app.keyboard.press(`Shift+${key}`); await settle(app); };
    /** The lowest and the highest alpha of the picture shown. */
    const alphas = async () => { const d = (await pixels(app)).data; let least = 255, most = 0; for (let i = 3; i < d.length; i += 4) { least = Math.min(least, d[i]); most = Math.max(most, d[i]); } return [least, most]; };
    // (the mask goes with the layer, and is given the picture: its own area then reaches past the picture)
    await move('ArrowRight', 6);
    await fill(app, how, 255, { all });
    await move('ArrowLeft', 6);
    expect(await alphas(), 'filled with white').toEqual([255, 255]);
    await move('ArrowRight', 6);
    await fill(app, how, 0, { all });
    await move('ArrowLeft', 6);
    expect(await alphas(), 'filled with black').toEqual([0, 0]);
    await move('ArrowRight', 6);
    await scaleAndTurn(app, 60);
    expect(await alphas(), 'scaled and turned').toEqual([0, 0]);
  });
}

for (const [keys, name] of [['Delete', 'Delete'], ['Control+x', 'Cut']]) test(`all of the picture selected, then ${name}: the mask hides all of the layer, past the picture too, and it stays hidden once scaled and turned; Undo gives the mask back`, async ({ app }) => {
  await open(app);
  const move = async (key: string) => { await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; }); for (let i = 0; i < 6; i++) await app.keyboard.press(`Shift+${key}`); };
  await move('ArrowRight');
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = true; });
  await app.keyboard.press('Control+a');
  await app.keyboard.press(keys);
  await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe(name === 'Cut' ? 'cmd.cut' : 'cmd.clear');
  await app.keyboard.press('Control+d');
  await move('ArrowLeft');
  expect(await seen(app), 'moved back').toBe(0);
  expect(await scaleAndTurn(app, 60), 'while the box is changed').toBe(0);
  expect(await seen(app), 'scaled and turned').toBe(0);
  await app.evaluate(async () => { const pp = window.__photopane; while (!/^cmd\.(cut|clear)$/.test(pp.history().steps[pp.history().index])) await pp.run('undo'); });
  expect(await mask(app)).toEqual({ beyond: 0, least: 0, most: 0 });
  await app.evaluate(() => window.__photopane.run('undo'));
  expect(await mask(app)).toEqual({ beyond: 255, least: 255, most: 255 });
  // a part of the picture selected: the value beyond stays
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.editMask = true; await pp.select({ rect: [0, 0, 400, 299] }); });
  await app.keyboard.press(keys);
  await expect.poll(() => mask(app)).toEqual({ beyond: 255, least: 0, most: 255 });
});

for (const filters of [false, true]) test(`a mask inverted with all of the picture selected (${filters ? 'Filters → Invert' : 'Ctrl+I'}) is inverted as with no selection: beyond its area and past the picture too`, async ({ app }) => {
  await open(app);
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
  for (let i = 0; i < 6; i++) await app.keyboard.press('Shift+ArrowRight');
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = true; });
  await app.keyboard.press('Control+a');
  if (filters) {
    await app.evaluate(() => window.__photopane.run('invert'));
    await dialog(app, 'Invert').locator('.btn', { hasText: 'OK' }).click();
  } else await app.keyboard.press('Control+i');
  await expect.poll(() => mask(app)).toEqual({ beyond: 0, least: 0, most: 0 });
  await app.keyboard.press('Control+d');
  await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
  for (let i = 0; i < 6; i++) await app.keyboard.press('Shift+ArrowLeft');
  expect(await seen(app), 'moved back').toBe(0);
  await scaleAndTurn(app, 60);
  expect(await seen(app), 'scaled and turned').toBe(0);
});

test('a mask filled with grey is beyond its area the nearer of black and white; filled in part, or not at full opacity, it stays there as it was', async ({ app }) => {
  await open(app);
  for (const how of FILLS) {
    for (const [grey, beyond] of [[100, 0], [128, 255], [30, 0], [200, 255]]) {
      await fill(app, how, grey);
      expect(await mask(app), `${how}, ${grey}`).toEqual({ beyond, least: grey, most: grey });
    }
    // white again: a part of it filled with black, then all of it but for one pixel, chosen less strongly
    await fill(app, how, 255);
    await app.evaluate(() => window.__photopane.select({ rect: [0, 0, 400, 299] }));
    await fill(app, how, 0);
    expect(await mask(app), `${how}, a part`).toEqual({ beyond: 255, least: 0, most: 255 });
    await app.evaluate(async () => { const pp = window.__photopane; await pp.run('undo'); await pp.select('all');
      const d = pp.app.doc!, S = d.selection!.constructor as unknown as { fromAlphaArray(a: Uint8Array, w: number, h: number): typeof d.selection };
      d.selection = S.fromAlphaArray(new Uint8Array(400 * 300).fill(255).fill(200, 0, 1), 400, 300);
    });
    await fill(app, how, 0);
    expect(await mask(app), `${how}, not all at full strength`).toEqual({ beyond: 255, least: 0, most: 55 });
    await app.evaluate(async () => { const pp = window.__photopane; await pp.run('undo'); pp.app.doc!.selection = null; });
  }
  // the Fill window at 40 %, on a mask with a hole in it
  await app.evaluate(() => {
    const m = window.__photopane.app.doc!.active!.mask!;
    m.ctx.clearRect(100, 100, 50, 50); m.markDirty(); window.__photopane.app.commit('h.brush');
  });
  await fill(app, 'the Fill window', 0, { opacity: 40 });
  expect(await mask(app)).toEqual({ beyond: 255, least: 0, most: 153 });
  // the layer's own pixels filled: its mask is not touched
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.editMask = false; await pp.run('fill'); });
  expect(await mask(app)).toEqual({ beyond: 255, least: 0, most: 153 });
});

for (const [size, area] of AREAS) for (const white of [false, true]) {
  test(`a mask ${size === 'equal' ? 'as large as' : size + ' than'} the picture, filled with ${white ? 'white' : 'black'}: the picture is the same after a PSD is saved and opened, moved too`, async ({ app }) => {
    await app.evaluate(async ([area, white]) => {
      const pp = window.__photopane, a = pp.app, [x, y, w, h] = area;
      await pp.newDocument({ width: 240, height: 160, background: null, name: 'filled' });
      await pp.addLayer({ name: 'Photo', x: -40, y: -40, width: 320, height: 240, fill: '#2180d6' });
      const l = a.doc!.active!;
      await pp.run('maskReveal');
      // (of its own area, half grey, and the other value beyond: what the fill has to change)
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const g = c.getContext('2d')!; g.fillStyle = 'rgba(255,255,255,0.5)'; g.fillRect(0, 0, w / 2, h);
      l.mask!.replace(c, x, y); l.mask!.fill = white ? 0 : 255;
      l.touch(); a.commit('h.layerProps');
      await pp.setTool('move', { autoSelect: false });
      await pp.run('snap');
    }, [area, white] as const);
    await fill(app, 'Alt+Backspace', white ? 255 : 0);
    const states = async () => {
      const out = [await pixels(app)];
      await app.evaluate(() => { window.__photopane.app.doc!.editMask = false; });
      for (const [key, n] of [['ArrowRight', 6], ['ArrowLeft', 12]] as const) { for (let i = 0; i < n; i++) await app.keyboard.press(`Shift+${key}`); out.push(await pixels(app)); }
      return out;
    };
    const file = await app.evaluate(async () => { const pp = window.__photopane; return pp.base64(await pp.exportBytes('psd')); });
    const here = await states();
    expect(psdMask(unb64(file), 'Photo')!.defaultColor, 'in the file').toBe(white ? 255 : 0);
    await app.evaluate(async file => { const pp = window.__photopane; await pp.openFile(file, 'filled.psd'); await pp.setTool('move', { autoSelect: false }); }, file);
    expect(await mask(app)).toEqual({ beyond: white ? 255 : 0, least: white ? 255 : 0, most: white ? 255 : 0 });
    const there = await states();
    for (const [i, what] of ['as saved', 'moved right', 'moved left'].entries()) {
      expect(difference(here[i], there[i]).max, what).toBe(0);
      const alpha = Array.from({ length: 240 * 160 }, (_, k) => here[i].data[k * 4 + 3]);
      // (the photo covers x -40 … 280: moved by 60 px, 20 px of the picture are free of it at one side)
      expect([Math.min(...alpha.filter((_, k) => k % 240 >= 20 && k % 240 < 220)), Math.max(...alpha)], what).toEqual(white ? [255, 255] : [0, 0]);
    }
  });
}
