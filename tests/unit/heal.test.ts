import { describe, expect, it } from 'vitest';
import { healPixels } from '../../src/core/heal';

describe('spot healing at a transparent edge', () => {
  it.each([false, true])('restores the surrounding colour (alpha lock %s)', lockAlpha => {
    const width = 48, height = 40;
    const color = [224, 128, 64];
    const img = new Uint8ClampedArray(width * height * 4);
    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x >= 16) img.set([...color, 255], i * 4);
      if (Math.hypot(x - 17, y - 20) <= 6) mask[i] = 255;
    }
    const blemish = (20 * width + 17) * 4;
    img.set([56, 32, 64, 255], blemish);
    const before = img.slice();
    expect(healPixels(img, width, height, mask, lockAlpha)).not.toBeNull();
    for (let c = 0; c < 3; c++) expect(Math.abs(img[blemish + c] - color[c])).toBeLessThanOrEqual(3);
    expect(img[blemish + 3]).toBeGreaterThan(100);
    if (lockAlpha) {
      for (let i = 3; i < img.length; i += 4) expect(img[i]).toBe(before[i]);
    }
    expect(img.subarray(0, width * 4)).toEqual(before.subarray(0, width * 4));
  });
});
