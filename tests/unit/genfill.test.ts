// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { fillArea, fillMask, fillReach, type FillMask } from '../../src/ai/genfill';
import { CLOUD } from '../../src/ai/cloudlist';
import { blurChannel } from '../../src/core/blur';
import { floodMask } from '../../src/core/fill';

/** What Generative Fill works out before a service is asked (ai/genfill.ts): the mask with its soft edge, and the part of the picture shown. */
type Rect = { x: number; y: number; w: number; h: number };
/** A selection's strengths in a W × H document, and its bounds. */
function selection(W: number, H: number, at: (x: number, y: number) => number) {
  const a = new Uint8Array(W * H), b = { x0: W, y0: H, x1: -1, y1: -1 };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = a[y * W + x] = at(x, y);
    if (v) { b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y); }
  }
  return { a, W, H, b: { x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 } };
}
const inside = (r: Rect, x: number, y: number) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
const box = (...rs: Rect[]) => (x: number, y: number) => (rs.some(r => inside(r, x, y)) ? 255 : 0);
const maskOf = (s: ReturnType<typeof selection>) => fillMask(s.a, s.W, s.H, s.b);
const value = (m: FillMask, x: number, y: number) => (inside(m.box, x, y) ? m.alpha[(y - m.box.y) * m.box.w + x - m.box.x] : 0);

describe('how strongly each pixel is replaced', () => {
  it('a hard selection: all of it in full, and past it a soft edge that ends within a few pixels', () => {
    const r = { x: 60, y: 50, w: 100, h: 80 }, m = maskOf(selection(240, 200, box(r)));
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) expect(value(m, x, y)).toBe(255);
    // the pixel next to it in full too (what an object drawn along the edge has there), then less and less
    const out = Array.from({ length: 8 }, (_, i) => value(m, r.x + r.w + i, 90));
    expect(out[0]).toBe(255);
    expect(out[1]).toBeGreaterThan(0);
    expect(out[1]).toBeLessThan(255);
    for (let i = 1; i < 8; i++) expect(out[i]).toBeLessThanOrEqual(out[i - 1]);
    expect(out.slice(4)).toEqual([0, 0, 0, 0]);
    // the box holds nothing but that
    expect(m.box).toEqual({ x: r.x - 3, y: r.y - 3, w: r.w + 6, h: r.h + 6 });
  });

  it('the soft edge grows with what is selected, within its limits', () => {
    const edge = (w: number, h: number) => fillReach(new Uint8Array(w * h).fill(255), w, h, { x: 0, y: 0, w, h }).edge;
    expect([edge(1, 1), edge(100, 100), edge(400, 400), edge(1000, 1000), edge(2000, 1500)]).toEqual([2, 2, 6, 6.5, 6.5]);
    // (a line however long is a small selection)
    expect(edge(2000, 1)).toBe(2);
    // in a photo it is wider for a small object too, 8 px with what is replaced in full at most
    const small = (W: number) => { const { full, edge } = fillReach(new Uint8Array(W * 30).fill(255, 0, 20), W, 30, { x: 0, y: 0, w: 20, h: 1 }); return [full, edge]; };
    expect([small(1500), small(2000), small(3000), small(4000), small(6000)]).toEqual([[1.5, 2], [1.5, 2], [2, 3.5], [2.5, 5], [2.5, 5]]);
    const all = fillReach(new Uint8Array(4000 * 500).fill(255), 4000, 500, { x: 0, y: 0, w: 4000, h: 500 });
    expect(all.full + all.edge).toBe(8);
  });

  it('a feathered selection stays as it was made; a half selected area is replaced by half', () => {
    const soft = selection(200, 120, (x, y) => (y < 20 || y >= 100 ? 0 : Math.max(0, Math.min(255, Math.round((x - 40) * 255 / 12))) * (x < 160 ? 1 : 0)));
    const m = maskOf(soft);
    // its left side, twelve pixels wide
    for (let x = 30; x < 60; x++) expect(value(m, x, 60)).toBe(soft.a[60 * 200 + x]);
    // its right side is hard
    expect(value(m, 160, 60)).toBe(255);
    expect(value(m, 161, 60)).toBeGreaterThan(0);
    const half = selection(100, 100, (x, y) => (inside({ x: 30, y: 30, w: 40, h: 40 }, x, y) ? 128 : 0)), h = maskOf(half);
    expect([h.box, [...new Set(h.alpha)]]).toEqual([half.b, [128]]);
  });

  it('several pieces and a hole: each with its own edge, the middle of the hole left alone', () => {
    const ring = (x: number, y: number) => (inside({ x: 20, y: 20, w: 60, h: 60 }, x, y) && !inside({ x: 40, y: 40, w: 20, h: 20 }, x, y)) || inside({ x: 120, y: 30, w: 1, h: 40 }, x, y);
    const m = maskOf(selection(160, 100, (x, y) => (ring(x, y) ? 255 : 0)));
    expect([value(m, 40, 50), value(m, 41, 50) > 0, value(m, 50, 50), value(m, 100, 50)]).toEqual([255, true, 0, 0]);
    // the line one pixel wide
    expect([value(m, 119, 50), value(m, 120, 50), value(m, 121, 50), value(m, 125, 50)]).toEqual([255, 255, 255, 0]);
  });

  it('nothing past the document, and no softness at its edge: all of it selected is replaced in full', () => {
    const all = maskOf(selection(50, 40, () => 255));
    expect([all.box, all.alpha.every(v => v === 255)]).toEqual([{ x: 0, y: 0, w: 50, h: 40 }, true]);
    const corner = maskOf(selection(100, 100, box({ x: 0, y: 0, w: 30, h: 30 })));
    expect(corner.box).toEqual({ x: 0, y: 0, w: 33, h: 33 });
    expect([value(corner, 0, 0), value(corner, 0, 29), value(corner, 29, 0)]).toEqual([255, 255, 255]);
  });
});

/** How much of each pixel an object covers. */
type Shape = (x: number, y: number) => boolean;
const covers = (W: number, H: number, is: Shape) => {
  const c = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let n = 0; for (const v of [0.25, 0.75]) for (const u of [0.25, 0.75]) n += +is(x + u, y + v); c[y * W + x] = n / 4; }
  return c;
};
/** A slanted object with straight edges in the middle of a W × H picture. */
const slab = (W: number, H: number): Shape => (x, y) => { const u = x + (y - H / 2) * 0.13, v = y - (x - W / 2) * 0.07; return u > W * 0.3 && u < W * 0.7 && v > H * 0.3 && v < H * 0.7; };
/** The Magic Wand as it is set at first, clicked at x, y of an object `c` in this colour on light grey. */
const wand = (W: number, H: number, c: Float32Array, x: number, y: number, color: (x: number) => number[]) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < c.length; i++) { const k = color(i % W); for (let q = 0; q < 3; q++) data[i * 4 + q] = 230 + (k[q] - 230) * c[i]; data[i * 4 + 3] = 255; }
  return floodMask({ width: W, height: H, data } as unknown as ImageData, x, y, 32, true);
};
/** Blurred as Feather does it, by `r` px. */
const feathered = (a: ArrayLike<number>, W: number, H: number, r: number) => { const b = blurChannel(a, W, H, r / 2); return (x: number, y: number) => b.data[(y + b.pad) * b.w + x + b.pad]; };
const RED = () => [170, 20, 20];

/** Of a selection of an object: how much of it is left to be seen in the pixel where the most is, and how far from what is selected (by half or more) anything is replaced that was not selected. */
function edgeOf(a: Uint8Array, W: number, H: number, c?: Float32Array) {
  const m = maskOf(selection(W, H, (x, y) => a[y * W + x])), of = new Set<number>();
  let left = 0, reach = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (a[y * W + x] >= 128 && [1, -1, W, -W].some(k => a[y * W + x + k] < 128)) of.add(y * W + x);
  const edge = [...of].map(i => [i % W, Math.floor(i / W)]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, v = value(m, x, y);
    if (c?.[i]) left = Math.max(left, c[i] * (1 - v / 255));
    if (v !== a[i] && a[i] < 128) reach = Math.max(reach, Math.sqrt(edge.reduce((n, [u, w]) => Math.min(n, (u - x) ** 2 + (w - y) ** 2), Infinity)));
  }
  return { left, reach };
}

describe('the edge of a selection as the tools make it', () => {
  it('the Magic Wand as it is set at first: nothing of the object chosen is left', () => {
    const W = 300, H = 220, c = covers(W, H, slab(W, H)), { left, reach } = edgeOf(wand(W, H, c, 150, 110, RED), W, H, c);
    expect(left).toBeLessThan(0.08);
    expect(reach).toBeLessThanOrEqual(8);
  });

  it('two parts chosen with it one after the other: no seam between them, nor specks it left out', () => {
    const W = 300, H = 220, c = covers(W, H, slab(W, H)), two = (x: number) => (x < 150 ? [170, 20, 20] : [20, 40, 150]);
    // (a grain in the object, farther from its colour than the tolerance)
    for (const [x, y] of [[120, 100], [121, 100], [180, 120]]) c[y * W + x] = 0.7;
    const a = wand(W, H, c, 110, 110, two), b = wand(W, H, c, 190, 110, two), both = a.map((v, i) => Math.round(255 - (255 - v) * (255 - b[i]) / 255));
    expect([both[110 * W + 149], both[100 * W + 120]].every(v => v < 240)).toBe(true);
    expect(edgeOf(both, W, H, c).left).toBeLessThan(0.08);
  });

  /** The mask of a model, 1024 px large, blurred by so many of its px, scaled up to a W × H photo of this. */
  const modelled = (W: number, H: number, is: Shape, blur: number) => {
    const k = W / 1024, n = 1024, h = Math.ceil(H / k), small = feathered(covers(n, h, (x, y) => is(x * k, y * k)).map(v => v * 255), n, h, blur * 2), a = new Uint8Array(W * H);
    const at = (x: number, y: number) => small(Math.max(0, Math.min(n - 1, x)), Math.max(0, Math.min(h - 1, y)));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / k - 0.5, v = (y + 0.5) / k - 0.5, x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
      a[y * W + x] = Math.round((at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy);
    }
    return a;
  };

  it('the mask of a model, about 1024 px large, scaled up to a photo of 3600: nothing is left either, and nothing is touched farther than 8 px', () => {
    const W = 3600, H = 500, a = modelled(W, H, slab(W, H), 0.8);
    // (its edge is some fourteen pixels wide)
    expect(a.subarray(250 * W + 1000, 250 * W + 1200).filter(v => v > 12 && v < 243).length).toBeGreaterThan(9);
    const { left, reach } = edgeOf(a, W, H, covers(W, H, slab(W, H)));
    expect(left).toBeLessThan(0.08);
    expect(reach).toBeLessThanOrEqual(8);
  });

  it.each([[3600, 1], [3600, 1.5], [3600, 2], [6000, 1.5], [6000, 2]])('a softer mask on a photo of %i px, blurred by %f px of its own: no outline is left along the edge', (W, blur) => {
    const H = 400, is: Shape = (x, y) => ((x - W / 2) / (W * 0.2)) ** 2 + ((y - H / 2) / 150) ** 2 < 1, c = covers(W, H, is), m = maskOf(selection(W, H, (a => (x: number, y: number) => a[y * W + x])(modelled(W, H, is, blur))));
    // (but at its two pointed ends, where a mask so soft does not reach as far as the object)
    let left = 0;
    for (let y = 0; y < H; y++) for (let x = Math.round(W * 0.33); x < W * 0.67; x++) left = Math.max(left, c[y * W + x] * (1 - value(m, x, y) / 255));
    expect(left).toBeLessThan(0.08);
  }, 30_000);

  it('a small object on a large photo, its edge several pixels wide, chosen with the Magic Wand: no outline is left', () => {
    const W = 4000, H = 300, ball: Shape = (x, y) => Math.hypot(x - 2000, y - 150) < 70, soft = feathered(covers(W, H, ball), W, H, 3.2), c = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 1880; x < 2120; x++) c[y * W + x] = soft(x, y);
    const m = maskOf(selection(W, H, (a => (x: number, y: number) => a[y * W + x])(wand(W, H, c, 2000, 150, RED))));
    let left = 0;
    for (let y = 0; y < H; y++) for (let x = 1880; x < 2120; x++) left = Math.max(left, c[y * W + x] * (1 - value(m, x, y) / 255));
    expect(left).toBeLessThan(0.1);
    expect([2000 - 70 - m.box.x, m.box.x + m.box.w - 2070].every(n => n <= 10)).toBe(true);
  });

  it('a rectangle, however large: 8 px outside it at most', () => {
    const m = maskOf(selection(1400, 1300, box({ x: 100, y: 100, w: 1200, h: 1100 })));
    expect(m.box).toEqual({ x: 93, y: 93, w: 1214, h: 1114 });
  });

  /** A rectangle feathered by `r` px. */
  const softBox = (r: number, W: number, H = 400) => { const at = feathered(selection(W, H, box({ x: 200, y: 80, w: W - 400, h: H - 160 })).a, W, H, r); return selection(W, H, (x, y) => Math.round(at(x, y))); };
  // (at 2000 px and more, clearly wider than what the mask of a model scaled up gives)
  it.each([[5, 900], [30, 1200], [11, 2000], [22, 4000], [33, 6000]])('a feather of %i px in a picture %i px large is left as it is', (r, W) => {
    const s = softBox(r, W), m = maskOf(s);
    expect(m.box).toEqual(s.b);
    let differs = 0;
    for (let y = 0; y < s.H; y++) for (let x = 0; x < W; x++) if (value(m, x, y) !== s.a[y * W + x]) differs++;
    expect(differs).toBe(0);
  }, 30_000);

  it.each([[3, 900], [8, 2000], [16, 4000], [24, 6000]])('a feather of %i px in a picture %i px large may as well be such a mask: what is half selected is replaced in full', (r, W) => {
    const s = softBox(r, W), m = maskOf(s);
    let less = 0;
    for (let y = 0; y < s.H; y++) for (let x = 0; x < W; x++) if (s.a[y * W + x] >= 128 && value(m, x, y) < 255) less++;
    expect(less).toBe(0);
  }, 30_000);

  it('worked out in squares, which do not show: a part comes out the same wherever the squares fall', () => {
    const W = 1500, H = 260, ball = (x: number, y: number) => Math.max(0, Math.min(255, Math.round((100 - Math.hypot(x - 700, y - 130)) * (x < 700 ? 12 : 400) + 128)));
    const alone = maskOf(selection(W, H, ball));
    expect(alone.box.x).toBeGreaterThan(580);
    // (a line far to the left moves the squares, which begin where the box does: their border goes through the ball's soft side, its middle, its hard side)
    for (const line of [95, 200, 290]) {
      const more = maskOf(selection(W, H, (x, y) => (x === line ? 255 : ball(x, y))));
      let differs = 0;
      for (let y = 0; y < H; y++) for (let x = 580; x < 820; x++) if (value(alone, x, y) !== value(more, x, y)) differs++;
      expect(differs, `a line at ${line}`).toBe(0);
    }
  });

  it('a feathered part and a hard one in one selection: each keeps its own edge', () => {
    const W = 900, H = 300, soft = feathered(selection(W, H, box({ x: 60, y: 80, w: 250, h: 140 })).a, W, H, 30), hard = { x: 600, y: 80, w: 200, h: 140 };
    const s = selection(W, H, (x, y) => (inside(hard, x, y) ? 255 : Math.round(soft(x, y)))), m = maskOf(s);
    for (let x = 30; x < 340; x++) expect(value(m, x, 150)).toBe(s.a[150 * W + x]);
    expect([value(m, 599, 150), value(m, 598, 150) > 0, value(m, 590, 150)]).toEqual([255, true, 0]);
  });
});

describe('the part of the picture a service is shown', () => {
  const lim = CLOUD.recraft.limits.inpaint, W = 6000, H = 4000;

  it('has half the longer side of what is filled around it, 128 px at least, and nothing past the document', () => {
    expect(fillArea({ x: 2000, y: 1000, w: 600, h: 400 }, W, H, lim)).toEqual({ x: 1700, y: 700, w: 1200, h: 1000 });
    expect(fillArea({ x: 2000, y: 1000, w: 60, h: 40 }, W, H, lim)).toEqual({ x: 1872, y: 872, w: 316, h: 296 });
    expect(fillArea({ x: 0, y: 3600, w: 600, h: 400 }, W, H, lim)).toEqual({ x: 0, y: 3300, w: 900, h: 700 });
    expect(fillArea({ x: 0, y: 0, w: W, h: H }, W, H, lim)).toEqual({ x: 0, y: 0, w: W, h: H });
  });

  it('is no smaller than the service takes where there is more of the picture: nothing is enlarged for it', () => {
    expect(fillArea({ x: 0, y: 0, w: 1, h: 1 }, W, H, lim)).toEqual({ x: 0, y: 0, w: 256, h: 256 });
    expect(fillArea({ x: W - 5, y: 10, w: 5, h: 5 }, W, H, lim)).toEqual({ x: W - 256, y: 0, w: 256, h: 256 });
    expect(fillArea({ x: 10, y: 10, w: 5, h: 5 }, 100, 80, lim)).toEqual({ x: 0, y: 0, w: 100, h: 80 });
  });

  it.each(Object.entries(CLOUD))('%s: less room rather than a reduced picture, but always 128 px; it always holds what is filled', (_id, s) => {
    const l = s.limits.inpaint, fits = (r: Rect) => Math.max(r.w, r.h) <= l.maxSide && r.w * r.h <= l.maxPx;
    for (const w of [1, 300, 1800, 2500, 3200, 3840, 5000, 6000]) for (const h of [1, 200, 1500, 2700, 3700, 4000]) for (const [x, y] of [[0, 0], [(W - w) >> 1, (H - h) >> 1], [W - w, H - h]]) {
      const r = fillArea({ x, y, w, h }, W, H, l), what = `${w} × ${h} at ${x}, ${y}: ${JSON.stringify(r)}`;
      expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H, what).toBe(true);
      expect(r.x <= Math.max(0, x - 128) && r.y <= Math.max(0, y - 128) && r.x + r.w >= Math.min(W, x + w + 128) && r.y + r.h >= Math.min(H, y + h + 128), what).toBe(true);
      const least = { w: Math.min(W, x + w + 128) - Math.max(0, x - 128), h: Math.min(H, y + h + 128) - Math.max(0, y - 128) };
      if (fits({ x: 0, y: 0, w: Math.max(256, least.w), h: Math.max(256, least.h) })) expect(fits(r), what).toBe(true);
    }
  });
});
