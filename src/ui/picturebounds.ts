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

/** From this zoom on (device pixels to a pixel of the picture) the picture's pixels are drawn square, not smoothed: 200 %,
 * less a hair, as that zoom divided by the screen's scale and multiplied by it again may come out just below 2 (at a
 * browser zoom of 90 % it does). */
export const SQUARE_FROM = 2 - 1e-6;

/** The canvas's device pixel the pointer is on, along one axis: `s` CSS pixels from the canvas's edge, which is `from`
 * CSS pixels from the window's. The canvas begins on a whole device pixel, the one nearest to its place in the layout.
 * The browser tells both places a little off (at 125 % 720.79999 for 720.8, 46.7999992 for 46.8, half a device pixel). */
export function devicePixel(s: number, from: number, dpr: number) {
  const e = 0.001;
  return Math.floor((s + from) * dpr + e) - Math.round(from * dpr + e);
}

/** The picture's pixel seen on the canvas's device pixel (px, py): the one that covers its centre, as the picture is
 * drawn (outside the picture: a pixel it does not have). From 200 % on the picture is drawn 1/64 px to the right and
 * down; at smaller zooms that part only decides which of two pixels meeting at the very centre is taken. */
export function pixelAt(b: PictureBounds, px: number, py: number) {
  const c = 0.5 - 1 / 64;
  return { x: Math.floor((px + c - b.x) / b.sx), y: Math.floor((py + c - b.y) / b.sy) };
}
