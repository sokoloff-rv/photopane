// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { warp, homography, applyH, rectQuad, quadBounds, H, P, Quad, WARP_SAMPLES } from '../../src/core/geom';
import type { Rect } from '../../src/core/util';

// The projective warp of Free Transform (Distort, Perspective) and Perspective Crop: where it shrinks the picture
// strongly, thin details are averaged in, not lost; where it does not, it samples exactly as it always has.

beforeAll(() => installFakeCanvas());

/** A transparent w × h picture with the pixels for which `on(x, y)` gives a colour. */
function picture(w: number, h: number, on: (x: number, y: number) => number[] | null): ImageData {
  const img = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = on(x, y);
    if (c) img.data.set(c, (y * w + x) * 4);
  }
  return img;
}
const read = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
const at = (img: ImageData, x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

/** The warp as it was before (one bilinear sample per pixel, premultiplied), to compare with. */
function oneSample(src: ImageData, sx: number, sy: number, inv: H, dst: Rect, k = 1, near?: P): ImageData {
  const sw = src.width, shh = src.height, sd = src.data;
  const side = near ? Math.sign(inv[6] * near.x + inv[7] * near.y + 1) : 0;
  const ow = Math.max(1, Math.round(dst.w * k)), oh = Math.max(1, Math.round(dst.h * k));
  const out = new ImageData(ow, oh), od = out.data;
  for (let j = 0; j < oh; j++) {
    const Y = dst.y + (j + 0.5) / k;
    for (let i = 0; i < ow; i++) {
      const X = dst.x + (i + 0.5) / k;
      const w = inv[6] * X + inv[7] * Y + 1;
      if (side && w * side <= 0) continue;
      const u = (inv[0] * X + inv[1] * Y + inv[2]) / w - sx - 0.5;
      const v = (inv[3] * X + inv[4] * Y + inv[5]) / w - sy - 0.5;
      if (u < -1 || v < -1 || u > sw || v > shh) continue;
      const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
      let r = 0, g = 0, b = 0, a = 0;
      for (let q = 0; q < 4; q++) {
        const xx = x0 + (q & 1), yy = y0 + (q >> 1);
        if (xx < 0 || yy < 0 || xx >= sw || yy >= shh) continue;
        const wgt = ((q & 1) ? fx : 1 - fx) * ((q >> 1) ? fy : 1 - fy);
        const p = (yy * sw + xx) * 4, aw = sd[p + 3] * wgt;
        r += sd[p] * aw; g += sd[p + 1] * aw; b += sd[p + 2] * aw; a += aw;
      }
      if (a <= 0) continue;
      const o = (j * ow + i) * 4;
      od[o] = r / a; od[o + 1] = g / a; od[o + 2] = b / a; od[o + 3] = a;
    }
  }
  return out;
}

/** A picture at (sx, sy) taken from box `from` to the corners `to`, as Free Transform applies it: [result, before]. */
function both(src: ImageData, sx: number, sy: number, to: Quad, k = 1): [ImageData, ImageData] {
  const B = { x: sx, y: sy, w: src.width, h: src.height }, inv = homography(to, rectQuad(B)), r = quadBounds(to);
  const near = applyH(homography(rectQuad(B), to), B.x + B.w / 2, B.y + B.h / 2);
  return [read(warp(src, sx, sy, inv, r, k, near)), oneSample(src, sx, sy, inv, r, k, near)];
}

// a 300 × 200 picture at (10, 20): a smooth gradient with a red line 1 px wide down column 151 and a blue row 1 px
// high along row 97, transparent in its last 20 columns
const SCENE = picture(300, 200, (x, y) => x >= 280 ? null : x === 151 ? [255, 0, 0, 255] : y === 97 ? [0, 0, 255, 255] : [x % 256, y, 128, 200]);
const corners = (q: number[][]) => q.map(([x, y]) => ({ x, y })) as Quad;

describe('warp: where the picture keeps its size or grows, the same as one sample per pixel', () => {
  const cases: [string, Quad, number?][] = [
    ['in place', corners([[10, 20], [310, 20], [310, 220], [10, 220]])],
    ['moved by a fraction of a pixel', corners([[10.3, 20.6], [310.3, 20.6], [310.3, 220.6], [10.3, 220.6]])],
    ['enlarged twice', corners([[0, 0], [600, 0], [600, 400], [0, 400]])],
    ['turned and enlarged', corners([[100, 0], [500, 150], [380, 480], [-20, 330]])],
    ['shrunk by a quarter (fewer than one and a half pixels to one)', corners([[10, 20], [235, 20], [235, 170], [10, 170]])],
    ['in a perspective that widens the top', corners([[-50, 20], [370, 20], [310, 220], [10, 220]])],
    ['in a gentle perspective', corners([[40, 20], [280, 20], [310, 220], [10, 220]])],
    ['in place, as a preview at half size', corners([[10, 20], [310, 20], [310, 220], [10, 220]]), 0.5],
    ['enlarged twice, as a preview at a third of the size', corners([[0, 0], [600, 0], [600, 400], [0, 400]]), 1 / 3],
  ];
  for (const [what, to, k] of cases) it(what, () => {
    const [made, was] = both(SCENE, 10, 20, to, k);
    expect([made.width, made.height]).toEqual([was.width, was.height]);
    let diff = 0;
    for (let i = 0; i < made.data.length; i++) diff = Math.max(diff, Math.abs(made.data[i] - was.data[i]));
    expect(diff).toBe(0);
  });
});

describe('warp: where it shrinks the picture strongly, thin details are averaged in', () => {
  it('a line 1 px wide, squeezed tenfold across, is in every row (fainter), where one sample per pixel lost it', () => {
    // a red line down column 101 of a 200 × 50 picture, squeezed to 20 × 50
    const src = picture(200, 50, x => x === 101 ? [255, 0, 0, 255] : null);
    const [made, was] = both(src, 0, 0, corners([[0, 0], [20, 0], [20, 50], [0, 50]]));
    for (let y = 0; y < 50; y++) {
      const p = at(made, 10, y);
      expect(p[3], `row ${y}: its share of the pixel`).toBeGreaterThan(20);
      expect(p[3]).toBeLessThan(35);
      expect(p.slice(0, 3)).toEqual([255, 0, 0]);
      expect(at(made, 9, y)[3] + at(made, 11, y)[3]).toBe(0);
    }
    expect(was.data.some((v, i) => i % 4 === 3 && v > 0), 'one sample per pixel lost it').toBe(false);
  });

  it('in strong perspective the line stays along its whole squeezed length', () => {
    // a grey picture 1250 × 400 with a red line 1 px wide down its middle, its top side squeezed to 126 px
    const src = picture(1250, 400, x => x === 625 ? [255, 0, 0, 255] : [128, 128, 128, 255]);
    const to = corners([[562, 0], [688, 0], [1250, 400], [0, 400]]);
    const [made, was] = both(src, 0, 0, to);
    const redRows = (img: ImageData) => {
      let n = 0;
      for (let y = 0; y < img.height; y++) {
        let red = 0;
        for (let x = 0; x < img.width; x++) { const o = (y * img.width + x) * 4; red = Math.max(red, img.data[o] - img.data[o + 1]); }
        if (red > 8) n++;
      }
      return n;
    };
    expect(redRows(made)).toBe(400);
    expect(redRows(was), 'one sample per pixel lost much of it').toBeLessThan(300);
  });

  it('fine stripes squeezed fourfold become their average, not a pattern that one sample per pixel picked', () => {
    // a white line 1 px wide in every fourth column (0, 4, 8, …) on black, squeezed to a quarter of its width
    const src = picture(400, 10, x => x % 4 ? [0, 0, 0, 255] : [255, 255, 255, 255]);
    const [made, was] = both(src, 0, 0, corners([[0, 0], [100, 0], [100, 10], [0, 10]]));
    for (let x = 1; x < 99; x++) for (let y = 0; y < 10; y++) {
      const p = at(made, x, y);
      expect(Math.abs(p[0] - 64), `(${x}, ${y}): ${p}`).toBeLessThanOrEqual(1);
      expect(p[3]).toBe(255);
    }
    expect(at(was, 50, 5)[0], 'one sample per pixel fell between the lines').toBe(0);
  });

  it('the edge of a squeezed picture is partly covered, not cut on whole samples', () => {
    // an opaque 100 × 10 picture squeezed to 10 × 10 placed at x = 0.5: the first and last pixels are half covered
    const src = picture(100, 10, () => [0, 200, 0, 255]);
    const inv = homography(corners([[0.5, 0], [10.5, 0], [10.5, 10], [0.5, 10]]), rectQuad({ x: 0, y: 0, w: 100, h: 10 }));
    const made = read(warp(src, 0, 0, inv, { x: 0, y: 0, w: 11, h: 10 }));
    expect(Math.abs(at(made, 0, 5)[3] - 128)).toBeLessThanOrEqual(13);
    expect(at(made, 5, 5)).toEqual([0, 200, 0, 255]);
    expect(Math.abs(at(made, 10, 5)[3] - 128)).toBeLessThanOrEqual(13);
  });

  it('squeezed far beyond the samples a pixel takes (two hundredfold), a line 1 px wide is still in every row', () => {
    // 4000 columns into 20: a pixel takes in 200, more than WARP_SAMPLES along a side; its samples are taken from a
    // reduced copy of the source then (WARP_SAMPLES of the source itself, 3 pixels apart, fell beside column 2003)
    expect(WARP_SAMPLES).toBeLessThan(200);
    const src = picture(4000, 10, x => x === 2003 ? [255, 0, 0, 255] : null);
    const [made, was] = both(src, 0, 0, corners([[0, 0], [20, 0], [20, 10], [0, 10]]));
    for (let y = 0; y < 10; y++) {
      const p = at(made, 10, y);
      expect(p[3], `row ${y}: ${p}`).toBeGreaterThan(0);
      expect(p[3]).toBeLessThanOrEqual(3);
      expect(p[0]).toBeGreaterThan(200);
    }
    expect(was.data.some((v, i) => i % 4 === 3 && v > 0), 'one sample per pixel lost it').toBe(false);
  });

  it('in perspective squeezing the top side some 57 times, the line stays along its squeezed length', () => {
    // a transparent 4000 × 4000 picture with a red line 1 × 550 px at (1993, 50); the top side squeezed to 70 px, from
    // (1965, 0) to (2035, 0). What lands near the top is made (a part of the result: the same pixels as of the whole)
    const src = new ImageData(new Uint8ClampedArray(4000 * 4000 * 4), 4000, 4000);
    for (let y = 50; y < 600; y++) src.data.set([255, 0, 0, 255], (y * 4000 + 1993) * 4);
    const B = { x: 0, y: 0, w: 4000, h: 4000 }, to = corners([[1965, 0], [2035, 0], [4000, 4000], [0, 4000]]);
    const h = homography(rectQuad(B), to), inv = homography(to, rectQuad(B)), near = applyH(h, 2000, 2000);
    const r = { x: 1950, y: 0, w: 100, h: 100 };
    const made = read(warp(src, 0, 0, inv, r, 1, near)), was = oneSample(src, 0, 0, inv, r, 1, near);
    const y0 = Math.ceil(applyH(h, 1993.5, 50).y), y1 = Math.floor(applyH(h, 1993.5, 600).y);
    expect(y1 - y0).toBeGreaterThan(10);
    const alpha = (img: ImageData, y: number) => { let n = 0; for (let x = 0; x < img.width; x++) n += img.data[(y * img.width + x) * 4 + 3]; return n; };
    for (let y = y0; y < y1; y++) expect(alpha(made, y), `row ${y}`).toBeGreaterThan(0);
    let rows = 0;
    for (let y = y0; y < y1; y++) if (alpha(was, y)) rows++;
    expect(rows, 'one sample per pixel lost it').toBe(0);
  });

  it('quick (a preview while a handle is dragged): one sample per pixel everywhere, as before, however it shrinks', () => {
    for (const [to, k] of [[corners([[1965, 0], [2035, 0], [4000, 600], [0, 600]]), 1], [corners([[100, 0], [500, 150], [380, 480], [-20, 330]]), 0.37], [corners([[0, 0], [20, 0], [20, 20], [0, 20]]), 0.5]] as [Quad, number][]) {
      const src = picture(300, 200, (x, y) => [x % 256, y, 128, x % 7 ? 255 : 90]);
      const B = { x: 0, y: 0, w: 300, h: 200 }, inv = homography(to, rectQuad(B)), r = quadBounds(to), near = applyH(homography(rectQuad(B), to), 150, 100);
      const made = read(warp(src, 0, 0, inv, r, k, near, true)), was = oneSample(src, 0, 0, inv, r, k, near);
      let diff = 0;
      for (let i = 0; i < made.data.length; i++) diff = Math.max(diff, Math.abs(made.data[i] - was.data[i]));
      expect(diff).toBe(0);
    }
  });

  it('squeezed along a turned side only, the other side keeps its detail (the reduced copy is chosen by the short axis)', () => {
    // 1-px rows, red and blue in turn, 384 × 128 at (100, 200): turned 45° and squeezed to a third of its width, its
    // height kept. A pixel of the result takes in about 3 source pixels along the rows and 1 across them: neighbouring
    // pixels differ, red-ish and blue-ish, as an average over each pixel's own area has them (taken here from 32 × 32
    // points of it); not all one purple
    const src = picture(384, 128, (_, y) => y % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255]);
    const c = { x: 292, y: 264 }, turn = (x: number, y: number) => ({ x: c.x + (x - y) * Math.SQRT1_2, y: c.y + (x + y) * Math.SQRT1_2 });
    const to = [turn(-64, -64), turn(64, -64), turn(64, 64), turn(-64, 64)] as Quad;
    const B = { x: 100, y: 200, w: 384, h: 128 }, inv = homography(to, rectQuad(B)), r = quadBounds(to);
    const made = read(warp(src, 100, 200, inv, r, 1, c));
    const ideal = (i: number, j: number) => {
      const acc = [0, 0, 0];
      for (let t = 0; t < 32; t++) for (let s = 0; s < 32; s++) {
        const p = applyH(inv, r.x + i + (s + 0.5) / 32, r.y + j + (t + 0.5) / 32), x = Math.floor(p.x - 100), y = Math.floor(p.y - 200);
        const o = (y * 384 + x) * 4;
        for (let ch = 0; ch < 3; ch++) acc[ch] += src.data[o + ch] / 1024;
      }
      return acc;
    };
    let spread = 0, worst = 0;
    for (let j = r.h / 2 - 10; j < r.h / 2 + 10; j++) {
      const i = Math.floor(r.w / 2), p = at(made, i, j), want = ideal(i, j);
      spread = Math.max(spread, Math.abs(p[0] - p[2]));
      worst = Math.max(worst, Math.abs(p[0] - want[0]), Math.abs(p[2] - want[2]));
    }
    expect(spread, 'red and blue told apart').toBeGreaterThan(60);
    expect(worst, 'against the average over each pixel').toBeLessThanOrEqual(45);
  });

  it('squeezed a hundredfold across only, 1-px rows keep their colours (the copy is reduced across only)', () => {
    // 4000 × 3000 of 1-px rows, red and blue in turn, its right side moved from x = 4000 to x = 40 (Distort): each pixel
    // of the result takes in 100 source pixels of one row, all of one colour
    const W = 4000, Hh = 3000, data = new Uint8ClampedArray(W * Hh * 4);
    for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) data.set(y % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255], (y * W + x) * 4);
    const src = new ImageData(data, W, Hh), B = { x: 0, y: 0, w: W, h: Hh }, to = corners([[0, 0], [40, 0], [40, 3000], [0, 3000]]);
    const made = read(warp(src, 0, 0, homography(to, rectQuad(B)), { x: 0, y: 0, w: 40, h: 3000 }, 1, { x: 20, y: 1500 }));
    for (const y of [1, 2, 1500, 1501, 2998]) for (const x of [1, 20, 38]) {
      const p = at(made, x, y), want = y % 2 ? [0, 0, 255] : [255, 0, 0];
      for (let ch = 0; ch < 3; ch++) expect(Math.abs(p[ch] - want[ch]), `(${x}, ${y}): ${p}`).toBeLessThanOrEqual(16);
    }
  });

  it('Perspective Crop narrowing to a point: a pixel is about the average over its own area', () => {
    // a white 1000 × 1000 picture with black columns 501–502, its frame [(499, 10), (501, 10), (999, 990), (1, 990)]
    // straightened as Perspective Crop does (500 × 1099). Pixel (251, 1098) against the average over its area (64 × 64
    // points of it), and a few more along the bottom row, where the frame is widest
    const src = picture(1000, 1000, x => x === 501 || x === 502 ? [0, 0, 0, 255] : [255, 255, 255, 255]);
    const q = corners([[499, 10], [501, 10], [999, 990], [1, 990]]);
    const len = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
    const W = Math.max(1, Math.round((len(q[0], q[1]) + len(q[3], q[2])) / 2)), Hh = Math.max(1, Math.round((len(q[0], q[3]) + len(q[1], q[2])) / 2));
    const inv = homography(rectQuad({ x: 0, y: 0, w: W, h: Hh }), q), made = read(warp(src, 0, 0, inv, { x: 0, y: 0, w: W, h: Hh }));
    const exact = (i: number, j: number) => {
      let sum = 0;
      for (let t = 0; t < 64; t++) for (let s = 0; s < 64; s++) {
        const p = applyH(inv, i + (s + 0.5) / 64, j + (t + 0.5) / 64), x = Math.floor(p.x), y = Math.floor(p.y);
        sum += x === 501 || x === 502 ? 0 : 255;
      }
      return sum / 4096;
    };
    expect([W, Hh]).toEqual([500, 1099]);
    for (const i of [249, 250, 251, 252]) {
      const want = exact(i, 1098), got = at(made, i, 1098)[0];
      expect(Math.abs(got - want), `(${i}, 1098): ${got} for about ${want.toFixed(0)}`).toBeLessThanOrEqual(40);
    }
  });

  it('sheared, its area kept (each side of a pixel taken back no longer than 1.5 px): one sample per pixel, as before', () => {
    // 1-px rows, red and blue in turn, 128 × 128 at (128, 128), its top side moved 128 px right: a row keeps its colour
    const src = picture(128, 128, (_, y) => y % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255]);
    const to = corners([[256, 128], [384, 128], [256, 256], [128, 256]]);
    const [made, was] = both(src, 128, 128, to);
    let diff = 0;
    for (let i = 0; i < made.data.length; i++) diff = Math.max(diff, Math.abs(made.data[i] - was.data[i]));
    expect(diff).toBe(0);
    expect(at(made, 255 - 128, 192 - 128)).toEqual([255, 0, 0, 255]);
  });

  it('a canvas reaching beyond its pixels gives the same result as one trimmed to them, however strong the squeeze', () => {
    // a 90 × 70 picture of stripes at (37, 21) on a transparent 300 × 200 canvas at (0, 0), or on its own canvas; in
    // strong perspective, to a point beyond the picture (the reduced copies are sampled: their grid is the document's)
    const on = (x: number, y: number) => x >= 37 && x < 127 && y >= 21 && y < 91 ? ((x + y) % 3 ? [200, 40, 40, 255] : [40, 40, 200, 160]) : null;
    const full = picture(300, 200, on), own = picture(90, 70, (x, y) => on(x + 37, y + 21));
    const B = { x: 0, y: 0, w: 300, h: 200 };
    for (const q of [[[140, 0], [146, 0], [300, 200], [0, 200]], [[0, 0], [300, 90], [300, 110], [0, 200]], [[149, 99], [151, 99], [151, 101], [149, 101]]]) {
      const to = corners(q), inv = homography(to, rectQuad(B)), r = quadBounds(to), near = applyH(homography(rectQuad(B), to), 150, 100);
      for (const k of [1, 0.37]) {
        const a = read(warp(full, 0, 0, inv, r, k, near)), b = read(warp(own, 37, 21, inv, r, k, near));
        let diff = 0;
        for (let i = 0; i < a.data.length; i++) diff = Math.max(diff, Math.abs(a.data[i] - b.data[i]));
        expect(diff, `${JSON.stringify(q)} at ${k}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('a preview at a reduced size (not a whole fraction) counts its own, larger pixels: a detail Enter keeps it shows too', () => {
    // a line 1 px wide squeezed fivefold, at 0.37 of the size: a preview pixel takes in some 13.5 source pixels across,
    // and every row of the preview has the line, its alpha in the row adding up to what it covers (255 / 13.5)
    const src = picture(500, 100, x => x === 251 ? [255, 0, 0, 255] : null);
    const to = corners([[0, 0], [100, 0], [100, 100], [0, 100]]);
    const [made] = both(src, 0, 0, to, 0.37);
    expect([made.width, made.height]).toEqual([37, 37]);
    for (let y = 0; y < 37; y++) {
      let n = 0;
      for (let x = 0; x < 37; x++) n += at(made, x, y)[3];
      expect(Math.abs(n - 255 / 13.5), `row ${y}: ${n}`).toBeLessThanOrEqual(6);
    }
  });

  it('a preview at a reduced size shows what the full size makes, reduced', () => {
    // squeezed tenfold, the half-size preview is the full-size result with its 2 × 2 blocks averaged
    const src = picture(200, 50, x => x === 101 ? [255, 0, 0, 255] : x > 150 ? [0, 0, 255, 255] : null);
    const to = corners([[0, 0], [20, 0], [20, 50], [0, 50]]);
    const [full] = both(src, 0, 0, to), [made] = both(src, 0, 0, to, 0.5);
    expect([made.width, made.height]).toEqual([10, 25]);
    for (let y = 0; y < 25; y++) for (let x = 0; x < 10; x++) {
      // (premultiplied, as the averages are)
      const want = [0, 0, 0, 0];
      for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const p = at(full, 2 * x + i, 2 * y + j);
        for (let c = 0; c < 3; c++) want[c] += p[c] * p[3] / 255 / 4;
        want[3] += p[3] / 4;
      }
      const p = at(made, x, y), got = [p[0] * p[3] / 255, p[1] * p[3] / 255, p[2] * p[3] / 255, p[3]];
      for (let c = 0; c < 4; c++) expect(Math.abs(got[c] - want[c]), `(${x}, ${y}) channel ${c}: ${got} for ${want}`).toBeLessThanOrEqual(4);
    }
    expect(at(made, 5, 12)[3], 'the line, as faint as the full size reduced').toBeGreaterThan(6);
  });
});
