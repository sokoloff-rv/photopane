import {
  Layer, LayerEffects, Surface, BlendMode, BevelFx, DropShadowFx, InnerShadowFx, OuterGlowFx, InnerGlowFx, StrokeFx, SatinFx, Contour, compositeOp, hasEffects,
} from './layer';
import { gradientCanvas } from './gradient';
import { createCanvas, ctx2d, Rect, rectIntersect, alphaBounds } from './util';
import { css, RGB } from './color';
import { distanceTransform } from './selection';
import { applyMask, canvasHolds, heldArea, hooks, maskPreviews, previews, reachOf, renderArea, renderChildren, Space, ComposeOpts } from './render';
import { blurChannel, blurReach, canvasBlurWorks, drawBlurred } from './blur';

/*
 * Layer style rendering: drop shadows, outer glow, strokes, bevel & emboss, inner shadows, inner glow, satin, color and
 * gradient overlays, and the fill opacity of the layer's own pixels. Shadows, glows and strokes blend in their own
 * modes with what lies below the layer; the layer's own pixels in the layer's mode.
 */

const on = <T extends { enabled: boolean }>(list: T[]) => list.filter(f => f.enabled);

/** How far (pixels) effects reach out of the layer's pixels. */
function extent(fx: LayerEffects): number {
  let e = 0;
  for (const s of on(fx.dropShadow)) e = Math.max(e, s.distance + s.size * 1.5 + s.spread);
  if (fx.outerGlow.enabled) e = Math.max(e, fx.outerGlow.size * 1.5);
  for (const s of on(fx.stroke)) if (s.position !== 'inside') e = Math.max(e, s.size);
  if (fx.bevel.enabled && fx.bevel.style !== 'inner') e = Math.max(e, fx.bevel.size * 1.5 + fx.bevel.soften);
  return Math.ceil(e) + 4;
}

/* ---------- a layer's effects made, and drawn over what lies below ---------- */

/** A canvas drawn in its turn with this compositing and opacity. `own`: made here (drawn on when merging). */
interface Part { kind: 'part'; c: HTMLCanvasElement; op: GlobalCompositeOperation; alpha: number; own?: boolean }
/**
 * The layer's own pixels made opaque, at the fill's opacity in the layer's mode, with the effects inside the shape over
 * them, all over the whole of the shape: its transparency is applied to the result at the end (an overlay covers the
 * shape fully even where its pixels are half transparent, and a glow blends with what lies below a transparent fill).
 */
interface Inside { kind: 'inside'; opaque: HTMLCanvasElement; op: GlobalCompositeOperation; fill: number; parts: Part[] }
/** The pixels of a clipping mask's base, with the layers clipped to it: given when drawing. */
interface Content { kind: 'content'; op: GlobalCompositeOperation }
type Step = Part | Inside | Content;
/** A layer's effects made (canvases w × h): drawn in turn over what lies below the layer (see compose). */
interface Made { w: number; h: number; src: HTMLCanvasElement | null; steps: Step[] }

/**
 * The compositing of an effect drawn in one color (null: in several) in a blend mode. Black multiplied or darkened, and
 * white screened or lightened, give that color whatever is below, as drawn normally: so they are drawn (black shadows
 * in Multiply, the usual ones, at once with the rest, not over a copy of what is below).
 */
function modeOf(b: BlendMode, color: RGB | null): GlobalCompositeOperation {
  if (color) {
    const r = Math.round(color.r), g = Math.round(color.g), bl = Math.round(color.b);
    const black = r === 0 && g === 0 && bl === 0, white = r === 255 && g === 255 && bl === 255;
    if ((black && (b === 'multiply' || b === 'darken')) || (white && (b === 'screen' || b === 'lighten'))) return 'source-over';
  }
  return compositeOp(b);
}

/** Add a step drawing c; one drawn normally after another is merged into it (one canvas fewer to keep and draw). */
function addPart(list: Step[], c: HTMLCanvasElement, op: GlobalCompositeOperation, alpha: number) {
  if (alpha <= 0) return;
  const last = list[list.length - 1];
  if (op === 'source-over' && last?.kind === 'part' && last.op === 'source-over') {
    if (!last.own) {
      const m = createCanvas(c.width, c.height);
      drawOn(ctx2d(m), last.c, last.alpha, 'source-over');
      last.c = m; last.alpha = 1; last.own = true;
    }
    drawOn(ctx2d(last.c), c, alpha, 'source-over');
    return;
  }
  list.push({ kind: 'part', c, op, alpha });
}

/** A temporary canvas of each slot, kept while the size stays (the same layer drawn frame after frame). */
const temps: HTMLCanvasElement[] = [];
function temp(w: number, h: number, slot: number): CanvasRenderingContext2D {
  let c = temps[slot];
  if (!c || c.width !== w || c.height !== h) { c = createCanvas(w, h); temps[slot] = c; }
  const g = ctx2d(c);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, w, h);
  return g;
}

/** Where a Made's canvases go on the target: pixel (u, v) of them lands on (x + u·sx, y + v·sy). */
interface At { x: number; y: number; sx: number; sy: number }

/**
 * Draw made effects with the layer over target g (what lies below the layer), at opacity. `content`: the pixels of a
 * clipping mask's base (in g's pixels at (x, y)). Effects that all blend normally are drawn at once; otherwise they
 * are drawn in turn over a copy of what lies below, which then takes its place (at the layer's opacity).
 */
function compose(g: CanvasRenderingContext2D, m: Made, at: At, opacity: number, content: { c: HTMLCanvasElement; x: number; y: number } | null,
  part: Rect | null = null) {
  const st = m.steps;
  if (!st.length) return;
  g.save();
  const only = st.length === 1 && st[0].kind === 'part' && st[0].op === 'source-over' ? st[0] : null;
  if (only) {
    g.setTransform(at.sx, 0, 0, at.sy, at.x, at.y);
    g.globalAlpha = opacity * only.alpha;
    g.globalCompositeOperation = 'source-over';
    g.drawImage(only.c, 0, 0);
    g.restore();
    return;
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  // (within the part being composited again: the rest of g is kept as it is)
  const X0 = Math.max(0, Math.floor(at.x), part ? Math.floor(part.x) : 0), Y0 = Math.max(0, Math.floor(at.y), part ? Math.floor(part.y) : 0);
  const X1 = Math.min(g.canvas.width, Math.ceil(at.x + m.w * at.sx), part ? Math.ceil(part.x + part.w) : Infinity);
  const Y1 = Math.min(g.canvas.height, Math.ceil(at.y + m.h * at.sy), part ? Math.ceil(part.y + part.h) : Infinity);
  const w = X1 - X0, h = Y1 - Y0;
  if (w <= 0 || h <= 0) { g.restore(); return; }
  const wg = temp(w, h, 0);
  wg.drawImage(g.canvas, -X0, -Y0);
  let below: HTMLCanvasElement | null = null;
  if (opacity < 1) { const bg = temp(w, h, 1); bg.drawImage(wg.canvas, 0, 0); below = bg.canvas; }
  const place = (c: CanvasRenderingContext2D) => c.setTransform(at.sx, 0, 0, at.sy, at.x - X0, at.y - Y0);
  const draw = (c: CanvasRenderingContext2D, img: CanvasImageSource, alpha: number, op: GlobalCompositeOperation) => {
    c.globalAlpha = alpha; c.globalCompositeOperation = op; c.drawImage(img, 0, 0);
  };
  for (const s of st) {
    if (s.kind === 'part') { place(wg); draw(wg, s.c, s.alpha, s.op); }
    else if (s.kind === 'content') {
      if (!content) continue;
      wg.setTransform(1, 0, 0, 1, content.x - X0, content.y - Y0);
      draw(wg, content.c, 1, s.op);
    } else {
      // the inside at full coverage over a copy of what is below, then the shape's transparency: A·inside + (1 − A)·below
      const ig = temp(w, h, 2);
      ig.drawImage(wg.canvas, 0, 0);
      place(ig);
      draw(ig, s.opaque, s.fill, s.op);
      for (const p of s.parts) draw(ig, p.c, p.alpha, p.op);
      draw(ig, m.src!, 1, 'destination-in');
      place(wg);
      draw(wg, m.src!, 1, 'destination-out');
      wg.setTransform(1, 0, 0, 1, 0, 0);
      draw(wg, ig.canvas, 1, 'lighter');
    }
  }
  // the result takes the place of what was below (within any clip g has); at an opacity, mixed with it
  g.beginPath(); g.rect(X0, Y0, w, h); g.clip();
  g.clearRect(X0, Y0, w, h);
  if (below) {
    g.globalAlpha = 1 - opacity; g.globalCompositeOperation = 'source-over';
    g.drawImage(below, X0, Y0);
    g.globalAlpha = opacity; g.globalCompositeOperation = 'lighter';
  } else { g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
  g.drawImage(wg.canvas, X0, Y0);
  g.restore();
}

/* ---------- caches and the areas effects are made over ---------- */

interface Kept { key: string; made: Made; x: number; y: number; n: number }
/** How many results have been made (Kept.n: its number). */
let results = 0;
const cache = new WeakMap<Layer, Kept>();
/** The same for the screen's preview (reduced, or a part of the picture), kept apart from the full-size results. */
const previewCache = new WeakMap<Layer, Kept>();
/** And for the layers of a group drawn small, beside the preview, to find its bounds (see groupBounds). */
const roughCache = new WeakMap<Layer, Kept>();
/** The number of the result each layer was drawn from in the preview last: its own there, or the full-size one reduced. */
const shownFrom = new WeakMap<Layer, number>();

/**
 * All that the picture of a layer, or of a group with what it holds, is made of, as a key: two pictures with the same
 * one are the same. Empty while any of it is shown otherwise than it is (a transform, a correction, a piece dragged).
 */
function contentKey(l: Layer): string {
  if (previews.has(l.id) || maskPreviews.has(l.id)) return '';
  const at = (s: Surface) => `${s.x},${s.y},${s.w},${s.h}`, m = l.mask;
  let k = `${l.id},${l.version},${at(l.content)},${l.visible},${l.opacity},${l.fillOpacity},${l.blend},${l.clipped}`;
  if (m) k += `,${m.enabled},${m.fill},${at(m)}`;
  if (hasEffects(l.effects)) k += JSON.stringify(l.effects);
  for (const c of l.children) {
    const h = contentKey(c);
    if (!h) return '';
    k += `(${h})`;
  }
  return k;
}

/** How many pixels the canvases of an effects' result hold. */
const pixelsIn = ({ made: m }: Kept) => m.w * m.h * m.steps.reduce((n, s) => n + (s.kind === 'inside' ? 1 + s.parts.length : s.kind === 'part' ? 1 : 0), m.src ? 1 : 0);

/**
 * The results of a document's groups are kept together up to this many pixels (128 MB; the tests lower it), those at full
 * size and the preview's each by themselves, one alone however large: a group may be as large as the picture. Beyond,
 * those kept already stay, and the others are made anew each time.
 */
export const groupLimits = { kept: 32_000_000 };
function keep(kepts: WeakMap<Layer, Kept>, l: Layer, k: Kept) {
  kepts.delete(l);
  if (l.isGroup) {
    let root = l, held = 0;
    while (root.parent) root = root.parent;
    for (const x of root.descendants()) {
      const o = x.isGroup && kepts.get(x);
      if (!o) continue;
      // (nothing of a group that is not drawn is kept from the others)
      if (x.effectiveVisible && hasEffects(x.effects)) held += pixelsIn(o); else kepts.delete(x);
    }
    if (held && held + pixelsIn(k) > groupLimits.kept) return;
  }
  kepts.set(l, k);
}

/** The opacity of the layer's own pixels under its effects (groups have none of their own). */
const fillOf = (l: Layer) => (l.isGroup ? 1 : l.fillOpacity);

/**
 * How far past the edge of a canvas holding the layer its effects have to be made to be right within it: one pixel, for
 * the layer's edge to be found where it ends at the canvas's own edge too (an inner stroke runs along it as along any
 * other); more where the shape grown by a spread, or a bevel's shading around it, is blurred and moved from out there.
 */
function roomPast(fx: LayerEffects): number {
  let e = 0;
  for (const s of on(fx.dropShadow)) if (s.spread > 0) e = Math.max(e, s.distance + blurReach((s.size * (100 - s.spread)) / 200) + 1);
  const g = fx.outerGlow, b = fx.bevel;
  if (g.enabled && g.spread > 0 && g.technique !== 'precise') e = Math.max(e, blurReach((g.size * (100 - g.spread)) / 200) + 1);
  if (b.enabled && b.style !== 'inner' && b.soften > 0) e = Math.max(e, blurReach(b.soften / 2) + 1);
  return Math.ceil(e) + 1;
}

/** The area the effects of a layer over r are made over: with what they reach around it, as far as `held` and roomPast. */
function roomFor(r: Rect, fx: LayerEffects, held: Rect): Rect | null {
  const ext = extent(fx), p = [roomPast(fx), 1].find(p => canvasHolds(held.w + p * 2, held.h + p * 2)) ?? 0;
  return rectIntersect({ x: r.x - ext, y: r.y - ext, w: r.w + ext * 2, h: r.h + ext * 2 }, { x: held.x - p, y: held.y - p, w: held.w + p * 2, h: held.h + p * 2 });
}

/**
 * The area a layer's effects are made over at full size, and the key of the result there (empty: not to be kept, see
 * contentKey). `held`: see heldArea.
 */
function fullArea(l: Layer, held: Rect, W: number, H: number, o: ComposeOpts): { R: Rect; key: string } | null {
  const fx = l.effects;
  const R = roomFor(l.isGroup ? held : { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height }, fx, held);
  if (!R) return null;
  const c = l.isGroup ? contentKey(l) : `${l.version}`;
  return { R, key: c && `${c}|${JSON.stringify(fx)}|${fillOf(l)}|${o.op}|${!!o.shape || !!o.clip}|${R.x},${R.y},${R.w},${R.h}|${W}x${H}|${l.mask ? l.mask.enabled : ''}` };
}

function crop(c: HTMLCanvasElement, R: Rect): HTMLCanvasElement {
  const s = createCanvas(R.w, R.h);
  ctx2d(s).drawImage(c, -R.x, -R.y);
  return s;
}

/**
 * Draw layer l, held by t, with its effects onto g (see hooks.compose): t holds the whole document at full size (sp
 * null, or a full one: with what the layer has past the picture's edge), or the screen's preview in space sp (see
 * render.ts), where they are made at its scale: a shadow 40 px wide at full size is 10 px wide at 25 %, as it is seen
 * there. With t null (see hooks.kept): from the result kept, else false, and nothing is drawn; g null: only that is told.
 */
export function composeEffects(l: Layer, t: CanvasRenderingContext2D | null, g: CanvasRenderingContext2D | null, W: number, H: number, sp: Space | null, o: ComposeOpts): boolean {
  const fx = l.effects;
  if (!hasEffects(fx)) return true;
  const shape = o.shape ?? t;
  const content = o.content ?? (o.shape && t ? { c: t.canvas, x: o.x, y: o.y } : null);
  if (sp && !sp.full) { if (shape) previewEffects(l, shape, g!, W, H, sp, o, content); return !!shape; }
  // while a preview (free transform…) replaces the layer, its pixels are elsewhere than the layer canvas
  // and change every frame: the cache is skipped, and make finds them, on a copy. (Not read from this canvas: with a
  // video card, the browser keeps one read twice in the computer's own memory from then on, and brought the whole of a
  // large layer there to draw it on this one, for every frame)
  const live = previews.has(l.id), ox = sp?.ox ?? 0, oy = sp?.oy ?? 0;
  const held = { x: -ox, y: -oy, w: sp?.w ?? W, h: sp?.h ?? H };
  let R: Rect | null, key = '';
  if (live && !shape) return false;
  if (live && !l.isGroup) R = roomFor({ x: -ox, y: -oy, w: shape!.canvas.width, h: shape!.canvas.height }, fx, held);
  else {
    const a = fullArea(l, held, W, H, o);
    R = a && a.R;
    if (a) key = a.key;
  }
  if (!R) return true;
  const hit = key ? cache.get(l) : undefined;
  let kept = hit && hit.key === key ? hit : null;
  if (!kept) {
    if (!shape) return false;
    const m = make(shape.canvas, { ...R, x: R.x + ox, y: R.y + oy }, fx, { x: ox, y: oy, w: W, h: H }, null, fillOf(l), o);
    kept = { key, made: m.made, x: m.x - ox, y: m.y - oy, n: ++results };
    if (key) keep(cache, l, kept);
  }
  if (g) compose(g, kept.made, { x: kept.x + ox + o.x, y: kept.y + oy + o.y, sx: 1, sy: 1 }, o.opacity, content, o.part ?? null);
  return true;
}

/**
 * Make the effects of the pixels of canvas c over area R (in its pixels), narrowed to where the pixels are with as much
 * around them as the effects reach (a layer's canvas is often much larger than what is on it). `doc`: the document, and
 * bounds: see effectsOf, both in c's pixels.
 */
function make(c: HTMLCanvasElement, R: Rect, fx: LayerEffects, doc: DocArea, bounds: Rect | null, fill: number, o: ComposeOpts): { made: Made; x: number; y: number } {
  let src = crop(c, R);
  const b = alphaBounds(src);
  if (!b) return { made: { w: 0, h: 0, src: null, steps: [] }, x: R.x, y: R.y };
  const ext = extent(fx);
  const T = rectIntersect({ x: b.x - ext, y: b.y - ext, w: b.w + ext * 2, h: b.h + ext * 2 }, { x: 0, y: 0, w: R.w, h: R.h })!;
  if (T.w !== R.w || T.h !== R.h) {
    const all = src;
    src = crop(all, T);
    all.width = all.height = 0;   // (a canvas let go gives back its memory at once)
    R = { x: R.x + T.x, y: R.y + T.y, w: T.w, h: T.h };
  }
  const at = <T extends Rect>(r: T) => ({ ...r, x: r.x - R.x, y: r.y - R.y });
  return { made: effectsOf(src, fx, at(doc), bounds && at(bounds), fill, o.op, !!o.shape), x: R.x, y: R.y };
}

/** Effects for the screen's preview: `shape` holds the layer in space sp (its transform maps document points there). */
function previewEffects(l: Layer, shape: CanvasRenderingContext2D, g: CanvasRenderingContext2D, W: number, H: number, sp: Space, o: ComposeOpts,
  content: { c: HTMLCanvasElement; x: number; y: number } | null) {
  const CW = shape.canvas.width, CH = shape.canvas.height;
  // the full-size result still holds (another layer is the one changing): shown reduced, as it is
  // (a group's is not: what it holds is drawn sharper here than a large result reduced)
  const live = previews.has(l.id);
  const fa = !live ? fullArea(l, heldArea(l, W, H, null), W, H, o) : null;
  const hit = fa && !l.isGroup ? cache.get(l) : undefined;
  if (fa && hit && hit.key === fa.key) {
    shownFrom.set(l, hit.n);
    compose(g, hit.made, { x: hit.x * sp.sx + sp.ox + o.x, y: hit.y * sp.sy + sp.oy + o.y, sx: sp.sx, sy: sp.sy }, o.opacity, content);
    return;
  }
  const k = Math.sqrt(sp.sx * sp.sy);
  const fx = scaledEffects(l.effects, k);
  // the area in the canvas's pixels: the layer's (or, for a preview, its pixels') with the effects around
  const held = { x: 0, y: 0, w: CW, h: CH };
  let base: Rect | null = held;
  if (!live && !l.isGroup) {
    const x0 = Math.floor(l.x * sp.sx + sp.ox), y0 = Math.floor(l.y * sp.sy + sp.oy);
    base = { x: x0, y: y0, w: Math.ceil((l.x + l.canvas.width) * sp.sx + sp.ox) - x0, h: Math.ceil((l.y + l.canvas.height) * sp.sy + sp.oy) - y0 };
  }
  const R = base && roomFor(base, fx, held);
  if (!R) return;
  // (a group's is made of those its layers with a style were just drawn from)
  const from = l.isGroup ? [...l.descendants()].map(x => (hasEffects(x.effects) ? shownFrom.get(x) : '')).join() : '';
  const key = live || (l.isGroup && !fa?.key) ? '' : `${fa?.key}|${R.x},${R.y},${R.w},${R.h}|${sp.sx},${sp.sy},${sp.ox},${sp.oy}|${from}`;
  const kepts = sp.rough ? roughCache : previewCache, ph = key ? kepts.get(l) : undefined;
  let kept = ph && ph.key === key ? ph : null;
  if (!kept) {
    // gradients (overlays, strokes) follow the bounds of the layer's content: when part of the layer lies out of view,
    // they are found on the whole layer, not on the part in view (the gradient would move as the view does)
    let bounds: Rect | null = null;
    const cut = (r: Rect) => Math.max(r.x, 0) * sp.sx + sp.ox < -0.01 || Math.max(r.y, 0) * sp.sy + sp.oy < -0.01
      || Math.min(r.x + r.w, W) * sp.sx + sp.ox > CW + 0.01 || Math.min(r.y + r.h, H) * sp.sy + sp.oy > CH + 0.01;
    // (a group's content may lie anywhere in the picture. The bounds come from a small copy: with all of the content in
    // view after all, what is seen gives them to the pixel)
    if (usesBounds(fx) && (l.isGroup || !live) && cut(l.isGroup ? { x: 0, y: 0, w: W, h: H } : { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height })) {
      const b = l.isGroup ? groupBounds(l, W, H) : contentBounds(l, W, H);
      if (b && cut(b)) bounds = { x: b.x * sp.sx + sp.ox, y: b.y * sp.sy + sp.oy, w: b.w * sp.sx, h: b.h * sp.sy };
    }
    const dx = Math.floor(sp.ox), dy = Math.floor(sp.oy);
    const doc = { x: dx, y: dy, w: Math.ceil(W * sp.sx + sp.ox - 0.01) - dx, h: Math.ceil(H * sp.sy + sp.oy - 0.01) - dy, mixed: k < 1 ? 1 : 0 };
    kept = { key, ...make(shape.canvas, R, fx, doc, bounds, fillOf(l), o), n: ++results };
    if (key && !(l.isGroup && o.passing)) keep(kepts, l, kept);
  }
  shownFrom.set(l, kept.n);
  compose(g, kept.made, { x: kept.x + o.x, y: kept.y + o.y, sx: 1, sy: 1 }, o.opacity, content);
}

/** Whether some effect lays a gradient over the content's bounds. */
const usesBounds = (fx: LayerEffects) => fx.gradientOverlay.some(f => f.enabled) || fx.stroke.some(f => f.enabled && f.fill === 'gradient');

/** Effects with their sizes in pixels scaled by k (the preview's scale, or a picture's when it is resampled). */
export function scaledEffects(fx: LayerEffects, k: number): LayerEffects {
  if (k === 1) return fx;
  return {
    ...fx,
    dropShadow: fx.dropShadow.map(s => ({ ...s, distance: s.distance * k, size: s.size * k })),
    innerShadow: fx.innerShadow.map(s => ({ ...s, distance: s.distance * k, size: s.size * k })),
    outerGlow: { ...fx.outerGlow, size: fx.outerGlow.size * k },
    innerGlow: { ...fx.innerGlow, size: fx.innerGlow.size * k },
    satin: { ...fx.satin, distance: fx.satin.distance * k, size: fx.satin.size * k },
    stroke: fx.stroke.map(s => ({ ...s, size: s.size * k })),
    bevel: { ...fx.bevel, size: fx.bevel.size * k, soften: fx.bevel.soften * k },
  };
}

/** How far (document pixels) effects reach past the layer's pixels, inner ones included (a bevel's blur). */
export function effectsReach(fx: LayerEffects): number {
  let e = extent(fx);
  for (const s of on(fx.stroke)) e = Math.max(e, s.size + 4);
  if (fx.bevel.enabled) e = Math.max(e, Math.ceil(fx.bevel.size * 1.5 + fx.bevel.soften) + 4);
  for (const s of on(fx.innerShadow)) e = Math.max(e, Math.ceil(s.distance + s.size * 1.5) + 4);
  if (fx.innerGlow.enabled) e = Math.max(e, Math.ceil(fx.innerGlow.size * 1.5) + 4);
  if (fx.satin.enabled) e = Math.max(e, Math.ceil(fx.satin.distance + fx.satin.size * 1.5) + 4);
  return e;
}

/**
 * How far (document pixels) around a layer a change of its pixels shows: as far as its style reaches and, around that,
 * those of the groups it is in; 0 with none on. Null when it may show anywhere in the picture: a gradient in a group's
 * style follows the bounds of all the group holds, and changes away from the layer too.
 */
export function changeReach(l: Layer): number | null {
  let r = 0;
  for (let x: Layer | null = l; x; x = x.parent) {
    const fx = x.effects;
    if (!hasEffects(fx)) continue;
    if (x !== l && usesBounds(fx)) return null;
    r += effectsReach(fx);
  }
  return Math.ceil(r);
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
 * The same of what a group holds, as it is drawn (its layers' masks, styles and clipping, a piece being dragged, its own
 * mask), found anew each time: any of its layers may be the one that changes.
 */
function groupBounds(l: Layer, W: number, H: number): Rect | null {
  const all = { x: 0, y: 0, w: W, h: H }, r = rectIntersect(reachOf(l, true) ?? all, all);
  if (!r) return null;
  const k = Math.min(1, 512 / Math.max(r.w, r.h));
  const ab = alphaBounds(renderArea(r, g => { renderChildren(l.children, g, W, H); applyMask(g, l, W, H); }, k), 8);
  return ab && { x: r.x + ab.x / k, y: r.y + ab.y / k, w: ab.w / k, h: ab.h / k };
}

/* ---------- the effects ---------- */

/**
 * The document's area in the pixels effects are made from. `mixed`: how many of its pixels at each edge hold some of
 * what lies past it too (a layer reduced into the preview).
 */
interface DocArea extends Rect { mixed?: number }

/**
 * The shape effects are made from: src (its alpha A, changed here with it) with what lies past the document's edge
 * (`doc`: its area in src) counted only where the layer crosses that edge, a pixel out there no more opaque than the
 * document's pixel nearest to it. So a shadow goes on to the edge without a gap, and no inner stroke runs along it;
 * while a part erased or hidden up to the edge has no shadow, glow or stroke there: its pixels past the edge are still
 * kept, where no tool reaches them. Returns a canvas with that alpha (out there of no colour), src itself when nothing
 * changes.
 */
function crossing(src: HTMLCanvasElement, A: Uint8Array, doc: DocArea): HTMLCanvasElement {
  const w = src.width, h = src.height, r = doc.x + doc.w, b = doc.y + doc.h, e = doc.mixed ?? 0;
  const past = [{ x: 0, y: 0, w, h: doc.y }, { x: 0, y: b, w, h: h - b }, { x: 0, y: doc.y, w: doc.x, h: doc.h }, { x: r, y: doc.y, w: w - r, h: doc.h }]
    .map(p => p.w > 0 && p.h > 0 && rectIntersect(p, { x: 0, y: 0, w, h })).filter(p => !!p);
  // (the nearest column of each; one that src does not hold has nothing of the layer)
  const near = Int32Array.from({ length: past.length ? w : 0 }, (_, x) => { const n = Math.max(doc.x + e, Math.min(r - 1 - e, x)); return n >= 0 && n < w ? n : -1; });
  let g: CanvasRenderingContext2D | null = null;
  for (const p of past) {
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = p.y; y < p.y + p.h; y++) {
      const ny = Math.max(doc.y + e, Math.min(b - 1 - e, y)), row = ny >= 0 && ny < h ? ny * w : -1;
      for (let x = p.x, i = y * w + x; x < p.x + p.w; x++, i++) {
        const most = row >= 0 && near[x] >= 0 ? A[row + near[x]] : 0;
        if (A[i] <= most) continue;
        A[i] = most;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    if (x1 < 0) continue;
    g ??= ctx2d(crop(src, { x: 0, y: 0, w, h }));
    const img = g.createImageData(x1 - x0 + 1, y1 - y0 + 1), d = img.data;
    for (let y = y0, j = 3; y <= y1; y++) for (let x = x0, i = y * w + x; x <= x1; x++, i++, j += 4) d[j] = A[i];
    g.putImageData(img, x0, y0);
  }
  return g ? g.canvas : src;
}

/**
 * Make the effects of the layer's pixels `src`, in the order they are drawn: drop shadows (the bottom one first), the
 * outer glow, the outer bevel and the strokes' outer parts below the pixels; the pixels at the fill's opacity in the
 * layer's mode `op` with the effects inside them (gradient and color overlays, satin, inner glow, inner shadows, inner
 * bevel); the strokes' inner parts on top. `bounds`: those of the content in src, which gradients follow (found in
 * src when null: within `doc`, the document's area there, as src may hold a part of what lies past it). `clip`: src is
 * the shape of a clipping mask's base, its pixels given when drawing. All are made from the shape crossing gives; the
 * pixels are drawn as they are.
 */
function effectsOf(src: HTMLCanvasElement, fx: LayerEffects, doc: DocArea, bounds: Rect | null, fill: number, op: GlobalCompositeOperation, clip: boolean): Made {
  const w = src.width, h = src.height;
  const data = ctx2d(src).getImageData(0, 0, w, h);
  const A = new Uint8Array(w * h);
  for (let i = 0; i < A.length; i++) A[i] = data.data[i * 4 + 3];
  const from = crossing(src, A, doc);
  const steps: Step[] = [];

  // 1. below the pixels
  // how much the layer's own pixels hide what is drawn below them: in another mode than Normal they blend with it
  const cover = op === 'source-over' ? fill : 0;
  let kept: Float32Array | null | undefined;
  const keep = () => (kept === undefined ? (kept = underShape(A, w, h, cover)) : kept);
  for (const s of on(fx.dropShadow).reverse()) addPart(steps, dropShadow(from, A, s, s.knockout ? keep() : null), modeOf(s.blend, s.color), s.opacity);
  const ow = fx.outerGlow;
  if (ow.enabled) addPart(steps, coverageCanvas(outerGlow(from, A, ow, cover < 1 ? keep() : null), w, h, ow.color), modeOf(ow.blend, ow.color), ow.opacity);
  const bevel = fx.bevel.enabled ? bevelMaps(from, A, w, h, fx.bevel) : null;
  if (bevel && fx.bevel.style !== 'inner') bevelParts(steps, bevel.outerHL, bevel.outerSH, fx.bevel, w, h);
  if (usesBounds(fx)) bounds ??= boundsIn(A, w, h, doc) ?? { x: 0, y: 0, w, h };
  const dist = distances(A, w, h);
  const strokes = on(fx.stroke).reverse().map(s => ({ s, m: strokeMaps(A, w, h, s, s.position !== 'inside' ? keep() : null, dist) }));
  for (const { s, m } of strokes) if (m.outer) addPart(steps, strokeCanvas(m.outer, s, bounds, w, h), modeOf(s.blend, s.fill === 'color' ? s.color : null), s.opacity);

  // 2. the effects inside the shape, over the whole of it (the bottom one first)
  const inner: Step[] = [];
  for (const s of on(fx.gradientOverlay).reverse()) addPart(inner, gradientCanvas(s, bounds!, w, h), modeOf(s.blend, null), s.opacity);
  for (const s of on(fx.colorOverlay).reverse()) addPart(inner, filled(css(s.color), w, h), modeOf(s.blend, s.color), s.opacity);
  const st = fx.satin;
  if (st.enabled) addPart(inner, coverageCanvas(satin(A, w, h, st), w, h, st.color), modeOf(st.blend, st.color), st.opacity);
  const ig = fx.innerGlow;
  if (ig.enabled) addPart(inner, coverageCanvas(innerGlow(A, w, h, ig), w, h, ig.color), modeOf(ig.blend, ig.color), ig.opacity);
  for (const s of on(fx.innerShadow).reverse()) addPart(inner, innerShadow(A, w, h, s), modeOf(s.blend, s.color), s.opacity);
  if (bevel && fx.bevel.style !== 'outer') bevelParts(inner, bevel.innerHL, bevel.innerSH, fx.bevel, w, h);
  const parts = inner as Part[];

  // 3. the pixels with them
  if (clip) {
    // a clipping mask's base: its pixels come with the layers clipped to them; the effects inside follow its shape
    steps.push({ kind: 'content', op });
    for (const p of parts) {
      const pg = ctx2d(p.c);
      pg.globalCompositeOperation = 'destination-in';
      pg.drawImage(src, 0, 0);
      addPart(steps, p.c, p.op, p.alpha);
    }
  } else if (!parts.length) addPart(steps, src, op, fill);
  else if (op === 'source-over' && (fill === 1 || parts.every(p => p.op === 'source-over'))) {
    // what lies below changes nothing inside the shape (an opaque fill hides it, or all of it blends normally): made
    // at once, the shape's transparency applied at the end
    const body = createCanvas(w, h), bg = ctx2d(body);
    drawOn(bg, opaqueOf(data), fill, 'source-over');
    for (const p of parts) drawOn(bg, p.c, p.alpha, p.op);
    bg.globalCompositeOperation = 'destination-in';
    bg.drawImage(src, 0, 0);
    addPart(steps, body, 'source-over', 1);
  } else steps.push({ kind: 'inside', opaque: opaqueOf(data), op, fill, parts });

  // 4. the strokes' inner parts on top
  for (const { s, m } of strokes) if (m.inner) addPart(steps, strokeCanvas(m.inner, s, bounds, w, h), modeOf(s.blend, s.fill === 'color' ? s.color : null), s.opacity);
  // (the pixels themselves are kept only when drawing needs them)
  return { w, h, src: steps.some(st => st.kind === 'inside') ? src : null, steps };
}

/**
 * A drop shadow: the shape grown by the spread and blurred by the rest of the size, moved away from the light; unless
 * told otherwise not seen under the shape itself (with a transparent fill it shows only around it).
 */
function dropShadow(src: HTMLCanvasElement, A: Uint8Array, s: DropShadowFx, keep: Float32Array | null): HTMLCanvasElement {
  const a = (s.angle * Math.PI) / 180;
  const dx = -Math.cos(a) * s.distance, dy = Math.sin(a) * s.distance;
  const hard = (s.size * s.spread) / 100;
  const w = src.width, h = src.height;
  const c = createCanvas(w, h), cg = ctx2d(c);
  drawBlurred(cg, shapeCanvas(src, A, hard, s.color), dx, dy, (s.size - hard) / 2);
  if (keep) {
    const cov = new Float32Array(keep.length);
    for (let i = 0; i < cov.length; i++) cov[i] = 1 - keep[i];
    cg.globalCompositeOperation = 'destination-out';
    cg.drawImage(coverageCanvas(cov, w, h, { r: 0, g: 0, b: 0 }), 0, 0);
  }
  return c;
}

/**
 * How much of what is drawn below each pixel (a shadow, a glow, a stroke's outer part) is kept there, for it to be
 * seen only outside the layer's shape; null when all of it is. `cover`: how much the layer's own pixels hide what is
 * below them (the fill's opacity in Normal mode; 0 in another mode, where they blend with it instead). A pixel's alpha
 * a counts as part shape and part transparency, its opacity s being the highest alpha around it: an anti-aliased edge
 * of opaque pixels (s = 1) is covered only in part, and keeps all of it in the part outside the shape; half
 * transparent pixels (s = a) are shape throughout, and what is below them is cut by their opacity.
 */
function underShape(A: Uint8Array, w: number, h: number, cover: number): Float32Array | null {
  // (made only when something is cut: opaque shapes under an opaque fill keep all of it, and are only read through)
  let keep: Float32Array | null = null;
  for (let i = 0; i < A.length; i++) {
    const v = A[i];
    if (!v) continue;
    let k: number;
    if (v === 255) k = cover < 1 ? 0 : 1;
    else {
      const a = v / 255, s = Math.max(around(A, w, h, i), v) / 255, c = a / s, d = 1 - a * cover;
      k = d > 1e-6 ? (c * (1 - s * cover) * (1 - s) + 1 - c) / d : 1;
    }
    if (k >= 0.998) continue;
    if (!keep) { keep = new Float32Array(A.length); keep.fill(1); }
    keep[i] = k;
  }
  return keep;
}

/** The box around the pixels of an alpha map (w × h) above 8 (of 255) within `part` of it; null when there are none. */
function boundsIn(A: Uint8Array, w: number, h: number, part: Rect): Rect | null {
  const px = Math.max(0, part.x), py = Math.max(0, part.y), qx = Math.min(w, part.x + part.w), qy = Math.min(h, part.y + part.h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = py; y < qy; y++) for (let x = px, i = y * w + px; x < qx; x++, i++) {
    if (A[i] <= 8) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** The highest of the eight values around pixel i. */
function around(A: Uint8Array, w: number, h: number, i: number): number {
  const x = i % w, y = (i - x) / w;
  let m = 0;
  for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
    for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
      const v = A[yy * w + xx];
      if (v > m) m = v;
    }
  }
  return m;
}

/** A stroke's coverage in its color, or in its gradient laid over the content's bounds. */
function strokeCanvas(cov: Float32Array, s: StrokeFx, bounds: Rect | null, w: number, h: number): HTMLCanvasElement {
  if (s.fill !== 'gradient' || !bounds) return coverageCanvas(cov, w, h, s.color);
  const c = gradientCanvas(s.gradient, bounds, w, h), cg = ctx2d(c);
  cg.globalCompositeOperation = 'destination-in';
  cg.drawImage(coverageCanvas(cov, w, h, s.color), 0, 0);
  return c;
}

function filled(color: string, w: number, h: number): HTMLCanvasElement {
  const c = createCanvas(w, h), cg = ctx2d(c);
  cg.fillStyle = color;
  cg.fillRect(0, 0, w, h);
  return c;
}

/** Draw c onto g with this opacity and compositing, the context left as it was. */
function drawOn(g: CanvasRenderingContext2D, c: CanvasImageSource, alpha: number, op: GlobalCompositeOperation) {
  if (alpha <= 0) return;
  g.save(); g.globalAlpha = alpha; g.globalCompositeOperation = op; g.drawImage(c, 0, 0); g.restore();
}

/** The pixels with every one that is not fully transparent made opaque (its color kept). */
function opaqueOf(data: ImageData): HTMLCanvasElement {
  const c = createCanvas(data.width, data.height), cg = ctx2d(c);
  const img = cg.createImageData(data.width, data.height), d = img.data, s = data.data;
  for (let i = 0; i < d.length; i += 4) if (s[i + 3]) { d[i] = s[i]; d[i + 1] = s[i + 1]; d[i + 2] = s[i + 2]; d[i + 3] = 255; }
  cg.putImageData(img, 0, 0);
  return c;
}

/** A coverage map (0..1) as a canvas of one color. */
function coverageCanvas(cov: Float32Array, w: number, h: number, color: RGB): HTMLCanvasElement {
  const c = createCanvas(w, h), cg = ctx2d(c);
  const img = cg.createImageData(w, h), d = img.data;
  const r = Math.round(color.r), gg = Math.round(color.g), b = Math.round(color.b);
  for (let i = 0, j = 0; i < cov.length; i++, j += 4) { d[j] = r; d[j + 1] = gg; d[j + 2] = b; d[j + 3] = cov[i] * 255; }
  cg.putImageData(img, 0, 0);
  return c;
}

/** The shape of src (its alpha A) grown by r pixels, in one color. */
function shapeCanvas(src: HTMLCanvasElement, A: Uint8Array, r: number, color: RGB): HTMLCanvasElement {
  const w = src.width, h = src.height;
  if (r > 0) return coverageCanvas(grown(A, w, h, r), w, h, color);
  const c = createCanvas(w, h), cg = ctx2d(c);
  cg.drawImage(src, 0, 0);
  cg.globalCompositeOperation = 'source-in';
  cg.fillStyle = css(color); cg.fillRect(0, 0, w, h);
  return c;
}

/** The shape (alpha A) grown by r pixels (more than 0), as coverage 0..1. */
function grown(A: Uint8Array, w: number, h: number, r: number): Float32Array {
  const cov = new Float32Array(A.length);
  const inside = new Uint8Array(A.length);
  for (let i = 0; i < A.length; i++) inside[i] = A[i] >= 128 ? 1 : 0;
  const d = distanceTransform(inside, w, h);
  for (let i = 0; i < A.length; i++) cov[i] = Math.max(A[i] / 255, Math.min(1, Math.max(0, r - d[i] + 0.5)));
  return cov;
}

/* ---------- glows and inner shadows ---------- */

/** The layer's alpha over the area grown by P on every side (W = w + 2P): nothing beyond. */
function grownAlpha(A: Uint8Array, w: number, h: number, P: number): Uint8Array {
  const W = w + P * 2, a = new Uint8Array(W * (h + P * 2));
  for (let y = 0; y < h; y++) a.set(A.subarray(y * w, (y + 1) * w), (y + P) * W + P);
  return a;
}

/** What lies outside the shape (alpha a, W × H), grown into it by r pixels, as coverage 0..1. */
function outsideOf(a: Uint8Array, W: number, H: number, r: number): Float32Array {
  const cov = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) cov[i] = 1 - a[i] / 255;
  if (r <= 0) return cov;
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] < 128 ? 1 : 0;
  const d = distanceTransform(out, W, H);
  for (let i = 0; i < a.length; i++) cov[i] = Math.max(cov[i], Math.min(1, Math.max(0, r - d[i] + 0.5)));
  return cov;
}

/** The alpha of canvas m blurred by sigma and placed at (ox, oy) of a w × h area, as coverage 0..1. */
function blurredAlpha(m: HTMLCanvasElement, ox: number, oy: number, w: number, h: number, sigma: number): Float32Array {
  const c = createCanvas(w, h), cg = ctx2d(c);
  drawBlurred(cg, m, ox, oy, sigma);
  const d = cg.getImageData(0, 0, w, h).data;
  const v = new Float32Array(w * h);
  for (let i = 0; i < v.length; i++) v[i] = d[i * 4 + 3] / 255;
  return v;
}

/**
 * Inner shadow: what lies outside the shape, grown into it by the choke, blurred by the rest of the size and moved
 * away from the light, over the whole of the shape (its transparency is applied later).
 */
function innerShadow(A: Uint8Array, w: number, h: number, s: InnerShadowFx): HTMLCanvasElement {
  const a = (s.angle * Math.PI) / 180;
  const dx = -Math.cos(a) * s.distance, dy = Math.sin(a) * s.distance;
  const hard = (s.size * s.choke) / 100, sigma = (s.size - hard) / 2;
  const P = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) + hard + blurReach(sigma)) + 2;
  const W = w + P * 2, H = h + P * 2;
  const m = coverageCanvas(outsideOf(grownAlpha(A, w, h, P), W, H, hard), W, H, s.color);
  const c = createCanvas(w, h);
  drawBlurred(ctx2d(c), m, dx - P, dy - P, sigma);
  return c;
}

/**
 * How strong a glow is (0..1) from its falloff v: 0.5 on the shape's edge, rising to 1 on the glow's side and falling
 * to 0 over its size. The range is the part of that falloff drawn: at 50 % the glow is full on the edge.
 */
const glowOf = (v: number, range: number) => Math.min(1, v / Math.max(0.01, range / 100));

/**
 * The falloff of a precise glow at distance d (pixels) from the shape on the glow's side: 0.5 on the edge (as a
 * blurred edge is), kept so over the first `hard` pixels, down to 0 at `size`.
 */
function preciseFalloff(d: number, hard: number, size: number): number {
  const x = d - 0.5;
  if (x <= hard) return 0.5;
  return size > hard ? Math.max(0, 0.5 * (1 - (x - hard) / (size - hard))) : 0;
}

/**
 * Outer glow (0..1): the shape grown by the spread and blurred by the rest of the size, or by distance when precise;
 * `keep`: how much of it is seen under the shape (see underShape; null: all of it, under pixels that hide it).
 */
function outerGlow(src: HTMLCanvasElement, A: Uint8Array, s: OuterGlowFx, keep: Float32Array | null): Float32Array {
  const w = src.width, h = src.height, hard = (s.size * s.spread) / 100;
  let v: Float32Array;
  if (s.technique === 'precise') {
    const inside = new Uint8Array(A.length);
    for (let i = 0; i < A.length; i++) inside[i] = A[i] >= 128 ? 1 : 0;
    const d = distanceTransform(inside, w, h);
    v = new Float32Array(A.length);
    for (let i = 0; i < A.length; i++) v[i] = inside[i] ? 1 : Math.max(preciseFalloff(d[i], hard, s.size), A[i] / 255);
  } else v = blurredAlpha(shapeCanvas(src, A, hard, s.color), 0, 0, w, h, (s.size - hard) / 2);
  // (not seen through the layer: a halo around a transparent fill)
  for (let i = 0; i < v.length; i++) v[i] = glowOf(v[i], s.range) * (keep ? keep[i] : 1);
  return v;
}

/**
 * Inner glow (0..1), over the whole of the shape: from the edges inwards (what lies outside, grown in by the choke and
 * blurred by the rest of the size, or by distance when precise), or from the middle out to the edges (the opposite).
 */
function innerGlow(A: Uint8Array, w: number, h: number, s: InnerGlowFx): Float32Array {
  const hard = (s.size * s.choke) / 100;
  let v: Float32Array;
  if (s.technique === 'precise') {
    const P = Math.ceil(s.size) + 2, W = w + P * 2;
    const a = grownAlpha(A, w, h, P);
    const out = new Uint8Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] < 128 ? 1 : 0;
    const d = distanceTransform(out, W, h + P * 2);
    v = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const j = (y + P) * W + x + P;
        v[y * w + x] = out[j] ? 1 : Math.max(preciseFalloff(d[j], hard, s.size), 1 - a[j] / 255);
      }
    }
  } else {
    const sigma = (s.size - hard) / 2;
    const P = Math.ceil(hard + blurReach(sigma)) + 2, W = w + P * 2, H = h + P * 2;
    v = blurredAlpha(coverageCanvas(outsideOf(grownAlpha(A, w, h, P), W, H, hard), W, H, s.color), -P, -P, w, h, sigma);
  }
  const center = s.source === 'center';
  for (let i = 0; i < v.length; i++) { const g = glowOf(v[i], s.range); v[i] = center ? 1 - g : g; }
  return v;
}

/* ---------- strokes via euclidean distance transform ---------- */

/** Distances to the shape and into it, found once for all the strokes. */
function distances(A: Uint8Array, w: number, h: number) {
  let inside: Uint8Array | null = null, dOut: Float32Array | null = null, dIn: Float32Array | null = null;
  const masks = () => {
    if (!inside) { inside = new Uint8Array(A.length); for (let i = 0; i < A.length; i++) inside[i] = A[i] >= 128 ? 1 : 0; }
    return inside;
  };
  return {
    inside: masks,
    /** Distance of each pixel to the shape. */
    out: () => (dOut ??= distanceTransform(masks(), w, h)),
    /** Distance of each pixel to what lies outside the shape. */
    in: () => {
      if (!dIn) { const m = masks(), o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = 1 - m[i]; dIn = distanceTransform(o, w, h); }
      return dIn;
    },
  };
}

/**
 * A stroke's coverage outside the shape and inside it. The outer part also covers the inner side of anti-aliased edges
 * (it is drawn below the pixels: see underShape).
 */
function strokeMaps(A: Uint8Array, w: number, h: number, s: StrokeFx, keep: Float32Array | null, dist: ReturnType<typeof distances>) {
  const size = s.size, pos = s.position;
  const outR = pos === 'outside' ? size : pos === 'center' ? size / 2 : 0;
  const inR = pos === 'inside' ? size : pos === 'center' ? size / 2 : 0;
  let outer: Float32Array | null = null, inner: Float32Array | null = null;
  const inside = dist.inside();
  if (outR > 0) {
    const dOut = dist.out(), dIn = dist.in();
    outer = new Float32Array(A.length);
    for (let i = 0; i < A.length; i++) {
      if (!inside[i]) outer[i] = Math.min(1, Math.max(0, outR - dOut[i] + 0.5));
      else if (dIn[i] <= 1.5) outer[i] = keep ? keep[i] : 1;
    }
  }
  if (inR > 0) {
    const dIn = dist.in();
    inner = new Float32Array(A.length);
    for (let i = 0; i < A.length; i++) if (inside[i] || A[i]) inner[i] = Math.min(1, Math.max(0, inR - dIn[i] + 0.5)) * (A[i] / 255);
  }
  return { outer, inner };
}

/* ---------- bevel & emboss ---------- */
function alphaOf(c: HTMLCanvasElement): Uint8Array {
  const d = ctx2d(c).getImageData(0, 0, c.width, c.height).data;
  const a = new Uint8Array(c.width * c.height);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  return a;
}

/**
 * Highlight and shadow of a bevel (coverage 0..1): the inner ones over the whole of the shape (its transparency is
 * applied with the other effects inside it), the outer ones around it.
 */
function bevelMaps(src: HTMLCanvasElement, A: Uint8Array, w: number, h: number, b: BevelFx) {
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
        if (ai > 0) { if (diff > 0) innerHL[i] = diff; else innerSH[i] = -diff; }
      }
      if (style === 'outer' || style === 'emboss' || style === 'pillow') {
        const ao = (1 - ai) * (hv / 255 > 0.01 ? 1 : 0);
        const dd = style === 'pillow' ? -diff : diff;
        if (dd > 0) outerHL[i] = dd * ao; else outerSH[i] = -dd * ao;
      }
    }
  }
  return { innerHL, innerSH, outerHL, outerSH };
}

/** A bevel's highlight and shadow (softened), each drawn in its own mode. */
function bevelParts(list: Step[], hl: Float32Array, sh: Float32Array, b: BevelFx, w: number, h: number) {
  const part = (cov: Float32Array, color: RGB, opacity: number, blend: BevelFx['highlightBlend']) => {
    let any = false;
    for (let i = 0; i < cov.length && !any; i++) if (cov[i] > 0) any = true;
    if (!any) return;
    const c = createCanvas(w, h);
    drawBlurred(ctx2d(c), coverageCanvas(cov, w, h, color), 0, 0, b.soften / 2);
    addPart(list, c, modeOf(blend, color), opacity);
  };
  part(hl, b.highlightColor, b.highlightOpacity, b.highlightBlend);
  part(sh, b.shadowColor, b.shadowOpacity, b.shadowBlend);
}

/* ---------- satin ---------- */

/**
 * Satin (0..1), over the whole of the shape: two copies of it moved apart along the angle by the distance and blurred
 * by the size, where they differ, through its contour (inverted: the opposite).
 */
function satin(A: Uint8Array, w: number, h: number, s: SatinFx): Float32Array {
  const a = (s.angle * Math.PI) / 180;
  const dx = Math.cos(a) * s.distance, dy = -Math.sin(a) * s.distance, sigma = s.size / 2;
  const P = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) + blurReach(sigma)) + 2, W = w + P * 2, H = h + P * 2;
  const ga = grownAlpha(A, w, h, P);
  const cov = new Float32Array(ga.length);
  for (let i = 0; i < ga.length; i++) cov[i] = ga[i] / 255;
  const m = coverageCanvas(cov, W, H, s.color);
  const v1 = blurredAlpha(m, dx - P, dy - P, w, h, sigma), v2 = blurredAlpha(m, -dx - P, -dy - P, w, h, sigma);
  const lut = s.contour ? contourLut(s.contour) : null;
  for (let i = 0; i < v1.length; i++) {
    let v = Math.abs(v1[i] - v2[i]);
    if (lut) v = lut[Math.round(v * 255)] / 255;
    v1[i] = s.invert ? 1 - v : v;
  }
  return v1;
}

/**
 * A contour as 256 values: through its points, smoothly between smooth ones (Catmull-Rom), straight next to corners.
 */
function contourLut(c: Contour): Uint8ClampedArray {
  const pts = [...c.curve].sort((p, q) => p.x - q.x);
  const lut = new Uint8ClampedArray(256);
  if (pts.length < 2) { for (let i = 0; i < 256; i++) lut[i] = i; return lut; }
  for (let x = 0; x < 256; x++) {
    let i = 0;
    while (i < pts.length - 2 && x > pts[i + 1].x) i++;
    const p1 = pts[i], p2 = pts[i + 1];
    if (x <= p1.x) { lut[x] = p1.y; continue; }
    if (x >= p2.x) { lut[x] = p2.y; continue; }
    const t = (x - p1.x) / (p2.x - p1.x);
    if (p1.curved === false || p2.curved === false) { lut[x] = p1.y + (p2.y - p1.y) * t; continue; }
    const p0 = pts[i - 1] ?? p1, p3 = pts[i + 2] ?? p2;
    const t2 = t * t, t3 = t2 * t;
    lut[x] = 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
  }
  return lut;
}

export function installEffects() {
  hooks.compose = composeEffects;
  hooks.kept = (l, ...a) => composeEffects(l, null, ...a);
  hooks.reach = effectsReach;
}
