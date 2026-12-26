import { TILE, type Layer, type Surface } from './layer';
import { Rect, readPixels, rectIntersect, rectUnion } from './util';

/*
 * The box around the pixels a layer shows (View → Show Layer Edges draws it). Reading a large layer back from the
 * video card takes a while (in Safari the first read after every change costs about as much as reading all of it), so
 * the box is kept per layer and made again only as far as the layer changed. Once a step is made (or Undo, Redo) the
 * box is found in the copy of the pixels History keeps in memory, where empty tiles are known as such. Otherwise only
 * the old box and the part painted are read after a brush stroke, and a layer moved has its box moved along. While a
 * mouse button is held nothing is read: the box grows by the part changed, or moves along, and is checked against the
 * pixels once the button is let go (refineRough).
 */

/** Pixels of a region (document coordinates, x, y, w × h) as RGBA rows: only the alpha bytes are looked at. */
export type AlphaReader = (x: number, y: number, w: number, h: number) => Uint8ClampedArray;

/** A region this small is read at once; a larger one in strips of whole rows, from its top and from its bottom. */
const AT_ONCE = 1 << 20;
/** The most pixels one strip holds (as many as the shared copy for reading keeps, see readPixels). */
const STRIP = 4e6;
/** The first strip's height; each next one from the same side is four times as high (every read has its cost). */
const FIRST = 16;
const GROW = 4;

/** The first row of a w × h block with a pixel that is not transparent, or -1. */
function firstRow(a: Uint8ClampedArray, w: number, h: number): number {
  for (let k = 3, n = w * h * 4; k < n; k += 4) if (a[k]) return Math.floor((k >> 2) / w);
  return -1;
}
/** The last such row, or -1. */
function lastRow(a: Uint8ClampedArray, w: number, h: number): number {
  for (let k = w * h * 4 - 1; k > 0; k -= 4) if (a[k]) return Math.floor((k >> 2) / w);
  return -1;
}

/**
 * The box around the pixels of region r that are not transparent, or null. A large region is read in strips of whole
 * rows (narrow columns read back slowly), each four times as high as the one before: from the top down to the first
 * row with a pixel, from the bottom up to the last one, then the rows between, unless the box already spans the
 * region's width. A photo filling its layer takes two thin strips, a small shape on a large empty layer about one
 * reading of the layer.
 */
export function scanBounds(read: AlphaReader, r: Rect): Rect | null {
  const x = Math.floor(r.x), y = Math.floor(r.y), w = Math.ceil(r.x + r.w) - x, h = Math.ceil(r.y + r.h) - y;
  if (w <= 0 || h <= 0) return null;
  // (found apart from the rows: in document coordinates a layer above the picture has its rows at negative y)
  let found = false, top = 0, bottom = 0, left = w, right = -1;
  /** rows j0…j1 of block a (w wide): their pixels' columns taken in */
  const cols = (a: Uint8ClampedArray, j0: number, j1: number) => {
    for (let j = j0; j <= j1 && (left > 0 || right < w - 1); j++) {
      const o = j * w * 4 + 3;
      for (let i = 0; i < left; i++) if (a[o + i * 4]) { left = i; break; }
      for (let i = w - 1; i > right; i--) if (a[o + i * 4]) { right = i; break; }
    }
  };
  /** block a holds rows y0…: the rows with pixels in it taken in; false if it has none */
  const take = (a: Uint8ClampedArray, y0: number, sh: number) => {
    const j0 = firstRow(a, w, sh);
    if (j0 < 0) return false;
    const j1 = lastRow(a, w, sh);
    if (!found || y0 + j0 < top) top = y0 + j0;
    if (!found || y0 + j1 > bottom) bottom = y0 + j1;
    found = true;
    cols(a, j0, j1);
    return true;
  };
  if (w * h <= AT_ONCE) {
    if (!take(read(x, y, w, h), y, h)) return null;
  } else {
    const rows = Math.max(1, Math.floor(STRIP / w));
    // from the top: y0 is the first row not read yet
    let y0 = y;
    for (let n = FIRST; y0 < y + h; n *= GROW) {
      const sh = Math.min(n, rows, y + h - y0);
      const hit = take(read(x, y0, w, sh), y0, sh);
      y0 += sh;
      if (hit) break;
    }
    if (!found) return null;
    // from the bottom, up to the rows read: y1 is the last row read from there
    let y1 = y + h;
    for (let n = FIRST; y1 > y0; n *= GROW) {
      const sh = Math.min(n, rows, y1 - y0);
      y1 -= sh;
      if (take(read(x, y1, w, sh), y1, sh)) break;
    }
    // the rows between, which can only make the box wider
    while (y0 < y1 && (left > 0 || right < w - 1)) {
      const sh = Math.min(rows, y1 - y0);
      const a = read(x, y0, w, sh);
      cols(a, 0, sh - 1);
      y0 += sh;
    }
  }
  return { x: x + left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** The box around the pixels of a canvas that are not transparent (its own coordinates), or null. */
export function canvasBounds(c: HTMLCanvasElement): Rect | null {
  return scanBounds((x, y, w, h) => readPixels(c, x, y, w, h).data, { x: 0, y: 0, w: c.width, h: c.height });
}

/** A surface's pixels as History keeps them: TILE × TILE tiles (null where empty), and its layer's version then. */
export interface KeptTiles { tiles: readonly (ImageData | null)[]; x: number; y: number; w: number; h: number; ver: number }

/**
 * A document, as far as the boxes need it: which part of the picture changed since one of its versions (see
 * Doc.changedSince), and the pixels its History keeps (see History.kept).
 */
export interface Changes {
  version: number;
  changedSince(v: number): Rect | null;
  history?: { kept(s: Surface): KeptTiles | null };
}

/**
 * How a box is found. 'normal': from the pixels, read only as far as they changed. 'quick' (a mouse button is held):
 * nothing is read if it can be helped, the box only grows by the part changed or moves along. 'refine': a box found
 * the quick way, read from the pixels.
 */
export type EdgeMode = 'normal' | 'quick' | 'refine';

type MaskLike = Surface & { enabled: boolean };
interface MaskKey { canvas: HTMLCanvasElement; x: number; y: number; fill: 0 | 255 }

/**
 * A box found for a surface, and what it was found from. `sure`: 'exact', read from the pixels; 'over', holds all of
 * them but may be larger (grown by a change not read); 'guess', moved along with the surface, assuming its pixels
 * stayed as they were.
 */
interface Entry {
  canvas: HTMLCanvasElement; x: number; y: number;
  /** the layer's version then */
  ver: number;
  /** the mask taken into account then (null: none) */
  m: MaskKey | null;
  /** the document, and its version then */
  doc: Changes; docVer: number;
  b: Rect | null;
  sure: 'exact' | 'over' | 'guess';
}

const cache = new WeakMap<Surface, Entry>();
/** The surfaces whose box is not exact yet, and how to find it exactly. */
const rough = new Map<Surface, () => void>();
/** Raised whenever a box is found the quick way (see roughStamp). */
let stamp = 0;
/** The part of each surface changed where the document has not been told so (see pixelsChanged). */
const told = new WeakMap<Surface, Rect>();
const NOTHING: Rect = { x: 0, y: 0, w: 0, h: 0 };

const maskKey = (m: MaskLike | null): MaskKey | null => (m ? { canvas: m.canvas, x: m.x, y: m.y, fill: m.fill } : null);
const sameMask = (a: MaskKey | null, b: MaskKey | null) =>
  a === b || (!!a && !!b && a.canvas === b.canvas && a.x === b.x && a.y === b.y && a.fill === b.fill);
const sameRect = (a: Rect | null | undefined, b: Rect | null | undefined) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
/** r lies inside b, touching none of its edges. */
const within = (r: Rect, b: Rect) => r.x > b.x && r.y > b.y && r.x + r.w < b.x + b.w && r.y + r.h < b.y + b.h;

/** Where a surface's pixels can be (document coordinates): its canvas, within its mask's when that hides the rest. */
function area(s: Surface, m: MaskLike | null): Rect | null {
  const r = s.bounds();
  return m && m.fill === 0 ? rectIntersect(r, m.bounds()) : r;
}

/** A surface's pixels, made transparent where its mask hides them (region within the surface's canvas). */
function reader(s: Surface, m: MaskLike | null): AlphaReader {
  return (x, y, w, h) => {
    const px = readPixels(s.canvas, x - s.x, y - s.y, w, h).data;
    if (!m) return px;
    const x0 = Math.max(x, m.x), y0 = Math.max(y, m.y);
    const x1 = Math.min(x + w, m.x + m.w), y1 = Math.min(y + h, m.y + m.h);
    const mw = x1 - x0, mh = y1 - y0;
    // (beyond its canvas a mask is what its fill says)
    const md = mw > 0 && mh > 0 ? readPixels(m.canvas, x0 - m.x, y0 - m.y, mw, mh).data : null;
    for (let j = 0; j < h; j++) {
      const yy = y + j, inY = !!md && yy >= y0 && yy < y1;
      for (let i = 0, k = j * w * 4 + 3; i < w; i++, k += 4) {
        if (!px[k]) continue;
        const xx = x + i;
        if (!(inY && xx >= x0 && xx < x1 ? md![((yy - y0) * mw + xx - x0) * 4 + 3] : m.fill)) px[k] = 0;
      }
    }
    return px;
  };
}

/** The box around the pixels of each tile History keeps (tile coordinates; null: none), found once for each. */
const tileBoxes = new WeakMap<ImageData, Rect | null>();
function tileBox(t: ImageData): Rect | null {
  let r = tileBoxes.get(t);
  if (r === undefined) { r = scanBounds(() => t.data, { x: 0, y: 0, w: t.width, h: t.height }); tileBoxes.set(t, r); }
  return r;
}

/** The box around kept pixels (document coordinates): only the tiles that are not empty are looked at, each once. */
function keptBounds(k: KeptTiles): Rect | null {
  const cols = Math.ceil(k.w / TILE);
  let b: Rect | null = null;
  for (let i = 0; i < k.tiles.length; i++) {
    const t = k.tiles[i], r = t && tileBox(t);
    if (r) b = rectUnion(b, { x: k.x + (i % cols) * TILE + r.x, y: k.y + Math.floor(i / cols) * TILE + r.y, w: r.w, h: r.h });
  }
  return b;
}

/** A surface with its pixels as History keeps them, and how many tiles are in a row of them. */
interface Kept { s: Surface; tiles: KeptTiles['tiles']; cols: number }
/** The tiles of a surface with pixels within q: where each lies, and the part of q the box around its pixels covers (document coordinates). */
function tilesIn({ s, tiles, cols }: Kept, q: Rect) {
  const out: { t: ImageData; x: number; y: number; b: Rect }[] = [];
  for (let ty = Math.max(0, Math.floor((q.y - s.y) / TILE)); ty < s.rows && s.y + ty * TILE < q.y + q.h; ty++) {
    for (let tx = Math.max(0, Math.floor((q.x - s.x) / TILE)); tx < cols && s.x + tx * TILE < q.x + q.w; tx++) {
      const t = tiles[ty * cols + tx], r = t && tileBox(t), x = s.x + tx * TILE, y = s.y + ty * TILE;
      const b = r && rectIntersect(q, { x: x + r.x, y: y + r.y, w: r.w, h: r.h });
      if (b) out.push({ t: t!, x, y, b });
    }
  }
  return out;
}

/**
 * Whether anything is seen within r of point (x, y) where the surfaces `on` all show: a pixel of the picture not
 * transparent in any of them (a layer, its mask, the layer it is clipped to). It is looked for in the pixels History
 * keeps in memory, so it can be asked at every move of the pointer: nothing is read back from the video card, nor kept
 * besides the boxes of the tiles. Undefined when History has not got them as they are now (a change not made a step yet).
 * `every` (the picture zoomed out): only one pixel in so many of each row is looked at, for a large circle to take
 * little longer. Which one shifts from row to row (by the row's square times the golden ratio, so in step with no
 * line), and a line one pixel wide is still met whichever way it runs.
 */
export function shownNear(
  on: readonly Surface[], x: number, y: number, r: number, doc: Changes & { width: number; height: number }, every = 1,
): boolean | undefined {
  const all: Kept[] = [];
  for (const s of on) {
    const k = doc.history?.kept(s);
    // (the tiles are the surface's while none is marked as changed since, wherever it has been moved to)
    if (!k || s.dirty === 'all' || s.dirty.size || k.w !== s.w || k.h !== s.h) return undefined;
    all.push({ s, tiles: k.tiles, cols: s.cols });
  }
  const [own, ...rest] = all;
  // within the picture, and only where the others have pixels at all (a photo its mask hides here is not looked
  // through; beyond its canvas a mask is what its fill says)
  const round = { x: Math.floor(x - r), y: Math.floor(y - r), w: Math.ceil(2 * r) + 1, h: Math.ceil(2 * r) + 1 };
  let q = rectIntersect(round, { x: 0, y: 0, w: doc.width, h: doc.height });
  for (const o of rest) {
    if (!q) return false;
    let b = o.s.fill ? beyond(q, o.s.bounds()) : null;
    for (const c of tilesIn(o, q)) b = rectUnion(b, c.b);
    q = b;
  }
  if (!q) return false;
  const inRest = (px: number, py: number) => {
    for (const { s, tiles, cols } of rest) {
      const u = px - s.x, v = py - s.y;
      if (u < 0 || v < 0 || u >= s.w || v >= s.h) { if (s.fill) continue; return false; }
      const t = tiles[Math.floor(v / TILE) * cols + Math.floor(u / TILE)];
      if (!t?.data[((v % TILE) * t.width + (u % TILE)) * 4 + 3]) return false;
    }
    return true;
  };
  for (const c of tilesIn(own, q)) {
    for (let j = c.b.y; j < c.b.y + c.b.h; j++) {
      // (how far the row is from the point, and how far to each side of it the circle reaches there)
      const dy = Math.max(j - y, y - j - 1, 0);
      if (dy > r) continue;
      const half = Math.sqrt(r * r - dy * dy), i0 = Math.max(c.b.x, Math.floor(x - half)), i1 = Math.min(c.b.x + c.b.w - 1, Math.floor(x + half));
      const at = Math.floor(((j * j * 0.618034) % 1) * every);
      for (let i = i0 + ((at - i0) % every + every) % every; i <= i1; i += every) {
        if (c.t.data[((j - c.y) * c.t.width + i - c.x) * 4 + 3] && inRest(i, j)) return true;
      }
    }
  }
  return false;
}

/** The box around the pixels of s (with mask m) within region r, read from them. */
function scan(s: Surface, m: MaskLike | null, r: Rect | null): Rect | null {
  const a = area(s, m), part = a && r && rectIntersect(r, a);
  return part ? scanBounds(reader(s, m), part) : null;
}

/**
 * The box around the pixels of surface s that are not transparent (where mask m, if given, does not hide them), in
 * document coordinates. `ver`: the version of the layer it belongs to, which every change to it raises; `doc` tells
 * which part of the picture changed since (see EdgeMode). `again`: finds it exactly (once things rest).
 */
function surfaceBounds(
  s: Surface, m: MaskLike | null, ver: number, doc: Changes, mode: EdgeMode, again: () => void,
): Rect | null {
  const e = cache.get(s), c = s.canvas, mk = maskKey(m);
  const kin = !!e && e.canvas === c && e.doc === doc;
  const same = kin && e!.x === s.x && e!.y === s.y && sameMask(e!.m, mk);
  // (unchanged: still so at the document's version now, which later changes are counted from)
  if (same && e!.ver === ver && (mode !== 'refine' || e!.sure === 'exact')) {
    e!.docVer = doc.version;
    told.delete(s);
    return e!.b;
  }
  // the part of the picture changed since e was found (empty: nothing), or null when that is not known: the change is
  // not in the document's account yet, or it was the whole picture
  let R: Rect | null = null;
  const t = told.get(s);
  told.delete(s);
  if (same) {
    R = doc.version !== e!.docVer ? doc.changedSince(e!.docVer) : e!.ver === ver || t ? NOTHING : null;
    if (R && t) R = R.w && R.h ? rectUnion(R, t) : t;
  }
  const dx = s.x - (e?.x ?? 0), dy = s.y - (e?.y ?? 0);
  // (the mask, if any, moved by as much)
  const em = e?.m ?? null;
  const along = kin && (dx || dy)
    && (em && mk ? em.canvas === mk.canvas && em.fill === mk.fill && mk.x - em.x === dx && mk.y - em.y === dy : !em && !mk);
  // the pixels as History keeps them, while they are still the layer's (after a step is made, Undo, Redo): found in
  // memory, nothing read back from the video card (a layer with a mask turned on is read: its tiles lie otherwise)
  const k = m ? null : doc.history?.kept(s);
  let b: Rect | null, sure: Entry['sure'];
  if (k && k.ver === ver && k.x === s.x && k.y === s.y && k.w === c.width && k.h === c.height) {
    b = keptBounds(k); sure = 'exact';
  } else if (along && mode !== 'refine') {
    // moved (the Move tool, an arrow key): the same pixels elsewhere, as far as can be told without reading them
    b = e!.b && { x: e!.b.x + dx, y: e!.b.y + dy, w: e!.b.w, h: e!.b.h };
    sure = 'guess';
  } else if (R && e!.sure !== 'guess') {
    // only R changed (a brush): the pixels are within the old box and R. A change inside the box, away from its edges,
    // leaves an exact box as it is (the pixels on its edges are still there).
    const grown = R.w && R.h && !(e!.b && within(R, e!.b)) ? rectUnion(e!.b, R) : e!.b;
    if (e!.sure === 'exact' && grown === e!.b) { b = e!.b; sure = 'exact'; }
    else if (mode === 'quick') { b = grown; sure = 'over'; }
    else { b = scan(s, m, grown); sure = 'exact'; }
  } else if (mode === 'quick' && e) {
    // a change not known in part (a gradient dragged, a filter's preview): the old box for now
    b = e.b; sure = 'guess';
  } else {
    b = scan(s, m, area(s, m)); sure = 'exact';
  }
  cache.set(s, { canvas: c, x: s.x, y: s.y, ver, m: mk, doc, docVer: doc.version, b, sure });
  if (sure !== 'exact') { rough.set(s, again); stamp++; } else rough.delete(s);
  return b;
}

/**
 * The box around a layer's own pixels that are not transparent, with its mask applied when it is on (its effects left
 * out), in document coordinates; null for an empty layer. Not for groups (see edgesOf).
 */
export function pixelBounds(l: Layer, doc: Changes, mode: EdgeMode = 'normal'): Rect | null {
  const m = l.mask?.enabled ? l.mask : null;
  return surfaceBounds(l.content, m, l.version, doc, mode, () => pixelBounds(l, doc, 'refine'));
}

/** The box around what a group's mask reveals within its own canvas. */
function revealedBounds(l: Layer, m: MaskLike, doc: Changes, mode: EdgeMode): Rect | null {
  return surfaceBounds(m, null, l.version, doc, mode, () => revealedBounds(l, m, doc, 'refine'));
}

/**
 * The box around what a layer shows of its own (pixelBounds; `leaf` may put another box in its place, where a tool
 * shows the layer otherwise for now), a group's around what its visible layers show, cut to the box around what its
 * mask reveals when it has one turned on; null when there is nothing. `away`: the groups a tool shows elsewhere for now,
 * mask and all: `leaf` takes the box around what the mask leaves of the group as it is there. `mode`: how each layer's
 * box is found (see EdgeMode). (Whether the layer itself is visible is for the caller to ask.)
 */
export function edgesOf(
  l: Layer, doc: Changes,
  o: { mode?: EdgeMode | ((x: Layer) => EdgeMode); leaf?: (x: Layer, own: Rect | null) => Rect | null; away?: (g: Layer) => boolean } = {},
): Rect | null {
  const mode = typeof o.mode === 'function' ? o.mode(l) : o.mode ?? 'normal';
  if (!l.isGroup) { const own = pixelBounds(l, doc, mode); return o.leaf ? o.leaf(l, own) : own; }
  let u: Rect | null = null;
  for (const c of l.children) if (c.visible) u = rectUnion(u, edgesOf(c, doc, o));
  if (!u) return u;
  if (l.mask?.enabled && o.leaf && o.away?.(l)) {
    const own = edgesOf(l, doc, { mode: o.mode }), there = own && o.leaf(l, own);
    return there && rectIntersect(u, there);
  }
  const r = groupReveal(l, u, doc, mode);
  return r === undefined ? u : r && rectIntersect(u, r);
}

/**
 * The box around what a group's mask reveals, as far as it cuts the box `u` (around what the group's layers show, or
 * around what one of them shows): null when it reveals nothing of it, undefined when the group has no mask turned on.
 * A mask that reveals all beyond its canvas reveals the part of `u` past it, besides what it reveals within it.
 * `exact`: what it reveals within `u` is read from its pixels there (a hole inside the mask, over all of `u`, leaves
 * the box around everything it reveals as it is); otherwise that box is taken.
 */
export function groupReveal(l: Layer, u: Rect, doc: Changes, mode: EdgeMode = 'normal', exact = false): Rect | null | undefined {
  const m = l.mask;
  if (!m?.enabled) return undefined;
  const r = revealedBounds(l, m, doc, mode);
  if (!exact) return m.fill === 255 ? rectUnion(r && rectIntersect(u, r), beyond(u, m.bounds())) : r;
  const part = r && rectIntersect(u, r);
  const shown = part && revealedIn(l, m, part);
  return m.fill === 255 ? rectUnion(shown, beyond(u, m.bounds())) : shown;
}

/**
 * What each group's mask reveals within the boxes asked about (by their place and size), as read from its pixels: kept
 * while the mask stays as it is (its canvas and place, and the group's version, which every change to the mask raises).
 * A large mask takes tens of milliseconds to read, and Auto-Select asks at every move of the pointer.
 */
const revealed = new WeakMap<Surface, { canvas: HTMLCanvasElement; x: number; y: number; ver: number; parts: Map<string, Rect | null> }>();

/** The box around what mask m of group l reveals within `part` (which lies within its canvas), or null. */
function revealedIn(l: Layer, m: MaskLike, part: Rect): Rect | null {
  let e = revealed.get(m);
  if (!e || e.canvas !== m.canvas || e.x !== m.x || e.y !== m.y || e.ver !== l.version) {
    e = { canvas: m.canvas, x: m.x, y: m.y, ver: l.version, parts: new Map() };
    revealed.set(m, e);
  }
  const k = `${part.x},${part.y},${part.w},${part.h}`;
  let b = e.parts.get(k);
  if (b === undefined) {
    b = scanBounds((x, y, w, h) => readPixels(m.canvas, x - m.x, y - m.y, w, h).data, part);
    e.parts.set(k, b);
  }
  return b;
}

/** The box around the part of `u` that is not within `c`; null when all of it is. */
function beyond(u: Rect, c: Rect): Rect | null {
  const x1 = u.x + u.w, y1 = u.y + u.h, cx1 = c.x + c.w, cy1 = c.y + c.h;
  // (the strips of u left, right, above and below c)
  const strips: Rect[] = [
    { x: u.x, y: u.y, w: Math.min(x1, c.x) - u.x, h: u.h }, { x: Math.max(u.x, cx1), y: u.y, w: x1 - Math.max(u.x, cx1), h: u.h },
    { x: u.x, y: u.y, w: u.w, h: Math.min(y1, c.y) - u.y }, { x: u.x, y: Math.max(u.y, cy1), w: u.w, h: y1 - Math.max(u.y, cy1) },
  ];
  let b: Rect | null = null;
  for (const s of strips) if (s.w > 0 && s.h > 0) b = rectUnion(b, s);
  return b;
}

/**
 * The pixels of surface s changed only within r (document coordinates), and the document is not told so: a tool took a
 * piece of a layer, which it shows elsewhere meanwhile (see MoveTool.lift). Its next box is looked for only in its old
 * box and r, instead of in all of it.
 */
export function pixelsChanged(s: Surface, r: Rect) {
  const t = told.get(s);
  told.set(s, t ? rectUnion(t, r)! : { ...r });
}

/** Some box is not exact yet and waits to be read from the pixels (refineRough). */
export const hasRough = () => rough.size > 0;
/** Changes each time a box is found the quick way: while it does, things have not come to rest. */
export const roughStamp = () => stamp;

/** Every box not exact yet read from the pixels; true if any of them came out otherwise. */
export function refineRough(): boolean {
  const jobs = [...rough];
  rough.clear();
  let changed = false;
  for (const [s, again] of jobs) {
    const was = cache.get(s)?.b;
    again();
    if (!sameRect(was, cache.get(s)?.b)) changed = true;
  }
  return changed;
}
