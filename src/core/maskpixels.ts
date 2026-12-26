/**
 * A layer mask read and changed as a picture, for the tools and commands that work on the mask when its thumbnail is
 * chosen in the Layers panel (Doc.maskEdited). A mask keeps its values (0: the layer hidden … 255: shown) as the
 * alpha of white pixels over its own area, and its `fill` beyond it; a selection's mask has the same form.
 */
import type { LayerMask, Surface } from './layer';
import { Selection } from './selection';
import { warp, type H, type P } from './geom';
import type { QuadWarp } from './quadwarp';
import { alphaBounds, createCanvas, ctx2d, Rect } from './util';

/** The selected piece is already multiplied by the selection. A white background
 * therefore has the selection's alpha, including at a feathered edge. */
export function maskPieceHasDetail(piece: ImageData, coverage: ImageData, fill: 0 | 255): boolean {
  const a = piece.data, b = coverage.data;
  for (let i = 3; i < a.length; i += 4) if (fill ? a[i] < b[i] : a[i] > 0) return true;
  return false;
}

/** What differs from the background, as alpha over transparency. On a white
 * mask these are the holes. A black mask already stores the visible areas. */
export function maskDetail(m: Surface): HTMLCanvasElement {
  if (m.fill === 0) return m.canvas;
  const holes = createCanvas(m.w, m.h), g = ctx2d(holes);
  g.fillStyle = '#fff'; g.fillRect(0, 0, m.w, m.h);
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(m.canvas, 0, 0);
  return holes;
}

function invertWhite(c: HTMLCanvasElement) {
  const g = ctx2d(c);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'xor';
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.restore();
}

/**
 * A mask is inverted as a whole (not within a selection): so is its value beyond its own area. (Kept as it was, a layer
 * hidden by a white mask inverted showed as a thin line along its edges once it was transformed.) `greys`: the mask's, as
 * a picture, before that. It comes out what most of the mask's edge does, so that the two agree, as they may not have
 * before: a mask made of a selected background hides beyond it, and is white along its edge; a white one filled with
 * black shows. As much of the one as of the other: the value is switched.
 */
export function invertFill(m: Surface, greys: Uint8ClampedArray) {
  const w = m.w, h = m.h;
  let white = 0;
  const at = (x: number, y: number) => { white += greys[(y * w + x) * 4] > 127 ? 1 : -1; };
  for (let x = 0; x < w; x++) { at(x, 0); at(x, h - 1); }
  for (let y = 0; y < h; y++) { at(0, y); at(w - 1, y); }
  m.fill = white > 0 ? 0 : white < 0 ? 255 : m.fill ? 0 : 255;
}

/**
 * A mask filled with a grey v (0 … 255) as a whole, with no selection or all of the picture selected: past the picture's
 * edges and beyond its own area too, there the nearer of black and white (it is one of the two, in PSD files as well).
 * (Left as it was there, a layer hidden by a mask filled with black showed as a thin line along its edges once it was
 * transformed, and what of it was past the picture came in.) False, and nothing done, when only a part is selected.
 */
export function fillWholeMask(m: Surface, sel: Selection | null, v: number): boolean {
  if (sel && !sel.whole) return false;
  const g = m.ctx;
  g.clearRect(0, 0, m.w, m.h);
  g.fillStyle = `rgba(255,255,255,${v / 255})`; g.fillRect(0, 0, m.w, m.h);
  m.fill = v > 127.5 ? 255 : 0;
  m.markDirty();
  return true;
}

/** Resample only the deviations from the mask's fill. A sample beyond the
 * stored area then contributes the correct background even along soft edges. */
export function warpMask(m: Surface, inv: H | QuadWarp, dst: Rect, protect?: false, near?: P): HTMLCanvasElement;
export function warpMask(m: Surface, inv: H | QuadWarp, dst: Rect, protect: boolean, near?: P): HTMLCanvasElement | null;
export function warpMask(m: Surface, inv: H | QuadWarp, dst: Rect, protect = false, near?: P) {
  const c = warp(maskDetail(m), m.x, m.y, inv, dst, 1, near);
  if (protect && !alphaBounds(c)) return null;
  if (m.fill === 255) invertWhite(c);
  return c;
}

/** Affine transform of a mask relative to its fill (same edge handling as warpMask). */
export function transformMask(m: Surface, M: DOMMatrix, dst: Rect, exact = false): HTMLCanvasElement {
  const c = createCanvas(dst.w, dst.h);
  const g = ctx2d(c);
  g.imageSmoothingEnabled = !exact;
  g.imageSmoothingQuality = 'high';
  g.setTransform(new DOMMatrix().translate(-dst.x, -dst.y).multiply(M).translate(m.x, m.y));
  g.drawImage(maskDetail(m), 0, 0);
  if (m.fill === 255) invertWhite(c);
  return c;
}

/** The mask's values over document rectangle r drawn on g (an empty canvas of r's size), as the alpha of white. */
function drawMask(g: CanvasRenderingContext2D, m: LayerMask, r: Rect) {
  if (m.fill === 255) { g.fillStyle = '#fff'; g.fillRect(0, 0, r.w, r.h); g.clearRect(m.x - r.x, m.y - r.y, m.w, m.h); }
  g.drawImage(m.canvas, m.x - r.x, m.y - r.y);
}

/** The mask's values over document rectangle r, as the alpha of white in a canvas of r's size (its fill included). */
export function maskCanvas(m: LayerMask, r: Rect): HTMLCanvasElement {
  const c = createCanvas(r.w, r.h);
  drawMask(ctx2d(c), m, r);
  return c;
}

/** Pixels whose alpha holds a mask's values turned into the opaque grey of those values (0 black … 255 white), in place. */
export function alphaToGray<T extends Uint8ClampedArray>(px: T): T {
  for (let i = 0; i < px.length; i += 4) { const v = px[i + 3]; px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255; }
  return px;
}

/**
 * The other way, in place: a picture's pixels turned into a mask's values, each its grey (luminance; a partly
 * transparent pixel counts over black), kept as the alpha of white. What a correction, a filter or Apply Image made of
 * the mask's greys goes back into the mask so.
 */
export function grayToAlpha<T extends Uint8ClampedArray>(px: T): T {
  for (let i = 0; i < px.length; i += 4) {
    const v = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) * px[i + 3] / 255;
    px[i] = px[i + 1] = px[i + 2] = 255; px[i + 3] = v;
  }
  return px;
}

/** A picture's pixels turned into opaque greys (luminance; a partly transparent pixel counts over black), in place. */
export function toGray<T extends Uint8ClampedArray>(px: T): T {
  for (let i = 0; i < px.length; i += 4) {
    const v = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) * px[i + 3] / 255;
    px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
  }
  return px;
}

/**
 * Pixels of a picture (straight RGBA over document rectangle r) put into the mask as its values: their greys (see
 * grayToAlpha). The mask is given that area first if it has not got it. `px` is changed.
 */
export function putMaskPixels(m: LayerMask, px: Uint8ClampedArray, r: Rect) {
  m.ensureCovers(r);
  m.ctx.putImageData(new ImageData(grayToAlpha(px) as Uint8ClampedArray<ArrayBuffer>, r.w, r.h), r.x - m.x, r.y - m.y);
  m.markDirtyDoc(r);
}

/**
 * Where the mask differs from its value beyond its own area (what it holds: the dark parts of a mask that shows the
 * layer, the light parts of one that hides it), in document coordinates; null when it is all that value.
 */
export function maskContentBounds(m: LayerMask): Rect | null {
  // (read from a copy, so the mask's own canvas is not read back; what differs from white: white with the mask taken
  // out of it)
  const src = createCanvas(m.w, m.h), g = ctx2d(src);
  if (m.fill === 255) {
    g.fillStyle = '#fff'; g.fillRect(0, 0, m.w, m.h);
    g.globalCompositeOperation = 'destination-out';
  }
  g.drawImage(m.canvas, 0, 0);
  const b = alphaBounds(src, 0);
  return b ? { x: b.x + m.x, y: b.y + m.y, w: b.w, h: b.h } : null;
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

/** The mask's values over document rectangle r, one byte per pixel, rows from the top (its fill included). */
export function maskValues(m: LayerMask, r: Rect): Uint8Array {
  const c = createCanvas(r.w, r.h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  drawMask(g, m, r);
  const px = g.getImageData(0, 0, c.width, c.height).data, out = new Uint8Array(c.width * c.height);
  for (let i = 0, p = 3; i < out.length; i++, p += 4) out[i] = px[p];
  return out;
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
 * strong. A mask that shows the layer beyond its own area is first given that area there. All of the picture selected:
 * the whole mask hides it, as one filled with black does.
 */
export function clearMaskArea(m: LayerMask, sel: Selection) {
  if (fillWholeMask(m, sel, 0)) return;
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
