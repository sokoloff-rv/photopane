// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { applyH, homography, pointInPoly, quadBounds, rectQuad, warp, type Quad } from '../../src/core/geom';
import { hasSurface, marginBounds, quadWarp, withMargins } from '../../src/core/quadwarp';
import { foldedTiles } from '../../src/core/meshwarp';

beforeAll(() => installFakeCanvas());

const box = { x: 35, y: -12, w: 480, h: 320 };
const corners = (p: number[]): Quad => [0, 2, 4, 6].map(i => ({ x: p[i], y: p[i + 1] })) as Quad;
const side = (ratio: number) => corners([0, 160 * (1 - ratio), 480, 0, 480, 320, 0, 160 * (1 + ratio)]);
const cases: [string, Quad][] = [
  ['a very narrow side', side(0.01)],
  ['a side closed to a point', side(0)],
  ['a side just past the point', side(-0.01)],
  ['a symmetric fold', side(-1)],
  ['a fold with unequal wings', side(-0.5)],
  ['an oblique fold', corners([0, 0, 480, 0, 110, 280, 240, 240])],
  ['one corner pushed inside', corners([0, 0, 480, 0, 150, 100, 0, 320])],
  ['one corner on the diagonal', corners([0, 0, 480, 0, 240, 160, 0, 320])],
];

describe('Free Transform across the point where a side closes', () => {
  it('keeps the centre line of both wings when a second algebraic root collapses to the crossing', () => {
    for (const [w, h, y] of [[1800, 1200, 1200], [1920, 1080, 810], [900, 601, 451]]) {
      const q = corners([0, y, w, 0, w, h, 0, h - y]);
      for (const quad of [q, [q[1], q[2], q[3], q[0]]] as Quad[]) {
        const map = quadWarp(box, quad)!, uv = new Float64Array(6);
        const crossing = w * (2 * y - h) / (2 * y);
        let missing = 0, worst = 0;
        // Whole coordinates at the corners of preview tiles, half pixels when applying.
        for (let x = 0.5; x < w; x += 0.5) {
          if (Math.abs(x - crossing) < 1e-6) continue;
          if (!map.inverse(x, h / 2, uv)) { missing++; continue; }
          const p = map.forward(uv[0], uv[1]);
          worst = Math.max(worst, Math.hypot(p.x - x, p.y - h / 2));
        }
        expect(missing, `${w} × ${h}`).toBe(0);
        expect(worst).toBeLessThan(1e-6);
      }
    }
  });

  it('distinguishes a folded box with zero signed area from one with no surface at all', () => {
    expect(hasSurface(side(-1))).toBe(true);
    expect(hasSurface(side(0))).toBe(true);
    expect(hasSurface(corners([0, 0, 50, 0, 0, 0, 0, 50]))).toBe(false);
    expect(hasSurface(corners([0, 0, 50, 50, 40, 40, 30, 30]))).toBe(false);
    expect(hasSurface(corners([0, 0, 50, 0, 20, NaN, 0, 50]))).toBe(false);
  });

  it('meets ordinary perspective continuously, including when the corners exchange places', () => {
    const q = side(0.1), h = homography(rectQuad(box), q);
    expect(quadWarp(box, side(0.25))).toBeNull();
    for (const x of [35, 90, 163, 300, 499]) {
      const p = applyH(h, x, 86), almost = quadWarp(box, side(0.09999999))!.forward(x, 86);
      expect(Math.hypot(p.x - almost.x, p.y - almost.y)).toBeLessThan(0.001);
      const before = quadWarp(box, side(0.000001))!.forward(x, 86);
      const after = quadWarp(box, side(-0.000001))!.forward(x, 86);
      expect(Math.hypot(before.x - after.x, before.y - after.y)).toBeLessThan(0.001);
    }
  });

  it('a detail on the large wing does not jump when the moving corner crosses the far side', () => {
    const q = corners([0, 0, 480, 0, 50, 160, 0, 320]);
    let previous;
    for (let x = 50; x >= -70; x--) {
      q[2] = { x, y: 160 };
      const map = quadWarp(box, q)!, p = map.forward(315, 78), uv = new Float64Array(6);
      if (previous) expect(Math.hypot(p.x - previous.x, p.y - previous.y)).toBeLessThan(2);
      expect(map.inverse(p.x, p.y, uv)).toBe(true);
      expect(uv[0]).toBeCloseTo(315, 5);
      expect(uv[1]).toBeCloseTo(78, 5);
      previous = p;
    }
  });

  it('keeps the same texture at a closed side from every direction of approach', () => {
    const q = rectQuad(box), neighbour = q[1], x = box.x + box.w / 2, y = box.y + box.h / 2;
    q[2] = neighbour;
    const target = quadWarp(box, q)!.forward(x, y);
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      q[2] = { x: neighbour.x + dx, y: neighbour.y + dy };
      const map = quadWarp(box, q)!, p = map.forward(x, y), uv = new Float64Array(6);
      expect(Math.hypot(p.x - target.x, p.y - target.y)).toBeLessThan(1);
      expect(map.inverse(p.x, p.y, uv)).toBe(true);
      expect(uv[0]).toBeCloseTo(x, 6);
      expect(uv[1]).toBeCloseTo(y, 6);
    }
  });

  it('keeps the whole texture inside a concave box as adjacent corners meet on any side', () => {
    const square = { x: 0, y: 0, w: 1000, h: 1000 };
    const q = rectQuad(square);
    for (const [x, y] of [[935, 10], [982, 14], [991, 2]]) {
      q[2] = { x, y };
      for (let i = 0; i < 4; i++) {
        const turned = q.map((_, j) => q[(i + j) % 4]) as Quad;
        for (const corners of [turned, [...turned].reverse() as Quad]) {
          const map = quadWarp(square, corners)!, uv = new Float64Array(6);
          let error = 0;
          for (let u = 5; u < 1000; u += 25) for (let v = 15; v < 1000; v += 25) {
            const p = map.forward(u, v);
            if (!pointInPoly(p, corners) || !map.inverse(p.x, p.y, uv)) throw new Error(`Lost (${u}, ${v}) at (${x}, ${y})`);
            error = Math.max(error, Math.hypot(uv[0] - u, uv[1] - v));
          }
          expect(error).toBeLessThan(1e-5);
        }
      }
    }
  });

  it('continues each edge into the adjoining mask margin, including on a rotated or mirrored layer', () => {
    const rect = rectQuad(box), narrow = side(0.02);
    for (const q of [narrow, [narrow[1], narrow[2], narrow[3], narrow[0]], [...narrow].reverse()] as Quad[]) {
      const map = quadWarp(box, q)!, h = homography(rect, q), inv = homography(q, rect);
      const extended = withMargins(map, inv, map.forward(box.x + 240, box.y + 160));
      for (let i = 0; i < 4; i++) {
        const a = rect[i], b = rect[(i + 1) % 4], dx = b.x - a.x, dy = b.y - a.y;
        const x = a.x + 0.7 * dx, y = a.y + 0.7 * dy, p = map.forward(x, y);
        const edge = { x: q[(i + 1) % 4].x - q[i].x, y: q[(i + 1) % 4].y - q[i].y };
        const sign = Math.sign(edge.x * (q[(i + 2) % 4].y - q[i].y) - edge.y * (q[(i + 2) % 4].x - q[i].x));
        const k = sign * 1e-6 / Math.hypot(edge.x, edge.y);
        const X = p.x + edge.y * k, Y = p.y - edge.x * k, uv = new Float64Array(6);
        expect(map.inverse(X, Y, uv)).toBe(false);
        expect(extended.inverse(X, Y, uv)).toBe(true);
        expect(Math.hypot(uv[0] - x, uv[1] - y)).toBeLessThan(0.001);
        const r = marginBounds(map.margins!, { x: x - 2, y: y - 2, w: 4, h: 4 });
        const onPlane = applyH(inv, X, Y);
        expect(onPlane.x).toBeGreaterThanOrEqual(r.x);
        expect(onPlane.y).toBeGreaterThanOrEqual(r.y);
        expect(onPlane.x).toBeLessThanOrEqual(r.x + r.w);
        expect(onPlane.y).toBeLessThanOrEqual(r.y + r.h);
        const back = applyH(h, onPlane.x, onPlane.y);
        expect(Math.hypot(back.x - X, back.y - Y)).toBeLessThan(1e-6);
      }
    }
  });

  for (const [name, q] of cases) {
    it(name + ' covers just the outline and round trips points in both directions', () => {
      for (const quad of [q, [q[1], q[2], q[3], q[0]], [q[3], q[2], q[1], q[0]]] as Quad[]) {
        const map = quadWarp(box, quad)!, uv = new Float64Array(6);
        expect(hasSurface(quad)).toBe(true);
        expect(map).not.toBeNull();
        let wrong = 0, farthest = 0;
        for (let y = 0.27; y < 320; y += 9) for (let x = 0.42; x < 480; x += 9) {
          const inside = map.inverse(x, y, uv);
          if (inside !== pointInPoly({ x, y }, quad)) wrong++;
          if (!inside) continue;
          const p = map.forward(uv[0], uv[1]);
          farthest = Math.max(farthest, Math.hypot(x - p.x, y - p.y));
        }
        expect(wrong).toBe(0);
        expect(farthest).toBeLessThan(1e-6);
        for (const [x, y] of [[100, 24], [435, 222], [410, 42], [46, 248]]) {
          const p = map.forward(x, y);
          expect(map.inverse(p.x, p.y, uv)).toBe(true);
          expect(uv[0]).toBeCloseTo(x, 6);
          expect(uv[1]).toBeCloseTo(y, 6);
          // The sampler uses this derivative to size the filter over a compressed detail.
          for (const axis of [0, 1]) {
            const a = new Float64Array(6), b = new Float64Array(6), dx = axis ? 0 : 1e-5, dy = axis ? 1e-5 : 0;
            map.inverse(p.x + dx, p.y + dy, a);
            map.inverse(p.x - dx, p.y - dy, b);
            for (const j of [0, 1]) expect((a[j] - b[j]) / 2e-5).toBeCloseTo(uv[2 + axis * 2 + j], 3);
          }
        }
      }
    });
  }

  it('includes both places where a strip crosses the inside diagonal in its bounds', () => {
    const square = { x: 0, y: 0, w: 400, h: 400 };
    const map = quadWarp(square, corners([0, 0, 400, 0, 120, 80, 0, 400]))!;
    const strip = map.outline({ x: 0, y: 80, w: 400, h: 80 });
    expect(strip).toHaveLength(6);
    expect(quadBounds(strip).y).toBeLessThanOrEqual(32);
  });

  it('draws tiles at the tip of a bent strip even if their corners are outside the layer', () => {
    const r = { x: 0, y: 0, w: 400, h: 400 };
    const q = corners([0, 0, 400, 0, 40, 200, 0, 400]);
    const map = quadWarp(r, q)!, part = { ...r, h: 50 };
    const bounds = quadBounds(map.outline({ ...part, y: 280 }));
    const tiles = foldedTiles(map, q, new DOMMatrix(), 0, 280, bounds, { part, tol: () => 0.25 });
    const uv = new Float64Array(6);
    expect(map.inverse(34.5, 177.5, uv)).toBe(true);
    expect(uv[1]).toBeGreaterThan(280);
    expect(uv[1]).toBeLessThan(330);
    expect(tiles.some(t => t.x <= 34 && t.y <= 177 && t.x + t.w > 34 && t.y + t.h > 177)).toBe(true);
  });

  it('draws both wings, reversing only the left one, at a nonzero layer offset', () => {
    const src = new ImageData(box.w, box.h), map = quadWarp(box, side(-1))!;
    for (let i = 0; i < src.data.length; i += 4) src.data.set(i < src.data.length / 2 ? [255, 0, 0, 255] : [0, 0, 255, 128], i);
    const c = warp(src, box.x, box.y, map, { ...box, x: 0, y: 0 });
    const pixel = (x: number, y: number) => Array.from(c.getContext('2d')!.getImageData(x, y, 1, 1).data);
    expect(pixel(50, 110)).toEqual([0, 0, 255, 128]);
    expect(pixel(430, 110)).toEqual([255, 0, 0, 255]);
    expect(pixel(50, 220)).toEqual([255, 0, 0, 255]);
    expect(pixel(430, 220)).toEqual([0, 0, 255, 128]);
    expect(pixel(240, 110)).toEqual([0, 0, 0, 0]);
  });
});
