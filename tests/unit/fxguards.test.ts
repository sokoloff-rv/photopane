import { describe, expect, it } from 'vitest';
import { pixelate } from '../../src/core/fx';

/** The filters of core/fx.ts given a parameter that is not a number (a setting stored wrong): nothing is erased. */
describe('filters with a parameter that is not a number', () => {
  it('Pixelate with a cell that is not a number pixelates in the smallest cells and leaves the picture opaque', () => {
    const w = 6, h = 4, src = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) src.set([p * 10, 100, 200 - p * 5, 255], p * 4);
    const dst = new Uint8ClampedArray(src.length);
    pixelate(src, dst, w, h, Number('16 px'));
    for (let i = 3; i < dst.length; i += 4) expect(dst[i]).toBe(255);
    const two = new Uint8ClampedArray(src.length);
    pixelate(src, two, w, h, 2);
    expect([...dst]).toEqual([...two]);
  });
});
