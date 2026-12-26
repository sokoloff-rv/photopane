import { Doc } from './document';
import { Layer, Surface, newRasterLayer, defaultEffects } from './layer';
import { Selection } from './selection';
import { createCanvas, ctx2d, cloneCanvas, Rect, alphaBounds } from './util';
import { renderChildren } from './render';
import { transformText } from './text';
import { relinkCopies } from './links';

export function cloneSurface<T extends Surface>(s: T): T {
  const n = new Surface(1, 1, s.x, s.y, s.fill) as T;
  n.canvas = cloneCanvas(s.canvas);
  if ((s as any).enabled !== undefined) (n as any).enabled = (s as any).enabled;
  return n;
}

/**
 * A copy of a layer or group. The links of a copied group's layers among themselves are kept, in a link group of
 * their own; a link with a layer outside it, the copied layer's own link too, is dropped (see relinkCopies).
 */
export function cloneLayer(l: Layer, suffix = ''): Layer {
  const n = copyLayer(l, suffix);
  relinkCopies([[l, n]]);
  return n;
}

/**
 * Duplicate: a copy of each of these layers and groups (the layers selected in the Layers panel, none inside another)
 * right above its original, in its group; of one that others are clipped to, above them all, and the copies of those go
 * with it, clipped to it. Copies of layers linked with each other are linked with each other, in a
 * link group of their own; a copy is not linked with its original (see relinkCopies). Returns each layer with its copy.
 */
export function duplicateLayers(d: Doc, layers: Layer[], suffix = ''): [Layer, Layer][] {
  const pairs = layers.map(l => [l, copyLayer(l, suffix)] as [Layer, Layer]);
  relinkCopies(pairs);
  const copies = new Map(pairs);
  for (const [l, c] of pairs) {
    const p = l.parent!, s = p.children, own = s.indexOf(l);
    // (the layer it is clipped to, and that one's copy, made already: a base is lower)
    let b = own;
    while (b > 0 && s[b].clipped) b--;
    const base = b < own ? copies.get(s[b]) : undefined;
    let at = base ? s.indexOf(base) + 1 : own + 1;
    if (base || b === own) while (s[at]?.clipped) at++;
    // (the lowest of its stack may be marked clipped, in a PSD, with nothing under it: its copy has something there)
    if (b === own) c.clipped = false;
    s.splice(at, 0, c);
    c.parent = p;
  }
  d.invalidate();
  return pairs;
}

/** The layers clipped to `l`: the clipped ones right above it (none when it is clipped itself, to a layer below it). */
function clippedTo(l: Layer): Layer[] {
  const s = l.parent?.children ?? [], at = s.indexOf(l), out: Layer[] = [];
  if (at === 0 || !l.clipped) for (let k = at + 1; s[k]?.clipped; k++) out.push(s[k]);
  return out;
}

/**
 * For layers about to be deleted or moved: the function returned, called after, releases each layer that was clipped to
 * one of them and is not any more, so that it is seen whole. (Left clipped, it would be cut to whatever layer is under
 * it now, one nobody chose for it.) `into`: the group, or the merged layer, they went into: a layer right above it stays
 * clipped, to it.
 */
export function releaseLeft(layers: Layer[]): (into?: Layer) => void {
  const held = layers.map(l => [l, clippedTo(l)] as const);
  return into => {
    for (const [l, was] of held) {
      const now = clippedTo(l).concat(into ? clippedTo(into) : []);
      for (const c of was) if (c.clipped && !now.includes(c)) { c.clipped = false; c.touch(); }
    }
  };
}

/** How layers go up or down their stack (Ctrl+], Ctrl+[, Ctrl+Shift+], Ctrl+Shift+[). */
export type Arrange = 'front' | 'forward' | 'backward' | 'back';

/**
 * After layers changed places: the layer at the bottom of each of these stacks has nothing to clip to, and is not
 * clipped any more (it was drawn so already; left clipped, it would clip to whatever came under it later).
 */
function unclipBottom(stacks: Iterable<Layer>) {
  for (const p of stacks) if (p.children[0]?.clipped) p.children[0].clipped = false;
}

/**
 * The layers selected in the Layers panel (in stack order, none inside another) moved up or down among the layers of
 * their own group, each group of them on its own: one step up or down (a clipping mask of others counts as one), or to
 * the top or the bottom of it. They keep
 * their order and none goes past another: one at the top (or the bottom) stays there, and those right under it (or
 * over it) stay too. A layer left at the bottom of its stack, or by the layer it was clipped to, is not clipped any
 * more. Returns whether anything moved.
 */
export function arrangeLayers(d: Doc, layers: Layer[], how: Arrange): boolean {
  const byParent = new Map<Layer, Layer[]>();
  for (const l of layers) {
    const p = l.parent;
    if (!p) continue;
    const a = byParent.get(p);
    if (a) a.push(l); else byParent.set(p, [l]);
  }
  let moved = false;
  const release = releaseLeft(layers);
  for (const [p, ls] of byParent) {
    const before = [...p.children], kids = p.children, set = new Set(ls);
    // (in the group's order, bottom to top)
    const mine = kids.filter(l => set.has(l));
    if (how === 'front' || how === 'back') {
      const rest = kids.filter(l => !set.has(l));
      kids.splice(0, kids.length, ...(how === 'front' ? [...rest, ...mine] : [...mine, ...rest]));
    } else {
      // from the end they move towards, each at most one step and never past the one moved before it
      const up = how === 'forward', baseOf = (l: Layer) => { let k = kids.indexOf(l); while (k > 0 && kids[k].clipped) k--; return kids[k]; };
      // (never left inside a clipping mask of others, between its base and what is clipped to it: past the whole of it)
      const others = kids.filter(l => l.clipped && !set.has(l)).map(l => [l, baseOf(l)] as const);
      for (let went = true; went;) {
        went = false;
        let limit = up ? kids.length - 1 : 0;
        for (const l of up ? [...mine].reverse() : mine) {
          const i = kids.indexOf(l), j = up ? Math.min(i + 1, limit) : Math.max(i - 1, limit);
          if (j !== i) { kids.splice(i, 1); kids.splice(j, 0, l); went = true; }
          limit = up ? j - 1 : j + 1;
        }
        if (!others.some(([l, base]) => { const b = baseOf(l); return b !== base && set.has(b); })) break;
      }
    }
    if (kids.some((l, i) => l !== before[i])) moved = true;
  }
  if (moved) { release(); unclipBottom(byParent.keys()); d.invalidate(); }
  return moved;
}

/**
 * Layers dragged in the Layers panel (in stack order, none inside another) put down together, in their order: right
 * above or below `target`, among the layers of its group, or at the top of the group `target` ('into'). One that is
 * the target or holds it stays where it is (a group does not go into itself). A layer left at the bottom of its stack
 * (one moved there), or by the layer it was clipped to, is not clipped any more. Returns whether anything moved.
 */
export function moveLayers(d: Doc, layers: Layer[], target: Layer, where: 'above' | 'below' | 'into'): boolean {
  const holds = (l: Layer) => { for (let p: Layer | null = target; p; p = p.parent) if (p === l) return true; return false; };
  const ls = layers.filter(l => l.parent && !holds(l));
  const parent = where === 'into' ? target : target.parent;
  if (!ls.length || !parent) return false;
  const was = ls.map(l => [l.parent!, l.parent!.children.indexOf(l)] as const), release = releaseLeft(ls);
  for (const l of ls) { const p = l.parent!; p.children.splice(p.children.indexOf(l), 1); }
  const i = where === 'into' ? parent.children.length : parent.children.indexOf(target) + (where === 'above' ? 1 : 0);
  parent.children.splice(i, 0, ...ls);
  for (const l of ls) l.parent = parent;
  if (ls.every((l, k) => l.parent === was[k][0] && l.parent!.children.indexOf(l) === was[k][1])) return false;
  release();
  unclipBottom(new Set([parent, ...was.map(w => w[0])]));
  d.invalidate();
  return true;
}

function copyLayer(l: Layer, suffix = ''): Layer {
  const n = new Layer(l.kind, l.name + suffix);
  n.content = cloneSurface(l.content);
  n.visible = l.visible; n.opacity = l.opacity; n.blend = l.blend; n.clipped = l.clipped; n.lockAlpha = l.lockAlpha;
  n.fillOpacity = l.fillOpacity;
  n.mask = l.mask ? cloneSurface(l.mask) : null;
  n.effects = JSON.parse(JSON.stringify(l.effects));
  n.text = l.text ? JSON.parse(JSON.stringify(l.text)) : null;
  n.expanded = l.expanded;
  n.color = l.color;
  n.link = l.link;
  n.children = l.children.map(c => { const cc = copyLayer(c); cc.parent = n; return cc; });
  return n;
}

/** Apply an affine transform (document space) to a surface. Uncovered area of fill-255 masks stays white. */
export function transformSurface(s: Surface, m: DOMMatrix, smooth = true) {
  const pts = [new DOMPoint(s.x, s.y), new DOMPoint(s.x + s.w, s.y), new DOMPoint(s.x, s.y + s.h), new DOMPoint(s.x + s.w, s.y + s.h)].map(p => p.matrixTransform(m));
  const x0 = Math.floor(Math.min(...pts.map(p => p.x))), y0 = Math.floor(Math.min(...pts.map(p => p.y)));
  const x1 = Math.ceil(Math.max(...pts.map(p => p.x))), y1 = Math.ceil(Math.max(...pts.map(p => p.y)));
  const c = createCanvas(x1 - x0, y1 - y0);
  const g = ctx2d(c);
  g.imageSmoothingEnabled = smooth;
  g.imageSmoothingQuality = 'high';
  if (s.fill === 255) {
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.globalCompositeOperation = 'destination-out';
    // (corners in order around: top left, top right, bottom right, bottom left)
    g.beginPath(); [pts[0], pts[1], pts[3], pts[2]].forEach((p, i) => (i ? g.lineTo(p.x - x0, p.y - y0) : g.moveTo(p.x - x0, p.y - y0))); g.closePath(); g.fill();
    g.globalCompositeOperation = 'source-over';
  }
  g.setTransform(new DOMMatrix().translate(-x0, -y0).multiply(m).translate(s.x, s.y));
  g.drawImage(s.canvas, 0, 0);
  s.replace(c, x0, y0);
}

export function transformLayer(l: Layer, m: DOMMatrix) {
  // type stays editable: the transform goes into the text itself
  if (l.kind === 'text' && l.text) transformText(l, m);
  else if (!l.isGroup) transformSurface(l.content, m);
  if (l.mask) transformSurface(l.mask, m);
  for (const c of l.children) transformLayer(c, m);
  l.touch();
}

/** Bounds of the visible content of a layer (document coords). */
export function layerBounds(l: Layer): Rect | null {
  if (l.isGroup) {
    let r: Rect | null = null;
    for (const c of l.children) {
      const b = layerBounds(c);
      if (b) r = r ? { x: Math.min(r.x, b.x), y: Math.min(r.y, b.y), w: Math.max(r.x + r.w, b.x + b.w) - Math.min(r.x, b.x), h: Math.max(r.y + r.h, b.y + b.h) - Math.min(r.y, b.y) } : b;
    }
    return r;
  }
  const b = alphaBounds(l.canvas);
  return b ? { x: b.x + l.x, y: b.y + l.y, w: b.w, h: b.h } : null;
}

/** Rotate/flip the whole document. kind: cw | ccw | 180 | flipH | flipV */
/** Rotate or flip the whole canvas; returns the map from old document coordinates to new ones. */
export function transformDocument(d: Doc, kind: 'cw' | 'ccw' | '180' | 'flipH' | 'flipV'): DOMMatrix {
  const W = d.width, H = d.height;
  let m = new DOMMatrix();
  let nw = W, nh = H;
  if (kind === 'cw') { m = new DOMMatrix([0, 1, -1, 0, H, 0]); nw = H; nh = W; }
  else if (kind === 'ccw') { m = new DOMMatrix([0, -1, 1, 0, 0, W]); nw = H; nh = W; }
  else if (kind === '180') m = new DOMMatrix([-1, 0, 0, -1, W, H]);
  else if (kind === 'flipH') m = new DOMMatrix([-1, 0, 0, 1, W, 0]);
  else m = new DOMMatrix([1, 0, 0, -1, 0, H]);
  for (const l of d.root.children) transformLayer(l, m);
  if (d.selection) {
    const c = createCanvas(nw, nh);
    const g = ctx2d(c);
    g.setTransform(m);
    g.drawImage(d.selection.mask, 0, 0);
    d.selection = Selection.fromMask(c);
  }
  d.width = nw; d.height = nh;
  d.guides = { h: [], v: [] };
  d.invalidate();
  return m;
}

/** Crop/extend the document to rect (document coords). Pixels outside are deleted, guides outside go; the others stay where they were in the picture. */
export function cropDocument(d: Doc, r: Rect, deletePixels = true) {
  const nx = Math.round(r.x), ny = Math.round(r.y), nw = Math.max(1, Math.round(r.w)), nh = Math.max(1, Math.round(r.h));
  const shift = (s: Surface) => {
    s.x -= nx; s.y -= ny;
    if (deletePixels) {
      const x0 = Math.max(s.x, 0), y0 = Math.max(s.y, 0);
      const x1 = Math.min(s.x + s.w, nw), y1 = Math.min(s.y + s.h, nh);
      if (s.fill === 255) { s.ensureCovers({ x: 0, y: 0, w: nw, h: nh }); }
      const cx0 = s.fill === 255 ? 0 : x0, cy0 = s.fill === 255 ? 0 : y0;
      const cx1 = s.fill === 255 ? nw : x1, cy1 = s.fill === 255 ? nh : y1;
      if (cx1 <= cx0 || cy1 <= cy0) { s.replace(createCanvas(1, 1), 0, 0); return; }
      const c = createCanvas(cx1 - cx0, cy1 - cy0);
      ctx2d(c).drawImage(s.canvas, s.x - cx0, s.y - cy0);
      s.replace(c, cx0, cy0);
    } else s.dirty = s.dirty; // offsets only
  };
  const walk = (l: Layer) => {
    if (l.text) {
      l.text.ax -= nx; l.text.ay -= ny;
      if (l.text.psdFrame) { l.text.psdFrame.x -= nx; l.text.psdFrame.y -= ny; }
    }
    if (!l.isGroup) shift(l.content);
    if (l.mask) shift(l.mask);
    l.children.forEach(walk);
    l.touch();
  };
  d.root.children.forEach(walk);
  if (d.selection) {
    const c = createCanvas(nw, nh);
    ctx2d(c).drawImage(d.selection.mask, -nx, -ny);
    d.selection = Selection.fromMask(c);
  }
  d.width = nw; d.height = nh;
  const { guides, guideColors } = d;
  d.guides = { h: [], v: [] };
  for (const [axis, by, size] of [['h', ny, nh], ['v', nx, nw]] as const) guides[axis].forEach((p, k) => { if (p >= by && p <= by + size) d.addGuide(axis, p - by, guideColors[axis][k]); });
  d.invalidate();
}

/**
 * Merge Down: a layer merged into the layer right below it (see mergeLayers), which keeps its name, colour label,
 * link, opacity, blend mode and clipping. Nothing is done when there is no layer below, it is a group, or one of the
 * two is hidden.
 */
export function mergeDown(d: Doc, upper: Layer): Layer | null {
  const p = upper.parent!;
  const lower = p.children[p.children.indexOf(upper) - 1];
  if (!lower || lower.isGroup || !upper.visible || !lower.visible) return null;
  return mergeLayers(d, [lower, upper]);
}

/**
 * Merge Layers (and Merge Down): these layers (two or more, in stack order, none inside another, all shown) merged
 * into the bottom one, which keeps its name, colour label, link, opacity, blend mode and clipping (the others' links
 * end with them). Its pixels, with its mask and style, at full opacity in normal mode, and over them the others in
 * their order, each with its own opacity, blend mode, mask and style (a group as it shows, with what it holds); one
 * clipped to a layer merged with it stays within that layer, one clipped to a layer left out is drawn as it is. A type
 * layer at the bottom is rasterized, a group there becomes a pixel layer under its name. The merged layer takes the
 * place of the top one; the layers clipped to the bottom one and left out move along, right above it, and stay
 * clipped to it.
 */
export function mergeLayers(d: Doc, layers: Layer[]): Layer {
  const bottom = layers[0], top = layers[layers.length - 1], merged = new Set(layers);
  // (the layer a clipped one rests on: the nearest one below it that is not clipped)
  const baseOf = (l: Layer) => { const s = l.parent!.children; let k = s.indexOf(l) - 1; while (k > 0 && s[k].clipped) k--; return s[k]; };
  const clipped = layers.map(l => l.clipped), within = layers.map(l => l.clipped && merged.has(baseOf(l)));
  const below = bottom.parent!.children, at = below.indexOf(bottom), kept: Layer[] = [];
  if (at === 0 || !bottom.clipped) for (let k = at + 1; k < below.length && below[k].clipped; k++) if (!merged.has(below[k])) kept.push(below[k]);
  const { opacity, blend } = bottom;
  const c = createCanvas(d.width, d.height);
  try {
    bottom.opacity = 1; bottom.blend = 'normal';
    layers.forEach((l, i) => (l.clipped = within[i]));
    renderChildren(layers, ctx2d(c), d.width, d.height);
  } finally {
    bottom.opacity = opacity; bottom.blend = blend;
    layers.forEach((l, i) => (l.clipped = clipped[i]));
  }
  let res = bottom;
  if (bottom.isGroup) {
    res = newRasterLayer(bottom.name, 1, 1);
    res.color = bottom.color; res.link = bottom.link; res.clipped = bottom.clipped;
    res.opacity = bottom.opacity; res.blend = bottom.blend === 'pass-through' ? 'normal' : bottom.blend;
  } else below.splice(at, 1);
  res.content.replace(c, 0, 0);
  res.mask = null;
  res.effects = defaultEffects();
  res.fillOpacity = 1;
  if (res.kind === 'text') { res.kind = 'raster'; res.text = null; }
  for (const l of kept) l.parent!.children.splice(l.parent!.children.indexOf(l), 1);
  const p = top.parent!;
  p.children.splice(p.children.indexOf(top) + 1, 0, res, ...kept);
  for (const l of [res, ...kept]) l.parent = p;
  for (const l of layers) if (l !== res) d.remove(l);
  res.touch();
  d.setActive(res);
  d.invalidate();
  return res;
}

/** New layer containing everything visible. */
export function stampVisible(d: Doc, name: string): Layer {
  const l = newRasterLayer(name, d.width, d.height);
  l.content.ctx.drawImage(d.composite(), 0, 0);
  return l;
}

/**
 * The visible layers merged into one, in the place of the lowest of them; null when none is visible. A layer clipped to
 * a hidden one is not seen: it stays with it, clipped. A hidden layer clipped to a merged one stays clipped to the
 * result right above it, and is released elsewhere. The new layer has no name yet: the caller names it after the merge,
 * so that its number follows the layers that are left.
 */
export function mergeVisible(d: Doc): Layer | null {
  let shown = true;
  const kids = d.root.children, visible = kids.filter((l, i) => { if (!i || !l.clipped) shown = l.visible; return shown && l.visible; });
  if (!visible.length) return null;
  const merged = stampVisible(d, ''), release = releaseLeft(visible);
  kids.splice(kids.indexOf(visible[0]), 0, merged);
  merged.parent = d.root;
  for (const l of visible) d.remove(l);
  release(merged);
  d.setActive(merged);
  d.invalidate();
  return merged;
}

export function flatten(d: Doc, name: string) {
  const l = newRasterLayer(name, d.width, d.height);
  const g = l.content.ctx;
  g.fillStyle = '#fff'; g.fillRect(0, 0, d.width, d.height);
  g.drawImage(d.composite(), 0, 0);
  d.root.children = [l];
  l.parent = d.root;
  d.setActive(l);
  d.invalidate();
}

/** Copy selected pixels of a layer into a canvas cropped to the selection bounds. */
export function copySelected(l: Layer, sel: Selection | null, docW: number, docH: number): { canvas: HTMLCanvasElement; x: number; y: number } | null {
  if (l.isGroup) return null;
  const r = sel ? sel.bounds : { x: 0, y: 0, w: docW, h: docH };
  const c = createCanvas(r.w, r.h);
  const g = ctx2d(c);
  g.drawImage(l.canvas, l.x - r.x, l.y - r.y);
  if (sel) { g.globalCompositeOperation = 'destination-in'; g.drawImage(sel.mask, -r.x, -r.y); }
  return { canvas: c, x: r.x, y: r.y };
}

export function clearSelected(l: Layer, sel: Selection) {
  const g = l.content.ctx;
  g.globalCompositeOperation = 'destination-out';
  g.drawImage(sel.mask, -l.x, -l.y);
  g.globalCompositeOperation = 'source-over';
  l.content.markDirtyDoc(sel.bounds);
  l.touch();
}
