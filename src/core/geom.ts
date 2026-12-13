import { createCanvas, ctx2d, Rect } from './util';
import type { QuadWarp } from './quadwarp';

export interface P { x: number; y: number }
export type Quad = [P, P, P, P]; // TL, TR, BR, BL

/** 3x3 homography as 8 coefficients (h8 = 1). */
export type H = number[];

/** Homography mapping src[i] -> dst[i]. */
export function homography(src: P[], dst: P[]): H {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return solve(A, b);
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  for (let i = 0; i < n; i++) A[i].push(b[i]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const div = A[c][c] || 1e-12;
    for (let k = c; k <= n; k++) A[c][k] /= div;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c];
      if (f) for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map(row => row[n]);
}

export function applyH(h: H, x: number, y: number): P {
  const w = h[6] * x + h[7] * y + 1;
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

export function rectQuad(r: Rect): Quad {
  return [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
}

export function quadBounds(q: P[]): Rect {
  const x0 = Math.floor(Math.min(...q.map(p => p.x))), y0 = Math.floor(Math.min(...q.map(p => p.y)));
  const x1 = Math.ceil(Math.max(...q.map(p => p.x))), y1 = Math.ceil(Math.max(...q.map(p => p.y)));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

export function pointInPoly(p: P, q: P[]): boolean {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i], b = q[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Is the quad a parallelogram (affine image of a rectangle)? */
export function isParallelogram(q: Quad, eps = 0.01): boolean {
  return Math.abs(q[0].x + q[2].x - q[1].x - q[3].x) < eps && Math.abs(q[0].y + q[2].y - q[1].y - q[3].y) < eps;
}

/**
 * At most this many samples along the long side of a pixel of a warp's result where the warp shrinks the picture, and
 * WARP_SAMPLES_MINOR across it (see warp). Beyond that, a reduced copy of the source is sampled, reduced along each of
 * its axes as far as the pixel's footprint allows: a strong squeeze along one axis keeps the detail along the other.
 * (A footprint turned between the axes and many times longer than wide, more than 32 times, is blurred somewhat
 * across)
 */
export const WARP_SAMPLES = 64;
export const WARP_SAMPLES_MINOR = 2;

/**
 * A picture's reduced copies: copy (Lx, Ly) has pixels 2^Lx source pixels wide and 2^Ly high (averaged, premultiplied),
 * on a grid fixed in the document, not to the picture's own canvas (`ax`, `ay`: the whole document pixel the canvas
 * starts at), so that a canvas reaching beyond its pixels gives the same copies as one trimmed to them: what lies
 * beyond a canvas counts as transparent. Only the copies asked for are made (each from the smallest one made before
 * that it can be made of, else from the picture), kept with the pixels (pixels given to warp are a picture read once,
 * not changed after).
 */
interface Level { d: Float32Array; w: number; h: number; ox: number; oy: number; lx: number; ly: number }
const levelsOf = new WeakMap<Uint8ClampedArray, { ax: number; ay: number; ls: Map<number, Level> }>();
/** The largest reduction asked for: pixels 2^24 wide, more than any picture (a footprint reaching to infinity, by the line where the perspective turns over). */
const TOP_LEVEL = 24;
function level(sd: Uint8ClampedArray, sw: number, sh: number, ax: number, ay: number, Lx: number, Ly: number): Level {
  let c = levelsOf.get(sd);
  if (!c || c.ax !== ax || c.ay !== ay) levelsOf.set(sd, c = { ax, ay, ls: new Map() });
  const key = Lx * 32 + Ly, had = c.ls.get(key);
  if (had) return had;
  let base: Level | null = null;
  for (const l of c.ls.values()) if (l.lx <= Lx && l.ly <= Ly && (!base || l.w * l.h < base.w * base.h)) base = l;
  const bw = base ? base.w : sw, bh = base ? base.h : sh, bx = base ? base.ox : ax, by = base ? base.oy : ay;
  const fx = 2 ** (Lx - (base ? base.lx : 0)), fy = 2 ** (Ly - (base ? base.ly : 0)), n = fx * fy;
  // (the pixels X·fx … X·fx + fx − 1 of the copy it is made of, counted from the document's origin, make pixel X)
  const ox = Math.floor(bx / fx), oy = Math.floor(by / fy);
  const w = Math.floor((bx + bw - 1) / fx) - ox + 1, h = Math.floor((by + bh - 1) / fy) - oy + 1;
  const d = new Float32Array(w * h * 4), dx = ox * fx - bx, dy = oy * fy - by;
  const e = base?.d;
  // (row by row through what it is made of, each pixel added to the one it falls in: one pass, in order)
  for (let yy = 0; yy < bh; yy++) {
    const row = Math.floor((yy - dy) / fy) * w * 4;
    let o = row + Math.floor(-dx / fx) * 4, k = -dx - Math.floor(-dx / fx) * fx, p = yy * bw * 4;
    for (let xx = 0; xx < bw; xx++, p += 4) {
      if (e) { d[o] += e[p]; d[o + 1] += e[p + 1]; d[o + 2] += e[p + 2]; d[o + 3] += e[p + 3]; }
      else { const A = sd[p + 3]; d[o] += sd[p] * A; d[o + 1] += sd[p + 1] * A; d[o + 2] += sd[p + 2] * A; d[o + 3] += A; }
      if (++k === fx) { k = 0; o += 4; }
    }
  }
  for (let i = 0; i < d.length; i++) d[i] /= n;
  const lv = { d, w, h, ox, oy, lx: Lx, ly: Ly };
  c.ls.set(key, lv);
  return lv;
}

/**
 * The footprint in the source of a pixel of a warp's result, from its sides taken back there (the Jacobian's columns
 * (ux, vx), (uy, vy)), as an ellipse; into `f`: its axes s1 ≥ s2 (how many source pixels the pixel takes in along its
 * long and its short side, whatever the turn), the long one's direction (ex, ey), and the reduced copy to sample (Lx,
 * Ly, see level).
 */
function ellipse(ux: number, vx: number, uy: number, vy: number, f: Float64Array) {
  // (J's singular values, and the long axis's direction: an eigenvector of J Jᵀ)
  const p = ux * ux + uy * uy, q = ux * vx + uy * vy, rr = vx * vx + vy * vy;
  const disc = Math.sqrt((p - rr) * (p - rr) + 4 * q * q);
  const l1 = (p + rr + disc) / 2, l2 = Math.max(0, (p + rr - disc) / 2), s1 = Math.sqrt(l1), s2 = Math.sqrt(l2);
  let ex = 1, ey = 0;
  if (Math.abs(q) > 1e-12 * l1) { ex = l1 - rr; ey = q; const n = Math.hypot(ex, ey); ex /= n; ey /= n; } else if (rr > p) { ex = 0; ey = 1; }
  // the reduced copy whose pixels make the samples few enough (Lx = Ly = 0: the source itself). Along each axis its
  // pixels are as large as half the short axis (WARP_SAMPLES_MINOR samples across the ellipse), or larger where the
  // long axis would take more than WARP_SAMPLES samples otherwise, by as much as the long axis runs along that axis: a
  // squeeze along x only reduces x. (Beyond the largest reduction, still more of its one pixel: a footprint reaching to
  // infinity, by the line where the perspective turns over)
  let Lx = Math.max(0, Math.ceil(Math.log2(Math.max(s1 * Math.abs(ex) / WARP_SAMPLES, s2 / WARP_SAMPLES_MINOR))));
  let Ly = Math.max(0, Math.ceil(Math.log2(Math.max(s1 * Math.abs(ey) / WARP_SAMPLES, s2 / WARP_SAMPLES_MINOR))));
  if (!(Lx <= TOP_LEVEL)) Lx = TOP_LEVEL;
  if (!(Ly <= TOP_LEVEL)) Ly = TOP_LEVEL;
  f[0] = s1; f[1] = s2; f[2] = ex; f[3] = ey; f[4] = Lx; f[5] = Ly;
}

/**
 * Projective warp. `src` lives at (sx, sy) in document space; `inv` maps document destination
 * points to document source points. Returns a canvas covering `dst` (document rect).
 * Bilinear sampling with premultiplied alpha. Where the warp shrinks the picture, so that a pixel of the result takes
 * in more than one and a half pixels of the source along one of its sides (counted at the result's own size: a
 * preview made at a reduced size shrinks it more), the pixel is the average of several samples spread over it, no
 * more than a source pixel apart, so that every source pixel it takes in counts: a single sample fell between thin
 * details there (a line 1 px wide, squeezed tenfold by a strong perspective, was gone after Enter). Where that would
 * take more samples than WARP_SAMPLES and WARP_SAMPLES_MINOR, they are taken from a reduced copy of the source (see
 * level), no more than one of its pixels apart. Where the picture keeps its size, grows or shrinks less than that,
 * one sample, exactly as before. `quick`: one sample everywhere (a preview while a handle is dragged: as fast as it
 * was, and drawn as Enter makes it once the handle is let go).
 */
export function warp(src: HTMLCanvasElement | ImageData, sx: number, sy: number, inv: H | QuadWarp, dst: Rect, k = 1, near?: P, quick = false): HTMLCanvasElement {
  const sw = src.width, shh = src.height;
  const map = Array.isArray(inv) ? null : inv.inverse, uv = new Float64Array(6);
  const h = Array.isArray(inv) ? inv : [];
  // (`near`: a destination point the picture does reach. Destination points on the other side of the line where the
  // perspective turns over are left empty: taken back, they would land on the source again, mirrored)
  const side = !map && near ? Math.sign(h[6] * near.x + h[7] * near.y + 1) : 0;
  // (pixels already read may be given; `k` < 1: the result that much smaller, a preview)
  const sd = src instanceof ImageData ? src.data : ctx2d(src).getImageData(0, 0, sw, shh).data;
  const ow = Math.max(1, Math.round(dst.w * k)), oh = Math.max(1, Math.round(dst.h * k));
  const out = createCanvas(ow, oh);
  const og = ctx2d(out);
  const img = og.createImageData(ow, oh);
  const od = img.data;
  // (the copies' grid is fixed in the document, see level: the canvas's first pixel, as a whole document pixel)
  const ax = Math.round(sx), ay = Math.round(sy);
  const [h0, h1, h2, h3, h4, h5, h6 = 0, h7 = 0] = h;
  const f = new Float64Array(12);
  let lastKey = -1, lastLv: Level | null = null;
  // (the reduced copies a few of the pixels take, made first and finest first, so that each coarser one is made of a
  // finer one rather than of the source again)
  if (!quick) {
    const want = new Set<number>();
    for (let j = 0; j < oh; j += 8) for (let i = 0; i < ow; i += 8) {
      const X = dst.x + (i + 0.5) / k, Y = dst.y + (j + 0.5) / k, w = h6 * X + h7 * Y + 1;
      if (side && w * side <= 0) continue;
      if (map && !map(X, Y, uv)) continue;
      const U = map ? uv[0] : (h0 * X + h1 * Y + h2) / w, V = map ? uv[1] : (h3 * X + h4 * Y + h5) / w, wk = 1 / (w * k);
      const ux = map ? uv[2] / k : (h0 - U * h6) * wk, vx = map ? uv[3] / k : (h3 - V * h6) * wk;
      const uy = map ? uv[4] / k : (h1 - U * h7) * wk, vy = map ? uv[5] / k : (h4 - V * h7) * wk;
      if (!(ux * ux + vx * vx > 2.25 + 1e-9 || uy * uy + vy * vy > 2.25 + 1e-9)) continue;
      const m = Math.abs(ux) + Math.abs(uy) + Math.abs(vx) + Math.abs(vy) + 1, cu = U - sx, cv = V - sy;
      if (cu + m < 0 || cv + m < 0 || cu - m > sw || cv - m > shh) continue;
      ellipse(ux, vx, uy, vy, f);
      if (f[4] + f[5] > 0) want.add(f[4] * 32 + f[5]);
    }
    for (const key of [...want].sort((p, q) => (Math.floor(p / 32) + p % 32) - (Math.floor(q / 32) + q % 32))) level(sd, sw, shh, ax, ay, Math.floor(key / 32), key % 32);
  }
  for (let j = 0; j < oh; j++) {
    const Y = dst.y + (j + 0.5) / k;
    for (let i = 0; i < ow; i++) {
      const X = dst.x + (i + 0.5) / k;
      const w = h6 * X + h7 * Y + 1;
      if (side && w * side <= 0) continue;
      if (map && !map(X, Y, uv)) continue;
      const U = map ? uv[0] : (h0 * X + h1 * Y + h2) / w, V = map ? uv[1] : (h3 * X + h4 * Y + h5) / w;
      // the pixel taken back to the source by the mapping's Jacobian J: its columns are where the pixel's sides go (for a
      // pixel of the result, 1 / k document pixels). Both no longer than 1.5 source pixels (it keeps its size, grows,
      // shrinks a little, or is only sheared), or quick: one sample
      let ux = 0, vx = 0, uy = 0, vy = 0, filtered = false;
      if (!quick) {
        const wk = 1 / (w * k);
        ux = map ? uv[2] / k : (h0 - U * h6) * wk; vx = map ? uv[3] / k : (h3 - V * h6) * wk;
        uy = map ? uv[4] / k : (h1 - U * h7) * wk; vy = map ? uv[5] / k : (h4 - V * h7) * wk;
        filtered = ux * ux + vx * vx > 2.25 + 1e-9 || uy * uy + vy * vy > 2.25 + 1e-9;
      }
      let r = 0, g = 0, b = 0, a = 0;
      if (filtered) {
        const cu = U - sx, cv = V - sy;
        // (a pixel whose whole footprint, with the reach of a bilinear sample in the copy below (less than the footprint
        // is long), misses the source: nothing to take, nothing more worked out)
        const m = Math.abs(ux) + Math.abs(uy) + Math.abs(vx) + Math.abs(vy) + 1;
        if (cu + m < 0 || cv + m < 0 || cu - m > sw || cv - m > shh) continue;
        ellipse(ux, vx, uy, vy, f);
        const s1 = f[0], s2 = f[1], ex = f[2], ey = f[3], Lx = f[4], Ly = f[5];
        const axx = Math.abs(ex), ayy = Math.abs(ey);
        const Tx = 2 ** Lx, Ty = 2 ** Ly;
        const along = Math.min(axx ? Tx / axx : Infinity, ayy ? Ty / ayy : Infinity), across = Math.min(ayy ? Tx / ayy : Infinity, axx ? Ty / axx : Infinity);
        const nx = Math.min(WARP_SAMPLES, Math.max(1, Math.ceil(s1 / along))), ny = Math.min(WARP_SAMPLES, Math.max(1, Math.ceil(s2 / across)));
        const L = Lx + Ly;
        // samples spread evenly over the ellipse's box (its axes: (Ax, Ay) the long, (Bx, By) the short), in the copy's
        // pixels with their centres on whole numbers. Placed by the Jacobian: over one pixel it hardly differs from the
        // mapping itself
        const Ax = s1 * ex, Ay = s1 * ey, Bx = -s2 * ey, By = s2 * ex;
        const sux = Ax / nx / Tx, svx = Ay / nx / Ty, suy = Bx / ny / Tx, svy = By / ny / Ty;
        const du = (sux - Ax / Tx) / 2 + (suy - Bx / Tx) / 2, dv = (svx - Ay / Ty) / 2 + (svy - By / Ty) / 2;
        if (L === 0) {
          const u0 = cu - 0.5 + du, v0 = cv - 0.5 + dv;
          for (let t = 0; t < ny; t++) {
            let u = u0 + suy * t, v = v0 + svy * t;
            for (let s = 0; s < nx; s++, u += sux, v += svx) {
              if (!(u >= -1 && v >= -1 && u < sw && v < shh)) continue;
              const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
              if (x0 >= 0 && y0 >= 0 && x0 < sw - 1 && y0 < shh - 1) {
                // (all four within the source: the common case, without the checks)
                const p = (y0 * sw + x0) * 4, p2 = p + sw * 4, gx = 1 - fx, gy = 1 - fy;
                const a0 = sd[p + 3] * gx * gy, a1 = sd[p + 7] * fx * gy, a2 = sd[p2 + 3] * gx * fy, a3 = sd[p2 + 7] * fx * fy;
                r += sd[p] * a0 + sd[p + 4] * a1 + sd[p2] * a2 + sd[p2 + 4] * a3;
                g += sd[p + 1] * a0 + sd[p + 5] * a1 + sd[p2 + 1] * a2 + sd[p2 + 5] * a3;
                b += sd[p + 2] * a0 + sd[p + 6] * a1 + sd[p2 + 2] * a2 + sd[p2 + 6] * a3;
                a += a0 + a1 + a2 + a3;
                continue;
              }
              for (let q = 0; q < 4; q++) {
                const xx = x0 + (q & 1), yy = y0 + (q >> 1);
                if (xx < 0 || yy < 0 || xx >= sw || yy >= shh) continue;
                const p = (yy * sw + xx) * 4, aw = sd[p + 3] * ((q & 1) ? fx : 1 - fx) * ((q >> 1) ? fy : 1 - fy);
                r += sd[p] * aw; g += sd[p + 1] * aw; b += sd[p + 2] * aw; a += aw;
              }
            }
          }
        } else {
          // (a reduced copy holds its colours premultiplied already)
          // (the copy the pixel before took, most often the same)
          const key = Lx * 32 + Ly;
          if (key !== lastKey) { lastLv = level(sd, sw, shh, ax, ay, Lx, Ly); lastKey = key; }
          const lv = lastLv!, e = lv.d, lw = lv.w, lh = lv.h;
          // (the copy has the canvas's pixels where whole document pixels from ax, ay are)
          const u0 = cu / Tx + (ax / Tx - lv.ox) - 0.5 + du, v0 = cv / Ty + (ay / Ty - lv.oy) - 0.5 + dv;
          for (let t = 0; t < ny; t++) {
            let u = u0 + suy * t, v = v0 + svy * t;
            for (let s = 0; s < nx; s++, u += sux, v += svx) {
              if (!(u >= -1 && v >= -1 && u < lw && v < lh)) continue;
              const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
              if (x0 >= 0 && y0 >= 0 && x0 < lw - 1 && y0 < lh - 1) {
                const p = (y0 * lw + x0) * 4, p2 = p + lw * 4, gx = 1 - fx, gy = 1 - fy;
                const w0 = gx * gy, w1 = fx * gy, w2 = gx * fy, w3 = fx * fy;
                r += e[p] * w0 + e[p + 4] * w1 + e[p2] * w2 + e[p2 + 4] * w3;
                g += e[p + 1] * w0 + e[p + 5] * w1 + e[p2 + 1] * w2 + e[p2 + 5] * w3;
                b += e[p + 2] * w0 + e[p + 6] * w1 + e[p2 + 2] * w2 + e[p2 + 6] * w3;
                a += e[p + 3] * w0 + e[p + 7] * w1 + e[p2 + 3] * w2 + e[p2 + 7] * w3;
                continue;
              }
              for (let q = 0; q < 4; q++) {
                const xx = x0 + (q & 1), yy = y0 + (q >> 1);
                if (xx < 0 || yy < 0 || xx >= lw || yy >= lh) continue;
                const p = (yy * lw + xx) * 4, wgt = ((q & 1) ? fx : 1 - fx) * ((q >> 1) ? fy : 1 - fy);
                r += e[p] * wgt; g += e[p + 1] * wgt; b += e[p + 2] * wgt; a += e[p + 3] * wgt;
              }
            }
          }
        }
        const n = nx * ny;
        r /= n; g /= n; b /= n; a /= n;
      } else {
        const u = U - sx - 0.5;
        const v = V - sy - 0.5;
        if (u < -1 || v < -1 || u > sw || v > shh) continue;
        const x0 = Math.floor(u), y0 = Math.floor(v);
        const fx = u - x0, fy = v - y0;
        for (let k = 0; k < 4; k++) {
          const xx = x0 + (k & 1), yy = y0 + (k >> 1);
          if (xx < 0 || yy < 0 || xx >= sw || yy >= shh) continue;
          const wgt = ((k & 1) ? fx : 1 - fx) * ((k >> 1) ? fy : 1 - fy);
          const p = (yy * sw + xx) * 4;
          const aw = sd[p + 3] * wgt;
          r += sd[p] * aw; g += sd[p + 1] * aw; b += sd[p + 2] * aw; a += aw;
        }
      }
      if (a <= 0) continue;
      const o = (j * ow + i) * 4;
      od[o] = r / a; od[o + 1] = g / a; od[o + 2] = b / a; od[o + 3] = a;
    }
  }
  og.putImageData(img, 0, 0);
  return out;
}
