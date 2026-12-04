import { Layer, LayerEffects, compositeOp, hasEffects } from './layer';
import { createCanvas, ctx2d, Rect, rectIntersect, alphaBounds } from './util';
import { css } from './color';
import { distanceTransform } from './selection';
import { hooks, previews, Space } from './render';
import { blurChannel, canvasBlurWorks, drawBlurred } from './blur';

/* Layer style rendering: drop shadow, stroke, bevel & emboss, color overlay, gradient overlay. */

function extent(fx: LayerEffects): number {
  let e = 0;
  if (fx.dropShadow.enabled) e = Math.max(e, fx.dropShadow.distance + fx.dropShadow.size * 1.5 + fx.dropShadow.spread);
  if (fx.stroke.enabled && fx.stroke.position !== 'inside') e = Math.max(e, fx.stroke.size);
  if (fx.bevel.enabled && fx.bevel.style !== 'inner') e = Math.max(e, fx.bevel.size * 1.5);
  return Math.ceil(e) + 4;
}

const cache = new WeakMap<Layer, { key: string; canvas: HTMLCanvasElement; x: number; y: number }>();
/** The same for the screen's preview (reduced, or a part of the picture), kept apart from the full-size results. */
const previewCache = new WeakMap<Layer, { key: string; canvas: HTMLCanvasElement; x: number; y: number }>();

/** The area a layer's effects are made over at full size, and the key of the result there. */
function fullArea(l: Layer, W: number, H: number): { R: Rect; key: string } | null {
  const fx = l.effects, ext = extent(fx);
  const base: Rect = l.isGroup ? { x: 0, y: 0, w: W, h: H } : { x: l.x - ext, y: l.y - ext, w: l.canvas.width + ext * 2, h: l.canvas.height + ext * 2 };
  const R = rectIntersect(base, { x: 0, y: 0, w: W, h: H });
  if (!R) return null;
  return { R, key: `${l.version}|${JSON.stringify(fx)}|${R.x},${R.y},${R.w},${R.h}|${l.mask ? l.mask.enabled : ''}` };
}

/**
 * Draw layer l's effects into g, which holds the layer: the whole document at full size (sp null), or the screen's
 * preview in space sp (see render.ts), where they are made at its scale: a shadow 40 px wide at full size is 10 px
 * wide at 25 %, as it is seen there.
 */
export function renderEffects(l: Layer, g: CanvasRenderingContext2D, W: number, H: number, sp: Space | null = null) {
  const fx = l.effects;
  if (!hasEffects(fx)) return;
  if (sp) { previewEffects(l, g, W, H, sp); return; }
  // while a preview (free transform…) replaces the layer, its pixels are elsewhere than the layer canvas
  // and change every frame: use the whole document and skip the cache
  const live = previews.has(l.id);
  let R: Rect | null, key = '';
  if (live && !l.isGroup) {
    const ab = alphaBounds(g.canvas);
    if (!ab) return;
    const ext = extent(fx);
    R = rectIntersect({ x: ab.x - ext, y: ab.y - ext, w: ab.w + ext * 2, h: ab.h + ext * 2 }, { x: 0, y: 0, w: W, h: H });
  } else {
    const a = fullArea(l, W, H);
    R = a && a.R;
    if (a && !l.isGroup) key = a.key;
  }
  if (!R) return;
  const hit = key ? cache.get(l) : undefined;
  if (hit && hit.key === key) {
    g.clearRect(0, 0, W, H);
    g.drawImage(hit.canvas, hit.x, hit.y);
    return;
  }
  const src = createCanvas(R.w, R.h);
  const sg = ctx2d(src);
  sg.drawImage(g.canvas, -R.x, -R.y);
  const out = effectsOf(src, fx, null);
  g.clearRect(0, 0, W, H);
  g.drawImage(out, R.x, R.y);
  if (key) cache.set(l, { key, canvas: out, x: R.x, y: R.y });
}

/** Effects for the screen's preview: g holds the layer in space sp (its transform maps document points there). */
function previewEffects(l: Layer, g: CanvasRenderingContext2D, W: number, H: number, sp: Space) {
  const CW = g.canvas.width, CH = g.canvas.height;
  const clear = () => { g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, CW, CH); g.restore(); };
  // the full-size result still holds (another layer is the one changing): shown reduced, as it is
  const live = previews.has(l.id);
  const fa = !live && !l.isGroup ? fullArea(l, W, H) : null;
  const hit = fa ? cache.get(l) : undefined;
  if (fa && hit && hit.key === fa.key) { clear(); g.drawImage(hit.canvas, hit.x, hit.y); return; }
  const k = Math.sqrt(sp.sx * sp.sy);
  const fx = scaled(l.effects, k);
  const ext = extent(fx);
  // the area in the canvas's pixels: the layer's (or, for a preview, its pixels') with the effects around, in the document
  let base: Rect;
  if (l.isGroup) base = { x: 0, y: 0, w: CW, h: CH };
  else if (live) {
    const ab = alphaBounds(g.canvas);
    if (!ab) return;
    base = { x: ab.x - ext, y: ab.y - ext, w: ab.w + ext * 2, h: ab.h + ext * 2 };
  } else {
    const x0 = Math.floor(l.x * sp.sx + sp.ox) - ext, y0 = Math.floor(l.y * sp.sy + sp.oy) - ext;
    const x1 = Math.ceil((l.x + l.canvas.width) * sp.sx + sp.ox) + ext, y1 = Math.ceil((l.y + l.canvas.height) * sp.sy + sp.oy) + ext;
    base = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  const dx0 = Math.floor(sp.ox), dy0 = Math.floor(sp.oy);
  const doc = { x: dx0, y: dy0, w: Math.ceil(W * sp.sx + sp.ox) - dx0, h: Math.ceil(H * sp.sy + sp.oy) - dy0 };
  const inDoc = rectIntersect(base, doc);
  const R = inDoc && rectIntersect(inDoc, { x: 0, y: 0, w: CW, h: CH });
  if (!R) return;
  const cut = R.w !== inDoc!.w || R.h !== inDoc!.h;
  const key = l.isGroup || live ? '' : `${fa?.key}|${R.x},${R.y},${R.w},${R.h}|${sp.sx},${sp.sy},${sp.ox},${sp.oy}`;
  const ph = key ? previewCache.get(l) : undefined;
  if (ph && ph.key === key) {
    clear();
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(ph.canvas, ph.x, ph.y); g.restore();
    return;
  }
  const src = createCanvas(R.w, R.h);
  ctx2d(src).drawImage(g.canvas, -R.x, -R.y);
  // a gradient overlay follows the bounds of the layer's content: when part of the layer lies out of view, they are
  // found on the whole layer, not on the part in view (the gradient would move as the view does)
  let bounds: Rect | null = null;
  if (fx.gradientOverlay.enabled && !l.isGroup && !live && cut) {
    const b = contentBounds(l, W, H);
    if (b) {
      const x0 = b.x * sp.sx + sp.ox - R.x, y0 = b.y * sp.sy + sp.oy - R.y;
      bounds = { x: x0, y: y0, w: b.w * sp.sx, h: b.h * sp.sy };
    }
  }
  const out = effectsOf(src, fx, bounds);
  clear();
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(out, R.x, R.y); g.restore();
  if (key) previewCache.set(l, { key, canvas: out, x: R.x, y: R.y });
}

/** Effects with their sizes in pixels scaled by k (the preview's scale). */
function scaled(fx: LayerEffects, k: number): LayerEffects {
  if (k === 1) return fx;
  return {
    ...fx,
    dropShadow: { ...fx.dropShadow, distance: fx.dropShadow.distance * k, size: fx.dropShadow.size * k },
    stroke: { ...fx.stroke, size: fx.stroke.size * k },
    bevel: { ...fx.bevel, size: fx.bevel.size * k, soften: fx.bevel.soften * k },
  };
}

/** How far (document pixels) effects reach past the layer's pixels, inner ones included (a bevel's blur). */
export function effectsReach(fx: LayerEffects): number {
  let e = extent(fx);
  if (fx.stroke.enabled) e = Math.max(e, fx.stroke.size + 4);
  if (fx.bevel.enabled) e = Math.max(e, Math.ceil(fx.bevel.size * 1.5 + fx.bevel.soften) + 4);
  return e;
}

/** Bounds of a layer's visible pixels (mask applied) within the document, found on a reduced copy; kept per version. */
const boundsCache = new WeakMap<Layer, { key: string; r: Rect | null }>();
function contentBounds(l: Layer, W: number, H: number): Rect | null {
  const key = `${l.version}|${l.x},${l.y},${l.canvas.width},${l.canvas.height}|${l.mask ? l.mask.enabled : ''}|${W}x${H}`;
  const hit = boundsCache.get(l);
  if (hit && hit.key === key) return hit.r;
  const k = Math.min(1, 512 / Math.max(W, H));
  const c = createCanvas(W * k, H * k), cg = ctx2d(c);
  cg.setTransform(k, 0, 0, k, 0, 0);
  cg.drawImage(l.canvas, l.x, l.y);
  const m = l.mask;
  if (m && m.enabled) {
    cg.save();
    if (m.fill === 255) { cg.beginPath(); cg.rect(m.x, m.y, m.canvas.width, m.canvas.height); cg.clip(); }
    cg.globalCompositeOperation = 'destination-in';
    cg.drawImage(m.canvas, m.x, m.y);
    cg.restore();
  }
  const ab = alphaBounds(c, 8);
  const r = ab && { x: ab.x / k, y: ab.y / k, w: ab.w / k, h: ab.h / k };
  boundsCache.set(l, { key, r });
  return r;
}

/**
 * The layer's pixels `src` with its effects: the drop shadow, the outer bevel and stroke below the pixels, the overlays,
 * the inner bevel and stroke on top. `bounds`: those of the content in src, which a gradient overlay follows (found
 * in src when null).
 */
function effectsOf(src: HTMLCanvasElement, fx: LayerEffects, bounds: Rect | null): HTMLCanvasElement {
  const R = { w: src.width, h: src.height };
  const A = alphaOf(src);
  const out = createCanvas(R.w, R.h);
  const og = ctx2d(out);
  const silhouette = (color: string) => {
    const c = createCanvas(R.w, R.h), cg = ctx2d(c);
    cg.drawImage(src, 0, 0);
    cg.globalCompositeOperation = 'source-in';
    cg.fillStyle = color; cg.fillRect(0, 0, R.w, R.h);
    return c;
  };

  // 1. drop shadow
  const ds = fx.dropShadow;
  if (ds.enabled) {
    const a = (ds.angle * Math.PI) / 180;
    const dx = -Math.cos(a) * ds.distance, dy = Math.sin(a) * ds.distance;
    let sil = silhouette(css(ds.color));
    if (ds.spread > 0 && ds.size > 0) sil = dilate(sil, A, R.w, R.h, (ds.spread / 100) * ds.size, css(ds.color));
    og.save();
    og.globalAlpha = ds.opacity;
    drawBlurred(og, sil, dx, dy, ds.size / 2);
    og.restore();
  }

  // 2. bevel (outer part) and stroke (outside part) go below the content
  const bevel = fx.bevel.enabled ? bevelMaps(src, A, R.w, R.h, fx) : null;
  if (bevel) drawBevel(og, bevel.outerHL, bevel.outerSH, fx, 'source-over');
  const stroke = fx.stroke.enabled ? strokeMaps(A, R.w, R.h, fx) : null;
  if (stroke?.outer) drawColored(og, stroke.outer, R.w, R.h, css(fx.stroke.color), fx.stroke.opacity, 'source-over');

  // 3. content
  og.drawImage(src, 0, 0);

  // 4. overlays (gradient, then color on top — like Photoshop)
  // gradient overlay is aligned to the visible content bounds (like Photoshop's 'Align with layer')
  const go = fx.gradientOverlay;
  if (go.enabled) {
    bounds ??= alphaBounds(src, 8) || { x: 0, y: 0, w: R.w, h: R.h };
    const c = createCanvas(R.w, R.h), cg = ctx2d(c);
    const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2;
    const a = (go.angle * Math.PI) / 180;
    const stops = go.reverse ? go.stops.map(s => ({ ...s, pos: 1 - s.pos })).reverse() : go.stops;
    let gr: CanvasGradient;
    if (go.type === 'radial') {
      gr = cg.createRadialGradient(cx, cy, 0, cx, cy, (Math.max(bounds.w, bounds.h) / 2) * (go.scale / 100));
    } else {
      const L = ((Math.abs(bounds.w * Math.cos(a)) + Math.abs(bounds.h * Math.sin(a))) / 2) * (go.scale / 100);
      const ux = Math.cos(a), uy = -Math.sin(a);
      gr = cg.createLinearGradient(cx - ux * L, cy - uy * L, cx + ux * L, cy + uy * L);
    }
    for (const s of [...stops].sort((p, q) => p.pos - q.pos)) gr.addColorStop(Math.min(1, Math.max(0, s.pos)), css(s.color));
    cg.fillStyle = gr; cg.fillRect(0, 0, R.w, R.h);
    cg.globalCompositeOperation = 'destination-in'; cg.drawImage(src, 0, 0);
    og.save(); og.globalAlpha = go.opacity; og.globalCompositeOperation = go.blend === 'normal' ? 'source-atop' : compositeOp(go.blend); og.drawImage(c, 0, 0); og.restore();
  }
  const co = fx.colorOverlay;
  if (co.enabled) {
    const c = silhouette(css(co.color));
    og.save(); og.globalAlpha = co.opacity; og.globalCompositeOperation = co.blend === 'normal' ? 'source-atop' : compositeOp(co.blend); og.drawImage(c, 0, 0); og.restore();
  }

  // 5. inner bevel and inner/center stroke on top
  if (bevel) drawBevel(og, bevel.innerHL, bevel.innerSH, fx, 'source-atop');
  if (stroke?.inner) drawColored(og, stroke.inner, R.w, R.h, css(fx.stroke.color), fx.stroke.opacity, 'source-over');
  return out;
}

function alphaOf(c: HTMLCanvasElement): Uint8Array {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  const a = new Uint8Array(c.width * c.height);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  return a;
}

/** Draw a coverage map (0..1) as a solid color. */
function drawColored(g: CanvasRenderingContext2D, cov: Float32Array, w: number, h: number, color: string, opacity: number, op: GlobalCompositeOperation) {
  const c = createCanvas(w, h), cg = ctx2d(c);
  const img = cg.createImageData(w, h);
  for (let i = 0; i < cov.length; i++) img.data[i * 4 + 3] = cov[i] * 255;
  cg.putImageData(img, 0, 0);
  cg.globalCompositeOperation = 'source-in'; cg.fillStyle = color; cg.fillRect(0, 0, w, h);
  g.save(); g.globalAlpha = opacity; g.globalCompositeOperation = op; g.drawImage(c, 0, 0); g.restore();
}

function dilate(sil: HTMLCanvasElement, A: Uint8Array, w: number, h: number, r: number, color: string): HTMLCanvasElement {
  const inside = new Uint8Array(A.length);
  for (let i = 0; i < A.length; i++) inside[i] = A[i] >= 128 ? 1 : 0;
  const d = distanceTransform(inside, w, h);
  const cov = new Float32Array(A.length);
  for (let i = 0; i < A.length; i++) cov[i] = Math.max(A[i] / 255, Math.min(1, Math.max(0, r - d[i] + 0.5)));
  const c = createCanvas(w, h);
  drawColored(ctx2d(c), cov, w, h, color, 1, 'source-over');
  void sil;
  return c;
}

/* ---------- stroke via euclidean distance transform ---------- */
function strokeMaps(A: Uint8Array, w: number, h: number, fx: LayerEffects) {
  const size = fx.stroke.size, pos = fx.stroke.position;
  const inside = new Uint8Array(A.length), outside = new Uint8Array(A.length);
  for (let i = 0; i < A.length; i++) { const v = A[i] >= 128 ? 1 : 0; inside[i] = v; outside[i] = 1 - v; }
  const outR = pos === 'outside' ? size : pos === 'center' ? size / 2 : 0;
  const inR = pos === 'inside' ? size : pos === 'center' ? size / 2 : 0;
  let outer: Float32Array | null = null, inner: Float32Array | null = null;
  if (outR > 0) {
    const dOut = distanceTransform(inside, w, h);
    const dIn = distanceTransform(outside, w, h);
    outer = new Float32Array(A.length);
    for (let i = 0; i < A.length; i++) {
      if (!inside[i]) outer[i] = Math.min(1, Math.max(0, outR - dOut[i] + 0.5));
      else if (dIn[i] <= 1.5) outer[i] = 1 - A[i] / 255; // fill under anti-aliased edges
    }
  }
  if (inR > 0) {
    const dIn = distanceTransform(outside, w, h);
    inner = new Float32Array(A.length);
    for (let i = 0; i < A.length; i++) if (inside[i] || A[i]) inner[i] = Math.min(1, Math.max(0, inR - dIn[i] + 0.5)) * (A[i] / 255);
  }
  return { outer, inner };
}

/* ---------- bevel & emboss ---------- */
function bevelMaps(src: HTMLCanvasElement, A: Uint8Array, w: number, h: number, fx: LayerEffects) {
  const b = fx.bevel;
  // height map: blurred alpha
  const sigma = Math.max(0.5, b.size / 2);
  let Hm: Uint8Array;
  if (canvasBlurWorks()) {
    const hc = createCanvas(w, h), hg = ctx2d(hc);
    hg.filter = `blur(${sigma}px)`;
    hg.drawImage(src, 0, 0);
    Hm = alphaOf(hc);
  } else {
    const bl = blurChannel(A, w, h, sigma);
    Hm = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const o = (y + bl.pad) * bl.w + bl.pad;
      for (let x = 0; x < w; x++) Hm[y * w + x] = Math.round(bl.data[o + x]);
    }
  }
  const a = (b.angle * Math.PI) / 180, alt = (b.altitude * Math.PI) / 180;
  const Lx = Math.cos(a) * Math.cos(alt), Ly = -Math.sin(a) * Math.cos(alt), Lz = Math.sin(alt);
  const k = (b.depth / 100) * Math.max(1, b.size) * 1.25 * (b.direction === 'down' ? -1 : 1);
  const mk = () => new Float32Array(w * h);
  const innerHL = mk(), innerSH = mk(), outerHL = mk(), outerSH = mk();
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const hv = Hm[i];
      if (hv === 0 && A[i] === 0) continue;
      const gx = (Hm[i + 1] - Hm[i - 1]) / 255, gy = (Hm[i + w] - Hm[i - w]) / 255;
      const nx = -gx * k, ny = -gy * k;
      const dot = (nx * Lx + ny * Ly + Lz) / Math.sqrt(nx * nx + ny * ny + 1);
      const diff = Math.max(-1, Math.min(1, (dot - Lz) * 2));
      const ai = A[i] / 255;
      const style = b.style;
      if (style === 'inner' || style === 'emboss' || style === 'pillow') {
        if (diff > 0) innerHL[i] = diff * ai; else innerSH[i] = -diff * ai;
      }
      if (style === 'outer' || style === 'emboss' || style === 'pillow') {
        const ao = (1 - ai) * (hv / 255 > 0.01 ? 1 : 0);
        const dd = style === 'pillow' ? -diff : diff;
        if (dd > 0) outerHL[i] = dd * ao; else outerSH[i] = -dd * ao;
      }
    }
  }
  return { innerHL, innerSH, outerHL, outerSH, w, h };
}

function drawBevel(g: CanvasRenderingContext2D, hl: Float32Array, sh: Float32Array, fx: LayerEffects, op: GlobalCompositeOperation) {
  const b = fx.bevel;
  const w = g.canvas.width, h = g.canvas.height;
  const draw = (cov: Float32Array, color: string, opacity: number) => {
    const c = createCanvas(w, h), cg = ctx2d(c);
    const img = cg.createImageData(w, h);
    let any = false;
    for (let i = 0; i < cov.length; i++) { const v = cov[i]; if (v > 0) { img.data[i * 4 + 3] = v * 255; any = true; } }
    if (!any) return;
    cg.putImageData(img, 0, 0);
    cg.globalCompositeOperation = 'source-in'; cg.fillStyle = color; cg.fillRect(0, 0, w, h);
    g.save();
    g.globalAlpha = opacity;
    g.globalCompositeOperation = op;
    drawBlurred(g, c, 0, 0, b.soften / 2);
    g.restore();
  };
  draw(hl, css(b.highlightColor), b.highlightOpacity);
  draw(sh, css(b.shadowColor), b.shadowOpacity);
}

export function installEffects() { hooks.effects = renderEffects; hooks.reach = effectsReach; }
