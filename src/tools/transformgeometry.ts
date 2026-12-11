import type { P, Quad, H } from '../core/geom';

/** Where Free Transform's box is: its centre, its scale each way (of the box it began as) and its turn. */
export interface Affine { cx: number; cy: number; sx: number; sy: number; rot: number }

/**
 * How a handle dragged scales the box, by the keys held and «Keep proportions» (the chain link between W and H).
 * A corner keeps the proportions, a side does not unless the chain is on; Shift frees them; Alt scales about the
 * centre. Shift and Alt together scale about the centre by any handle: in proportion with the chain off, freely with
 * it on (the opposite of what the handle does without keys in either case).
 */
export function scaleMode(corner: boolean, shift: boolean, alt: boolean, keepRatio: boolean): { proportional: boolean; fromCenter: boolean } {
  if (shift && alt) return { proportional: !keepRatio, fromCenter: true };
  return { proportional: (corner || keepRatio) && !shift, fromCenter: alt };
}

/**
 * A box of w × h (unscaled) at `a0`, scaled by its handle (hx, hy: −1, 0 or 1 each way) dragged to p. Returns the
 * box as it becomes and the point that stays where it was (the opposite handle, or the centre).
 */
export function scaleBox(a0: Affine, w: number, h: number, [hx, hy]: [number, number], p: P, proportional: boolean, fromCenter: boolean): { aff: Affine; anchor: P } {
  const ex = { x: Math.cos(a0.rot), y: Math.sin(a0.rot) }, ey = { x: -Math.sin(a0.rot), y: Math.cos(a0.rot) };
  const W = w * a0.sx, Hh = h * a0.sy;
  const anchor = fromCenter ? { x: a0.cx, y: a0.cy }
    : { x: a0.cx - ex.x * hx * W / 2 - ey.x * hy * Hh / 2, y: a0.cy - ex.y * hx * W / 2 - ey.y * hy * Hh / 2 };
  const d = { x: p.x - anchor.x, y: p.y - anchor.y };
  const lx = d.x * ex.x + d.y * ex.y, ly = d.x * ey.x + d.y * ey.y;
  const f = fromCenter ? 2 : 1;
  let W2 = W, H2 = Hh;
  if (proportional) {
    const hv = { x: hx * W / f, y: hy * Hh / f };
    const k = (lx * hv.x + ly * hv.y) / (hv.x * hv.x + hv.y * hv.y || 1);
    W2 = W * k; H2 = Hh * k;
  } else {
    if (hx) W2 = (f * lx) / hx;
    if (hy) H2 = (f * ly) / hy;
  }
  if (Math.abs(W2) < 1) W2 = Math.sign(W2 || 1);
  if (Math.abs(H2) < 1) H2 = Math.sign(H2 || 1);
  const c = fromCenter ? anchor : { x: anchor.x + ex.x * hx * W2 / 2 + ey.x * hy * H2 / 2, y: anchor.y + ex.y * hx * W2 / 2 + ey.y * hy * H2 / 2 };
  return { aff: { cx: c.x, cy: c.y, sx: W2 / w, sy: H2 / h, rot: a0.rot }, anchor };
}

/** The corners of a box at `a` (w × h unscaled): top left, top right, bottom right, bottom left. */
export function affineQuad(a: Affine, w: number, h: number): Quad {
  const ex = { x: Math.cos(a.rot), y: Math.sin(a.rot) }, ey = { x: -Math.sin(a.rot), y: Math.cos(a.rot) };
  const W = w * a.sx / 2, Hh = h * a.sy / 2;
  const pt = (u: number, v: number) => ({ x: a.cx + ex.x * u * W + ey.x * v * Hh, y: a.cy + ex.y * u * W + ey.y * v * Hh });
  return [pt(-1, -1), pt(1, -1), pt(1, 1), pt(-1, 1)];
}

/**
 * A skewed or distorted box scaled by a handle dragged to p, on the screen, as it looks: its four corners are scaled
 * about the point that stays (the opposite handle, or the box's middle) along the box's own two directions, the mean
 * of its top and bottom sides and the mean of its left and right ones. A box that is only skewed is scaled exactly as
 * an upright one (scaleBox); one in perspective keeps its shape, each side growing by the same factor as the side
 * opposite it. The handle follows the pointer; in proportion, a corner keeps to its line from the point that stays,
 * as near the pointer as it gets, and a side takes the height along. Never smaller than a pixel each way.
 */
export function scaleQuad(q0: Quad, [hx, hy]: [number, number], p: P, proportional: boolean, fromCenter: boolean): Quad {
  const mid = (a: P, b: P) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  // the handles as they are drawn: corners, and the middles of the sides between them
  const pts = [q0[0], mid(q0[0], q0[1]), q0[1], mid(q0[1], q0[2]), q0[2], mid(q0[2], q0[3]), q0[3], mid(q0[3], q0[0])];
  const at = (x: number, y: number) => pts[[[0, 1, 2], [7, -1, 3], [6, 5, 4]][y + 1][x + 1]];
  const c = { x: (q0[0].x + q0[1].x + q0[2].x + q0[3].x) / 4, y: (q0[0].y + q0[1].y + q0[2].y + q0[3].y) / 4 };
  const h = at(hx, hy), A = fromCenter ? c : at(-hx, -hy);
  // the box's width and height as vectors, and the directions along them
  const U = { x: (q0[1].x - q0[0].x + q0[2].x - q0[3].x) / 2, y: (q0[1].y - q0[0].y + q0[2].y - q0[3].y) / 2 };
  const V = { x: (q0[3].x - q0[0].x + q0[2].x - q0[1].x) / 2, y: (q0[3].y - q0[0].y + q0[2].y - q0[1].y) / 2 };
  const lu = Math.hypot(U.x, U.y), lv = Math.hypot(V.x, V.y);
  const u = { x: U.x / (lu || 1), y: U.y / (lu || 1) }, v = { x: V.x / (lv || 1), y: V.y / (lv || 1) };
  const det = u.x * v.y - u.y * v.x;
  // (a box squeezed into a line has no two directions to scale along)
  if (Math.abs(det) < 1e-9) return q0.map(pt => ({ ...pt })) as Quad;
  /** a vector as so much along the width and so much along the height */
  const parts = (d: P) => ({ a: (d.x * v.y - d.y * v.x) / det, b: (u.x * d.y - u.y * d.x) / det });
  const H0 = parts({ x: h.x - A.x, y: h.y - A.y }), P0 = parts({ x: p.x - A.x, y: p.y - A.y });
  // How far the handle is from the point that stays, each way: the measure the pointer's way is taken by, so that the
  // handle goes where the pointer does. In a box pushed far out of shape a handle may lie next to that point (a corner
  // pushed in to the box's middle, with Alt): a pixel of the pointer's way would then scale the box many times over,
  // so where it is less than a quarter of what it is in a box of this size not distorted, that is taken in its place.
  const eu = (fromCenter ? 0.5 : 1) * lu, ev = (fromCenter ? 0.5 : 1) * lv;
  const Da = hx * H0.a >= eu / 4 ? H0.a : hx * eu, Db = hy * H0.b >= ev / 4 ? H0.b : hy * ev;
  let kx = 1, ky = 1;
  if (proportional) {
    let k: number;
    if (hx && hy) {
      let d = { x: h.x - A.x, y: h.y - A.y };
      const ideal = { x: u.x * hx * eu + v.x * hy * ev, y: u.y * hx * eu + v.y * hy * ev };
      if (Math.hypot(d.x, d.y) < Math.hypot(ideal.x, ideal.y) / 4) d = ideal;
      k = 1 + ((p.x - h.x) * d.x + (p.y - h.y) * d.y) / (d.x * d.x + d.y * d.y || 1);
    } else k = 1 + (hx ? (P0.a - H0.a) / Da : (P0.b - H0.b) / Db);
    kx = ky = k;
  } else {
    if (hx) kx = 1 + (P0.a - H0.a) / Da;
    if (hy) ky = 1 + (P0.b - H0.b) / Db;
  }
  if (Math.abs(kx) * lu < 1) kx = Math.sign(kx || 1) / lu;
  if (Math.abs(ky) * lv < 1) ky = Math.sign(ky || 1) / lv;
  return q0.map(pt => {
    const d = parts({ x: pt.x - A.x, y: pt.y - A.y });
    return { x: A.x + u.x * d.a * kx + v.x * d.b * ky, y: A.y + u.y * d.a * kx + v.y * d.b * ky };
  }) as Quad;
}

/** The part of a convex polygon where `f` (a linear function of the point) is not negative. */
function clipBy(poly: P[], f: (p: P) => number): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
  }
  return out;
}

/**
 * Where a convex polygon lands under a homography: its outline there, as far as it can land. What lies beyond the
 * line where the perspective turns over (on the other side of it than `ref`, a point that does land) is cut away,
 * and with `reach` so is what would land outside that rectangle. Both are cut from the polygon before it is taken
 * across, along straight lines there, so nothing near that line is taken across and back from far away (towards the
 * line points land ever farther off, the near end of a picture in strong perspective among them: that end is kept
 * whole as long as it lands within `reach`). Empty when nothing lands.
 */
export function landingOutline(poly: P[], h: H, ref: P, reach: { x: number; y: number; w: number; h: number } | null): P[] {
  const w = (p: P) => h[6] * p.x + h[7] * p.y + 1, X = (p: P) => h[0] * p.x + h[1] * p.y + h[2], Y = (p: P) => h[3] * p.x + h[4] * p.y + h[5];
  const wr = w(ref), s = Math.sign(wr) || 1;
  let c = clipBy(poly, p => s * w(p) - Math.abs(wr) * 1e-9);
  if (reach) {
    const x1 = reach.x + reach.w, y1 = reach.y + reach.h;
    // (x' = X / w is at least reach.x where X − reach.x · w is not negative, on the side where w is positive)
    for (const f of [(p: P) => s * (X(p) - reach.x * w(p)), (p: P) => s * (x1 * w(p) - X(p)), (p: P) => s * (Y(p) - reach.y * w(p)), (p: P) => s * (y1 * w(p) - Y(p))]) c = clipBy(c, f);
  }
  return c.map(p => { const k = w(p); return { x: X(p) / k, y: Y(p) / k }; });
}

/**
 * Does all of the polygon land under a homography: is every corner on the same side of the line where the perspective
 * turns over as `ref` (a point that does land)? Then its outline there is the corners taken across, and nothing of it
 * is cut away (see landingOutline).
 */
export function landsWhole(poly: P[], h: H, ref: P): boolean {
  const w = (p: P) => h[6] * p.x + h[7] * p.y + 1, wr = w(ref), s = Math.sign(wr) || 1;
  return poly.every(p => s * w(p) > Math.abs(wr) * 1e-9);
}

/**
 * Is the box crossed: does a side of it cross the side opposite it (a corner dragged past the far side, the outline a
 * bow)? A box pushed in at a corner is not: its sides meet only at its corners.
 */
export function crossedQuad(q: Quad): boolean {
  /** which side of the line through a and b point p is on (0: on it) */
  const side = (a: P, b: P, p: P) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
  const cross = (a: P, b: P, c: P, d: P) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  return cross(q[0], q[1], q[2], q[3]) || cross(q[1], q[2], q[3], q[0]);
}

/**
 * Can a box of this shape be applied: is `h`, worked out to take the rectangle's corners `src` to the box's corners
 * `quad`, a transform that does so, and `inv` one that takes them back? Not when two of the box's corners are in one
 * place or it is squeezed into a line (no transform takes a side to a point), where the numbers come out endless or
 * wrong; nor when the box is crossed (crossedQuad): its two halves are the picture seen from the front and from behind,
 * across the line where the perspective turns over, and what is applied would be one of them cut off at that line (an
 * empty layer, when the part that stays lands nowhere near the box). When the diagonals run side by side the middle of
 * the picture lands nowhere at all.
 */
export function shapeApplies(src: Quad, quad: Quad, h: H, inv: H): boolean {
  if (![...h, ...inv].every(Number.isFinite) || crossedQuad(quad)) return false;
  const w = (p: P) => h[6] * p.x + h[7] * p.y + 1;
  const c = { x: (src[0].x + src[2].x) / 2, y: (src[0].y + src[2].y) / 2 };
  if (!(Math.abs(w(c)) > 1e-6 * Math.max(...src.map(p => Math.abs(w(p)))))) return false;
  const size = Math.max(1, ...quad.map(p => Math.abs(p.x - quad[0].x) + Math.abs(p.y - quad[0].y)));
  const at = (m: H, p: P) => { const k = m[6] * p.x + m[7] * p.y + 1; return { x: (m[0] * p.x + m[1] * p.y + m[2]) / k, y: (m[3] * p.x + m[4] * p.y + m[5]) / k }; };
  const close = (a: P, b: P, tol: number) => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
  return src.every((p, i) => close(at(h, p), quad[i], 1e-3 * size) && close(at(inv, quad[i]), p, 1e-3 * Math.max(1, Math.abs(src[2].x - src[0].x) + Math.abs(src[2].y - src[0].y))));
}

/**
 * A box's perspective changed by its corner `i` dragged by (dx, dy): the corner moves along the one of its two sides
 * the drag goes along more, and the corner at that side's other end moves as far the opposite way, so the side grows
 * or shrinks about its middle and the box narrows towards it or away from it.
 */
export function perspectiveQuad(q0: Quad, i: number, dx: number, dy: number): Quad {
  const q = q0.map(p => ({ ...p })) as Quad;
  const sides = [(i + 1) % 4, (i + 3) % 4].map(n => {
    const ux = q0[i].x - q0[n].x, uy = q0[i].y - q0[n].y, len = Math.hypot(ux, uy);
    return len ? { n, ux: ux / len, uy: uy / len, along: (dx * ux + dy * uy) / len } : { n, ux: 0, uy: 0, along: 0 };
  });
  const s = Math.abs(sides[0].along) >= Math.abs(sides[1].along) ? sides[0] : sides[1];
  q[i] = { x: q0[i].x + s.ux * s.along, y: q0[i].y + s.uy * s.along };
  q[s.n] = { x: q0[s.n].x - s.ux * s.along, y: q0[s.n].y - s.uy * s.along };
  return q;
}

/**
 * A box flipped in place: its outline stays and the picture in it is mirrored, left to right ('h', along the box's
 * own width) or top to bottom ('v').
 */
export function flipQuad(q: Quad, axis: 'h' | 'v'): Quad {
  return axis === 'h' ? [q[1], q[0], q[3], q[2]] : [q[3], q[2], q[1], q[0]];
}
