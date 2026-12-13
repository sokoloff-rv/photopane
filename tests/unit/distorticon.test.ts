// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { icon } from '../../src/ui/icons';

type Pt = [number, number];

/** The corners of an outline `M x y x y … Z` (absolute points only). */
function corners(d: string): Pt[] {
  expect(d).toMatch(/^M[\d.\s-]+Z$/);
  const n = d.slice(1, -1).trim().split(/[\s,]+/).map(Number);
  const pts: Pt[] = [];
  for (let i = 0; i < n.length; i += 2) pts.push([n[i], n[i + 1]]);
  return pts;
}
const angle = (a: Pt, b: Pt) => ((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI + 360) % 180;
/** How far apart two directions are, in degrees (0: parallel). */
const apart = (x: number, y: number) => { const d = Math.abs(x - y) % 180; return Math.min(d, 180 - d); };

describe('the Distort icon', () => {
  const svg = icon('distort', 16).querySelector('svg')!;

  it('is drawn in the style of the other icons, at the size asked for', () => {
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('width')).toBe('16');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-width')).toBe('1.75');
  });

  it('is a frame pulled into a free shape: four corners, no two sides parallel (unlike Perspective\'s trapezoid)', () => {
    const paths = svg.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    const q = corners(paths[0].getAttribute('d')!);
    expect(q).toHaveLength(4);
    const sides = q.map((p, i) => angle(p, q[(i + 1) % 4]));
    expect(apart(sides[0], sides[2]), 'top and bottom').toBeGreaterThan(10);
    expect(apart(sides[1], sides[3]), 'left and right').toBeGreaterThan(10);
    for (const [x, y] of q) for (const v of [x, y]) { expect(v).toBeGreaterThanOrEqual(1); expect(v).toBeLessThanOrEqual(23); }
  });

  it('has a handle on each of its four corners, inside the picture', () => {
    const q = corners(svg.querySelector('path')!.getAttribute('d')!);
    const handles = [...svg.querySelectorAll('rect')].map(r => ['x', 'y', 'width', 'height'].map(k => +r.getAttribute(k)!));
    expect(handles).toHaveLength(4);
    for (const [x, y] of q) {
      const h = handles.find(([hx, hy, w, hh]) => Math.abs(hx + w / 2 - x) < 0.01 && Math.abs(hy + hh / 2 - y) < 0.01);
      expect(h, `a handle on ${x}, ${y}`).toBeDefined();
      expect(h![0]).toBeGreaterThanOrEqual(0);
      expect(h![1]).toBeGreaterThanOrEqual(0);
      expect(h![0] + h![2]).toBeLessThanOrEqual(24);
      expect(h![1] + h![3]).toBeLessThanOrEqual(24);
    }
  });

  it('differs from the Perspective icon next to it', () => {
    expect(icon('distort').innerHTML).not.toBe(icon('perspective').innerHTML);
  });
});
