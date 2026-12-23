import { app, PaintTarget } from '../app';
import { RGB, css, gray } from '../core/color';
import { createCanvas, ctx2d, readPixels, Rect, rectUnion, rectIntersect, rectInt } from '../core/util';
import { Selection } from '../core/selection';
import { Layer, TILE, hasEffects } from '../core/layer';
import { maskGrayPixels, grayToAlpha } from '../core/maskpixels';

/* ---------- brush tip ---------- */
const tipCache = new Map<string, HTMLCanvasElement>();

/** Round brush tip. Diameter d, hardness 0..1, colored. */
export function brushTip(d: number, hardness: number, color: RGB): HTMLCanvasElement {
  // pen pressure changes the size on almost every dab: tips come in ~4 % steps (the dab scales the tip to
  // the exact size), so a stroke reuses a few of them instead of computing a new one per dab
  if (d > 12) d = Math.pow(1.04, Math.round(Math.log(d) / Math.log(1.04)));
  const size = Math.max(1, Math.ceil(d));
  const key = `${size}|${hardness.toFixed(2)}|${color.r},${color.g},${color.b}`;
  let c = tipCache.get(key);
  if (c) return c;
  if (tipCache.size > 160) tipCache.clear();
  const W = size + 2;
  c = createCanvas(W, W);
  const g = ctx2d(c);
  // Computed pixel by pixel, not with a canvas radial gradient: the browser dithers gradients (adds noise
  // against banding), and hundreds of overlapping dabs piled that noise up into a dirty, grainy stroke.
  const img = g.createImageData(W, W), px = img.data;
  const r = Math.max(0.5, d / 2), cx = W / 2;
  const hard = hardness >= 0.99 || d <= 2;
  const h = Math.max(0, Math.min(0.98, hardness));
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x + 0.5 - cx, dy = y + 0.5 - cx;
      const dist = Math.sqrt(dx * dx + dy * dy);
      let a: number;
      if (hard) a = Math.min(1, Math.max(0, r - dist + 0.5));       // a clean anti-aliased edge
      else {
        const u = dist / r;
        if (u <= h) a = 1;
        else if (u >= 1) a = 0;
        else { const t = (u - h) / (1 - h); a = (1 - t) * (1 - t) * (1 + 2 * t); }   // smooth falloff
      }
      const i = (y * W + x) * 4;
      px[i] = color.r; px[i + 1] = color.g; px[i + 2] = color.b; px[i + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  tipCache.set(key, c);
  return c;
}

/* ---------- dab spacing ---------- */
export class DabPath {
  private last: { x: number; y: number; p: number } | null = null;
  private rest = 0;
  constructor(private spacing: (pressure: number) => number) {}

  /** Returns positions where dabs should be placed for moving to (x,y). */
  to(x: number, y: number, p: number, first = false): { x: number; y: number; p: number }[] {
    if (!this.last || first) { this.last = { x, y, p }; this.rest = 0; return [{ x, y, p }]; }
    const out: { x: number; y: number; p: number }[] = [];
    const l = this.last;
    const dx = x - l.x, dy = y - l.y;
    const dist = Math.hypot(dx, dy);
    const sp = Math.max(0.25, this.spacing(p));
    // distance along this segment to the next dab
    let s = sp - this.rest;
    while (s <= dist) {
      const k = dist > 0 ? s / dist : 0;
      out.push({ x: l.x + dx * k, y: l.y + dy * k, p: l.p + (p - l.p) * k });
      s += sp;
    }
    // distance travelled since the last dab
    this.rest = dist - (s - sp);
    this.last = { x, y, p };
    return out;
  }
}

/* ---------- stroke session (paint into a stroke buffer, composite over backup) ---------- */
export type StrokeMode = 'paint' | 'erase';

export class StrokeSession {
  target: PaintTarget;
  /**
   * The target's pixels as they were before the stroke, kept tile by tile (TILE px squares of the surface) the first
   * time the stroke reaches each: the stroke is put over them anew on every flush. (A copy of the whole layer at the
   * start took a noticeable moment before every stroke on a large picture.)
   */
  private kept = new Map<number, HTMLCanvasElement>();
  /**
   * The stroke so far, in a canvas covering `area` of the surface (null: nothing yet) and grown as the stroke reaches
   * further: one of the whole layer's size took as long to set up as the copy. `sg` draws on it in surface
   * coordinates; a dab's area is passed to touched() before it is drawn, so that the canvas covers it.
   */
  stroke: HTMLCanvasElement;
  sg: CanvasRenderingContext2D;
  private area: Rect | null = null;
  sel: Selection | null;
  private pending: Rect | null = null;
  total: Rect | null = null;

  /**
   * `tint`: the stroke is one colour (the brush). Dabs are then collected as coverage only (white) and the
   * colour is put on at output, once: kept in the buffer, a colour at low coverage is rounded to 8 bits on
   * every dab, which made soft strokes look dirty.
   */
  private tint: RGB | null;
  /** The region being flushed as it goes onto the target (see output()), reused from flush to flush. */
  private out: HTMLCanvasElement | null = null;
  /**
   * `grey`: the stroke brings its own greys onto a mask (the Clone Stamp's pixels), instead of the colour's grey: the
   * mask takes each pixel's grey as far as the stroke covers it.
   */
  private grey: boolean;

  constructor(target: PaintTarget, public mode: StrokeMode, public opacity: number, public color: RGB, tint = false, grey = false) {
    this.tint = tint && mode === 'paint' && !target.isMask ? color : null;
    this.grey = grey && target.isMask;
    const d = app.doc!;
    this.target = target;
    target.surface.ensureCovers({ x: 0, y: 0, w: d.width, h: d.height });
    this.stroke = createCanvas(1, 1);
    this.sg = ctx2d(this.stroke);
    this.sel = d.selection;
  }

  /** A document-space rect is (about to be) changed by dabs: the stroke's canvas covers it, and it is flushed next. */
  touched(r: Rect) {
    const s = this.target.surface;
    const lr = rectIntersect(rectInt({ x: r.x - s.x - 1, y: r.y - s.y - 1, w: r.w + 2, h: r.h + 2 }), { x: 0, y: 0, w: s.w, h: s.h });
    if (!lr) return;
    this.reach(lr);
    this.pending = rectUnion(this.pending, lr);
  }

  /** Grow the stroke's canvas to cover surface rect r (by half its size again or 512 px, to grow seldom). */
  private reach(r: Rect) {
    const a = this.area;
    if (a && r.x >= a.x && r.y >= a.y && r.x + r.w <= a.x + a.w && r.y + r.h <= a.y + a.h) return;
    const s = this.target.surface, u = rectUnion(a, r)!;
    const mx = Math.max(512, (a?.w ?? 0) >> 1), my = Math.max(512, (a?.h ?? 0) >> 1);
    const x0 = Math.max(0, u.x - mx), y0 = Math.max(0, u.y - my);
    const n: Rect = { x: x0, y: y0, w: Math.min(s.w, u.x + u.w + mx) - x0, h: Math.min(s.h, u.y + u.h + my) - y0 };
    const c = createCanvas(n.w, n.h), g = ctx2d(c);
    if (a) g.drawImage(this.stroke, a.x - n.x, a.y - n.y);
    g.setTransform(1, 0, 0, 1, -n.x, -n.y);
    // (the old canvas's memory goes at once, not when it is collected)
    this.stroke.width = 0;
    this.stroke = c; this.sg = g; this.area = n;
  }

  dab(tip: HTMLCanvasElement, x: number, y: number, d: number, alpha: number) {
    const s = this.target.surface;
    const size = tip.width * (d / Math.max(1, tip.width - 2));
    this.touched({ x: x - size / 2, y: y - size / 2, w: size, h: size });
    this.sg.globalAlpha = alpha;
    this.sg.drawImage(tip, x - s.x - size / 2, y - s.y - size / 2, size, size);
  }

  /** Composite pending region of the stroke buffer onto the target. */
  flush() {
    const R = this.pending;
    if (!R) return;
    this.pending = null;
    this.total = rectUnion(this.total, R);
    const s = this.target.surface;
    const g = s.ctx;
    // (a selection cuts the stroke at output; see output())
    if (!this.sel) {
      // clip to the document bounds (at full opacity: the last dab's Flow left on the context made every stroke at
      // a Flow under 100 paint about Flow² instead of Flow)
      const d = app.doc!;
      this.sg.save();
      this.sg.globalAlpha = 1;
      this.sg.globalCompositeOperation = 'destination-in';
      this.sg.beginPath(); this.sg.rect(R.x, R.y, R.w, R.h); this.sg.clip();
      this.sg.fillStyle = '#000';
      this.sg.fillRect(-s.x, -s.y, d.width, d.height);
      this.sg.restore();
    }
    this.keep(R);
    g.save();
    g.beginPath(); g.rect(R.x, R.y, R.w, R.h); g.clip();
    this.putBack(g, R);
    const o = this.output(R);
    compositeStroke(g, o.c, this.target, this.mode, this.opacity, this.color, o.x, o.y, this.grey);
    g.restore();
    this.target.layer.touch();
    // only this part of the picture is composited and drawn again; effects (a shadow, a glow) reach outside
    // the painted area, so a layer that has any (or sits in a group that has) is redrawn as a whole
    if (this.fx()) app.update('canvas');
    else app.paintDirty({ x: R.x + s.x, y: R.y + s.y, w: R.w, h: R.h });
  }

  /** The tiles of the surface that region R (surface coordinates) reaches, as [index, x, y, w, h]. */
  private tiles(R: Rect): [number, number, number, number, number][] {
    const s = this.target.surface, cols = s.cols, out: [number, number, number, number, number][] = [];
    const c0 = Math.max(0, Math.floor(R.x / TILE)), c1 = Math.min(cols - 1, Math.floor((R.x + R.w - 1) / TILE));
    const r0 = Math.max(0, Math.floor(R.y / TILE)), r1 = Math.min(s.rows - 1, Math.floor((R.y + R.h - 1) / TILE));
    for (let ty = r0; ty <= r1; ty++) for (let tx = c0; tx <= c1; tx++) {
      const x = tx * TILE, y = ty * TILE;
      out.push([ty * cols + tx, x, y, Math.min(TILE, s.w - x), Math.min(TILE, s.h - y)]);
    }
    return out;
  }

  /** The tiles R reaches that the stroke has not reached yet, kept as they are before it changes them. */
  private keep(R: Rect) {
    const src = this.target.surface.canvas;
    for (const [i, x, y, w, h] of this.tiles(R)) {
      if (this.kept.has(i)) continue;
      const c = createCanvas(w, h);
      const cg = ctx2d(c);
      cg.globalCompositeOperation = 'copy';
      cg.drawImage(src, x, y, w, h, 0, 0, w, h);
      this.kept.set(i, c);
    }
  }

  /** The pixels from before the stroke put back in R (g: the surface's context, clipped to R by the caller). */
  private putBack(g: CanvasRenderingContext2D, R: Rect) {
    g.globalCompositeOperation = 'copy';
    for (const [i, x, y, w, h] of this.tiles(R)) {
      const c = this.kept.get(i);
      if (!c) continue;   // (not reached by the stroke: as it was)
      g.save();
      g.beginPath(); g.rect(x, y, w, h); g.clip();
      g.drawImage(c, x, y);
      g.restore();
    }
  }

  /**
   * The stroke in region R as it goes onto the target, and where the returned canvas's corner lies (surface
   * coordinates): cut to the selection, and coloured with the brush colour when `tint`. Made from the stroke anew on
   * every flush, which itself stays as the dabs left it: cut into the stroke, a soft selection edge weakened it again
   * on every flush that came over it, so a stroke along a feathered edge came out fainter the slower the mouse moved.
   */
  private output(R: Rect): { c: HTMLCanvasElement; x: number; y: number } {
    const a = this.area!;
    // (greys for a mask are read back: only this region of the stroke)
    if (!this.sel && !this.tint && !this.grey) return { c: this.stroke, x: a.x, y: a.y };
    let c = this.out;
    if (!c || c.width < R.w || c.height < R.h) {
      // (grown in 256 px steps, so that the flushes of a stroke reuse it, but never past the stroke's canvas; only its
      // R.w × R.h corner is used)
      const w = Math.max(c?.width ?? 0, Math.min(a.w, Math.ceil(R.w / 256) * 256));
      const h = Math.max(c?.height ?? 0, Math.min(a.h, Math.ceil(R.h / 256) * 256));
      if (c) c.width = 0;
      c = this.out = createCanvas(w, h);
    }
    const g = ctx2d(c);
    g.save();
    // (in surface coordinates, as the stroke's canvas is drawn on)
    g.setTransform(1, 0, 0, 1, -R.x, -R.y);
    g.beginPath(); g.rect(R.x, R.y, R.w, R.h); g.clip();
    g.globalCompositeOperation = 'copy';
    g.drawImage(this.stroke, a.x, a.y);
    if (this.sel) {
      const s = this.target.surface;
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(this.sel.mask, -s.x, -s.y);
    }
    // (coloured after the cut: the colour is rounded at the stroke's final coverage, once)
    if (this.tint) {
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = css(this.tint);
      g.fillRect(R.x, R.y, R.w, R.h);
    }
    g.restore();
    return { c, x: R.x, y: R.y };
  }

  finish(label: string) {
    this.flush();
    if (this.total) this.target.surface.markDirty(this.total);
    // (the picture on screen already shows the stroke, unless a layer's effects made each flush redraw it whole)
    app.commit(label, app.doc, !this.fx());
    this.dropOut();
  }

  /** The output canvas's memory goes as soon as the stroke ends. */
  private dropOut() {
    if (this.out) this.out.width = this.out.height = 0;
    this.out = null;
  }

  /** The target layer has effects, or sits in a group that has: the whole picture is composited on every flush. */
  private fx(): boolean {
    for (let l: Layer | null = this.target.layer; l; l = l.parent) if (hasEffects(l.effects)) return true;
    return false;
  }

  cancel() {
    // (only the tiles the stroke reached have changed)
    const g = this.target.surface.ctx, s = this.target.surface;
    g.save();
    this.putBack(g, { x: 0, y: 0, w: s.w, h: s.h });
    g.restore();
    this.target.layer.touch();
    this.dropOut();
    app.update('canvas');
  }
}

/**
 * Composite a coverage/color buffer onto the target context (whose content is the backup).
 * For pixel layers the buffer holds colored pixels; for masks the buffer's alpha is coverage, and the value it paints
 * is the colour's grey, or with `grey` each pixel's own (the Clone Stamp's).
 */
export function compositeStroke(g: CanvasRenderingContext2D, buf: HTMLCanvasElement, target: PaintTarget, mode: StrokeMode, opacity: number, color: RGB, dx = 0, dy = 0, grey = false) {
  g.globalAlpha = opacity;
  if (target.isMask) {
    const v = mode === 'erase' ? 0 : gray(color) / 255;
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(buf, dx, dy);
    if (grey && mode === 'paint') {
      // m(1 − c) + grey·c: the buffer's greys times its coverage, as the alpha of white, added
      g.globalCompositeOperation = 'lighter';
      g.drawImage(greyValues(buf), dx, dy);
    } else if (v > 0) {
      // buffer may be colored: use it as alpha only by drawing white through a temp. Added ('lighter'), not laid
      // over: the mask becomes m(1 − c) + v·c. Laid over, a soft edge darkened a mask already of that grey
      // (white over white left a grey rim along every stroke).
      const tmp = whiteFrom(buf);
      g.globalAlpha = opacity * v;
      g.globalCompositeOperation = 'lighter';
      g.drawImage(tmp, dx, dy);
    }
  } else if (mode === 'erase') {
    if (target.layer.lockAlpha) {
      g.globalCompositeOperation = 'source-atop';
      g.drawImage(tinted(buf, app.bg), dx, dy);
    } else {
      g.globalCompositeOperation = 'destination-out';
      g.drawImage(buf, dx, dy);
    }
  } else {
    g.globalCompositeOperation = target.layer.lockAlpha ? 'source-atop' : 'source-over';
    g.drawImage(buf, dx, dy);
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

/** A buffer's pixels as a mask's values: each pixel's grey times its coverage, as the alpha of white. */
function greyValues(buf: HTMLCanvasElement): HTMLCanvasElement {
  const img = readPixels(buf, 0, 0, buf.width, buf.height);
  grayToAlpha(img.data);
  const c = createCanvas(buf.width, buf.height);
  ctx2d(c).putImageData(img, 0, 0);
  return c;
}

let whiteTmp: HTMLCanvasElement | null = null;
function whiteFrom(buf: HTMLCanvasElement): HTMLCanvasElement {
  return tinted(buf, { r: 255, g: 255, b: 255 });
}
function tinted(buf: HTMLCanvasElement, c: RGB): HTMLCanvasElement {
  if (!whiteTmp || whiteTmp.width !== buf.width || whiteTmp.height !== buf.height) whiteTmp = createCanvas(buf.width, buf.height);
  const g = ctx2d(whiteTmp);
  g.globalCompositeOperation = 'copy';
  g.drawImage(buf, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = css(c);
  g.fillRect(0, 0, buf.width, buf.height);
  g.globalCompositeOperation = 'source-over';
  return whiteTmp;
}

/** Apply a document-sized (or offset) colored buffer onto the paint target, honoring selection. Used by fill & gradient. */
export function applyBuffer(target: PaintTarget, buf: HTMLCanvasElement, bx: number, by: number, opacity: number, color: RGB, backup?: HTMLCanvasElement, scratch?: HTMLCanvasElement) {
  const d = app.doc!;
  const s = target.surface;
  s.ensureCovers({ x: 0, y: 0, w: d.width, h: d.height });
  // the buffer cut to the selection, or to the document (nothing to cut when it lies within it: used as it is, a whole
  // layer's gradient was copied for nothing). `scratch`: a canvas of the buffer's size reused by a caller that applies
  // many times (the gradient on a mask)
  let tmp = buf;
  if (d.selection || bx < 0 || by < 0 || bx + buf.width > d.width || by + buf.height > d.height) {
    tmp = scratch && scratch.width === buf.width && scratch.height === buf.height ? scratch : createCanvas(buf.width, buf.height);
    const tg = ctx2d(tmp);
    tg.globalCompositeOperation = 'copy';
    tg.drawImage(buf, 0, 0);
    tg.globalCompositeOperation = 'destination-in';
    if (d.selection) tg.drawImage(d.selection.mask, -bx, -by);
    else { tg.fillStyle = '#000'; tg.fillRect(-bx, -by, d.width, d.height); }
    tg.globalCompositeOperation = 'source-over';
  }
  const g = s.ctx;
  if (backup) { g.globalCompositeOperation = 'copy'; g.drawImage(backup, 0, 0); g.globalCompositeOperation = 'source-over'; }
  compositeStroke(g, tmp, target, 'paint', opacity, color, bx - s.x, by - s.y);
  target.layer.touch();
}

/**
 * Sample color at document point from composite or a layer (the grey of the mask edited, a group's too). size: 1, 3, 5
 */
export function sampleColor(x: number, y: number, size: number, allLayers: boolean): RGB | null {
  const d = app.doc!;
  const ix = Math.floor(x), iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= d.width || iy >= d.height) return null;
  const r = Math.floor(size / 2);
  const m = allLayers ? null : d.maskEdited;
  if (m) {
    const x0 = Math.max(0, ix - r), y0 = Math.max(0, iy - r);
    const px = maskGrayPixels(m, { x: x0, y: y0, w: Math.min(d.width, ix + r + 1) - x0, h: Math.min(d.height, iy + r + 1) - y0 }).data;
    let v = 0;
    for (let i = 0; i < px.length; i += 4) v += px[i];
    v /= px.length / 4;
    return { r: v, g: v, b: v };
  }
  let g: CanvasRenderingContext2D, ox = 0, oy = 0;
  if (allLayers) g = d.compositeRead();
  else { const l = d.active; if (!l || l.isGroup) return null; g = ctx2d(l.canvas); ox = l.x; oy = l.y; }
  // (the square around the pixel, cut by the picture's edge and by the layer's: past that the layer has nothing)
  const x0 = Math.max(0, ix - r, ox), y0 = Math.max(0, iy - r, oy);
  const w = Math.min(d.width, ix + r + 1, ox + g.canvas.width) - x0, h = Math.min(d.height, iy + r + 1, oy + g.canvas.height) - y0;
  if (w <= 0 || h <= 0) return null;
  const data = g.getImageData(x0 - ox, y0 - oy, w, h).data;
  let R = 0, G = 0, B = 0, A = 0;
  for (let i = 0; i < data.length; i += 4) { const a = data[i + 3]; R += data[i] * a; G += data[i + 1] * a; B += data[i + 2] * a; A += a; }
  if (!A) return null;
  return { r: R / A, g: G / A, b: B / A };
}
