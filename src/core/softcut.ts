/**
 * Selected pixels cut out of a layer with a soft selection (a feathered one, or an antialiased edge) and laid down on it
 * again, moved, flipped or otherwise transformed (Free Transform, the Move tool). Cut out by strength s, the layer keeps 1 − s of a
 * pixel there. Where the piece, of strength t, comes to lie over the soft edge of the hole it left, laying it over what
 * is left gave t + (1 − s)(1 − t): an opaque layer flipped in place had 191 for 255 along the feather. The piece fills
 * the hole first, and only what it has over that, t − s, hides some of what is left: an opaque layer stays opaque
 * wherever the piece is as strong as the cut was, and nowhere does a colour count for more than it did in the layer.
 */
import { createCanvas, ctx2d, readPixels, rectIntersect, rectUnion, type Rect } from './util';
import { deviceBox } from './meshwarp';

/**
 * How much of the layer is to be under the piece, so that the two come out as above once the piece is laid over it as
 * usual. In place, for RGBA pixels that hold three strengths: red, the piece's own alpha; green, the selection's where
 * the piece now is; blue, the selection's where it was cut. They become white with that share as their alpha.
 */
export function shareUnder(px: Uint8ClampedArray) {
  for (let i = 0; i < px.length; i += 4) {
    const p = px[i], t = px[i + 1], s = px[i + 2];
    // (1 − s where the piece is not, or where it hides all; its own alpha may be less than t, in a half transparent layer)
    let share = 255 - s;
    if (s && s < 255 && t && p && p < 255) share = (share - p * Math.max(0, t - s) / t) * 255 / (255 - p);
    px[i] = px[i + 1] = px[i + 2] = 255; px[i + 3] = share;
  }
}

/** The squares (pixels of the canvas drawn on) that is worked out by. */
const SQUARE = 1024;

/**
 * g holds what is left of a layer, and the piece cut out of it is about to be laid over it: what is left is drawn anew,
 * ready for that (see shareUnder), where the selection is soft (`soft`, in the document) and the piece lands (`at`).
 * `draw` draws the layer as it was, the piece, and the selection where the piece is and where it was cut, in document
 * coordinates, as g's transform (which only scales and moves) takes them to its pixels.
 */
export function fillUnder(g: CanvasRenderingContext2D, soft: Rect[], at: Rect, draw: Record<'layer' | 'piece' | 'cover' | 'cut', (g: CanvasRenderingContext2D) => void>) {
  const T = g.getTransform(), area = rectIntersect(deviceBox(T, at), { x: 0, y: 0, w: g.canvas.width, h: g.canvas.height });
  if (!area) return;
  const parts = soft.map(r => rectIntersect(deviceBox(T, r), area)).filter(r => !!r);
  for (let y = area.y; y < area.y + area.h; y += SQUARE) for (let x = area.x; x < area.x + area.w; x += SQUARE) {
    let b: Rect | null = null;
    for (const p of parts) { const r = rectIntersect(p, { x, y, w: SQUARE, h: SQUARE }); if (r) b = rectUnion(b, r); }
    if (!b) continue;
    const { w, h } = b, c = ctx2d(createCanvas(w, h)), m = ctx2d(createCanvas(w, h));
    const put = (f: (g: CanvasRenderingContext2D) => void) => {
      c.clearRect(0, 0, w, h);
      c.save();
      c.setTransform(T.a, 0, 0, T.d, T.e - b!.x, T.f - b!.y);
      f(c);
      c.restore();
    };
    // (the three strengths as the colours of one opaque picture, so that pixels are read once, not three times: the
    // slowest part of it)
    m.fillStyle = '#000'; m.fillRect(0, 0, w, h);
    m.globalCompositeOperation = 'lighter';
    for (const [f, tint] of [[draw.piece, '#f00'], [draw.cover, '#0f0'], [draw.cut, '#00f']] as const) {
      put(f);
      c.globalCompositeOperation = 'source-in';
      c.fillStyle = tint; c.fillRect(0, 0, w, h);
      c.globalCompositeOperation = 'source-over';
      m.drawImage(c.canvas, 0, 0);
    }
    const px = readPixels(m.canvas, 0, 0, w, h);
    shareUnder(px.data);
    m.putImageData(px, 0, 0);
    put(draw.layer);
    c.globalCompositeOperation = 'destination-in';
    c.drawImage(m.canvas, 0, 0);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(b.x, b.y, w, h);
    g.drawImage(c.canvas, b.x, b.y);
    g.restore();
    c.canvas.width = c.canvas.height = m.canvas.width = m.canvas.height = 0;
  }
}

/** Where a selection's piece at (x, y) is soft, neither all nor nothing selected, by squares (see partsWhere). */
export function softParts(mask: HTMLCanvasElement, x: number, y: number): Rect[] {
  return partsWhere(readPixels(mask, 0, 0, mask.width, mask.height).data, mask.width, mask.height, x, y, v => v > 0 && v < 255);
}

/**
 * Of W × Hh pixels at (ox, oy) in the document: the boxes around those whose alpha `is` what is looked for, within each
 * square of a grid.
 */
export function partsWhere(a: Uint8ClampedArray, W: number, Hh: number, ox: number, oy: number, is: (v: number) => boolean): Rect[] {
  // (squares of 64 pixels, larger in a large mask: at most 64 of them each way)
  const T = Math.max(64, Math.ceil(Math.max(W, Hh) / 64)), cols = Math.ceil(W / T), n = cols * Math.ceil(Hh / T);
  const x0 = new Int32Array(n).fill(W), y0 = new Int32Array(n), x1 = new Int32Array(n).fill(-1), y1 = new Int32Array(n);
  for (let y = 0, i = 3; y < Hh; y++) {
    const row = Math.floor(y / T) * cols;
    for (let x = 0; x < W; x++, i += 4) {
      if (!is(a[i])) continue;
      const k = row + Math.floor(x / T);
      if (x1[k] < 0) y0[k] = y;
      if (x < x0[k]) x0[k] = x;
      if (x > x1[k]) x1[k] = x;
      y1[k] = y;
    }
  }
  const out: Rect[] = [];
  for (let k = 0; k < n; k++) if (x1[k] >= 0) out.push({ x: x0[k] + ox, y: y0[k] + oy, w: x1[k] - x0[k] + 1, h: y1[k] - y0[k] + 1 });
  return out;
}

/** The hole a soft selection left where a piece was cut out with it: the selection's piece, where it lay in the document, and where it is soft. */
export interface Hole { cut: HTMLCanvasElement; x: number; y: number; soft: Rect[] }

/**
 * Before the piece cut from hole h (none: hard edges all round, nothing to do) is laid at (x, y) in the document on g,
 * which begins at `o` there: what is left made ready for it (see fillUnder). `left`: the layer, or the mask, without the
 * piece, at least where the piece goes (not g's own canvas: WebKit copies one drawn on while it is read, whole, for each
 * square). A mask's piece (`onMask`) takes the place of its values as far as the selection is strong (see putMaskPiece),
 * so there that strength counts for the piece's own alpha.
 */
export function fillHole(g: CanvasRenderingContext2D, h: Hole | undefined, left: { canvas: HTMLCanvasElement; x: number; y: number }, piece: HTMLCanvasElement, onMask: boolean, x: number, y: number, o = { x: 0, y: 0 }) {
  if (!h) return;
  const at = (src: HTMLCanvasElement, x: number, y: number) => (c: CanvasRenderingContext2D) => { c.imageSmoothingQuality = 'high'; c.drawImage(src, x, y); };
  g.save();
  g.translate(-o.x, -o.y);
  fillUnder(g, h.soft, { x, y, w: h.cut.width, h: h.cut.height }, {
    // (as it was: what is left and the piece back in its place add up to it)
    layer: c => { c.drawImage(left.canvas, left.x, left.y); c.globalCompositeOperation = 'lighter'; c.drawImage(piece, h.x, h.y); c.globalCompositeOperation = 'source-over'; },
    piece: at(onMask ? h.cut : piece, x, y), cover: at(h.cut, x, y), cut: at(h.cut, h.x, h.y),
  });
  g.restore();
}
