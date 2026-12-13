import { P, Quad } from './geom';
import type { QuadWarp } from './quadwarp';
import { Rect, createCanvas, ctx2d } from './util';

/**
 * A picture taken through a projective mapping (Free Transform's Distort and Perspective), drawn quickly by the canvas
 * for the preview. What it is drawn on is cut into tiles of whole pixels, finer where the mapping bends the picture
 * most: in each, the picture is drawn by a plain (affine) transform, close enough to the mapping that no point of the
 * tile shows the picture farther than a given distance (a fraction of a pixel of the screen) from where the mapping
 * puts it. Tiles of whole pixels meet without a seam, whatever the picture's transparency (triangles meeting on a
 * slant left faint lines: the canvas's soft edges of the two do not quite add up). Where the mapping squeezes the
 * picture, a tile is drawn from a reduced copy of it (see RipMap), so that thin details are averaged in, as the
 * transform's own result averages them, not skipped between samples.
 */

/** A projective mapping as a 3 × 3 matrix, row by row (its ninth number kept: it may be 0). */
export type H9 = number[];

/** A tile: whole pixels of the canvas drawn on, and the plain transform from its pixels to the picture's. */
export interface Tile {
  x: number; y: number; w: number; h: number;
  /** canvas pixel (X, Y) → picture pixel (a·X + c·Y + e, b·X + d·Y + f), counted on the picture's own canvas */
  m: [number, number, number, number, number, number];
  /** within the distance asked for (not: the most tiles, or a single pixel, was reached first) */
  ok: boolean;
  /** how far (pixels of the canvas drawn on) a point of it shows the picture from its place, at most */
  err: number;
  /** crossed by the line where the perspective turns over: no plain transform stands for it (m is not used) */
  crossed?: boolean;
}

export interface TileOptions {
  /** the farthest (in pixels of the canvas drawn on) a point of a tile may show the picture from its place */
  tol: (tile: Rect) => number;
  /** the part of the picture's canvas that is drawn (its pixels); a tile showing none of it is left out */
  part: Rect;
  /**
   * A point of the canvas drawn on that the picture does reach: tiles on the other side of the line where the
   * perspective turns over are left out (taken back, they would land on the picture again, mirrored).
   */
  near?: P | null;
  /** at most this many tiles (beyond it, tiles are kept as they are, not ok) */
  most?: number;
}

/** The most tiles: ten thousand take some 100 ms to draw (without a video card); a 100 % view of a large screen, some 13000. */
export const MESH_MOST = 30000;
/** The most pixels a preview works out exactly once the box stands still (see exactPlan); beyond, coarser. */
export const EXACT_MOST = 500_000;
/**
 * The most tiles used when none is given, and the most pixels worked out exactly (for the tests: fewer, so that what
 * the tiles leave is worked out exactly, and the pixels worked out are kept within less).
 */
export const meshLimits = { most: MESH_MOST, exact: EXACT_MOST };

/**
 * The mapping from pixels of a canvas drawn on to pixels of the picture: `inv` takes document points where the
 * picture lands to document points of the picture, `T` document points to the canvas's pixels, the picture's canvas
 * is at (sx, sy) in the document. (Not divided by its ninth number: where the canvas's first pixel lies on the line
 * where the perspective turns over, that is 0.)
 */
export function canvasToPicture(inv: number[], T: DOMMatrix, sx: number, sy: number): H9 {
  const t = T.inverse();
  // (picture − (sx, sy)) ∘ inv ∘ t, as 3 × 3 matrices
  const A = [t.a, t.c, t.e, t.b, t.d, t.f, 0, 0, 1];
  const B = [inv[0], inv[1], inv[2], inv[3], inv[4], inv[5], inv[6], inv[7], 1];
  const M = (p: number[], q: number[]) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => p[r * 3] * q[c] + p[r * 3 + 1] * q[3 + c] + p[r * 3 + 2] * q[6 + c]));
  return M([1, 0, -sx, 0, 1, -sy, 0, 0, 1], M(B, A));
}

/** A folded surface has no single matrix. Cut along its outline before fitting the interior tiles. */
export function foldedTiles(map: QuadWarp, q: Quad, T: DOMMatrix, sx: number, sy: number, box: Rect, o: TileOptions): Tile[] {
  const inv = T.inverse(), uv = new Float64Array(6);
  const sample = (x: number, y: number) => map.inverse(inv.a * x + inv.c * y + inv.e, inv.b * x + inv.d * y + inv.f, uv)
    ? { x: uv[0] - sx, y: uv[1] - sy } : null;
  const toCanvas = (v: P) => ({ x: T.a * v.x + T.c * v.y + T.e, y: T.b * v.x + T.d * v.y + T.f });
  const p = q.map(toCanvas);
  const segment = (a: P, b: P) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    return (x: number, y: number, r: number, s: number) =>
      Math.max(a.x, b.x) >= x && Math.min(a.x, b.x) <= r && Math.max(a.y, b.y) >= y && Math.min(a.y, b.y) <= s &&
      Math.abs(dx * (y + s - 2 * a.y) - dy * (x + r - 2 * a.x)) <= Math.abs(dx) * (s - y) + Math.abs(dy) * (r - x);
  };
  const edges = p.map((a, i) => segment(a, p[(i + 1) % 4]));
  // At the bend, a strip of the source can enter and leave a tile without touching any
  // of its corners. Split here before testing the tile against the layer's bounds.
  for (const seam of map.seams) {
    // The diagonal is straight in a concave box and can curve as it unfolds into two wings.
    const add = (a: P, b: P, lo: number, hi: number) => {
      const mid = (lo + hi) / 2, c = toCanvas(seam(mid)), dx = b.x - a.x, dy = b.y - a.y;
      if (hi - lo > 1 / 128 && Math.abs(dx * (c.y - a.y) - dy * (c.x - a.x)) > 0.25 * Math.hypot(dx, dy)) {
        add(a, c, lo, mid); add(c, b, mid, hi);
      } else edges.push(segment(a, b));
    };
    add(toCanvas(seam(0)), toCanvas(seam(1)), 0, 1);
  }
  return meshTiles([], box, o, { sample, edges });
}

interface Fold {
  sample: (x: number, y: number) => P | null;
  edges: ((x: number, y: number, r: number, s: number) => boolean)[];
}

/** The tiles over `box` (whole pixels of the canvas drawn on) for the mapping `G` (see canvasToPicture). */
export function meshTiles(G: H9, box: Rect, o: TileOptions, fold?: Fold): Tile[] {
  const most = o.most ?? meshLimits.most, part = o.part;
  const W = (x: number, y: number) => G[6] * x + G[7] * y + G[8];
  const side = o.near ? Math.sign(W(o.near.x, o.near.y)) : 0;
  const map = fold?.sample ?? ((x: number, y: number): P => { const w = W(x, y); return { x: (G[0] * x + G[1] * y + G[2]) / w, y: (G[3] * x + G[4] * y + G[5]) / w }; });
  const out: Tile[] = [];
  const queue: number[][] = [[box.x, box.y, box.x + box.w, box.y + box.h]];
  // (breadth first: the largest tiles are split first, so that once the most tiles are reached the error is even)
  for (let i = 0; i < queue.length; i++) {
    const [x0, y0, x1, y1] = queue[i], w = x1 - x0, h = y1 - y0;
    const room = out.length + queue.length - i + 1 <= most;
    const split = () => {
      if (w >= h) { const xm = x0 + Math.floor(w / 2); queue.push([x0, y0, xm, y1], [xm, y0, x1, y1]); }
      else { const ym = y0 + Math.floor(h / 2); queue.push([x0, y0, x1, ym], [x0, ym, x1, y1]); }
    };
    if (side) {
      const n = +(side * W(x0, y0) > 0) + +(side * W(x1, y0) > 0) + +(side * W(x1, y1) > 0) + +(side * W(x0, y1) > 0);
      if (!n) continue;
      // (crossed by that line: split down to a pixel, then worked out exactly, pixel by pixel)
      if (n < 4) {
        if (room && (w > 1 || h > 1)) split(); else out.push({ x: x0, y: y0, w, h, m: [0, 0, 0, 0, 0, 0], ok: false, err: Infinity, crossed: true });
        continue;
      }
    }
    if (fold && fold.edges.some(meets => meets(x0, y0, x1, y1))) {
      if (room && (w > 8 || h > 8)) split();
      else out.push({ x: x0, y: y0, w, h, m: [0, 0, 0, 0, 0, 0], ok: false, err: Infinity, crossed: true });
      continue;
    }
    const s0 = map(x0, y0), s1 = map(x1, y0), s2 = map(x1, y1), s3 = map(x0, y1);
    if (!s0 || !s1 || !s2 || !s3) continue;
    // (showing none of the picture's part: nothing to draw; a pixel more around it, for its soft edge)
    const minX = Math.min(s0.x, s1.x, s2.x, s3.x), maxX = Math.max(s0.x, s1.x, s2.x, s3.x);
    const minY = Math.min(s0.y, s1.y, s2.y, s3.y), maxY = Math.max(s0.y, s1.y, s2.y, s3.y);
    if (maxX < part.x - 1 || maxY < part.y - 1 || minX > part.x + part.w + 1 || minY > part.y + part.h + 1) continue;
    // the plain transform closest to the mapping at the four corners: its sides the average of the opposite ones,
    // the tile's centre to the average of the corners
    const a = ((s1.x - s0.x) + (s2.x - s3.x)) / (2 * w), b = ((s1.y - s0.y) + (s2.y - s3.y)) / (2 * w);
    const c = ((s3.x - s0.x) + (s2.x - s1.x)) / (2 * h), d = ((s3.y - s0.y) + (s2.y - s1.y)) / (2 * h);
    const xc = (x0 + x1) / 2, yc = (y0 + y1) / 2, mx = (s0.x + s1.x + s2.x + s3.x) / 4, my = (s0.y + s1.y + s2.y + s3.y) / 4;
    const m: Tile['m'] = [a, b, c, d, mx - a * xc - c * yc, my - b * xc - d * yc];
    const det = a * d - b * c;
    // how far a point shows the picture from its place, on the canvas: the picture's point the tile takes it to, off
    // from the mapping's, taken back to the canvas (by the plain transform's inverse)
    const off = (x: number, y: number, t: P | null) => {
      if (!t) return Infinity;
      const eu = a * x + c * y + m[4] - t.x, ev = b * x + d * y + m[5] - t.y;
      return Math.hypot(d * eu - c * ev, a * ev - b * eu) / Math.abs(det);
    };
    const e = !det ? Infinity : Math.max(off(x0, y0, s0), off(x1, y0, s1), off(x1, y1, s2), off(x0, y1, s3),
      off(xc, y0, map(xc, y0)), off(xc, y1, map(xc, y1)), off(x0, yc, map(x0, yc)), off(x1, yc, map(x1, yc)), off(xc, yc, map(xc, yc)));
    if (e <= o.tol({ x: x0, y: y0, w, h })) { out.push({ x: x0, y: y0, w, h, m, ok: true, err: e }); continue; }
    if (room && (w > 1 || h > 1)) split(); else out.push({ x: x0, y: y0, w, h, m, ok: false, err: e });
  }
  return out;
}

/**
 * A picture's reduced copies, made as they are asked for: copy (lx, ly) has pixels 2^lx picture pixels wide and 2^ly
 * high, each the average of those (a copy is halved across one side from the one before: the other side keeps its
 * detail, as a squeeze along one side only needs). Over `part` only (the picture's own pixels, of its canvas), with
 * what lies beyond it counted transparent.
 */
export class RipMap {
  private copies = new Map<string, HTMLCanvasElement>();
  constructor(readonly img: HTMLCanvasElement, readonly part: Rect) {}

  /** Copy (lx, ly): its canvas, and the picture pixel its first one is (copy 0, 0: the picture over part). */
  get(lx: number, ly: number): { c: HTMLCanvasElement; ox: number; oy: number } {
    const r = this.part, whole = !r.x && !r.y && r.w === this.img.width && r.h === this.img.height;
    if (!lx && !ly && whole) return { c: this.img, ox: 0, oy: 0 };
    const key = `${lx},${ly}`;
    let c = this.copies.get(key);
    if (!c) {
      const g0 = (cv: HTMLCanvasElement) => { const g = ctx2d(cv); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'low'; return g; };
      if (!lx && !ly) {
        // (the picture beyond its part is not drawn: a copy of the part alone)
        c = createCanvas(r.w, r.h);
        g0(c).drawImage(this.img, -r.x, -r.y);
      } else {
        const halveX = lx > 0, from = halveX ? this.get(lx - 1, ly) : this.get(0, ly - 1);
        const first = lx + ly === 1 && whole, pw = first ? r.w : from.c.width, ph = first ? r.h : from.c.height;
        c = createCanvas(halveX ? Math.ceil(pw / 2) : pw, halveX ? ph : Math.ceil(ph / 2));
        // (halved exactly: each sample falls between two pixels, and is their average)
        g0(c).drawImage(from.c, first ? r.x : 0, first ? r.y : 0, pw, ph, 0, 0, halveX ? pw / 2 : pw, halveX ? ph : ph / 2);
      }
      this.copies.set(key, c);
    }
    return { c, ox: r.x, oy: r.y };
  }

  /** How many copies are kept. */
  get size() { return this.copies.size; }
  /** The copies' memory given back. */
  drop() { for (const c of this.copies.values()) c.width = c.height = 0; this.copies.clear(); }
}

/** How many picture pixels a pixel drawn may take in along one side before a reduced copy is used (as warp does). */
const SPAN = 1.5;
/** The smallest copy: pixels 4096 wide. */
const TOP = 12;

/**
 * How far to reduce along one side, where a pixel drawn takes in `span` picture pixels along it: 0 up to SPAN, then
 * one more halving each time the span doubles, in between partly (the copies on either side are mixed, see drawTiles:
 * a whole copy more from one tile to the next showed as a step, a band of text blurred beside a sharp one).
 */
const reduction = (span: number) => (span > SPAN ? Math.min(TOP, Math.log2(span / SPAN)) : 0);

/**
 * The tiles drawn onto `g`, in its own pixels, from the picture and its reduced copies: each tile filled with a copy as
 * a pattern (a new pattern each time: WebKit keeps a pattern's picture as filtered for the first transform it was used
 * with). Where a tile falls between two copies along a side, the two are mixed by how far between: such tiles are added
 * up (a fraction of each) on a canvas of their own, then laid over g; not `mix` (while a handle is dragged: quicker),
 * the nearer copy alone. Tiles crossed by the line where the perspective turns over are left out.
 */
export function drawTiles(g: CanvasRenderingContext2D, rip: RipMap, tiles: Tile[], mix = true) {
  const mixed: { t: Tile; parts: [number, number, number][] }[] = [];
  let box: Rect | null = null;
  const fill = (cg: CanvasRenderingContext2D, t: Tile, lx: number, ly: number, dx: number, dy: number) => {
    const [a, b, c, d, e, f] = t.m, L = rip.get(lx, ly), fx = 2 ** lx, fy = 2 ** ly;
    // (g's pixel → the copy's pixel, taken the other way for the pattern)
    const back = new DOMMatrix([a / fx, b / fy, c / fx, d / fy, (e + a * dx + c * dy - L.ox) / fx, (f + b * dx + d * dy - L.oy) / fy]).inverse();
    if (!Number.isFinite(back.a) || !Number.isFinite(back.e)) return;
    const pat = cg.createPattern(L.c, 'no-repeat');
    if (!pat) return;
    pat.setTransform(back);
    cg.fillStyle = pat;
    cg.fillRect(t.x - dx, t.y - dy, t.w, t.h);
  };
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'low';
  for (const t of tiles) {
    if (t.crossed) continue;
    const [a, b, c, d] = t.m;
    // how many picture pixels a pixel of g takes in across and down, and the copies that makes (see reduction)
    const rx = reduction(Math.abs(a) + Math.abs(c)), ry = reduction(Math.abs(b) + Math.abs(d));
    const lx = mix ? Math.floor(rx) : Math.round(rx), ly = mix ? Math.floor(ry) : Math.round(ry), tx = mix ? rx - lx : 0, ty = mix ? ry - ly : 0;
    // (a sixteenth or less of a copy is left out)
    const parts: [number, number, number][] = [];
    for (const [i, wx] of [[0, 1 - tx], [1, tx]]) for (const [j, wy] of [[0, 1 - ty], [1, ty]]) if (wx * wy > 1 / 16) parts.push([lx + i, ly + j, wx * wy]);
    if (parts.length === 1) fill(g, t, parts[0][0], parts[0][1], 0, 0);
    else { mixed.push({ t, parts }); box = box ? union(box, t) : { x: t.x, y: t.y, w: t.w, h: t.h }; }
  }
  if (box) {
    const cv = createCanvas(box.w, box.h), cg = ctx2d(cv);
    cg.imageSmoothingEnabled = true; cg.imageSmoothingQuality = 'low';
    cg.globalCompositeOperation = 'lighter';
    for (const { t, parts } of mixed) {
      const sum = parts.reduce((n, p) => n + p[2], 0);
      // (each part a level of 255 more: added up from fractions rounded on their own, an opaque tile came out 254)
      for (const [lx, ly, w] of parts) { cg.globalAlpha = Math.min(1, w / sum + 1 / 255); fill(cg, t, lx, ly, box.x, box.y); }
    }
    g.drawImage(cv, box.x, box.y);
    cv.width = cv.height = 0;
  }
  g.restore();
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/**
 * Rectangles of whole pixels gathered by the squares of `size` pixels they start in: for each square, the box around
 * those starting there (so a box never takes in much more than the rectangles near it), and the rectangles.
 */
export function groupRects(rs: Rect[], size: number): { box: Rect; rs: Rect[] }[] {
  const by = new Map<string, { box: Rect; rs: Rect[] }>();
  for (const r of rs) {
    const k = `${Math.floor(r.x / size)},${Math.floor(r.y / size)}`, g = by.get(k);
    if (g) { g.box = union(g.box, r); g.rs.push(r); } else by.set(k, { box: { ...r }, rs: [r] });
  }
  return [...by.values()];
}

/**
 * How the parts to be worked out exactly (`rs`, whole pixels of a canvas) are worked out within `most` pixels: by
 * squares (see groupRects), each the box around its parts, at `scale` of the canvas's size or less, so that the boxes
 * worked out (the gaps between the parts in them included) take no more than `most` pixels in all.
 */
export function exactPlan(rs: Rect[], square: number, scale: number, most: number): { groups: { box: Rect; rs: Rect[] }[]; scale: number; pixels: number } {
  const groups = groupRects(rs, square);
  const pixelsAt = (k: number) => groups.reduce((n, g) => n + Math.max(1, Math.round(g.box.w * k)) * Math.max(1, Math.round(g.box.h * k)), 0);
  let k = Math.min(scale, Math.sqrt(most / Math.max(1, groups.reduce((n, g) => n + g.box.w * g.box.h, 0))));
  // (rounded up, each box at least a pixel: a little less, until it fits)
  while (k > 1e-4 && pixelsAt(k) > most) k *= 0.9;
  return { groups, scale: k, pixels: pixelsAt(k) };
}

/** The box of whole pixels of g (its transform maps document coordinates to them) around a document rectangle. */
export function deviceBox(T: DOMMatrix, r: Rect): Rect {
  const ps = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].map(([x, y]) => ({ x: T.a * x + T.c * y + T.e, y: T.b * x + T.d * y + T.f }));
  const x0 = Math.floor(Math.min(...ps.map(p => p.x))), y0 = Math.floor(Math.min(...ps.map(p => p.y)));
  return { x: x0, y: y0, w: Math.ceil(Math.max(...ps.map(p => p.x))) - x0, h: Math.ceil(Math.max(...ps.map(p => p.y))) - y0 };
}
