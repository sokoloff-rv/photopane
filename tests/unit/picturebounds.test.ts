import { describe, expect, it } from 'vitest';
import { pictureBounds } from '../../src/ui/picturebounds';

describe('picture bounds in the viewport', () => {
  it('rounds the origin and each size in physical pixels at fractional display scaling', () => {
    const b = pictureBounds({ width: 802, height: 1203, panX: -12.6, panY: 4.3, zoom: 0.16 }, 1.25);
    expect(b).toEqual({ x: -16, y: 5, w: 160, h: 241, sx: 160 / 802, sy: 241 / 1203 });
  });

  it('uses the same rounded edges for enlarged pictures and their parts', () => {
    const b = pictureBounds({ width: 203, height: 262, panX: 4.5, panY: 3, zoom: 0.625 }, 2);
    expect(b).toEqual({ x: 9, y: 6, w: 254, h: 328, sx: 254 / 203, sy: 328 / 262 });
  });

  it('keeps even a very thin picture at least one device pixel wide', () => {
    const b = pictureBounds({ width: 1, height: 900, panX: 0, panY: 0, zoom: 0.01 }, 1);
    expect(b).toEqual({ x: 0, y: 0, w: 1, h: 9, sx: 1, sy: 0.01 });
  });
});
