import { RGB, BLACK, WHITE } from './color';
import { GradientStop, OpacityStop, GradientStyle, opaque } from './gradient';
import { createCanvas, ctx2d, Rect, uid, nextNumberedName } from './util';

export type BlendMode =
  | 'pass-through' | 'normal'
  | 'darken' | 'multiply' | 'color-burn'
  | 'lighten' | 'screen' | 'color-dodge' | 'lighter'
  | 'overlay' | 'soft-light' | 'hard-light'
  | 'difference' | 'exclusion'
  | 'hue' | 'saturation' | 'color' | 'luminosity';

export const BLEND_MODES: (BlendMode | '-')[] = [
  'normal', '-',
  'darken', 'multiply', 'color-burn', '-',
  'lighten', 'screen', 'color-dodge', 'lighter', '-',
  'overlay', 'soft-light', 'hard-light', '-',
  'difference', 'exclusion', '-',
  'hue', 'saturation', 'color', 'luminosity',
];

export function compositeOp(b: BlendMode): GlobalCompositeOperation {
  if (b === 'normal' || b === 'pass-through') return 'source-over';
  return b as GlobalCompositeOperation;
}

/* ---------------- Layer effects (layer style) ---------------- */
export type { GradientStop, OpacityStop, GradientStyle } from './gradient';
/** A glow's edge: soft — blurred, precise — following the shape's outline by distance. */
export type GlowTechnique = 'softer' | 'precise';
/** What every effect has. `_hidden`: turned off with its eye in the Layers panel (still listed there). */
export interface FxBase { enabled: boolean; _hidden?: boolean }
/** `knockout`: the shadow is not seen under the layer's own shape (with a transparent fill it shows only outside). */
export interface DropShadowFx extends FxBase { color: RGB; opacity: number; angle: number; distance: number; size: number; spread: number; blend: BlendMode; knockout: boolean }
/** A shadow cast inside the shape by its edges. `choke`: the part of the size kept solid, % (as a shadow's spread). */
export interface InnerShadowFx extends FxBase { color: RGB; opacity: number; angle: number; distance: number; size: number; choke: number; blend: BlendMode }
/**
 * The gradient a glow is drawn with in the PSD it came from, as the file has it (`method`: how the file says its
 * colors are mixed). Such a glow is drawn here in one color, the gradient's first (`shown`), and the gradient is kept
 * for the file: it goes with the glow wherever its style is copied, and is written back to a PSD for as long as the
 * glow still has that color (see keptGradient). Picking a color for the glow in Layer Style drops it.
 */
export interface KeptGradient { gradient: Record<string, unknown>; method?: string; shown: RGB }
/** `range`: the part of the glow's falloff that is drawn, % (less: a firmer glow, more: a fainter one). */
export interface OuterGlowFx extends FxBase { color: RGB; opacity: number; size: number; spread: number; range: number; technique: GlowTechnique; blend: BlendMode; fileGradient?: KeptGradient }
/** `source`: the glow comes in from the edges, or out of the middle towards them. */
export interface InnerGlowFx extends FxBase { color: RGB; opacity: number; size: number; choke: number; range: number; technique: GlowTechnique; source: 'edge' | 'center'; blend: BlendMode; fileGradient?: KeptGradient }
/**
 * The gradient a glow keeps for its file, while it is still in force: the glow's color is the one the gradient was
 * read as. (A color set any other way than in Layer Style makes the glow one of that color too.)
 */
export function keptGradient(g: { color: RGB; fileGradient?: KeptGradient }): KeptGradient | null {
  const k = g.fileGradient;
  return k && k.shown.r === g.color.r && k.shown.g === g.color.g && k.shown.b === g.color.b ? k : null;
}
/** A gradient of a style: colors and opacity, how it lies over the shape (aligned to its bounds). */
export interface FxGradient { stops: GradientStop[]; alpha: OpacityStop[]; type: GradientStyle; angle: number; scale: number; reverse: boolean }
/** `fill`: a stroke of one color or of a gradient (its colors along the gradient laid over the shape). */
export interface StrokeFx extends FxBase {
  color: RGB; size: number; position: 'outside' | 'inside' | 'center'; opacity: number; blend: BlendMode;
  fill: 'color' | 'gradient'; gradient: FxGradient;
}
export interface BevelFx extends FxBase {
  style: 'inner' | 'outer' | 'emboss' | 'pillow'; depth: number; direction: 'up' | 'down';
  size: number; soften: number; angle: number; altitude: number;
  highlightColor: RGB; highlightOpacity: number; highlightBlend: BlendMode; shadowColor: RGB; shadowOpacity: number; shadowBlend: BlendMode;
}
/** A curve mapping an effect's strength (0..255) to how it is drawn, as files keep it; `curved`: a smooth point. */
export interface Contour { name: string; curve: { x: number; y: number; curved?: boolean }[] }
/**
 * Satin: shading inside the shape from two copies of it moved apart along the angle and blurred, where they differ
 * (inverted: where they agree). `contour`: from a file, kept and followed (absent: straight).
 */
export interface SatinFx extends FxBase { color: RGB; opacity: number; angle: number; distance: number; size: number; invert: boolean; blend: BlendMode; contour?: Contour }
export interface ColorOverlayFx extends FxBase { color: RGB; opacity: number; blend: BlendMode }
export interface GradientOverlayFx extends FxBase, FxGradient { opacity: number; blend: BlendMode }

/**
 * A layer's style. The kinds that can be added several times (strokes, shadows, overlays) are lists, never empty,
 * the first of them on top.
 */
export interface LayerEffects {
  dropShadow: DropShadowFx[];
  innerShadow: InnerShadowFx[];
  outerGlow: OuterGlowFx;
  innerGlow: InnerGlowFx;
  satin: SatinFx;
  stroke: StrokeFx[];
  bevel: BevelFx;
  colorOverlay: ColorOverlayFx[];
  gradientOverlay: GradientOverlayFx[];
  /**
   * All the effects turned off together, with the eye of the «Effects» row in the Layers panel: the layer is drawn as
   * one without effects, and each effect keeps its own state (enabled, or hidden with its own eye) for when they are
   * turned on again. Only set while the layer has effects listed (see listedEffects).
   */
  disabled?: boolean;
}

/** The effects in the order they are listed (the Layer Style window, the Layers panel): from the top one down. */
export const FX_KINDS = ['bevel', 'stroke', 'innerShadow', 'innerGlow', 'satin', 'colorOverlay', 'gradientOverlay', 'outerGlow', 'dropShadow'] as const;
export type FxKind = typeof FX_KINDS[number];
/** The kinds a layer can have several of, and how many at most. */
export const MULTI_KINDS: readonly FxKind[] = ['stroke', 'innerShadow', 'colorOverlay', 'gradientOverlay', 'dropShadow'];
export const MAX_OF_KIND = 10;

/** The effects of a kind on a layer, top one first (a single one for the kinds that do not repeat). */
export function fxOf(e: LayerEffects, k: FxKind): FxBase[] {
  const v = e[k];
  return Array.isArray(v) ? v : [v];
}

const GLOW: RGB = { r: 255, g: 255, b: 190 };
/** Black to white, opaque, left to right across the shape. */
export const defaultGradient = (): FxGradient => ({
  stops: [{ color: { ...BLACK }, pos: 0 }, { color: { ...WHITE }, pos: 1 }], alpha: opaque(), type: 'linear', angle: 90, scale: 100, reverse: false,
});

/** A new effect of a kind with its usual settings (turned off). */
export function defaultEffect<K extends FxKind>(k: K): LayerEffects[K] extends (infer T)[] ? T : LayerEffects[K] {
  const fx: { [P in FxKind]: () => any } = {
    dropShadow: () => ({ enabled: false, color: { ...BLACK }, opacity: 0.75, angle: 120, distance: 5, size: 5, spread: 0, blend: 'multiply', knockout: true }),
    innerShadow: () => ({ enabled: false, color: { ...BLACK }, opacity: 0.75, angle: 120, distance: 5, size: 5, choke: 0, blend: 'multiply' }),
    outerGlow: () => ({ enabled: false, color: { ...GLOW }, opacity: 0.75, size: 5, spread: 0, range: 50, technique: 'softer', blend: 'screen' }),
    innerGlow: () => ({ enabled: false, color: { ...GLOW }, opacity: 0.75, size: 5, choke: 0, range: 50, technique: 'softer', source: 'edge', blend: 'screen' }),
    satin: () => ({ enabled: false, color: { ...BLACK }, opacity: 0.5, angle: 19, distance: 11, size: 14, invert: true, blend: 'multiply' }),
    stroke: () => ({ enabled: false, color: { r: 0, g: 0, b: 0 }, size: 3, position: 'outside', opacity: 1, blend: 'normal', fill: 'color', gradient: defaultGradient() }),
    bevel: () => ({
      enabled: false, style: 'inner', depth: 100, direction: 'up', size: 5, soften: 0, angle: 120, altitude: 30,
      highlightColor: { ...WHITE }, highlightOpacity: 0.75, highlightBlend: 'screen', shadowColor: { ...BLACK }, shadowOpacity: 0.75, shadowBlend: 'multiply',
    }),
    colorOverlay: () => ({ enabled: false, color: { r: 255, g: 0, b: 0 }, opacity: 1, blend: 'normal' }),
    gradientOverlay: () => ({ enabled: false, ...defaultGradient(), opacity: 1, blend: 'normal' }),
  };
  return fx[k]();
}

export function defaultEffects(): LayerEffects {
  return {
    dropShadow: [defaultEffect('dropShadow')], innerShadow: [defaultEffect('innerShadow')],
    outerGlow: defaultEffect('outerGlow'), innerGlow: defaultEffect('innerGlow'), satin: defaultEffect('satin'),
    stroke: [defaultEffect('stroke')], bevel: defaultEffect('bevel'),
    colorOverlay: [defaultEffect('colorOverlay')], gradientOverlay: [defaultEffect('gradientOverlay')],
  };
}

/** Has effects that are drawn: one enabled, and the effects not all turned off together (LayerEffects.disabled). */
export function hasEffects(e: LayerEffects): boolean {
  return !e.disabled && FX_KINDS.some(k => fxOf(e, k).some(f => f.enabled));
}

/**
 * Has effects to list in the Layers panel (enabled or temporarily hidden with the eye), whether or not they are all
 * turned off together.
 */
export function listedEffects(e: LayerEffects): boolean {
  return FX_KINDS.some(k => fxOf(e, k).some(f => f.enabled || f._hidden));
}

/**
 * Takes an effect out of a style: the `i`-th of kind `k` (0: the top one). Of a kind there are several of, that one
 * goes from the list; the only one of its kind is turned off, as unchecked in Layer Style, keeping its settings for
 * when it is checked again. With no effect left to list, the switch turning them all off together goes too.
 */
export function removeEffect(e: LayerEffects, k: FxKind, i: number) {
  const v = e[k];
  if (Array.isArray(v) && v.length > 1) v.splice(i, 1);
  else { const f = fxOf(e, k)[i]; if (f) { f.enabled = false; delete f._hidden; } }
  if (!listedEffects(e)) delete e.disabled;
}

/* ---------------- Text ---------------- */
/** Style of a run of characters. Leading is a multiplier of the run's own size. */
export interface CharStyle {
  font: string; size: number; color: RGB; bold: boolean; italic: boolean; underline: boolean;
  tracking: number; vScale: number; leading: number;
  /** CSS font weight 100–900 (absent: 700 when bold, else 400) */
  weight?: number;
  /** Original PostScript font name from PSD (exact face, written back to PSD) */
  psName?: string;
  /** Synthetic (faux) bold flag from PSD */
  fauxBold?: boolean;
  /** Strikethrough line */
  strike?: boolean;
  /** Shown in capitals (the text itself keeps its case) */
  caps?: boolean;
}
export interface StyleRun { len: number; s: CharStyle }

export interface TextData {
  text: string;
  font: string;
  size: number;          // px
  color: RGB;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: 'left' | 'center' | 'right';
  leading: number;       // line height multiplier
  tracking: number;      // 1/1000 em
  box: { w: number; h: number } | null; // paragraph text box
  /** Anchor in document space: top-left of the frame (left), top-center (center) or top-right (right). For box text: top-left of the box. */
  ax: number;
  ay: number;
  /** Original pixels from PSD are shown until the text is edited */
  psdPixels?: boolean;
  /** Text frame stored in the PSD (document coords), used while psdPixels is true */
  psdFrame?: { x: number; y: number; w: number; h: number };
  /** @deprecated kept for old documents */
  mixedStyles?: boolean;
  /** Vertical glyph scale (PSD "vertical scale"), 1 = 100% */
  vScale?: number;
  weight?: number;
  psName?: string;
  fauxBold?: boolean;
  strike?: boolean;
  caps?: boolean;
  /** Per-character styles (absent = the whole layer uses the base fields above) */
  runs?: StyleRun[];
  /** Linear transform of the text (rotation / skew / non-uniform scale) applied around a pivot:
   *  point text — the first baseline at the anchor; box text — (ax + dx, ay + dy). */
  tf?: { m: [number, number, number, number]; dx: number; dy: number } | null;
}

export function defaultText(): TextData {
  return {
    text: '', font: 'Arial', size: 48, ax: 0, ay: 0, color: { ...BLACK }, bold: false, italic: false, underline: false,
    align: 'left', leading: 1.2, tracking: 0, box: null,
  };
}

/* ---------------- Pixel surface ---------------- */
export const TILE = 256;

/** A canvas with an offset in document space. Tracks dirty tiles for history. */
export class Surface {
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  /** Value outside of the canvas (used by masks: 0 = hidden, 255 = revealed). */
  fill: 0 | 255;
  dirty: Set<number> | 'all' = 'all';

  constructor(w: number, h: number, x = 0, y = 0, fill: 0 | 255 = 0) {
    this.canvas = createCanvas(w, h);
    this.x = x; this.y = y; this.fill = fill;
    if (fill === 255) {
      const c = this.ctx; c.fillStyle = '#fff'; c.fillRect(0, 0, w, h);
    }
  }

  get ctx() { return ctx2d(this.canvas); }
  get w() { return this.canvas.width; }
  get h() { return this.canvas.height; }
  get cols() { return Math.ceil(this.w / TILE); }
  get rows() { return Math.ceil(this.h / TILE); }
  bounds(): Rect { return { x: this.x, y: this.y, w: this.w, h: this.h }; }

  /** r in surface-local coordinates. No arg = everything. */
  markDirty(r?: Rect) {
    if (this.dirty === 'all') return;
    if (!r) { this.dirty = 'all'; return; }
    const c0 = Math.max(0, Math.floor(r.x / TILE)), c1 = Math.min(this.cols - 1, Math.floor((r.x + r.w - 1) / TILE));
    const r0 = Math.max(0, Math.floor(r.y / TILE)), r1 = Math.min(this.rows - 1, Math.floor((r.y + r.h - 1) / TILE));
    for (let ty = r0; ty <= r1; ty++) for (let tx = c0; tx <= c1; tx++) this.dirty.add(ty * this.cols + tx);
  }

  markDirtyDoc(r: Rect) { this.markDirty({ x: r.x - this.x, y: r.y - this.y, w: r.w, h: r.h }); }

  /** Before a change that may be taken back (see unchanged): the set its marks go into, null when others are in it already. */
  marks(): Set<number> | null { return this.dirty !== 'all' && !this.dirty.size ? this.dirty : null; }
  /**
   * The pixels are exactly what they were at marks(): nothing has changed since History took them. (Left marked, a layer
   * counted as changed until its next step.) False, and nothing done, when there were other changes then, or a step was
   * made since: History has the pixels of the middle of the change.
   */
  unchanged(marks: Set<number> | null): boolean {
    if (!marks || this.dirty !== marks) return false;
    marks.clear();
    return true;
  }

  /** Grow canvas so that rect (document coordinates) is covered. Returns true if resized. */
  ensureCovers(r: Rect): boolean {
    const x0 = Math.min(this.x, Math.floor(r.x)), y0 = Math.min(this.y, Math.floor(r.y));
    const x1 = Math.max(this.x + this.w, Math.ceil(r.x + r.w)), y1 = Math.max(this.y + this.h, Math.ceil(r.y + r.h));
    if (x0 === this.x && y0 === this.y && x1 === this.x + this.w && y1 === this.y + this.h) return false;
    const c = createCanvas(x1 - x0, y1 - y0);
    const g = ctx2d(c);
    if (this.fill === 255) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.clearRect(this.x - x0, this.y - y0, this.w, this.h); }
    g.drawImage(this.canvas, this.x - x0, this.y - y0);
    this.canvas = c; this.x = x0; this.y = y0;
    this.dirty = 'all';
    return true;
  }

  replace(canvas: HTMLCanvasElement, x: number, y: number) {
    // A canvas drawn through a transform (Free Transform, a flip or turn) keeps it on its context: whatever draws
    // on the layer later works in its plain pixels (History clearing a tile cleared the mirrored one, leaving a
    // ghost copy after an undo)
    canvas.getContext('2d')?.setTransform(1, 0, 0, 1, 0, 0);
    this.canvas = canvas; this.x = x; this.y = y; this.dirty = 'all';
  }
}

/* ---------------- Layer ---------------- */
export type LayerKind = 'raster' | 'text' | 'group';

/**
 * A colour label of a layer or group in the Layers panel, kept in PSD files. The menu offers LABEL_COLORS; the rest
 * come from files that have them and are kept as they are.
 */
export type LayerColor = 'none' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'violet' | 'gray' | 'seafoam' | 'indigo' | 'magenta' | 'fuchsia';
export const LABEL_COLORS: readonly LayerColor[] = ['none', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'gray'];
export const LAYER_COLORS: readonly LayerColor[] = [...LABEL_COLORS, 'seafoam', 'indigo', 'magenta', 'fuchsia'];

export interface LayerMask extends Surface { enabled: boolean }

export class Layer {
  id = uid();
  kind: LayerKind;
  name: string;
  content: Surface;
  visible = true;
  opacity = 1;
  /**
   * Opacity of the layer's own pixels only (0–1): its effects (stroke, shadows, glows, overlays) stay as they are.
   * Text with a 0 fill and a stroke shows only its outlines. (Not used by groups.)
   */
  fillOpacity = 1;
  blend: BlendMode = 'normal';
  clipped = false;
  lockAlpha = false;
  mask: (Surface & { enabled: boolean }) | null = null;
  effects: LayerEffects = defaultEffects();
  text: TextData | null = null;
  children: Layer[] = [];
  parent: Layer | null = null;
  expanded = true;
  /** The colour label in the Layers panel (it changes nothing in the picture). */
  color: LayerColor = 'none';
  /**
   * The link group the layer or group is in (0: none): linked layers move and transform together. In force only
   * while another layer of the document has it too (see core/links.ts). Kept in PSD files.
   */
  link = 0;
  /** Incremented on any visual change (for thumbnails and render caches). */
  version = 0;

  constructor(kind: LayerKind, name: string, w = 1, h = 1, x = 0, y = 0) {
    this.kind = kind;
    this.name = name;
    this.content = new Surface(w, h, x, y);
    if (kind === 'group') this.blend = 'pass-through';
  }

  get canvas() { return this.content.canvas; }
  get x() { return this.content.x; }
  set x(v: number) { this.content.x = v; }
  get y() { return this.content.y; }
  set y(v: number) { this.content.y = v; }
  get isGroup() { return this.kind === 'group'; }

  touch() { this.version++; }

  addMask(docW: number, docH: number, fill: 0 | 255 = 255) {
    const b = this.content.bounds();
    const x0 = Math.min(0, b.x), y0 = Math.min(0, b.y);
    const x1 = Math.max(docW, b.x + b.w), y1 = Math.max(docH, b.y + b.h);
    const m = new Surface(x1 - x0, y1 - y0, x0, y0, fill) as Surface & { enabled: boolean };
    m.enabled = true;
    this.mask = m;
    this.touch();
    return m;
  }

  /** All descendants, depth-first, bottom to top. */
  *descendants(): Generator<Layer> {
    for (const c of this.children) {
      yield c;
      if (c.isGroup) yield* c.descendants();
    }
  }

  /** Is this layer visible including all ancestors. */
  get effectiveVisible(): boolean {
    let l: Layer | null = this;
    while (l) { if (!l.visible) return false; l = l.parent; }
    return true;
  }
}

export function newRasterLayer(name: string, w: number, h: number, x = 0, y = 0) {
  return new Layer('raster', name, w, h, x, y);
}

/**
 * The name for a new layer or group, such as "Group 4", numbered after the layers in the tree under `root`, inside
 * groups too (see nextNumberedName). `words` lists the word in every interface language, so "Layer 3" counts in a
 * Russian interface as well. Only the layers that exist now count: undoing the creation of a layer frees its
 * number, and each document numbers its own layers.
 */
export function numberedName(root: Layer, word: string, words: readonly string[]): string {
  return nextNumberedName([...root.descendants()].map(l => l.name), word, words);
}
