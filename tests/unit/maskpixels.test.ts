// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Surface, LayerMask } from '../../src/core/layer';
import { Doc } from '../../src/core/document';
import { newRasterLayer } from '../../src/core/layer';
import { Selection } from '../../src/core/selection';
import {
  alphaToGray, grayToAlpha, toGray, maskGrayPixels, maskValues, maskCanvas, maskPicture, maskSelection, clearMaskArea, putMaskPiece,
  putMaskPixels, maskContentBounds, maskPieceHasDetail, transformMask, warpMask, invertFill, fillWholeMask,
} from '../../src/core/maskpixels';
import { floodMask } from '../../src/core/fill';

// A layer mask read and changed as a picture (src/core/maskpixels.ts): its values are the alpha of white over its own
// area, its `fill` beyond it.

beforeAll(() => installFakeCanvas());

/** A mask of w × h at (x, y) with `fill` beyond it, its own area at `value`. */
function mask(x: number, y: number, w: number, h: number, fill: 0 | 255, value: number): LayerMask {
  const m = new Surface(w, h, x, y, fill) as LayerMask;
  m.enabled = true;
  const g = m.ctx;
  g.globalCompositeOperation = 'copy';
  g.fillStyle = `rgba(255,255,255,${value / 255})`;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';
  return m;
}
/** One value per pixel of an opaque grey picture's pixels (checked to be grey and opaque). */
function greys(px: Uint8ClampedArray): number[] {
  const out: number[] = [];
  for (let i = 0; i < px.length; i += 4) {
    expect([px[i + 1], px[i + 2], px[i + 3]]).toEqual([px[i], px[i], 255]);
    out.push(px[i]);
  }
  return out;
}
/** A selection of w × h from strengths (0…255), one per pixel. */
const selection = (w: number, h: number, a: number[]) => Selection.fromAlphaArray(Uint8Array.from(a), w, h)!;
/** The mask's values along row y, x from 0 to w − 1 (beyond its area too). */
const row = (m: LayerMask, y: number, w: number) => greys(maskGrayPixels(m, { x: 0, y, w, h: 1 }).data);

describe('mask pixels', () => {
  it('warps both mask backgrounds and blends the stored edge with the correct fill', () => {
    const dst = { x: 0, y: 0, w: 5, h: 1 };
    for (const fill of [0, 255] as const) {
      const m = mask(2, 0, 2, 1, fill, 95);
      const c = warpMask(m, [1, 0, 0.5, 0, 1, 0, 0, 0], dst);
      const edge = Math.round((fill + 95) / 2);
      const a = c.getContext('2d')!.getImageData(0, 0, 5, 1).data;
      expect([a[3], a[7], a[11], a[15], a[19]]).toEqual([fill, edge, 95, edge, fill]);
      expect(row(m, 0, 5)).toEqual([fill, fill, 95, 95, fill]);
    }
  });

  it('keeps a white mask solid outside its holes under affine transform and leaves the far side of a horizon at its fill', () => {
    const white = mask(10, 10, 20, 20, 255, 255);
    white.ctx.clearRect(8, 8, 4, 4);
    const out = transformMask(white, new DOMMatrix().translate(6, 4), { x: 0, y: 0, w: 40, h: 40 });
    const data = out.getContext('2d')!.getImageData(0, 0, 40, 40).data;
    // Hole moved from (18..22, 18..22) to (24..28, 22..26); everywhere else, including outside the shifted canvas, stays 255.
    expect(data[(23 * 40 + 25) * 4 + 3]).toBe(0);
    let minOutsideHole = 255;
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
      if (x < 24 || x >= 28 || y < 22 || y >= 26) minOutsideHole = Math.min(minOutsideHole, data[(y * 40 + x) * 4 + 3]);
    }
    expect(minOutsideHole).toBe(255);
    // Perspective with a horizon at x = 0: near side at x = 2 keeps detail, far side at x = -2 stays at the mask fill.
    const inv = [1, 0, 0, 0, 1, 0, 1, 0];
    for (const fill of [0, 255] as const) {
      const m = mask(0, 0, 4, 1, fill, 128);
      const warped = warpMask(m, inv, { x: -3, y: 0, w: 6, h: 1 }, false, { x: 2, y: 0.5 });
      const d = warped.getContext('2d')!.getImageData(0, 0, 6, 1).data;
      expect(d[3]).toBe(fill);
    }
  });

  it('detects the last visible pixel or hole relative to selection coverage', () => {
    const values = (...a: number[]) => new ImageData(Uint8ClampedArray.from(a.flatMap(v => [255, 255, 255, v])), a.length, 1);
    const coverage = values(0, 128, 255);
    expect(maskPieceHasDetail(values(0, 0, 0), coverage, 0)).toBe(false);
    expect(maskPieceHasDetail(values(0, 1, 0), coverage, 0)).toBe(true);
    expect(maskPieceHasDetail(values(0, 128, 255), coverage, 255)).toBe(false);
    expect(maskPieceHasDetail(values(0, 127, 255), coverage, 255)).toBe(true);
  });

  it('turns values kept as alpha into opaque greys', () => {
    expect([...alphaToGray(Uint8ClampedArray.of(255, 255, 255, 200, 0, 0, 0, 0, 9, 9, 9, 255))])
      .toEqual([200, 200, 200, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
  });

  it('reads a mask as greys, its fill beyond its own area', () => {
    // 2 × 1 at x 1, value 128: shows the layer beyond it (fill 255), or hides it there (fill 0)
    expect(row(mask(1, 0, 2, 1, 255, 128), 0, 4)).toEqual([255, 128, 128, 255]);
    expect(row(mask(1, 0, 2, 1, 0, 128), 0, 4)).toEqual([0, 128, 128, 0]);
  });

  it('copies the mask as a grey picture cut to the selection, the whole document without one', () => {
    const m = mask(0, 0, 4, 1, 255, 0);
    m.ctx.fillStyle = '#fff'; m.ctx.fillRect(2, 0, 2, 1);           // 0 0 255 255
    const all = maskPicture(m, null, 4, 1);
    expect([all.x, all.y, all.canvas.width, all.canvas.height]).toEqual([0, 0, 4, 1]);
    expect([0, 1, 2, 3].map(x => pixelOf(all.canvas, x, 0))).toEqual([[0, 0, 0, 255], [0, 0, 0, 255], [255, 255, 255, 255], [255, 255, 255, 255]]);
    // selected: x 1 to 2, the second at half strength
    const cut = maskPicture(m, selection(4, 1, [0, 255, 128, 0]), 4, 1);
    expect([cut.x, cut.canvas.width]).toEqual([1, 2]);
    expect(pixelOf(cut.canvas, 0, 0)).toEqual([0, 0, 0, 255]);
    const half = pixelOf(cut.canvas, 1, 0);
    expect(half.slice(0, 3)).toEqual([255, 255, 255]);
    expect(Math.abs(half[3] - 128)).toBeLessThanOrEqual(1);
  });

  it('makes a selection as strong as the mask shows the layer, none where it hides all', () => {
    const m = mask(1, 0, 2, 1, 255, 64);
    const s = maskSelection(m, 4, 1)!;
    expect(s.bounds).toEqual({ x: 0, y: 0, w: 4, h: 1 });
    expect([0, 1, 2, 3].map(x => pixelOf(s.mask, x, 0)[3])).toEqual([255, 64, 64, 255]);
    expect(maskSelection(mask(0, 0, 4, 1, 0, 0), 4, 1)).toBeNull();
  });

  it('clears the selected area to hidden, as strongly as it is selected, growing a revealing mask to cover it', () => {
    // the mask covers x 0 to 1 only, and shows the layer beyond: the selection reaches past it to x 3
    const m = mask(0, 0, 2, 1, 255, 255);
    clearMaskArea(m, selection(4, 1, [0, 255, 0, 255]));
    expect([m.x, m.w]).toEqual([0, 4]);
    expect(row(m, 0, 4)).toEqual([255, 0, 255, 0]);
    // a soft selection leaves part of the value
    const soft = mask(0, 0, 2, 1, 0, 200);
    clearMaskArea(soft, selection(2, 1, [128, 0]));
    const v = row(soft, 0, 2);
    expect(Math.abs(v[0] - 100)).toBeLessThanOrEqual(2);
    expect(v[1]).toBe(200);
  });

  it('puts a piece down in place of what it covers within the selection: a dark piece darkens a light mask', () => {
    const m = mask(0, 0, 3, 1, 0, 255);                              // all shown
    // a piece holding 0 (hidden) at full strength, then 0 at half strength, then nothing selected
    const cut = selection(3, 1, [255, 128, 0]).piece().mask;
    const piece = mask(0, 0, 3, 1, 0, 0).canvas;
    putMaskPiece(m.ctx, piece, cut, 0, 0);
    const v = row(m, 0, 3);
    expect(v[0]).toBe(0);
    expect(Math.abs(v[1] - 127)).toBeLessThanOrEqual(2);
    expect(v[2]).toBe(255);
    // a light piece over a dark mask: its value where fully selected
    const dark = mask(0, 0, 1, 1, 0, 0);
    putMaskPiece(dark.ctx, mask(0, 0, 1, 1, 0, 200).canvas, selection(1, 1, [255]).piece().mask, 0, 0);
    expect(row(dark, 0, 1)).toEqual([200]);
  });

  it('gives the document the mask edited only while it is chosen', () => {
    const d = new Doc('Test', 4, 1);
    const l = d.add(newRasterLayer('L', 4, 1));
    expect(d.maskEdited).toBeNull();
    const m = l.addMask(4, 1, 255);
    d.editMask = true;
    expect(d.maskEdited).toBe(m);
    d.editMask = false;
    expect(d.maskEdited).toBeNull();
  });

  it("keeps the mask's values read for the Magic Wand and the Paint Bucket while it is unchanged, and reads them anew once it changes", () => {
    const d = new Doc('Test', 4, 1);
    const l = d.add(newRasterLayer('L', 4, 1));
    const m = l.addMask(4, 1, 255);
    const a = d.maskGray(l);
    expect([...a.gray]).toEqual([255, 255, 255, 255]);
    expect(d.maskGray(l)).toBe(a);
    // (a change to the mask, as the tools make one: its pixels and the layer's version)
    m.ctx.clearRect(1, 0, 2, 1); l.touch();
    const b = d.maskGray(l);
    expect(b).not.toBe(a);
    expect([...b.gray]).toEqual([255, 0, 0, 255]);
  });

  it("reads a mask's values one byte a pixel, and the Magic Wand's fill compares them as greys", () => {
    const m = mask(0, 0, 5, 1, 255, 200);
    m.ctx.clearRect(3, 0, 2, 1);                                   // 200 200 200 0 0
    const v = maskValues(m, { x: 0, y: 0, w: 6, h: 1 });          // (its fill, 255, beyond it)
    expect([...v]).toEqual([200, 200, 200, 0, 0, 255]);
    const img = { width: 6, height: 1, gray: v };
    expect([...floodMask(img, 1, 0, 10, true, false)]).toEqual([255, 255, 255, 0, 0, 0]);
    expect([...floodMask(img, 4, 0, 10, true, false)]).toEqual([0, 0, 0, 255, 255, 0]);
    // not contiguous: every pixel of that grey; a wider tolerance takes in the 255
    expect([...floodMask(img, 5, 0, 60, false, false)]).toEqual([255, 255, 255, 0, 0, 255]);
  });

  it("turns a picture's pixels into a mask's values (their grey, over black) and into opaque greys", () => {
    // white, red, half-transparent white
    const px = () => Uint8ClampedArray.of(255, 255, 255, 255, 255, 0, 0, 255, 255, 255, 255, 128);
    expect([...grayToAlpha(px())]).toEqual([255, 255, 255, 255, 255, 255, 255, 76, 255, 255, 255, 128]);
    expect([...toGray(px())]).toEqual([255, 255, 255, 255, 76, 76, 76, 255, 128, 128, 128, 255]);
  });

  it('puts a picture into a mask as its values, growing it to hold them', () => {
    const m = mask(0, 0, 2, 1, 0, 255);
    putMaskPixels(m, Uint8ClampedArray.of(0, 0, 0, 255, 255, 0, 0, 255, 128, 128, 128, 255), { x: 1, y: 0, w: 3, h: 1 });
    expect([m.x, m.w]).toEqual([0, 4]);
    expect(row(m, 0, 4)).toEqual([255, 0, 76, 128]);
  });

  it('finds what a mask holds: where it differs from its value beyond its own area', () => {
    const shows = mask(0, 0, 10, 10, 255, 255);
    expect(maskContentBounds(shows)).toBeNull();
    shows.ctx.clearRect(2, 3, 4, 2);
    expect(maskContentBounds(shows)).toEqual({ x: 2, y: 3, w: 4, h: 2 });
    const hides = mask(5, 5, 10, 10, 0, 0);
    expect(maskContentBounds(hides)).toBeNull();
    hides.ctx.fillStyle = '#fff'; hides.ctx.fillRect(1, 1, 3, 3);
    expect(maskContentBounds(hides)).toEqual({ x: 6, y: 6, w: 3, h: 3 });
    // (its values over a rectangle as the alpha of white, its fill beyond it)
    expect(pixelOf(maskCanvas(shows, { x: -1, y: 3, w: 4, h: 1 }), 0, 0)).toEqual([255, 255, 255, 255]);
    expect(pixelOf(maskCanvas(shows, { x: -1, y: 3, w: 4, h: 1 }), 3, 0)[3]).toBe(0);
  });
});

it('inverted as a whole, a mask comes out beyond its own area what most of its edge does; half and half, the value there is switched', () => {
  const beyond = (fill: 0 | 255, ...greys: number[]) => {
    const m = mask(0, 0, 2, 1, fill, 0);
    invertFill(m, Uint8ClampedArray.from(greys.flatMap(v => [v, v, v, 255])));
    return m.fill;
  };
  expect([beyond(255, 255, 255), beyond(0, 0, 0)]).toEqual([0, 255]);
  expect([beyond(255, 255, 0), beyond(0, 255, 0), beyond(255, 90, 90), beyond(0, 90, 90)]).toEqual([0, 255, 255, 255]);
  // (a white mask filled with black, a black one filled with white)
  expect([beyond(255, 0, 0), beyond(0, 255, 255)]).toEqual([255, 0]);
});

it('filled as a whole, a mask is that grey all over its own area and the nearer of black and white beyond it; filled in part, it is left alone', () => {
  const sel = (...a: number[]) => Selection.fromAlphaArray(Uint8Array.from(a), 2, 1);
  const filled = (fill: 0 | 255, v: number, s: Selection | null) => {
    // (reaching past a picture of 2 × 1)
    const m = mask(0, 0, 4, 1, fill, 90);
    return [fillWholeMask(m, s, v), m.fill, ...row(m, 0, 4)];
  };
  expect(filled(255, 0, null)).toEqual([true, 0, 0, 0, 0, 0]);
  expect(filled(0, 255, null)).toEqual([true, 255, 255, 255, 255, 255]);
  expect(filled(255, 0, sel(255, 255))).toEqual([true, 0, 0, 0, 0, 0]);
  expect([filled(255, 127, null)[1], filled(0, 128, null)[1]]).toEqual([0, 255]);
  for (const part of [sel(255, 0), sel(255, 254)]) expect(filled(255, 0, part)).toEqual([false, 255, 90, 90, 90, 90]);
  // (Delete with all of the picture selected: the same as black; with a part, that part)
  const cleared = (s: Selection) => { const m = mask(0, 0, 4, 1, 255, 90); clearMaskArea(m, s); return [m.fill, ...row(m, 0, 4)]; };
  expect([cleared(sel(255, 255)!), cleared(sel(255, 0)!)]).toEqual([[0, 0, 0, 0, 0], [255, 0, 90, 90, 90]]);
});
