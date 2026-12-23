import { describe, expect, it } from 'vitest';
import { partsWhere, shareUnder } from '../../src/core/softcut';

// Selected pixels cut out with a soft selection and laid down again over the hole they left (src/core/softcut.ts).

/**
 * A layer of alpha `a` cut by strength s, and the piece (of alpha b before it was cut) laid down there with strength t:
 * the share of the layer that is put under it, and the alpha of the two laid over each other as a canvas lays them.
 */
function laid(a: number, s: number, t: number, b = a) {
  const piece = Math.round(b * t / 255), px = Uint8ClampedArray.of(piece, t, s, 255);
  shareUnder(px);
  expect([...px.slice(0, 3)]).toEqual([255, 255, 255]);
  return { share: px[3], sum: piece + (a * px[3] / 255) * (255 - piece) / 255 };
}
const every = Array.from({ length: 52 }, (_, i) => i * 5);

describe('a piece laid over the soft edge of the hole it left', () => {
  it('an opaque layer is opaque again wherever the piece is as strong as the cut or stronger', () => {
    for (const s of every) for (const t of every) if (t >= s) expect(laid(255, s, t).sum, `cut ${s}, piece ${t}`).toBeGreaterThan(254.4);
  });

  it('where the piece is weaker than the cut, the hole left is the difference', () => {
    for (const s of every) for (const t of every) if (t < s) expect(Math.abs(laid(255, s, t).sum - (255 - s + t)), `cut ${s}, piece ${t}`).toBeLessThanOrEqual(0.6);
  });

  it('a half transparent layer put back by the same strength is as transparent as it was, and never more solid than two such layers', () => {
    for (const s of every) expect(Math.abs(laid(128, s, s).sum - 128), `cut ${s}`).toBeLessThanOrEqual(1);
    for (const s of every) for (const t of every) expect(laid(128, s, t).sum).toBeLessThanOrEqual(128 + 128 * 127 / 255 + 1);
  });

  it('past the hole all of the layer is under the piece, in the middle of it nothing, and beyond the piece what the cut left', () => {
    for (const v of every) {
      expect(laid(255, 0, v).share, `past the hole, piece ${v}`).toBe(255);
      expect(laid(255, 255, v).share, `all cut out, piece ${v}`).toBe(0);
      expect(laid(255, v, 0).share, `no piece, cut ${v}`).toBe(255 - v);
      // (an all but transparent layer, whose piece comes to no alpha at all)
      expect(laid(1, v, 100).share, `a piece of no alpha, cut ${v}`).toBe(255 - v);
    }
  });

  it('a full piece of a half transparent layer hides of what is left as much as it always did', () => {
    for (const s of every) expect(Math.abs(laid(128, s, 255).share - (255 - s)), `cut ${s}`).toBeLessThanOrEqual(1);
  });
});

it('finds where a picture is soft square by square, with nothing said of the squares that are not', () => {
  const W = 150, H = 70, a = new Uint8ClampedArray(W * H * 4);
  const set = (x: number, y: number, v: number) => { a[(y * W + x) * 4 + 3] = v; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) set(x, y, 255);
  set(3, 5, 100); set(10, 9, 1); set(149, 69, 254); set(100, 20, 0);
  expect(partsWhere(a, W, H, 1000, -40, v => v > 0 && v < 255)).toEqual([{ x: 1003, y: -35, w: 8, h: 5 }, { x: 1149, y: 29, w: 1, h: 1 }]);
});
