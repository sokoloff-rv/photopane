import { boxesForGauss } from './filters';
import { createCanvas, ctx2d } from './util';

/*
 * Gaussian blur of canvas drawings the way CSS blur(σpx) draws them. Chrome, Edge and Firefox do it with
 * ctx.filter; WebKit (Safari and the macOS desktop app) ignores ctx.filter without a word and draws sharp,
 * so there the same blur is computed here. Where the filter works nothing changes.
 */

let filterWorks: boolean | undefined;

/** Whether ctx.filter = 'blur(…)' blurs in this browser: a dot drawn blurred must reach its neighbours. */
export function canvasBlurWorks(): boolean {
  if (filterWorks !== undefined) return filterWorks;
  try {
    const dot = createCanvas(1, 1);
    const dg = ctx2d(dot);
    dg.fillStyle = '#000'; dg.fillRect(0, 0, 1, 1);
    const c = createCanvas(9, 9), g = ctx2d(c);
    g.filter = 'blur(2px)';
    g.drawImage(dot, 4, 4);
    filterWorks = g.getImageData(6, 4, 1, 1).data[3] > 0;
  } catch {
    filterWorks = false;
  }
  return filterWorks;
}

/** Test hook: pretend ctx.filter does (true), does not (false) or find out again (undefined). */
export function forceCanvasBlur(v: boolean | undefined) { filterWorks = v; }

/** How far a blur of sigma spreads past what is blurred, in pixels. */
export function blurReach(sigma: number): number {
  // (below 0.8 the canvas filter of Chrome and the Windows app blurs nothing: the same here, or a 1 px soften
  // or feather looked different on a Mac)
  if (sigma < 0.8) return 0;
  return sigma < SMALL ? Math.ceil(sigma * 3) : boxesForGauss(sigma, 3).reduce((s, b) => s + (b - 1) / 2, 0);
}

/** Below this sigma a true Gaussian kernel is used (three boxes are too coarse there), above it three box passes. */
const SMALL = 3;

/**
 * Gaussian blur of one channel (any range) with transparency outside, as CSS blur draws it. The result is
 * `pad` = blurReach(sigma) pixels larger on every side than src, so nothing that spreads out is lost.
 */
export function blurChannel(src: ArrayLike<number>, w: number, h: number, sigma: number): { data: Float32Array; w: number; h: number; pad: number } {
  const pad = blurReach(sigma);
  const W = w + pad * 2, H = h + pad * 2;
  const a = new Float32Array(W * H), b = new Float32Array(W * H);
  for (let y = 0; y < h; y++) {
    const o = (y + pad) * W + pad, s = y * w;
    for (let x = 0; x < w; x++) a[o + x] = src[s + x];
  }
  if (pad > 0) {
    if (sigma < SMALL) {
      const k = kernel(sigma);
      convRows(a, b, W, H, k);
      convCols(b, a, W, H, k);
    } else {
      for (const size of boxesForGauss(sigma, 3)) {
        const r = (size - 1) / 2;
        if (r < 1) continue;
        boxRows(a, b, W, H, r);
        boxCols(b, a, W, H, r);
      }
    }
  }
  return { data: a, w: W, h: H, pad };
}

function kernel(sigma: number): Float32Array {
  const r = Math.ceil(sigma * 3);
  const k = new Float32Array(r + 1);
  let sum = 0;
  for (let i = 0; i <= r; i++) { k[i] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += i ? k[i] * 2 : k[i]; }
  for (let i = 0; i <= r; i++) k[i] /= sum;
  return k;
}

function convRows(src: Float32Array, dst: Float32Array, W: number, H: number, k: Float32Array) {
  const r = k.length - 1;
  for (let y = 0; y < H; y++) {
    const o = y * W;
    for (let x = 0; x < W; x++) {
      let s = src[o + x] * k[0];
      for (let i = 1; i <= r; i++) {
        if (x - i >= 0) s += src[o + x - i] * k[i];
        if (x + i < W) s += src[o + x + i] * k[i];
      }
      dst[o + x] = s;
    }
  }
}

function convCols(src: Float32Array, dst: Float32Array, W: number, H: number, k: Float32Array) {
  const r = k.length - 1;
  for (let y = 0; y < H; y++) {
    const o = y * W;
    for (let x = 0; x < W; x++) dst[o + x] = src[o + x] * k[0];
    for (let i = 1; i <= r; i++) {
      const ki = k[i];
      const up = y - i >= 0 ? (y - i) * W : -1, dn = y + i < H ? (y + i) * W : -1;
      if (up >= 0) for (let x = 0; x < W; x++) dst[o + x] += src[up + x] * ki;
      if (dn >= 0) for (let x = 0; x < W; x++) dst[o + x] += src[dn + x] * ki;
    }
  }
}

/* Box passes with zeros outside (the buffer is padded enough that nothing reaches its edge). */
function boxRows(src: Float32Array, dst: Float32Array, W: number, H: number, r: number) {
  const k = 1 / (r + r + 1);
  for (let y = 0; y < H; y++) {
    const o = y * W;
    let s = 0;
    for (let j = 0; j <= r && j < W; j++) s += src[o + j];
    for (let x = 0; x < W; x++) {
      dst[o + x] = s * k;
      const xa = x + r + 1, xb = x - r;
      if (xa < W) s += src[o + xa];
      if (xb >= 0) s -= src[o + xb];
    }
  }
}

function boxCols(src: Float32Array, dst: Float32Array, W: number, H: number, r: number) {
  const k = 1 / (r + r + 1);
  const acc = new Float64Array(W);
  for (let j = 0; j <= r && j < H; j++) { const o = j * W; for (let x = 0; x < W; x++) acc[x] += src[o + x]; }
  for (let y = 0; y < H; y++) {
    const o = y * W;
    for (let x = 0; x < W; x++) dst[o + x] = acc[x] * k;
    const ya = y + r + 1, yb = y - r;
    if (ya < H) { const oa = ya * W; for (let x = 0; x < W; x++) acc[x] += src[oa + x]; }
    if (yb >= 0) { const ob = yb * W; for (let x = 0; x < W; x++) acc[x] -= src[ob + x]; }
  }
}

/**
 * A blurred copy of a canvas, `pad` pixels larger on every side. A drawing in one colour (a shadow, a
 * highlight) only has its alpha blurred; anything else is blurred premultiplied, so edges do not darken.
 */
export function blurCanvas(src: HTMLCanvasElement, sigma: number): { canvas: HTMLCanvasElement; pad: number } {
  const w = src.width, h = src.height, n = w * h;
  const d = ctx2d(src).getImageData(0, 0, w, h).data;
  // one colour? Read from the most opaque pixel; the canvas keeps half-transparent pixels premultiplied, so
  // theirs come back a little off (the more transparent, the more), and an exact comparison almost never held
  let solid = true, cr = -1, cgr = 0, cb = 0, best = 0;
  for (let i = 0; i < n; i++) { const a = d[i * 4 + 3]; if (a > best) { best = a; cr = d[i * 4]; cgr = d[i * 4 + 1]; cb = d[i * 4 + 2]; if (a === 255) break; } }
  for (let i = 0; i < n && solid && cr >= 0; i++) {
    const j = i * 4, a = d[j + 3];
    if (!a) continue;
    const tol = 2 + 255 / a;
    if (Math.abs(d[j] - cr) > tol || Math.abs(d[j + 1] - cgr) > tol || Math.abs(d[j + 2] - cb) > tol) solid = false;
  }
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = d[i * 4 + 3];
  const A = blurChannel(ch, w, h, sigma);
  const out = createCanvas(A.w, A.h), og = ctx2d(out);
  const img = og.createImageData(A.w, A.h), o = img.data;
  if (solid) {
    if (cr < 0) return { canvas: out, pad: A.pad };
    for (let i = 0, j = 0; i < A.data.length; i++, j += 4) { o[j] = cr; o[j + 1] = cgr; o[j + 2] = cb; o[j + 3] = A.data[i]; }
  } else {
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < n; i++) ch[i] = d[i * 4 + c] * d[i * 4 + 3] / 255;
      const C = blurChannel(ch, w, h, sigma).data;
      for (let i = 0, j = c; i < C.length; i++, j += 4) { const al = A.data[i]; o[j] = al > 0.01 ? C[i] * 255 / al : 0; }
    }
    for (let i = 0, j = 3; i < A.data.length; i++, j += 4) o[j] = A.data[i];
  }
  og.putImageData(img, 0, 0);
  return { canvas: out, pad: A.pad };
}

/** drawImage(src, dx, dy) blurred by sigma, with the context's alpha and blend mode, in every browser. */
export function drawBlurred(g: CanvasRenderingContext2D, src: HTMLCanvasElement, dx: number, dy: number, sigma: number) {
  if (sigma <= 0) { g.drawImage(src, dx, dy); return; }
  if (canvasBlurWorks()) {
    g.save();
    g.filter = `blur(${sigma}px)`;
    g.drawImage(src, dx, dy);
    g.restore();
    return;
  }
  const b = blurCanvas(src, sigma);
  g.drawImage(b.canvas, dx - b.pad, dy - b.pad);
}
