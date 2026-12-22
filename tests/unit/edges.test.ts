// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { Layer, newRasterLayer } from '../../src/core/layer';
import { scanBounds, pixelBounds, edgesOf, groupReveal, refineRough, hasRough, canvasBounds, pixelsChanged, AlphaReader } from '../../src/core/edges';
import { visibleBoxes } from '../../src/core/snapgeometry';
import type { Rect } from '../../src/core/util';

beforeAll(() => installFakeCanvas());

/** Reads of the layers' pixels (and the masks') made since `from`: counted on the canvases' getImageData. */
let reads = 0;
beforeAll(() => {
  const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d')!);
  const get = proto.getImageData;
  proto.getImageData = function (this: unknown, ...a: number[]) { reads++; return get.apply(this, a); };
});

/**
 * A reader over a w × h block where the pixels for which `on(x, y)` holds are opaque (document coordinates from 0, 0),
 * counting what it is asked to read.
 */
function block(w: number, h: number, on: (x: number, y: number) => boolean) {
  const log: Rect[] = [];
  const read: AlphaReader = (x, y, rw, rh) => {
    log.push({ x, y, w: rw, h: rh });
    expect(x >= 0 && y >= 0 && x + rw <= w && y + rh <= h, 'reads only within the region').toBe(true);
    const a = new Uint8ClampedArray(rw * rh * 4);
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) if (on(x + i, y + j)) a[(j * rw + i) * 4 + 3] = 255;
    return a;
  };
  return { read, log, pixels: () => log.reduce((s, r) => s + r.w * r.h, 0) };
}

describe('the box around the pixels of a region', () => {
  it('is null for an empty region, and for one with no pixels', () => {
    expect(scanBounds(block(10, 10, () => false).read, { x: 0, y: 0, w: 0, h: 10 })).toBeNull();
    expect(scanBounds(block(40, 30, () => false).read, { x: 0, y: 0, w: 40, h: 30 })).toBeNull();
    // (a large one, read in strips)
    expect(scanBounds(block(1500, 1000, () => false).read, { x: 0, y: 0, w: 1500, h: 1000 })).toBeNull();
  });

  it('is one pixel around a single pixel, wherever it is, in a small region and in a large one', () => {
    for (const [W, H] of [[40, 30], [1500, 1000]]) {
      for (const [px, py] of [[0, 0], [W - 1, H - 1], [W - 1, 0], [0, H - 1], [Math.floor(W / 2), Math.floor(H / 3)]]) {
        const b = block(W, H, (x, y) => x === px && y === py);
        expect(scanBounds(b.read, { x: 0, y: 0, w: W, h: H }), `${W}×${H}, pixel at ${px}, ${py}`).toEqual({ x: px, y: py, w: 1, h: 1 });
      }
    }
  });

  it('is found in a region above or left of the picture (negative coordinates), small and large', () => {
    /** A reader over a w × h block whose top left corner is at document point ox, oy. */
    const at = (ox: number, oy: number, w: number, h: number, on: (x: number, y: number) => boolean): AlphaReader => (x, y, rw, rh) => {
      expect(x >= ox && y >= oy && x + rw <= ox + w && y + rh <= oy + h, 'reads only within the region').toBe(true);
      const a = new Uint8ClampedArray(rw * rh * 4);
      for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) if (on(x + i, y + j)) a[(j * rw + i) * 4 + 3] = 255;
      return a;
    };
    for (const [W, H] of [[40, 30], [1600, 1000]]) {
      // the region crossing the picture's top, its left, both; wholly above it, wholly left of it
      for (const [ox, oy] of [[0, -10], [-10, 0], [-10, -10], [0, -H - 5], [-W - 5, 0]]) {
        const all = { x: ox, y: oy, w: W, h: H };
        expect(scanBounds(at(ox, oy, W, H, () => true), all), `${W}×${H} at ${ox}, ${oy}, full`).toEqual(all);
        expect(scanBounds(at(ox, oy, W, H, () => false), all), `${W}×${H} at ${ox}, ${oy}, empty`).toBeNull();
        // a rectangle inside it: rows and columns on both sides of 0 where the region crosses it
        const r = { x: ox + 3, y: oy + 2, w: W - 7, h: H - 5 };
        const inR = (x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        expect(scanBounds(at(ox, oy, W, H, inR), all), `${W}×${H} at ${ox}, ${oy}, a rectangle`).toEqual(r);
        // a single pixel in the last row
        const px = { x: ox + Math.floor(W / 2), y: oy + H - 1, w: 1, h: 1 };
        expect(scanBounds(at(ox, oy, W, H, (x, y) => x === px.x && y === px.y), all), `${W}×${H} at ${ox}, ${oy}, a pixel`).toEqual(px);
      }
    }
  });

  it('goes around a shape, its widest part in the rows between the top and the bottom', () => {
    // a diamond: its left and right corners are on its middle row, which neither the top nor the bottom strip reads
    const cx = 700, cy = 500, r = 300;
    const b = block(1500, 1000, (x, y) => Math.abs(x - cx) + Math.abs(y - cy) <= r);
    expect(scanBounds(b.read, { x: 0, y: 0, w: 1500, h: 1000 })).toEqual({ x: cx - r, y: cy - r, w: 2 * r + 1, h: 2 * r + 1 });
    // a region within the block: the box is cut to it (the top corner, at x = 700, is outside it)
    const c = block(1500, 1000, (x, y) => Math.abs(x - cx) + Math.abs(y - cy) <= r);
    expect(scanBounds(c.read, { x: 100, y: 100, w: 600, h: 500 })).toEqual({ x: 400, y: 201, w: 300, h: 399 });
  });

  it('reads two thin strips of a large region that its pixels fill', () => {
    const b = block(1500, 1000, () => true);
    expect(scanBounds(b.read, { x: 0, y: 0, w: 1500, h: 1000 })).toEqual({ x: 0, y: 0, w: 1500, h: 1000 });
    expect(b.log.length).toBe(2);
    expect(b.pixels()).toBeLessThanOrEqual(2 * 16 * 1500);
    expect(b.log.every(r => r.x === 0 && r.w === 1500), 'whole rows only').toBe(true);
  });

  it('reads a large region about once for a small shape in its middle', () => {
    const b = block(1500, 1000, (x, y) => x >= 900 && x < 950 && y >= 400 && y < 420);
    expect(scanBounds(b.read, { x: 0, y: 0, w: 1500, h: 1000 })).toEqual({ x: 900, y: 400, w: 50, h: 20 });
    expect(b.pixels()).toBeLessThanOrEqual(1500 * 1000 * 1.1);
  });

  it('of a canvas: its own coordinates', () => {
    const c = document.createElement('canvas');
    c.width = 30; c.height = 20;
    const g = c.getContext('2d')!;
    expect(canvasBounds(c)).toBeNull();
    g.fillStyle = '#f00'; g.fillRect(3, 4, 5, 6);
    expect(canvasBounds(c)).toEqual({ x: 3, y: 4, w: 5, h: 6 });
  });
});

/** A 200 × 100 document and a layer on it, empty, `w × h` at x, y. */
function setup(w = 200, h = 100, x = 0, y = 0) {
  const d = new Doc('T', 200, 100);
  const l = d.add(newRasterLayer('L', w, h, x, y));
  return { d, l };
}
/** Pixels drawn on a layer as a tool does: its version raised, and the document told which part changed. */
function paint(d: Doc, l: Layer, r: Rect, color = '#c33') {
  const g = l.content.ctx;
  if (color === 'erase') g.clearRect(r.x - l.x, r.y - l.y, r.w, r.h);
  else { g.fillStyle = color; g.fillRect(r.x - l.x, r.y - l.y, r.w, r.h); }
  l.content.markDirtyDoc(r);
  l.touch();
  d.invalidateRect(r);
}

describe('the box around a layer\'s pixels', () => {
  it('is null for an empty layer, around a single pixel, around a shape, in document coordinates', () => {
    const { d, l } = setup(100, 80, 30, 10);
    expect(pixelBounds(l, d)).toBeNull();
    paint(d, l, { x: 50, y: 20, w: 1, h: 1 });
    expect(pixelBounds(l, d)).toEqual({ x: 50, y: 20, w: 1, h: 1 });
    paint(d, l, { x: 40, y: 30, w: 20, h: 10 });
    expect(pixelBounds(l, d)).toEqual({ x: 40, y: 20, w: 20, h: 20 });
  });

  it('takes the layer\'s mask into account while it is on: what it hides has no frame', () => {
    const { d, l } = setup();
    paint(d, l, { x: 20, y: 20, w: 100, h: 50 });
    const m = l.addMask(200, 100, 255);
    // the mask hides the left half of the shape
    m.ctx.clearRect(0, 0, 70, 100); l.touch(); d.invalidate();
    expect(pixelBounds(l, d)).toEqual({ x: 70, y: 20, w: 50, h: 50 });
    m.enabled = false; l.touch();
    expect(pixelBounds(l, d)).toEqual({ x: 20, y: 20, w: 100, h: 50 });
    // a mask that hides all beyond its canvas, revealing a part of the shape only
    const h = new Doc('H', 200, 100), k = h.add(newRasterLayer('K', 200, 100));
    paint(h, k, { x: 20, y: 20, w: 100, h: 50 });
    k.addMask(200, 100, 255);
    const n = k.mask!;
    n.canvas.width = 10; n.canvas.height = 10; n.x = 100; n.y = 30; n.fill = 0;
    n.ctx.fillStyle = '#fff'; n.ctx.fillRect(0, 0, 10, 10); k.touch(); h.invalidate();
    expect(pixelBounds(k, h)).toEqual({ x: 100, y: 30, w: 10, h: 10 });
  });

  it('of a group: around its visible layers, within what its mask reveals', () => {
    const d = new Doc('G', 200, 100);
    const g = d.add(new Layer('group', 'G'));
    const a = d.add(newRasterLayer('A', 200, 100), g, true), b = d.add(newRasterLayer('B', 200, 100), g, true);
    const c = d.add(newRasterLayer('C', 200, 100), g, true);
    paint(d, a, { x: 10, y: 10, w: 10, h: 10 });
    paint(d, b, { x: 150, y: 60, w: 20, h: 30 });
    paint(d, c, { x: 100, y: 0, w: 5, h: 5 });
    c.visible = false;
    expect(edgesOf(g, d)).toEqual({ x: 10, y: 10, w: 160, h: 80 });
    expect(edgesOf(c, d), 'a hidden layer\'s own box is still known (the caller asks about visibility)').toEqual({ x: 100, y: 0, w: 5, h: 5 });
    // its mask hides the right part
    const m = g.addMask(200, 100, 255);
    m.ctx.clearRect(120, 0, 80, 100); g.touch(); d.invalidate();
    expect(edgesOf(g, d)).toEqual({ x: 10, y: 10, w: 110, h: 80 });
    // an empty group
    const e = d.add(new Layer('group', 'E'));
    expect(edgesOf(e, d)).toBeNull();
    // a layer under a tool's preview: where the tool shows it
    expect(edgesOf(g, d, { leaf: (x, own) => (x === a ? { x: 0, y: 0, w: 1, h: 1 } : own) })).toEqual({ x: 0, y: 0, w: 120, h: 90 });
  });

  it('of a group a tool shows elsewhere, its mask with it, is what the mask leaves of it, there', () => {
    const d = new Doc('G', 200, 100);
    const g = d.add(new Layer('group', 'G'));
    const a = d.add(newRasterLayer('A', 200, 100), g, true);
    paint(d, a, { x: 10, y: 10, w: 100, h: 80 });
    const m = g.addMask(200, 100, 255);
    m.ctx.clearRect(60, 0, 140, 100); g.touch(); d.invalidate();
    expect(edgesOf(g, d)).toEqual({ x: 10, y: 10, w: 50, h: 80 });
    // moved by 90 to the right (the mask itself still lies where it was: it would cut the layer to nothing there)
    const leaf = (x: Layer, own: Rect | null) => own && { ...own, x: own.x + 90 };
    expect(edgesOf(g, d, { leaf, away: x => x === g })).toEqual({ x: 100, y: 10, w: 50, h: 80 });
    // a group left where it is, a layer in it moved: its mask cuts the layer where the mask lies
    expect(edgesOf(g, d, { leaf: (x, own) => own && { ...own, x: own.x + 20 }, away: () => false })).toEqual({ x: 30, y: 10, w: 30, h: 80 });
  });
});

// (one of them reached past the mask's canvas, and the mask cut none of them: a guide stuck to the hidden one)
describe('a group\'s mask, with one of its layers reaching past the mask\'s canvas', () => {
  /**
   * A 400 × 300 picture: a group of A (100…160) and B (370…410, past the picture's right edge), both 80…120 high, its
   * mask hiding the picture's left 350 pixels and showing all beyond its canvas.
   */
  function masked() {
    const d = new Doc('G', 400, 300);
    const g = d.add(new Layer('group', 'G'));
    const a = d.add(newRasterLayer('A', 400, 300), g, true), b = d.add(newRasterLayer('B', 60, 300, 370, 0), g, true);
    paint(d, a, { x: 100, y: 80, w: 60, h: 40 });
    paint(d, b, { x: 370, y: 80, w: 40, h: 40 });
    const m = g.addMask(400, 300, 255);
    expect(m.bounds()).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    m.ctx.clearRect(0, 0, 350, 300); g.touch(); d.invalidate();
    return { d, g, a, b };
  }

  it('cuts each layer by itself: the one within the canvas is hidden, the one reaching past it keeps that part', () => {
    const { d, g, a, b } = masked();
    expect(groupReveal(g, pixelBounds(a, d)!, d)).toBeNull();
    expect(groupReveal(g, pixelBounds(b, d)!, d)).toEqual({ x: 370, y: 80, w: 40, h: 40 });
    // a box partly within what the mask hides, partly past its canvas: the part past it, and what it reveals
    expect(groupReveal(g, { x: 300, y: 80, w: 110, h: 40 }, d)).toEqual({ x: 350, y: 80, w: 60, h: 40 });
    expect(groupReveal(g, { x: 100, y: 80, w: 20, h: 300 }, d)).toEqual({ x: 100, y: 300, w: 20, h: 80 });
    // what snapping takes for objects: B only
    const r = visibleBoxes<Layer>(d.root.children, { own: l => pixelBounds(l, d), groupCut: (x, u) => groupReveal(x, u, d) });
    expect(r.fixed).toEqual([{ x: 370, y: 80, w: 40, h: 40 }]);
    // and the group's frame (cut by the mask's rectangle) begins where the mask reveals
    expect(edgesOf(g, d)).toEqual({ x: 350, y: 80, w: 60, h: 40 });
  });

  it('what the mask reveals within a box is read from its pixels once, and again only after the mask changes or moves', () => {
    const { d, g, a } = masked();
    const m = g.mask!, box = pixelBounds(a, d)!, wide = { x: 100, y: 80, w: 290, h: 40 };
    const seen = (u: Rect) => groupReveal(g, u, d, 'normal', true);
    expect([seen(box), seen(wide)]).toEqual([null, { x: 350, y: 80, w: 40, h: 40 }]);
    // asked again (the pointer moving over the group), with another layer in the group changed meanwhile
    let was = reads;
    for (let i = 0; i < 5; i++) expect([seen(box), seen(wide)]).toEqual([null, { x: 350, y: 80, w: 40, h: 40 }]);
    a.touch();
    seen(box);
    expect(reads - was, 'reads while the mask stays as it is').toBe(0);
    // a part of the mask painted where A lies: read again, once
    m.ctx.fillStyle = '#fff'; m.ctx.fillRect(110, 90, 20, 10); g.touch(); d.invalidate();
    was = reads;
    expect(seen(box)).toEqual({ x: 110, y: 90, w: 20, h: 10 });
    expect(reads - was).toBeGreaterThan(0);
    was = reads;
    expect(seen(box)).toEqual({ x: 110, y: 90, w: 20, h: 10 });
    expect(reads - was).toBe(0);
    // moved, with the group
    m.x += 5; g.touch(); d.invalidate();
    expect(seen(box)).toEqual({ x: 115, y: 90, w: 20, h: 10 });
    // turned off, and on again
    m.enabled = false; g.touch();
    expect(seen(box)).toBeUndefined();
    m.enabled = true; g.touch();
    expect(seen(box)).toEqual({ x: 115, y: 90, w: 20, h: 10 });
  });

  it('a layer past the canvas\'s bottom edge leaves a hidden one higher up hidden (they are not cut as one box)', () => {
    const { d, g, b } = masked();
    paint(d, b, { x: 370, y: 80, w: 40, h: 40 }, 'erase');
    const low = d.add(newRasterLayer('Low', 20, 60, 370, 260), g, true);
    paint(d, low, { x: 370, y: 280, w: 20, h: 40 });
    const r = visibleBoxes<Layer>(d.root.children, { own: l => pixelBounds(l, d), groupCut: (x, u) => groupReveal(x, u, d) });
    expect(r.fixed).toEqual([{ x: 370, y: 280, w: 20, h: 40 }]);
  });
});

describe('the box kept between changes', () => {
  it('is not read again while the layer stays as it was', () => {
    const { d, l } = setup();
    paint(d, l, { x: 20, y: 20, w: 10, h: 10 });
    pixelBounds(l, d);
    const n = reads;
    d.invalidate();   // (another layer changed)
    expect(pixelBounds(l, d)).toEqual({ x: 20, y: 20, w: 10, h: 10 });
    expect(reads).toBe(n);
  });

  it('after a stroke, grows by what was painted outside it; a stroke inside, away from its edges, reads nothing', () => {
    const { d, l } = setup();
    paint(d, l, { x: 20, y: 20, w: 100, h: 50 });
    pixelBounds(l, d);
    let n = reads;
    paint(d, l, { x: 40, y: 30, w: 10, h: 10 }, '#00f');
    expect(pixelBounds(l, d)).toEqual({ x: 20, y: 20, w: 100, h: 50 });
    expect(reads, 'a change within').toBe(n);
    paint(d, l, { x: 150, y: 80, w: 5, h: 5 });
    expect(pixelBounds(l, d)).toEqual({ x: 20, y: 20, w: 135, h: 65 });
    expect(hasRough()).toBe(false);
    // an eraser on an edge: the box shrinks
    paint(d, l, { x: 150, y: 80, w: 5, h: 5 }, 'erase');
    expect(pixelBounds(l, d)).toEqual({ x: 20, y: 20, w: 100, h: 50 });
    n = reads;
    // undo restores the pixels and tells the whole picture changed: read anew
    paint(d, l, { x: 0, y: 0, w: 1, h: 1 });
    d.invalidate();
    expect(pixelBounds(l, d)).toEqual({ x: 0, y: 0, w: 120, h: 70 });
    expect(reads).toBeGreaterThan(n);
  });

  it('while a button is held, grows by the part changed without reading; checked against the pixels after', () => {
    const { d, l } = setup();
    paint(d, l, { x: 20, y: 20, w: 100, h: 50 });
    pixelBounds(l, d);
    const n = reads;
    // a soft dab: its rectangle is larger than what it painted
    l.content.ctx.fillStyle = '#00f'; l.content.ctx.fillRect(152, 82, 1, 1); l.touch();
    d.invalidateRect({ x: 150, y: 80, w: 5, h: 5 });
    expect(pixelBounds(l, d, 'quick')).toEqual({ x: 20, y: 20, w: 135, h: 65 });
    // erased on the edge: kept as it is for now
    paint(d, l, { x: 20, y: 20, w: 10, h: 50 }, 'erase');
    expect(pixelBounds(l, d, 'quick')).toEqual({ x: 20, y: 20, w: 135, h: 65 });
    expect(reads, 'nothing read while held').toBe(n);
    expect(hasRough()).toBe(true);
    expect(refineRough()).toBe(true);
    expect(hasRough()).toBe(false);
    expect(pixelBounds(l, d)).toEqual({ x: 30, y: 20, w: 123, h: 63 });
  });

  it('moves along with a layer moved, and is checked against its pixels after', () => {
    const { d, l } = setup();
    paint(d, l, { x: 20, y: 20, w: 30, h: 10 });
    pixelBounds(l, d);
    const n = reads;
    l.x += 7; l.y -= 3; l.touch(); d.invalidate();
    expect(pixelBounds(l, d, 'quick')).toEqual({ x: 27, y: 17, w: 30, h: 10 });
    l.x += 1; l.touch();
    expect(pixelBounds(l, d)).toEqual({ x: 28, y: 17, w: 30, h: 10 });
    expect(reads).toBe(n);
    // moved and painted on in one step (a History jump across both): the guess is put right once checked
    l.x += 2; l.content.ctx.clearRect(0, 0, 200, 100); l.touch(); d.invalidate();
    expect(pixelBounds(l, d)).toEqual({ x: 30, y: 17, w: 30, h: 10 });
    expect(refineRough()).toBe(true);
    expect(pixelBounds(l, d)).toBeNull();
  });

  it('after a step is made, and after Undo, is found in the pixels History keeps, nothing read back', () => {
    // (600 × 300: tiles of 256 in three columns and two rows)
    const d = new Doc('K', 600, 300);
    const l = d.add(newRasterLayer('L', 600, 300));
    paint(d, l, { x: 300, y: 240, w: 20, h: 30 });
    d.history.push('a');
    let n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 300, y: 240, w: 20, h: 30 });
    expect(reads).toBe(n);
    paint(d, l, { x: 10, y: 10, w: 5, h: 5 });
    d.history.push('b');
    n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 10, y: 10, w: 310, h: 260 });
    expect(reads).toBe(n);
    d.history.undo(); d.invalidate();
    n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 300, y: 240, w: 20, h: 30 });
    expect(reads).toBe(n);
    // changed since: read from the layer itself
    paint(d, l, { x: 500, y: 20, w: 5, h: 5 });
    d.invalidate();
    expect(pixelBounds(l, d)).toEqual({ x: 300, y: 20, w: 205, h: 250 });
    expect(reads).toBeGreaterThan(n);
    // a layer with its mask on is read too (its tiles do not say what the mask hides)
    d.history.push('c');
    const m = l.addMask(600, 300, 255);
    m.ctx.clearRect(0, 0, 400, 300); d.history.push('d');
    n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 500, y: 20, w: 5, h: 5 });
    expect(reads).toBeGreaterThan(n);
  });

  it('on a large layer, after a change in a known part, reads only that part and the old box', () => {
    // (1500 × 1000: read whole, it takes several strips)
    const d = new Doc('B', 1500, 1000);
    const l = d.add(newRasterLayer('L', 1500, 1000));
    paint(d, l, { x: 700, y: 500, w: 40, h: 20 });
    let n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 700, y: 500, w: 40, h: 20 });
    expect(reads - n, 'read whole').toBeGreaterThan(2);
    // the whole picture redrawn for another layer, then a stroke here: only the old box and the stroke are read
    d.invalidate();
    expect(pixelBounds(l, d)).toEqual({ x: 700, y: 500, w: 40, h: 20 });
    paint(d, l, { x: 760, y: 500, w: 10, h: 10 });
    n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 700, y: 500, w: 70, h: 20 });
    expect(reads - n).toBe(1);
    // a tool takes a piece away without telling the document (it shows it elsewhere meanwhile), but tells the boxes
    l.content.ctx.clearRect(750, 490, 40, 40);
    pixelsChanged(l.content, { x: 750, y: 490, w: 40, h: 40 });
    l.touch();
    n = reads;
    expect(pixelBounds(l, d)).toEqual({ x: 700, y: 500, w: 40, h: 20 });
    expect(reads - n).toBe(1);
  });

  it('is read anew when the layer has another canvas, or its mask is turned on or off', () => {
    const { d, l } = setup();
    paint(d, l, { x: 20, y: 20, w: 30, h: 10 });
    expect(pixelBounds(l, d)).toEqual({ x: 20, y: 20, w: 30, h: 10 });
    // grown to hold more (a transform, a paste beyond it): another canvas, at another place
    l.content.ensureCovers({ x: -10, y: -10, w: 220, h: 120 });
    l.content.ctx.fillStyle = '#0f0'; l.content.ctx.fillRect(0, 0, 5, 5); l.touch(); d.invalidate();
    expect(pixelBounds(l, d)).toEqual({ x: -10, y: -10, w: 60, h: 40 });
    const m = l.addMask(200, 100, 0);
    expect(pixelBounds(l, d), 'a mask hiding all').toBeNull();
    m.enabled = false; l.touch();
    expect(pixelBounds(l, d)).toEqual({ x: -10, y: -10, w: 60, h: 40 });
  });
});
