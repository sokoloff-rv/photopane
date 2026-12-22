import type { Rect } from './util';

/*
 * What a dragged thing sticks to (View → Snap), worked out from plain boxes: no document, no pixels, no screen.
 *
 * A scene is the canvas, the guides and the boxes of the objects that stay where they are (what each layer shows:
 * see visibleBoxes). A box moved over it sticks, each way on its own, to the nearest of:
 *   - a line: a guide, an edge or the middle of the canvas (any side of the box or its middle may lie on these), an
 *     edge of an object (for the box's edges) or the middle of an object (for the box's middle): like with like, an
 *     edge put on another object's middle is seldom what was meant, and such places only got in the way;
 *   - an equal gap: the place where its gap to a neighbour is as wide as a gap its neighbours already have (to
 *     their own neighbours, along either way), or where it has the same gap to the neighbours on both its sides;
 *   - an equal margin: the place where it is as far from an edge of the canvas as one of its neighbours, or the far
 *     end of the row it stands in, is from the opposite edge (from the same edge it is simply in line with it). Only
 *     along the same way, and a margin never equals a gap between objects: an object's distance to some edge of the
 *     canvas is seldom a margin anyone meant. Margins come last: a margin's place counts only where no line and no
 *     equal gap lies within reach of it (a picture whose margins differ by a pixel had two sticky places side by
 *     side, and which one the box took depended on the side it came from).
 * Neighbours are the objects that face each other (their sides overlap) with nothing between them. Only the gaps of
 * the moved box's own neighbours are offered: a busy picture has a gap of every width somewhere, and a box that
 * stuck to all of them could not be put anywhere else.
 *
 * snapMove gives the shift; snapHints tells what holds for a box as it then lies (the lines it is on, the equal
 * gaps), which is what is drawn: a hint is shown only for what is true of the box where it ends up, after the caller
 * has rounded it to whole pixels or held one way still. snapMove keeps a gap or a margin only where it still holds
 * once the box has moved both ways (a shift one way can take away the neighbour the other way stuck by), so the box
 * never sticks where no hint says why.
 */

export type Axis = 'x' | 'y';
/** A side of a box along one way (its left or top, its right or bottom), or its middle. */
export type Anchor = 'min' | 'mid' | 'max';

export interface Scene {
  width: number; height: number;
  /** `v`: the x of each upright guide; `h`: the y of each level one */
  guides: { v: readonly number[]; h: readonly number[] };
  /** the boxes of the objects that stay in place */
  objects: readonly Rect[];
}

/** A line the box lies on: upright at `x` or level at `y`, drawn between `from` and `to` (the other coordinate). */
export interface SnapLine { x?: number; y?: number; from: number; to: number }
/** A gap shown as equal to another: it runs along `axis` between `from` and `to`, at `at` across. */
export interface GapMark { axis: Axis; from: number; to: number; at: number }
export interface Hints { lines: SnapLine[]; gaps: GapMark[] }

/** A box along one way: `a0`…`a1` along it, `c0`…`c1` across. */
interface Iv { a0: number; a1: number; c0: number; c1: number }
/** A line to stick to. `kind`: 0 a guide, 1 the canvas, 2 an object's edge, 3 an object's middle; `c0`…`c1`: how far it reaches across. */
interface LineTarget { v: number; kind: number; c0: number; c1: number }
interface AxisPrep { size: number; cross: number; objs: Iv[]; lines: LineTarget[] }
interface Prep { x: AxisPrep; y: AxisPrep }

/** Lengths under this are no overlap, no gap. */
const EPS = 1e-6;
/** The narrowest gap that counts (objects that touch have none). */
const MIN_GAP = 1;
/** How many neighbours on one side are looked at (the nearest ones not hidden behind another). */
const SIDE_MAX = 3;
/** How far along a row its end is looked for. */
const ROW_MAX = 64;
/** What sticks first when two places are equally near: lines before gaps, gaps before margins. */
const GAP = 5, MARGIN = 6;

const iv = (r: Rect, ax: Axis): Iv => (ax === 'x'
  ? { a0: r.x, a1: r.x + r.w, c0: r.y, c1: r.y + r.h }
  : { a0: r.y, a1: r.y + r.h, c0: r.x, c1: r.x + r.w });
const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);

const preps = new WeakMap<Scene, Prep>();
function prep(s: Scene): Prep {
  let p = preps.get(s);
  if (p) return p;
  const one = (ax: Axis): AxisPrep => {
    const size = ax === 'x' ? s.width : s.height, cross = ax === 'x' ? s.height : s.width;
    const objs = s.objects.map(o => iv(o, ax));
    const lines: LineTarget[] = [];
    for (const v of ax === 'x' ? s.guides.v : s.guides.h) lines.push({ v, kind: 0, c0: 0, c1: cross });
    for (const v of [0, size / 2, size]) lines.push({ v, kind: 1, c0: 0, c1: cross });
    for (const o of objs) {
      lines.push({ v: o.a0, kind: 2, c0: o.c0, c1: o.c1 }, { v: o.a1, kind: 2, c0: o.c0, c1: o.c1 });
      lines.push({ v: (o.a0 + o.a1) / 2, kind: 3, c0: o.c0, c1: o.c1 });
    }
    return { size, cross, objs, lines };
  };
  p = { x: one('x'), y: one('y') };
  preps.set(s, p);
  return p;
}

/**
 * Whether the box's middle (`mid`) or one of its edges may lie on line t: on a guide or the canvas's lines any of
 * them, on an object's edge only an edge, on an object's middle only the middle. Of two lines equally near, the one
 * of the lower kind wins: a guide, the canvas, an object's edge, an object's middle.
 */
const fits = (t: LineTarget, mid: boolean) => t.kind < 2 || (t.kind === 3) === mid;

/**
 * The objects that face box b on one side (`dir` −1: before it, +1: after it), nearest first: their sides overlap
 * b's, they end before b begins (by `slack` they may still reach into it: a box being dragged is not in its place
 * yet), and no nearer object stands between. `skip`: b itself, when it is one of them; `blocker`: another box that
 * hides what stands behind it (the box being moved, which is not among the objects). At most `max`.
 */
function facing(b: Iv, objs: Iv[], dir: 1 | -1, slack: number, max: number, skip = -1, blocker?: Iv): number[] {
  const list: number[] = [];
  for (let i = 0; i < objs.length; i++) {
    if (i === skip) continue;
    const o = objs[i];
    if (overlap(o.c0, o.c1, b.c0, b.c1) <= EPS) continue;
    if (dir < 0 ? o.a1 <= b.a0 + slack && o.a0 < b.a0 : o.a0 >= b.a1 - slack && o.a1 > b.a1) list.push(i);
  }
  list.sort(dir < 0 ? (i, j) => objs[j].a1 - objs[i].a1 : (i, j) => objs[i].a0 - objs[j].a0);
  const out: number[] = [];
  for (let k = 0; k < list.length && out.length < max; k++) {
    const o = objs[list[k]];
    // the part of their sides that face each other
    const s0 = Math.max(o.c0, b.c0), s1 = Math.min(o.c1, b.c1);
    let hidden = false;
    for (let j = 0; j < k && !hidden; j++) {
      const n = objs[list[j]];
      hidden = (dir < 0 ? n.a1 > o.a1 : n.a0 < o.a0) && overlap(n.c0, n.c1, s0, s1) > EPS;
    }
    if (!hidden && blocker) {
      const lo = dir < 0 ? o.a1 : b.a1, hi = dir < 0 ? b.a0 : o.a0;
      hidden = overlap(blocker.a0, blocker.a1, lo, hi) > EPS && overlap(blocker.c0, blocker.c1, s0, s1) > EPS;
    }
    if (!hidden) out.push(list[k]);
  }
  return out;
}

/**
 * Nothing stands between box b and the canvas edge on that side (nor reaches past b there, as a card b lies on does;
 * a backdrop or strip spanning the whole canvas along this axis does not block either canvas edge).
 */
function facesEdge(b: Iv, objs: Iv[], dir: 1 | -1, size: number, skip = -1, blocker?: Iv): boolean {
  const spansCanvas = (o: Iv) => o.a0 <= EPS && o.a1 >= size - EPS;
  const past = (o: Iv) => !spansCanvas(o) && overlap(o.c0, o.c1, b.c0, b.c1) > EPS && (dir < 0 ? o.a0 < b.a0 - EPS : o.a1 > b.a1 + EPS);
  if (blocker && past(blocker)) return false;
  for (let i = 0; i < objs.length; i++) if (i !== skip && past(objs[i])) return false;
  return true;
}

/**
 * A gap that is there already: between two objects, or (`edge`) between an object and an edge of the canvas. `c0`…`c1`:
 * how far across it reaches (where the two face each other).
 */
interface Ref { size: number; edge: boolean; mark: GapMark; c0: number; c1: number }

/** The gaps object n has: to the objects it faces on its four sides and to the canvas edges it faces. `m`: the moved box. */
function refsOf(p: Prep, n: number, m: Rect, out: Ref[]) {
  for (const ax of ['x', 'y'] as const) {
    const P = p[ax], N = P.objs[n], M = iv(m, ax);
    const mid = (o: Iv) => (Math.max(o.c0, N.c0) + Math.min(o.c1, N.c1)) / 2;
    for (const dir of [-1, 1] as const) {
      for (const i of facing(N, P.objs, dir, 0, 2, n, M)) {
        const o = P.objs[i], from = dir < 0 ? o.a1 : N.a1, to = dir < 0 ? N.a0 : o.a0;
        if (to - from >= MIN_GAP) out.push({ size: to - from, edge: false, mark: { axis: ax, from, to, at: mid(o) }, c0: Math.max(o.c0, N.c0), c1: Math.min(o.c1, N.c1) });
      }
      if (facesEdge(N, P.objs, dir, P.size, n, M)) {
        const from = dir < 0 ? 0 : N.a1, to = dir < 0 ? N.a0 : P.size;
        const at = (Math.max(N.c0, 0) + Math.min(N.c1, P.cross)) / 2;
        if (to - from >= MIN_GAP) out.push({ size: to - from, edge: true, mark: { axis: ax, from, to, at }, c0: N.c0, c1: N.c1 });
      }
    }
  }
}

/**
 * A place box m sticks to along one way by its gaps, `d` away from where it is. `own`: its gaps that are equal there
 * (as wide as they are now, where the box lies); `ref`: the gap of other objects they equal.
 */
interface Relation { d: number; cls: number; own: GapMark[]; ref: GapMark | null }

/**
 * The places along `ax` where a gap of box m equals another (see the top of the file). `sides`: which of its sides
 * may move there (both for a box moved whole; one for an edge dragged, whose opposite side stays). `whole`: the box
 * is kept on whole pixels, so the middle of a room that is an odd number of pixels wide is no place (its two gaps
 * would be, say, 22 and 21, not equal).
 */
function gapRelations(m: Rect, p: Prep, ax: Axis, slack: number, sides: { min: boolean; max: boolean }, whole = false): Relation[] {
  const P = p[ax], M = iv(m, ax), len = M.a1 - M.a0;
  const before = facing(M, P.objs, -1, slack, SIDE_MAX), after = facing(M, P.objs, 1, slack, SIDE_MAX);
  // the gaps its neighbours have, on every side of it
  const near = new Set<number>([...before, ...after]);
  const C = p[ax === 'x' ? 'y' : 'x'], Mc = iv(m, ax === 'x' ? 'y' : 'x');
  for (const dir of [-1, 1] as const) for (const i of facing(Mc, C.objs, dir, slack, SIDE_MAX)) near.add(i);
  const refs: Ref[] = [];
  for (const n of near) refsOf(p, n, m, refs);
  // and the margins of the objects at the far ends of the row the box stands in (a row is set evenly between the
  // canvas edges by the margins of its first and last objects)
  for (const [list, dir] of [[before, -1], [after, 1]] as const) for (const i of list) {
    let n = i;
    for (let steps = 0; steps < ROW_MAX; steps++) { const f = facing(P.objs[n], P.objs, dir, 0, 1, n, M); if (!f.length) break; n = f[0]; }
    if (near.has(n)) continue;
    near.add(n);
    const far: Ref[] = [];
    refsOf(p, n, m, far);
    for (const r of far) if (r.edge && r.mark.axis === ax) refs.push(r);
  }
  const at = (o: Iv) => (Math.max(o.c0, M.c0) + Math.min(o.c1, M.c1)) / 2;
  /** the gap between a neighbour and the box */
  const gapTo = (o: Iv, side: -1 | 1): GapMark => (side < 0
    ? { axis: ax, from: o.a1, to: M.a0, at: at(o) }
    : { axis: ax, from: M.a1, to: o.a0, at: at(o) });
  const out: Relation[] = [];
  /**
   * The gap a neighbour o has is the very gap the box would have to it there, side by side with it (the box flush with
   * the object beside it): that is no equality.
   */
  const self = (r: Ref, o: Iv, from: number, to: number) => r.mark.axis === ax && Math.abs(r.mark.from - from) < EPS
    && Math.abs(r.mark.to - to) < EPS && overlap(r.c0, r.c1, Math.max(o.c0, M.c0), Math.min(o.c1, M.c1)) > EPS;
  for (const r of refs) {
    if (r.edge) continue;
    if (sides.min) for (const i of before) {
      const o = P.objs[i], d = o.a1 + r.size - M.a0;
      if (!self(r, o, o.a1, o.a1 + r.size)) out.push({ d, cls: GAP, own: [gapTo(o, -1)], ref: r.mark });
    }
    if (sides.max) for (const i of after) {
      const o = P.objs[i], d = o.a0 - r.size - M.a1;
      if (!self(r, o, o.a0 - r.size, o.a0)) out.push({ d, cls: GAP, own: [gapTo(o, 1)], ref: r.mark });
    }
  }
  // between two neighbours, the same gap to each (a side dragged: where its gap equals the one on the side that stays)
  for (const i of before) for (const j of after) {
    const a = P.objs[i], b = P.objs[j];
    if (sides.min && sides.max) {
      const room = b.a0 - a.a1 - len;
      if (room < 2 * MIN_GAP || (whole && Math.abs(room / 2 - Math.round(room / 2)) > EPS)) continue;
      const d = a.a1 + room / 2 - M.a0;
      out.push({ d, cls: GAP, own: [gapTo(a, -1), gapTo(b, 1)], ref: null });
    } else if (sides.max) {
      const g = M.a0 - a.a1, d = b.a0 - g - M.a1;
      if (g >= MIN_GAP) out.push({ d, cls: GAP, own: [gapTo(a, -1), gapTo(b, 1)], ref: null });
    } else if (sides.min) {
      const g = b.a0 - M.a1, d = a.a1 + g - M.a0;
      if (g >= MIN_GAP) out.push({ d, cls: GAP, own: [gapTo(a, -1), gapTo(b, 1)], ref: null });
    }
  }
  // as far from an edge of the canvas as a neighbour is from one, along the same way
  const cAt = (Math.max(M.c0, 0) + Math.min(M.c1, P.cross)) / 2;
  const toMin = sides.min && facesEdge(M, P.objs, -1, P.size), toMax = sides.max && facesEdge(M, P.objs, 1, P.size);
  if (toMin || toMax) for (const r of refs) {
    if (!r.edge || r.mark.axis !== ax) continue;
    if (toMin) { const d = r.size - M.a0; out.push({ d, cls: MARGIN, own: [{ axis: ax, from: 0, to: M.a0, at: cAt }], ref: r.mark }); }
    if (toMax) { const d = P.size - r.size - M.a1; out.push({ d, cls: MARGIN, own: [{ axis: ax, from: M.a1, to: P.size, at: cAt }], ref: r.mark }); }
  }
  // one side moves while its opposite side stays (drawing a frame or scaling a handle): equal margins from both canvas edges
  if (sides.min !== sides.max && facesEdge(M, P.objs, -1, P.size) && facesEdge(M, P.objs, 1, P.size)) {
    const fixed = sides.max ? M.a0 : P.size - M.a1;
    if (fixed >= MIN_GAP && fixed < P.size / 2 - EPS) {
      const d = P.size - M.a0 - M.a1;
      out.push({
        d, cls: MARGIN,
        own: [{ axis: ax, from: 0, to: M.a0, at: cAt }, { axis: ax, from: M.a1, to: P.size, at: cAt }],
        ref: null,
      });
    }
  }
  return out;
}

export interface MoveOptions {
  /** how near (in the picture's pixels) a place must be for the box to go there */
  tol: number;
  /** equal gaps and margins too (else lines only) */
  gaps?: boolean;
  /** false: the box does not move that way (a drag held to one direction) */
  x?: boolean; y?: boolean;
  /**
   * the box is kept on whole pixels (as snapHints is told with `eps` 0.5): the shift then puts it on a whole pixel, and
   * may be up to half a pixel more than `tol`
   */
  whole?: boolean;
}

/** The margins among `rels` worth sticking to: those with no line and no gap (shifts `others`) within `tol` of them. */
const lastResort = (rels: Relation[], others: number[], tol: number) =>
  rels.filter(r => r.cls === MARGIN && !others.some(d => Math.abs(d - r.d) <= tol + EPS));

/**
 * A shift along one way where the box stuck by a gap or a margin that did not hold where it ended up: no gap holds
 * there, and with `margins` (a margin had stuck it, so margins were looked at too) no margin either.
 */
interface Banned { d: number; margins: boolean }

/** How far off a place may be and still count as held: half a pixel for what is kept on whole pixels. */
const heldEps = (whole?: boolean) => (whole ? 0.5 : 0.01);

/**
 * A box moved whole: by how much it shifts to stick, each way on its own, to the nearest place within `tol` (0: none
 * that near). Of two places equally near, a guide wins over the canvas, the canvas over an object's line, a line
 * over a gap. A margin counts only where no line or gap is within reach of it. A way that found nothing is looked at
 * again once the other way has stuck (its neighbours may be others there: the box is put where it would stick had it
 * been dragged there). A gap or margin is kept only if it still holds where the box ends up after both shifts (else
 * the nearest line that way, or nothing).
 */
export function snapMove(m: Rect, scene: Scene, o: MoveOptions): { dx: number; dy: number } {
  const p = prep(scene);
  /**
   * The nearest place for box b along ax: `d`, its shift (0: none); `line`, the nearest line's (0: none); `found`,
   * there is a place; `byGap`, it is a gap or a margin.
   */
  const one = (b: Rect, ax: Axis, banned: readonly Banned[]): { d: number; line: number; found: boolean; byGap: boolean; margin: boolean } => {
    const P = p[ax], M = iv(b, ax);
    let best = 0, abs = Infinity, cls = Infinity;
    // (on whole pixels a place is as near as the whole pixel the box would be put at: of two lines half a pixel to
    // either side of it, the one it is put nearer to; `refused`: a gap, or a margin, at a shift where such places were
    // already found not to hold where the box lands, see Banned)
    const put = (d: number) => (o.whole ? Math.round(M.a0 + d) - M.a0 : d);
    const refused = (d: number, c: number) => c >= GAP && banned.some(v => Math.abs(v.d - put(d)) < EPS && (c === GAP || v.margins));
    const take = (d: number, c: number) => {
      if (Math.abs(d) > o.tol + EPS) return;
      d = put(d);
      if (refused(d, c)) return;
      const a = Math.abs(d);
      if (!(a < abs - EPS || (a < abs + EPS && c < cls))) return;
      best = d; abs = a; cls = c;
    };
    const mid = (M.a0 + M.a1) / 2;
    // (lines a little out of reach too: a margin near them is no place)
    const near: number[] = [];
    const line = (d: number, kind: number) => { take(d, kind); if (Math.abs(d) <= 2 * o.tol + EPS) near.push(d); };
    for (const t of P.lines) {
      if (fits(t, false)) { line(t.v - M.a0, t.kind); line(t.v - M.a1, t.kind); }
      if (fits(t, true)) line(t.v - mid, t.kind);
    }
    const lineD = best;
    if (o.gaps) {
      // (the neighbours from as far as the box reaches, which may still overlap it, and those it has where it is:
      // one of the former can hide one of the latter, and a box put at a place would not stay there when moved again)
      const both = { min: true, max: true };
      const rels = [...gapRelations(b, p, ax, o.tol, both, o.whole), ...gapRelations(b, p, ax, heldEps(o.whole), both, o.whole)];
      // (a gap refused is no place, and leaves a margin beside it free to be one)
      for (const r of rels) if (r.cls === GAP && !refused(r.d, GAP)) { take(r.d, GAP); near.push(r.d); }
      for (const r of lastResort(rels, near, o.tol)) take(r.d, MARGIN);
    }
    return { d: best, line: lineD, found: abs < Infinity, byGap: abs < Infinity && cls >= GAP, margin: abs < Infinity && cls === MARGIN };
  };
  const axes = (['x', 'y'] as const).filter(ax => o[ax] !== false);
  const d = { x: 0, y: 0 }, line = { x: 0, y: 0 };
  const stuck = { x: false, y: false }, byGap = { x: false, y: false }, byMargin = { x: false, y: false };
  const banned: Record<Axis, Banned[]> = { x: [], y: [] };
  const eps = heldEps(o.whole), at = (v: number) => (o.whole ? Math.round(v) : v);
  /** an equal gap (or, for a margin, an equal gap or margin) holds along ax where the box now ends up */
  const holds = (ax: Axis) => {
    const b = { x: at(m.x + d.x), y: at(m.y + d.y), w: m.w, h: m.h };
    return gapRelations(b, p, ax, eps, { min: true, max: true }, o.whole)
      .some(r => Math.abs(r.d) <= eps + EPS && (r.cls === GAP || byMargin[ax]));
  };
  // Each way from the box as it is. A gap or a margin that no longer holds once the box has moved the other way too
  // is set aside, and that way is looked at again from where the box now is, as is a way that found nothing (there
  // it may have other neighbours: the box goes where it would stick had it been dragged there), so the nearest place
  // that holds is taken, a line if nothing nearer holds. A few rounds at most; then a gap that still does not hold
  // gives way to the line that way (which holds whatever the other way does), or to nothing.
  for (let round = 0; round < 6; round++) {
    // (a way stuck as the box will lie, on whole pixels if so; a way not stuck as it is, its shifts are from there)
    const b = { ...m, x: stuck.x ? at(m.x + d.x) : m.x, y: stuck.y ? at(m.y + d.y) : m.y };
    let changed = false;
    for (const { ax, c } of axes.filter(ax => !stuck[ax]).map(ax => ({ ax, c: one(b, ax, banned[ax]) }))) {
      // (lines along one way do not depend on the other way, and a way not stuck has not moved: its lines are the same each round)
      line[ax] = c.line;
      if (!c.found) continue;
      d[ax] = c.d; stuck[ax] = true; byGap[ax] = c.byGap; byMargin[ax] = c.margin; changed = true;
    }
    const broken = axes.filter(ax => byGap[ax] && !holds(ax));
    for (const ax of broken) { banned[ax].push({ d: d[ax], margins: byMargin[ax] }); d[ax] = 0; byGap[ax] = false; stuck[ax] = false; changed = true; }
    if (!changed) break;
  }
  for (let check = 0; check < 2; check++) {
    const broken = axes.filter(ax => byGap[ax] && !holds(ax));
    if (!broken.length) break;
    for (const ax of broken) { d[ax] = line[ax]; byGap[ax] = false; }
  }
  return { dx: d.x, dy: d.y };
}

/**
 * A point that sticks to the lines only (each way on its own), within `tol`. A point is taken for an edge: it sticks
 * to objects' edges, and to their middles only with `mids` (a guide, which marks out middles as often as edges).
 */
export function snapPointTo(x: number, y: number, scene: Scene, tol: number, mids = false): { x: number; y: number } {
  const p = prep(scene);
  const one = (v: number, P: AxisPrep) => {
    let best = v, abs = Infinity, cls = Infinity;
    for (const t of P.lines) {
      if (!mids && !fits(t, false)) continue;
      const a = Math.abs(t.v - v), c = t.kind;
      if (a <= tol && (a < abs - EPS || (a < abs + EPS && c < cls))) { best = t.v; abs = a; cls = c; }
    }
    return best;
  };
  return { x: one(x, p.x), y: one(y, p.y) };
}

export interface GuideSnapResult {
  pos: number;
  snapped: boolean;
  lines: { x?: number; y?: number }[];
  gaps: GapMark[];
}

/**
 * Where a dragged guide (`axis`: `'h'` along y, `'v'` along x) sticks:
 *  - canvas edges & centre and visible objects' edges & centres (within `tol`, kinds 1..3),
 *  - midpoints and repeated equal intervals between other guides on the same axis and canvas edges (within `guideTol`, kind 4),
 *  - midpoints of gaps between facing visible objects (within `guideTol`, kind 5),
 *  - symmetric margins from opposite canvas edges on the same axis, and matching outer margins from guides on the
 *    perpendicular axis (within `guideTol`, kind 6).
 * `scene.guides` must exclude the guide currently being dragged so it never snaps to itself.
 */
export function snapGuideTo(
  axis: 'h' | 'v',
  at: number,
  cross: number,
  scene: Scene,
  tol: number,
  guideTol = tol,
): GuideSnapResult {
  const p = prep(scene);
  const ax: Axis = axis === 'v' ? 'x' : 'y';
  const crossAx: Axis = axis === 'v' ? 'y' : 'x';
  const P = p[ax];
  const size = P.size, crossSize = P.cross;
  const sameGuides = axis === 'v' ? scene.guides.v : scene.guides.h;
  const crossGuides = axis === 'v' ? scene.guides.h : scene.guides.v;
  const markCross = crossSize <= 48 ? crossSize / 2 : Math.max(24, Math.min(crossSize - 24, cross));

  let bestPos = Math.round(at), bestAbs = Infinity, bestCls = Infinity;
  let bestGaps: GapMark[] = [];
  let snapped = false;

  const take = (target: number, cls: number, maxDist: number, gaps: GapMark[]) => {
    const d = Math.abs(target - at);
    if (d > maxDist + EPS) return;
    if (d < bestAbs - EPS || (d < bestAbs + EPS && cls < bestCls)) {
      bestPos = Math.round(target);
      bestAbs = d;
      bestCls = cls;
      bestGaps = gaps;
      snapped = true;
    }
  };

  // 1..3: canvas edges/middle and visible objects' edges/middles (never same-axis guides: kind 0 skipped).
  // Primary lines always win over derived guide positions when one lies within reach.
  for (const t of P.lines) {
    if (t.kind === 0) continue;
    take(t.v, t.kind, tol, []);
  }
  if (snapped) {
    return { pos: bestPos, snapped: true, lines: [axis === 'v' ? { x: bestPos } : { y: bestPos }], gaps: [] };
  }

  // 4: equal intervals and midpoints between same-axis guides and canvas edges
  const innerSame = sameGuides.filter(g => g > EPS && g < size - EPS).sort((a, b) => a - b);
  const stops: number[] = [0];
  for (const g of innerSame) if (g - stops[stops.length - 1] > EPS) stops.push(g);
  if (size - stops[stops.length - 1] > EPS) stops.push(size);
  const minMidSpan = Math.max(8, 2 * guideTol);

  for (let k = 0; k < stops.length - 1; k++) {
    const a = stops[k], b = stops[k + 1];
    if (b - a >= minMidSpan && !(k === 0 && k + 1 === stops.length - 1)) {
      const mid = (a + b) / 2;
      if (Math.abs(mid - Math.round(mid)) < EPS) {
        take(mid, 4, guideTol, [
          { axis: ax, from: a, to: mid, at: markCross },
          { axis: ax, from: mid, to: b, at: markCross },
        ]);
      }
    }
    if (k >= 1) {
      const prev = stops[k - 1], step = a - prev, t = a + step;
      if (step >= 1 && t < b - EPS && Math.abs(t - Math.round(t)) < EPS) {
        take(t, 4, guideTol, [
          { axis: ax, from: prev, to: a, at: markCross },
          { axis: ax, from: a, to: t, at: markCross },
        ]);
      }
    }
    if (k + 2 < stops.length) {
      const after = stops[k + 2], step = after - b, t = b - step;
      if (step >= 1 && t > a + EPS && Math.abs(t - Math.round(t)) < EPS) {
        take(t, 4, guideTol, [
          { axis: ax, from: t, to: b, at: markCross },
          { axis: ax, from: b, to: after, at: markCross },
        ]);
      }
    }
  }

  // 5: midpoint of a gap between two facing visible objects
  for (let i = 0; i < P.objs.length; i++) {
    const o = P.objs[i];
    // (past the nearest one too, where it leaves the way clear)
    for (const j of facing(o, P.objs, 1, 0, SIDE_MAX, i)) {
      const n = P.objs[j], a = o.a1, b = n.a0;
      if (b - a < minMidSpan) continue;
      const mid = (a + b) / 2;
      if (Math.abs(mid - Math.round(mid)) >= EPS) continue;
      const cMid = (Math.max(o.c0, n.c0) + Math.min(o.c1, n.c1)) / 2;
      take(mid, 5, guideTol, [
        { axis: ax, from: a, to: mid, at: cMid },
        { axis: ax, from: mid, to: b, at: cMid },
      ]);
    }
  }

  // 6: symmetric margins from opposite edges (same axis) and matching outer margins from perpendicular guides
  // (a guide less than a pixel from v, looked for by halves: a PSD can have thousands of them)
  const hasSameAt = (v: number) => {
    let lo = 0, hi = innerSame.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (innerSame[m] <= v - 1) lo = m + 1; else hi = m; }
    return lo < innerSame.length && innerSame[lo] < v + 1;
  };
  for (const g of innerSame) {
    if (Math.abs(g - size / 2) < 1) continue;
    const t = size - g;
    if (t <= EPS || t >= size - EPS || Math.abs(t - Math.round(t)) >= EPS || hasSameAt(t)) continue;
    const gaps: GapMark[] = g < size / 2
      ? [{ axis: ax, from: 0, to: g, at: markCross }, { axis: ax, from: t, to: size, at: markCross }]
      : [{ axis: ax, from: 0, to: t, at: markCross }, { axis: ax, from: g, to: size, at: markCross }];
    take(t, 6, guideTol, gaps);
  }
  for (const cg of crossGuides) {
    if (cg <= EPS || cg >= crossSize - EPS || Math.abs(cg - crossSize / 2) < 1) continue;
    const fromStart = cg < crossSize / 2;
    const m = fromStart ? cg : crossSize - cg;
    if (m < 1 || m >= size / 2 - EPS || Math.abs(m - Math.round(m)) >= EPS) continue;
    const refAt = (t: number) => (size <= 48 ? size / 2 : Math.max(24, Math.min(size - 24, t)));
    const refGap = (t: number): GapMark => ({
      axis: crossAx,
      from: fromStart ? 0 : cg,
      to: fromStart ? cg : crossSize,
      at: refAt(t),
    });
    if (!hasSameAt(m)) {
      take(m, 6, guideTol, [refGap(m), { axis: ax, from: 0, to: m, at: markCross }]);
    }
    const far = size - m;
    if (!hasSameAt(far)) {
      take(far, 6, guideTol, [refGap(far), { axis: ax, from: far, to: size, at: markCross }]);
    }
  }

  return {
    pos: bestPos,
    snapped,
    lines: snapped ? [axis === 'v' ? { x: bestPos } : { y: bestPos }] : [],
    gaps: snapped ? bestGaps : [],
  };
}

type Pt = { x: number; y: number };

/**
 * The two ends of a frame or shape being drawn (`a` where it was pressed, `b` where the pointer is), as they stuck,
 * unless sticking squeezed it flat: along a way where both ends stuck to one line (less than a pixel apart) though
 * the pointer drew them a pixel or more apart (`rawA`, `rawB`), both stay where the pointer put them, so a narrow
 * frame drawn across an edge is drawn and not lost (a selection cleared, an empty shape). With `whole` (a line), only
 * when both ways are squeezed (the line would be a point): a line stuck straight is drawn as it is.
 */
export function keepExtent(rawA: Pt, rawB: Pt, a: Pt, b: Pt, whole = false): { a: Pt; b: Pt } {
  const near = (p: Pt, q: Pt, k: Axis) => Math.abs(q[k] - p[k]) < 1;
  let fx = near(a, b, 'x') && !near(rawA, rawB, 'x'), fy = near(a, b, 'y') && !near(rawA, rawB, 'y');
  if (whole) fx = fy = near(a, b, 'x') && near(a, b, 'y') && (fx || fy);
  return { a: { x: fx ? rawA.x : a.x, y: fy ? rawA.y : a.y }, b: { x: fx ? rawB.x : b.x, y: fy ? rawB.y : b.y } };
}

/**
 * Where one side of box m may be put as it is dragged on its own (a handle of a frame), along `ax`: the lines an edge
 * may lie on, and with `gaps` the places where the side's gap to the neighbour it faces equals a gap its neighbours
 * have, the gap on the box's other side (`own`: that side stays where it is), or (where no line or gap is within
 * `tol` of it) a neighbour's margin to the canvas edge. `anchor`: the point the box is scaled around; where its other
 * side lies off it (a layer whose mask hides its part there), that side moves too, by as much less as it is nearer to it.
 */
export function sideTargets(m: Rect, ax: Axis, side: 'min' | 'max', scene: Scene, o: { tol: number; gaps?: boolean; own?: boolean; anchor?: number }): number[] {
  const p = prep(scene), M = iv(m, ax);
  const out = p[ax].lines.filter(t => fits(t, false)).map(t => t.v);
  if (o.gaps) {
    const now = side === 'min' ? M.a0 : M.a1;
    const rels = gapRelations(m, p, ax, o.tol, { min: side === 'min', max: side === 'max' }).filter(r => r.ref || o.own !== false);
    // (equal to the gap on the other side: the two sides' places then add up to a given sum, both moving)
    if (o.anchor !== undefined) {
      const part = (now - o.anchor) / (M.a0 + M.a1 - 2 * o.anchor);
      for (const r of rels) if (!r.ref && part > 0) r.d *= part;
    }
    for (const r of rels) if (r.cls === GAP) out.push(now + r.d);
    for (const r of lastResort(rels, out.map(v => v - now), o.tol)) out.push(now + r.d);
  }
  return out;
}

/**
 * The moving corner `cur` of a frame being drawn from `anchor` (a selection, a shape, a text box): each way sticks to
 * the nearest line (edge targets) or, with `gaps`, an equal gap or canvas margin (including equal margins from opposite
 * canvas edges when `own` is not false). Any gap or margin snap is verified against the final box so the corner never
 * sticks where no hint says why. `least`: the box is never made smaller than this (it grows right and down from its top
 * left corner), so that is the box verified: a text box drawn lower than a line stuck to margins it did not have.
 */
export function snapCornerTo(
  anchor: Pt, cur: Pt, scene: Scene, o: { tol: number; gaps?: boolean; own?: boolean; whole?: boolean; least?: { w: number; h: number } },
): Pt {
  const p = prep(scene);
  const a: Pt = o.whole ? { x: Math.round(anchor.x), y: Math.round(anchor.y) } : anchor;
  const pick = (ax: Axis, b: number, otherA: number, otherB: number): { v: number; line: number; byGap: boolean; side: 'min' | 'max' | null } => {
    const P = p[ax];
    const aV = a[ax];
    let best = b, abs = Infinity, cls = Infinity;
    const take = (target: number, c: number) => {
      const d = Math.abs(target - b);
      if (d > o.tol + EPS) return;
      if (d < abs - EPS || (d < abs + EPS && c < cls)) { best = target; abs = d; cls = c; }
    };
    const near: number[] = [];
    for (const t of P.lines) {
      if (!fits(t, false)) continue;
      take(t.v, t.kind);
      if (Math.abs(t.v - b) <= 2 * o.tol + EPS) near.push(t.v - b);
    }
    const lineV = best;
    let side: 'min' | 'max' | null = null;
    if (o.gaps && Math.abs(b - aV) >= 1) {
      side = b >= aV ? 'max' : 'min';
      const x0 = ax === 'x' ? Math.min(aV, b) : Math.min(otherA, otherB);
      const y0 = ax === 'y' ? Math.min(aV, b) : Math.min(otherA, otherB);
      const w = ax === 'x' ? Math.abs(b - aV) : Math.abs(otherB - otherA);
      const h = ax === 'y' ? Math.abs(b - aV) : Math.abs(otherB - otherA);
      const m: Rect = { x: x0, y: y0, w, h };
      const rels = gapRelations(m, p, ax, o.tol, { min: side === 'min', max: side === 'max' }, o.whole)
        .filter(r => r.ref || o.own !== false);
      for (const r of rels) if (r.cls === GAP) { take(b + r.d, GAP); near.push(r.d); }
      for (const r of lastResort(rels, near, o.tol)) take(b + r.d, MARGIN);
    }
    return { v: best, line: lineV, byGap: abs < Infinity && cls >= GAP, side };
  };
  let rx = pick('x', cur.x, a.y, cur.y);
  let ry = pick('y', cur.y, a.x, cur.x);
  if (rx.byGap || ry.byGap) {
    const check = () => {
      const bx = o.whole ? Math.round(rx.v) : rx.v, by = o.whole ? Math.round(ry.v) : ry.v;
      const box: Rect = { x: Math.min(a.x, bx), y: Math.min(a.y, by), w: Math.max(o.least?.w ?? 0, Math.abs(bx - a.x)), h: Math.max(o.least?.h ?? 0, Math.abs(by - a.y)) };
      const h = snapHints(box, scene, {
        eps: heldEps(o.whole), gaps: true,
        x: rx.side ? [rx.side] : [], y: ry.side ? [ry.side] : [],
      });
      const told = (ax: Axis) => h.lines.some(l => l[ax] !== undefined) || h.gaps.some(g => g.axis === ax);
      return { lostX: rx.byGap && !told('x'), lostY: ry.byGap && !told('y') };
    };
    for (let i = 0; i < 2; i++) {
      const { lostX, lostY } = check();
      if (!lostX && !lostY) break;
      if (lostX) rx = { ...rx, v: rx.line, byGap: false };
      if (lostY) ry = { ...ry, v: ry.line, byGap: false };
    }
  }
  return { x: rx.v, y: ry.v };
}

export interface HintOptions {
  /** how far off a place may be and still count as held (half a pixel for what is kept on whole pixels) */
  eps: number;
  gaps?: boolean;
  /** which parts of the box are looked at, each way (all three by default; none: nothing that way) */
  x?: readonly Anchor[]; y?: readonly Anchor[];
  /** which sides are looked at for equal gaps and margins (defaults to `x` / `y`) */
  gapX?: readonly Anchor[]; gapY?: readonly Anchor[];
}

const ALL: readonly Anchor[] = ['min', 'mid', 'max'];
/** The most lines shown each way. */
const LINES_MAX = 2;

/**
 * What holds for box m where it lies: the lines its sides and middle are on (each drawn across the box and what it
 * is aligned with) and its equal gaps. Few at a time: each way two lines at most (the box's edges before its
 * middle), the box's own equal gaps with one gap of other objects of each width they have (the nearest), and its equal margins
 * only where no line and no gap already explains why it stuck.
 */
export function snapHints(m: Rect, scene: Scene, o: HintOptions): Hints {
  const p = prep(scene);
  const lines: SnapLine[] = [], gaps: GapMark[] = [];
  const addGap = (g: GapMark) => {
    const same = (h: GapMark) => h.axis === g.axis && Math.abs(h.from - g.from) < 1e-3 && Math.abs(h.to - g.to) < 1e-3 && Math.abs(h.at - g.at) < 1e-3;
    if (g.to - g.from > EPS && !gaps.some(same)) gaps.push(g);
  };
  for (const ax of ['x', 'y'] as const) {
    const anchors = (ax === 'x' ? o.x : o.y) ?? ALL;
    if (!anchors.length) continue;
    const P = p[ax], M = iv(m, ax);
    const found: { v: number; cls: number; from: number; to: number }[] = [];
    for (const a of anchors) {
      const v = a === 'min' ? M.a0 : a === 'max' ? M.a1 : (M.a0 + M.a1) / 2;
      for (const t of P.lines) {
        if (Math.abs(t.v - v) > o.eps + EPS || !fits(t, a === 'mid')) continue;
        const cls = t.kind, from = Math.min(M.c0, t.c0), to = Math.max(M.c1, t.c1);
        const f = found.find(x => Math.abs(x.v - t.v) < 1e-3);
        if (f) { f.cls = Math.min(f.cls, cls); f.from = Math.min(f.from, from); f.to = Math.max(f.to, to); }
        else found.push({ v: t.v, cls, from, to });
      }
    }
    found.sort((a, b) => a.cls - b.cls || a.v - b.v);
    for (const f of found.slice(0, LINES_MAX)) lines.push(ax === 'x' ? { x: f.v, from: f.from, to: f.to } : { y: f.v, from: f.from, to: f.to });
    if (!o.gaps) continue;
    const gapAnchors = (ax === 'x' ? o.gapX : o.gapY) ?? anchors;
    const sides = { min: gapAnchors.includes('min'), max: gapAnchors.includes('max') };
    if (!sides.min && !sides.max) continue;
    // (a box kept on whole pixels is told so by eps: half a pixel)
    const all = gapRelations(m, p, ax, o.eps, sides, o.eps >= 0.5).filter(r => Math.abs(r.d) <= o.eps + EPS);
    let held = all.filter(r => r.cls === GAP);
    const lineOnGapSide = gapAnchors.some(a => {
      const v = a === 'min' ? M.a0 : a === 'max' ? M.a1 : (M.a0 + M.a1) / 2;
      return found.some(f => Math.abs(f.v - v) <= o.eps + EPS);
    });
    if (!held.length && !lineOnGapSide) held = all;
    for (const r of held) for (const g of r.own) addGap(g);
    // (of the gaps of other objects that they equal, one of each width: along the same way if there is such, the
    // nearest to the box)
    const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
    const far = (g: GapMark) => { const along = (g.from + g.to) / 2; return g.axis === 'x' ? Math.hypot(along - cx, g.at - cy) : Math.hypot(g.at - cx, along - cy); };
    const refs = held.map(r => r.ref).filter((g): g is GapMark => !!g)
      .sort((a, b) => Number(a.axis !== ax) - Number(b.axis !== ax) || far(a) - far(b));
    const widths: number[] = [];
    for (const g of refs) {
      const w = g.to - g.from;
      if (widths.some(x => Math.abs(x - w) < 1e-3)) continue;
      widths.push(w);
      addGap(g);
    }
  }
  return { lines, gaps };
}

/** The `max` boxes nearest to box m (all of them when there are no more than that). */
export function nearestBoxes(objects: readonly Rect[], m: Rect, max: number): Rect[] {
  if (objects.length <= max) return [...objects];
  const dist = (o: Rect) => {
    const dx = Math.max(0, o.x - (m.x + m.w), m.x - (o.x + o.w)), dy = Math.max(0, o.y - (m.y + m.h), m.y - (o.y + o.h));
    return dx * dx + dy * dy;
  };
  return objects.map(o => ({ o, d: dist(o) })).sort((a, b) => a.d - b.d).slice(0, max).map(e => e.o);
}

/* ---------------- what counts as an object ---------------- */

/** A layer, as far as its place in the layer tree matters here. `fillOpacity`: of its own pixels (1 when not given). */
export interface SnapNode<N> { visible: boolean; opacity: number; fillOpacity?: number; clipped: boolean; isGroup: boolean; children: N[] }

export interface BoxSources<N> {
  /** the box around what a layer shows of its own: its pixels, where its own mask leaves them (not for groups) */
  own(l: N): Rect | null;
  /**
   * What a group's mask leaves of the box `u` around what one object in the group shows: the box that object is cut
   * to, null when the mask hides all of it, undefined when there is no mask to cut by.
   */
  groupCut?(g: N, u: Rect): Rect | null | undefined;
  /** the layer (or group) is being moved; everything in a moved group moves with it */
  moving?(l: N): boolean;
  /** the layer has effects on (a stroke, a shadow…): they show even when its fill is transparent */
  styled?(l: N): boolean;
}

const cut = (r: Rect, by: Rect): Rect | null => {
  const x = Math.max(r.x, by.x), y = Math.max(r.y, by.y);
  const w = Math.min(r.x + r.w, by.x + by.w) - x, h = Math.min(r.y + r.h, by.y + by.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
};
export function unionBoxes(boxes: readonly Rect[]): Rect | null {
  if (!boxes.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * The boxes of what a picture's layers show, as the eye takes them for objects: `fixed`, of what stays in place (the
 * objects of a scene), and `moved`, of what is being moved.
 *
 * An object is a layer that others are not clipped to, with what it shows of its own: its pixels where its mask and
 * the masks of the groups it is in leave them. Layer styles (a stroke, a shadow, a glow) are not part of it: things
 * are lined up by their bodies. A layer with others clipped to it is one object with them, as large as the layer
 * itself: clipped layers show only within it, however large they are. Hidden layers, layers at zero opacity and
 * empty ones are no objects, nor are layers whose fill is transparent and that have no effects (with what is clipped
 * to them, which that fill hides too); a group is its layers.
 *
 * A clipped layer moved without the layer it is clipped to counts by its own whole box, hidden parts too (they are
 * what is slid about within the frame, and its edges are what is set against the frame's); so does a layer moved
 * inside a clipped group that stays. A layer moved inside a group whose mask stays in place is not cut by that mask
 * either. `frames`: the boxes of the layers such clipped layers are clipped to; `clipsOnly`: nothing else moves (then
 * those frames are all a photo slid within its frame is set against: its hidden edges put on other objects would line
 * up nothing that is seen).
 */
export function visibleBoxes<N extends SnapNode<N>>(top: readonly N[], src: BoxSources<N>): { fixed: Rect[]; moved: Rect[]; frames: Rect[]; clipsOnly: boolean } {
  const shown = (l: N) => l.visible && l.opacity > 0 && (l.isGroup || (l.fillOpacity ?? 1) > 0 || !!src.styled?.(l));
  const isMoving = (l: N) => !!src.moving?.(l);
  /** something in group g is being moved */
  const holdsMoving = (g: N): boolean => g.children.some(k => isMoving(k) || (k.isGroup && holdsMoving(k)));
  /** `other`: something moved that is not a clipped layer moved alone */
  type Boxes = { fixed: Rect[]; moved: Rect[]; frames: Rect[]; other: boolean };
  /**
   * a group's layers, cut by its mask: what stays always, what moves only when the mask moves along. Each object on
   * its own (one reaching past the mask's canvas, where the mask may reveal all, leaves the others cut by it).
   */
  const group = (g: N, moving: boolean): Boxes => {
    const r = walk(g.children, moving);
    const by = src.groupCut;
    if (!by) return r;
    const within = (list: Rect[]) => list.flatMap(b => { const c = by(g, b), k = c === undefined ? b : c && cut(b, c); return k ? [k] : []; });
    return { fixed: within(r.fixed), moved: moving ? within(r.moved) : r.moved, frames: within(r.frames), other: r.other };
  };
  const walk = (children: readonly N[], under: boolean): Boxes => {
    const fixed: Rect[] = [], moved: Rect[] = [], frames: Rect[] = [];
    let other = false;
    for (let i = 0; i < children.length; i++) {
      const base = children[i];
      let j = i + 1;
      while (j < children.length && children[j].clipped) j++;
      const clips = children.slice(i + 1, j);
      i = j - 1;
      // (a hidden layer hides what is clipped to it)
      if (!shown(base)) continue;
      const moving = under || isMoving(base);
      const own: Rect[] = [];
      if (base.isGroup) {
        const r = group(base, moving);
        own.push(...r.fixed); moved.push(...r.moved); frames.push(...r.frames);
        if (r.other || (moving && r.moved.length)) other = true;
      } else {
        const b = src.own(base);
        if (b) { if (moving) { moved.push(b); other = true; } else own.push(b); }
      }
      fixed.push(...own);
      if (moving) continue;
      let slid = false;
      for (const c of clips) {
        if (!shown(c)) continue;
        // (a clipped group moved, or layers moved inside one that stays: slid within the frame alike)
        if (c.isGroup && (isMoving(c) || holdsMoving(c))) { const r = group(c, isMoving(c)).moved; moved.push(...r); slid ||= r.length > 0; }
        else if (isMoving(c)) { const b = src.own(c); if (b) { moved.push(b); slid = true; } }
      }
      if (slid) frames.push(...own);
    }
    return { fixed, moved, frames, other };
  };
  const r = walk(top, false);
  return { fixed: r.fixed, moved: r.moved, frames: r.frames, clipsOnly: r.moved.length > 0 && !r.other };
}

/**
 * The objects worth sticking to: not those that cover the whole canvas (a background adds nothing to the canvas's own
 * edges, and nothing has a gap to it), and when there are very many, the `max` nearest to box m.
 */
export function sceneObjects(boxes: readonly Rect[], width: number, height: number, m: Rect | null, max = 300): Rect[] {
  const kept = boxes.filter(b => b.w > 0 && b.h > 0 && !(b.x <= 0 && b.y <= 0 && b.x + b.w >= width && b.y + b.h >= height));
  return m ? nearestBoxes(kept, m, max) : kept.slice(0, max);
}
