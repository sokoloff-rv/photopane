import { Layer, LayerMask, newRasterLayer } from './layer';
import { Selection } from './selection';
import { History, type HistoryEntry } from './history';
import { createCanvas, ctx2d, uid } from './util';
import { compositeDocument, dropReduced, Space } from './render';
import { RgbProfile, parseIcc, drawForDisplay } from './colormgmt';
import { maskValues } from './maskpixels';
import type { GrayImage } from './fill';
import type { RGB } from './color';

/** The grid and guides a PSD keeps (a guide's place in pixels; its color and id, where the file has them). */
export interface PsdGuides {
  grid?: { horizontal: number; vertical: number };
  guides: { location: number; direction: 'horizontal' | 'vertical'; color?: RGB; id?: string }[];
}

/** Default colour of a guide on screen (matches the cyan line drawn when no custom colour is chosen). */
export const DEFAULT_GUIDE_COLOR: RGB = { r: 0, g: 212, b: 255 };

/** Per-guide custom colours parallel to Doc.guides (`undefined`: default colour). */
export type GuideColors = { h: (RGB | undefined)[]; v: (RGB | undefined)[] };

export function sameGuideColor(a: RGB | undefined, b: RGB | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.r === b.r && a.g === b.g && a.b === b.b;
}

export function copyGuideColors(c: GuideColors): GuideColors {
  return { h: c.h.map(x => (x ? { ...x } : undefined)), v: c.v.map(x => (x ? { ...x } : undefined)) };
}

export class Doc {
  id = uid();
  name: string;
  width: number;
  height: number;
  root: Layer;
  activeId = -1;
  /** Paint into the active layer's mask instead of its pixels. */
  editMask = false;
  /**
   * The other layers selected in the Layers panel with the active one (their ids). History keeps them with each step:
   * a step undone or redone leaves them selected while they are still the same layers with the active one among them,
   * else selects again what was selected with that step (see History.restore).
   */
  picked = new Set<number>();
  selection: Selection | null = null;
  history: History;
  zoom = 1;
  panX = 0;
  panY = 0;
  fitted = false;
  /** View still follows the window size (until the user zooms or pans). */
  autoFit = false;
  /** Size of the view the pan was set for (another pane size keeps the same point in the middle). */
  viewW = 0;
  viewH = 0;
  fileHandle: any = null;
  fileName: string | null = null;
  /**
   * The EXIF of the file the picture came from, a JPEG or a PSD, kept for saving and export: a JPEG's segment
   * (orientation reset, see io/exif.ts).
   */
  exif: Uint8Array | null = null;
  /** Fonts used by imported text that the browser cannot see by name (see core/fonts). */
  missingFonts: { psName: string; family: string; bold: boolean; italic: boolean; weight?: number }[] = [];
  /**
   * What the PSD the document was opened from has that PhotoPane does not keep (keys of psd.loss.*, see psdToDoc):
   * Ctrl+S opens the save window, offering a copy, instead of writing over that file. Cleared once saved there.
   */
  psdLosses: string[] = [];
  dirty = false;
  /** Where the guides are, in the picture's pixels (fractions and places outside the picture are fine). */
  private _guides: { h: number[]; v: number[] } = { h: [], v: [] };
  /** Custom colour of each guide parallel to `guides` (`undefined`: default cyan). */
  guideColors: GuideColors = { h: [], v: [] };
  get guides(): { h: number[]; v: number[] } { return this._guides; }
  set guides(g: { h: number[]; v: number[] }) {
    this._guides = g;
    this.guideColors = { h: new Array(g.h.length), v: new Array(g.v.length) };
  }
  /** Add a guide along `axis` at `pos` with an optional colour, returning its index. */
  addGuide(axis: 'h' | 'v', pos: number, color?: RGB): number {
    this._guides[axis].push(pos);
    this.guideColors[axis].push(color && !sameGuideColor(color, DEFAULT_GUIDE_COLOR) ? { ...color } : undefined);
    return this._guides[axis].length - 1;
  }
  /** Remove the guide at `index` along `axis`. */
  removeGuide(axis: 'h' | 'v', index: number) {
    this._guides[axis].splice(index, 1);
    this.guideColors[axis].splice(index, 1);
  }
  /** Colour of the guide at `index` along `axis` (default cyan when none was set). */
  guideColor(axis: 'h' | 'v', index: number): RGB {
    return this.guideColors[axis][index] ?? DEFAULT_GUIDE_COLOR;
  }
  /**
   * The grid and guides of the PSD the document was opened from, as the file has them (the grid's spacing, each
   * guide's color and id): written back to a PSD with the guides that are still where they were (see docToPsd).
   */
  psdGuides: PsdGuides | null = null;

  private _composite: HTMLCanvasElement | null = null;
  private _compositeValid = false;
  private _display: HTMLCanvasElement | null = null;
  private _displayValid = false;
  /**
   * How many times the picture has been resampled across and down since it was opened (Image Size, AI upscaling
   * multiply them; a crop does not). Compare shows a side at the zoom that matches the other by these.
   */
  scaleX = 1;
  scaleY = 1;
  /** Embedded ICC profile of the document (kept and written back to PSD) */
  iccProfile: Uint8Array | null = null;
  /** Parsed profile when it differs from sRGB; pixels stay in this space, the screen converts */
  colorProfile: RgbProfile | null = null;
  /**
   * Resolution in pixels per inch: the print density kept with the file (read from it, written on saving; set in
   * Image Size), never a resampling. 72, the usual default, when the file states none.
   */
  ppi = 72;

  constructor(name: string, width: number, height: number) {
    this.name = name;
    this.width = width;
    this.height = height;
    this.root = new Layer('group', 'root');
    this.history = new History(this);
  }

  static blank(name: string, w: number, h: number, background: string | null): Doc {
    const d = new Doc(name, w, h);
    const l = newRasterLayer(background ? 'Background' : 'Layer 1', w, h);
    if (background) { const g = l.content.ctx; g.fillStyle = background; g.fillRect(0, 0, w, h); }
    d.add(l);
    return d;
  }

  static fromImage(name: string, img: CanvasImageSource & { width: number; height: number }): Doc {
    const w = img.width, h = img.height;
    const d = new Doc(name, w, h);
    const l = newRasterLayer('Background', w, h);
    l.content.ctx.drawImage(img, 0, 0);
    d.add(l);
    return d;
  }

  /* ---------- layer tree ---------- */
  get layers(): Layer[] { return [...this.root.descendants()]; }

  find(id: number): Layer | null {
    for (const l of this.root.descendants()) if (l.id === id) return l;
    return null;
  }

  get active(): Layer | null { return this.find(this.activeId); }

  /**
   * The active layer's mask when it is what is edited (its thumbnail chosen in the Layers panel), else null: the tools
   * and commands work on it then, not on the layer's pixels.
   */
  get maskEdited(): LayerMask | null {
    const l = this.editMask ? this.active : null;
    return l?.mask ?? null;
  }

  setActive(l: Layer | null) {
    this.activeId = l ? l.id : -1;
    if (!l || !l.mask) this.editMask = false;
  }

  /**
   * Insert layer above `ref` (same parent), or at the top of root. If ref is an expanded group, inserts inside it. If
   * ref is in a clipping mask, its base or clipped to it, above the whole of it: put inside, it would become the layer
   * those above it are clipped to (an empty one hid them).
   */
  add(layer: Layer, ref: Layer | null = this.active, inside = false) {
    let parent = this.root, index = this.root.children.length;
    if (ref) {
      if (ref.isGroup && (inside || ref.expanded) && ref !== this.root) {
        parent = ref; index = ref.children.length;
      } else if (ref.parent) {
        parent = ref.parent; index = parent.children.indexOf(ref) + 1;
        while (parent.children[index]?.clipped) index++;
      }
    }
    parent.children.splice(index, 0, layer);
    layer.parent = parent;
    this.setActive(layer);
    this.invalidate();
    return layer;
  }

  remove(layer: Layer) {
    const p = layer.parent;
    if (!p) return;
    const i = p.children.indexOf(layer);
    p.children.splice(i, 1);
    layer.parent = null;
    if (this.activeId === layer.id || !this.active) {
      const next = p.children[Math.min(i, p.children.length - 1)] ?? (p !== this.root ? p : this.root.children[this.root.children.length - 1]);
      this.setActive(next ?? null);
    }
    this.invalidate();
  }

  /** Move layer into parent at index (index in parent's children after removal). */
  move(layer: Layer, parent: Layer, index: number) {
    // prevent moving a group into itself
    for (let p: Layer | null = parent; p; p = p.parent) if (p === layer) return;
    const op = layer.parent!;
    const oi = op.children.indexOf(layer);
    op.children.splice(oi, 1);
    if (op === parent && oi < index) index--;
    index = Math.max(0, Math.min(parent.children.length, index));
    parent.children.splice(index, 0, layer);
    layer.parent = parent;
    this.invalidate();
  }

  /** Layer index among siblings shifted by delta (+1 = up). */
  shift(layer: Layer, delta: number) {
    const p = layer.parent!;
    const i = p.children.indexOf(layer);
    const j = Math.max(0, Math.min(p.children.length - 1, i + delta));
    if (i === j) return;
    p.children.splice(i, 1);
    p.children.splice(j, 0, layer);
    this.invalidate();
  }

  /* ---------- composite ---------- */
  /** Bumped on every content change (caches keyed on the picture, e.g. the scaled view) */
  version = 0;
  invalidate() { this._compositeValid = false; this._displayValid = false; this._dirty = null; this._displayDirty = null; this.version++; this.changedWhole(); }

  /**
   * The parts changed since the whole picture last changed: the version each change made and its rectangle, oldest
   * first (merged when there are many). Caches kept by version (the view's sharp reduced copy) update only those.
   */
  private parts: { ver: number; r: { x: number; y: number; w: number; h: number } }[] = [];
  private wholeVer = 0;
  private changedWhole() { this.wholeVer = this.version; this.parts = []; }

  /** What changed since version v: the rectangle around it (empty if nothing), or null when the whole picture may have. */
  changedSince(v: number): { x: number; y: number; w: number; h: number } | null {
    if (v < this.wholeVer || v > this.version) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of this.parts) {
      if (p.ver <= v) continue;
      x0 = Math.min(x0, p.r.x); y0 = Math.min(y0, p.r.y); x1 = Math.max(x1, p.r.x + p.r.w); y1 = Math.max(y1, p.r.y + p.r.h);
    }
    return x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
  }

  /**
   * Only this rectangle changed (a brush dab): the next composite() redraws just that part instead of the
   * whole picture, which keeps painting smooth on large images.
   */
  invalidateRect(r: { x: number; y: number; w: number; h: number }) {
    if (this._compositeValid) {
      const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
      const x1 = Math.min(this.width, Math.ceil(r.x + r.w)), y1 = Math.min(this.height, Math.ceil(r.y + r.h));
      if (x1 > x0 && y1 > y0) {
        const d = this._dirty;
        this._dirty = d
          ? { x: Math.min(d.x, x0), y: Math.min(d.y, y0), w: Math.max(d.x + d.w, x1) - Math.min(d.x, x0), h: Math.max(d.y + d.h, y1) - Math.min(d.y, y0) }
          : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
    }
    // a colour-managed picture: its screen copy is converted again only where the composite changed
    const b = this._dirty;
    if (this.colorProfile && this._displayValid && b) {
      const a = this._displayDirty;
      if (!a) this._displayDirty = { ...b };
      else {
        const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
        this._displayDirty = { x: x0, y: y0, w: Math.max(a.x + a.w, b.x + b.w) - x0, h: Math.max(a.y + a.h, b.y + b.h) - y0 };
      }
    } else { this._displayValid = false; this._displayDirty = null; }
    this.version++;
    const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(this.width, Math.ceil(r.x + r.w)), y1 = Math.min(this.height, Math.ceil(r.y + r.h));
    if (x1 > x0 && y1 > y0) {
      const ps = this.parts;
      ps.push({ ver: this.version, r: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
      // (a long stroke is many: the two oldest become one, at the later version, which covers both for any reader)
      if (ps.length > 64) {
        const a = ps[0].r, b = ps[1].r, u = Math.min(a.x, b.x), v = Math.min(a.y, b.y);
        ps.splice(0, 2, { ver: ps[1].ver, r: { x: u, y: v, w: Math.max(a.x + a.w, b.x + b.w) - u, h: Math.max(a.y + a.h, b.y + b.h) - v } });
      }
    }
  }
  private _dirty: { x: number; y: number; w: number; h: number } | null = null;
  /** Part of the screen copy of a colour-managed picture still to convert (see displayComposite). */
  private _displayDirty: { x: number; y: number; w: number; h: number } | null = null;

  setIccProfile(bytes: Uint8Array | null | undefined) {
    // kept as given: history compares the object to know whether the profile changed
    this.iccProfile = bytes ?? null;
    this.colorProfile = parseIcc(this.iccProfile);
    this._displayValid = false;
    this.version++;
    this.changedWhole();
  }

  /** Composite converted to sRGB for the screen (same canvas as composite() when the document is sRGB). */
  displayComposite(): HTMLCanvasElement {
    const comp = this.composite();
    if (!this.colorProfile) return comp;
    if (!this._display || this._display.width !== comp.width || this._display.height !== comp.height) {
      this._display = createCanvas(comp.width, comp.height);
      this._displayValid = false;
    }
    const part = this._displayDirty;
    this._displayDirty = null;
    if (!this._displayValid) {
      drawForDisplay(comp, this._display, this.colorProfile);
      this._displayValid = true;
    } else if (part) {
      // a brush changed a small part: convert just that, not the whole picture on every frame
      const src = createCanvas(part.w, part.h), out = createCanvas(part.w, part.h);
      ctx2d(src).drawImage(comp, part.x, part.y, part.w, part.h, 0, 0, part.w, part.h);
      drawForDisplay(src, out, this.colorProfile);
      const g = ctx2d(this._display);
      g.save(); g.globalCompositeOperation = 'copy';
      g.beginPath(); g.rect(part.x, part.y, part.w, part.h); g.clip();
      g.drawImage(out, part.x, part.y);
      g.restore();
    }
    return this._display;
  }

  /** The composite has to be made again as a whole (not just a brush's part of it). */
  get compositeStale(): boolean {
    return !this._compositeValid || !this._composite || this._composite.width !== this.width || this._composite.height !== this.height;
  }

  /**
   * The picture as the screen shows it while it keeps changing (a layer dragged, a gradient, a transform, a slider):
   * composited only where it is in view and at the size it is shown there (space `sp`, see render.ts), converted for
   * the screen. At 25 % that is a sixteenth of the work of the whole picture at full size, which follows once the
   * changes rest (see Viewport.render). Kept while neither the picture nor the space change.
   */
  previewComposite(sp: Space): HTMLCanvasElement {
    const key = `${this.version}|${sp.w}x${sp.h}|${sp.sx},${sp.sy},${sp.ox},${sp.oy}`;
    const p = this._preview;
    if (p && p.key === key) return p.out;
    const c = p && p.canvas.width === sp.w && p.canvas.height === sp.h ? p.canvas : createCanvas(sp.w, sp.h);
    const g = ctx2d(c);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, c.width, c.height);
    compositeDocument(this, g, null, sp);
    let out = c;
    if (this.colorProfile) {
      out = p && p.out !== p.canvas && p.out.width === c.width && p.out.height === c.height ? p.out : createCanvas(c.width, c.height);
      drawForDisplay(c, out, this.colorProfile);
    }
    this._preview = { key, canvas: c, out };
    return out;
  }
  private _preview: { key: string; canvas: HTMLCanvasElement; out: HTMLCanvasElement } | null = null;
  /**
   * True while a correction window's full-size result is still to come: the screen keeps the preview until it is there
   * (the whole picture composited at full size for the draft in between was only thrown away).
   */
  holdPreview: (() => boolean) | null = null;
  /** The screen's preview is not wanted any more (the full composite is shown): its memory goes. */
  dropPreview() {
    if (!this._preview) return;
    this._preview = null;
    dropReduced(this.root.descendants());
  }

  composite(): HTMLCanvasElement {
    if (!this._composite || this._composite.width !== this.width || this._composite.height !== this.height) {
      this._composite = createCanvas(this.width, this.height);
      this._compositeValid = false;
    }
    if (!this._compositeValid) {
      const g = ctx2d(this._composite);
      g.clearRect(0, 0, this.width, this.height);
      compositeDocument(this, g);
      this._compositeValid = true;
      this._dirty = null;
    } else if (this._dirty) {
      // only the changed part: the same drawing, clipped to it
      const r = this._dirty, g = ctx2d(this._composite);
      this._dirty = null;
      g.save();
      g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
      g.clearRect(r.x, r.y, r.w, r.h);
      compositeDocument(this, g, r);
      g.restore();
    }
    return this._composite;
  }

  /**
   * The composite for reading pixels (eyedropper, magic wand, fill, magnetic lasso). Reading the composite
   * canvas itself makes the browser move it out of GPU memory, after which every redraw of a large picture
   * uploads it again; this CPU copy is refreshed only when the picture has changed.
   */
  compositeRead(): CanvasRenderingContext2D {
    const r = this._read;
    if (r && r.ver === this.version && r.g.canvas.width === this.width && r.g.canvas.height === this.height) return r.g;
    const c = r?.g.canvas.width === this.width && r.g.canvas.height === this.height ? r.g.canvas as HTMLCanvasElement : createCanvas(this.width, this.height);
    const g = r?.g.canvas === c ? r.g : c.getContext('2d', { willReadFrequently: true })!;
    g.clearRect(0, 0, this.width, this.height);
    g.drawImage(this.composite(), 0, 0);
    this._read = { g, ver: this.version };
    return g;
  }
  private _read: { g: CanvasRenderingContext2D; ver: number } | null = null;

  /** Layer rendered into a document-sized canvas (without effects, with mask). */
  layerImageData(l: Layer): ImageData {
    // kept while the layer is unchanged (several magic wand clicks read it once); one copy for all documents
    const k = layerRead;
    if (k && k.layer === l && k.canvas === l.canvas && k.ver === l.version && k.x === l.x && k.y === l.y && k.img.width === this.width && k.img.height === this.height) return k.img;
    const img = layerPixels(l, this.width, this.height);
    layerRead = { layer: l, canvas: l.canvas, ver: l.version, x: l.x, y: l.y, img };
    return img;
  }

  /**
   * The layer's mask over the document, one value per pixel (Magic Wand, Paint Bucket), kept while the mask is unchanged
   * (one byte a pixel, a quarter of a picture's copy; it goes with the document).
   */
  maskGray(l: Layer): GrayImage {
    const m = l.mask!, k = maskRead;
    if (k && k.layer === l && k.canvas === m.canvas && k.ver === l.version && k.x === m.x && k.y === m.y && k.img.width === this.width && k.img.height === this.height) return k.img;
    const img = { width: this.width, height: this.height, gray: maskValues(m, { x: 0, y: 0, w: this.width, h: this.height }) };
    maskRead = { layer: l, canvas: m.canvas, ver: l.version, x: m.x, y: m.y, img };
    return img;
  }
}

/** Independent copy of a document including its whole history (used by Compare). */
export function cloneDoc(src: Doc, name: string): Doc {
  const d = new Doc(name, src.width, src.height);
  d.history.adopt(src.history);
  d.zoom = src.zoom; d.panX = src.panX; d.panY = src.panY; d.fitted = src.fitted; d.autoFit = src.autoFit;
  d.scaleX = src.scaleX; d.scaleY = src.scaleY;
  d.ppi = src.ppi;
  d.viewW = src.viewW; d.viewH = src.viewH;
  d.exif = src.exif;
  d.missingFonts = src.missingFonts.map(f => ({ ...f }));
  d.guides = { h: [...src.guides.h], v: [...src.guides.v] };
  d.guideColors = copyGuideColors(src.guideColors);
  d.psdGuides = src.psdGuides;
  if (src.iccProfile) d.setIccProfile(src.iccProfile);
  d.dirty = true;
  d.invalidate();
  return d;
}

/**
 * A copy of a document for a tab of its own (the tab menu's Duplicate): the picture as it is now, with its layers,
 * masks, styles, selection, guides, colour profile, resolution and shooting data (see cloneDoc), but none of its
 * History, and no file: a new document, not saved yet. The first step of its History is for the caller to make.
 */
export function duplicateDoc(src: Doc, name: string): Doc {
  const d = cloneDoc(src, name);
  d.history.forget();
  return d;
}

/**
 * The picture as a step of its History left it, in a document apart: without what was done since, and without what is
 * under way in it and may still be cancelled (the preview of a correction, a transform, a stroke, a text being typed).
 * For writing it into a file. Its groups are open or closed as they are now: that is done by hand and is no step. A text
 * with nothing typed yet, which a step of something else made meanwhile has taken in, is left out: finished so, it goes.
 */
export function docAtStep(src: Doc, step: HistoryEntry): Doc {
  const d = new Doc(src.name, src.width, src.height);
  d.history.adopt(src.history, step);
  const now = new Map(src.layers.map(l => [l.id, l.expanded]));
  const fold = (ls: Layer[], was: typeof step.snap.layers) => ls.forEach((l, i) => {
    l.expanded = now.get(was[i].id) ?? l.expanded;
    fold(l.children, was[i].children);
  });
  fold(d.root.children, step.snap.layers);
  // (not one a PSD came with, which shows the file's own pixels)
  for (const l of d.layers) if (l.text && !l.text.text.trim() && !l.text.psdPixels) d.remove(l);
  d.exif = src.exif;
  d.psdGuides = src.psdGuides;
  return d;
}

type ReadCopy<T> = { layer: Layer; canvas: HTMLCanvasElement; ver: number; x: number; y: number; img: T };
let layerRead: ReadCopy<ImageData> | null = null;
let maskRead: ReadCopy<GrayImage> | null = null;
/** A document closed: its layer copy for the magic wand (if any) must not keep the layers alive. */
export function forgetLayerRead() { layerRead = maskRead = null; }

/** A layer's pixels placed in a document-sized image (read through a CPU copy, see readPixels). */
function layerPixels(l: Layer, W: number, H: number): ImageData {
  const c = createCanvas(W, H);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(l.canvas, l.x, l.y);
  return g.getImageData(0, 0, W, H);
}
