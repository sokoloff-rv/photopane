// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { homography, applyH, rectQuad, H, P } from '../../src/core/geom';
import { meshTiles, canvasToPicture, groupRects, exactPlan, Tile, H9 } from '../../src/core/meshwarp';
import type { Rect } from '../../src/core/util';

// The tiles Free Transform's preview of a distorted box is drawn in: whole pixels of the canvas drawn on, finer where
// the perspective bends the picture most, so that no point shows the picture farther than asked from where the
// mapping (and Enter) puts it; side by side, without gaps or overlaps.

const B: Rect = { x: 0, y: 0, w: 4000, h: 3000 };
const STRONG: P[] = [{ x: 1750, y: 0 }, { x: 2250, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];
const ID = () => new DOMMatrix();

/** Where a tile shows the picture's point that the canvas pixel point p takes it to, against p itself (canvas pixels). */
function worst(h: H, tiles: Tile[], n = 6, T = ID(), sx = 0, sy = 0): number {
  let m = 0;
  for (const t of tiles) for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const X = t.x + t.w * i / n, Y = t.y + t.h * j / n, [a, b, c, d, e, f] = t.m;
    // the picture's point the tile draws at (X, Y), where the mapping puts it, on the canvas
    const q = applyH(h, a * X + c * Y + e + sx, b * X + d * Y + f + sy), p = new DOMPoint(q.x, q.y).matrixTransform(T);
    m = Math.max(m, Math.hypot(p.x - X, p.y - Y));
  }
  return m;
}
/** How many times each pixel of a w × h canvas is drawn by the tiles. */
function coverage(tiles: Tile[], w: number, h: number): Uint8Array {
  const c = new Uint8Array(w * h);
  for (const t of tiles) for (let y = t.y; y < t.y + t.h; y++) for (let x = t.x; x < t.x + t.w; x++) if (x >= 0 && y >= 0 && x < w && y < h) c[y * w + x]++;
  return c;
}

const apply9 = (G: H9, x: number, y: number) => { const w = G[6] * x + G[7] * y + G[8]; return { x: (G[0] * x + G[1] * y + G[2]) / w, y: (G[3] * x + G[4] * y + G[5]) / w }; };

describe('canvasToPicture', () => {
  it('takes a pixel of a reduced, moved canvas to the picture\'s own pixel the mapping takes it to', () => {
    const h = homography(rectQuad(B), STRONG), inv = homography(STRONG, rectQuad(B));
    const T = new DOMMatrix([0.25, 0, 0, 0.25, -30, 12]), G = canvasToPicture(inv, T, 100, -50);
    for (const [x, y] of [[2000, 1500], [1800, 40], [100, 2900]]) {
      const s = applyH(h, x, y), d = new DOMPoint(s.x, s.y).matrixTransform(T), g = apply9(G, d.x, d.y);
      expect(g.x).toBeCloseTo(x - 100, 6);
      expect(g.y).toBeCloseTo(y + 50, 6);
    }
  });

  // (a 1024 × 256 layer at (0, 320) in perspective, its top side 512: the line where it turns over is document row 64;
  // the screen's preview starting at that row put it at the canvas's first pixel, and divided by 0 there: no tile drawn)
  it('a canvas whose first pixel lies on the line where the perspective turns over: the tiles are made all the same', () => {
    const L = { x: 0, y: 320, w: 1024, h: 256 }, quad = [{ x: 256, y: 320 }, { x: 768, y: 320 }, { x: 1024, y: 576 }, { x: 0, y: 576 }];
    const inv = homography(quad, rectQuad(L)), T = new DOMMatrix([1, 0, 0, 1, 0, -64]);
    const G = canvasToPicture(inv, T, 0, 320);
    expect(Math.abs(G[8])).toBeLessThan(1e-9);
    const near = new DOMPoint(512, 448).matrixTransform(T);
    const tiles = meshTiles(G, { x: 0, y: 0, w: 1024, h: 600 }, { tol: () => 0.25, part: { x: 0, y: 0, w: 1024, h: 256 }, near: { x: near.x, y: near.y } });
    const ok = tiles.filter(t => t.ok);
    expect(ok.length).toBeGreaterThan(10);
    // (the middle of the layer, row 448 of the document, is drawn by a tile)
    expect(ok.some(t => t.x <= 512 && t.x + t.w > 512 && t.y <= 384 && t.y + t.h > 384)).toBe(true);
  });
});

describe('groupRects', () => {
  it('gathers rectangles by the squares they start in: two far apart are not put in one box', () => {
    const gs = groupRects([{ x: 0, y: 0, w: 2, h: 2 }, { x: 5, y: 3, w: 1, h: 1 }, { x: 3900, y: 2900, w: 2, h: 2 }], 128);
    expect(gs.length).toBe(2);
    expect(gs.map(g => g.box)).toEqual([{ x: 0, y: 0, w: 6, h: 4 }, { x: 3900, y: 2900, w: 2, h: 2 }]);
  });
});

describe('meshTiles', () => {
  const cases: [string, P[]][] = [
    ['strong perspective (the top side 500 of 4000)', STRONG],
    ['a corner pulled far out', [{ x: -3000, y: -2000 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }]],
    ['perspective sideways', [{ x: 0, y: 0 }, { x: 4000, y: 1200 }, { x: 4000, y: 1800 }, { x: 0, y: 3000 }]],
  ];
  for (const [what, quad] of cases) it(`${what}: every point within a quarter of a pixel, each pixel drawn once`, () => {
    const h = homography(rectQuad(B), quad), G = canvasToPicture(homography(quad, rectQuad(B)), ID(), 0, 0);
    const box = { x: 0, y: 0, w: 4000, h: 3000 };
    const tiles = meshTiles(G, box, { tol: () => 0.25, part: B, most: 1e5 });
    expect(tiles.length).toBeGreaterThan(10);
    expect(tiles.every(t => t.ok && Number.isInteger(t.x) && Number.isInteger(t.y) && Number.isInteger(t.w) && Number.isInteger(t.h))).toBe(true);
    expect(worst(h, tiles)).toBeLessThanOrEqual(0.25 * 1.1);
    // (no pixel twice; every pixel well inside where the picture lands, once)
    const c = coverage(tiles, 4000, 3000);
    expect(c.every(n => n <= 1)).toBe(true);
    for (const [u, v] of [[0.5, 0.5], [0.1, 0.9], [0.9, 0.95], [0.5, 0.02]]) {
      const p = applyH(h, B.w * u, B.h * v);
      if (p.x >= 0 && p.y >= 0 && p.x < 4000 && p.y < 3000) expect(c[Math.floor(p.y) * 4000 + Math.floor(p.x)], `${u}, ${v}`).toBe(1);
    }
  });

  it('a coarser distance takes fewer tiles; the distance may differ by where a tile is', () => {
    const G = canvasToPicture(homography(STRONG, rectQuad(B)), ID(), 0, 0), h = homography(rectQuad(B), STRONG);
    const box = { x: 0, y: 0, w: 4000, h: 3000 };
    const fine = meshTiles(G, box, { tol: () => 0.25, part: B, most: 1e5 }), coarse = meshTiles(G, box, { tol: () => 2, part: B });
    expect(coarse.length).toBeLessThan(fine.length / 2);
    expect(worst(h, coarse)).toBeLessThanOrEqual(2 * 1.1);
    const half = meshTiles(G, box, { tol: t => (t.x + t.w <= 2000 ? 0.25 : 4), part: B, most: 1e5 });
    expect(worst(h, half.filter(t => t.x + t.w <= 2000))).toBeLessThanOrEqual(0.25 * 1.1);
    expect(half.length).toBeLessThan(fine.length);
  });

  it('on a reduced canvas (the screen\'s preview), the tiles are its pixels and the distance is in them', () => {
    const T = new DOMMatrix([0.2, 0, 0, 0.2, 10, 5]), h = homography(rectQuad(B), STRONG);
    const G = canvasToPicture(homography(STRONG, rectQuad(B)), T, 0, 0);
    const tiles = meshTiles(G, { x: 10, y: 5, w: 800, h: 600 }, { tol: () => 0.25, part: B });
    expect(tiles.every(t => t.ok)).toBe(true);
    expect(worst(h, tiles, 6, T)).toBeLessThanOrEqual(0.25 * 1.1);
    expect(tiles.length).toBeLessThan(meshTiles(canvasToPicture(homography(STRONG, rectQuad(B)), ID(), 0, 0), { x: 0, y: 0, w: 4000, h: 3000 }, { tol: () => 0.25, part: B }).length);
  });

  it('tiles showing nothing of the picture\'s part are left out', () => {
    const G = canvasToPicture(homography(STRONG, rectQuad(B)), ID(), 0, 0);
    const tiles = meshTiles(G, { x: 0, y: 0, w: 4000, h: 3000 }, { tol: () => 0.25, part: B });
    // (the corners above the narrow top side, left and right, are outside the picture)
    const c = coverage(tiles, 4000, 3000);
    expect(c[10 * 4000 + 200]).toBe(0);
    expect(c[10 * 4000 + 3800]).toBe(0);
    // only the picture's left half drawn: nothing of its right half's place
    const left = meshTiles(G, { x: 0, y: 0, w: 4000, h: 3000 }, { tol: () => 0.25, part: { x: 0, y: 0, w: 2000, h: 3000 } });
    const cl = coverage(left, 4000, 3000);
    expect(cl[2900 * 4000 + 3500]).toBe(0);
    expect(cl[2900 * 4000 + 500]).toBe(1);
  });

  it('a box pushed in: nothing beyond the line where the perspective turns over; tiles crossed by it are left to be worked out exactly', () => {
    const quad = [{ x: 3000, y: 2500 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }];
    const inv = homography(quad, rectQuad(B)), G = canvasToPicture(inv, ID(), 0, 0), near = applyH(homography(rectQuad(B), quad), 2000, 1500);
    const tiles = meshTiles(G, { x: 0, y: 0, w: 4000, h: 3000 }, { tol: () => 0.25, part: B, near, most: 1e5 });
    const w = (x: number, y: number) => G[6] * x + G[7] * y + 1, side = Math.sign(w(near.x, near.y));
    for (const t of tiles.filter(t => t.ok)) for (const [x, y] of [[t.x, t.y], [t.x + t.w, t.y], [t.x + t.w, t.y + t.h], [t.x, t.y + t.h]]) expect(Math.sign(w(x, y))).toBe(side);
    const rest = tiles.filter(t => !t.ok);
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.every(t => t.w * t.h <= 2)).toBe(true);
    expect(coverage(tiles, 4000, 3000).every(n => n <= 1)).toBe(true);
  });

  it('at most `most` tiles: beyond them, tiles are kept as they are, not fine enough, still each pixel once', () => {
    const G = canvasToPicture(homography(STRONG, rectQuad(B)), ID(), 0, 0);
    const tiles = meshTiles(G, { x: 0, y: 0, w: 4000, h: 3000 }, { tol: () => 0.25, part: B, most: 50 });
    expect(tiles.length).toBeLessThanOrEqual(50);
    expect(tiles.some(t => !t.ok)).toBe(true);
    expect(coverage(tiles, 4000, 3000).every(n => n <= 1)).toBe(true);
  });
});

describe('exactPlan', () => {
  // (parts of 1 × 1 px scattered over squares of 128 px: few pixels counted, but each square's box, worked out whole,
  // took far more; the boxes themselves are kept within the most pixels)
  it('keeps the boxes worked out, gaps included, within the most pixels: coarser where they would be more', () => {
    const rs = [];
    for (let y = 0; y < 2000; y += 128) for (let x = 0; x < 3000; x += 128) rs.push({ x, y, w: 1, h: 1 }, { x: x + 126, y: y + 126, w: 1, h: 1 });
    const counted = rs.length, boxes = groupRects(rs, 128).reduce((n, g) => n + g.box.w * g.box.h, 0);
    expect(counted).toBeLessThan(500_000);
    expect(boxes).toBeGreaterThan(500_000);
    const p = exactPlan(rs, 128, 1, 500_000);
    expect(p.pixels).toBeLessThanOrEqual(500_000);
    expect(p.scale).toBeLessThan(1);
    expect(p.pixels).toBe(p.groups.reduce((n, g) => n + Math.max(1, Math.round(g.box.w * p.scale)) * Math.max(1, Math.round(g.box.h * p.scale)), 0));
    // within the most pixels: at the size asked for
    const small = exactPlan([{ x: 10, y: 10, w: 50, h: 40 }], 128, 0.5, 500_000);
    expect(small).toMatchObject({ scale: 0.5, pixels: 25 * 20 });
  });
});
