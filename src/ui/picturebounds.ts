import type { Doc } from '../core/document';

/** The picture's rectangle in physical screen pixels and the scale from document pixels on each axis.
 * The picture, its shadow, the transparency grid and the clip must all end on the same whole pixel.
 * A fractional edge lets the grid show through even on an opaque picture, including when zoomed in. */
export function pictureBounds(d: Pick<Doc, 'width' | 'height' | 'panX' | 'panY' | 'zoom'>, dpr: number) {
  const z = d.zoom * dpr;
  const x = Math.round(d.panX * dpr), y = Math.round(d.panY * dpr);
  const w = Math.max(1, Math.round(d.width * z)), h = Math.max(1, Math.round(d.height * z));
  return { x, y, w, h, sx: w / d.width, sy: h / d.height };
}

export type PictureBounds = ReturnType<typeof pictureBounds>;
