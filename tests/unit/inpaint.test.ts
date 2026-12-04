import { describe, expect, it } from 'vitest';
import { contentAwareFill } from '../../src/core/inpaint';

/**
 * A reference measurement of the content-aware fill on synthetic pictures: holes are cut out of a picture whose
 * every pixel is known, filled, and the result is measured against stored limits. The picture is made here from a
 * formula (a fixed seed), so the numbers are the same on every machine.
 *
 * What is measured:
 *  - `err`: the mean difference in luma between the filled pixels and the pixels that were there (0…255);
 *  - `seam`: the mean step in luma across the hole's border, relative to the steps between neighbours just outside
 *    it (1: the border is as busy as the picture around it; a visible cut is several times that);
 *  - `tone`: the mean difference between the average luma of the 6 px just outside and just inside the border
 *    (a step in brightness along the border).
 * The limits are the values measured when the test was written (in the comment of each case) with about half as
 * much again for small changes of the algorithm; a real regression (a hole left flat, a visible border) is several
 * times over them. The grain alone gives an `err` of about 2.5.
 */

const W = 240, H = 180;

/** A deterministic picture: a soft sky-to-ground gradient, diagonal stripes in the lower part, fine grain. */
function picture(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const t = y / H;
    const stripes = y > 100 ? 28 * Math.sin((x + y * 0.6) * 0.35) : 0;
    const wave = 10 * Math.sin(x * 0.05) * Math.cos(y * 0.04);
    const grain = (rnd() - 0.5) * 10;
    d[i] = 90 + 80 * t + stripes + wave + grain;
    d[i + 1] = 130 + 30 * t + stripes * 0.8 + wave + grain;
    d[i + 2] = 200 - 110 * t + stripes * 0.5 + wave + grain;
    d[i + 3] = 255;
  }
  return d;
}

type Shape = { rect: [number, number, number, number] } | { ellipse: [number, number, number, number] };
function holeOf(s: Shape): Uint8Array {
  const hole = new Uint8Array(W * H);
  if ('rect' in s) {
    const [x, y, w, h] = s.rect;
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) hole[j * W + i] = 1;
  } else {
    const [cx, cy, rx, ry] = s.ellipse;
    for (let j = Math.floor(cy - ry); j <= cy + ry; j++) for (let i = Math.floor(cx - rx); i <= cx + rx; i++) {
      const u = (i - cx) / rx, v = (j - cy) / ry;
      if (u * u + v * v <= 1) hole[j * W + i] = 1;
    }
  }
  return hole;
}

const luma = (d: Uint8ClampedArray, i: number) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];

function measure(out: Uint8ClampedArray, truth: Uint8ClampedArray, hole: Uint8Array) {
  // distance from the border, both ways (chessboard, up to 8)
  const din = new Uint8Array(W * H).fill(255), dout = new Uint8Array(W * H).fill(255);
  for (let i = 0; i < W * H; i++) { if (hole[i]) dout[i] = 0; else din[i] = 0; }
  for (const d of [din, dout]) {
    for (let pass = 0; pass < 8; pass++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!d[i]) continue;
      let m = d[i];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        m = Math.min(m, d[yy * W + xx] + 1);
      }
      d[i] = m;
    }
  }
  let err = 0, n = 0, cross = 0, nc = 0, ring = 0, nr = 0, tone = 0, nt = 0, untouched = true;
  for (let i = 0; i < W * H; i++) {
    if (hole[i]) { err += Math.abs(luma(out, i) - luma(truth, i)); n++; }
    else for (let k = 0; k < 4; k++) if (out[i * 4 + k] !== truth[i * 4 + k]) untouched = false;
  }
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (hole[i]) continue;
    for (const j of [i + 1, i + W, i - 1, i - W]) {
      if (hole[j]) { cross += Math.abs(luma(out, i) - luma(out, j)); nc++; }
      else if (dout[i] >= 2 && dout[i] <= 6 && dout[j] >= 2 && dout[j] <= 6) { ring += Math.abs(luma(out, i) - luma(out, j)); nr++; }
    }
    if (dout[i] === 1 && (x % 3 === 0 || y % 3 === 0)) {
      let so = 0, no = 0, si = 0, ni = 0;
      for (let dy = -6; dy <= 6; dy++) for (let dx = -6; dx <= 6; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const k = yy * W + xx;
        if (!hole[k] && dout[k] <= 6) { so += luma(out, k); no++; }
        else if (hole[k] && din[k] <= 6) { si += luma(out, k); ni++; }
      }
      if (no > 8 && ni > 8) { tone += Math.abs(so / no - si / ni); nt++; }
    }
  }
  return { err: err / Math.max(1, n), seam: cross / Math.max(1, nc) / Math.max(0.5, ring / Math.max(1, nr)), tone: tone / Math.max(1, nt), untouched };
}

/** The holes, and the most each measure may be (see the limits' note above). */
// measured: 3.39 / 0.85 / 1.46, 3.37 / 0.96 / 1.30, 5.08 / 0.77 / 9.17, 6.65 / 0.79 / 5.69, 4.30 / 0.87 / 5.66, 4.70 / 1.09 / 7.26
const CASES: [string, Shape, { err: number; seam: number; tone: number }][] = [
  ['a rectangle in the smooth part', { rect: [90, 30, 50, 34] }, { err: 5.5, seam: 1.4, tone: 3 }],
  ['an ellipse in the smooth part', { ellipse: [60, 55, 26, 18] }, { err: 5.5, seam: 1.5, tone: 3 }],
  ['a rectangle in the stripes', { rect: [100, 120, 44, 30] }, { err: 8, seam: 1.3, tone: 13 }],
  ['a rectangle across the edge of the stripes', { rect: [150, 84, 40, 36] }, { err: 10, seam: 1.3, tone: 9 }],
  ['a thin strip down the picture', { rect: [200, 20, 8, 140] }, { err: 7, seam: 1.4, tone: 9 }],
  ['a band along the left edge', { rect: [0, 0, 22, H] }, { err: 7.5, seam: 1.7, tone: 11 }],
];

describe('content-aware fill: reference measurement', () => {
  const truth = picture();
  it.each(CASES)('%s', (_name, shape, limit) => {
    const img = new Uint8ClampedArray(truth), hole = holeOf(shape), mask = hole.slice();
    // (what was in the hole is not there to copy)
    for (let i = 0; i < W * H; i++) if (hole[i]) img.set([255, 0, 255, 255], i * 4);
    expect(contentAwareFill(img, W, H, hole)).toBe(true);
    const m = measure(img, truth, mask);
    expect(m.untouched, 'pixels outside the hole are left as they were').toBe(true);
    const measured = `measured: err ${m.err.toFixed(2)}, seam ${m.seam.toFixed(2)}, tone ${m.tone.toFixed(2)}`;
    expect(m.err, measured).toBeLessThanOrEqual(limit.err);
    expect(m.seam, measured).toBeLessThanOrEqual(limit.seam);
    expect(m.tone, measured).toBeLessThanOrEqual(limit.tone);
  });

  it('gives the same result every time', () => {
    const run = () => { const img = new Uint8ClampedArray(truth); contentAwareFill(img, W, H, holeOf({ rect: [100, 120, 44, 30] })); return img; };
    expect(run()).toEqual(run());
  });

  it('has nothing to fill from in a picture that is all hole', () => {
    const img = new Uint8ClampedArray(truth);
    expect(contentAwareFill(img, W, H, new Uint8Array(W * H).fill(1))).toBe(false);
  });
});
