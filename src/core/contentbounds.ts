import { Rect, readPixels } from './util';
import { scanBounds, AlphaReader } from './edges';
import type { Targets } from './snap';

/*
 * The box around what a picture shows: the outermost pixels of the whole visible picture (all its layers together)
 * that are not transparent, on each side. The Crop tool's frame sticks to it, so that the transparent margins around
 * a picture can be cut off exactly. Found from the picture as put together, once for each of the document's versions
 * (any change to the picture raises it), in strips from the edges inwards: a photo that fills its canvas costs two thin
 * strips, and dragging the frame reads nothing.
 */

/**
 * A pixel belongs to the picture when its alpha is above this (of 255): the same as for the boxes of layers that
 * layers stick to (see snap.ts). A hard edge is found at its very last pixel, a smoothed one too (its faintest pixels
 * lie within the same pixel row), while the all but invisible end of a soft shadow or of an eraser's soft edge (under
 * about 3 % opacity) does not push the box out to where nothing is seen.
 */
export const CONTENT_ALPHA = 8;

/**
 * The box around the pixels of a w × h block whose alpha is above `threshold`, or null when there are none. `read`
 * gives the pixels of a part of the block (see scanBounds, which decides the parts read).
 */
export function opaqueBounds(read: AlphaReader, w: number, h: number, threshold = CONTENT_ALPHA): Rect | null {
  const solid: AlphaReader = threshold <= 0 ? read : (x, y, rw, rh) => {
    const a = read(x, y, rw, rh);
    for (let k = 3, n = rw * rh * 4; k < n; k += 4) if (a[k] <= threshold) a[k] = 0;
    return a;
  };
  return scanBounds(solid, { x: 0, y: 0, w, h });
}

/** A document, as far as its box needs it: its size, the picture put together, and the version every change to it raises. */
export interface Picture { version: number; width: number; height: number; composite(): HTMLCanvasElement }

const cache = new WeakMap<Picture, { v: number; w: number; h: number; b: Rect | null }>();

/**
 * The box around what picture d shows (document coordinates), or null when all of it is transparent. Kept until the
 * picture changes (its version, or its size).
 */
export function contentBounds(d: Picture): Rect | null {
  const e = cache.get(d);
  if (e && e.v === d.version && e.w === d.width && e.h === d.height) return e.b;
  const c = d.composite();
  // (read through a copy: reading the composite itself would move it out of video memory, see readPixels)
  const b = opaqueBounds((x, y, w, h) => readPixels(c, x, y, w, h).data, d.width, d.height);
  cache.set(d, { v: d.version, w: d.width, h: d.height, b });
  return b;
}

/**
 * What a frame sticks to in a picture with transparent margins: the lines where its content ends, each side on its
 * own. A side on which the content reaches the canvas edge gives none (that edge is a target already), so neither
 * does a picture that fills its canvas, nor one that is all transparent.
 */
export function contentTargets(d: Picture): Targets {
  const b = contentBounds(d);
  const t: Targets = { xs: [], ys: [] };
  if (!b) return t;
  if (b.x > 0) t.xs.push(b.x);
  if (b.x + b.w < d.width) t.xs.push(b.x + b.w);
  if (b.y > 0) t.ys.push(b.y);
  if (b.y + b.h < d.height) t.ys.push(b.y + b.h);
  return t;
}

/** A way a frame is moved to stick: by `d`, onto the target at `t`. */
export interface EdgeSnap { d: number; t: number }

/**
 * A frame moved whole, against targets that only its edges stick to (not its middle): each way, the move that puts
 * the edge nearest to a target onto it, when that is within `T`; null where no target is that near.
 */
export function snapEdges(r: Rect, t: Targets, T: number): { x: EdgeSnap | null; y: EdgeSnap | null } {
  const best = (edges: number[], targets: number[]) => {
    let b: EdgeSnap | null = null;
    for (const v of edges) for (const tt of targets) {
      const d = tt - v;
      if (Math.abs(d) <= T && (!b || Math.abs(d) < Math.abs(b.d))) b = { d, t: tt };
    }
    return b;
  };
  return { x: best([r.x, r.x + r.w], t.xs), y: best([r.y, r.y + r.h], t.ys) };
}
