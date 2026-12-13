// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { opaqueBounds, contentBounds, contentTargets, snapEdges, CONTENT_ALPHA, Picture } from '../../src/core/contentbounds';
import type { AlphaReader } from '../../src/core/edges';
import type { Rect } from '../../src/core/util';

beforeAll(() => installFakeCanvas());

/** Reads of pixels made so far: counted on the canvases' getImageData. */
let reads = 0;
beforeAll(() => {
  const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d')!);
  const get = proto.getImageData;
  proto.getImageData = function (this: unknown, ...a: number[]) { reads++; return get.apply(this, a); };
});

/** A reader over a w × h block whose pixel (x, y) has the alpha `alpha(x, y)`, noting what it is asked to read. */
function block(w: number, h: number, alpha: (x: number, y: number) => number) {
  const log: Rect[] = [];
  const read: AlphaReader = (x, y, rw, rh) => {
    log.push({ x, y, w: rw, h: rh });
    const a = new Uint8ClampedArray(rw * rh * 4);
    for (let j = 0; j < rh; j++) for (let i = 0; i < rw; i++) a[(j * rw + i) * 4 + 3] = alpha(x + i, y + j);
    return a;
  };
  return { read, log, pixels: () => log.reduce((s, r) => s + r.w * r.h, 0) };
}
const inRect = (r: Rect) => (x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/** A picture of w × h drawn by `draw`, as the box is asked of a document; `change` draws more and raises its version. */
function picture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  const d = { version: 1, width: w, height: h, composites: 0, composite() { d.composites++; return c; } };
  return { d: d as Picture & { composites: number }, change(more: (g: CanvasRenderingContext2D) => void) { more(g); d.version++; } };
}

describe('the box around what is not transparent', () => {
  it('is exact around a hard-edged picture, small (read at once) and large (read in strips)', () => {
    for (const [W, H] of [[60, 40], [1600, 1200]]) {
      const r = { x: 7, y: Math.floor(H / 5), w: W - 20, h: Math.floor(H / 2) };
      expect(opaqueBounds(block(W, H, (x, y) => (inRect(r)(x, y) ? 255 : 0)).read, W, H), `${W}×${H}`).toEqual(r);
    }
  });

  it('is null for a picture that is all transparent, and the whole of one that is all opaque', () => {
    for (const [W, H] of [[60, 40], [1600, 1200]]) {
      expect(opaqueBounds(block(W, H, () => 0).read, W, H)).toBeNull();
      expect(opaqueBounds(block(W, H, () => 255).read, W, H)).toEqual({ x: 0, y: 0, w: W, h: H });
    }
  });

  it('leaves out pixels at the threshold or fainter, and takes in the first ones above it', () => {
    expect(CONTENT_ALPHA).toBe(8);
    // a soft edge: the alpha grows by 2 a pixel from the left and from the top, and falls the same way on the other sides
    const W = 400, H = 300;
    const ramp = (x: number, y: number) => Math.min(255, 2 * Math.min(x, y, W - 1 - x, H - 1 - y));
    // alpha 10 is the first above 8: 5 pixels in from each side
    expect(opaqueBounds(block(W, H, ramp).read, W, H)).toEqual({ x: 5, y: 5, w: W - 10, h: H - 10 });
    // with no threshold: every pixel that is not fully transparent (the outermost ones have alpha 0)
    expect(opaqueBounds(block(W, H, ramp).read, W, H, 0)).toEqual({ x: 1, y: 1, w: W - 2, h: H - 2 });
    // a picture nowhere above the threshold shows nothing
    expect(opaqueBounds(block(W, H, () => CONTENT_ALPHA).read, W, H)).toBeNull();
    expect(opaqueBounds(block(W, H, () => CONTENT_ALPHA + 1).read, W, H)).toEqual({ x: 0, y: 0, w: W, h: H });
  });

  it('a faint speck out in the margin does not move the box, a visible one does', () => {
    const body = { x: 100, y: 80, w: 200, h: 100 };
    const withSpeck = (a: number) => (x: number, y: number) => (inRect(body)(x, y) ? 255 : x === 10 && y === 20 ? a : 0);
    expect(opaqueBounds(block(400, 300, withSpeck(6)).read, 400, 300)).toEqual(body);
    expect(opaqueBounds(block(400, 300, withSpeck(200)).read, 400, 300)).toEqual({ x: 10, y: 20, w: 290, h: 160 });
  });

  it('reads two thin strips of a large picture that fills its canvas', () => {
    const b = block(6000, 4000, () => 255);
    expect(opaqueBounds(b.read, 6000, 4000)).toEqual({ x: 0, y: 0, w: 6000, h: 4000 });
    expect(b.log.length).toBe(2);
    expect(b.pixels()).toBeLessThanOrEqual(2 * 16 * 6000);
  });
});

describe('the box of a document, kept until the picture changes', () => {
  it('is found from the picture put together, once for each version', () => {
    const p = picture(80, 60, g => { g.fillStyle = '#c33'; g.fillRect(0, 12, 80, 30); });
    const from = reads;
    expect(contentBounds(p.d)).toEqual({ x: 0, y: 12, w: 80, h: 30 });
    const once = reads - from;
    expect(once).toBeGreaterThan(0);
    // asked again and again (every move of the pointer): nothing is read, nor is the picture put together
    for (let i = 0; i < 50; i++) expect(contentBounds(p.d)).toEqual({ x: 0, y: 12, w: 80, h: 30 });
    expect(reads - from).toBe(once);
    expect(p.d.composites).toBe(1);
    // the picture changed (its version raised): found again
    p.change(g => g.fillRect(20, 4, 10, 50));
    expect(contentBounds(p.d)).toEqual({ x: 0, y: 4, w: 80, h: 50 });
    expect(reads - from).toBeGreaterThan(once);
    expect(p.d.composites).toBe(2);
  });

  it('is found again when the picture has another size at the same version', () => {
    const p = picture(80, 60, g => { g.fillStyle = '#c33'; g.fillRect(10, 10, 20, 20); });
    expect(contentBounds(p.d)).toEqual({ x: 10, y: 10, w: 20, h: 20 });
    p.d.width = 40; p.d.height = 25;
    expect(contentBounds(p.d)).toEqual({ x: 10, y: 10, w: 20, h: 15 });
  });

  it('each document has its own', () => {
    const a = picture(50, 40, g => { g.fillStyle = '#c33'; g.fillRect(5, 5, 10, 10); });
    const b = picture(50, 40, g => { g.fillStyle = '#c33'; g.fillRect(20, 8, 12, 9); });
    expect(contentBounds(a.d)).toEqual({ x: 5, y: 5, w: 10, h: 10 });
    expect(contentBounds(b.d)).toEqual({ x: 20, y: 8, w: 12, h: 9 });
    expect(contentBounds(a.d)).toEqual({ x: 5, y: 5, w: 10, h: 10 });
  });

  it('pixels fainter than the threshold are no content', () => {
    const p = picture(80, 60, g => {
      g.fillStyle = 'rgba(0, 0, 0, 0.02)'; g.fillRect(0, 0, 80, 60);
      g.fillStyle = '#c33'; g.fillRect(20, 15, 30, 25);
    });
    expect(contentBounds(p.d)).toEqual({ x: 20, y: 15, w: 30, h: 25 });
  });
});

describe('what a frame sticks to in a picture with transparent margins', () => {
  const fill = (r: Rect | null) => (g: CanvasRenderingContext2D) => { if (r) { g.fillStyle = '#c33'; g.fillRect(r.x, r.y, r.w, r.h); } };

  it('bands above and below: the two lines where the content ends, and none at the sides', () => {
    expect(contentTargets(picture(200, 150, fill({ x: 0, y: 30, w: 200, h: 80 })).d)).toEqual({ xs: [], ys: [30, 110] });
  });

  it('content inset on every side: its four edges', () => {
    expect(contentTargets(picture(200, 150, fill({ x: 25, y: 30, w: 140, h: 80 })).d)).toEqual({ xs: [25, 165], ys: [30, 110] });
  });

  it('content that reaches one side of the canvas gives no line there', () => {
    expect(contentTargets(picture(200, 150, fill({ x: 0, y: 30, w: 120, h: 120 })).d)).toEqual({ xs: [120], ys: [30] });
  });

  it('a picture that fills its canvas adds nothing, nor does one that is all transparent', () => {
    expect(contentTargets(picture(200, 150, fill({ x: 0, y: 0, w: 200, h: 150 })).d)).toEqual({ xs: [], ys: [] });
    expect(contentTargets(picture(200, 150, fill(null)).d)).toEqual({ xs: [], ys: [] });
  });

  it('follows the picture as it changes', () => {
    const p = picture(200, 150, fill({ x: 0, y: 30, w: 200, h: 80 }));
    expect(contentTargets(p.d)).toEqual({ xs: [], ys: [30, 110] });
    p.change(fill({ x: 0, y: 0, w: 200, h: 40 }));
    expect(contentTargets(p.d)).toEqual({ xs: [], ys: [110] });
  });
});

describe('a frame moved whole against the content\'s edges', () => {
  const t = { xs: [25, 165], ys: [30, 110] };

  it('sticks by the edge nearest to one of them, each way on its own', () => {
    // the top edge 3 px under the content's top; the left edge far from everything
    expect(snapEdges({ x: 60, y: 33, w: 50, h: 40 }, t, 7)).toEqual({ x: null, y: { d: -3, t: 30 } });
    // the bottom edge 2 px above the content's bottom, the right edge 4 px past its right
    expect(snapEdges({ x: 119, y: 68, w: 50, h: 40 }, t, 7)).toEqual({ x: { d: -4, t: 165 }, y: { d: 2, t: 110 } });
  });

  it('takes the nearer of two edges that are both within reach', () => {
    // a frame nearly as high as the content: its top is 5 px off, its bottom 2 px off
    expect(snapEdges({ x: 60, y: 35, w: 50, h: 77 }, t, 7).y).toEqual({ d: -2, t: 110 });
  });

  it('does not stick by its middle, nor beyond the tolerance', () => {
    // the frame's middle is exactly on the content's top and left edges; its own edges are far from every line
    expect(snapEdges({ x: 5, y: 10, w: 40, h: 40 }, t, 7)).toEqual({ x: null, y: null });
    expect(snapEdges({ x: 60, y: 38, w: 50, h: 40 }, t, 7).y).toBeNull();
    expect(snapEdges({ x: 60, y: 37, w: 50, h: 40 }, t, 7).y).toEqual({ d: -7, t: 30 });
  });

  it('with nothing to stick to, stays', () => {
    expect(snapEdges({ x: 60, y: 33, w: 50, h: 40 }, { xs: [], ys: [] }, 7)).toEqual({ x: null, y: null });
  });
});
