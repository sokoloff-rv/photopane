import { test, expect, pixels } from './helpers';
import type { Page } from '@playwright/test';

// Pixels, or a part of a mask, moved with the Move tool by a feathered selection and laid down over the soft edge of the
// hole they left: as solid there as before. (The two soft edges laid over each other let the transparency through, up to a
// quarter of it, a pale outline.) The hole is remembered with the piece from move to move (see src/core/softcut.ts).

const W = 240, H = 160;
/** The selection's strength over the picture, kept in the page as `s0`; the layers (or the mask) as they are then, in `was`. */
interface Kept { s0: Uint8Array; was: ArrayLike<number>[]; ids: number[]; mask: boolean }
declare global { interface Window { kept: Kept } }

/** A picture of `n` layers drawn by `fills`, all of them selected in the panel (`mask`: the mask of the one, chosen); a rectangle feathered by 12 selected. */
const open = (app: Page, o: { fills: [string, number, number, number, number][][]; mask?: boolean; feather?: number }) => app.evaluate(async ([o, W, H]) => {
  const pp = window.__photopane, a = pp.app;
  await pp.newDocument({ width: W, height: H, background: null });
  const d = a.doc!, ids: number[] = [];
  for (const [i, fills] of o.fills.entries()) {
    const l = await pp.addLayer({ name: `L${i}`, fill: 'rgba(0,0,0,0)' });
    for (const [c, x, y, w, h] of fills) await pp.fillRect(l.id, { x, y, w, h }, c);
    ids.push(l.id);
  }
  if (ids.length > 1) a.layersPanel.setSelected(d, ids.map(i => d.find(i)!));
  if (o.mask) { await pp.run('maskReveal'); d.editMask = true; }
  await pp.setTool('move', { autoSelect: false });
  await pp.run('snap');
  await pp.select({ rect: [60, 40, 120, 80] });
  if (o.feather !== 0) d.selection = d.selection!.feather(o.feather ?? 12);
  a.commit('h.select');
  await pp.settle();
  const of = (id: number) => (o.mask ? pp.maskValues()!.data : pp.pixels({ layer: id }).data);
  window.kept = { s0: d.selection!.alpha().slice(), was: ids.map(of), ids, mask: !!o.mask };
}, [o, W, H] as const);

/**
 * How far the layers (or the mask) are at most from what the piece moved by (dx, dy) from where it was cut gives, by
 * alpha and by colour times alpha; `copy`: nothing was cut out. (dx, dy) = null: from what they were at first.
 */
const off = (app: Page, at: [number, number] | null, copy = false) => app.evaluate(async ([at, copy, W, H]) => {
  const pp = window.__photopane, { s0, was, ids, mask } = window.kept;
  await pp.settle();
  let most = 0;
  ids.forEach((id, n) => {
    const now = mask ? pp.maskValues()!.data : pp.pixels({ layer: id }).data, L = was[n];
    if (!at) { for (let i = 0; i < now.length; i++) most = Math.max(most, Math.abs(now[i] - L[i])); return; }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, fx = x - at[0], fy = y - at[1], from = fx >= 0 && fy >= 0 && fx < W && fy < H ? fy * W + fx : -1;
      const s = copy ? 0 : s0[i], t = from < 0 ? 0 : s0[from];
      if (mask) { most = Math.max(most, Math.abs(now[i] - (L[i] * (255 - Math.max(s, t)) + (from < 0 ? 0 : L[from] * t)) / 255)); continue; }
      const p = from < 0 ? 0 : L[from * 4 + 3] * t / 255;
      // (what is left of the layer under the piece: see shareUnder)
      let share = (255 - s) / 255;
      if (s && s < 255 && p && p < 255) share = (share - p * Math.max(0, t - s) / t / 255) * 255 / (255 - p);
      const under = L[i * 4 + 3] * share * (255 - p) / 255;
      most = Math.max(most, Math.abs(now[i * 4 + 3] - p - under));
      for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(now[i * 4 + c] * now[i * 4 + 3] - (p ? L[from * 4 + c] * p : 0) - L[i * 4 + c] * under) / 255);
    }
  });
  return Math.round(most * 10) / 10;
}, [at, copy, W, H] as const);
/** The least of the alpha (or of the mask) where the piece, moved by dx, is as strong as the cut was. */
const least = (app: Page, dx: number) => app.evaluate(async ([dx, W, H]) => {
  const pp = window.__photopane, { s0, ids, mask } = window.kept;
  await pp.settle();
  const now = mask ? pp.maskValues()!.data : Array.from(pp.pixels({ layer: ids[0] }).data).filter((_, i) => i % 4 === 3);
  let v = 255;
  for (let y = 0; y < H; y++) for (let x = Math.max(0, dx); x < Math.min(W, W + dx); x++) if (s0[y * W + x - dx] >= s0[y * W + x]) v = Math.min(v, now[y * W + x]);
  return v;
}, [dx, W, H] as const);
const press = async (app: Page, key: string, times = 1) => { for (let i = 0; i < times; i++) await app.keyboard.press(key); };
const at = (app: Page, x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
/** The mouse pressed at (120, 80) and moved by (dx, dy), even numbers (a picture pixel may be half a screen one), still held. */
const hold = async (app: Page, dx: number, dy: number) => {
  const a = await at(app, 120, 80), b = await at(app, 120 + dx, 80 + dy);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 6 });
};
const BLUE: [string, number, number, number, number] = ['rgb(33,128,214)', 0, 0, W, H];
/** Colours side by side, some half transparent, and an empty part. */
const MIXED: [string, number, number, number, number][] = [['rgb(230,40,30)', 0, 0, 110, H], ['rgba(20,200,90,0.5)', 110, 0, 70, H], ['rgb(240,220,20)', 150, 60, 60, 60]];

for (const mask of [false, true]) {
  const what = mask ? 'a mask' : 'a layer';
  test(`${what} moved a little with a feathered selection stays solid under the piece: by one press or ten, there and back; Undo gives it back exactly`, async ({ app }) => {
    await open(app, { fills: [[BLUE]], mask });
    const steps = await app.evaluate(() => window.__photopane.history().index);
    for (const [times, key, dx] of [[1, 'ArrowRight', 1], [9, 'ArrowRight', 10], [10, 'ArrowLeft', 0], [1, 'Shift+ArrowLeft', -10]] as const) {
      await press(app, key, times);
      expect(await least(app, dx), `at ${dx}`).toBeGreaterThanOrEqual(253);
      expect(await off(app, [dx, 0]), `at ${dx}`).toBeLessThanOrEqual(3);
    }
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps + 21);
    await press(app, 'Control+z', 21);
    expect(await off(app, null), 'undone').toBe(0);
  });

  test(`${what}: a feathered piece looks the same while dragged as once let go; Esc puts everything back`, async ({ app }) => {
    await open(app, { fills: [MIXED], mask });
    await hold(app, 14, -6);
    await app.evaluate(() => window.__photopane.settle());
    // (the picture on the screen while the button is held, and after)
    const held = await pixels(app);
    await app.mouse.up();
    expect(await off(app, [14, -6])).toBeLessThanOrEqual(3);
    const after = await pixels(app);
    let most = 0;
    for (let i = 0; i < after.data.length; i += 4) {
      most = Math.max(most, Math.abs(held.data[i + 3] - after.data[i + 3]));
      for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(held.data[i + c] * held.data[i + 3] - after.data[i + c] * after.data[i + 3]) / 255);
    }
    expect(most, 'held against let go').toBeLessThanOrEqual(3);
    await press(app, 'Control+z');
    expect(await off(app, null), 'undone').toBe(0);
    await hold(app, -20, 8);
    await app.keyboard.press('Escape');
    await app.mouse.up();
    expect(await off(app, null), 'Esc').toBe(0);
  });
}

test('a feathered piece of a picture shown reduced is drawn at the size of the screen while dragged, with no outline, and looks the same once let go', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane, a = pp.app;
    await pp.newDocument({ width: 1800, height: 1200, background: null });
    await pp.addLayer({ name: 'L', fill: 'rgb(33,128,214)' });
    await pp.setTool('move', { autoSelect: false });
    await pp.run('snap');
    await pp.select({ rect: [500, 300, 800, 600] });
    a.doc!.selection = a.doc!.selection!.feather(60);
    a.commit('h.select');
    a.viewport.setZoom(0.4);
    await pp.settle();
  });
  const live = () => app.evaluate(() => window.__photopane.screenPixels().live);
  /** How far what the screen shows of the picture is from its fill, at most, ahead of the piece's middle (where it covers the hole). */
  const ahead = () => app.evaluate(async () => {
    const pp = window.__photopane, v = pp.app.viewport;
    await pp.settle();
    const s = pp.screenPixels(), c = v.main.getBoundingClientRect(), a = pp.toScreen(900, 250), b = pp.toScreen(1500, 950);
    let most = 0;
    for (let y = Math.round((a.y - c.top) * v.dpr); y < (b.y - c.top) * v.dpr; y++) for (let x = Math.round((a.x - c.left) * v.dpr); x < (b.x - c.left) * v.dpr; x++) {
      const i = (y * s.width + x) * 4;
      for (const [k, want] of [33, 128, 214].entries()) most = Math.max(most, Math.abs(s.data[i + k] - want));
    }
    return most;
  });
  await expect.poll(live).toBe(false);
  expect(await ahead(), 'before').toBeLessThanOrEqual(2);
  const a = await at(app, 900, 600), b = await at(app, 940, 600);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 6 });
  expect(await ahead(), 'held').toBeLessThanOrEqual(4);
  expect(await live(), 'held').toBe(true);
  await app.mouse.up();
  await expect.poll(live).toBe(false);
  expect(await ahead(), 'let go').toBeLessThanOrEqual(3);
});

test('several layers moved together, step after step with undo and redo between, past the edge and back, then an Alt copy: each as its own pixels give', async ({ app }) => {
  await open(app, { fills: [[BLUE], MIXED] });
  await hold(app, 12, 6); await app.mouse.up();
  expect(await off(app, [12, 6]), 'dragged').toBeLessThanOrEqual(3);
  await press(app, 'Shift+ArrowDown'); await press(app, 'ArrowLeft', 2);
  expect(await off(app, [10, 16]), 'then by keys').toBeLessThanOrEqual(3);
  await press(app, 'Control+z', 3);
  expect(await off(app, [12, 6]), 'back at the first move').toBeLessThanOrEqual(3);
  await press(app, 'Control+Shift+z');
  await press(app, 'ArrowRight', 3);
  expect(await off(app, [15, 16]), 'on from a step redone').toBeLessThanOrEqual(3);
  // past the picture's right edge, and back over the hole
  await press(app, 'Shift+ArrowRight', 9);
  expect(await off(app, [105, 16]), 'past the edge').toBeLessThanOrEqual(3);
  await press(app, 'Shift+ArrowLeft', 9); await press(app, 'Shift+ArrowUp');
  expect(await off(app, [15, 6]), 'back').toBeLessThanOrEqual(3);

  // a copy of the piece as it lies now: nothing is cut for it, and moved on it leaves what it covered
  await app.evaluate(() => {
    const pp = window.__photopane, k = window.kept;
    k.s0 = pp.app.doc!.selection!.alpha().slice(); k.was = k.ids.map(id => pp.pixels({ layer: id }).data);
  });
  await app.keyboard.down('Alt');
  await hold(app, 0, 20); await app.mouse.up();
  await app.keyboard.up('Alt');
  expect(await off(app, [0, 20], true), 'a copy').toBeLessThanOrEqual(3);
  await press(app, 'Shift+ArrowLeft');
  expect(await off(app, [-10, 20], true), 'the copy moved on').toBeLessThanOrEqual(3);
});

test('with hard edges the piece is laid over what is there, and leaves an empty hole, as ever', async ({ app }) => {
  await open(app, { fills: [MIXED], feather: 0 });
  await hold(app, 14, -6); await app.mouse.up();
  await press(app, 'ArrowRight', 2);
  expect(await off(app, [16, -6])).toBeLessThanOrEqual(1);
  const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.pixel(x, y, { layer: window.kept.ids[0] }), [x, y] as const);
  expect(await at(65, 100), 'the hole').toEqual([0, 0, 0, 0]);
  expect(await at(80, 40), 'the piece').toEqual([230, 40, 30, 255]);
});
