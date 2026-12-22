import { describe, expect, it } from 'vitest';
import { devicePixel, pictureBounds, pixelAt } from '../../src/ui/picturebounds';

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

describe('the picture\'s pixel seen on a device pixel', () => {
  // which pixel of the picture is drawn on each device pixel of one axis: every picture pixel painted in turn over the
  // device pixels whose centres it covers, 1/64 px further, as the viewport draws it from 200 % on (below, where the
  // picture is smoothed, two pixels meeting that close to a centre are seen there mixed half and half: either will do)
  const drawn = (size: number, start: number, scale: number) => {
    const out: number[] = [], e = 1 / 64;
    for (let i = 0; i < size; i++) for (let p = Math.ceil(start + i * scale + e - 0.5); p < start + (i + 1) * scale + e - 0.5; p++) out[p - start] = i;
    return out;
  };

  it('is the one drawn there, on both axes, at any zoom and display scaling', () => {
    for (const dpr of [1, 1.25, 1.5, 2]) for (const zoom of [1, 1.1, 1.37, 1.9, 2, 2.23, 2.67, 3.33, 4.85, 7.17, 12.5, 63.7]) {
      const d = { width: 102, height: 77, panX: -35 / dpr, panY: 18 / dpr, zoom: zoom / dpr }, b = pictureBounds(d, dpr);
      const cols = drawn(d.width, b.x, b.sx), rows = drawn(d.height, b.y, b.sy);
      expect([cols.length, rows.length]).toEqual([b.w, b.h]);
      expect(cols.map((_, i) => pixelAt(b, b.x + i, b.y).x), `columns at ${zoom}, display ${dpr}`).toEqual(cols);
      expect(rows.map((_, j) => pixelAt(b, b.x, b.y + j).y), `rows at ${zoom}, display ${dpr}`).toEqual(rows);
    }
  });

  it('is red on the first red column of a picture 102 pixels wide at 223 %', () => {
    const b = pictureBounds({ width: 102, height: 102, panX: 0, panY: 0, zoom: 2.23 }, 1);
    expect([pixelAt(b, 219, 219), pixelAt(b, 220, 220)]).toEqual([{ x: 98, y: 98 }, { x: 99, y: 99 }]);
  });

  it('stays inside the picture up to its last device pixel and outside past it, reduced too', () => {
    for (const zoom of [0.013, 0.16, 0.5, 0.77, 1, 1.5, 3.33]) {
      const b = pictureBounds({ width: 803, height: 1201, panX: 7, panY: -4, zoom }, 1);
      expect(pixelAt(b, b.x, b.y).x).toBeGreaterThanOrEqual(0);
      expect(pixelAt(b, b.x, b.y).y).toBeGreaterThanOrEqual(0);
      expect(pixelAt(b, b.x + b.w - 1, b.y + b.h - 1).x).toBeLessThan(803);
      expect(pixelAt(b, b.x + b.w - 1, b.y + b.h - 1).y).toBeLessThan(1201);
      expect(pixelAt(b, b.x - 1, b.y - 1).x).toBeLessThan(0);
      expect(pixelAt(b, b.x - 1, b.y - 1).y).toBeLessThan(0);
      expect(pixelAt(b, b.x + b.w, b.y + b.h).x).toBeGreaterThanOrEqual(803);
      expect(pixelAt(b, b.x + b.w, b.y + b.h).y).toBeGreaterThanOrEqual(1201);
    }
  });
});

describe('the device pixel the pointer is on', () => {
  it('is counted from the whole one the canvas begins on, with the places as the browser tells them', () => {
    // (measured in Chromium at 125 %: the canvas laid out at 58.5 device pixels begins on the 59th; the pointer on
    // the 901st and the 902nd)
    const left = 46.79999923706055;
    expect([720.7999877929688, 721.5999755859375].map(x => devicePixel(x - left, left, 1.25))).toEqual([901 - 59, 902 - 59]);
    // (in WebKit: laid out at 58.496, begins on the 58th)
    expect(devicePixel(721 - 46.796875, 46.796875, 1.25)).toBe(901 - 58);
    // every device pixel in turn, told in 32-bit numbers
    for (const dpr of [1, 1.25, 1.5, 2]) for (let p = 100; p < 4000; p += 37) expect(devicePixel(Math.fround(p / dpr) - 47, 47, dpr)).toBe(p - Math.round(47 * dpr));
  });
});
