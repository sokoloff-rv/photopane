/**
 * Generative Fill, what is worked out before a cloud service is asked: how strongly each pixel is replaced (fillMask) and
 * which part of the picture the service is shown (fillArea). The window and the work are in ui/aidialogs.ts.
 */
import type { Rect } from '../core/util';
import type { Limits } from './cloudservice';

/**
 * The edge of the new part, in pixels outside the selection: replaced in full as far as `full` (what the smoothed edge of
 * an object has there), then fading out over `edge`, a part of the side of a square as large as what is selected; `most`
 * is the two together. Both are wider in a photo, up to twice as large as SMALL: the edge of an object in it is itself
 * several pixels wide, however small the object, and the Magic Wand stops where that begins.
 */
const EDGE = { full: 1.5, fullInPhoto: 2.5, least: 2, leastInPhoto: 5, part: 0.015, most: 8 }, SMALL = 2000;
/**
 * The mask of a model, about 1024 px large, scaled up to a photo has a soft edge too, and it is no feather: an outline of
 * the old would be left. An edge counts as feathered when it is clearly wider than such a mask gives: as Feather makes it
 * by about `part` of the picture's longer side, and `least` px at least.
 */
const FEATHER = { part: 1 / 200, least: 5 };
/** The strengths taken for selected (what the marching ants go round) and for selected in full, and the one a feather still has as far outside. */
const HALF = 128, WHOLE = 243, FAINT = 64;
/** Along an edge that turns from feathered to hard, one passes into the other over so many pixels. */
const TURN = 8;
/** The edges are worked out in squares of this side: next to nothing where all is selected, or nothing is. */
const TILE = 512;
/** The picture shown around the selection on each side, in pixels: half its longer side, but no less than this. */
const ROOM = 128;

/** How strongly each pixel is replaced, 0…255 (`alpha`), within the box that holds all that is. */
export interface FillMask { box: Rect; alpha: Uint8Array }

/** How far outside the selection it is replaced in full and how wide the soft edge past that is, and the box nothing is replaced outside of: the selection's, `b`, with that edge, within a W × H document. */
export function fillReach(sel: Uint8Array, W: number, H: number, b: Rect): { full: number; edge: number; box: Rect } {
  let sum = 0;
  for (let y = b.y; y < b.y + b.h; y++) for (let i = y * W + b.x, end = i + b.w; i < end; i++) sum += sel[i];
  const photo = Math.max(0, Math.min(1, Math.max(W, H) / SMALL - 1)), full = EDGE.full + (EDGE.fullInPhoto - EDGE.full) * photo;
  const edge = Math.min(EDGE.most - full, Math.max(EDGE.least + (EDGE.leastInPhoto - EDGE.least) * photo, Math.round(Math.sqrt(sum / 255) * EDGE.part))), out = Math.ceil(full + edge);
  const x = Math.max(0, b.x - out), y = Math.max(0, b.y - out);
  return { full, edge, box: { x, y, w: Math.min(W, b.x + b.w + out) - x, h: Math.min(H, b.y + b.h + out) - y } };
}

/**
 * What is selected is replaced in full, up to the marching ants and a pixel or two past them, and from there the new part
 * fades out over a few pixels (see softened): no outline of the old is left at the edge, however the selection was made, and it
 * passes into the picture softly. A feathered edge stays as it was made: replaced as strongly as it is selected. `sel`: the
 * selection's strengths in a W × H document, `b`: its bounds.
 */
export function fillMask(sel: Uint8Array, W: number, H: number, b: Rect): FillMask {
  const { full, edge, box } = fillReach(sel, W, H, b), { w, h } = box, alpha = new Uint8Array(w * h);
  // (how deep inside the marching ants an edge that is not feathered comes to WHOLE: a feather of r px does 0.8 r inside, a
  // little more at a corner; how far a feather makes itself felt along the edge; what a square needs to know around it)
  const deep = Math.max(FEATHER.least, Math.max(W, H) * FEATHER.part) * 0.9 - 0.6, near = full + edge + 1.5 * (deep + 1), more = Math.ceil(near + TURN + deep) + 5;
  for (let ty = 0; ty < h; ty += TILE) for (let tx = 0; tx < w; tx += TILE) {
    const x0 = Math.max(0, tx - more), y0 = Math.max(0, ty - more), pw = Math.min(w, tx + TILE + more) - x0, ph = Math.min(h, ty + TILE + more) - y0;
    let part: Uint8Array = new Uint8Array(pw * ph);
    for (let y = 0; y < ph; y++) { const i = (box.y + y0 + y) * W + box.x + x0; part.set(sel.subarray(i, i + pw), y * pw); }
    if (part.some(v => v !== part[0])) part = softened(part, pw, ph, full, edge, deep, near);
    for (let y = ty; y < Math.min(h, ty + TILE); y++) { const i = (y - y0) * pw + tx - x0; alpha.set(part.subarray(i, i + Math.min(TILE, w - tx)), y * w + tx); }
  }
  return trimmed({ box, alpha });
}

/** The strengths `a` with the soft edge outside of what is selected, but where an edge is feathered (up to `near` px from what tells it). Past the document's edge the selection goes on as it is. */
function softened(a: Uint8Array, w: number, h: number, full: number, edge: number, deep: number, near: number): Uint8Array {
  const n = a.length, is = new Uint8Array(n), res = a.slice();
  // gaps up to 4 px wide are closed first: the seams between parts chosen one after the other, the specks the Magic Wand left out
  for (let i = 0; i < n; i++) is[i] = +(a[i] >= WHOLE);
  const whole = distances(is, w, h);
  for (let i = 0; i < n; i++) is[i] = +(whole[i] > 2);
  const open = distances(is, w, h);
  for (let i = 0; i < n; i++) is[i] = +(a[i] >= HALF || open[i] > 2);
  const out = distances(is, w, h);
  for (let i = 0; i < n; i++) is[i] ^= 1;
  const into = distances(is, w, h);
  let any = 0;
  for (let i = 0; i < n; i++) any |= is[i] = +(into[i] > deep ? a[i] < WHOLE && open[i] <= 2 : out[i] > deep && a[i] > FAINT);
  const feather = any ? distances(is, w, h) : null;
  for (let i = 0; i < n; i++) {
    const k = (out[i] - full) / edge;
    if (k >= 1 || a[i] === 255) continue;
    const v = k <= 0 ? 255 : 255 * (1 - k * k * (3 - 2 * k)), part = feather ? Math.max(0, Math.min(1, (feather[i] - near) / TURN)) : 1;
    if (v > a[i]) res[i] = Math.round(a[i] + (v - a[i]) * part);
  }
  return res;
}

/** How far each pixel is from the nearest one that `is`, in pixels: along the rows, the columns and the diagonals, which is close enough (8 %) and many times faster than exactly. */
function distances(is: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h), far = 1e6, r = w - 1, b = h - 1;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    d[i] = is[i] ? 0 : Math.min(x ? d[i - 1] + 1 : far, y ? d[i - w] + 1 : far, x && y ? d[i - w - 1] + Math.SQRT2 : far, x < r && y ? d[i - w + 1] + Math.SQRT2 : far);
  }
  for (let y = b, i = w * h - 1; y >= 0; y--) for (let x = r; x >= 0; x--, i--) {
    d[i] = Math.min(d[i], x < r ? d[i + 1] + 1 : far, y < b ? d[i + w] + 1 : far, x < r && y < b ? d[i + w + 1] + Math.SQRT2 : far, x && y < b ? d[i + w - 1] + Math.SQRT2 : far);
  }
  return d;
}

/** Only as large as what it holds. */
function trimmed({ box: { x, y, w, h }, alpha }: FillMask): FillMask {
  const row = (j: number) => { for (let i = 0; i < w; i++) if (alpha[j * w + i]) return true; return false; };
  const col = (i: number) => { for (let j = 0; j < h; j++) if (alpha[j * w + i]) return true; return false; };
  let l = 0, t = 0, r = w, b = h;
  while (t < b - 1 && !row(t)) t++;
  while (b > t + 1 && !row(b - 1)) b--;
  while (l < r - 1 && !col(l)) l++;
  while (r > l + 1 && !col(r - 1)) r--;
  if (!l && !t && r === w && b === h) return { box: { x, y, w, h }, alpha };
  const out = new Uint8Array((r - l) * (b - t));
  for (let j = t; j < b; j++) out.set(alpha.subarray(j * w + l, j * w + r), (j - t) * (r - l));
  return { box: { x: x + l, y: y + t, w: r - l, h: b - t }, alpha: out };
}

/**
 * The part of a W × H picture shown to a service that is to fill `box`: with room around, as much of it as leaves the part
 * within what the service takes at full size, and no smaller than it takes where the picture is large enough.
 */
export function fillArea(box: Rect, W: number, H: number, lim: Limits): Rect {
  /** along one side: from `at`, `len` long, with `m` more each way, within `all` */
  const side = (at: number, len: number, all: number, m: number) => {
    const from = Math.max(0, at - m), n = Math.min(all, Math.max(Math.min(all, at + len + m) - from, lim.minSide));
    return { at: Math.min(from, all - n), n };
  };
  for (let m = Math.max(ROOM, Math.ceil(Math.max(box.w, box.h) / 2)); ; m = Math.max(ROOM, m - Math.ceil(m / 32))) {
    const x = side(box.x, box.w, W, m), y = side(box.y, box.h, H, m);
    if (m === ROOM || Math.max(x.n, y.n) <= lim.maxSide && x.n * y.n <= lim.maxPx) return { x: x.at, y: y.at, w: x.n, h: y.n };
  }
}
