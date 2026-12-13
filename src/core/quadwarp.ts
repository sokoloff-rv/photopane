import { rectQuad, type P, type Quad } from './geom';
import type { Rect } from './util';

/**
 * A rectangle bent into a triangle, a folded box or a box close to folding. Its sides stay straight.
 * Plain perspective has a pole as soon as a side closes: it sends the two halves of a crossed box
 * OUTSIDE the box. Use the four projected corners with positive weights instead. For an ordinary
 * perspective these are the four homogeneous denominators (the areas of the opposite triangles).
 * Keeping their magnitudes when a side reverses brings both wings back inside the outline.
 */
export interface QuadWarp {
  /** A convex frame also carries masks and selections that extend beyond its edges. */
  margins?: Margins;
  /** Boundaries between pieces, followed by preview tiles. */
  seams: ((t: number) => P)[];
  /** Edges of a source rectangle split wherever they cross the inside diagonal. */
  outline(rect: Rect): P[];
  /** A point of the original rectangle, in document pixels, taken to the new box. */
  forward(x: number, y: number): P;
  /** Destination to source, and its derivative: x, y, dx/dX, dy/dX, dx/dY, dy/dY. False outside the box. */
  inverse(x: number, y: number, out: Float64Array): boolean;
}

const area = (a: P, b: P, c: P) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** A crossed box can have zero signed area and still have two full wings. */
export function hasSurface(q: Quad): boolean {
  if (!q.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  const apart = (a: P, b: P) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) > 1e-8;
  return apart(q[0], q[2]) && apart(q[1], q[3]) && q.some((p, i) => Math.abs(area(p, q[(i + 1) % 4], q[(i + 2) % 4])) > 1e-8);
}

interface Margins { box: Rect; top: number; bottom: number; left: number; right: number }

/** On each edge, the plane and the bounded patch describe the same segment, but traverse
 * it at different rates. A parameter t on the plane corresponds to k*t/(1-t+k*t) on
 * the patch. Carry that change of coordinates along the entire adjoining margin.
 * Both endpoints are fixed, so the four regions beyond two edges need no adjustment. */
function edgeParam(t: number, k: number) {
  return t * k / (1 - t + t * k);
}

/** Enclose the source rectangle on the original plane before projecting it. The inverse
 * parameter change along an edge uses 1/k and is monotone, so only endpoints matter. */
export function marginBounds(m: Margins, r: Rect): Rect {
  const b = m.box;
  let x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  const adjust = (x: number, origin: number, length: number, k: number) => {
    const t = (x - origin) / length;
    return t > 0 && t < 1 ? origin + length * edgeParam(t, 1 / k) : x;
  };
  for (const k of [r.y < b.y && m.top, r.y + r.h > b.y + b.h && m.bottom]) if (k) {
    x0 = Math.min(x0, adjust(r.x, b.x, b.w, k));
    x1 = Math.max(x1, adjust(r.x + r.w, b.x, b.w, k));
  }
  for (const k of [r.x < b.x && m.left, r.x + r.w > b.x + b.w && m.right]) if (k) {
    y0 = Math.min(y0, adjust(r.y, b.y, b.h, k));
    y1 = Math.max(y1, adjust(r.y + r.h, b.y, b.h, k));
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Inside the frame the mask uses the picture's mapping. Beyond it keep the plane
 * up to its horizon and match the texture coordinates at the shared edge. */
export function withMargins(fold: QuadWarp, inv: number[], near: P): QuadWarp {
  const m = fold.margins;
  if (!m) return fold;
  const box = m.box;
  const [a, b, c, d, e, f, g, h] = inv, sign = Math.sign(g * near.x + h * near.y + 1);
  return { ...fold, inverse(x, y, out) {
    if (fold.inverse(x, y, out)) return true;
    const w = g * x + h * y + 1;
    if (!(sign * w > 0)) return false;
    const u = (a * x + b * y + c) / w, v = (d * x + e * y + f) / w;
    out[0] = u; out[1] = v;
    out[2] = (a - u * g) / w; out[3] = (d - v * g) / w;
    out[4] = (b - u * h) / w; out[5] = (e - v * h) / w;
    const tx = (u - box.x) / box.w, ty = (v - box.y) / box.h;
    const axis = tx > 0 && tx < 1 ? 0 : ty > 0 && ty < 1 ? 1 : -1;
    if (axis >= 0) {
      const t = axis ? ty : tx, k = axis ? (tx <= 0 ? m.left : m.right) : (ty <= 0 ? m.top : m.bottom);
      const scale = k / (1 - t + t * k) ** 2;
      out[axis] = axis ? box.y + box.h * edgeParam(t, k) : box.x + box.w * edgeParam(t, k);
      out[axis + 2] *= scale;
      out[axis + 4] *= scale;
    }
    return true;
  } };
}

/** Null means the usual, single projective transform is well conditioned. */
export function quadWarp(box: Rect, q: Quad): QuadWarp | null {
  const turns = q.map((_, i) => area(q[(i + 1) % 4], q[(i + 2) % 4], q[(i + 3) % 4]));
  const largest = Math.max(...turns.map(Math.abs));
  // Limit the compression of the texture, never the position of a corner. Even at a point
  // the last strip of the picture still fits in the remaining triangle.
  const floor = largest ? largest / 10 : 1;
  if (largest && (turns.every(a => a >= floor) || turns.every(a => a <= -floor))) return null;
  const weights = turns.map(a => Math.max(Math.abs(a), floor));
  // At a corner crossing the opposite edge, one wing closes down to an inside diagonal.
  // Interpolate its two halves continuously. A pair of equally foreshortened corners
  // (a side closing in Perspective) stays a single smooth patch, even at zero length.
  const tiny = largest * 1e-12;
  const pos = turns.filter(a => a > tiny).length, neg = turns.filter(a => a < -tiny).length;
  const inward = turns.findIndex(a => Math.abs(a) > tiny && (a > 0 ? pos : neg) === 1);
  const sizes = turns.map(a => Math.abs(a) > tiny ? Math.abs(a) : 0);
  const [lo, hi] = [...sizes].sort((a, b) => a - b);
  const crossed = pos === 2 && neg === 2;
  const diagonal = inward >= 0 ? inward % 2 : (sizes.indexOf(lo) + (crossed ? 1 : 0)) % 2;
  // A concave corner needs the full diagonal bend at its edges. Fading the whole
  // bend at once would fold part of the texture outside even an uncrossed outline.
  // As a side closes, narrow the two edge pieces instead. Their contribution goes
  // to zero regardless of the direction from which the corners approach.
  const high = Math.min(floor, hi);
  const split = inward >= 0 ? 1 : high - lo > tiny ? (high - lo) / Math.min(floor, hi + lo) : 0;
  // The two small weights are opposite the closing side. In unit-square coordinates
  // the distance towards that side is one of u, 1-u, v, 1-v.
  const smallPair = (i: number, j: number) => sizes[i] < floor && sizes[j] < floor;
  const alongU = smallPair(0, 3) ? 1 : smallPair(1, 2) ? -1 : 0;
  const alongV = smallPair(0, 1) ? 1 : smallPair(2, 3) ? -1 : 0;
  const limit = alongU || alongV ? hi / floor : 1;
  const offset = alongU < 0 || alongV < 0 ? 1 : 0;
  const ramp = (u: number, v: number) => limit === 1 ? 1 : limit * (offset + alongU * u + alongV * v);
  const sign = diagonal ? -1 : 1;
  const gap = (u: number, v: number) => {
    const s = diagonal ? 1 - v : v;
    return Math.min(u, s) - u * s;
  };
  const [a, b, c, d] = q, [wa, wb, wc, wd] = weights;
  const forward = (x: number, y: number) => {
    const u = (x - box.x) / box.w, v = (y - box.y) / box.h;
    const uv = u * v + sign * split * Math.min(gap(u, v), ramp(u, v));
    const A = wa * (1 - u - v + uv), B = wb * (u - uv), C = wc * uv, D = wd * (v - uv), sum = A + B + C + D;
    return { x: (A * a.x + B * b.x + C * c.x + D * d.x) / sum, y: (A * a.y + B * b.y + C * c.y + D * d.y) / sum };
  };
  const [ra, rb, rc, rd] = sizes.map((w, i) => w / weights[i]);
  const margins = pos === 4 || neg === 4
    ? { box, top: rb / ra, bottom: rc / rd, left: rd / ra, right: rc / rb }
    : undefined;
  const outline = (r: Rect) => {
    const corners = rectQuad(r), poly: P[] = [];
    // On a horizontal or vertical source edge each pair of pieces can meet at most once.
    const cuts = (p: P) => {
      const u = (p.x - box.x) / box.w, v = (p.y - box.y) / box.h, s = diagonal ? 1 - v : v;
      if (limit === 1) return [u - s];
      const cutoff = u * s + ramp(u, v);
      return [u - s, u - cutoff, s - cutoff];
    };
    for (let i = 0; i < 4; i++) {
      const a = corners[i], b = corners[(i + 1) % 4];
      poly.push(forward(a.x, a.y));
      if (split) {
        const fa = cuts(a), fb = cuts(b);
        for (let j = 0; j < fa.length; j++) if (fa[j] * fb[j] < 0) {
          const t = fa[j] / (fa[j] - fb[j]);
          poly.push(forward(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)));
        }
      }
    }
    return poly;
  };
  // In homogeneous coordinates relative to (x,y), a point of the patch satisfies
  //   O + U*u + V*v + T*u*v = 0.
  // Each piece has its own linear terms. Eliminating v by taking a cross product
  // gives a quadratic in u (linear for a triangular half).
  const parts = split ? (limit < 1 ? 3 : 2) : 1;
  // Residuals below are in destination pixels multiplied by a homogeneous weight.
  const tolerance = largest * 1e-7;
  const inverse = (x: number, y: number, out: Float64Array) => {
    const ax = wa * (a.x - x), ay = wa * (a.y - y), bx = wb * (b.x - x), by = wb * (b.y - y);
    const cx = wc * (c.x - x), cy = wc * (c.y - y), dx = wd * (d.x - x), dy = wd * (d.y - y);
    const ex = ax - bx + cx - dx, ey = ay - by + cy - dy;
    let found = false;
    for (let part = 0; part < parts; part++) {
      // min(u,v) switches at u = v, max(0,u+v-1) at u = 1-v.
      // The third piece caps the bend inside the box by a linear ramp.
      const factor = part === 2 ? 1 : 1 - split, k = sign * split * limit;
      const tx = factor * ex, ty = factor * ey;
      const m = part === 2 ? k * alongU : (diagonal ? part : 1 - part) * split;
      const n = part === 2 ? k * alongV : part * split;
      const l = part === 2 ? k * offset : diagonal ? -n : 0;
      const ox = ax + l * ex, oy = ay + l * ey;
      const px = bx - ax + m * ex, py = by - ay + m * ey;
      const qx = dx - ax + n * ex, qy = dy - ay + n * ey;
      const A = px * ty - py * tx, B = ox * ty - oy * tx + px * qy - py * qx, C = ox * qy - oy * qx;
      const disc = B * B - 4 * A * C;
      if (disc < 0) continue;
      const root = -0.5 * (B + (B < 0 ? -1 : 1) * Math.sqrt(disc));
      for (let i = 0; i < (A ? 2 : 1); i++) {
        const u = i ? root / A : C / root;
        if (!(u >= -1e-10 && u <= 1 + 1e-10)) continue;
        const vx = qx + u * tx, vy = qy + u * ty;
        const rx = ox + u * px, ry = oy + u * py, useX = Math.abs(vx) > Math.abs(vy);
        const v = useX ? -rx / vx : -ry / vy;
        if (!(v >= -1e-10 && v <= 1 + 1e-10)) continue;
        // At a fold a whole source line can land on one point. Its u is a root of
        // the cross product even away from that point. Check the unused equation
        // before counting it, or roundoff can cancel the true root of either wing.
        if (Math.abs(useX ? ry + v * vy : rx + v * vx) > tolerance) continue;
        if (split) {
          const region = limit < 1 && gap(u, v) > ramp(u, v) + 1e-10 ? 2 : +(u > (diagonal ? 1 - v : v) + 1e-10);
          if (region !== part) continue;
        }
        const ux = px + v * tx, uy = py + v * ty;
        const det = ux * vy - uy * vx;
        if (!det) continue;
        // An even number of sheets here means the point is outside the outline.
        found = !found;
        if (!found) continue;
        const uv = factor * u * v + l + m * u + n * v;
        const scale = (wa + (wb - wa) * u + (wd - wa) * v + (wa - wb + wc - wd) * uv) / det;
        out[0] = box.x + u * box.w; out[1] = box.y + v * box.h;
        out[2] = vy * scale * box.w; out[3] = -uy * scale * box.h;
        out[4] = -vx * scale * box.w; out[5] = ux * scale * box.h;
      }
    }
    return found;
  };
  const seams: QuadWarp['seams'] = [];
  if (split) {
    // Use coordinates (s,t) with the closing side at s=1 and the diagonal at s=t.
    // The middle piece ends where min(s,t)-s*t = limit*s.
    const at = (s: number, t: number) => {
      const u = alongV ? t : s, v = alongV ? s : t;
      const flipU = alongV && diagonal ? !offset : !!offset;
      const flipV = !!flipU !== !!diagonal;
      return forward(box.x + box.w * (flipU ? 1 - u : u), box.y + box.h * (flipV ? 1 - v : v));
    };
    const end = 1 - limit;
    seams.push(t => at(end + limit * t, end + limit * t));
    if (end > 0) {
      seams.push(t => at(end * t, end));
      seams.push(t => at(end * t / (end * t + limit), end * t));
    }
  }
  return { margins, seams, forward, outline, inverse };
}
