/**
 * Content-aware fill by a local neural network: the methods MI-GAN and LaMa of Edit → Fill and of the crop's new
 * area (the other method, the classic algorithm that matches pieces of the picture, is core/inpaint.ts). Both
 * models see a square of 512 × 512 pixels: the area is filled through windows around it, each scaled to that
 * square, so a large area comes out softer than the picture around it.
 * - MI-GAN (Picsart AI Research, MIT): fast. Bytes in and out, any size (it works at 512 inside); 255 in the mask
 *   is a pixel to keep.
 * - LaMa (big-lama, Apache-2.0): slower, better at long lines and large areas. 512 × 512 exactly, values 0..1 in
 *   and 0..255 out; 1 in the mask is a pixel to fill.
 * The model runs in the ONNX worker (ortclient.ts); the windows are cut and scaled here, on canvases.
 */
import { runModel } from './ortclient';
import { pullPush3 } from '../core/inpaint';
import type { Rect } from '../core/util';

export type NeuralModel = 'migan' | 'lama';

/**
 * How the area is covered: `areas`, a window around each part of it, twice its size (Edit → Fill); `border`, the band
 * around the picture that a crop added (`inner`: where the picture is, in the cropped canvas), in tiles that go
 * outward from the picture, each one taking what the ones before it filled as picture.
 */
export type NeuralLayout = { kind: 'areas' } | { kind: 'border'; inner: Rect };

/** the side of the models' square */
const S = 512;
/** least share of a window that must be picture for the model to have something to go on */
const MIN_KNOWN = 0.15;
/** the seam's tone correction: at most this many levels, and none across a step larger than SEAM_EDGE (an edge) */
const SEAM_MAX = 20;
const SEAM_EDGE = 48;
/** a tile of the crop's band with less than this share of it to fill is left until the others are done */
const SLIVER = 0.04;

/**
 * Fill the pixels where `hole` is 1, in place, and clear them to 0 as they are filled; where it is 2 the pixels are
 * left as they are and not shown to the model (fully transparent ones). What no window could reach (too little
 * picture around it) stays 1.
 */
export async function neuralFill(
  img: Uint8ClampedArray, w: number, h: number, hole: Uint8Array, model: NeuralModel, layout: NeuralLayout,
  onProgress: (p: number) => void, signal?: AbortSignal,
): Promise<void> {
  let total = 0;
  for (let i = 0; i < w * h; i++) if (hole[i] === 1) total++;
  if (!total) return;
  let filled = 0;
  const run = async (win: Rect, only?: Rect, pad?: Pad, bands?: Pad, part?: Part) => {
    const n = await fillWindow(img, w, h, hole, win, model, signal, only, pad, bands, part);
    filled += n;
    onProgress(Math.min(1, filled / total));
    return n;
  };

  if (layout.kind === 'areas') {
    // (a group with too little picture around it is tried again once others are filled, as long as that helps)
    const { label, groups } = groupParts(hole, w, h);
    let todo = groups.map((_, i) => i);
    while (todo.length) {
      const left: number[] = [];
      for (const id of todo) {
        const b = groups[id];
        const T = Math.max(S, Math.ceil(Math.max(b.w, b.h) + 2 * b.room));
        const ww = Math.min(T, w), wh = Math.min(T, h);
        const x = Math.max(0, Math.min(w - ww, Math.round(b.x + b.w / 2 - ww / 2)));
        const y = Math.max(0, Math.min(h - wh, Math.round(b.y + b.h / 2 - wh / 2)));
        // (only this group's parts are written: a window reaching into the next part would fill half of it, the
        // other half then filled by another run, with a seam between)
        if (!(await run({ x, y, w: ww, h: wh }, b, undefined, undefined, { label, id: id + 1 }))) left.push(id);
      }
      if (left.length === todo.length) return;
      todo = left;
    }
    return;
  }

  // how wide the new band is along each edge
  const { inner } = layout;
  const bands: Pad = {
    l: Math.max(0, inner.x), t: Math.max(0, inner.y),
    r: Math.max(0, w - inner.x - inner.w), b: Math.max(0, h - inner.y - inner.h),
  };
  const band = Math.max(bands.l, bands.t, bands.r, bands.b);
  // tiles of a side about 2.5 × the band (the band under half of a tile), at least the model's square, and few
  // enough along a side; square, within the picture
  const T = Math.max(1, Math.min(w, h, Math.max(S, Math.round(2.5 * band), Math.round(Math.max(w, h) / 4))));
  const at = (len: number) => {
    const step = Math.max(1, Math.round(T / 2)), out: number[] = [];
    for (let p = 0; p + T < len; p += step) out.push(p);
    out.push(len - T);
    return out;
  };
  // (`only`: the part of the tile it fills: a band along an edge only by a tile flush with that edge, which the
  // window then reaches past; one cut by the side of a tile within the picture was the band along the border of
  // the model's square again. Unless the band is too wide for a tile flush with the edge to reach the picture (a
  // narrow picture made much longer): tiles then go across it step by step. `stuck`: the tile filled nothing, too
  // little picture in it once its mask was grown; tried again when the tiles next to it give it more. `done`: how
  // much of it the tiles before it filled)
  type Tile = { x: number; y: number; only: Rect; todo: number; known: number; done: number; stuck: boolean };
  const tiles: Tile[] = [];
  const own = (v: number) => (v <= T / 2 ? v : 0);
  for (const y of at(h)) for (const x of at(w)) {
    const x0 = x === 0 ? 0 : Math.max(x, own(bands.l)), x1 = x + T === w ? w : Math.min(x + T, w - own(bands.r));
    const y0 = y === 0 ? 0 : Math.max(y, own(bands.t)), y1 = y + T === h ? h : Math.min(y + T, h - own(bands.b));
    if (x1 > x0 && y1 > y0) tiles.push({ x, y, only: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, todo: 0, known: 0, done: 0, stuck: false });
  }
  const wanted = hole.slice();
  const count = (tl: Tile) => {
    let todo = 0, known = 0, done = 0;
    const o = tl.only;
    for (let y = tl.y; y < tl.y + T; y++) {
      const row = y * w, inY = y >= o.y && y < o.y + o.h;
      for (let x = tl.x; x < tl.x + T; x++) {
        const v = hole[row + x];
        if (v === 1) { if (inY && x >= o.x && x < o.x + o.w) todo++; }
        else if (v === 0) { known++; if (wanted[row + x] === 1) done++; }
      }
    }
    tl.todo = todo; tl.known = known; tl.done = done;
  };
  tiles.forEach(count);
  const least = MIN_KNOWN * T * T;
  /** whether the band along an edge reaches into the tile there (a tile at the edge with only picture along it is not padded) */
  const edgeHole = (tl: Tile, side: keyof Pad) => {
    if (!bands[side]) return false;
    const x = side === 'l' ? tl.x : side === 'r' ? tl.x + T - 1 : -1, y = side === 't' ? tl.y : side === 'b' ? tl.y + T - 1 : -1;
    if (side === 'l' && tl.x !== 0 || side === 'r' && tl.x + T !== w || side === 't' && tl.y !== 0 || side === 'b' && tl.y + T !== h) return false;
    for (let k = 0; k < T; k++) {
      const i = x >= 0 ? (tl.y + k) * w + x : y * w + tl.x + k;
      if (wanted[i] === 1) return true;
    }
    return false;
  };
  for (;;) {
    // the next tile: one that reaches into what is filled already, so that its window sees that fill and carries
    // it on (one a whole tile away from it, filled on its own, met it with a hard step), the one with the most
    // picture in it among them, so that the band grows along its length and a corner, an L of new area that MI-GAN
    // filled with things of its own, comes last with little left in it (a sliver to fill waits for the others). The
    // first one too goes by the most picture: the middle of an edge before a corner. Each one fills all it has
    let best: Tile | null = null, rank = -1;
    for (const tl of tiles) {
      if (!tl.todo || tl.known < least || tl.stuck) continue;
      const share = tl.known / (tl.known + tl.todo);
      const r = (tl.done > 0 ? 2 : 0) + (tl.todo >= SLIVER * T * T ? 1 : 0) + share;
      if (r > rank) { rank = r; best = tl; }
    }
    if (!best) return;
    const b = best;
    // past the edges of the picture, the window goes on as far as the band is wide, the picture mirrored there
    // about the middle of the band: what is filled lies between picture on both sides, as in any hole. With the
    // band along the border of the model's square, MI-GAN drew long streaks and things that are not there
    // (repeated in every tile) instead of carrying the picture on
    const pad: Pad = {
      l: edgeHole(b, 'l') ? Math.min(T, bands.l) : 0, t: edgeHole(b, 't') ? Math.min(T, bands.t) : 0,
      r: edgeHole(b, 'r') ? Math.min(T, bands.r) : 0, b: edgeHole(b, 'b') ? Math.min(T, bands.b) : 0,
    };
    if (!(await run({ x: b.x, y: b.y, w: T, h: T }, b.only, pad, bands))) { b.stuck = true; continue; }
    for (const tl of tiles) {
      if (Math.abs(tl.x - b.x) >= T || Math.abs(tl.y - b.y) >= T) continue;
      const before = tl.known;
      count(tl);
      if (tl.known !== before) tl.stuck = false;
    }
  }
}

/** The parts of the hole one window fills: those whose pixels carry `id` in `label`. */
interface Part { label: Uint16Array; id: number }

/** A window's worth of the hole: its box, and the room the model needs around its largest part. */
interface Group { x: number; y: number; w: number; h: number; room: number }

/**
 * The parts of the hole (8-connected), gathered into groups that one window each fills: a large part alone, with a
 * window twice its size around it, as before; small ones by the square of the model's side their middle falls in,
 * so that many specks (dust over a photo) share a window near their own scale. Each part its own window took minutes
 * for a hundred of them; one window over all of them, past 400 parts, was scaled down until they came out as flat
 * squares. `label`: each hole pixel's group, numbered from 1.
 */
function groupParts(hole: Uint8Array, w: number, h: number): { label: Uint16Array; groups: Group[] } {
  const label = new Uint16Array(w * h);
  const seen = new Uint8Array(w * h);
  const groups: Group[] = [];
  const cellOf = new Map<number, number>();
  const G = S, cols = Math.ceil(w / G);
  const on = (i: number) => hole[i] === 1 && !seen[i];
  const stack: number[] = [], runs: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (!on(i)) continue;
    // (a scanline flood fill; the runs it found are kept to be labelled once the part's group is known)
    let minX = w, minY = h, maxX = -1, maxY = -1;
    runs.length = 0;
    stack.push(i);
    while (stack.length) {
      const s = stack.pop()!;
      if (seen[s]) continue;
      const y = (s / w) | 0, row = y * w;
      let lx = s - row, rx = lx;
      while (lx > 0 && on(row + lx - 1)) lx--;
      while (rx < w - 1 && on(row + rx + 1)) rx++;
      seen.fill(1, row + lx, row + rx + 1);
      runs.push(row + lx, row + rx);
      if (lx < minX) minX = lx;
      if (rx > maxX) maxX = rx;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        let inRun = false;
        for (let x = Math.max(0, lx - 1); x <= Math.min(w - 1, rx + 1); x++) {
          const o = on(nrow + x);
          if (o && !inRun) stack.push(nrow + x);
          inRun = o;
        }
      }
    }
    const pw = maxX - minX + 1, ph = maxY - minY + 1, side = Math.max(pw, ph);
    // (room around a part: half its size each way, a window twice its size; some at least for a speck)
    const room = Math.max(32, Math.ceil(side / 2));
    let id: number;
    const cell = side > G / 2 ? -1 : Math.floor((minY + ph / 2) / G) * cols + Math.floor((minX + pw / 2) / G);
    const had = cell >= 0 ? cellOf.get(cell) : undefined;
    // (a group is numbered as long as the labels hold one; past that, the rest share the last)
    if (had !== undefined) id = had;
    else if (groups.length < 65535) {
      id = groups.length;
      groups.push({ x: minX, y: minY, w: pw, h: ph, room });
      if (cell >= 0) cellOf.set(cell, id);
    } else id = groups.length - 1;
    const g = groups[id];
    const x0 = Math.min(g.x, minX), y0 = Math.min(g.y, minY);
    g.w = Math.max(g.x + g.w, maxX + 1) - x0; g.h = Math.max(g.y + g.h, maxY + 1) - y0; g.x = x0; g.y = y0;
    g.room = Math.max(g.room, room);
    for (let k = 0; k < runs.length; k += 2) label.fill(id + 1, runs[k], runs[k + 1] + 1);
  }
  return { label, groups };
}

/** A canvas with a 2D context that is read back often. */
function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d', { willReadFrequently: true })! };
}

/** Index i reflected into 0..n-1 (… 2 1 0 1 2 … n-2 n-1 n-2 …), for the padding of a window that is not square. */
function reflect(i: number, n: number) {
  if (n === 1) return 0;
  const p = 2 * n - 2;
  i %= p;
  return i < n ? i : p - i;
}

/** Index i mirrored into 0..n-1 with the edge pixel repeated (… 1 0 0 1 2 … n-2 n-1 n-1 n-2 …): the picture beyond its edge. */
function mirror(i: number, n: number) {
  const p = 2 * n;
  i = ((i % p) + p) % p;
  return i < n ? i : p - 1 - i;
}

/** Widths at the four edges of the picture (left, top, right, bottom). */
interface Pad { l: number; t: number; r: number; b: number }

/**
 * Coordinate i past the edges of 0..n-1 mirrored back about the middle of the band along that edge (`lo` wide at 0,
 * `hi` at n; with none, about the edge itself): the band stays where it is, and beyond it lies the picture within it.
 */
function mirrorPast(i: number, n: number, lo: number, hi: number) {
  if (i < 0) i = lo - 1 - i;
  else if (i >= n) i = 2 * n - hi - 1 - i;
  return mirror(i, n);
}

/**
 * One window: its pixels to fill (hole 1; within `only` and of `part`, if given) are filled by the model and marked
 * done (0).
 * Returns how many; 0 when the window has too little picture in it. With `pad`, the model sees the window grown past
 * the picture's edges by those amounts, mirrored there about the middle of the new `bands` along them: the crop's new
 * area then lies inside what the model fills, with picture beyond it too, instead of along the border of its square.
 */
async function fillWindow(
  img: Uint8ClampedArray, w: number, h: number, hole: Uint8Array, win: Rect, model: NeuralModel, signal?: AbortSignal,
  only?: Rect, pad: Pad = { l: 0, t: 0, r: 0, b: 0 }, bands: Pad = { l: 0, t: 0, r: 0, b: 0 }, part?: Part,
): Promise<number> {
  const { x: wx, y: wy, w: ww, h: wh } = win;
  const ox0 = only ? only.x - wx : 0, oy0 = only ? only.y - wy : 0;
  const ox1 = only ? ox0 + only.w : ww, oy1 = only ? oy0 + only.h : wh;
  const mine = (x: number, y: number) => x >= ox0 && x < ox1 && y >= oy0 && y < oy1 && (!part || part.label[(wy + y) * w + wx + x] === part.id);
  // the picture in the window, opaque; what is not picture (to fill, or excluded) in its mean colour, so that
  // nothing of the removed object or of the transparency is scaled into the pixels next to it
  let sr = 0, sg = 0, sb = 0, n = 0, todo = 0;
  for (let y = 0; y < wh; y++) {
    const row = (wy + y) * w + wx;
    for (let x = 0; x < ww; x++) {
      const v = hole[row + x];
      if (v) { if (v === 1 && mine(x, y)) todo++; continue; }
      const o = (row + x) * 4;
      sr += img[o]; sg += img[o + 1]; sb += img[o + 2]; n++;
    }
  }
  if (!todo || n < MIN_KNOWN * ww * wh) return 0;
  const mr = sr / n, mg = sg / n, mb = sb / n;
  // the window with its padding (EW × EH), each of its pixels the picture's pixel it shows (mirrored past the edges)
  const EW = ww + pad.l + pad.r, EH = wh + pad.t + pad.b;
  const ex0 = wx - pad.l, ey0 = wy - pad.t;
  const at = new Int32Array(EW * EH);
  for (let y = 0; y < EH; y++) {
    const row = mirrorPast(ey0 + y, h, bands.t, bands.b) * w;
    for (let x = 0; x < EW; x++) at[y * EW + x] = row + mirrorPast(ex0 + x, w, bands.l, bands.r);
  }
  const big = canvas(EW, EH);
  const full = big.g.createImageData(EW, EH), fd = full.data;
  for (let i = 0; i < EW * EH; i++) {
    const o = i * 4, q = at[i];
    if (hole[q]) { fd[o] = mr; fd[o + 1] = mg; fd[o + 2] = mb; }
    else { const so = q * 4; fd[o] = img[so]; fd[o + 1] = img[so + 1]; fd[o + 2] = img[so + 2]; }
    fd[o + 3] = 255;
  }
  big.g.putImageData(full, 0, 0);

  // scaled into the square: the window's longer side fills it, the rest is the window reflected
  const k = S / Math.max(EW, EH);
  const rw = Math.min(S, Math.max(1, Math.round(EW * k))), rh = Math.min(S, Math.max(1, Math.round(EH * k)));
  // (the scale of each side as the canvas does it, rounded to whole cells)
  const kx = rw / EW, ky = rh / EH;
  const small = canvas(rw, rh);
  small.g.imageSmoothingQuality = 'high';
  small.g.drawImage(big.c, 0, 0, rw, rh);
  const sd = small.g.getImageData(0, 0, rw, rh).data;
  // the mask at that scale: a cell is to fill where any pixel under it is not picture, grown by 2 cells (the
  // scaling blurs the colour of the area into its edge, and an object's own edge is often just outside a selection)
  let m: Uint8Array = new Uint8Array(rw * rh);
  const x0 = new Int32Array(EW), x1 = new Int32Array(EW);
  for (let x = 0; x < EW; x++) {
    // (a hair of slack: 84 × 323 / 532 is 50.99999999999999 in floating point)
    x0[x] = Math.min(rw - 1, Math.floor(x * kx + 1e-9));
    x1[x] = Math.min(rw - 1, Math.max(x0[x], Math.ceil((x + 1) * kx - 1e-9) - 1));
  }
  for (let y = 0; y < EH; y++) {
    const my0 = Math.min(rh - 1, Math.floor(y * ky + 1e-9)), my1 = Math.min(rh - 1, Math.max(my0, Math.ceil((y + 1) * ky - 1e-9) - 1));
    for (let x = 0; x < EW; x++) {
      if (!hole[at[y * EW + x]]) continue;
      for (let my = my0; my <= my1; my++) for (let mx = x0[x]; mx <= x1[x]; mx++) m[my * rw + mx] = 1;
    }
  }
  m = grow(m, rw, rh, 2);
  // (a window much longer than high, scaled down, can be all mask once grown: nothing left to go on)
  let keep = 0;
  for (let i = 0; i < rw * rh; i++) if (!m[i]) keep++;
  if (keep < MIN_KNOWN * rw * rh) return 0;

  const P = S * S;
  const r8 = new Uint8Array(3 * P), m8 = new Uint8Array(P);
  for (let y = 0; y < S; y++) {
    const ry = reflect(y, rh);
    for (let x = 0; x < S; x++) {
      const q = ry * rw + reflect(x, rw), o = q * 4, i = y * S + x;
      r8[i] = sd[o]; r8[P + i] = sd[o + 1]; r8[2 * P + i] = sd[o + 2];
      m8[i] = m[q];
    }
  }
  let rgb: (i: number, c: number) => number;
  if (model === 'migan') {
    for (let i = 0; i < P; i++) m8[i] = m8[i] ? 0 : 255;
    const out = (await runModel('migan', [
      { name: 'image', dims: [1, 3, S, S], data: r8 },
      { name: 'mask', dims: [1, 1, S, S], data: m8 },
    ], { signal }))[0].data;
    rgb = (i, c) => out[c * P + i];
  } else {
    const fi = new Float32Array(3 * P), fm = new Float32Array(P);
    for (let i = 0; i < 3 * P; i++) fi[i] = r8[i] / 255;
    for (let i = 0; i < P; i++) fm[i] = m8[i];
    const out = (await runModel('lama', [
      { name: 'image', dims: [1, 3, S, S], data: fi },
      { name: 'mask', dims: [1, 1, S, S], data: fm },
    ], { signal }))[0].data;
    rgb = (i, c) => out[c * P + i];
  }

  // back to the window's size, into the pixels to fill
  const res = small.g.createImageData(rw, rh), rd = res.data;
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const i = y * S + x, o = (y * rw + x) * 4;
    rd[o] = rgb(i, 0); rd[o + 1] = rgb(i, 1); rd[o + 2] = rgb(i, 2); rd[o + 3] = 255;
  }
  small.g.putImageData(res, 0, 0);
  big.g.imageSmoothingQuality = 'high';
  big.g.drawImage(small.c, 0, 0, EW, EH);
  const bd = big.g.getImageData(0, 0, EW, EH).data;

  // the seam: the model's picture just outside the area (it redrew a ring around it, and softer when scaled) is a
  // few levels off the real one there; that step, measured all along the border (the area other windows filled
  // before counting as picture), is spread smoothly over the area (at the model's scale: it is smooth), so the area
  // meets the picture and the fill next to it without a visible outline on a sky
  const fix = new Float32Array(rw * rh * 3), fw = new Float32Array(rw * rh);
  const dxs = [-1, 1, 0, 0], dys = [0, 0, -1, 1];
  for (let y = 0; y < wh; y++) {
    const row = (wy + y) * w + wx;
    for (let x = 0; x < ww; x++) {
      const q = row + x;
      if (hole[q] !== 0) continue;
      let next = false;
      for (let d = 0; d < 4 && !next; d++) {
        const nx = x + dxs[d], ny = y + dys[d];
        next = nx >= 0 && ny >= 0 && nx < ww && ny < wh && hole[q + dys[d] * w + dxs[d]] === 1 && mine(nx, ny);
      }
      if (!next) continue;
      const ex = x + pad.l, ey = y + pad.t;
      const o = q * 4, so = (ey * EW + ex) * 4;
      const d0 = img[o] - bd[so], d1 = img[o + 1] - bd[so + 1], d2 = img[o + 2] - bd[so + 2];
      const c = Math.min(rh - 1, Math.floor(ey * ky)) * rw + Math.min(rw - 1, Math.floor(ex * kx));
      // (an edge the model put a little elsewhere: no correction there, rather than a smear of its colour)
      if (Math.max(Math.abs(d0), Math.abs(d1), Math.abs(d2)) <= SEAM_EDGE) {
        const cl = (v: number) => Math.max(-SEAM_MAX, Math.min(SEAM_MAX, v));
        fix[c * 3] += cl(d0); fix[c * 3 + 1] += cl(d1); fix[c * 3 + 2] += cl(d2);
      }
      fw[c]++;
    }
  }
  let seeded = false;
  for (let c = 0; c < rw * rh; c++) {
    if (!fw[c]) continue;
    fix[c * 3] /= fw[c]; fix[c * 3 + 1] /= fw[c]; fix[c * 3 + 2] /= fw[c];
    fw[c] = 1; seeded = true;
  }
  if (seeded) pullPush3(fix, fw, rw, rh);
  const fixAt = (x: number, y: number, ch: number) => {
    const u = Math.min(rw - 1, Math.max(0, (x + 0.5) * kx - 0.5)), v = Math.min(rh - 1, Math.max(0, (y + 0.5) * ky - 0.5));
    const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(rw - 1, x0 + 1), y1 = Math.min(rh - 1, y0 + 1);
    const fx = u - x0, fy = v - y0;
    const a = fix[(y0 * rw + x0) * 3 + ch], b = fix[(y0 * rw + x1) * 3 + ch];
    const c = fix[(y1 * rw + x0) * 3 + ch], e = fix[(y1 * rw + x1) * 3 + ch];
    return (a + (b - a) * fx) * (1 - fy) + (c + (e - c) * fx) * fy;
  };

  let done = 0;
  for (let y = 0; y < wh; y++) {
    const row = (wy + y) * w + wx;
    for (let x = 0; x < ww; x++) {
      const i = row + x;
      if (hole[i] !== 1 || !mine(x, y)) continue;
      const ex = x + pad.l, ey = y + pad.t;
      const o = i * 4, so = (ey * EW + ex) * 4;
      if (seeded) { img[o] = bd[so] + fixAt(ex, ey, 0); img[o + 1] = bd[so + 1] + fixAt(ex, ey, 1); img[o + 2] = bd[so + 2] + fixAt(ex, ey, 2); }
      else { img[o] = bd[so]; img[o + 1] = bd[so + 1]; img[o + 2] = bd[so + 2]; }
      img[o + 3] = 255;
      hole[i] = 0;
      done++;
    }
  }
  return done;
}

/** A 0/1 mask grown by r cells each way (a box, separable). */
function grow(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (!src[row + x]) continue;
      tmp.fill(1, row + Math.max(0, x - r), row + Math.min(w, x + r + 1));
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (!tmp[y * w + x]) continue;
      for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) out[yy * w + x] = 1;
    }
  }
  return out;
}
