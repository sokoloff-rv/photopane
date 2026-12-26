// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { defaultEffect, Layer, newRasterLayer, type DropShadowFx, type StrokeFx } from '../../src/core/layer';
import { effectsReach, installEffects } from '../../src/core/effects';
import { emptyPool, heldArea, previews, setPoolLimits } from '../../src/core/render';

/** Reads of pixels made so far (making a layer's effects reads its pixels), and the canvases read. */
let reads = 0;
const readOf = new Set<HTMLCanvasElement>();
beforeAll(() => {
  installFakeCanvas();
  installEffects();
  const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d')!), get = proto.getImageData;
  proto.getImageData = function (this: unknown, ...a: number[]) { reads++; readOf.add((this as { canvas: HTMLCanvasElement }).canvas); return get.apply(this, a); };
});
afterEach(() => { previews.clear(); setPoolLimits(); emptyPool(); });

/** A blue layer over x, y, w × h with an inner stroke of `size` px in red. */
function box(x: number, y: number, w: number, h: number, size = 6) {
  const l = newRasterLayer('Box', w, h, x, y), g = l.content.ctx;
  g.fillStyle = '#0000ff'; g.fillRect(0, 0, w, h);
  l.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true, size, position: 'inside', color: { r: 255, g: 0, b: 0 } } as StrokeFx];
  return l;
}
function inGroup(...ls: Layer[]) {
  const g = new Layer('group', 'Group');
  for (const l of ls) { g.children.push(l); l.parent = g; }
  return g;
}

describe('the area a layer with effects is drawn on', () => {
  const W = 200, H = 100, whole = { x: 0, y: 0, w: W, h: H };
  // (how far an inner stroke of 6 px reaches, with 4 px to spare)
  const reach = 10;

  it('is the picture for a layer that ends within it or right at its edges', () => {
    expect(heldArea(box(20, 20, 50, 50), W, H, null)).toEqual(whole);
    expect(heldArea(box(0, 0, W, H), W, H, null)).toEqual(whole);
  });

  it('takes in what the layer has past the picture\'s edges, as far as its effects reach', () => {
    expect(heldArea(box(-3, 10, 50, 200), W, H, null)).toEqual({ x: -3, y: 0, w: W + 3, h: H + reach });
    expect(heldArea(box(-500, -500, 1200, 1100), W, H, null)).toEqual({ x: -reach, y: -reach, w: W + 2 * reach, h: H + 2 * reach });
  });

  it('is found the same way for a part of the picture in view, at its scale', () => {
    // (the right half of the picture at 50 %: the layer goes on past its left side and its lower side, not the right one)
    const sp = { w: 50, h: 50, sx: 0.5, sy: 0.5, ox: -50, oy: 0 }, r = Math.ceil(reach / 2);
    expect(heldArea(box(0, 0, W, 300), W, H, sp)).toEqual({ x: -r, y: 0, w: 50 + r, h: 50 + r });
  });

  it('counts a group\'s visible layers with their own styles, and anywhere for a layer being transformed', () => {
    const g = inGroup(box(20, 20, 50, 50), box(150, 20, 60, 20));
    g.effects = box(0, 0, 1, 1, 40).effects;
    expect(heldArea(g, W, H, null)).toEqual({ x: 0, y: 0, w: 210 + reach, h: H });
    g.children[1].visible = false;
    expect(heldArea(g, W, H, null)).toEqual(whole);
    previews.set(g.children[0].id, () => {});
    const far = effectsReach(g.effects);
    expect(heldArea(g, W, H, null)).toEqual({ x: -far, y: -far, w: W + 2 * far, h: H + 2 * far });
  });

  it('is no larger than a canvas can be', () => {
    const l = new Layer('raster', 'Large');
    l.effects = box(0, 0, 1, 1).effects;
    previews.set(l.id, () => {});
    expect(heldArea(l, 16384, 16384, null)).toEqual({ x: 0, y: 0, w: 16384, h: 16384 });
  });
});

/** What the row y = 20 of a picture shows from the left: r the stroke, b the layer, a dot nothing. */
function rowOf(d: Doc) {
  const c = d.composite();
  let s = '';
  for (let x = 0; x < d.width; x++) { const [r, , b, a] = pixelOf(c, x, 20); s += !a ? '.' : r > 200 && b < 60 ? 'r' : b > 200 && r < 60 ? 'b' : '?'; }
  return s;
}
function docOf(...ls: Layer[]) {
  const d = new Doc('Test', 60, 40);
  for (const l of ls) { d.root.children.push(l); l.parent = d.root; }
  return d;
}
const row = (...ls: Layer[]) => rowOf(docOf(...ls));

describe('an inner stroke of 6 px next to the picture\'s edge', () => {
  // (its last pixel is half covered)
  it('runs along the edge a layer ends at', () => {
    expect(row(box(0, 0, 30, 40))).toBe('rrrrr?' + 'b'.repeat(18) + '?rrrrr' + '.'.repeat(30));
    expect(row(box(0, 0, 60, 40))).toBe('rrrrr?' + 'b'.repeat(48) + '?rrrrr');
  });
  it('shows as much of it as comes in from an edge past the picture\'s', () => {
    expect(row(box(-3, -30, 40, 100))).toBe('rr?' + 'b'.repeat(28) + '?rrrrr' + '.'.repeat(23));
    expect(row(box(-30, -30, 200, 100))).toBe('b'.repeat(60));
  });
  it('and so on a group', () => {
    const plain = (x: number, w: number) => { const l = box(x, 0, w, 40); l.effects.stroke[0].enabled = false; return l; };
    const g = inGroup(plain(-3, 20), plain(17, 20));
    g.effects = box(0, 0, 1, 1).effects;
    expect(row(g)).toBe('rr?' + 'b'.repeat(28) + '?rrrrr' + '.'.repeat(23));
  });
});

describe('an outer stroke of 6 px next to the picture\'s edge', () => {
  const outer = (x: number, y: number, w: number, h: number, position: StrokeFx['position'] = 'outside') => {
    const l = box(x, y, w, h);
    l.effects.stroke[0].position = position;
    return l;
  };
  /** A layer far past every edge, emptied from x0 to x1 (in the picture) over the picture's height. */
  const emptied = (x0: number, x1: number, position?: StrokeFx['position']) => {
    const l = outer(-30, -30, 120, 100, position);
    l.content.ctx.clearRect(x0 + 30, 30, x1 - x0, 40);
    return l;
  };
  // (its last pixel is half covered: seen as red here, over nothing)
  it('does not come in from what lies past an edge the layer is emptied up to', () => {
    expect(row(emptied(0, 30))).toBe('.'.repeat(24) + 'r'.repeat(6) + 'b'.repeat(30));
    expect(row(emptied(30, 60))).toBe('b'.repeat(30) + 'r'.repeat(6) + '.'.repeat(24));
    // (a center stroke: 3 px outside, 3 within, both along the edge of what is left alone)
    expect(row(emptied(0, 30, 'center'))).toMatch(/^\.{26,27}r{5,6}\??b{27,28}$/);
    // (upwards and downwards too: emptied over the whole picture, nothing is left in it)
    expect(row(emptied(0, 60))).toBe('.'.repeat(60));
  });
  it('comes in along with the layer where it crosses the edge, and not from a layer wholly past it', () => {
    expect(row(outer(-20, 5, 40, 13))).toBe('r'.repeat(25) + '.'.repeat(35));
    expect(row(outer(-20, 0, 18, 40))).toBe('.'.repeat(60));
  });
  it('is made anew when the picture\'s edge moves and the layer does not', () => {
    // (emptied up to the right edge; the picture then made 3 px wider, the layer 6 px past its first edge)
    const l = outer(-30, -30, 96, 100), d = docOf(l);
    l.content.ctx.clearRect(40 + 30, 30, 20, 40);
    const was = rowOf(d);
    expect(was).toBe('b'.repeat(40) + 'r'.repeat(6) + '.'.repeat(14));
    d.width = 63; d.invalidate();
    expect(rowOf(d)).toBe('b'.repeat(40) + 'r'.repeat(6) + '.'.repeat(8) + 'r'.repeat(6) + 'bbb');
    d.width = 60; d.invalidate();
    expect(rowOf(d)).toBe(was);
  });
});

it('the effects made for the full picture serve its preview while the layer stays as it is, past the picture\'s edge too', () => {
  const d = new Doc('Test', 60, 40), l = box(-20, -3, 50, 100);
  d.root.children.push(l); l.parent = d.root;
  const seen = (c: HTMLCanvasElement, x: number) => pixelOf(c, x, 1);
  const full = d.composite(), want = [5, 24, 29, 40].map(x => seen(full, x));
  reads = 0;
  const part = { w: 45, h: 30, sx: 1, sy: 1, ox: -5, oy: 0 };
  expect([0, 19, 24, 35].map(x => seen(d.previewComposite(part), x))).toEqual(want);
  expect(reads, 'the four pixels read here, none by the effects').toBe(4);
  l.touch(); d.invalidate();
  reads = 0;
  expect([0, 19, 24, 35].map(x => seen(d.previewComposite(part), x))).toEqual(want);
  expect(reads, 'changed: made anew').toBeGreaterThan(4);
});

it('a brush on a large picture makes no canvas anew for the layers with a style past its edges, each by its own amount', () => {
  // (the least the pool keeps lowered: a picture of 1.5 megapixels shows what one of 24 does with the usual one)
  setPoolLimits({ pool: 1 });
  const W = 1500, H = 1000, d = new Doc('Test', W, H);
  const add = (l: Layer) => { d.root.children.push(l); l.parent = d.root; return l; };
  for (const l of [box(-3, 100, 60, 40), box(300, -9, 60, 40), box(W - 50, 200, 60, 40), box(500, H - 33, 60, 40), box(-20, H - 30, 60, 40)]) add(l);
  // (one with a shadow that reaches further than a step of the room, past both sides)
  const wide = add(box(-200, 500, W + 400, 20));
  wide.effects.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, spread: 0, size: 0, distance: 170 } as DropShadowFx];
  const top = add(newRasterLayer('Paint', W, H, 0, 0));
  d.composite();
  const make = document.createElement.bind(document);
  let made = 0;
  const dab = (x: number) => {
    top.content.ctx.fillStyle = '#00ff00'; top.content.ctx.fillRect(x, 300, 10, 10); top.touch();
    d.invalidateRect({ x, y: 300, w: 10, h: 10 });
    d.composite();
  };
  dab(700);
  document.createElement = ((tag: string, o?: ElementCreationOptions) => { if (tag === 'canvas') made++; return make(tag, o); }) as typeof document.createElement;
  try { dab(720); dab(740); } finally { document.createElement = make; }
  expect(made).toBe(0);
  expect(pixelOf(d.composite(), 745, 305)).toEqual([0, 255, 0, 255]);
}, 30_000);

describe('a layer with effects while it is transformed', () => {
  // (with a video card, a canvas read twice is kept in the computer's own memory from then on: the layer, however large,
  // was brought there to be drawn on it for every step of a corner dragged)
  it('is looked for on a copy: the canvas it is drawn on is not read', () => {
    const l = box(10, 10, 30, 25), d = docOf(l), drawn = new Set<HTMLCanvasElement>();
    let x = 10;
    previews.set(l.id, g => { drawn.add(g.canvas as HTMLCanvasElement); g.drawImage(l.canvas, x, 10); });
    readOf.clear();
    const sp = { w: 60, h: 40, sx: 1, sy: 1, ox: 0, oy: 0 }, line = (c: HTMLCanvasElement) => { let s = ''; for (let i = 0; i < 60; i++) { const [r, , b, a] = pixelOf(c, i, 20); s += !a ? '.' : r > 200 && b < 60 ? 'r' : b > 200 && r < 60 ? 'b' : '?'; } return s; };
    for (x of [12, 20, -4]) {
      const at = '.'.repeat(Math.max(0, x)) + ('rrrrr?' + 'b'.repeat(18) + '?rrrrr').slice(Math.max(0, -x));
      d.invalidate();
      expect(line(d.previewComposite(sp))).toBe(at.padEnd(60, '.'));
      expect(rowOf(d)).toBe(at.padEnd(60, '.'));
    }
    expect(readOf.size).toBeGreaterThan(0);
    expect([...drawn].filter(c => readOf.has(c))).toHaveLength(0);
  });

  it('shows nothing where the transform leaves nothing of it', () => {
    const l = box(10, 10, 30, 25), d = docOf(l);
    previews.set(l.id, () => {});
    d.invalidate();
    expect(rowOf(d)).toBe('.'.repeat(60));
  });
});
