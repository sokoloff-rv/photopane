// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Surface, LayerMask } from '../../src/core/layer';
import { Doc } from '../../src/core/document';
import { newRasterLayer } from '../../src/core/layer';
import { Selection } from '../../src/core/selection';
import { alphaToGray, maskGrayPixels, maskPicture, maskSelection, clearMaskArea, putMaskPiece } from '../../src/core/maskpixels';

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
    expect(greys(d.maskImageData(l).data)).toEqual([255, 255, 255, 255]);
    d.editMask = false;
    expect(d.maskEdited).toBeNull();
  });
});
