import { rectQuad, type P, type Quad, type H } from '../core/geom';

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

/** The pivot stays finite and between the four corners even when they cross. */
export function quadCenter(q: Quad): P {
  return { x: (q[0].x + q[1].x + q[2].x + q[3].x) / 4, y: (q[0].y + q[1].y + q[2].y + q[3].y) / 4 };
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
  // In a crossed box opposite sides can cancel exactly, even though both wings have ample width and height.
  // Scale the outline around the two wings and put the corners back in their original order.
  const crossed = crossedSides(q0);
  if (crossed !== -1) {
    const a = crossed + 1, b = crossed + 2;
    const outline: Quad = [...q0];
    [outline[a], outline[b]] = [outline[b], outline[a]];
    if (hx && hy) {
      if (crossed === 0 && hx === 1) hy *= -1;
      if (crossed === 1 && hy === 1) hx *= -1;
    } else if (crossed === 0 ? hy : hx) {
      // A handle on a crossing is partway inside the outline. Start from the pointer's displacement.
      const swapped = (crossed === 0 ? hy < 0 : hx > 0) ? a : b;
      p = { x: p.x + (outline[swapped].x - q0[swapped].x) / 2, y: p.y + (outline[swapped].y - q0[swapped].y) / 2 };
    }
    const q = scaleOutline(outline, hx, hy, p, proportional, fromCenter);
    [q[a], q[b]] = [q[b], q[a]];
    return q;
  }
  return scaleOutline(q0, hx, hy, p, proportional, fromCenter);
}

function scaleOutline(q0: Quad, hx: number, hy: number, p: P, proportional: boolean, fromCenter: boolean): Quad {
  const mid = (a: P, b: P) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  // the handles as they are drawn: corners, and the middles of the sides between them
  const pts = [q0[0], mid(q0[0], q0[1]), q0[1], mid(q0[1], q0[2]), q0[2], mid(q0[2], q0[3]), q0[3], mid(q0[3], q0[0])];
  const at = (x: number, y: number) => pts[[[0, 1, 2], [7, -1, 3], [6, 5, 4]][y + 1][x + 1]];
  const h = at(hx, hy), A = fromCenter ? quadCenter(q0) : at(-hx, -hy);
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

/** Which pair of opposite sides crosses: top and bottom (0), left and right (1), or neither (−1). */
function crossedSides(q: Quad): -1 | 0 | 1 {
  /** which side of the line through a and b point p is on (0: on it) */
  const side = (a: P, b: P, p: P) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
  const cross = (a: P, b: P, c: P, d: P) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  return cross(q[0], q[1], q[2], q[3]) ? 0 : cross(q[1], q[2], q[3], q[0]) ? 1 : -1;
}

export function crossedQuad(q: Quad): boolean { return crossedSides(q) !== -1; }

/**
 * Is the frame a four-cornered shape a picture can be straightened from: convex, all four corners turning the same
 * way (clockwise or not). Not when three of its corners are in a line or two in one place (the frame squeezed into a
 * triangle or a line), nor when it is crossed or caved in at a corner: no straightening takes a rectangle to such a
 * frame, and what would be applied is a picture sampled from a line or from outside the frame.
 */
export function convexQuad(q: Quad): boolean {
  let turn = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
    const cross = ux * vy - uy * vx;
    // Allow shallow angles even at high zoom. Only treat the sides as collinear within numerical tolerance.
    if (!(Math.abs(cross) > 1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy))) return false;
    if (turn && Math.sign(cross) !== turn) return false;
    turn = Math.sign(cross);
  }
  return true;
}

/**
 * A corner of Perspective Crop follows the pointer up to the nearest place the frame stays convex. The two
 * stationary sides and the diagonal between the neighbouring corners each bound a half-plane the corner must
 * stay in. Keep a screen pixel clear of each line (or the existing gap, if smaller) so the frame can still be
 * straightened and the handles picked up. Projecting onto this region lets the handle slide along the boundary,
 * independently of how often the pointer reports its position.
 */
export function cropCorner(q: Quad, i: number, p: P, pixel: number): P {
  if (!convexQuad(q)) return p; // let a malformed frame be repaired
  const a = q[(i + 1) % 4], b = q[(i + 2) % 4], c = q[(i + 3) % 4];
  const side = (u: P, v: P) => {
    const x = v.x - u.x, y = v.y - u.y;
    const cross = (r: P) => x * (r.y - u.y) - y * (r.x - u.x);
    const start = cross(q[i]), limit = Math.min(Math.abs(start), pixel * Math.hypot(x, y));
    return (r: P) => Math.sign(start) * cross(r) - limit;
  };
  const bounds = [side(a, b), side(b, c), side(a, c)];
  if (bounds.every(f => f(p) >= 0)) return p;
  // Nothing farther from the pointer than the starting corner can be the closest point.
  let best = q[i], dist = Math.hypot(best.x - p.x, best.y - p.y);
  const box = rectQuad({ x: p.x - dist, y: p.y - dist, w: 2 * dist, h: 2 * dist });
  const poly = bounds.reduce<P[]>((r, f) => clipBy(r, f), box);
  for (let j = 0; j < poly.length; j++) {
    const u = poly[j], v = poly[(j + 1) % poly.length], x = v.x - u.x, y = v.y - u.y;
    const t = Math.max(0, Math.min(1, ((p.x - u.x) * x + (p.y - u.y) * y) / (x * x + y * y || 1)));
    const r = { x: u.x + x * t, y: u.y + y * t }, d = Math.hypot(r.x - p.x, r.y - p.y);
    if (d < dist) { best = r; dist = d; }
  }
  return best;
}

/**
 * Check a single homography. Its two directions must take the four corners there and back, and the middle
 * must land at a finite point. Folded boxes and triangles use a separate mapping (quadWarp).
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

/** Project a drag onto a side. A side pinched to a point can be opened again along the one across from it. */
function alongSide(q: Quad, i: number, j: number, dx: number, dy: number): P {
  let x = q[i].x - q[j].x, y = q[i].y - q[j].y;
  if (Math.hypot(x, y) < 1e-9) {
    x = q[(i + 2) % 4].x - q[(j + 2) % 4].x;
    y = q[(i + 2) % 4].y - q[(j + 2) % 4].y;
  }
  const k = (x * dx + y * dy) / (x * x + y * y || 1);
  return { x: x * k, y: y * k };
}

/** The neighbour of corner i on the side most nearly parallel to the drag. */
export function perspectiveSide(q: Quad, i: number, dx: number, dy: number): number {
  const a = (i + 1) % 4, b = (i + 3) % 4;
  const u = alongSide(q, i, a, dx, dy), v = alongSide(q, i, b, dx, dy);
  return Math.hypot(u.x, u.y) >= Math.hypot(v.x, v.y) ? a : b;
}

/** The two corners slide opposite ways about their midpoint, passing through it if the drag goes that far. */
export function perspectiveQuad(q: Quad, i: number, dx: number, dy: number, j = perspectiveSide(q, i, dx, dy)): Quad {
  const d = alongSide(q, i, j, dx, dy);
  return q.map((p, k) => k === i ? { x: p.x + d.x, y: p.y + d.y } : k === j ? { x: p.x - d.x, y: p.y - d.y } : p) as Quad;
}

/** Move one corner or both ends of a side. Shift skews along the side, Alt moves the opposite handle in reverse. */
export function distortQuad(q: Quad, handle: number, dx: number, dy: number, shift: boolean, alt: boolean): Quad {
  const i = Math.floor(handle / 2), side = handle % 2;
  const d = side && shift ? alongSide(q, i, (i + 1) % 4, dx, dy) : { x: dx, y: dy };
  return q.map((p, k) => {
    const step = (k - i + 4) % 4;
    const f = step <= side ? 1 : alt && step >= 2 && step <= 2 + side ? -1 : 0;
    return { x: p.x + f * d.x, y: p.y + f * d.y };
  }) as Quad;
}

/**
 * A box flipped in place: its outline stays and the picture in it is mirrored, left to right ('h', along the box's
 * own width) or top to bottom ('v').
 */
export function flipQuad(q: Quad, axis: 'h' | 'v'): Quad {
  return axis === 'h' ? [q[1], q[0], q[3], q[2]] : [q[3], q[2], q[1], q[0]];
}
