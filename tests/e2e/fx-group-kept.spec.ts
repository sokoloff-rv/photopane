import { test, expect, clickAt, dialog, drag, pixel } from './helpers';
import type { Page } from '@playwright/test';

/*
 * The style of a group is remembered while nothing in the group changes (contentKey in core/effects.ts). Whatever is
 * done to a picture, it has to stay what a fresh drawing of the same layers gives, with nothing remembered: random
 * pictures (groups in groups with styles, clipping masks, masks, modes, text, layers past the picture's edges) are
 * changed at random, as the program changes them, and compared after every change and while it is under way.
 */

/**
 * A random picture (of `seed`) taken through random changes; the largest difference, in levels, and where it was.
 * `preview`: what is compared is not the picture but the screen's preview of a part of it, at one of these scales.
 */
const chain = (app: Page, seed: number, count: number, preview: false | number[]) => app.evaluate(async ([seed, count, preview]) => {
  const pp = window.__photopane, app = pp.app, { Doc, Layer, newRasterLayer, defaultEffects, defaultEffect } = pp.internals;
  type L = InstanceType<typeof Layer>;
  let r = seed;
  const rnd = () => { r = (r + 0x6D2B79F5) | 0; let t = Math.imul(r ^ (r >>> 15), 1 | r); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), pick = <T,>(l: readonly T[]) => l[int(0, l.length - 1)], chance = (p: number) => rnd() < p;
  const color = () => ({ r: int(0, 255), g: int(0, 255), b: int(0, 255) }), css = () => `rgba(${int(0, 255)},${int(0, 255)},${int(0, 255)},${pick([1, 1, 0.5])})`;
  const MODES = ['normal', 'normal', 'multiply', 'screen', 'overlay', 'difference'] as const;
  await pp.newDocument({ width: 150, height: 110, background: chance(0.5) ? '#ffffff' : null });
  const d = app.doc!;

  const style = (l: L) => {
    l.effects = defaultEffects();
    const fx = l.effects as unknown as Record<string, unknown>;
    for (let i = int(1, 3); i > 0; i--) {
      const k = pick(['dropShadow', 'stroke', 'innerShadow', 'outerGlow', 'innerGlow', 'satin', 'bevel', 'colorOverlay', 'gradientOverlay'] as const);
      const v = { ...defaultEffect(k), enabled: true, opacity: pick([1, 0.6]), ...(k === 'gradientOverlay' ? {} : { color: color() }), ...(k === 'bevel' ? {} : { blend: pick(MODES) }) } as Record<string, unknown>;
      if ('size' in v) v.size = int(1, 9);
      if (k === 'stroke') Object.assign(v, { position: pick(['inside', 'outside', 'center']), fill: pick(['color', 'gradient']) });
      fx[k] = Array.isArray(fx[k]) ? [v] : v;
    }
  };
  const mask = (l: L) => {
    const m = l.addMask(d.width, d.height, pick([0, 255] as const)), g = m.ctx;
    g.clearRect(int(0, 100), int(0, 80), 50, 40); g.fillStyle = 'rgba(255,255,255,.6)'; g.fillRect(int(0, 100), int(0, 80), 60, 50);
  };
  const props = (l: L, first: boolean) => {
    if (l.isGroup) l.blend = pick(['pass-through', 'normal', 'multiply'] as const); else if (chance(0.4)) l.blend = pick(MODES);
    if (chance(0.3)) l.opacity = 0.6;
    if (!first && chance(0.35)) l.clipped = true;
    if (l.isGroup ? chance(0.7) : !preview && chance(0.3)) style(l);
    if (chance(0.25)) mask(l);
  };
  const put = (l: L, into: L) => { into.children.push(l); l.parent = into; props(l, into.children.length === 1); };
  const raster = (into: L) => {
    const w = int(15, 120), h = int(15, 90), l = newRasterLayer('L', w, h, int(-30, 130), int(-30, 90)), g = l.content.ctx;
    g.fillStyle = css(); g.fillRect(0, 0, w, h * rnd()); g.fillStyle = css(); g.beginPath(); g.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 7); g.fill();
    put(l, into);
  };
  const tree = (into: L, depth: number) => {
    for (let i = int(2, 3); i > 0; i--) if (depth && chance(0.45)) { const g = new Layer('group', 'G'); put(g, into); tree(g, depth - 1); } else raster(into);
  };
  const type = async (l: L, letters: string[], each = () => {}) => {
    d.setActive(l); d.editMask = false;
    app.setTool('text'); app.tool.keydown!(new KeyboardEvent('keydown', { key: 'Enter' }));
    const ta = document.querySelector<HTMLTextAreaElement>('.text-input-proxy')!;
    for (const s of letters) { ta.setRangeText(s, ta.value.length, ta.value.length, 'end'); ta.dispatchEvent(new InputEvent('input')); app.flushPending(); each(); }
    app.tool.finish(); app.flushPending();
  };
  const G = new Layer('group', 'G'), T = new Layer('text', 'T');
  tree(d.root, 2);
  put(G, d.root); if (!d.layers.some(l => l.isGroup && l.effects.stroke[0].enabled)) style(G);
  raster(G);
  T.text = { text: 'Ab', font: 'Arial', size: 30, ax: 20, ay: 40, color: color(), bold: false, italic: false, underline: false, align: 'left', leading: 1.2, tracking: 0, box: null };
  put(T, pick([G, d.root]));
  await type(T, ['c']);
  app.commit('cmd.newLayer'); app.flushPending();

  /** The same layers in a document of their own, of which nothing is remembered (the pixels are shared). */
  const fresh = () => {
    const f = new Doc('Fresh', d.width, d.height);
    const copy = (l: L, p: L): L => {
      const { id, content, visible, opacity, fillOpacity, blend, clipped, mask, effects } = l, c = new Layer(l.kind, l.name);
      Object.assign(c, { id, content, visible, opacity, fillOpacity, blend, clipped, mask, effects, parent: p });
      c.children = l.children.map(x => copy(x, c));
      return c;
    };
    f.root.children = d.root.children.map(l => copy(l, f.root));
    return f;
  };
  const read = (c: HTMLCanvasElement) => { const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; const g = o.getContext('2d')!; g.drawImage(c, 0, 0); return g.getImageData(0, 0, o.width, o.height).data; };
  /** The difference of value i of two pictures in premultiplied levels: at an alpha of 1 a whole channel is one level. */
  const apart = (a: Uint8ClampedArray, b: Uint8ClampedArray, i: number) => Math.round((i & 3) === 3 ? Math.abs(a[i] - b[i]) : Math.abs(a[i] * a[i | 3] - b[i] * b[i | 3]) / 255);
  const worst = { max: 0, what: '', x: 0, y: 0 };
  let compared = 0, name = '';
  const compare = (what: string, a: Uint8ClampedArray, b: Uint8ClampedArray, w: number) => {
    compared++;
    for (let i = 0; i < a.length; i++) { const v = apart(a, b, i); if (v > worst.max) Object.assign(worst, { max: v, what: `${name} ${what}`, x: (i >> 2) % w, y: Math.floor((i >> 2) / w) }); }
  };
  // (the screen's preview in its third frame unchanged, once its layers are drawn from their reduced copies)
  const third = (x: typeof d, k: number) => {
    const sp = { w: Math.round(x.width * k * 0.8), h: Math.round(x.height * k), sx: k, sy: k, ox: -Math.round(20 * k), oy: 0 };
    x.previewComposite(sp); x.version++; x.previewComposite(sp); x.version++;
    return x.previewComposite(sp);
  };
  const check = (what = '') => {
    const f = fresh();
    if (preview) { const k = pick(preview); if (chance(0.5)) d.composite(); compare(`${what} at ${k}`, read(third(d, k)), read(third(f, k)), Math.round(d.width * k * 0.8)); }
    else compare(what, read(d.composite()), read(f.composite()), d.width);
  };

  const at = (x: number, y: number) => ({ x, y, sx: 0, sy: 0, shift: false, alt: false, ctrl: false, button: 0, pressure: 1, pen: false });
  const drag = (what: string) => {
    let x = int(20, 120), y = int(20, 90);
    app.tool.down(at(x, y));
    for (let i = 0; i < 3; i++) { app.tool.move(at(x += int(-25, 25), y += int(-25, 25))); app.flushPending(); check(what); }
    if (chance(0.2)) app.tool.cancel(); else app.tool.up(at(x, y));
  };
  const rasters = () => d.layers.filter(l => l.kind === 'raster'), choose = (l: L, mask = false) => { d.setActive(l); d.editMask = mask && !!l.mask; };
  const steps: Record<string, () => unknown> = {
    brush: () => { choose(pick(rasters())); app.setTool('brush'); drag('under way'); },
    'brush on a mask': () => { const l = d.layers.find(l => l.mask); if (l) { choose(l, true); app.setTool('brush'); drag('under way'); } },
    move: () => { choose(pick(d.layers)); app.setTool('move'); drag('under way'); },
    typing: () => { const l = d.layers.find(l => l.kind === 'text'); return l?.effectiveVisible && type(l, ['g', 'W'], () => check('a letter')); },
    visibility: () => { const l = pick(d.layers); l.visible = !l.visible; l.touch(); app.commit('h.layerProps'); },
    opacity: () => { const l = pick(d.layers); l.opacity = pick([1, 0.7, 0.3]); l.touch(); app.commit('h.layerProps'); },
    mode: () => { const l = pick(d.layers); l.blend = l.isGroup ? pick(['pass-through', 'normal', 'screen'] as const) : pick(MODES); l.touch(); app.commit('h.layerProps'); },
    clipping: () => { const l = pick(d.layers); l.clipped = !l.clipped && l.parent!.children.indexOf(l) > 0; l.touch(); app.commit('cmd.clipMask'); },
    mask: () => { const l = pick(d.layers); if (l.mask) { l.mask.enabled = !l.mask.enabled; l.touch(); } else mask(l); app.commit('cmd.layerMask'); },
    order: () => { const l = pick(d.layers), into = pick([d.root, ...d.layers.filter(l => l.isGroup)]); d.move(l, into, int(0, into.children.length)); app.commit('h.layerOrder'); },
    'a style': () => { const l = pick(d.layers.filter(l => l.isGroup || !preview)); style(l); l.touch(); app.commit('cmd.layerStyle'); },
    'the styles switched': () => { const l = pick(d.layers.filter(l => l.isGroup)); if (l.effects.disabled) delete l.effects.disabled; else l.effects.disabled = true; l.touch(); app.commit('h.layerProps'); },
    'Free Transform': () => {
      choose(pick(d.layers)); app.run('freeTransform');
      for (const key of ['ArrowLeft', 'ArrowDown']) { app.tool.keydown!(new KeyboardEvent('keydown', { key, shiftKey: true })); app.flushPending(); check('under way'); }
      app.tool.keydown!(new KeyboardEvent('keydown', { key: pick(['Enter', 'Escape']) }));
    },
    undo: () => { for (let i = int(1, 3); i > 0 && d.history.index > 2; i--) app.run('undo'); },
    redo: () => { for (let i = int(1, 3); i > 0 && d.history.canRedo; i--) app.run('redo'); },
    'Image Size': () => { const k = pick([0.8, 1.25]); pp.internals.docdialogs.resizeDocument(d, Math.round(d.width * k), Math.round(d.height * k), 'bicubic'); app.commit('cmd.imageSize'); },
  };
  check('opened');
  for (let i = 0; i < count; i++) {
    name = `${i} ${pick(Object.keys(steps))}`;
    await steps[name.replace(/^\d+ /, '')]();
    if (app.tool.busy()) app.tool.cancel();
    app.flushPending();
    check();
  }
  return { worst, compared };
}, [seed, count, preview] as const);

for (const [what, preview, seeds] of [['the picture', false, [1, 2, 3, 4]], ['the preview shown while it changes', true, [11, 12, 13]]] as const) for (const seed of seeds) {
  test(`${what} is what a fresh drawing of its layers gives, whatever is done to a picture of groups with styles (${seed})`, async ({ app, browserName }) => {
    // (reduced, WebKit draws the same layers twice not quite alike: there the preview is compared at full size only)
    // (a busy machine draws in WebKit slowly)
    test.setTimeout(120_000);
    const { worst, compared } = await chain(app, seed, 18, preview && (browserName === 'webkit' ? [1] : [0.25, 0.4, 0.5, 1]));
    expect(compared).toBeGreaterThan(18);
    // (a part drawn again by itself is rounded another way than in the whole picture)
    expect(worst.max, `${worst.what}, at ${worst.x}, ${worst.y}`).toBeLessThanOrEqual(3);
  });
}

test.describe('beside and in a group with a style', () => {
  /** A 700 × 500 picture: a group with a shadow and a stroke holding a large blue box, and an empty layer and a text above it. */
  const picture = (app: Page) => app.evaluate(async () => {
    const pp = window.__photopane, d = await pp.newDocument({ width: 700, height: 500 }).then(() => pp.app.doc!);
    await pp.addLayer({ name: 'Box', x: 60, y: 60, width: 580, height: 380, fill: 'rgb(30, 60, 200)' });
    await pp.run('groupLayers');
    await pp.setLayer(undefined, { name: 'Styled', effects: { dropShadow: [{ enabled: true, size: 20, distance: 10 }], stroke: [{ enabled: true, size: 6 }] } });
    d.active!.expanded = false;
    await pp.addLayer({ name: 'Paint' });
    await pp.addLayer({ name: 'Square', x: 300, y: 200, width: 60, height: 60, fill: 'rgb(200, 60, 30)' });
    // (how many large areas of pixels are read: what a style is made from is)
    const w = window as unknown as { __made: number }, proto = CanvasRenderingContext2D.prototype, get = proto.getImageData;
    w.__made = 0;
    proto.getImageData = function (this: CanvasRenderingContext2D, x: number, y: number, a: number, b: number, o?: ImageDataSettings) { if (a > 590 && b > 390) w.__made++; return get.call(this, x, y, a, b, o); };
  });
  /** How many such areas have been read since this was asked last. */
  const made = (app: Page) => app.evaluate(async () => { await window.__photopane.settle(); const w = window as unknown as { __made: number }, n = w.__made; w.__made = 0; return n; });
  /** The exact picture is on the screen again. */
  const rest = (app: Page) => expect.poll(() => app.evaluate(() => { const v = window.__photopane.app.viewport; return !v.previewing && !window.__photopane.app.doc!.compositeStale; })).toBe(true);
  const choose = (app: Page, name: string) => app.evaluate(n => window.__photopane.setActiveLayer(window.__photopane.layers().find(l => l.name === n)!.id), name);

  test('letters typed, a brush stroke and a layer moved do not make the group\'s style again', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => { const d = window.__photopane.app.doc!; d.layers.find(l => l.name === 'Box')!.touch(); d.invalidate(); d.composite(); });
    expect(await made(app), 'the layer in the group changed').toBeGreaterThan(0);
    await app.keyboard.press('t');
    await clickAt(app, 200, 150);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    /**
     * Done four times over, it makes the style once at most (three such areas are read for it): the quick preview, at the
     * screen's size, has one for itself, made as it first shows, and when that is depends on how fast the machine draws.
     */
    const once = async (what: string, act: (k: number) => Promise<unknown>) => {
      await rest(app);
      await made(app);
      let n = 0;
      for (let k = 0; k < 4; k++) { await act(k); await rest(app); n += await made(app); }
      expect(n, what).toBeLessThanOrEqual(3);
    };
    await once('letters', k => app.keyboard.type(['Abc', 'def', 'ghi', 'jkl'][k]));
    await app.keyboard.press('ControlOrMeta+Enter');
    await choose(app, 'Paint');
    await app.keyboard.press('b');
    await once('strokes', k => drag(app, [100, 100 + k * 40], [400, 300 - k * 40]));
    await choose(app, 'Square');
    await app.keyboard.press('v');
    await once('moves', k => (k % 2 ? drag(app, [420, 260], [330, 230]) : drag(app, [330, 230], [420, 260])));
    await drag(app, [330, 230], [330, 330]);
    await rest(app);
    expect(await pixel(app, 310, 310)).toEqual([200, 60, 30, 255]);
  });

  test('a correction of a layer in the group shows while its window is open, goes with Cancel and stays with OK', async ({ app }) => {
    await picture(app);
    await rest(app);
    await choose(app, 'Box');
    const shown = () => app.evaluate(() => {
      const v = window.__photopane.app.viewport, p = v.toScreen(100, 400);
      return [...v.main.getContext('2d')!.getImageData(Math.floor(p.x * v.dpr), Math.floor(p.y * v.dpr), 1, 1).data].slice(0, 3).join();
    });
    const invert = async () => { await app.evaluate(() => window.__photopane.run('invert')); await expect.poll(shown).toBe('225,195,55'); await rest(app); expect(await shown()).toBe('225,195,55'); };
    await invert();
    await dialog(app, 'Invert').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(shown).toBe('30,60,200');
    await rest(app);
    expect(await pixel(app, 100, 400)).toEqual([30, 60, 200, 255]);
    await invert();
    await dialog(app, 'Invert').getByRole('button', { name: 'OK', exact: true }).click();
    await rest(app);
    expect(await pixel(app, 100, 400)).toEqual([225, 195, 55, 255]);
    await app.evaluate(() => window.__photopane.undo());
    expect(await pixel(app, 100, 400)).toEqual([30, 60, 200, 255]);
  });
});
