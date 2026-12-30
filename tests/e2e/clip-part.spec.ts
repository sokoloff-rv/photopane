import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

/*
 * When only a part of the picture changes (a brush, letters, a piece dragged), a clipping mask is put together on
 * canvases of that part alone (partSpace in core/render.ts). The picture has to stay what a fresh drawing of all of it
 * gives: random pictures of clipping masks are painted on, typed in and changed in parts, and compared after each step.
 */

/** `styles`: how many of the layers and groups have a style (of ten). */
const paintIn = (app: Page, seed: number, count: number, styles: number) => app.evaluate(async ([seed, count, styles]) => {
  const pp = window.__photopane, app = pp.app, { Doc, Layer, newRasterLayer } = pp.internals;
  type L = InstanceType<typeof Layer>;
  let r = seed;
  const rnd = () => { r = (r + 0x6D2B79F5) | 0; let t = Math.imul(r ^ (r >>> 15), 1 | r); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), pick = <T,>(l: readonly T[]) => l[int(0, l.length - 1)], chance = (p: number) => rnd() < p;
  const css = () => `rgba(${int(0, 255)},${int(0, 255)},${int(0, 255)},${pick([1, 1, 0.5])})`;
  const MODES = ['normal', 'normal', 'multiply', 'screen', 'overlay', 'color-dodge', 'difference', 'luminosity'] as const;
  // (larger than two canvases of 256 × 256, which a part is put together on)
  const W = 400, H = 330;
  await pp.newDocument({ width: W, height: H, background: chance(0.5) ? '#ffffff' : null });
  const d = app.doc!;
  // (some with a style: such a clipping mask is put together whole when the style is to be made anew, or is a clipped group's)
  const style = (l: L) => { Object.assign(l.effects.dropShadow[0], { enabled: true, size: 12, distance: 9 }); Object.assign(l.effects.stroke[0], { enabled: true, size: 7, fill: 'gradient' }); };
  const put = (l: L, into: L, clipped = false) => {
    into.children.push(l); l.parent = into; l.clipped = clipped;
    if (chance(0.5)) l.blend = l.isGroup && !clipped ? pick(['pass-through', 'normal', 'multiply'] as const) : pick(MODES);
    if (chance(0.3)) l.opacity = 0.6;
    if (!l.isGroup && chance(0.2)) l.fillOpacity = 0.5;
    if (chance(styles / 10)) style(l);
    if (chance(0.3)) { const m = l.addMask(W, H, pick([0, 255] as const)); m.ctx.clearRect(int(0, 250), int(0, 180), 130, 90); m.ctx.fillStyle = 'rgba(255,255,255,.6)'; m.ctx.fillRect(int(0, 250), int(0, 180), 140, 160); }
    return l;
  };
  const raster = () => {
    const w = int(80, 320), h = int(80, 260), l = newRasterLayer('L', w, h, int(-80, 260), int(-80, 220)), g = l.content.ctx;
    g.fillStyle = css(); g.fillRect(0, 0, w, h * rnd()); g.fillStyle = css(); g.beginPath(); g.ellipse(w / 2, h / 2, w / 2, h / 2, 0.3, 0, 7); g.fill();
    return l;
  };
  const group = (depth: number) => { const g = new Layer('group', 'G'); stack(g, depth); if (chance(0.5)) put(raster(), g); return g; };
  const any = (depth: number) => (depth && chance(0.35) ? group(depth - 1) : raster());
  // (a base with one to three layers or groups clipped to it)
  const stack = (into: L, depth: number) => { put(any(depth), into); for (let i = int(1, 3); i > 0; i--) put(any(depth), into, true); };
  for (let i = 0; i < 3; i++) stack(d.root, 2);
  const T = put(new Layer('text', 'T'), d.root, chance(0.6));
  T.text = { text: 'Some text', font: 'Arial', size: 52, ax: int(10, 60), ay: int(30, 200), color: { r: 200, g: 40, b: 90 }, bold: false, italic: false, underline: false, align: 'left', leading: 1.2, tracking: 0, box: null };
  put(raster(), d.root);

  const type = (letters: string[], each: (what: string) => void) => {
    d.setActive(T); d.editMask = false;
    app.setTool('text'); app.tool.keydown!(new KeyboardEvent('keydown', { key: 'Enter' })); app.flushPending();
    const ta = document.querySelector<HTMLTextAreaElement>('.text-input-proxy')!;
    for (const s of letters) { ta.setRangeText(s, ta.value.length, ta.value.length, 'end'); ta.dispatchEvent(new InputEvent('input')); app.flushPending(); each('a letter'); }
    app.tool.finish(); app.flushPending();
  };
  type(['.'], () => {});
  app.commit('cmd.newLayer'); app.flushPending();
  d.composite();

  const fresh = () => {
    const f = new Doc('Fresh', W, H);
    const copy = (l: L, p: L): L => {
      const { id, content, visible, opacity, fillOpacity, blend, clipped, mask, effects } = l, c = new Layer(l.kind, l.name);
      Object.assign(c, { id, content, visible, opacity, fillOpacity, blend, clipped, mask, effects, parent: p });
      c.children = l.children.map(x => copy(x, c));
      return c;
    };
    f.root.children = d.root.children.map(l => copy(l, f.root));
    return f.composite();
  };
  const read = (c: HTMLCanvasElement) => { const o = document.createElement('canvas'); o.width = W; o.height = H; const g = o.getContext('2d')!; g.drawImage(c, 0, 0); return g.getImageData(0, 0, W, H).data; };
  /** The difference of value i of two pictures in premultiplied levels: at an alpha of 1 a whole channel is one level. */
  const apart = (a: Uint8ClampedArray, b: Uint8ClampedArray, i: number) => Math.round((i & 3) === 3 ? Math.abs(a[i] - b[i]) : Math.abs(a[i] * a[i | 3] - b[i] * b[i | 3]) / 255);
  const worst = { max: 0, what: '', x: 0, y: 0 };
  let name = '', parts = 0;
  const check = (what = '') => {
    if (!d.compositeStale) parts++;
    const a = read(d.composite()), b = read(fresh());
    for (let i = 0; i < a.length; i++) { const v = apart(a, b, i); if (v > worst.max) Object.assign(worst, { max: v, what: `${name} ${what}`, x: (i >> 2) % W, y: Math.floor((i >> 2) / W) }); }
  };
  const at = (x: number, y: number) => ({ x, y, sx: 0, sy: 0, shift: false, alt: false, ctrl: false, button: 0, pressure: 1, pen: false });
  // (strokes in the middle and over the picture's edges)
  const drag = (what: string) => {
    let x = pick([5, int(60, W - 60), W - 5]), y = pick([5, int(60, H - 60), H - 5]);
    app.tool.down(at(x, y)); app.flushPending();
    for (let i = 0; i < 2; i++) { app.tool.move(at(x += int(-50, 50), y += int(-50, 50))); app.flushPending(); check(what); }
    app.tool.up(at(x, y)); app.flushPending();
  };
  const rasters = d.layers.filter(l => l.kind === 'raster'), masked = d.layers.filter(l => l.mask);
  const steps: Record<string, () => unknown> = {
    brush: () => { d.setActive(pick(rasters)); d.editMask = false; app.setTool('brush'); drag('under way'); },
    'brush on a mask': () => { if (!masked.length) return; d.setActive(pick(masked)); d.editMask = true; app.setTool('brush'); drag('under way'); },
    'a piece moved': async () => {
      d.setActive(pick(rasters)); d.editMask = false;
      await pp.select({ rect: [int(0, W - 120), int(0, H - 100), 100, 80] });
      app.setTool('move'); drag('under way'); await pp.select(null);
    },
    typing: () => type(['g', 'W'], check),
  };
  for (let i = 0; i < count; i++) {
    const step = pick(Object.keys(steps));
    name = `${i} ${step}`;
    await steps[step]();
    app.flushPending();
    check();
  }
  return { worst, parts };
}, [seed, count, styles] as const);

for (const [seed, styles] of [[1, 0.8], [2, 0.8], [3, 0.8], [4, 0.8], [5, 0.8], [6, 5], [7, 5], [8, 5]]) {
  test(`painted on, typed in and changed in parts, a picture of clipping masks${styles > 1 ? ' with styles' : ''} is what a fresh drawing of it gives (${seed})`, async ({ app }) => {
    // (a busy machine draws in WebKit slowly, styles above all)
    test.setTimeout(styles > 1 ? 240_000 : 120_000);
    const { worst, parts } = await paintIn(app, seed, styles > 1 ? 4 : 8, styles);
    expect(parts, 'pictures compared of which only a part was drawn again').toBeGreaterThan(styles > 1 ? 4 : 8);
    // (a part drawn again by itself is rounded another way than in the whole picture)
    expect(worst.max, `${worst.what}, at ${worst.x}, ${worst.y}`).toBeLessThanOrEqual(3);
  });
}

// (the layers above one in a blend mode were drawn another way where that one does not reach: a level or two apart from the
// whole picture, in a rectangle around the stroke)
// (nor may one that lies wholly beside the base, and shows nowhere, change how the others are drawn)
for (const styled of [true, false]) for (const beside of [false, true]) test(`a stroke beside a layer in a blend mode${beside ? ' that does not meet the base' : ''} changes no level of the clipping mask around it${styled ? ', with a style' : ''}`, async ({ app }) => {
  const apart = await app.evaluate(async ([styled, beside]) => {
    const pp = window.__photopane, app = pp.app, { newRasterLayer } = pp.internals, W = 640, H = 330;
    await pp.newDocument({ width: W, height: H, background: '#ffffff' });
    const d = app.doc!;
    const add = (x: number, y: number, w: number, h: number, colour: string, clipped: boolean) => {
      const l = newRasterLayer('L', w, h, x, y);
      l.content.ctx.fillStyle = colour; l.content.ctx.fillRect(0, 0, w, h);
      d.root.children.push(l); l.parent = d.root; l.clipped = clipped;
      return l;
    };
    const base = add(20, 20, 600, 290, 'rgba(37,142,211,.83)', false);
    if (styled) Object.assign(base.effects.stroke[0], { enabled: true, size: 5 });
    add(beside ? 0 : 30, 40, beside ? 12 : 60, 60, 'rgba(200,90,40,.7)', true).blend = 'multiply';
    add(30, 30, 580, 270, 'rgba(91,203,57,.37)', true).opacity = 0.61;
    const top = add(0, 0, W, H, 'transparent', false);
    app.commit('cmd.newLayer'); app.flushPending();
    const read = () => { const o = document.createElement('canvas'); o.width = W; o.height = H; const g = o.getContext('2d')!; g.drawImage(d.composite(), 0, 0); return g.getImageData(0, 0, W, H).data; };
    read();
    d.setActive(top); app.setTool('brush');
    const at = (x: number, y: number) => ({ x, y, sx: 0, sy: 0, shift: false, alt: false, ctrl: false, button: 0, pressure: 1, pen: false });
    app.tool.down(at(480, 200)); app.tool.move(at(500, 210)); app.tool.up(at(500, 210)); app.flushPending();
    const part = !d.compositeStale, a = read();
    d.invalidate();
    const b = read();
    let worst = 0;
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    return { part, worst };
  }, [styled, beside] as const);
  expect(apart).toEqual({ part: true, worst: 0 });
});
