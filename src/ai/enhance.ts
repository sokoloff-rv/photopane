/**
 * Enhance Quality: a picture enlarged 2× by an upscaler (a local model or a cloud service, the same ones Upscale
 * offers) and scaled back to its own size. The enlarging cleans noise and compression marks and firms up detail; the
 * scaling back keeps that in a picture of the size it had.
 *
 * The upscalers take colour only, so the picture is given to them opaque, with the colours of its edges carried on
 * into what is transparent (left black there, they would darken the edges), and its own alpha is kept as it was:
 * what is transparent stays so, and no pixel becomes more or less opaque. A pixel too faint to have a colour to go by
 * is shown to the upscaler in its neighbours' colour and keeps its own: only pixels given to the upscaler in their own
 * colour take its result. A selection limits the change, a feathered one blending it in. With `selectedOnly`
 * (a cloud service) the upscaler is shown nothing outside the selection: the picture as the selection cuts it out,
 * the rest filled from the colours of its edges like anything transparent; which pixels take the result still goes
 * by the picture's own alpha, so a pixel selected too faintly to be shown in its own colour is blended in by its
 * selection like any other.
 *
 * A large picture is worked on in pieces with a margin of the picture around each, so the picture enlarged whole
 * (four times the memory) is never held.
 */
import { resampleSharp } from '../ui/resample';

/** The picture enlarged (2× or more); null when cancelled. `progress`: how far it is, 0…1. */
export type Enlarge = (c: HTMLCanvasElement, progress: (p: number) => void) => Promise<HTMLCanvasElement | null>;

export interface EnhanceOptions {
  /** how much of each pixel is replaced, 0…255, one value per pixel of the picture (a selection); all of it without */
  sel?: Uint8Array | null;
  /**
   * the upscaler is shown only what is selected (see selectedPart): nothing of the picture outside the selection
   * leaves it. Without it, the picture around the selection is shown too (the upscaler sees more of what it works on)
   */
  selectedOnly?: boolean;
  /** the side of the pieces a large picture is worked on in; 0: the whole picture at once */
  piece?: number;
  onProgress?: (p: number) => void;
  cancelled?: () => boolean;
}

/** The margin of the picture around a piece, in pixels: what the upscaler sees beyond the part taken from it. */
export const PIECE_MARGIN = 16;
/**
 * A pixel at least this opaque has a colour to go by (that of a fainter one is too coarse, kept premultiplied). In a
 * picture with no such pixel (a haze, a glow on a layer of its own) every pixel that is there at all counts.
 */
export const KNOWN = 32;
/** How far into the transparent the colours of the edges are carried, in pixels; beyond it, the mean colour. */
const REACH = 32;

export interface Piece {
  /** what the upscaler is given (with the margins) */
  ox: number; oy: number; ow: number; oh: number;
  /** the part of it taken from the result */
  ix: number; iy: number; iw: number; ih: number;
}

/**
 * The pieces a w × h picture is worked on in: each `piece` px a side at most, margins included, the parts taken from
 * them side by side. One piece when the picture is no larger than that (or `piece` is 0).
 */
export function piecesOf(w: number, h: number, piece: number): Piece[] {
  const axis = (len: number) => {
    const out: { o0: number; o1: number; i0: number; i1: number }[] = [];
    if (!piece || len <= piece) return [{ o0: 0, o1: len, i0: 0, i1: len }];
    const step = piece - 2 * PIECE_MARGIN;
    for (let s = 0; ; s += step) {
      const o1 = Math.min(len, s + piece), last = o1 >= len;
      out.push({ o0: s, o1, i0: s ? s + PIECE_MARGIN : 0, i1: last ? len : o1 - PIECE_MARGIN });
      if (last) break;
    }
    return out;
  };
  const xs = axis(w), ys = axis(h), out: Piece[] = [];
  for (const y of ys) for (const x of xs) out.push({ ox: x.o0, oy: y.o0, ow: x.o1 - x.o0, oh: y.o1 - y.o0, ix: x.i0, iy: y.i0, iw: x.i1 - x.i0, ih: y.i1 - y.i0 });
  return out;
}

/**
 * The box around the pixels that can be enhanced: not fully transparent and, with a selection, inside it. Null when
 * there are none.
 */
export function contentBounds(data: Uint8ClampedArray, w: number, h: number, sel: Uint8Array | null = null): { x: number; y: number; w: number; h: number } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
    if (!data[p * 4 + 3] || (sel && !sel[p])) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * The picture as an upscaler takes it: opaque, the colours of its edges carried on into the transparent pixels
 * around them (each takes the mean of its neighbours that have a colour already, ring after ring), the mean colour of
 * the picture beyond that. Null when every pixel is opaque already (the picture is given as it is). `known`: how
 * opaque a pixel is to have a colour of its own (see knownAlpha).
 */
export function opaqueCopy(data: Uint8ClampedArray, w: number, h: number, known = KNOWN): Uint8ClampedArray<ArrayBuffer> | null {
  const n = w * h;
  let solid = true;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) { solid = false; break; }
  if (solid) return null;
  const out = new Uint8ClampedArray(data);
  /** 1: has a colour; 2: gets one in this ring; 3: waits for the next ring */
  const state = new Uint8Array(n);
  let sr = 0, sg = 0, sb = 0, count = 0;
  for (let p = 0; p < n; p++) if (data[p * 4 + 3] >= known) { state[p] = 1; sr += data[p * 4]; sg += data[p * 4 + 1]; sb += data[p * 4 + 2]; count++; }
  const mean = count ? [sr / count, sg / count, sb / count] : [128, 128, 128];
  const near = (p: number, each: (q: number) => void) => {
    const x = p % w, y = (p - x) / w;
    if (x > 0) each(p - 1);
    if (x < w - 1) each(p + 1);
    if (y > 0) each(p - w);
    if (y < h - 1) each(p + w);
  };
  let ring: number[] = [];
  if (count) for (let p = 0; p < n; p++) {
    if (state[p]) continue;
    let edge = false;
    near(p, q => { if (state[q] === 1) edge = true; });
    if (edge) { state[p] = 3; ring.push(p); }
  }
  for (let depth = 0; depth < REACH && ring.length; depth++) {
    for (const p of ring) {
      const x = p % w, y = (p - x) / w;
      let r = 0, g = 0, b = 0, k = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (state[q] !== 1) continue;
        r += out[q * 4]; g += out[q * 4 + 1]; b += out[q * 4 + 2]; k++;
      }
      out[p * 4] = r / k; out[p * 4 + 1] = g / k; out[p * 4 + 2] = b / k;
      state[p] = 2;
    }
    const next: number[] = [];
    for (const p of ring) state[p] = 1;
    for (const p of ring) near(p, q => { if (!state[q]) { state[q] = 3; next.push(q); } });
    ring = next;
  }
  for (let p = 0; p < n; p++) {
    if (state[p] !== 1) { out[p * 4] = mean[0]; out[p * 4 + 1] = mean[1]; out[p * 4 + 2] = mean[2]; }
    out[p * 4 + 3] = 255;
  }
  return out;
}

/**
 * How opaque a pixel of this picture is to count as having a colour of its own: KNOWN, or 1 (any pixel that is
 * there) when nothing in the whole picture is that opaque. Looked for in bands, so a large picture is not read whole.
 */
export function knownAlpha(src: HTMLCanvasElement): number {
  const W = src.width, H = src.height, g = reading(src), BAND = 256;
  for (let y = 0; y < H; y += BAND) {
    const d = g.getImageData(0, y, W, Math.min(BAND, H - y)).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] >= KNOWN) return KNOWN;
  }
  return 1;
}

/**
 * Whether anything of the part of a piece taken from the result would change: a pixel with a colour of its own (`known`,
 * see knownAlpha) that is selected. `own`: the piece's own pixels; `sel`: the selection over the W px wide picture.
 */
function changes(own: Uint8ClampedArray, pc: Piece, known: number, sel: Uint8Array | null, W: number): boolean {
  for (let y = 0; y < pc.ih; y++) {
    const row = ((pc.iy - pc.oy + y) * pc.ow + pc.ix - pc.ox) * 4, srow = (pc.iy + y) * W + pc.ix;
    for (let x = 0; x < pc.iw; x++) if (own[row + x * 4 + 3] >= known && (!sel || sel[srow + x])) return true;
  }
  return false;
}

/**
 * Whether enhanceCanvas would give the picture to the upscaler at all: what a cloud service is to be paid for is counted
 * by the same rule as it is sent.
 */
export function canEnhance(src: HTMLCanvasElement, sel: Uint8Array | null): boolean {
  const W = src.width, H = src.height;
  return changes(reading(src).getImageData(0, 0, W, H).data, piecesOf(W, H, 0)[0], knownAlpha(src), sel, W);
}

const canvasOf = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const reading = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

/** The whole picture as an upscaler is given it (see opaqueCopy), on a canvas of its own. */
export function modelInput(src: HTMLCanvasElement): HTMLCanvasElement {
  const w = src.width, h = src.height, c = canvasOf(w, h), g = c.getContext('2d')!;
  const img = reading(src).getImageData(0, 0, w, h);
  const solid = opaqueCopy(img.data, w, h, knownAlpha(src));
  g.putImageData(solid ? new ImageData(solid, w, h) : img, 0, 0);
  return c;
}

/**
 * The picture as a selection cuts it out (a copy): each pixel as opaque as it is and as it is selected, so nothing
 * outside the selection is left and what is selected faintly is as faint. `sel`: 0…255 per pixel of the picture.
 */
export function selectedPart(src: HTMLCanvasElement, sel: Uint8Array): HTMLCanvasElement {
  const w = src.width, h = src.height, c = canvasOf(w, h);
  const img = reading(src).getImageData(0, 0, w, h), d = img.data;
  for (let p = 0; p < w * h; p++) {
    const k = sel[p];
    if (k === 255) continue;
    if (!k) { d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = d[p * 4 + 3] = 0; continue; }
    d[p * 4 + 3] = Math.round(d[p * 4 + 3] * k / 255);
  }
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
}

/** The enlarged picture scaled back to w × h into `out`, with the sharp filter the view and Export reduce with. */
function scaleBack(up: HTMLCanvasElement, w: number, h: number, out: HTMLCanvasElement) {
  if (resampleSharp(up, w, h, out)) return;
  out.width = w; out.height = h;
  const g = out.getContext('2d')!;
  g.clearRect(0, 0, w, h);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(up, 0, 0, w, h);
}

/**
 * `src` enhanced, on a new canvas of its size: the colours from the picture enlarged by `enlarge` and scaled back,
 * the alpha its own; outside the selection, where it is fully transparent, and where it is too faint to have been
 * given to the upscaler in its own colour, exactly as it was. Null when cancelled. `src` is not changed.
 */
export async function enhanceCanvas(src: HTMLCanvasElement, enlarge: Enlarge, o: EnhanceOptions = {}): Promise<HTMLCanvasElement | null> {
  const W = src.width, H = src.height, sel = o.sel ?? null;
  const out = canvasOf(W, H), og = reading(out);
  og.drawImage(src, 0, 0);
  // what the upscaler is shown: the picture, or only what of it is selected
  const shown = sel && o.selectedOnly ? selectedPart(src, sel) : src, sg = reading(shown);
  const pieces = piecesOf(W, H, o.piece ?? 0);
  // (one answer for the whole picture: its pieces do not differ in what they take for a colour)
  const known = knownAlpha(shown);
  // which pixels take the result goes by the layer's own alpha, not by the one the selection cut out for the
  // upscaler: a pixel selected faintly is still blended in by how much it is selected
  const ownKnown = shown === src ? known : knownAlpha(src), ownRead = shown === src ? sg : reading(src);
  const tile = canvasOf(1, 1), back = canvasOf(1, 1);
  for (let i = 0; i < pieces.length; i++) {
    if (o.cancelled?.()) return null;
    const pc = pieces[i];
    const progress = (p: number) => o.onProgress?.((i + Math.max(0, Math.min(1, p))) / pieces.length);
    // (from the picture as it was: a neighbouring piece already enhanced is not what this one is made from)
    const orig = sg.getImageData(pc.ox, pc.oy, pc.ow, pc.oh);
    const own = ownRead === sg ? orig : ownRead.getImageData(pc.ox, pc.oy, pc.ow, pc.oh);
    // nothing of this piece would change (all of it transparent or too faint, or outside the selection): not enlarged
    // at all
    if (!changes(own.data, pc, ownKnown, sel, W)) { progress(1); continue; }
    const solid = opaqueCopy(orig.data, pc.ow, pc.oh, known);
    tile.width = pc.ow; tile.height = pc.oh;
    tile.getContext('2d')!.putImageData(solid ? new ImageData(solid, pc.ow, pc.oh) : orig, 0, 0);
    const up = await enlarge(tile, progress);
    if (!up || o.cancelled?.()) return null;
    scaleBack(up, pc.ow, pc.oh, back);
    const fresh = reading(back).getImageData(pc.ix - pc.ox, pc.iy - pc.oy, pc.iw, pc.ih).data;
    const res = og.getImageData(pc.ix, pc.iy, pc.iw, pc.ih), d = res.data;
    for (let y = 0; y < pc.ih; y++) {
      const srow = (pc.iy + y) * W + pc.ix, orow = ((pc.iy - pc.oy + y) * pc.ow + pc.ix - pc.ox) * 4;
      for (let x = 0; x < pc.iw; x++) {
        const q = (y * pc.iw + x) * 4;
        // (a pixel too faint to have a colour of its own keeps the one it has)
        if (own.data[orow + x * 4 + 3] < ownKnown) continue;
        const k = sel ? sel[srow + x] : 255;
        if (!k) continue;
        if (k === 255) { d[q] = fresh[q]; d[q + 1] = fresh[q + 1]; d[q + 2] = fresh[q + 2]; continue; }
        const f = k / 255;
        d[q] += (fresh[q] - d[q]) * f; d[q + 1] += (fresh[q + 1] - d[q + 1]) * f; d[q + 2] += (fresh[q + 2] - d[q + 2]) * f;
      }
    }
    og.putImageData(res, pc.ix, pc.iy);
    progress(1);
  }
  return out;
}
