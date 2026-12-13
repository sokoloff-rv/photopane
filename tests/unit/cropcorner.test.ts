import { describe, expect, it } from 'vitest';
import { rectQuad, type Quad } from '../../src/core/geom';
import { convexQuad, cropCorner } from '../../src/tools/transformgeometry';

describe('Perspective Crop: dragging one corner', () => {
  const start = rectQuad({ x: 40, y: 40, w: 320, h: 320 });

  it('allows a hundredfold difference between the two parallel edges, at either orientation', () => {
    const p = { x: 43.2, y: 40 };
    expect(cropCorner(start, 1, p, 1)).toEqual(p);
    expect(cropCorner([...start].reverse() as Quad, 2, p, 1)).toEqual(p);
  });

  it('slides along the diagonal between its neighbours as the pointer crosses it, at any zoom', () => {
    for (const pixel of [0.25, 1, 4]) {
      // For the bottom right corner the diagonal is x + y = 400.
      for (const x of [100, 200, 300]) {
        const p = cropCorner(start, 2, { x: x - 25, y: 400 - x - 25 }, pixel);
        expect(p.x).toBeCloseTo(x + pixel / Math.SQRT2, 8);
        expect(p.y).toBeCloseTo(400 - x + pixel / Math.SQRT2, 8);
      }
    }
  });

  it('keeps the corner on the same side of both stationary edges, including near either neighbour', () => {
    for (const p of [{ x: 20, y: 500 }, { x: 500, y: 20 }, start[1], start[3]]) {
      const corner = cropCorner(start, 2, p, 1);
      expect(corner.x).toBeGreaterThanOrEqual(41 - 1e-8);
      expect(corner.y).toBeGreaterThanOrEqual(41 - 1e-8);
      expect(Math.hypot(corner.x - p.x, corner.y - p.y)).toBeLessThan(22);
    }
  });

  it('even at high zoom, a full screen pixel between the diagonal and the moving corner gives a real frame', () => {
    const p = cropCorner(start, 2, { x: 100, y: 100 }, 1 / 16);
    expect(convexQuad([start[0], start[1], p, start[3]])).toBe(true);
    expect((p.x + p.y - 400) / Math.SQRT2).toBeCloseTo(1 / 16, 8);
  });

  it('moving across all three boundaries is continuous, including on a turned frame', () => {
    const q: Quad = [{ x: 110, y: 50 }, { x: 390, y: 110 }, { x: 330, y: 380 }, { x: 20, y: 210 }];
    for (let i = 0; i < q.length; i++) {
      let last = q[i];
      for (let j = 1; j <= 360; j++) {
        const a = j * Math.PI / 180;
        const p = cropCorner(q, i, { x: 200 + 350 * Math.cos(a), y: 200 + 350 * Math.sin(a) }, 1);
        const frame = [...q] as Quad;
        frame[i] = p;
        expect(convexQuad(frame)).toBe(true);
        if (j > 1) expect(Math.hypot(p.x - last.x, p.y - last.y)).toBeLessThanOrEqual(350 * Math.PI / 180);
        last = p;
      }
    }
  });

  it('a corner already within one screen pixel of a line does not jump away on the next drag', () => {
    const q: Quad = [start[0], { x: 40.5, y: 40 }, start[2], start[3]];
    expect(cropCorner(q, 1, q[1], 1)).toEqual(q[1]);
    expect(cropCorner(q, 1, { x: 45, y: 40 }, 1)).toEqual({ x: 45, y: 40 });
  });
});
