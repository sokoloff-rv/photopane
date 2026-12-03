/**
 * Content-aware fill: an area is rebuilt from pieces of the rest of the picture, chosen so that both
 * structure (edges, horizons, lines) and texture carry on cleanly into the filled region.
 *
 * The algorithm is exemplar-based inpainting after Criminisi, Pérez & Toyama (2004), combined with
 * coherent neighbor candidates (Ashikhmin 2001) and deterministic multi-stage search:
 * 1. Boundary pixels are ordered in a max-heap by priority P(p) = C(p) · D(p), where C(p) is patch
 *    confidence and D(p) is the strength of the image isophote hitting the fill boundary — so strong
 *    linear structures extend across the hole before flat regions.
 * 2. For the highest-priority boundary patch, valid source patches (strictly from original known
 *    pixels) are screened deterministically via 4-quadrant mean colors from integral images, combined
 *    with coherent offsets from already-filled neighbors, evaluated by exact weighted RGBA SSD, and
 *    refined on a small local integer grid for pixel-exact alignment. A source pasted again at another
 *    place costs more each time, so one rock or ledge is not stamped over the area as a pattern.
 * 3. The pieces are blended in the gradient domain (a Poisson blend, solved by conjugate gradients with a
 *    multigrid preconditioner): each keeps its texture while the pieces are shifted in tone to fit each other and
 *    the pixels around the area, so neither the mosaic of copied squares nor the border of the area shows on
 *    smooth skies and water. (An area too large for that at full size is blended at the scale it was solved at.)
 *
 * Not PatchMatch (Barnes et al. 2009, patented by Adobe): there is no random search and no field of matches
 * improved over iterations; the search is a deterministic scan, and the candidates taken from neighbours
 * already filled are Ashikhmin's (2001), which comes before it.
 *
 * Pure computation (no DOM), deterministic (no randomness), runs in a worker (core/inpaintworker.ts).
 */

/** Maximum working resolution in pixels; larger neighbourhoods are solved downsampled and mapped back at full resolution. */
const WORK_BUDGET = 1_600_000;
/** Minimum context around an area, in pixels. */
const MIN_MARGIN = 48;
/** How much more a source costs for each other place it was already pasted to, and up to how many times. */
const REUSE_WEIGHT = 0.35;
const REUSE_CAP = 4;
/** In a region's mask: a hole pixel the fill could not reach (only excluded pixels around it). */
const LEFT = 3;
/** Most a region is solved at when a coarser scale lost its thin source (4 × the budget: memory, and the 32-bit
 * sums of the integral images, 255 × this stays well within them). */
const RETRY_BUDGET = 4 * WORK_BUDGET;
/** About how many source patches the global scan looks at each step. */
const GRID_TARGET = 5500;
/** Largest box around an area the seams are smoothed in (memory: a few arrays of this many pixels). */
const SEAM_BOX_MAX = 16_000_000;
/** How strongly the mean colours of a patch's quadrants are pulled towards the colour guide inside the hole. */
const GUIDE_W = 0.55;
/** The uncertainty of the guide (a variance per channel, in levels²) at which it is trusted by half. */
const GUIDE_SPREAD = 1200;
/** The uncertainty (as a variance) of carrying a colour along a line from one side of the hole only. */
const GUIDE_ONE_SIDE = 400;

export type Progress = (p: number) => void;

export interface Box { x: number; y: number; w: number; h: number; n: number }

/**
 * Fill the pixels where hole is 1, in place (cleared to 0 as areas are done); pixels where it is 2 are left as
 * they are and never taken from (fully transparent ones: outside a layer, around a cut-out). Returns false when
 * an area had nothing to take its fill from (almost the whole picture selected, a transparent layer around it);
 * the other areas are still filled.
 */
export function contentAwareFill(img: Uint8ClampedArray, w: number, h: number, hole: Uint8Array, onProgress?: Progress): boolean {
  const boxes = holeClusters(hole, w, h);
  const total = boxes.reduce((s, b) => s + b.n, 0) || 1;
  let done = 0, ok = true;
  for (const b of boxes) {
    // context around the area: about its size, less for long thin areas (a wire across the sky)
    const m = Math.max(MIN_MARGIN, Math.min(Math.max(b.w, b.h), 3 * Math.min(b.w, b.h)));
    const x0 = Math.max(0, b.x - m), y0 = Math.max(0, b.y - m);
    const x1 = Math.min(w, b.x + b.w + m), y1 = Math.min(h, b.y + b.h + m);
    const rw = x1 - x0, rh = y1 - y0;
    const whole = rw === w && rh === h;
    const sub = whole ? img : new Uint8ClampedArray(rw * rh * 4);
    const mask = new Uint8Array(rw * rh);
    for (let y = 0; y < rh; y++) {
      const row = (y0 + y) * w + x0;
      if (!whole) sub.set(img.subarray(row * 4, (row + rw) * 4), y * rw * 4);
      const inY = y0 + y >= b.y && y0 + y < b.y + b.h;
      for (let x = 0; x < rw; x++) {
        const v = hole[row + x];
        if (!v) continue;
        const gx = x0 + x;
        mask[y * rw + x] = v === 1 && inY && gx >= b.x && gx < b.x + b.w ? 1 : 2;
      }
    }
    const share = b.n / total;
    const base = done;
    const atEdge = b.x === 0 || b.y === 0 || b.x + b.w === w || b.y + b.h === h;
    const filled = fillRegion(sub, rw, rh, mask, b.w, b.h, atEdge, p => onProgress?.(base + p * share));
    if (!filled) ok = false;
    else {
      for (let y = 0; y < rh; y++) {
        const row = (y0 + y) * w + x0;
        for (let x = 0; x < rw; x++) {
          const i = y * rw + x;
          // (a pixel nothing reached stays a hole, and the area is reported as not quite filled)
          if (mask[i] === LEFT) { ok = false; continue; }
          if (mask[i] !== 1) continue;
          if (!whole) {
            const gi = (row + x) * 4, si = i * 4;
            img[gi] = sub[si]; img[gi + 1] = sub[si + 1]; img[gi + 2] = sub[si + 2]; img[gi + 3] = sub[si + 3];
          }
          hole[row + x] = 0;
        }
      }
    }
    done += share;
    onProgress?.(done);
  }
  return ok;
}

/**
 * The areas to fill: bounding boxes of the connected parts of the hole (8-connected, scanline flood fill), with
 * parts close to each other merged (they share surrounding context).
 */
export function holeClusters(hole: Uint8Array, w: number, h: number): Box[] {
  const seen = new Uint8Array(w * h);
  const boxes: Box[] = [];
  const stack: number[] = [];
  const on = (i: number) => hole[i] === 1 && !seen[i];
  let all: Box | null = null;
  for (let i = 0; i < w * h; i++) {
    if (!on(i)) continue;
    let minX = w, minY = h, maxX = -1, maxY = -1, n = 0;
    stack.push(i);
    while (stack.length) {
      const s = stack.pop()!;
      if (seen[s]) continue;
      const y = (s / w) | 0, row = y * w;
      let lx = s - row, rx = lx;
      while (lx > 0 && on(row + lx - 1)) lx--;
      while (rx < w - 1 && on(row + rx + 1)) rx++;
      for (let x = lx; x <= rx; x++) seen[row + x] = 1;
      n += rx - lx + 1;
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
    const box = { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, n };
    if (all) all = union(all, box);
    else {
      boxes.push(box);
      if (boxes.length > 400) { all = boxes.reduce(union); boxes.length = 0; }
    }
  }
  if (all) return [all];
  const gap = 16;
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < boxes.length && !merged; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.x - gap < b.x + b.w && b.x - gap < a.x + a.w && a.y - gap < b.y + b.h && b.y - gap < a.y + a.h) {
          boxes[i] = union(a, b); boxes.splice(j, 1); merged = true; break;
        }
      }
    }
  }
  return boxes;
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y, n: a.n + b.n };
}

/* ---------------- region solver (with optional downsampling for huge images) ---------------- */

function fillRegion(
  img: Uint8ClampedArray,
  w: number,
  h: number,
  mask: Uint8Array,
  holeW: number,
  holeH: number,
  atEdge: boolean,
  onProgress: Progress,
): boolean {
  // Choose working scale factor S = 2^k so the solved image fits within WORK_BUDGET. A thin source (a strip of
  // picture a few pixels high) can shrink away at that scale, leaving no whole patch to copy or a pixel nothing
  // reaches: the next finer scale is tried then, as long as it stays within RETRY_BUDGET (memory, and the
  // 32-bit sums of the integral images), rather than refusing a fill the picture allows.
  // (the size each halving gives, rounded up as the downsampling rounds it)
  const cells = (s: number) => Math.ceil(w / s) * Math.ceil(h / s);
  let S = 1;
  while (cells(S) > WORK_BUDGET) S *= 2;
  // a part of the hole with no known pixel next to it (excluded ones all around) has nowhere to start from: left
  // (a coarser scale would merge a thin ring of them away and fill across it, and at full size a patch copied next
  // to it would reach over the ring)
  if (!markUnreachable(mask, w, h)) return true;
  // (a retry carries on from where the progress got to, rather than starting it again)
  let base = 0, hi = 0;
  const progress: Progress = p => { hi = Math.max(hi, base + p * (1 - base)); onProgress(hi); };
  for (; S > 1; S /= 2) {
    const last = cells(S / 2) > RETRY_BUDGET;
    if (fillDownsampled(img, w, h, mask, holeW, holeH, atEdge, S, progress, last)) return true;
    if (last) return false;
    base = hi;
  }
  // (the blend takes the last part of the progress)
  const res = solveCriminisi(img, w, h, mask, holeW, holeH, atEdge, p => progress(p * 0.8));
  if (!res) return false;
  smoothSeams(img, w, h, mask, res.srcOf, res.orig, atEdge, progress);
  return true;
}

/**
 * The parts of the hole (8-connected) none of whose pixels has a known one among its 8 neighbours are marked LEFT:
 * the fill has nowhere to start them from. False when nothing is left to fill.
 */
function markUnreachable(mask: Uint8Array, w: number, h: number): boolean {
  const REACHED = 5;
  const front = (x: number, y: number) => {
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
      for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (mask[yy * w + xx] === 0) return true;
    }
    return false;
  };
  // (a scanline flood fill from each pixel of the front through the hole)
  const stack: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (mask[i] !== 1 || !front(i % w, (i / w) | 0)) continue;
    stack.push(i);
    while (stack.length) {
      const s = stack.pop()!;
      if (mask[s] !== 1) continue;
      const y = (s / w) | 0, row = y * w;
      let lx = s - row, rx = lx;
      while (lx > 0 && mask[row + lx - 1] === 1) lx--;
      while (rx < w - 1 && mask[row + rx + 1] === 1) rx++;
      mask.fill(REACHED, row + lx, row + rx + 1);
      for (const ny of [y - 1, y + 1]) {
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        let inRun = false;
        for (let x = Math.max(0, lx - 1); x <= Math.min(w - 1, rx + 1); x++) {
          const o = mask[nrow + x] === 1;
          if (o && !inRun) stack.push(nrow + x);
          inRun = o;
        }
      }
    }
  }
  let any = false;
  for (let i = 0; i < w * h; i++) {
    if (mask[i] === REACHED) { mask[i] = 1; any = true; }
    else if (mask[i] === 1) mask[i] = LEFT;
  }
  return any;
}

/**
 * The seams of the fill: blended, or (a huge area) a membrane over its border; nothing past a size it would not fit.
 * `blended`: the pieces were blended already at a working scale, which is all a huge area gets.
 */
function smoothSeams(
  img: Uint8ClampedArray, w: number, h: number, mask: Uint8Array, srcOf: Int32Array, orig: Uint8ClampedArray, atEdge: boolean, onProgress: Progress,
  blended = false,
) {
  if (!blendPieces(img, w, h, mask, srcOf, orig, p => onProgress(0.8 + p * 0.2)) && !blended) harmonizeSeam(img, orig, w, h, mask, srcOf, atEdge);
  onProgress(1);
}

/**
 * A large neighbourhood solved at 1/S of its size, the source of each pixel then taken from the full-size picture
 * (fine grain stays crisp). False when there is no whole patch of known pixels at that scale.
 */
function fillDownsampled(
  img: Uint8ClampedArray, w: number, h: number, mask: Uint8Array, holeW: number, holeH: number, atEdge: boolean, S: number, onProgress: Progress,
  last: boolean,
): boolean {
  // Downsample step-by-step by 2× to working resolution
  let cw = w, ch = h, cImg = img, cMask = mask;
  for (let step = 1; step < S; step *= 2) {
    const ds = downsample2(cImg, cMask, cw, ch);
    cw = ds.w; ch = ds.h; cImg = ds.img; cMask = ds.mask;
  }
  const res = solveCriminisi(cImg, cw, ch, cMask, Math.ceil(holeW / S), Math.ceil(holeH / S), atEdge, p => onProgress(p * 0.75));
  if (!res) return false;
  // (cells nothing reached, where a finer scale may still reach them: tried there first, nothing written yet)
  if (!last) for (let i = 0; i < cw * ch; i++) if (cMask[i] === LEFT) return false;

  // The pieces are blended at the working scale first: the tone shift that gives each cell is carried over to its
  // pixels below. For an area too large to blend at full size that is all of its blend (without it the pieces kept
  // their own tones, a mosaic over a sky, and only the border was evened out), for the others a close start.
  const cSrc = res.srcOf;
  let shift: Float32Array | null = null;
  if (blendPieces(cImg, cw, ch, cMask, cSrc, res.orig, p => onProgress(0.75 + p * 0.05))) {
    shift = new Float32Array(cw * ch * 3);
    for (let c = 0; c < cw * ch; c++) {
      const s = cSrc[c];
      if (cMask[c] !== 1 || s < 0) continue;
      // (a copied cell had its source's colour before the blend)
      for (let k = 0; k < 3; k++) shift[c * 3 + k] = cImg[c * 4 + k] - res.orig[s * 4 + k];
    }
  }
  /** a pixel's shift: between the cells around it copied with the same offset as its own (a piece), none across */
  const shiftAt = (x: number, y: number, own: number, ch_: number) => {
    const u = Math.min(cw - 1, Math.max(0, (x + 0.5) / S - 0.5));
    const v = Math.min(ch - 1, Math.max(0, (y + 0.5) / S - 0.5));
    const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(cw - 1, x0 + 1), y1 = Math.min(ch - 1, y0 + 1);
    const fx = u - x0, fy = v - y0, off = cSrc[own] - own;
    let acc = 0, sw = 0;
    const add = (c: number, wt: number) => {
      if (wt <= 0 || cMask[c] !== 1 || cSrc[c] < 0 || cSrc[c] - c !== off) return;
      acc += shift![c * 3 + ch_] * wt; sw += wt;
    };
    add(y0 * cw + x0, (1 - fx) * (1 - fy)); add(y0 * cw + x1, fx * (1 - fy)); add(y1 * cw + x0, (1 - fx) * fy); add(y1 * cw + x1, fx * fy);
    // (its own cell always counts, by a quarter at least)
    return acc / sw;
  };

  // Map source offsets found on the working level back to full-resolution pixels so fine grain stays crisp.
  // (sources are known pixels, which the fill never writes: read from the picture itself, no copy of it)
  const orig = img;
  const fullSrcOf = new Int32Array(w * h).fill(-1);
  for (let y = 0; y < h; y++) {
    const cy = Math.min(ch - 1, (y / S) | 0);
    for (let x = 0; x < w; x++) {
      const q = y * w + x;
      if (mask[q] !== 1) continue;
      const cx = Math.min(cw - 1, (x / S) | 0);
      // (a working cell left unfilled, nothing reaching it: so is this pixel)
      if (cMask[cy * cw + cx] === LEFT) { mask[q] = LEFT; continue; }
      const s = cSrc[cy * cw + cx];
      let copied = false;
      if (s >= 0) {
        const sx = s % cw, sy = (s - sx) / cw;
        const fx = x + (sx - cx) * S, fy = y + (sy - cy) * S;
        if (fx >= 0 && fx < w && fy >= 0 && fy < h && mask[fy * w + fx] === 0) {
          const si = fy * w + fx;
          const o = q * 4, so = si * 4;
          img[o] = orig[so]; img[o + 1] = orig[so + 1]; img[o + 2] = orig[so + 2]; img[o + 3] = orig[so + 3];
          if (shift) {
            const own = cy * cw + cx;
            img[o] += shiftAt(x, y, own, 0); img[o + 1] += shiftAt(x, y, own, 1); img[o + 2] += shiftAt(x, y, own, 2);
          }
          fullSrcOf[q] = si;
          copied = true;
        }
      }
      if (!copied) {
        // Fallback near border where exact shifted pixel fell outside known mask: bilinear from solved working
        // image, over its known and filled cells only (an excluded cell is transparent, or no picture at all)
        const u = Math.min(cw - 1, Math.max(0, (x + 0.5) / S - 0.5));
        const v = Math.min(ch - 1, Math.max(0, (y + 0.5) / S - 0.5));
        const x0 = Math.floor(u), y0 = Math.floor(v), x1 = Math.min(cw - 1, x0 + 1), y1 = Math.min(ch - 1, y0 + 1);
        const fx = u - x0, fy = v - y0;
        const cells = [y0 * cw + x0, y0 * cw + x1, y1 * cw + x0, y1 * cw + x1];
        const wts = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
        let sw = 0;
        for (let j = 0; j < 4; j++) { if (cMask[cells[j]] > 1) wts[j] = 0; sw += wts[j]; }
        const o = q * 4;
        if (sw > 0) {
          for (let c = 0; c < 4; c++) {
            let acc = 0;
            for (let j = 0; j < 4; j++) acc += cImg[cells[j] * 4 + c] * wts[j];
            img[o + c] = acc / sw;
          }
        } else {
          // (its own cell is filled, its neighbours are not usable)
          const k = (cy * cw + cx) * 4;
          img[o] = cImg[k]; img[o + 1] = cImg[k + 1]; img[o + 2] = cImg[k + 2]; img[o + 3] = cImg[k + 3];
        }
      }
    }
  }
  smoothSeams(img, w, h, mask, fullSrcOf, orig, atEdge, onProgress, !!shift);
  return true;
}

function downsample2(img: Uint8ClampedArray, mask: Uint8Array, w: number, h: number) {
  const nw = Math.ceil(w / 2), nh = Math.ceil(h / 2);
  const outImg = new Uint8ClampedArray(nw * nh * 4);
  const outMask = new Uint8Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0, m = 0;
    for (let j = 0; j < 2; j++) {
      const yy = 2 * y + j;
      if (yy >= h) continue;
      for (let i = 0; i < 2; i++) {
        const xx = 2 * x + i;
        if (xx >= w) continue;
        const k = yy * w + xx, mk = mask[k];
        // (excluded, or left: never taken from)
        if (mk === 1) m = 1; else if (mk > 1 && m === 0) m = 2;
        const pi = k * 4;
        r += img[pi]; g += img[pi + 1]; b += img[pi + 2]; a += img[pi + 3]; n++;
      }
    }
    const o = (y * nw + x) * 4;
    outImg[o] = r / n; outImg[o + 1] = g / n; outImg[o + 2] = b / n; outImg[o + 3] = a / n;
    outMask[y * nw + x] = m;
  }
  return { w: nw, h: nh, img: outImg, mask: outMask };
}

/* ---------------- Criminisi (2004) exemplar-based inpainting ---------------- */

interface SolveResult {
  orig: Uint8ClampedArray;
  srcOf: Int32Array;
}

/** Binary max-heap storing (priority, pixelIndex, generation) for O(log N) boundary selection. */
class PriorityHeap {
  private prio: Float32Array;
  private idx: Int32Array;
  private gen: Int32Array;
  size = 0;

  constructor(cap = 4096) {
    this.prio = new Float32Array(cap);
    this.idx = new Int32Array(cap);
    this.gen = new Int32Array(cap);
  }

  push(p: number, i: number, g: number) {
    if (this.size === this.prio.length) this.grow();
    let k = this.size++;
    while (k > 0) {
      const par = (k - 1) >> 1;
      if (this.prio[par] >= p) break;
      this.prio[k] = this.prio[par];
      this.idx[k] = this.idx[par];
      this.gen[k] = this.gen[par];
      k = par;
    }
    this.prio[k] = p;
    this.idx[k] = i;
    this.gen[k] = g;
  }

  pop(curGen: Int32Array, state: Uint8Array): number {
    while (this.size > 0) {
      const topIdx = this.idx[0], topGen = this.gen[0];
      const n = --this.size;
      if (n > 0) {
        const lp = this.prio[n], li = this.idx[n], lg = this.gen[n];
        let k = 0;
        for (;;) {
          const l = 2 * k + 1;
          if (l >= n) break;
          const r = l + 1;
          const best = r < n && this.prio[r] > this.prio[l] ? r : l;
          if (lp >= this.prio[best]) break;
          this.prio[k] = this.prio[best];
          this.idx[k] = this.idx[best];
          this.gen[k] = this.gen[best];
          k = best;
        }
        this.prio[k] = lp;
        this.idx[k] = li;
        this.gen[k] = lg;
      }
      if (state[topIdx] === 1 && curGen[topIdx] === topGen) return topIdx;
    }
    return -1;
  }

  private grow() {
    const nc = this.prio.length * 2;
    const np = new Float32Array(nc); np.set(this.prio); this.prio = np;
    const ni = new Int32Array(nc); ni.set(this.idx); this.idx = ni;
    const ng = new Int32Array(nc); ng.set(this.gen); this.gen = ng;
  }
}

function solveCriminisi(
  img: Uint8ClampedArray,
  w: number,
  h: number,
  origMask: Uint8Array,
  holeW: number,
  holeH: number,
  atEdge: boolean,
  onProgress: Progress,
): SolveResult | null {
  const N = w * h;
  let totalHole = 0;
  for (let i = 0; i < N; i++) if (origMask[i] === 1) totalHole++;
  if (!totalHole) return { orig: img.slice(), srcOf: new Int32Array(N).fill(-1) };

  // Integral image of unknown pixels (mask !== 0) to identify valid source patch centres in O(1)
  const W = w + 1;
  const unkSat = new Int32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let ru = 0;
    for (let x = 0; x < w; x++) {
      if (origMask[y * w + x] !== 0) ru++;
      unkSat[(y + 1) * W + x + 1] = unkSat[y * W + x + 1] + ru;
    }
  }
  const boxUnk = (x0: number, y0: number, x1: number, y1: number) =>
    unkSat[y1 * W + x1] - unkSat[y0 * W + x1] - unkSat[y1 * W + x0] + unkSat[y0 * W + x0];

  // Adaptive patch radius based on hole size, stepping down if known context is narrower than the patch
  const minHoleDim = Math.min(holeW, holeH);
  let R = minHoleDim <= 24 ? 4 : minHoleDim <= 80 ? 5 : minHoleDim <= 180 ? 6 : 7;
  if (atEdge) R = Math.min(R, 6);
  const valid = new Uint8Array(N);
  let validCount = 0;
  for (; R >= 2; R--) {
    valid.fill(0);
    validCount = 0;
    for (let y = R; y < h - R; y++) {
      for (let x = R; x < w - R; x++) {
        if (boxUnk(x - R, y - R, x + R + 1, y + R + 1) === 0) {
          valid[y * w + x] = 1;
          validCount++;
        }
      }
    }
    if (validCount > 0) break;
  }
  if (!validCount) return null;

  const P = 2 * R + 1;
  const P2 = P * P;
  const orig = img.slice();

  // For interior holes (!atEdge), a low-frequency colour guide inside the hole, from the surrounding original
  // pixels (colourGuide). Comparing only patch/quadrant *means* against this guide prevents unrelated
  // high-contrast regions (e.g. bright reflections) from invading a dark area while imposing zero penalty on
  // crisp texture variance. Each guide pixel carries a trust: a guide that only averaged the border (a harmonic
  // pull-push) mixed sky with grass across a hole over the horizon, and pulled towards that colour neither has
  // the sky inside came out a dark blob and the grass a lighter patch.
  let guide: Float32Array | null = null;
  let trust: Float32Array | null = null;
  if (!atEdge) ({ guide, trust } = colourGuide(orig, origMask, w, h));

  // RGB integral images of the original image for O(1) 4-quadrant patch descriptors
  const satR = new Uint32Array(W * (h + 1));
  const satG = new Uint32Array(W * (h + 1));
  const satB = new Uint32Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let rr = 0, rg = 0, rb = 0;
    const row = y * w;
    const prev = y * W, cur = (y + 1) * W;
    for (let x = 0; x < w; x++) {
      const pi = (row + x) * 4;
      rr += orig[pi]; rg += orig[pi + 1]; rb += orig[pi + 2];
      satR[cur + x + 1] = satR[prev + x + 1] + rr;
      satG[cur + x + 1] = satG[prev + x + 1] + rg;
      satB[cur + x + 1] = satB[prev + x + 1] + rb;
    }
  }
  const qSize = R + 1;
  const qArea = qSize * qSize;
  const invQArea = 1 / qArea;
  const quadMean = (sat: Uint32Array, x0: number, y0: number) => {
    const x1 = x0 + qSize, y1 = y0 + qSize;
    return (sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0]) * invQArea;
  };

  // Build deterministic global grid of valid source patches with precomputed 4-quadrant RGB features
  // (a small picture: every valid centre, a lone one off a stride-2 grid was never found)
  const gridStride = validCount <= GRID_TARGET ? 1 : Math.max(2, Math.ceil(Math.sqrt(validCount / GRID_TARGET)));
  const gridIdxList: number[] = [];
  for (let y = R; y < h - R; y += gridStride) {
    const row = y * w;
    for (let x = R; x < w - R; x += gridStride) {
      if (valid[row + x]) gridIdxList.push(row + x);
    }
  }
  // Ensure at least some valid source entries even if valid pixels miss the stride alignment
  // (every valid centre off the grid, a band a few pixels high: an even sample of them, the size the grid would
  // have had; all of them made every step a scan of the whole region)
  if (!gridIdxList.length) {
    const every = Math.max(1, Math.ceil(validCount / GRID_TARGET));
    for (let i = 0, k = 0; i < N; i++) if (valid[i] && k++ % every === 0) gridIdxList.push(i);
  }
  // (valid centres lined up on the grid's rows, bands of picture: the grid thinned to its size, every step
  // scans all of it)
  if (gridIdxList.length > 2 * GRID_TARGET) {
    const every = gridIdxList.length / GRID_TARGET;
    const kept: number[] = [];
    for (let k = 0; k < GRID_TARGET; k++) kept.push(gridIdxList[Math.floor(k * every)]);
    gridIdxList.length = 0; gridIdxList.push(...kept);
  }
  const gridN = gridIdxList.length;
  const gridIdx = Int32Array.from(gridIdxList);
  const gridX = new Int32Array(gridN);
  const gridY = new Int32Array(gridN);
  const gridFeat = new Uint8Array(gridN * 12);
  for (let i = 0; i < gridN; i++) {
    const s = gridIdx[i], sx = s % w, sy = (s - sx) / w;
    gridX[i] = sx; gridY[i] = sy;
    const f = i * 12;
    // 4 overlapping quadrants of [-R..R]×[-R..R]: TL (sx-R, sy-R), TR (sx, sy-R), BL (sx-R, sy), BR (sx, sy)
    const ox0 = sx - R, oy0 = sy - R;
    gridFeat[f] = quadMean(satR, ox0, oy0);
    gridFeat[f + 1] = quadMean(satG, ox0, oy0);
    gridFeat[f + 2] = quadMean(satB, ox0, oy0);
    gridFeat[f + 3] = quadMean(satR, sx, oy0);
    gridFeat[f + 4] = quadMean(satG, sx, oy0);
    gridFeat[f + 5] = quadMean(satB, sx, oy0);
    gridFeat[f + 6] = quadMean(satR, ox0, sy);
    gridFeat[f + 7] = quadMean(satG, ox0, sy);
    gridFeat[f + 8] = quadMean(satB, ox0, sy);
    gridFeat[f + 9] = quadMean(satR, sx, sy);
    gridFeat[f + 10] = quadMean(satG, sx, sy);
    gridFeat[f + 11] = quadMean(satB, sx, sy);
  }

  // Pixel state: 0 = original known, 1 = unfilled hole, 2 = excluded (never sample/fill), 3 = filled by synthesis
  const state = new Uint8Array(origMask);
  // (a pixel already left, nothing reaching it, is excluded: its value is LEFT, the same as «filled»)
  for (let i = 0; i < N; i++) if (state[i] === LEFT) state[i] = 2;
  const conf = new Float32Array(N);
  const luma = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (state[i] === 0) {
      conf[i] = 1;
      const o = i * 4;
      luma[i] = 0.299 * img[o] + 0.587 * img[o + 1] + 0.114 * img[o + 2];
    }
  }
  const srcOf = new Int32Array(N).fill(-1);
  const curGen = new Int32Array(N);
  const heap = new PriorityHeap(Math.max(4096, (holeW + holeH) * 8));

  // The places each source cell (8×8 pixels) was pasted to, as offsets (target minus source): a new place counts
  // as a repeat, carrying on one already used does not. Up to REUSE_CAP + 1 kept per cell (the cost stops there)
  const cellShift = 3;
  const cellW = (w >> cellShift) + 1;
  const cells = cellW * ((h >> cellShift) + 1);
  const KEEP = REUSE_CAP + 1;
  const placed = new Uint8Array(cells);
  const placeDx = new Int32Array(cells * KEEP), placeDy = new Int32Array(cells * KEEP);
  const cellOf = (x: number, y: number) => (y >> cellShift) * cellW + (x >> cellShift);
  /** whether pasting source (sx, sy) to (px, py) carries on a copy the cell was already pasted to */
  const samePlace = (cell: number, sx: number, sy: number, px: number, py: number) => {
    const dx = px - sx, dy = py - sy, n = placed[cell], o = cell * KEEP;
    for (let j = 0; j < n; j++) {
      const ox = dx - placeDx[o + j], oy = dy - placeDy[o + j];
      if (ox * ox + oy * oy <= P2) return true;
    }
    return false;
  };

  // Precomputed Gaussian spatial weights inside the patch
  const spatialW = new Float32Array(P2);
  const sigma2 = 2 * (R * 0.65) * (R * 0.65);
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      spatialW[(dy + R) * P + (dx + R)] = 0.4 + 0.6 * Math.exp(-(dx * dx + dy * dy) / sigma2);
    }
  }

  const isFilled = (i: number) => state[i] === 0 || state[i] === 3;
  // (the 8 neighbours: a pixel touching the picture only at a corner, excluded pixels all around otherwise, was
  // never reached)
  const isBoundary = (x: number, y: number): boolean => {
    const i = y * w + x;
    if (state[i] !== 1) return false;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx;
        if ((dx || dy) && xx >= 0 && xx < w && isFilled(yy * w + xx)) return true;
      }
    }
    return false;
  };

  /** Criminisi et al. (2004) priority P(p) = C_reg(p) * (0.1 + D(p)) at boundary pixel (px, py). */
  const computePriority = (px: number, py: number): number => {
    // 1. Confidence C(p): average confidence of known/filled pixels inside the patch
    let cSum = 0, cDen = 0;
    const y0 = Math.max(0, py - R), y1 = Math.min(h - 1, py + R);
    const x0 = Math.max(0, px - R), x1 = Math.min(w - 1, px + R);
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const st = state[row + x];
        if (st === 2) continue;
        cDen++;
        if (st === 0 || st === 3) cSum += conf[row + x];
      }
    }
    const C = cDen ? cSum / cDen : 0;

    // 2. Boundary normal n_p from Sobel gradient of filled indicator (1 = filled, 0 = unfilled)
    let nx = 0, ny = 0;
    const f = (x: number, y: number) => (x >= 0 && x < w && y >= 0 && y < h && isFilled(y * w + x) ? 1 : 0);
    const tl = f(px - 1, py - 1), tc = f(px, py - 1), tr = f(px + 1, py - 1);
    const ml = f(px - 1, py), mr = f(px + 1, py);
    const bl = f(px - 1, py + 1), bc = f(px, py + 1), br = f(px + 1, py + 1);
    nx = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
    ny = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
    const nLen = Math.hypot(nx, ny);
    if (nLen > 1e-6) { nx /= nLen; ny /= nLen; } else { nx = 1; ny = 0; }

    // 3. Strongest valid isophote gradient inside a 5×5 neighborhood around p (strictly over filled 3×3 stencils)
    let bestG2 = 0, gxBest = 0, gyBest = 0;
    const gy0 = Math.max(1, py - 2), gy1 = Math.min(h - 2, py + 2);
    const gx0 = Math.max(1, px - 2), gx1 = Math.min(w - 2, px + 2);
    for (let y = gy0; y <= gy1; y++) {
      for (let x = gx0; x <= gx1; x++) {
        const i = y * w + x;
        if (!isFilled(i)) continue;
        // Require all 8 neighbors to be filled so the hole edge itself never creates a false gradient
        if (
          !isFilled(i - w - 1) || !isFilled(i - w) || !isFilled(i - w + 1) ||
          !isFilled(i - 1) || !isFilled(i + 1) ||
          !isFilled(i + w - 1) || !isFilled(i + w) || !isFilled(i + w + 1)
        ) continue;
        const gx = (luma[i - w + 1] + 2 * luma[i + 1] + luma[i + w + 1]) - (luma[i - w - 1] + 2 * luma[i - 1] + luma[i + w - 1]);
        const gy = (luma[i + w - 1] + 2 * luma[i + w] + luma[i + w + 1]) - (luma[i - w - 1] + 2 * luma[i - w] + luma[i - w + 1]);
        const g2 = gx * gx + gy * gy;
        if (g2 > bestG2) { bestG2 = g2; gxBest = gx; gyBest = gy; }
      }
    }
    // Isophote is perpendicular to gradient: (-gy, gx); Sobel divisor is 8 * 255 ≈ 2040
    const D = Math.abs(-gyBest * nx + gxBest * ny) / 1020;

    // Regularized priority prevents confidence from collapsing deep inside large holes and stops a single
    // specular highlight from tunnelling across the whole region before surrounding context advances
    return (0.25 + 0.75 * C) * (0.22 + Math.min(1, D));
  };

  // Seed initial fill front
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (isBoundary(x, y)) {
        const i = y * w + x;
        const g = ++curGen[i];
        heap.push(computePriority(x, y), i, g);
      }
    }
  }

  // Reusable per-step buffers for exact masked RGBA SSD
  const kOff = new Int32Array(P2);
  const kR = new Uint8Array(P2);
  const kG = new Uint8Array(P2);
  const kB = new Uint8Array(P2);
  const kA = new Uint8Array(P2);
  const kW = new Float32Array(P2);

  // Reusable top-K coarse shortlist buffers
  const TOP_GLOBAL = 28;
  const TOP_LOCAL = 16;
  const topIdx = new Int32Array(TOP_GLOBAL);
  const topScore = new Float64Array(TOP_GLOBAL);
  const locIdx = new Int32Array(TOP_LOCAL);
  const locScore = new Float64Array(TOP_LOCAL);
  const fineCands = new Int32Array(TOP_GLOBAL + TOP_LOCAL + 32);
  const seenStamp = new Int32Array(N);
  let stepStamp = 0;

  const invDiag = 1 / Math.hypot(w, h);
  // Additive + multiplicative spatial locality: keeps smooth gradients (sky, water) anchored to nearby pixels
  // instead of jumping across the photo, while still letting strong structural matches win when needed.
  const proxWeight = atEdge ? 0.25 : 0.10;
  const proxAdd = atEdge ? 220 : 45;
  // a place pasted again elsewhere costs more each time (up to REUSE_CAP times): the same rock or ledge stamped
  // over and over showed as a pattern. Carrying on a copy already begun is no repeat (a large piece copied
  // whole is what makes a fill look real), so the cost is counted per place a source is pasted to
  const reuseWeight = REUSE_WEIGHT;
  const reusePen = (u: number) => (u < REUSE_CAP ? u : REUSE_CAP);
  /** the places the source cell of (sx, sy) was pasted to other than the one pasting it to (px, py) carries on */
  const repeats = (sx: number, sy: number, px: number, py: number) => {
    const cell = cellOf(sx, sy), u = placed[cell];
    return u && samePlace(cell, sx, sy, px, py) ? u - 1 : u;
  };
  const localR = Math.max(40, 5 * R);
  const refineR = Math.min(4, Math.ceil(gridStride / 2));
  // On crop-edge extensions, constrain search around each boundary pixel so the top edge stays in the upper
  // part of the image rather than borrowing look-alike colours from the opposite side (e.g. lake reflections).
  const maxDistToKnown = atEdge ? maxHoleDist(origMask, w, h) : 0;
  const edgeSearchR = atEdge ? Math.max(128, Math.min(280, Math.round(maxDistToKnown * 3.2))) : Infinity;
  const edgeSearchR2 = edgeSearchR * edgeSearchR;
  // Commit only the well-anchored inner core of each winning patch so outer patch corners never overshoot edges
  const commitR = Math.max(2, R - 2);

  // Quadrant accumulators for the current target patch (known pixels + coarse colour guide for unfilled pixels)
  const tqR = new Float64Array(4), tqG = new Float64Array(4), tqB = new Float64Array(4), tqN = new Int32Array(4);
  const gqR = new Float64Array(4), gqG = new Float64Array(4), gqB = new Float64Array(4), gqN = new Float64Array(4);
  const qAct = new Int32Array(4);
  // Per quadrant, for the exact comparison: the sums of the guide over its unfilled pixels and their count, the
  // target's mean with them (known pixels as they are, unfilled ones by the guide) and the trusted share of guide in it
  const rqR = new Float64Array(4), rqG = new Float64Array(4), rqB = new Float64Array(4), rqN = new Int32Array(4);
  const xqR = new Float64Array(4), xqG = new Float64Array(4), xqB = new Float64Array(4), xqF = new Float64Array(4);
  const qTR = new Float64Array(4), qTG = new Float64Array(4), qTB = new Float64Array(4), qTW = new Float64Array(4);
  let hasGuide = false;

  let filled = 0;
  let lastProgressAt = 0;

  const evalExact = (s: number, sx: number, sy: number, px: number, py: number, kLen: number, invW: number, limit: number): number => {
    const dx = sx - px, dy = sy - py;
    const distNorm = Math.hypot(dx, dy) * invDiag;
    const u = repeats(sx, sy, px, py);
    const penalty = (1 + proxWeight * distNorm) * (1 + reuseWeight * reusePen(u));
    let addCost = proxAdd * distNorm;
    // (by quadrant rather than over the whole patch: where in the patch a line of mortar or a horizon lies counts)
    if (hasGuide) {
      for (let q = 0; q < 4; q++) {
        const f = xqF[q];
        if (!f) continue;
        const qx = q === 0 || q === 2 ? sx - R : sx, qy = q < 2 ? sy - R : sy;
        const dr = xqR[q] - quadMean(satR, qx, qy), dg = xqG[q] - quadMean(satG, qx, qy), db = xqB[q] - quadMean(satB, qx, qy);
        addCost += GUIDE_W * f * (dr * dr + dg * dg + db * db);
      }
    }
    if (addCost >= limit) return Infinity;
    const rawLimit = (limit - addCost) / (penalty * invW);
    let d = 0;
    for (let m = 0; m < kLen; m++) {
      const b = (s + kOff[m]) * 4;
      const e0 = kR[m] - orig[b];
      const e1 = kG[m] - orig[b + 1];
      const e2 = kB[m] - orig[b + 2];
      const e3 = kA[m] - orig[b + 3];
      d += (e0 * e0 + e1 * e1 + e2 * e2 + e3 * e3) * kW[m];
      if (d >= rawLimit) return Infinity;
    }
    return d * invW * penalty + addCost;
  };

  while (filled < totalHole) {
    const p = heap.pop(curGen, state);
    if (p < 0) break;
    const px = p % w, py = (p - px) / w;

    // 1. Gather known/filled pixels inside target patch Ψ_p, 4-quadrant means, and Ashikhmin coherent shifts
    let kLen = 0, wSum = 0, cSum = 0, cDen = 0;
    let ugN = 0;
    tqR.fill(0); tqG.fill(0); tqB.fill(0); tqN.fill(0);
    gqR.fill(0); gqG.fill(0); gqB.fill(0); gqN.fill(0);
    rqR.fill(0); rqG.fill(0); rqB.fill(0); rqN.fill(0);
    let fineN = 0;
    stepStamp++;

    for (let dy = -R; dy <= R; dy++) {
      const ty = py + dy;
      if (ty < 0 || ty >= h) continue;
      const row = ty * w;
      const topQ = dy <= 0, botQ = dy >= 0;
      for (let dx = -R; dx <= R; dx++) {
        const tx = px + dx;
        if (tx < 0 || tx >= w) continue;
        const ti = row + tx;
        const st = state[ti];
        if (st === 2) continue;
        cDen++;
        const leftQ = dx <= 0, rightQ = dx >= 0;
        if (st !== 0 && st !== 3) {
          if (guide) {
            const gi = ti * 3;
            const t = trust![ti];
            const gr = guide[gi], gg = guide[gi + 1], gb = guide[gi + 2];
            ugN++;
            // (the quadrants take the guide by its trust)
            const tr = gr * t, tg = gg * t, tb = gb * t;
            if (topQ && leftQ) { gqR[0] += tr; gqG[0] += tg; gqB[0] += tb; gqN[0] += t; rqR[0] += gr; rqG[0] += gg; rqB[0] += gb; rqN[0]++; }
            if (topQ && rightQ) { gqR[1] += tr; gqG[1] += tg; gqB[1] += tb; gqN[1] += t; rqR[1] += gr; rqG[1] += gg; rqB[1] += gb; rqN[1]++; }
            if (botQ && leftQ) { gqR[2] += tr; gqG[2] += tg; gqB[2] += tb; gqN[2] += t; rqR[2] += gr; rqG[2] += gg; rqB[2] += gb; rqN[2]++; }
            if (botQ && rightQ) { gqR[3] += tr; gqG[3] += tg; gqB[3] += tb; gqN[3] += t; rqR[3] += gr; rqG[3] += gg; rqB[3] += gb; rqN[3]++; }
          }
          continue;
        }

        cSum += conf[ti];
        const o = ti * 4;
        const r = img[o], g = img[o + 1], b = img[o + 2], a = img[o + 3];
        // Anchor more strongly to original pixels than to already-synthesized ones
        const wt = spatialW[(dy + R) * P + (dx + R)] * (st === 0 ? 1.5 : 1.0);
        kOff[kLen] = dy * w + dx;
        kR[kLen] = r; kG[kLen] = g; kB[kLen] = b; kA[kLen] = a; kW[kLen] = wt;
        kLen++;
        wSum += wt;

        if (topQ && leftQ) { tqR[0] += r; tqG[0] += g; tqB[0] += b; tqN[0]++; }
        if (topQ && rightQ) { tqR[1] += r; tqG[1] += g; tqB[1] += b; tqN[1]++; }
        if (botQ && leftQ) { tqR[2] += r; tqG[2] += g; tqB[2] += b; tqN[2]++; }
        if (botQ && rightQ) { tqR[3] += r; tqG[3] += g; tqB[3] += b; tqN[3]++; }

        // Ashikhmin (2001) coherent candidate: if this pixel came from source sq, try the shifted patch centre
        if (st === 3 && fineN < 24) {
          const sq = srcOf[ti];
          if (sq >= 0) {
            const sqx = sq % w, sqy = (sq - sqx) / w;
            const csx = sqx - dx, csy = sqy - dy;
            if (csx >= R && csx < w - R && csy >= R && csy < h - R) {
              const cdx = csx - px, cdy = csy - py;
              const cs = csy * w + csx;
              if (cdx * cdx + cdy * cdy <= edgeSearchR2 && valid[cs] && seenStamp[cs] !== stepStamp) {
                seenStamp[cs] = stepStamp;
                fineCands[fineN++] = cs;
              }
            }
          }
        }
      }
    }

    if (!kLen) { state[p] = 2; origMask[p] = LEFT; continue; }
    const invW = 1 / wSum;
    const patchConf = cDen ? cSum / cDen : 0.1;
    hasGuide = !!(guide && ugN > 0);

    // Prepare active quadrant target vectors (using known pixels, supplemented softly by guide on unfilled quadrants)
    let actN = 0, actW = 0;
    for (let q = 0; q < 4; q++) {
      const kn = tqN[q], gn = gqN[q];
      if (kn > 0 || gn > 1e-3) {
        qAct[actN] = q * 3;
        const gw = gn * 0.45;
        const den = kn + gw;
        qTR[actN] = (tqR[q] + gqR[q] * 0.45) / den;
        qTG[actN] = (tqG[q] + gqG[q] * 0.45) / den;
        qTB[actN] = (tqB[q] + gqB[q] * 0.45) / den;
        qTW[actN] = kn + gw;
        actW += kn + gw;
        actN++;
      }
    }
    const invActW = actW > 0 ? 1 / actW : 1;
    if (hasGuide) {
      for (let q = 0; q < 4; q++) {
        const cnt = tqN[q] + rqN[q];
        if (!cnt || !rqN[q]) { xqF[q] = 0; continue; }
        xqR[q] = (tqR[q] + rqR[q]) / cnt; xqG[q] = (tqG[q] + rqG[q]) / cnt; xqB[q] = (tqB[q] + rqB[q]) / cnt;
        xqF[q] = gqN[q] / cnt;
      }
    }

    // 2A. Global deterministic coarse scan over 4-quadrant descriptors (clamped to edgeSearchR on edge extensions)
    let topN = 0;
    let worstTop = Infinity;
    const scanGlobal = (limitR2: number) => {
      for (let i = 0; i < gridN; i++) {
        const sx = gridX[i], sy = gridY[i];
        const ddx = sx - px, ddy = sy - py;
        const d2 = ddx * ddx + ddy * ddy;
        if (d2 > limitR2) continue;
        const f = i * 12;
        let cd = 0;
        for (let a = 0; a < actN; a++) {
          const qf = f + qAct[a];
          const dr = qTR[a] - gridFeat[qf];
          const dg = qTG[a] - gridFeat[qf + 1];
          const db = qTB[a] - gridFeat[qf + 2];
          cd += (dr * dr + dg * dg + db * db) * qTW[a];
        }
        const distNorm = Math.sqrt(d2) * invDiag;
        const u = repeats(sx, sy, px, py);
        const sc = (cd * invActW) * (1 + proxWeight * distNorm) * (1 + reuseWeight * reusePen(u)) + proxAdd * distNorm;
        if (topN < TOP_GLOBAL) {
          let j = topN++;
          while (j > 0 && topScore[j - 1] > sc) { topScore[j] = topScore[j - 1]; topIdx[j] = topIdx[j - 1]; j--; }
          topScore[j] = sc; topIdx[j] = gridIdx[i];
          worstTop = topScore[topN - 1];
        } else if (sc < worstTop) {
          let j = TOP_GLOBAL - 1;
          while (j > 0 && topScore[j - 1] > sc) { topScore[j] = topScore[j - 1]; topIdx[j] = topIdx[j - 1]; j--; }
          topScore[j] = sc; topIdx[j] = gridIdx[i];
          worstTop = topScore[TOP_GLOBAL - 1];
        }
      }
    };
    scanGlobal(edgeSearchR2);
    if (!topN && edgeSearchR2 < Infinity) scanGlobal(Infinity);
    for (let i = 0; i < topN; i++) {
      const s = topIdx[i];
      if (seenStamp[s] !== stepStamp) { seenStamp[s] = stepStamp; fineCands[fineN++] = s; }
    }

    // 2B. Local stride-2 scan around p when the global grid is coarser than stride 2
    if (gridStride > 2) {
      let locN = 0, worstLoc = Infinity;
      const lx0 = Math.max(R, px - localR), lx1 = Math.min(w - 1 - R, px + localR);
      const ly0 = Math.max(R, py - localR), ly1 = Math.min(h - 1 - R, py + localR);
      for (let sy = ly0; sy <= ly1; sy += 2) {
        const row = sy * w;
        for (let sx = lx0; sx <= lx1; sx += 2) {
          const s = row + sx;
          if (!valid[s] || seenStamp[s] === stepStamp) continue;
          let cd = 0;
          for (let a = 0; a < actN; a++) {
            const q = qAct[a] / 3;
            const qx = q === 0 || q === 2 ? sx - R : sx;
            const qy = q === 0 || q === 1 ? sy - R : sy;
            const dr = qTR[a] - quadMean(satR, qx, qy);
            const dg = qTG[a] - quadMean(satG, qx, qy);
            const db = qTB[a] - quadMean(satB, qx, qy);
            cd += (dr * dr + dg * dg + db * db) * qTW[a];
          }
          const distNorm = Math.hypot(sx - px, sy - py) * invDiag;
          const u = repeats(sx, sy, px, py);
          const sc = (cd * invActW) * (1 + proxWeight * distNorm) * (1 + reuseWeight * reusePen(u)) + proxAdd * distNorm;
          if (locN < TOP_LOCAL) {
            let j = locN++;
            while (j > 0 && locScore[j - 1] > sc) { locScore[j] = locScore[j - 1]; locIdx[j] = locIdx[j - 1]; j--; }
            locScore[j] = sc; locIdx[j] = s;
            worstLoc = locScore[locN - 1];
          } else if (sc < worstLoc) {
            let j = TOP_LOCAL - 1;
            while (j > 0 && locScore[j - 1] > sc) { locScore[j] = locScore[j - 1]; locIdx[j] = locIdx[j - 1]; j--; }
            locScore[j] = sc; locIdx[j] = s;
            worstLoc = locScore[TOP_LOCAL - 1];
          }
        }
      }
      for (let i = 0; i < locN; i++) {
        const s = locIdx[i];
        if (seenStamp[s] !== stepStamp) { seenStamp[s] = stepStamp; fineCands[fineN++] = s; }
      }
    }

    // 3. Exact weighted RGBA SSD evaluation on the shortlisted candidates, keeping top 3 for integer refinement
    let bestS = -1, bestD = Infinity;
    let win0 = -1, win1 = -1, win2 = -1;
    let wd0 = Infinity, wd1 = Infinity, wd2 = Infinity;
    for (let i = 0; i < fineN; i++) {
      const s = fineCands[i], sx = s % w, sy = (s - sx) / w;
      const sc = evalExact(s, sx, sy, px, py, kLen, invW, wd2);
      if (sc < wd0) { wd2 = wd1; win2 = win1; wd1 = wd0; win1 = win0; wd0 = sc; win0 = s; }
      else if (sc < wd1) { wd2 = wd1; win2 = win1; wd1 = sc; win1 = s; }
      else if (sc < wd2) { wd2 = sc; win2 = s; }
    }
    bestS = win0; bestD = wd0;

    // 4. Deterministic local integer refinement around the top 3 winners to lock exact edge/texture phase
    const winners = [win0, win1, win2];
    for (let wi = 0; wi < 3; wi++) {
      const ws = winners[wi];
      if (ws < 0) continue;
      const wx = ws % w, wy = (ws - wx) / w;
      const rx0 = Math.max(R, wx - refineR), rx1 = Math.min(w - 1 - R, wx + refineR);
      const ry0 = Math.max(R, wy - refineR), ry1 = Math.min(h - 1 - R, wy + refineR);
      for (let sy = ry0; sy <= ry1; sy++) {
        const row = sy * w;
        for (let sx = rx0; sx <= rx1; sx++) {
          const s = row + sx;
          if (!valid[s] || seenStamp[s] === stepStamp) continue;
          seenStamp[s] = stepStamp;
          const sc = evalExact(s, sx, sy, px, py, kLen, invW, bestD);
          if (sc < bestD) { bestD = sc; bestS = s; }
        }
      }
    }

    if (bestS < 0) bestS = gridIdx[0];
    const bsx = bestS % w, bsy = (bestS - bsx) / w;
    {
      const cell = cellOf(bsx, bsy);
      if (placed[cell] < KEEP && !samePlace(cell, bsx, bsy, px, py)) {
        const o = cell * KEEP + placed[cell]++;
        placeDx[o] = px - bsx; placeDy[o] = py - bsy;
      }
    }

    // 5. Copy unknown pixels in the inner core of Ψ_p from the winning source patch
    const nextConf = Math.max(0.05, patchConf * 0.92);
    for (let dy = -commitR; dy <= commitR; dy++) {
      const ty = py + dy;
      if (ty < 0 || ty >= h) continue;
      const row = ty * w;
      const srow = (bsy + dy) * w + bsx;
      for (let dx = -commitR; dx <= commitR; dx++) {
        const tx = px + dx;
        if (tx < 0 || tx >= w) continue;
        const ti = row + tx;
        if (state[ti] !== 1) continue;
        const si = srow + dx;
        const o = ti * 4, so = si * 4;
        const r = orig[so], g = orig[so + 1], b = orig[so + 2], a = orig[so + 3];
        img[o] = r; img[o + 1] = g; img[o + 2] = b; img[o + 3] = a;
        luma[ti] = 0.299 * r + 0.587 * g + 0.114 * b;
        state[ti] = 3;
        conf[ti] = nextConf;
        srcOf[ti] = si;
        filled++;
      }
    }

    // 6. Update the priorities of the front pixels whose patch overlaps the updated core (their confidence
    // counts every pixel of their patch)
    const dep = commitR + Math.max(R, 3);
    const uy0 = Math.max(0, py - dep), uy1 = Math.min(h - 1, py + dep);
    const ux0 = Math.max(0, px - dep), ux1 = Math.min(w - 1, px + dep);
    for (let y = uy0; y <= uy1; y++) {
      for (let x = ux0; x <= ux1; x++) {
        if (isBoundary(x, y)) {
          const i = y * w + x;
          const g = ++curGen[i];
          heap.push(computePriority(x, y), i, g);
        }
      }
    }

    if (filled - lastProgressAt >= 256 || filled === totalHole) {
      lastProgressAt = filled;
      onProgress(Math.min(1, filled / totalHole));
    }
  }

  // what nothing reached (excluded pixels all around) stays a hole: marked, not passed off as filled
  if (filled < totalHole) for (let i = 0; i < N; i++) if (state[i] === 1) origMask[i] = LEFT;
  return { orig, srcOf };
}

/**
 * The colour guide inside the hole, and how far each of its pixels is trusted (0..1). Three estimates, each with
 * how uncertain it is (a variance per channel), are averaged by how sure each one is:
 * - the pull-push of the colours around (a smooth mean of the whole border), as uncertain as those colours spread;
 * - along the row, between the picture left and right of the hole: sure where both sides agree, so a horizon or a
 *   line of mortar carries straight across instead of being mixed with what lies above and below it;
 * - along the column, between the picture above and below, the same for upright edges (a trunk, a post).
 */
function colourGuide(orig: Uint8ClampedArray, mask: Uint8Array, w: number, h: number): { guide: Float32Array; trust: Float32Array } {
  const N = w * h;
  const guide = new Float32Array(N * 3), sq = new Float32Array(N * 3), gwt = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (mask[i] !== 0) continue;
    const o = i * 4, g = i * 3;
    guide[g] = orig[o]; guide[g + 1] = orig[o + 1]; guide[g + 2] = orig[o + 2];
    sq[g] = orig[o] * orig[o]; sq[g + 1] = orig[o + 1] * orig[o + 1]; sq[g + 2] = orig[o + 2] * orig[o + 2];
    gwt[i] = 1;
  }
  // (the pull-push takes the weights over as it fills them in: a copy for the second one)
  const gwt2 = gwt.slice();
  pullPush3(guide, gwt, w, h);
  pullPush3(sq, gwt2, w, h);
  // from here: guide holds the sums of estimate × weight, den the sums of weights (the inverse uncertainties)
  const den = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (mask[i] === 0) continue;
    const g = i * 3;
    const v = Math.max(0, (sq[g] - guide[g] * guide[g] + sq[g + 1] - guide[g + 1] * guide[g + 1] + sq[g + 2] - guide[g + 2] * guide[g + 2]) / 3);
    const wt = 1 / (v + 1);
    guide[g] *= wt; guide[g + 1] *= wt; guide[g + 2] *= wt;
    den[i] = wt;
  }
  // the picture's colour next to the end of a run of hole along a line: the mean of up to 3 × 3 known pixels there,
  // and their spread
  const side = new Float32Array(4);
  const sample = (x: number, y: number, ax: number, ay: number): boolean => {
    let n = 0, s0 = 0, s1 = 0, s2 = 0, q = 0;
    for (let a = 0; a < 3; a++) {
      for (let b = -1; b <= 1; b++) {
        const xx = x + ax * a + ay * b, yy = y + ay * a + ax * b;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const i = yy * w + xx;
        if (mask[i] !== 0) continue;
        const o = i * 4;
        s0 += orig[o]; s1 += orig[o + 1]; s2 += orig[o + 2];
        q += orig[o] * orig[o] + orig[o + 1] * orig[o + 1] + orig[o + 2] * orig[o + 2];
        n++;
      }
    }
    if (!n) return false;
    side[0] = s0 / n; side[1] = s1 / n; side[2] = s2 / n;
    side[3] = Math.max(0, q / n - (side[0] * side[0] + side[1] * side[1] + side[2] * side[2])) / 3;
    return true;
  };
  const A = new Float32Array(4), B = new Float32Array(4);
  // one line (a row: step 1; a column: step w), from its first pixel `start`, `len` long
  const line = (start: number, step: number, len: number, ax: number, ay: number) => {
    for (let t = 0; t < len;) {
      if (mask[start + t * step] === 0) { t++; continue; }
      const t0 = t;
      while (t < len && mask[start + t * step] !== 0) t++;
      const t1 = t - 1;
      // (the coordinates of the pixels just before and after the run)
      const i0 = start + (t0 - 1) * step, i1 = start + (t1 + 1) * step;
      const hasA = t0 > 0 && sample(i0 % w, (i0 / w) | 0, -ax, -ay) && (A.set(side), true);
      const hasB = t1 < len - 1 && sample(i1 % w, (i1 / w) | 0, ax, ay) && (B.set(side), true);
      if (!hasA && !hasB) continue;
      let d2 = 0;
      if (hasA && hasB) d2 = ((A[0] - B[0]) ** 2 + (A[1] - B[1]) ** 2 + (A[2] - B[2]) ** 2) / 3;
      for (let k = t0; k <= t1; k++) {
        const i = start + k * step, g = i * 3;
        let c0: number, c1: number, c2: number, v: number;
        if (hasA && hasB) {
          const f = (k - t0 + 1) / (t1 - t0 + 2);
          c0 = A[0] + (B[0] - A[0]) * f; c1 = A[1] + (B[1] - A[1]) * f; c2 = A[2] + (B[2] - A[2]) * f;
          // (as unsure as the two ends disagree, most so halfway)
          v = d2 * 4 * f * (1 - f) + (A[3] + B[3]) / 2;
        } else {
          const E = hasA ? A : B;
          c0 = E[0]; c1 = E[1]; c2 = E[2];
          // (one end only: nothing to say the line goes on as it began)
          v = E[3] + GUIDE_ONE_SIDE;
        }
        const wt = 1 / (v + 1);
        guide[g] += c0 * wt; guide[g + 1] += c1 * wt; guide[g + 2] += c2 * wt;
        den[i] += wt;
      }
    }
  };
  for (let y = 0; y < h; y++) line(y * w, 1, w, 1, 0);
  for (let x = 0; x < w; x++) line(x, w, h, 0, 1);
  const trust = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    if (mask[i] === 0) continue;
    const g = i * 3, d = den[i];
    guide[g] /= d; guide[g + 1] /= d; guide[g + 2] /= d;
    // (the uncertainty of the average of estimates weighted so)
    const v = Math.max(0, 1 / d - 1);
    trust[i] = GUIDE_SPREAD / (GUIDE_SPREAD + v);
  }
  return { guide, trust };
}

/* ---------------- gradient-domain blending of the copied pieces ---------------- */

/** Most unknowns the blend solves at once; beyond it (a huge area) the cheaper seam membrane is used. */
const BLEND_MAX = 1_000_000;
/** A border pixel the copied piece disagrees with by more than this (a misplaced edge) is not blended across. */
const BLEND_MISMATCH = 56;
/** How strongly each pixel keeps its copied value (a small pull: corrections still spread across the area). */
const BLEND_KEEP = 1e-4;
/** Most steps of the blend's solver (each with a multigrid cycle: a few tens settle an area of any size). */
const BLEND_ITERATIONS = 100;

/**
 * The filled area is a patchwork of pieces copied from different places: each piece is right in itself, but next
 * to its neighbour it may be a few levels lighter or darker, which shows as a mosaic of small squares on smooth
 * areas (water, sky), and as a step along the border of the area. The copied pieces keep their texture (the
 * differences between neighbouring pixels) while the pieces themselves are shifted in tone to fit together and
 * the surroundings: the classic gradient-domain (Poisson) blend, solved for the whole area.
 *
 * Between two pixels copied from different places, the difference wanted is the average of what each source has
 * there; across the border, what the piece's source has next to it, so that the area meets the real pixels
 * smoothly. Where a piece disagrees with the real pixel next to it by a lot (an edge that does not line up), that
 * border is left as it is: blended, it would smear the colour of the edge into the area.
 */
function blendPieces(
  img: Uint8ClampedArray, w: number, h: number, mask: Uint8Array, srcOf: Int32Array, orig: Uint8ClampedArray, onProgress?: Progress,
): boolean {
  // the unknowns, numbered within the box around them (the region around a thin area can be the whole photo:
  // arrays of its size took gigabytes)
  let bx0 = w, by0 = h, bx1 = -1, by1 = -1, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (mask[y * w + x] !== 1) continue;
    n++;
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  if (!n) return true;
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  if (n > BLEND_MAX || bw * bh > SEAM_BOX_MAX) return false;
  const loc = (p: number) => { const px = p % w; return ((p - px) / w - by0) * bw + px - bx0; };
  const id = new Int32Array(bw * bh).fill(-1);
  const pix = new Int32Array(n);
  for (let y = by0, k = 0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
    const i = y * w + x;
    if (mask[i] === 1) { id[(y - by0) * bw + x - bx0] = k; pix[k++] = i; }
  }

  // the 4 neighbours of each unknown: another unknown (its number), or none (-1); known neighbours go to the
  // right-hand side
  const nb = new Int32Array(n * 4).fill(-1);
  const diag = new Float32Array(n);
  const rhs = new Float32Array(n * 3);
  // the colour a piece's source has at (x, y) shifted by its offset, if that source pixel is a real one
  const srcAt = (p: number, q: number, out: Float32Array) => {
    const s = srcOf[p];
    if (s < 0) return false;
    const px = p % w, py = (p - px) / w, sx = s % w, sy = (s - sx) / w;
    const qx = q % w, qy = (q - qx) / w;
    const tx = qx + sx - px, ty = qy + sy - py;
    if (tx < 0 || ty < 0 || tx >= w || ty >= h) return false;
    const t = ty * w + tx;
    if (mask[t] !== 0) return false;
    out[0] = orig[t * 4]; out[1] = orig[t * 4 + 1]; out[2] = orig[t * 4 + 2];
    return true;
  };
  const a = new Float32Array(3), b = new Float32Array(3), c = new Float32Array(3), e = new Float32Array(3);
  // the steps the border wants, summed per unknown (spread over the area below, if it is one part)
  const step = new Float32Array(n * 3), stepN = new Uint8Array(n);
  // unknowns with a border they are held to (the others, excluded pixels or misplaced edges all around, only
  // keep their own tone)
  const held = new Uint8Array(n);
  const sameSource = (p: number, q: number) => {
    const sp = srcOf[p], sq = srcOf[q];
    return sp >= 0 && sq >= 0 && sp - p === sq - q;
  };
  for (let k = 0; k < n; k++) {
    const p = pix[k], px = p % w, py = (p - px) / w;
    let d = BLEND_KEEP;
    const r = k * 3;
    rhs[r] = BLEND_KEEP * img[p * 4]; rhs[r + 1] = BLEND_KEEP * img[p * 4 + 1]; rhs[r + 2] = BLEND_KEEP * img[p * 4 + 2];
    for (let dir = 0; dir < 4; dir++) {
      const qx = px + (dir === 0 ? -1 : dir === 1 ? 1 : 0), qy = py + (dir === 2 ? -1 : dir === 3 ? 1 : 0);
      if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
      const q = qy * w + qx, mq = mask[q];
      // (excluded, or left unfilled: no picture to meet)
      if (mq !== 0 && mq !== 1) continue;
      if (mq === 1) {
        // inside: the difference the copied pieces want here
        let g0: number, g1: number, g2: number;
        if (sameSource(p, q) || srcOf[p] < 0 && srcOf[q] < 0) {
          g0 = img[p * 4] - img[q * 4]; g1 = img[p * 4 + 1] - img[q * 4 + 1]; g2 = img[p * 4 + 2] - img[q * 4 + 2];
        } else {
          let cnt = 0, off = 0; g0 = g1 = g2 = 0;
          // p's source around q, and q's source around p; and how far each is from what the other piece put there
          if (srcAt(p, p, a) && srcAt(p, q, b)) {
            g0 += a[0] - b[0]; g1 += a[1] - b[1]; g2 += a[2] - b[2]; cnt++;
            off = Math.max(off, Math.abs(img[q * 4] - b[0]), Math.abs(img[q * 4 + 1] - b[1]), Math.abs(img[q * 4 + 2] - b[2]));
          }
          if (srcAt(q, p, c) && srcAt(q, q, e)) {
            g0 += c[0] - e[0]; g1 += c[1] - e[1]; g2 += c[2] - e[2]; cnt++;
            off = Math.max(off, Math.abs(img[p * 4] - c[0]), Math.abs(img[p * 4 + 1] - c[1]), Math.abs(img[p * 4 + 2] - c[2]));
          }
          // two pieces that disagree this much here (a brick's edge against its mortar) meet at an edge, not at a
          // step of tone: not blended across (the same both ways, the system stays symmetric). Blended, the
          // difference was spread over both as a smeared blob, a pattern's lines broken by soft patches
          if (off > BLEND_MISMATCH) continue;
          if (cnt) { g0 /= cnt; g1 /= cnt; g2 /= cnt; }
          else { g0 = img[p * 4] - img[q * 4]; g1 = img[p * 4 + 1] - img[q * 4 + 1]; g2 = img[p * 4 + 2] - img[q * 4 + 2]; }
        }
        nb[k * 4 + dir] = id[loc(q)];
        d += 1;
        rhs[r] += g0; rhs[r + 1] += g1; rhs[r + 2] += g2;
        continue;
      }
      // across the border: meet the real pixel as the piece's own source would
      if (!srcAt(p, q, b) || !srcAt(p, p, a)) continue;
      const o = q * 4;
      if (Math.max(Math.abs(orig[o] - b[0]), Math.abs(orig[o + 1] - b[1]), Math.abs(orig[o + 2] - b[2])) > BLEND_MISMATCH) continue;
      d += 1;
      held[k] = 1;
      rhs[r] += a[0] - b[0] + orig[o];
      rhs[r + 1] += a[1] - b[1] + orig[o + 1];
      rhs[r + 2] += a[2] - b[2] + orig[o + 2];
      // (the step the border wants here, for the start below)
      step[r] += orig[o] - b[0]; step[r + 1] += orig[o + 1] - b[1]; step[r + 2] += orig[o + 2] - b[2];
      stepN[k]++;
    }
    diag[k] = d;
  }

  // the start: the copied picture with the border's steps spread smoothly over the area (a pyramid fill). That is
  // most of the slow, smooth part of the answer, left to the solver below it took hundreds of steps to settle.
  // Only for a single connected part held to its border: the spread steps of one part reach a separate one too,
  // and the solver, stopped after its limit of steps, left that one tinted by them
  let parts = 0, anyHeld = 0;
  const seen = new Uint8Array(n), queue = new Int32Array(n);
  for (let k0 = 0; k0 < n && parts < 2; k0++) {
    if (seen[k0]) continue;
    parts++;
    let head = 0, tail = 0;
    seen[k0] = 1; queue[tail++] = k0;
    while (head < tail) {
      const k = queue[head++];
      anyHeld |= held[k];
      for (let dir = 0; dir < 4; dir++) {
        const j = nb[k * 4 + dir];
        if (j >= 0 && !seen[j]) { seen[j] = 1; queue[tail++] = j; }
      }
    }
  }
  const x = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) {
    const o = pix[k] * 4;
    x[k * 3] = img[o]; x[k * 3 + 1] = img[o + 1]; x[k * 3 + 2] = img[o + 2];
  }
  if (parts === 1 && anyHeld) {
    const field = new Float32Array(bw * bh * 3), fieldN = new Float32Array(bw * bh);
    for (let k = 0; k < n; k++) {
      const cnt = stepN[k];
      if (!cnt) continue;
      const f = loc(pix[k]);
      field[f * 3] = step[k * 3] / cnt; field[f * 3 + 1] = step[k * 3 + 1] / cnt; field[f * 3 + 2] = step[k * 3 + 2] / cnt;
      fieldN[f] = 1;
    }
    pullPush3(field, fieldN, bw, bh);
    for (let k = 0; k < n; k++) {
      const f = loc(pix[k]) * 3;
      x[k * 3] += field[f]; x[k * 3 + 1] += field[f + 1]; x[k * 3 + 2] += field[f + 2];
    }
  }

  // conjugate gradients, the three channels together, each step preconditioned by a multigrid cycle: plain
  // steps settle the seams between pieces at once, but a tone shift across a large area only spreads a pixel
  // further each step, and stopped after a limit of them it was left as a darker or lighter blob in the middle
  const levels = blendLevels(n, diag, nb, pix, w, bx0, by0);
  const mul = (v: Float32Array, out: Float32Array) => {
    for (let k = 0; k < n; k++) {
      const d = diag[k], o = k * 3;
      let s0 = d * v[o], s1 = d * v[o + 1], s2 = d * v[o + 2];
      for (let dir = 0; dir < 4; dir++) {
        const j = nb[k * 4 + dir];
        if (j < 0) continue;
        s0 -= v[j * 3]; s1 -= v[j * 3 + 1]; s2 -= v[j * 3 + 2];
      }
      out[o] = s0; out[o + 1] = s1; out[o + 2] = s2;
    }
  };
  const res = new Float32Array(n * 3), z = new Float32Array(n * 3), dirv = new Float32Array(n * 3), Ad = new Float32Array(n * 3);
  mul(x, Ad);
  for (let i = 0; i < n * 3; i++) res[i] = rhs[i] - Ad[i];
  vCycle(levels, 0, res, z);
  let rz0 = 0, rz1 = 0, rz2 = 0;
  for (let i = 0; i < n * 3; i += 3) {
    dirv[i] = z[i]; dirv[i + 1] = z[i + 1]; dirv[i + 2] = z[i + 2];
    rz0 += res[i] * z[i]; rz1 += res[i + 1] * z[i + 1]; rz2 += res[i + 2] * z[i + 2];
  }
  // (done when the steps no longer move any pixel by more than a small fraction of a level)
  const tol = (rz0 + rz1 + rz2) * 1e-8;
  for (let it = 0; it < BLEND_ITERATIONS; it++) {
    if (rz0 + rz1 + rz2 <= tol) break;
    if (onProgress && it % 4 === 0) onProgress(it / BLEND_ITERATIONS);
    mul(dirv, Ad);
    let p0 = 0, p1 = 0, p2 = 0;
    for (let i = 0; i < n * 3; i += 3) { p0 += dirv[i] * Ad[i]; p1 += dirv[i + 1] * Ad[i + 1]; p2 += dirv[i + 2] * Ad[i + 2]; }
    const a0 = p0 > 0 ? rz0 / p0 : 0, a1 = p1 > 0 ? rz1 / p1 : 0, a2 = p2 > 0 ? rz2 / p2 : 0;
    for (let i = 0; i < n * 3; i += 3) {
      x[i] += a0 * dirv[i]; x[i + 1] += a1 * dirv[i + 1]; x[i + 2] += a2 * dirv[i + 2];
      res[i] -= a0 * Ad[i]; res[i + 1] -= a1 * Ad[i + 1]; res[i + 2] -= a2 * Ad[i + 2];
    }
    vCycle(levels, 0, res, z);
    let n0 = 0, n1 = 0, n2 = 0;
    for (let i = 0; i < n * 3; i += 3) { n0 += res[i] * z[i]; n1 += res[i + 1] * z[i + 1]; n2 += res[i + 2] * z[i + 2]; }
    const b0 = rz0 > 0 ? n0 / rz0 : 0, b1 = rz1 > 0 ? n1 / rz1 : 0, b2 = rz2 > 0 ? n2 / rz2 : 0;
    for (let i = 0; i < n * 3; i += 3) { dirv[i] = z[i] + b0 * dirv[i]; dirv[i + 1] = z[i + 1] + b1 * dirv[i + 1]; dirv[i + 2] = z[i + 2] + b2 * dirv[i + 2]; }
    rz0 = n0; rz1 = n1; rz2 = n2;
  }
  for (let k = 0; k < n; k++) {
    const p = pix[k] * 4, o = k * 3;
    img[p] = x[o]; img[p + 1] = x[o + 1]; img[p + 2] = x[o + 2];
  }
  return true;
}

/**
 * One level of the blend's multigrid: the equations diag·x − Σ wt·x(neighbour) = b, on cells of a grid with up to 4
 * neighbours each (left, right, up, down; -1 none). `wt` is null on the finest level, where every link weighs 1.
 */
interface BlendLevel {
  n: number;
  diag: Float32Array;
  nb: Int32Array;
  wt: Float32Array | null;
  /** each cell's place on its grid */
  gx: Int32Array;
  gy: Int32Array;
  /** each cell's cell on the next coarser level (null on the coarsest) */
  up: Int32Array | null;
  /** work vectors of the cycle (3 channels), on the coarser levels the cycle's own right-hand side and answer */
  x: Float32Array;
  b: Float32Array;
  r: Float32Array;
}

/** Below this many cells the coarsest level is smoothed only. */
const MG_COARSEST = 64;
/** Damping of the levels' Jacobi smoothing (their equations are diagonally dominant: any below 1 converges). */
const MG_OMEGA = 0.8;

/**
 * The blend's levels: each coarser one merges 2 × 2 cells of the one under it, with its equations summed over them
 * (the Galerkin product with a constant per cell), halved: so summed, a smooth tone shift came out half its size,
 * and halved the coarse grid is the same Laplacian as the fine one (the borders and cut seams of the area kept).
 */
function blendLevels(n: number, diag: Float32Array, nb: Int32Array, pix: Int32Array, w: number, bx0: number, by0: number): BlendLevel[] {
  const gx = new Int32Array(n), gy = new Int32Array(n);
  for (let k = 0; k < n; k++) { const px = pix[k] % w; gx[k] = px - bx0; gy[k] = (pix[k] - px) / w - by0; }
  const levels: BlendLevel[] = [{ n, diag, nb, wt: null, gx, gy, up: null, x: new Float32Array(0), b: new Float32Array(0), r: new Float32Array(n * 3) }];
  for (;;) {
    const f = levels[levels.length - 1];
    if (f.n <= MG_COARSEST) break;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < f.n; k++) {
      const cx = f.gx[k] >> 1, cy = f.gy[k] >> 1;
      if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
    }
    const cw = x1 - x0 + 1, map = new Int32Array(cw * (y1 - y0 + 1)).fill(-1);
    const up = new Int32Array(f.n), cgx = new Int32Array(f.n), cgy = new Int32Array(f.n);
    let m = 0;
    for (let k = 0; k < f.n; k++) {
      const cx = f.gx[k] >> 1, cy = f.gy[k] >> 1, c = (cy - y0) * cw + cx - x0;
      if (map[c] < 0) { map[c] = m; cgx[m] = cx; cgy[m] = cy; m++; }
      up[k] = map[c];
    }
    // (scattered specks hardly merge: no use going coarser, the smoothing settles each of them)
    if (m > 0.8 * f.n) break;
    const cd = new Float32Array(m), cnb = new Int32Array(m * 4).fill(-1), cwt = new Float32Array(m * 4);
    for (let k = 0; k < f.n; k++) {
      const I = up[k];
      cd[I] += f.diag[k];
      for (let dir = 0; dir < 4; dir++) {
        const j = f.nb[k * 4 + dir];
        if (j < 0) continue;
        const v = f.wt ? f.wt[k * 4 + dir] : 1, J = up[j];
        // (a link inside the merged cell; one between two cells keeps its direction on the coarser grid)
        if (J === I) cd[I] -= v;
        else { cnb[I * 4 + dir] = J; cwt[I * 4 + dir] += v; }
      }
    }
    for (let i = 0; i < m; i++) cd[i] *= 0.5;
    for (let i = 0; i < m * 4; i++) cwt[i] *= 0.5;
    f.up = up;
    levels.push({
      n: m, diag: cd, nb: cnb, wt: cwt, gx: cgx.slice(0, m), gy: cgy.slice(0, m), up: null,
      x: new Float32Array(m * 3), b: new Float32Array(m * 3), r: new Float32Array(m * 3),
    });
  }
  return levels;
}

/** r = b − A·x on a level. */
function blendResidual(L: BlendLevel, x: Float32Array, b: Float32Array, r: Float32Array) {
  const { n, diag, nb, wt } = L;
  for (let k = 0, o = 0; k < n; k++, o += 3) {
    const d = diag[k];
    let s0 = b[o] - d * x[o], s1 = b[o + 1] - d * x[o + 1], s2 = b[o + 2] - d * x[o + 2];
    for (let dir = 0; dir < 4; dir++) {
      const j = nb[k * 4 + dir];
      if (j < 0) continue;
      const v = wt ? wt[k * 4 + dir] : 1, q = j * 3;
      s0 += v * x[q]; s1 += v * x[q + 1]; s2 += v * x[q + 2];
    }
    r[o] = s0; r[o + 1] = s1; r[o + 2] = s2;
  }
}

/**
 * x = an approximate solution of level l's equations for b, by a V-cycle from zero: a Jacobi step, the rest of the
 * error (smooth by then) solved on the coarser level and added back, a Jacobi step again. The same steps before and
 * after keep it symmetric, as the conjugate gradients need of a preconditioner.
 */
function vCycle(levels: BlendLevel[], l: number, b: Float32Array, x: Float32Array) {
  const L = levels[l], { n, diag, r } = L;
  const coarsest = l === levels.length - 1;
  const steps = coarsest ? Math.min(40, 8 + Math.round(2 * Math.sqrt(n))) : 1;
  for (let k = 0, o = 0; k < n; k++, o += 3) {
    const q = MG_OMEGA / diag[k];
    x[o] = b[o] * q; x[o + 1] = b[o + 1] * q; x[o + 2] = b[o + 2] * q;
  }
  const smooth = (times: number) => {
    for (let s = 0; s < times; s++) {
      blendResidual(L, x, b, r);
      for (let k = 0, o = 0; k < n; k++, o += 3) {
        const q = MG_OMEGA / diag[k];
        x[o] += r[o] * q; x[o + 1] += r[o + 1] * q; x[o + 2] += r[o + 2] * q;
      }
    }
  };
  smooth(steps - 1);
  if (coarsest) return;
  const C = levels[l + 1], up = L.up!;
  blendResidual(L, x, b, r);
  C.b.fill(0);
  for (let k = 0, o = 0; k < n; k++, o += 3) {
    const c = up[k] * 3;
    C.b[c] += r[o]; C.b[c + 1] += r[o + 1]; C.b[c + 2] += r[o + 2];
  }
  vCycle(levels, l + 1, C.b, C.x);
  for (let k = 0, o = 0; k < n; k++, o += 3) {
    const c = up[k] * 3;
    x[o] += C.x[c]; x[o + 1] += C.x[c + 1]; x[o + 2] += C.x[c + 2];
  }
  smooth(steps);
}

/* ---------------- clamped harmonic seam correction (pull-push membrane) ---------------- */

/**
 * Smoothly bridge subtle brightness/color steps across the original hole border (for example, when filling
 * a smooth sky gradient or extending a crop edge). Computes the clamped difference between original border
 * pixels and what the neighbouring filled patches would have placed there, interpolates it smoothly into
 * the hole with a pull-push pyramid, and decays it with distance on edge extensions to avoid drift.
 */
function harmonizeSeam(
  img: Uint8ClampedArray,
  orig: Uint8ClampedArray,
  w: number,
  h: number,
  mask: Uint8Array,
  srcOf: Int32Array,
  atEdge: boolean,
) {
  // within the box around the hole and the ring of pixels next to it (arrays of the whole region's size took
  // gigabytes around a thin area across a large photo)
  let bx0 = w, by0 = h, bx1 = -1, by1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (mask[y * w + x] !== 1) continue;
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  if (bx1 < 0) return;
  bx0 = Math.max(0, bx0 - 1); by0 = Math.max(0, by0 - 1); bx1 = Math.min(w - 1, bx1 + 1); by1 = Math.min(h - 1, by1 + 1);
  const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
  if (bw * bh > SEAM_BOX_MAX) return;
  const diff = new Float32Array(bw * bh * 3);
  const wt = new Float32Array(bw * bh);
  let seeded = 0;
  const MAX_STEP = 20;

  // Measure the seam step on original pixels immediately adjacent to filled hole pixels
  const dirs = [-1, 1, -w, w];
  const dxs = [-1, 1, 0, 0];
  const dys = [0, 0, -1, 1];
  for (let y = by0; y <= by1; y++) {
    const row = y * w;
    for (let x = bx0; x <= bx1; x++) {
      const q = row + x;
      if (mask[q] !== 0) continue;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let k = 0; k < 4; k++) {
        const nx = x + dxs[k], ny = y + dys[k];
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const p = q + dirs[k];
        if (mask[p] !== 1) continue;
        const sp = srcOf[p];
        if (sp < 0) continue;
        const spx = sp % w, spy = (sp - spx) / w;
        const eqx = spx - dxs[k], eqy = spy - dys[k];
        if (eqx < 0 || eqx >= w || eqy < 0 || eqy >= h) continue;
        const eq = eqy * w + eqx;
        if (mask[eq] !== 0) continue;
        const oq = q * 4, oeq = eq * 4;
        sr += orig[oq] - orig[oeq];
        sg += orig[oq + 1] - orig[oeq + 1];
        sb += orig[oq + 2] - orig[oeq + 2];
        cnt++;
      }
      if (!cnt) continue;
      const l = (y - by0) * bw + x - bx0;
      const dr = sr / cnt, dg = sg / cnt, db = sb / cnt;
      // Ignore sharp high-contrast structural edges where a small phase shift creates a huge spike
      if (Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > 48) {
        wt[l] = 1; // anchor at zero correction
        seeded++;
        continue;
      }
      const o = l * 3;
      diff[o] = Math.max(-MAX_STEP, Math.min(MAX_STEP, dr));
      diff[o + 1] = Math.max(-MAX_STEP, Math.min(MAX_STEP, dg));
      diff[o + 2] = Math.max(-MAX_STEP, Math.min(MAX_STEP, db));
      wt[l] = 1;
      seeded++;
    }
  }
  if (!seeded) return;

  pullPush3(diff, wt, bw, bh);

  // On edge extensions, gently attenuate the correction with distance from the original edge
  let dist: Int32Array | null = null;
  if (atEdge) {
    const lm = new Uint8Array(bw * bh);
    for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) lm[(y - by0) * bw + x - bx0] = mask[y * w + x];
    dist = holeDistances(lm, bw, bh);
  }

  for (let y = by0; y <= by1; y++) for (let x = bx0; x <= bx1; x++) {
    const q = y * w + x;
    if (mask[q] !== 1) continue;
    const l = (y - by0) * bw + x - bx0;
    const atten = dist ? Math.exp(-dist[l] / 40) : 1;
    const o = q * 4, d = l * 3;
    img[o] = img[o] + diff[d] * atten;
    img[o + 1] = img[o + 1] + diff[d + 1] * atten;
    img[o + 2] = img[o + 2] + diff[d + 2] * atten;
  }
}

/** Pull-push pyramid interpolation of a 3-channel field where wt = 0 from boundary seeds where wt = 1. */
export function pullPush3(v: Float32Array, wt: Float32Array, w: number, h: number) {
  const lv: { v: Float32Array; wt: Float32Array; w: number; h: number }[] = [{ v, wt, w, h }];
  while (lv[lv.length - 1].w > 1 || lv[lv.length - 1].h > 1) {
    const f = lv[lv.length - 1];
    const nw = Math.ceil(f.w / 2), nh = Math.ceil(f.h / 2);
    const cv = new Float32Array(nw * nh * 3), cw = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      let sw = 0, a0 = 0, a1 = 0, a2 = 0;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const fx = 2 * x + i, fy = 2 * y + j;
        if (fx >= f.w || fy >= f.h) continue;
        const k = fy * f.w + fx, q = f.wt[k];
        if (!q) continue;
        sw += q;
        a0 += f.v[k * 3] * q; a1 += f.v[k * 3 + 1] * q; a2 += f.v[k * 3 + 2] * q;
      }
      const k = y * nw + x;
      if (sw > 0) { cv[k * 3] = a0 / sw; cv[k * 3 + 1] = a1 / sw; cv[k * 3 + 2] = a2 / sw; }
      cw[k] = Math.min(1, sw);
    }
    lv.push({ v: cv, wt: cw, w: nw, h: nh });
  }
  for (let l = lv.length - 2; l >= 0; l--) {
    const f = lv[l], c = lv[l + 1];
    for (let y = 0; y < f.h; y++) for (let x = 0; x < f.w; x++) {
      const k = y * f.w + x, q = f.wt[k];
      if (q >= 1) continue;
      const cx = Math.min(c.w - 1, Math.max(0, (x - 0.5) / 2)), cy = Math.min(c.h - 1, Math.max(0, (y - 0.5) / 2));
      const x0 = Math.floor(cx), y0 = Math.floor(cy), x1 = Math.min(c.w - 1, x0 + 1), y1 = Math.min(c.h - 1, y0 + 1);
      const fx = cx - x0, fy = cy - y0;
      const k00 = (y0 * c.w + x0) * 3, k10 = (y0 * c.w + x1) * 3, k01 = (y1 * c.w + x0) * 3, k11 = (y1 * c.w + x1) * 3;
      for (let ch = 0; ch < 3; ch++) {
        const up = (c.v[k00 + ch] + (c.v[k10 + ch] - c.v[k00 + ch]) * fx) * (1 - fy) +
          (c.v[k01 + ch] + (c.v[k11 + ch] - c.v[k01 + ch]) * fx) * fy;
        f.v[k * 3 + ch] = f.v[k * 3 + ch] * q + up * (1 - q);
      }
      f.wt[k] = 1;
    }
  }
}

/** Chessboard distance of each hole pixel from the nearest known pixel. */
function holeDistances(mask: Uint8Array, w: number, h: number): Int32Array {
  const N = w * h, BIG = 1 << 29;
  const d = new Int32Array(N);
  for (let i = 0; i < N; i++) d[i] = mask[i] === 0 ? 0 : BIG;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!d[i]) continue;
    let m = d[i];
    if (x > 0) m = Math.min(m, d[i - 1] + 1);
    if (y > 0) {
      m = Math.min(m, d[i - w] + 1);
      if (x > 0) m = Math.min(m, d[i - w - 1] + 1);
      if (x < w - 1) m = Math.min(m, d[i - w + 1] + 1);
    }
    d[i] = m;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (!d[i]) continue;
    let m = d[i];
    if (x < w - 1) m = Math.min(m, d[i + 1] + 1);
    if (y < h - 1) {
      m = Math.min(m, d[i + w] + 1);
      if (x < w - 1) m = Math.min(m, d[i + w + 1] + 1);
      if (x > 0) m = Math.min(m, d[i + w - 1] + 1);
    }
    d[i] = m;
  }
  return d;
}

function maxHoleDist(mask: Uint8Array, w: number, h: number): number {
  const d = holeDistances(mask, w, h);
  let md = 0;
  for (let i = 0; i < d.length; i++) if (mask[i] === 1 && d[i] > md && d[i] < (1 << 28)) md = d[i];
  return md;
}
