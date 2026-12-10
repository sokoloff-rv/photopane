/**
 * A layer mask read and changed as a picture, for the tools and commands that work on the mask when its thumbnail is
 * chosen in the Layers panel (Doc.maskEdited). A mask keeps its values (0: the layer hidden … 255: shown) as the
 * alpha of white pixels over its own area, and its `fill` beyond it; a selection's mask has the same form.
 */
import type { LayerMask } from './layer';
import { Selection } from './selection';
import { createCanvas, ctx2d, Rect } from './util';

/** The mask's values over document rectangle r drawn on g (an empty canvas of r's size), as the alpha of white. */
function drawMask(g: CanvasRenderingContext2D, m: LayerMask, r: Rect) {
  if (m.fill === 255) { g.fillStyle = '#fff'; g.fillRect(0, 0, r.w, r.h); g.clearRect(m.x - r.x, m.y - r.y, m.w, m.h); }
  g.drawImage(m.canvas, m.x - r.x, m.y - r.y);
}

/** Pixels whose alpha holds a mask's values turned into the opaque grey of those values (0 black … 255 white), in place. */
export function alphaToGray(px: Uint8ClampedArray): Uint8ClampedArray {
  for (let i = 0; i < px.length; i += 4) { const v = px[i + 3]; px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255; }
  return px;
}

/**
 * The mask's values over document rectangle r as the pixels of an opaque grey picture, its value beyond its own area
 * included: what the tools that read a picture (Magic Wand, Paint Bucket, Eyedropper) see of a mask.
 */
export function maskGrayPixels(m: LayerMask, r: Rect): ImageData {
  const c = createCanvas(r.w, r.h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  drawMask(g, m, r);
  const img = g.getImageData(0, 0, c.width, c.height);
  alphaToGray(img.data);
  return img;
}

/**
 * The mask as a picture to copy: its values in shades of grey over the selection's bounds (the whole document without
 * a selection), cut to the selection. Shaped as copySelected's result.
 */
export function maskPicture(m: LayerMask, sel: Selection | null, docW: number, docH: number): { canvas: HTMLCanvasElement; x: number; y: number } {
  const r = sel ? sel.bounds : { x: 0, y: 0, w: docW, h: docH };
  const c = createCanvas(r.w, r.h), g = ctx2d(c);
  drawMask(g, m, r);
  // (white at the mask's value over black is its grey)
  g.globalCompositeOperation = 'destination-over';
  g.fillStyle = '#000'; g.fillRect(0, 0, r.w, r.h);
  if (sel) { g.globalCompositeOperation = 'destination-in'; g.drawImage(sel.mask, -r.x, -r.y); }
  g.globalCompositeOperation = 'source-over';
  return { canvas: c, x: r.x, y: r.y };
}

/** A selection as strong as the mask shows the layer (Ctrl+click on the mask's thumbnail); null where it hides all. */
export function maskSelection(m: LayerMask, docW: number, docH: number): Selection | null {
  const c = createCanvas(docW, docH);
  drawMask(ctx2d(c), m, { x: 0, y: 0, w: docW, h: docH });
  return Selection.fromMask(c);
}

/**
 * The selected area of the mask hides the layer (Delete, Cut): its values there taken away, as far as the selection is
 * strong. A mask that shows the layer beyond its own area is first given that area there.
 */
export function clearMaskArea(m: LayerMask, sel: Selection) {
  if (m.fill === 255) m.ensureCovers(sel.bounds);
  const g = m.ctx;
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(sel.mask, -m.x, -m.y);
  g.globalCompositeOperation = 'source-over';
  m.markDirtyDoc(sel.bounds);
}

/**
 * A piece of a mask put down on a mask's context at (x, y): within the selection's piece `cut` (its strength s) the
 * mask takes the piece's values, m(1 − s) + v·s (`piece` holds v·s, the mask's values cut to the selection), as a fill
 * of a mask does. Laid over instead, a dark piece would not darken a light part of the mask at all.
 */
export function putMaskPiece(g: CanvasRenderingContext2D, piece: HTMLCanvasElement, cut: HTMLCanvasElement, x: number, y: number) {
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(cut, x, y);
  g.globalCompositeOperation = 'lighter';
  g.drawImage(piece, x, y);
  g.globalCompositeOperation = 'source-over';
}
