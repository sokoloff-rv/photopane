import { Layer, LayerEffects, compositeOp, hasEffects } from './layer';
import { createCanvas, ctx2d, rectIntersect, rectUnion } from './util';
import type { Doc } from './document';

/** Temporary replacement drawing of a layer (free transform preview etc.), in document coordinates. */
export const previews = new Map<number, (g: CanvasRenderingContext2D) => void>();
/**
 * The same for a layer's or a group's mask, while it is on: `draw` draws, in document coordinates, what the mask holds
 * besides its value beyond its own area, as alpha: what a mask that hides there reveals, what one that reveals there
 * hides. `whole`: it is drawn at one go now, not in parts.
 */
export const maskPreviews = new Map<number, { draw: (g: CanvasRenderingContext2D) => void; whole: () => boolean }>();

/**
 * Where the picture is drawn: document point (x, y) lands on pixel (x·sx + ox, y·sy + oy) of a w × h canvas. The
 * screen's preview while the picture keeps changing (a drag, a slider) is the part of it in view at the size it is
 * shown there (see Doc.previewComposite); the composite itself is the whole picture at full size (`full`: that one, with
 * room around it for what a layer with effects has past the picture's edge, see grownFor). `rough`: drawn beside the
 * preview only to find where something is (renderArea reduced): the layers' reduced copies are the preview's, and stay.
 */
export interface Space { w: number; h: number; sx: number; sy: number; ox: number; oy: number; full?: boolean; rough?: boolean }

/**
 * How a layer with effects is drawn onto what lies below it (see hooks.compose): with this opacity, its own pixels
 * with this compositing; (x, y): where pixel (0, 0) of the canvas holding the layer lands on the target, in its
 * pixels. `shape`: the pixels the effects are made from when they are not the ones drawn (the base of a clipping
 * mask: drawn with the layers clipped to it, its effects follow its own pixels). `part`: only this part of the target
 * is being composited again (in its pixels; null: all of it).
 */
export interface ComposeOpts {
  opacity: number; op: GlobalCompositeOperation; x: number; y: number; shape?: CanvasRenderingContext2D;
  part?: { x: number; y: number; w: number; h: number } | null;
  /** For hooks.kept: l is the base of a clipping mask; `content`: its pixels with the layers clipped to them, and where they go. */
  clip?: boolean; content?: { c: HTMLCanvasElement; x: number; y: number };
  /** What the layer holds was drawn otherwise than it will be once it rests (see passing): its effects are not kept. */
  passing?: boolean;
}

/**
 * Hooks for layer style rendering, installed by the effects module. `compose` draws layer l, held by t, with its
 * effects onto g, which holds what lies below it (shadows and glows blend with that in their own modes): t at full
 * size over the document (sp null), or in space sp. `kept`: draws layer l so from what was kept of it, at full size only
 * (false: there is nothing kept that still holds, and nothing was drawn; g null: only tells whether there is). `reach`:
 * how far (document pixels) the effects reach past the layer's pixels, or into them.
 */
export const hooks: {
  compose: ((l: Layer, t: CanvasRenderingContext2D, g: CanvasRenderingContext2D, W: number, H: number, sp: Space | null, o: ComposeOpts) => void) | null;
  kept: ((l: Layer, g: CanvasRenderingContext2D | null, W: number, H: number, sp: Space | null, o: ComposeOpts) => boolean) | null;
  reach: ((fx: LayerEffects) => number) | null;
} = { compose: null, kept: null, reach: null };

/** The space being composited into; null: the document at full size (composite(), merging, a layer rendered alone). */
let space: Space | null = null;

/* ---------- temp canvas pool ---------- */
const pool: HTMLCanvasElement[] = [];
/**
 * The most pixels the pool keeps: enough for one composite of the picture being drawn (as many canvases of its size as
 * that takes, at most, see POOL_PICTURES), and at least about 128 MB. Beyond, the canvases given back longest ago are
 * let go, and one larger than that alone is not kept at all: once a smaller picture is drawn, a large one's go.
 */
const POOL_PIXELS = 32_000_000;
const POOL_PICTURES = 3;
let poolLeast = POOL_PIXELS;
let poolBudget = POOL_PIXELS;
const pixelsOf = (c: HTMLCanvasElement) => c.width * c.height;
/** A picture of W × H is drawn: the pool keeps what it needs, and lets go of what is beyond. */
function poolFor(W: number, H: number) {
  poolBudget = Math.max(poolLeast, POOL_PICTURES * W * H);
  trimPool();
}
/**
 * A picture at full size with room around it (Space.full) is drawn on canvases larger than it by a multiple of this,
 * the same both ways, or on one kept with more room: layers that go past its edges, each by its own amount, share them.
 * (Made to measure, one as large as the picture was made anew for every such layer on each dab of a brush.)
 */
const ROOM_STEP = 256;
/**
 * A cleared temporary canvas of the size being composited, drawn on in document coordinates (W × H at full size, or
 * the current space). (One of that size from the pool: the screen's preview and the full picture use different sizes.)
 */
function acquire(W: number, H: number): CanvasRenderingContext2D {
  const sp = space;
  let cw = sp ? sp.w : W, ch = sp ? sp.h : H, room = 0;
  if (sp?.full) {
    const r = Math.ceil(Math.max(cw - W, ch - H) / ROOM_STEP) * ROOM_STEP;
    if (canvasHolds(W + r, H + r)) { room = r; cw = W + r; ch = H + r; }
  }
  const i = pool.findIndex(c => (room ? c.width - W >= room && c.width - W === c.height - H : c.width === cw && c.height === ch));
  const c = i >= 0 ? pool.splice(i, 1)[0] : createCanvas(cw, ch);
  const g = ctx2d(c);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.clearRect(0, 0, c.width, c.height);
  if (sp) g.setTransform(sp.sx, 0, 0, sp.sy, sp.ox, sp.oy);
  g.imageSmoothingQuality = 'low';
  return g;
}

/**
 * How many times a layer was drawn in the preview otherwise than it will be on the frames that follow, once nothing
 * changes it (moving, or not from its reduced copy yet): what a group's effects are made of is not kept then.
 */
let passing = 0;

/** Where each layer was in the last preview (see moving). */
const lastPlace = new WeakMap<Layer, string>();
/**
 * The layer has moved since the last preview (dragged with the Move tool): reduced to half or less it is scaled with
 * the smooth filter, else its fine detail shimmered as it moved. (Not for a layer that is painted or stays: the
 * smooth filter rebuilds the layer's reduced copies on every frame, a good part of a frame on a large one.)
 */
function moving(l: Layer): boolean {
  const sp = space;
  if (!sp || sp.rough || sp.sx > 0.5 || sp.sy > 0.5) return false;
  const k = `${l.x},${l.y}`, was = lastPlace.get(l);
  lastPlace.set(l, k);
  if (was === undefined || was === k) return false;
  passing++;
  return true;
}
function release(g: CanvasRenderingContext2D) {
  if (clipped.delete(g)) g.restore();
  toPool(g.canvas);
}
function toPool(c: HTMLCanvasElement) {
  // (a canvas let go gives back its memory at once)
  if (pixelsOf(c) > poolBudget) { c.width = c.height = 0; return; }
  pool.push(c);
  trimPool();
}
function trimPool() {
  let total = poolPixels();
  while (pool.length > 8 || total > poolBudget) { const o = pool.shift()!; total -= pixelsOf(o); o.width = o.height = 0; }
}

/** How many pixels the pool of temporary canvases holds (read by the tests). */
export function poolPixels(): number {
  return pool.reduce((n, p) => n + pixelsOf(p), 0);
}
/**
 * For the tests: the least pixels the pool keeps (see POOL_PIXELS), and a scratch canvas kept between drawings (see
 * SCRATCH_KEEP), so that small pictures show what a large one does; left out, the usual ones.
 */
export function setPoolLimits(o: { pool?: number; scratch?: number } = {}) {
  poolLeast = poolBudget = o.pool ?? POOL_PIXELS;
  scratchKeep = o.scratch ?? SCRATCH_KEEP;
}

/** A picture was closed: the temporary canvases kept (a large picture's, maybe) go, and their memory with them. */
export function emptyPool() {
  for (const c of pool) c.width = c.height = 0;
  pool.length = 0;
  for (let i = 0; i < scratch.length; i++) { const c = scratch[i]; if (c) c.width = c.height = 0; scratch[i] = null; }
}

/**
 * Layers reduced into the preview (see blitLayer): a copy of the part of each in view, made with the smooth filter on
 * its second frame unchanged and used while it stays so. Copies are made for about 25 ms of a frame (at least one):
 * a picture of many large layers froze for a moment while all were made at once.
 */
const reduced = new WeakMap<Layer, { canvas: HTMLCanvasElement; key: string; copy: HTMLCanvasElement | null; x: number; y: number }>();
let copyFrame = { start: 0, made: 0 };

/** A picture's preview is over (its full composite is shown again): the reduced copies of its layers go. */
export function dropReduced(layers: Iterable<Layer>) {
  for (const l of layers) reduced.delete(l);
}

/**
 * Draw a layer's canvas at its place: at full size as it is; scaled down into the preview, only its part in view, from
 * its reduced copy once it has one (on its second frame unchanged). A layer that changes is drawn directly: with the
 * smooth filter while it is moved (see moving), else with the quick one.
 */
function blitLayer(g: CanvasRenderingContext2D, l: Layer, alpha: number, op: GlobalCompositeOperation) {
  const sp = space;
  if (!sp || sp.rough || sp.sx > 0.5 || sp.sy > 0.5) { blit(g, l.canvas, l.x, l.y, alpha, op); return; }
  const c = l.canvas;
  const px = l.x * sp.sx + sp.ox, py = l.y * sp.sy + sp.oy;
  // the layer's pixels that land on the canvas (and two more around, for the filter at its edges), and where they go
  const u0 = Math.max(0, Math.floor((-2 - px) / sp.sx)), v0 = Math.max(0, Math.floor((-2 - py) / sp.sy));
  const u1 = Math.min(c.width, Math.ceil((sp.w + 2 - px) / sp.sx)), v1 = Math.min(c.height, Math.ceil((sp.h + 2 - py) / sp.sy));
  if (u1 <= u0 || v1 <= v0) return;
  const dx = px + u0 * sp.sx, dy = py + v0 * sp.sy, dw = (u1 - u0) * sp.sx, dh = (v1 - v0) * sp.sy;
  const key = `${l.version}|${c.width}x${c.height}|${px},${py},${sp.sx},${sp.sy}|${u0},${v0},${u1},${v1}`;
  const r = reduced.get(l);
  const q: ImageSmoothingQuality = moving(l) ? 'medium' : 'low';
  if (!r || r.canvas !== c || r.key !== key) reduced.set(l, { canvas: c, key, copy: null, x: 0, y: 0 });
  else if (!r.copy && (!copyFrame.made || performance.now() - copyFrame.start < 25)) {
    copyFrame.made++;
    const x0 = Math.floor(dx), y0 = Math.floor(dy);
    const copy = createCanvas(Math.ceil(dx + dw) - x0, Math.ceil(dy + dh) - y0);
    const cg = ctx2d(copy);
    cg.imageSmoothingQuality = 'high';
    cg.drawImage(c, u0, v0, u1 - u0, v1 - v0, dx - x0, dy - y0, dw, dh);
    r.copy = copy; r.x = x0; r.y = y0;
  }
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = alpha;
  g.globalCompositeOperation = op;
  if (r?.copy && r.key === key && r.canvas === c) g.drawImage(r.copy, r.x, r.y);
  else { passing++; g.imageSmoothingQuality = q; g.drawImage(c, u0, v0, u1 - u0, v1 - v0, dx, dy, dw, dh); }
  g.restore();
}

/**
 * The part of the picture being composited again (a brush's or a dragged piece's area), or null for all of it.
 * A layer drawn through a temporary canvas (a preview, as the Move tool's lifted piece) is drawn there only
 * within it: drawn whole, a large picture cost a full-size draw on every mouse move of a small change.
 */
let partial: { x: number; y: number; w: number; h: number } | null = null;
const clipped = new WeakSet<CanvasRenderingContext2D>();
/** A temporary canvas cleared and clipped to `r` only (what lies outside is never used: the target is clipped too). */
function acquireIn(W: number, H: number, r: { x: number; y: number; w: number; h: number }): CanvasRenderingContext2D {
  const i = pool.findIndex(c => c.width === W && c.height === H);
  const c = i >= 0 ? pool.splice(i, 1)[0] : createCanvas(W, H);
  const g = ctx2d(c);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.imageSmoothingQuality = 'low';
  g.save();
  g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
  g.clearRect(r.x, r.y, r.w, r.h);
  clipped.add(g);
  return g;
}

/** Draw src onto g in document coordinates (a layer's canvas at its place). */
function blit(g: CanvasRenderingContext2D, src: CanvasImageSource, x: number, y: number, alpha: number, op: GlobalCompositeOperation) {
  g.globalAlpha = alpha;
  g.globalCompositeOperation = op;
  g.drawImage(src, x, y);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
}

/** Draw a temporary canvas onto g pixel for pixel (x, y: where its corner goes, in g's pixels). */
function blitPx(g: CanvasRenderingContext2D, src: HTMLCanvasElement, alpha: number, op: GlobalCompositeOperation, x = 0, y = 0) {
  if (!space) { blit(g, src, x, y, alpha, op); return; }
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  blit(g, src, x, y, alpha, op);
  g.restore();
}

type Box = { x: number; y: number; w: number; h: number };

/** Draw the area `a` of a temporary canvas onto g pixel for pixel, at its place there (sx, sy: its corner in src). */
function blitArea(g: CanvasRenderingContext2D, src: HTMLCanvasElement, a: Box, alpha: number, op: GlobalCompositeOperation, sx = a.x, sy = a.y) {
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = alpha;
  g.globalCompositeOperation = op;
  g.drawImage(src, sx, sy, a.w, a.h, a.x, a.y, a.w, a.h);
  g.restore();
}

/**
 * Canvases the clipped layers are drawn on from the first one in a blend mode on (see drawClipped), one for each
 * clipping mask being drawn (one may hold another, in a group clipped to its base): each kept while areas fit in it,
 * else made anew of the area's size (in the pool, their many sizes would push out the canvases of the sizes composited
 * into; grown side by side to fit them all, a wide and a tall picture left a canvas as wide as one and as tall as the
 * other). A large one goes to the pool once the clipping masks are drawn (see dropScratch), and the next large area
 * takes one of the pool's that it fits in.
 */
const scratch: (HTMLCanvasElement | null)[] = [];
let scratchLevel = 0;
/** Above this many pixels a scratch canvas is not kept between drawings (one of a large picture held its memory). */
const SCRATCH_KEEP = 4_000_000;
let scratchKeep = SCRATCH_KEEP;
function scratchFor(i: number, a: Box): CanvasRenderingContext2D {
  let c = scratch[i];
  if (!c || c.width < a.w || c.height < a.h) {
    if (c) c.width = c.height = 0;
    let j = -1;
    if (a.w * a.h > scratchKeep) {
      for (let k = 0; k < pool.length; k++) {
        const p = pool[k];
        if (p.width >= a.w && p.height >= a.h && (j < 0 || p.width * p.height < pool[j].width * pool[j].height)) j = k;
      }
    }
    c = scratch[i] = j >= 0 ? pool.splice(j, 1)[0] : createCanvas(a.w, a.h);
  }
  const g = ctx2d(c);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.imageSmoothingQuality = 'low';
  return g;
}

/** How many pixels the scratch canvases kept between drawings hold (read by the tests). */
export function scratchPixels(): number {
  return scratch.reduce((n, c) => n + (c ? c.width * c.height : 0), 0);
}

/**
 * The clipping masks are drawn: the large scratch canvases go to the pool (let go there in turn, or at once when larger
 * than it keeps).
 */
function dropScratch() {
  for (let i = 0; i < scratch.length; i++) {
    const c = scratch[i];
    if (c && c.width * c.height > scratchKeep) { toPool(c); scratch[i] = null; }
  }
}

/**
 * The colour of the area `a` of src as it is where src covers it at all, opaque, at the top left of the scratch canvas
 * of this level: src holds its colour times its coverage (k), as a canvas does; drawn over black that is the colour
 * times k, which Colour Dodge by an opaque grey of 1 − k divides by k. (Nothing covered stays black.) The grey is made
 * on a canvas of src's size from the pool, in the same area, and given back.
 */
function straightColour(src: HTMLCanvasElement, a: Box, level: number): CanvasRenderingContext2D {
  const i = pool.findIndex(c => c.width === src.width && c.height === src.height);
  const k = ctx2d(i >= 0 ? pool.splice(i, 1)[0] : createCanvas(src.width, src.height));
  k.setTransform(1, 0, 0, 1, 0, 0);
  k.globalAlpha = 1;
  k.globalCompositeOperation = 'source-over';
  k.filter = 'none';
  k.fillStyle = '#fff';
  k.fillRect(a.x, a.y, a.w, a.h);
  k.globalCompositeOperation = 'destination-out';
  k.drawImage(src, a.x, a.y, a.w, a.h, a.x, a.y, a.w, a.h);
  k.globalCompositeOperation = 'destination-over';
  k.fillStyle = '#000';
  k.fillRect(a.x, a.y, a.w, a.h);
  const u = scratchFor(level, a);
  u.fillStyle = '#000';
  u.fillRect(0, 0, a.w, a.h);
  u.drawImage(src, a.x, a.y, a.w, a.h, 0, 0, a.w, a.h);
  u.globalCompositeOperation = 'color-dodge';
  u.drawImage(k.canvas, a.x, a.y, a.w, a.h, 0, 0, a.w, a.h);
  u.globalCompositeOperation = 'source-over';
  release(k);
  return u;
}

/**
 * Where drawNode can leave pixels of a layer (`own`: its own pixels alone, without its effects), in document
 * coordinates (a group: where its visible layers can); null where that is not known at once (a preview drawing): anywhere.
 */
export function reachOf(l: Layer, own: boolean): Box | null {
  if (previews.has(l.id)) return null;
  let b: Box = { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height };
  if (l.isGroup) {
    let u: Box | null = null;
    for (const c of l.children) {
      if (!c.visible) continue;
      const r = reachOf(c, false);
      if (!r) return null;
      if (r.w > 0 && r.h > 0) u = rectUnion(u, r);
    }
    if (!u) return { x: 0, y: 0, w: 0, h: 0 };
    b = u;
  }
  const e = !own && hasEffects(l.effects) && hooks.reach ? Math.ceil(hooks.reach(l.effects)) : 0;
  return { x: b.x - e, y: b.y - e, w: b.w + 2 * e, h: b.h + 2 * e };
}

/**
 * The part of a canvas of the space being composited into (W × H at full size) that the document rectangles given
 * (null: anywhere) share, with two pixels more around it (a layer scaled into the preview blurs its edge); null if
 * they share none.
 */
function pixelArea(W: number, H: number, rs: (Box | null)[]): Box | null {
  const sp = space, sx = sp?.sx ?? 1, sy = sp?.sy ?? 1, ox = sp?.ox ?? 0, oy = sp?.oy ?? 0;
  let x0 = 0, y0 = 0, x1 = sp ? sp.w : W, y1 = sp ? sp.h : H;
  for (const r of rs) {
    if (!r) continue;
    x0 = Math.max(x0, Math.floor(r.x * sx + ox) - 2); y0 = Math.max(y0, Math.floor(r.y * sy + oy) - 2);
    x1 = Math.min(x1, Math.ceil((r.x + r.w) * sx + ox) + 2); y1 = Math.min(y1, Math.ceil((r.y + r.h) * sy + oy) + 2);
  }
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

export function applyMask(g: CanvasRenderingContext2D, l: Layer, W: number, H: number) {
  const m = l.mask;
  if (!m || !m.enabled) return;
  const preview = maskPreviews.get(l.id);
  if (preview) {
    const op = m.fill === 255 ? 'destination-out' : 'destination-in';
    if (preview.whole()) {
      g.globalCompositeOperation = op;
      preview.draw(g);
      g.globalCompositeOperation = 'source-over';
      return;
    }
    // (drawn in parts on a canvas of its own first: each of them would cut the layer to itself)
    const t = acquire(W, H);
    preview.draw(t);
    blitPx(g, t.canvas, 1, op);
    release(t);
    return;
  }
  if (m.fill === 255) {
    // beyond the mask's own area a reveal-all mask shows the layer: only its area is masked. (It is not enlarged
    // to cover the canvas here: drawing must not change a surface, which the Move tool may be moving meanwhile,
    // and it kept growing as the canvas moved around)
    g.save();
    g.beginPath(); g.rect(m.x, m.y, m.canvas.width, m.canvas.height); g.clip();
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(m.canvas, m.x, m.y);
    g.restore();
    return;
  }
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(m.canvas, m.x, m.y);
  g.globalCompositeOperation = 'source-over';
}

/**
 * `part`: only this area is being composited again (g is clipped to it). `sp`: g is not the document at full size
 * but this space (the screen's preview); g's transform is set here.
 */
export function compositeDocument(doc: Doc, g: CanvasRenderingContext2D, part: { x: number; y: number; w: number; h: number } | null = null, sp: Space | null = null) {
  partial = sp ? null : part;
  space = sp;
  poolFor(doc.width, doc.height);
  copyFrame = { start: performance.now(), made: 0 };
  if (sp) { g.save(); g.setTransform(sp.sx, 0, 0, sp.sy, sp.ox, sp.oy); }
  try { renderChildren(doc.root.children, g, doc.width, doc.height); }
  finally {
    partial = null; space = null;
    if (sp) g.restore();
  }
}

export function renderChildren(children: Layer[], g: CanvasRenderingContext2D, W: number, H: number) {
  for (let i = 0; i < children.length; i++) {
    const base = children[i];
    let j = i + 1;
    while (j < children.length && children[j].clipped) j++;
    const clips = children.slice(i + 1, j).filter(c => c.visible);
    i = j - 1;
    if (!base.visible) continue;
    if (!clips.length) { drawNode(base, g, W, H, false); continue; }
    drawClipped(base, clips, g, W, H);
  }
}

/** Whether a layer, or anything a group holds, has a style that is drawn. */
const styled = (l: Layer): boolean => hasEffects(l.effects) || l.children.some(styled);

/**
 * Where the clipping mask of `base` and `clips` is put together when only part r of the picture is composited again: on
 * canvases of that part alone, as the preview at 100 % is of the part in view (their sides whole steps, so that the next
 * part finds them in the pool); x, y: where they lie in the picture. Null: on canvases of the whole picture, for a part
 * hardly smaller, or a style that has to be made, from the whole of its layer. (One kept that still holds is only drawn;
 * that of a clipped group, or of a layer in a group, is not looked for; nor is that of a clipped layer found when the base
 * has one too and they reach past the picture's edge: it is kept for the area the base takes there.)
 */
function partSpace(r: Box, base: Layer, clips: Layer[], W: number, H: number): { sp: Space; x: number; y: number } | null {
  const w = Math.ceil(r.w / ROOM_STEP) * ROOM_STEP, h = Math.ceil(r.h / ROOM_STEP) * ROOM_STEP;
  const holds = (l: Layer, clip: boolean) => !l.children.some(styled) && (!hasEffects(l.effects) || ((clip || !l.isGroup)
    && !!hooks.kept?.(l, null, W, H, grownFor(l, W, H)?.sp ?? null, { opacity: 1, op: clip ? compositeOp(l.blend) : 'source-over', x: 0, y: 0, clip })));
  if (w * h >= W * H || !holds(base, true) || !clips.every(c => holds(c, false))) return null;
  return { sp: { w, h, sx: 1, sy: 1, ox: -r.x, oy: -r.y }, x: r.x, y: r.y };
}

/**
 * A clipping mask: the layers clipped to the base show only where the base's own pixels are (its effects do not
 * change that) and are drawn over them; the base's fill opacity applies to them together, so that a transparent fill
 * hides the clipped layers too. The base's effects follow its pixels.
 *
 * The base's coverage counts once: on its soft (antialiased) edge an opaque clipped layer shows its own colour, as
 * transparent as the base is there, and the base does not show through it. (Cut to the base and then drawn atop it as
 * well, the clipped layer let a dark base show as a thin outline around it.) A layer in a blend mode blends there with
 * the colour of the base (and of the layers clipped below it), not with the base's transparency: blended with that, its
 * own colour showed through it, and black in Screen drew a grey outline.
 */
function drawClipped(base: Layer, clips: Layer[], g: CanvasRenderingContext2D, W: number, H: number) {
  const fx = hasEffects(base.effects) && !!hooks.compose;
  const fill = base.isGroup ? 1 : base.fillOpacity;
  const outer = space, part = partial, whole = fx ? grownFor(base, W, H) : null, near = part && partSpace(part, base, clips, W, H), grow = near ?? whole;
  if (grow) { space = grow.sp; partial = null; }
  const level = scratchLevel++;
  try {
    const shape = acquire(W, H);
    // (whole, not only within the part being composited again: the base's effects are made from it; on larger canvases,
    // the clipped layers too: that part is in the document's own pixels)
    if (fx) partial = null;
    const before = passing;
    drawNode(base, shape, W, H, true, true);
    const later = passing !== before;
    if (!grow) partial = part;
    const t = acquire(W, H);
    blitPx(t, shape.canvas, 1, 'source-over');
    // (a clipped layer changes t only where it meets the base, and only the part being composited again is used)
    const baseBox = reachOf(base, true), only = fx ? null : partial;
    const areas = clips.map(c => pixelArea(W, H, [baseBox, reachOf(c, false), only]));
    // Normal: drawn atop t as it is. From the first one in a blend mode on, all are drawn on the colour of what is
    // there made opaque (the base itself while nothing has been drawn over it), within the part they reach, which then
    // takes the base's coverage once: in a blend mode a layer blends with that colour, and on a soft edge its own
    // colour does not show through what is not covered (a colour that changes nothing in its mode, black in Screen or
    // white in Multiply, changes nothing there either). For a part put together by itself it is asked of the whole
    // picture which one that is, though it does not reach the part: the others are rounded there as in the whole picture
    const meets = (c: Layer) => { const sp = space; space = whole?.sp ?? null; const a = pixelArea(W, H, [baseBox, reachOf(c, false)]); space = sp; return a; };
    const first = clips.findIndex((c, i) => compositeOp(c.blend) !== 'source-over' && (near ? meets(c) : areas[i]));
    let reach: Box | null = null;
    for (const a of first < 0 ? [] : areas.slice(first)) {
      if (!a) continue;
      const x = Math.min(reach?.x ?? a.x, a.x), y = Math.min(reach?.y ?? a.y, a.y);
      reach = { x, y, w: Math.max(reach ? reach.x + reach.w : 0, a.x + a.w) - x, h: Math.max(reach ? reach.y + reach.h : 0, a.y + a.h) - y };
    }
    let changed = false, u: CanvasRenderingContext2D | null = null;
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i], area = areas[i];
      if (!area) continue;
      if (first >= 0 && i >= first && !u) u = straightColour((changed ? t : shape).canvas, reach!, level);
      // a layer of pixels alone (no mask, style or preview drawing) is drawn straight from its canvas, the others
      // through a temporary one
      const direct = !c.isGroup && !previews.has(c.id) && !c.mask?.enabled && !(hasEffects(c.effects) && hooks.compose);
      const ct = direct ? null : acquire(W, H);
      if (ct) drawNode(c, ct, W, H, true);
      const alpha = direct ? c.opacity * c.fillOpacity : c.opacity;
      const op = compositeOp(c.blend);
      if (!u) {
        if (ct) blitArea(t, ct.canvas, area, alpha, 'source-atop');
        else blitLayer(t, c, alpha, 'source-atop');
      } else if (ct) {
        u.globalAlpha = alpha; u.globalCompositeOperation = op;
        u.drawImage(ct.canvas, reach!.x, reach!.y, reach!.w, reach!.h, 0, 0, reach!.w, reach!.h);
        u.globalAlpha = 1; u.globalCompositeOperation = 'source-over';
      } else {
        // (in the space of u: the part of t's it holds)
        const sp = space, r = reach!;
        space = sp && { w: r.w, h: r.h, sx: sp.sx, sy: sp.sy, ox: sp.ox - r.x, oy: sp.oy - r.y, rough: sp.rough };
        u.setTransform(sp?.sx ?? 1, 0, 0, sp?.sy ?? 1, (sp?.ox ?? 0) - r.x, (sp?.oy ?? 0) - r.y);
        try { blitLayer(u, c, alpha, op); } finally { space = sp; u.setTransform(1, 0, 0, 1, 0, 0); }
      }
      if (ct) release(ct);
      changed = true;
    }
    if (u) {
      const r = reach!;
      u.globalCompositeOperation = 'destination-in';
      u.drawImage(shape.canvas, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      t.save();
      t.setTransform(1, 0, 0, 1, 0, 0);
      t.beginPath(); t.rect(r.x, r.y, r.w, r.h); t.clip();
      t.globalCompositeOperation = 'copy';
      t.drawImage(u.canvas, 0, 0, r.w, r.h, r.x, r.y, r.w, r.h);
      t.restore();
    }
    if (fill < 1) {
      t.save(); t.setTransform(1, 0, 0, 1, 0, 0);
      t.globalAlpha = fill; t.globalCompositeOperation = 'destination-in';
      t.fillRect(0, 0, t.canvas.width, t.canvas.height);
      t.restore();
    }
    const tsp = space;
    space = outer; partial = part;
    const o: ComposeOpts = { opacity: base.opacity, op: compositeOp(base.blend), x: whole?.x ?? 0, y: whole?.y ?? 0, part: partial };
    if (fx && near) hooks.kept!(base, g, W, H, whole?.sp ?? null, { ...o, clip: true, content: { c: t.canvas, x: near.x, y: near.y } });
    else if (fx) hooks.compose!(base, t, g, W, H, tsp, { ...o, shape, passing: later });
    else blitPx(g, t.canvas, base.opacity, compositeOp(base.blend), grow?.x, grow?.y);
    release(t);
    release(shape);
  } finally {
    space = outer; partial = part;
    if (--scratchLevel === 0) dropScratch();
  }
}

/** Whether a browser draws on a canvas this large: 32767 pixels a side, 16384 × 16384 in all. */
export const canvasHolds = (w: number, h: number) => w <= 32767 && h <= 32767 && w * h <= 16384 * 16384;

/**
 * The area of the canvas a layer with effects is drawn on, in the pixels of the space composited into (null: the
 * document at full size): that space, with what the layer has past its edges as far as the effects reach. A shadow is
 * cast into view by pixels just outside it, and a stroke follows the layer's own edge past the picture's, which without
 * them would be taken for it.
 */
export function heldArea(l: Layer, W: number, H: number, sp: Space | null): Box {
  const all = { x: 0, y: 0, w: sp ? sp.w : W, h: sp ? sp.h : H };
  const sx = sp?.sx ?? 1, sy = sp?.sy ?? 1, ox = sp?.ox ?? 0, oy = sp?.oy ?? 0;
  const r = hooks.reach ? hooks.reach(l.effects) : 0, mx = Math.ceil(r * sx), my = Math.ceil(r * sy);
  let near: Box | null = { x: -mx, y: -my, w: all.w + 2 * mx, h: all.h + 2 * my };
  const own = reachOf(l, true);
  if (own) {
    const x = Math.floor(own.x * sx + ox), y = Math.floor(own.y * sy + oy);
    near = rectIntersect(near, { x, y, w: Math.ceil((own.x + own.w) * sx + ox) - x, h: Math.ceil((own.y + own.h) * sy + oy) - y });
  }
  const a = near ? rectUnion(all, near)! : all;
  return canvasHolds(a.w, a.h) ? a : all;
}

/** The space a layer with effects is drawn in (see heldArea) and where it lies in the one composited into; null: that one. */
function grownFor(l: Layer, W: number, H: number): { sp: Space; x: number; y: number } | null {
  const sp = space ?? { w: W, h: H, sx: 1, sy: 1, ox: 0, oy: 0, full: true }, a = heldArea(l, W, H, space);
  if (a.w === sp.w && a.h === sp.h) return null;
  return { sp: { ...sp, w: a.w, h: a.h, ox: sp.ox - a.x, oy: sp.oy - a.y }, x: a.x, y: a.y };
}

/**
 * Draw a layer node. `plain` = ignore own opacity/blend (caller applies them). `pixels`: only the layer's own pixels
 * (its mask applied), without its effects and its fill's opacity.
 */
export function drawNode(l: Layer, g: CanvasRenderingContext2D, W: number, H: number, plain: boolean, pixels = false) {
  const opacity = plain ? 1 : l.opacity;
  const op = plain ? 'source-over' : compositeOp(l.blend);
  const masked = !!(l.mask && l.mask.enabled);
  const fx = !pixels && hasEffects(l.effects) && !!hooks.compose;
  if (l.isGroup) {
    if (!plain && l.blend === 'pass-through' && l.opacity === 1 && !masked && !hasEffects(l.effects)) {
      renderChildren(l.children, g, W, H);
      return;
    }
    const outer = space, grow = fx ? grownFor(l, W, H) : null, o: ComposeOpts = { opacity, op, x: grow?.x ?? 0, y: grow?.y ?? 0, part: partial };
    // (its effects kept from before, as nothing in it has changed: its layers need not be drawn)
    if (fx && hooks.kept?.(l, g, W, H, grow?.sp ?? outer, o)) return;
    if (grow) space = grow.sp;
    try {
      const t = acquire(W, H);
      // (whole, not only within the part being composited again: the group's effects are made from what it holds)
      const part = partial, before = passing;
      if (fx) partial = null;
      try { renderChildren(l.children, t, W, H); } finally { partial = part; }
      if (masked) applyMask(t, l, W, H);
      const tsp = space;
      space = outer;
      if (fx) hooks.compose!(l, t, g, W, H, tsp, { ...o, passing: passing !== before });
      else blitPx(g, t.canvas, opacity, op, grow?.x, grow?.y);
      release(t);
    } finally { space = outer; }
    return;
  }
  // (a layer that shows nothing in the part being composited again, its style included: one with a style was drawn whole
  // on a canvas of the picture's size for every brush move or letter typed elsewhere)
  if (partial && !pixelArea(W, H, [reachOf(l, pixels), partial])) return;
  const preview = previews.get(l.id);
  // (without effects the fill's opacity is the layer's own: with them it is applied by the effects)
  const fill = fx || pixels ? 1 : l.fillOpacity;
  if (!preview && !masked && !fx) {
    blitLayer(g, l, opacity * fill, op);
    return;
  }
  // (within the part being composited again, unless effects need the rest: the layer's own, or a group's above
  // it, which are made from what it holds)
  let inPart = !!partial && !fx;
  for (let p = l.parent; inPart && p; p = p.parent) if (hasEffects(p.effects)) inPart = false;
  const outer = space, grow = fx ? grownFor(l, W, H) : null;
  if (grow) space = grow.sp;
  try {
    const t = inPart ? acquireIn(W, H, partial!) : acquire(W, H);
    if (preview) preview(t);
    else if (moving(l)) { t.imageSmoothingQuality = 'medium'; t.drawImage(l.canvas, l.x, l.y); t.imageSmoothingQuality = 'low'; }
    else t.drawImage(l.canvas, l.x, l.y);
    if (masked) applyMask(t, l, W, H);
    const tsp = space;
    space = outer;
    if (fx) hooks.compose!(l, t, g, W, H, tsp, { opacity, op, x: grow?.x ?? 0, y: grow?.y ?? 0, part: partial });
    else blitPx(g, t.canvas, opacity * fill, op, grow?.x, grow?.y);
    release(t);
  } finally { space = outer; }
}

/**
 * What `draw` draws of the document's layers within its area `r`, at full size, on a canvas of that area's size: the
 * temporary canvases are no larger either, so a small layer of a large photo costs as much as it is large. `draw` gets
 * a context in document coordinates, for renderChildren, drawNode and applyMask. `k`: reduced so many times, roughly.
 */
export function renderArea(r: Box, draw: (g: CanvasRenderingContext2D) => void, k?: number): HTMLCanvasElement {
  const z = k ?? 1, c = createCanvas(r.w * z, r.h * z), g = ctx2d(c), outer = space;
  space = { w: c.width, h: c.height, sx: z, sy: z, ox: -r.x * z, oy: -r.y * z, rough: k !== undefined };
  g.setTransform(z, 0, 0, z, -r.x * z, -r.y * z);
  try { draw(g); } finally { space = outer; }
  g.setTransform(1, 0, 0, 1, 0, 0);
  return c;
}

/** Render a single layer (with mask/effects) into a document-sized canvas. */
export function renderLayerAlone(l: Layer, W: number, H: number): HTMLCanvasElement {
  const c = createCanvas(W, H);
  drawNode(l, ctx2d(c), W, H, true);
  return c;
}
