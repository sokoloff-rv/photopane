/**
 * What is done to a picture around a cloud service's work, the same for every service (CloudService in
 * ai/cloudservice.ts): it is made to fit what the service takes, and the answer, of whatever size it comes, is put back
 * exactly in its place. What cannot be made to fit is said before anything is sent (cloudProblem).
 *
 * A service is always given an opaque picture, with the colours of its edges carried on into what is transparent: what
 * they make of transparency differs (black, white, a refusal). The transparency of an enlarged picture is put back here.
 *
 * Extending a picture and filling a part of it give the new pixels only, transparent elsewhere: laid over the picture,
 * they leave the rest of it exactly as it was, whatever the service has redrawn there.
 */
import { t } from '../i18n';
import { createCanvas, ctx2d } from '../core/util';
import { pullPush3 } from '../core/inpaint';
import { knownAlpha, opaqueCopy } from './enhance';
import { CloudError, type CloudCall, type CloudOp, type CloudService, type Limits, type Sides } from './cloudservice';

/* ---------------- sizes ---------------- */
/** A picture on the sheet that is sent: pw × ph in its top left corner; the rest, most often none, is a margin. */
export interface Fit { w: number; h: number; pw: number; ph: number }

/** how many times a small picture is enlarged at most; one smaller still gets a margin, or cannot be extended */
const GROW = 16, GROW_EXTENDED = 4;
/** (a hair is added before rounding down: 256 may come as 255.99999999999997) */
const down = (v: number) => Math.max(1, Math.floor(v + 1e-6));

/**
 * How a w × h picture is sent. Too large, it is reduced; too small, enlarged where the result is not too large in turn; a
 * very narrow one gets a margin along its long side instead. `scaled` false: only the margin (an upscaler is given the
 * picture's own pixels; one too large for it is refused, see cloudProblem).
 */
export function fit(w: number, h: number, lim: Limits, scaled = true): Fit {
  let k = 1;
  if (scaled) {
    k = Math.min(1, lim.maxSide / Math.max(w, h), Math.sqrt(lim.maxPx / (w * h)));
    const up = lim.minSide / Math.min(w, h);
    if (up > k && up <= GROW && Math.max(w, h) * up <= lim.maxSide && w * h * up * up <= lim.maxPx) k = up;
  }
  const pw = down(w * k), ph = down(h * k);
  return { w: Math.max(pw, lim.minSide), h: Math.max(ph, lim.minSide), pw, ph };
}

/** A picture to be extended as it is sent, at pw × ph, and by how much on each side (never less than asked, in its scale). */
export interface OutpaintPlan { pw: number; ph: number; by: Sides }

/** The plan for a w × h picture, or null when its part of the whole would be sent smaller than the service takes. */
export function outpaintPlan(w: number, h: number, by: Sides, lim: Limits): OutpaintPlan | null {
  const W = by.left + w + by.right, H = by.up + h + by.down;
  let k = Math.min(1, lim.maxSide / Math.max(w, h), Math.sqrt(lim.maxPx / (w * h)), lim.outSide / Math.max(W, H), Math.sqrt(lim.outPx / (W * H)));
  const up = lim.minSide / Math.min(w, h);
  if (up > 1 && up <= GROW_EXTENDED) k = up;
  // (the sides are rounded up, which may take the whole a pixel or two over: then a little smaller)
  for (let i = 0; i < 8; i++, k *= 0.9985) {
    const pw = down(w * k), ph = down(h * k), x = (v: number) => Math.max(0, Math.ceil(v * pw / w - 1e-6)), y = (v: number) => Math.max(0, Math.ceil(v * ph / h - 1e-6));
    if (Math.min(pw, ph) < lim.minSide) return null;
    const p = { pw, ph, by: { left: x(by.left), up: y(by.up), right: x(by.right), down: y(by.down) } };
    const tw = p.by.left + pw + p.by.right, th = p.by.up + ph + p.by.down;
    if (Math.max(pw, ph) <= lim.maxSide && pw * ph <= lim.maxPx && Math.max(tw, th) <= lim.outSide && tw * th <= lim.outPx) return p;
  }
  return null;
}

/** The size a w × h picture is sent at to be extended when it has to be reduced for that, or null. */
export function outpaintReduced(s: CloudService, w: number, h: number, by: Sides): string | null {
  const p = outpaintPlan(w, h, by, s.limits.outpaint);
  return p && p.pw < w ? `${p.pw} × ${p.ph}` : null;
}

/** «2048 px on the long side» or, where only the area is limited, «16 MP». */
const most = (side: number, px: number) => (Number.isFinite(side) ? t('ai.most.side', Math.floor(side)) : t('ai.most.px', Math.floor(px / 1e6)));
/** The largest picture the service enlarges `scale` times, in words. */
export function upscaleMost(s: CloudService, scale: number): string {
  const l = s.limits.upscale;
  return most(Math.min(l.maxSide, l.outSide / scale), Math.min(l.maxPx, l.outPx / scale ** 2));
}

/**
 * Why the service cannot do this with a w × h picture, or null: said before anything is sent. Removing a background and
 * filling a part take any picture; `scale`: how many times it is to be enlarged; `by`: how far extended.
 */
export function cloudProblem(s: CloudService, op: CloudOp, w: number, h: number, o: { scale?: number; by?: Sides } = {}): string | null {
  const lim = s.limits[op];
  if (op === 'outpaint') {
    if (!o.by || outpaintPlan(w, h, o.by, lim)) return null;
    // (large enough as it is: too large a whole, and reduced to what is taken, its picture's part is too small)
    return Math.min(w, h) < lim.minSide ? t('ai.cloudPartSmall', s.name, lim.minSide)
      : t('ai.cloudWholeLarge', s.name, most(lim.outSide, lim.outPx), lim.minSide);
  }
  if (op !== 'upscale') return null;
  const scale = o.scale ?? 2, f = fit(w, h, lim, false), side = Math.max(f.w, f.h), px = f.w * f.h;
  // how much of the picture's size could be taken
  const k = Math.min(lim.maxSide / side, Math.sqrt(lim.maxPx / px), lim.outSide / (side * scale), Math.sqrt(lim.outPx / px) / scale);
  return k >= 1 ? null : t('ai.cloudTooBig', s.name, scale, `${down(w * k)} × ${down(h * k)}`, `${w} × ${h}`);
}

/** What the service charges for a w × h picture, in thousandths of a dollar (CloudService.price), as it will be sent. */
export function cloudPrice(s: CloudService, op: CloudOp, w: number, h: number, scale?: number): number {
  const f = fit(w, h, s.limits[op], op !== 'upscale');
  return s.price(op, f.w, f.h, scale);
}

/* ---------------- pictures ---------------- */
const smooth = (c: HTMLCanvasElement) => { const g = ctx2d(c); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; return g; };

/** The picture opaque (see above), and whether anything of it was transparent. */
function opaque(c: HTMLCanvasElement): { c: HTMLCanvasElement; clear: boolean } {
  const w = c.width, h = c.height, solid = opaqueCopy(c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data, w, h, knownAlpha(c));
  if (!solid) return { c, clear: false };
  const out = createCanvas(w, h);
  ctx2d(out).putImageData(new ImageData(solid, w, h), 0, 0);
  return { c: out, clear: true };
}

/** The picture on its sheet; into the margin, its last column and row are carried on (`carry`), or nothing is drawn. */
function onSheet(c: HTMLCanvasElement, f: Fit, carry = true): HTMLCanvasElement {
  if (c.width === f.w && c.height === f.h && f.pw === f.w && f.ph === f.h) return c;
  const out = createCanvas(f.w, f.h), g = smooth(out);
  g.drawImage(c, 0, 0, f.pw, f.ph);
  if (carry && f.w > f.pw) g.drawImage(out, f.pw - 1, 0, 1, f.ph, f.pw, 0, f.w - f.pw, f.ph);
  if (carry && f.h > f.ph) g.drawImage(out, 0, f.ph - 1, f.w, 1, 0, f.ph, f.w, f.h - f.ph);
  return out;
}

/** The picture's place on the sheet, taken from the answer and drawn at w × h. */
function offSheet(a: HTMLCanvasElement, f: Fit, w: number, h: number): HTMLCanvasElement {
  if (a.width === w && a.height === h && f.pw === f.w && f.ph === f.h) return a;
  const out = createCanvas(w, h);
  smooth(out).drawImage(a, 0, 0, a.width * f.pw / f.w, a.height * f.ph / f.h, 0, 0, w, h);
  return out;
}

/** Only as much of `c` left as there is of `by`, drawn over all of it. */
function within(c: HTMLCanvasElement, by: HTMLCanvasElement) {
  const g = smooth(c);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(by, 0, 0, c.width, c.height);
  g.globalCompositeOperation = 'source-over';
}

/** Black and white, nothing between: white wherever anything of the mask (its opacity) is. */
function blackAndWhite(mask: HTMLCanvasElement): HTMLCanvasElement {
  const w = mask.width, h = mask.height, img = ctx2d(mask).getImageData(0, 0, w, h), d = img.data, out = createCanvas(w, h);
  for (let i = 0; i < d.length; i += 4) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] ? 255 : 0; d[i + 3] = 255; }
  ctx2d(out).putImageData(img, 0, 0);
  return out;
}

/** The answer as a picture. One not of the proportions of the w × h asked for is no answer to it. */
async function decoded(s: CloudService, b: Blob, w: number, h: number): Promise<HTMLCanvasElement> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(b); } catch (e) { console.error(e); throw new CloudError(s.name, 'paidUnread'); }
  const c = createCanvas(bmp.width, bmp.height);
  ctx2d(c).drawImage(bmp, 0, 0);
  bmp.close();
  if (Math.abs((c.width * h) / (c.height * w) - 1) > 0.03) {
    console.error(`PhotoPane: ${s.name} answered with ${c.width} × ${c.height} for ${w} × ${h}`);
    throw new CloudError(s.name, 'paidAnswer');
  }
  return c;
}

/* ---------------- the join ---------------- */
/**
 * How far from the old edge the new pixels are evened out: a part of the picture's shorter side, so that the join is as
 * soft on a large photo seen whole as on a small one, within these limits, and no further than there is new area (at
 * least the least of them). How far along the edge the difference is averaged next to it, and its limit.
 */
const SEAM = { part: 0.08, least: 24, most: 320 }, ALONG = 12, MOST = 48;

/**
 * The new area brought to the picture's colours where they meet. The service has redrawn the picture along with what it
 * added, perhaps a shade off: how far off it is just inside the edge is added to the new pixels outside it, less and less
 * with distance. `out`: the answer at its full size; the picture, w × h, lies at x0, y0 and is not touched.
 */
function evenJoin(out: HTMLCanvasElement, picture: HTMLCanvasElement, x0: number, y0: number) {
  const w = picture.width, h = picture.height, W = out.width, H = out.height, g = ctx2d(out), pg = ctx2d(picture);
  /** how far off the answer is along an edge of the picture, `down` it or across, from the strip 3 px deep there: the average within `r` px of a place on it */
  const edge = (ix: number, iy: number, iw: number, ih: number, down: boolean) => {
    const a = pg.getImageData(ix, iy, iw, ih).data, b = g.getImageData(x0 + ix, y0 + iy, iw, ih).data;
    // (running sums: an average costs the same however long it is)
    const len = down ? ih : iw, deep = down ? iw : ih, sums = new Float64Array((len + 1) * 3);
    for (let p = 0; p < iw * ih; p++) {
      const i = down ? Math.floor(p / iw) : p % iw;
      for (let c = 0; c < 3; c++) sums[(i + 1) * 3 + c] += (a[p * 4 + c] - b[p * 4 + c]) / deep;
    }
    for (let i = 3; i < sums.length; i++) sums[i] += sums[i - 3];
    return (at: number, r: number, c: number) => {
      const i = Math.max(0, Math.min(len - 1, at)), lo = Math.max(0, i - r), hi = Math.min(len, i + r + 1);
      return (sums[hi * 3 + c] - sums[lo * 3 + c]) / (hi - lo);
    };
  };
  const dw = Math.min(3, w), dh = Math.min(3, h), right = W - x0 - w, bottom = H - y0 - h;
  const offLeft = edge(0, 0, dw, h, true), offRight = edge(w - dw, 0, dw, h, true), offTop = edge(0, 0, w, dh, false), offBottom = edge(0, h - dh, w, dh, false);
  const seam = Math.max(SEAM.least, Math.min(SEAM.most, Math.round(Math.min(w, h) * SEAM.part))), reach = (room: number) => Math.max(SEAM.least, Math.min(seam, room));
  const toLeft = reach(x0), toRight = reach(right), toTop = reach(y0), toBottom = reach(bottom);
  /** a part of the new area next to the picture: beside it, above or below it, or at a corner, where the two edges there pass into each other */
  const even = (sx: number, sy: number, sw: number, sh: number) => {
    if (sw <= 0 || sh <= 0) return;
    const img = g.getImageData(sx, sy, sw, sh), d = img.data;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const px = sx + x - x0, py = sy + y - y0;
      // how many pixels beyond the picture's sides, and what part of the way the evening reaches there
      const bx = px < 0 ? -px : Math.max(0, px - w + 1), by = py < 0 ? -py : Math.max(0, py - h + 1);
      const X = px < 0 ? toLeft : toRight, Y = py < 0 ? toTop : toBottom, far = Math.hypot(Math.max(0, bx - 1) / X, Math.max(0, by - 1) / Y);
      if (far >= 1) continue;
      const f = (1 - far) ** 2, side = bx / X / (bx / X + by / Y), r = Math.max(ALONG, Math.max(bx, by) >> 1);
      for (let c = 0; c < 3; c++) {
        const off = (side && side * (px < 0 ? offLeft : offRight)(py, r, c)) + (side < 1 ? (1 - side) * (py < 0 ? offTop : offBottom)(px, r, c) : 0);
        d[(y * sw + x) * 4 + c] += Math.max(-MOST, Math.min(MOST, off)) * f;
      }
    }
    g.putImageData(img, sx, sy);
  };
  const l = Math.max(0, x0 - toLeft), r = Math.min(W, x0 + w + toRight), top = Math.max(0, y0 - toTop), end = Math.min(H, y0 + h + toBottom);
  even(l, top, x0 - l, end - top);
  even(x0 + w, top, r - x0 - w, end - top);
  even(x0, top, w, y0 - top);
  even(x0, y0 + h, w, end - y0 - h);
}

/**
 * A part drawn anew brought to the shade of what is around it (the same as evenJoin, for a part of any shape): how far
 * off the service has redrawn the picture outside the mask, averaged over small squares and carried on smoothly into the
 * part, is added there. A service that gives back what is around as it was is right already: nothing is changed.
 */
function evenPart(out: HTMLCanvasElement, picture: HTMLCanvasElement, mask: HTMLCanvasElement) {
  const w = out.width, h = out.height, side = Math.max(8, Math.ceil(Math.max(w, h) / 64)), cols = Math.ceil(w / side), rows = Math.ceil(h / side);
  const read = (c: HTMLCanvasElement) => ctx2d(c).getImageData(0, 0, w, h), img = read(out), d = img.data, p = read(picture).data, m = read(mask).data;
  const off = new Float32Array(cols * rows * 3), known = new Float32Array(cols * rows);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
    if (m[i + 3]) continue;
    const q = Math.floor(y / side) * cols + Math.floor(x / side), r = p[i] - d[i], g = p[i + 1] - d[i + 1], b = p[i + 2] - d[i + 2];
    known[q]++;
    // (something put a little elsewhere is no shade)
    if (Math.max(Math.abs(r), Math.abs(g), Math.abs(b)) <= MOST) { off[q * 3] += r; off[q * 3 + 1] += g; off[q * 3 + 2] += b; }
  }
  let most = 0;
  for (let q = 0; q < known.length; q++) if (known[q]) {
    for (let c = q * 3; c < q * 3 + 3; c++) { off[c] /= known[q]; most = Math.max(most, Math.abs(off[c])); }
    // (a square says as much as there is known of it: a few pixels at the edge of the part are detail, not a shade, and left pale spots)
    known[q] /= side * side;
  }
  if (most < 1) return;
  pullPush3(off, known, cols, rows);
  for (let y = 0, i = 0; y < h; y++) {
    const v = Math.max(0, Math.min(rows - 1, (y + 0.5) / side - 0.5)), y0 = Math.floor(v), y1 = Math.min(rows - 1, y0 + 1), fy = v - y0;
    for (let x = 0; x < w; x++, i += 4) {
      if (!m[i + 3]) continue;
      const u = Math.max(0, Math.min(cols - 1, (x + 0.5) / side - 0.5)), x0 = Math.floor(u), x1 = Math.min(cols - 1, x0 + 1), fx = u - x0;
      for (let c = 0; c < 3; c++) {
        const o = (a: number, b: number) => off[(b * cols + a) * 3 + c];
        d[i + c] += (o(x0, y0) * (1 - fx) + o(x1, y0) * fx) * (1 - fy) + (o(x0, y1) * (1 - fx) + o(x1, y1) * fx) * fy;
      }
    }
  }
  ctx2d(out).putImageData(img, 0, 0);
}

/* ---------------- the operations ---------------- */
/** Null when cancelled; errors are thrown (CloudError). `picture` is never changed. */
type Result = Promise<HTMLCanvasElement | null>;
/**
 * The work, or null as soon as it is cancelled. A request sent by then is not stopped: it goes on unseen, only for what
 * it costs to be told, and how it ends does not matter any more.
 */
export function unlessCancelled<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T | null> {
  if (!signal) return work();
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((res, rej) => {
    const stop = () => res(null);
    signal.addEventListener('abort', stop, { once: true });
    work().then(res, rej).finally(() => signal.removeEventListener('abort', stop));
  });
}
/** A service's work (see unlessCancelled). What fails here once the service has charged for its part is said to have been paid. */
function run(s: CloudService, { signal, charged, key }: CloudCall, work: (call: CloudCall) => Promise<HTMLCanvasElement>): Result {
  let paid = false;
  const begin = () => work({ signal, key, charged: n => { paid = true; charged(n); } }).catch(e => {
    if (!paid || e instanceof CloudError) throw e;
    console.error(e);
    throw new CloudError(s.name, 'paidFailed');
  });
  return unlessCancelled(signal, begin);
}
/** A description as it is sent: in one line. */
const words = (prompt: string) => prompt.replace(/\s+/g, ' ').trim();
/** Why the service would not take a description (one that understands English only, given other letters; one longer than it takes), or null. `needed`: it cannot be left out instead. */
export function promptProblem(s: CloudService, prompt: string, needed = false): string | null {
  if (s.prompt.englishOnly && /(?!\p{Script=Latin})\p{L}/u.test(prompt)) return t(needed ? 'ai.needEnglishText' : 'ai.needEnglish', s.name);
  const n = words(prompt).length;
  return n > s.prompt.max ? t('ai.promptLong', s.name, s.prompt.max, n) : null;
}

/** The subject: a canvas of the picture's size whose opacity is how much of each pixel belongs to it, however transparent the pixel itself is. */
export const cloudRemoveBg = (s: CloudService, call: CloudCall, picture: HTMLCanvasElement): Result => run(s, call, async call => {
  const { width: w, height: h } = picture, f = fit(w, h, s.limits.removeBg);
  return offSheet(await decoded(s, await s.removeBg(call, onSheet(opaque(picture).c, f)), f.w, f.h), f, w, h);
});

/**
 * The picture `scale` times larger, exactly; with `asIs`, as large as the service made it (at least that much), for what
 * reduces it once more anyway. Check cloudProblem first.
 */
export const cloudUpscale = (s: CloudService, call: CloudCall, picture: HTMLCanvasElement, scale: 2 | 4, asIs = false): Result => run(s, call, async call => {
  const { width: w, height: h } = picture, why = cloudProblem(s, 'upscale', w, h, { scale });
  if (why) throw new Error(why);
  const f = fit(w, h, s.limits.upscale, false), src = opaque(picture);
  const a = await decoded(s, await s.upscale(call, onSheet(src.c, f), scale), f.w, f.h), k = asIs ? Math.max(scale, a.width / f.w) : scale;
  const out = offSheet(a, f, Math.round(w * k), Math.round(h * k));
  if (src.clear) within(out, picture);
  return out;
});

/**
 * The picture extended: a canvas of the whole new size with the new area only, transparent where the picture is. An empty
 * `prompt`: the scene simply goes on. Check cloudProblem first.
 */
export const cloudOutpaint = (s: CloudService, call: CloudCall, picture: HTMLCanvasElement, by: Sides, prompt = ''): Result => run(s, call, async call => {
  const { width: w, height: h } = picture, why = promptProblem(s, prompt) ?? cloudProblem(s, 'outpaint', w, h, { by });
  if (why) throw new Error(why);
  const p = outpaintPlan(w, h, by, s.limits.outpaint)!, src = opaque(picture).c;
  const tw = p.by.left + p.pw + p.by.right, th = p.by.up + p.ph + p.by.down;
  const sent = onSheet(src, { w: p.pw, h: p.ph, pw: p.pw, ph: p.ph });
  const a = await decoded(s, await s.outpaint(call, sent, p.by, words(prompt)), tw, th);
  // laid so that the picture in the answer comes where the picture is (its sides, rounded up, may reach past the canvas)
  const kx = w / p.pw, ky = h / p.ph, out = createCanvas(by.left + w + by.right, by.up + h + by.down), g = smooth(out);
  g.drawImage(a, by.left - p.by.left * kx, by.up - p.by.up * ky, tw * kx, th * ky);
  evenJoin(out, src, by.left, by.up);
  g.clearRect(by.left, by.up, w, h);
  return out;
});

/**
 * A part of the picture drawn anew: a canvas of its size with that part only. `mask`: a canvas of the picture's size, as
 * opaque as each pixel is to be replaced (a selection's mask); where it is half opaque, so is the result.
 */
export const cloudInpaint = (s: CloudService, call: CloudCall, picture: HTMLCanvasElement, mask: HTMLCanvasElement, prompt: string): Result => run(s, call, async call => {
  const { width: w, height: h } = picture, f = fit(w, h, s.limits.inpaint), why = promptProblem(s, prompt, true);
  if (why) throw new Error(why);
  const src = opaque(picture).c, sent = onSheet(src, f), where = blackAndWhite(onSheet(mask, f, false));
  const out = offSheet(await decoded(s, await s.inpaint(call, sent, where, words(prompt)), f.w, f.h), f, w, h);
  evenPart(out, src, mask);
  within(out, mask);
  return out;
});
