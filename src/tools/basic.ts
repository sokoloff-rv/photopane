import { app } from '../app';
import { t } from '../i18n';
import { Tool, PEvent } from './tool';
import { Layer, LayerMask, Surface, hasEffects, newRasterLayer } from '../core/layer';
import { putMaskPiece } from '../core/maskpixels';
import { fillHole, softParts, type Hole } from '../core/softcut';
import type { Doc } from '../core/document';
import { Selection } from '../core/selection';
import { createCanvas, ctx2d, cloneCanvas, alphaBounds, readPixels } from '../core/util';
import { css, RGB } from '../core/color';
import { floodMask, coverageToImageData, GrayImage } from '../core/fill';
import { previews } from '../core/render';
import { numberField, checkbox, segmented, select, sep } from '../ui/controls';
import { applyBuffer, compositeStroke, sampleColor } from './paint';
import { snap45 } from './select';
import { arrowBadgeCursor } from '../ui/icons';
import { eyedropper } from '../ui/cursors';
import { snapScene, shownBounds, snapBox, showHints, clearSmart, snapEnabled, Scene } from '../core/snap';
import { layerBounds } from '../core/ops';
import { copiesForOtherDoc, placeCopies } from '../core/layerdoc';
import { dragLayersToTabs, stopLayerDrag, TabDragSource } from './layerdrag';
import { withLinked } from '../core/links';
import { iconButton } from '../ui/controls';
import { Rect, rectIntersect } from '../core/util';
import { canvasBounds, edgesOf, groupReveal, pixelBounds, pixelsChanged, shownNear } from '../core/edges';

/* ---------------- Move ---------------- */
interface MoveOpts { autoSelect: boolean }

/** All surfaces that move with a layer (content + masks, recursively for groups). */
function movable(l: Layer): { s: { x: number; y: number }; x: number; y: number }[] {
  const out: { s: { x: number; y: number }; x: number; y: number }[] = [];
  const add = (n: Layer) => {
    if (!n.isGroup) out.push({ s: n.content, x: n.content.x, y: n.content.y });
    if (n.text) {
      const tx = n.text;
      out.push({ s: { get x() { return tx.ax; }, set x(v: number) { tx.ax = v; }, get y() { return tx.ay; }, set y(v: number) { tx.ay = v; } }, x: tx.ax, y: tx.ay });
      // (an imported PSD text's frame, which clicking with the Type tool finds it by)
      if (tx.psdFrame) out.push({ s: tx.psdFrame, x: tx.psdFrame.x, y: tx.psdFrame.y });
    }
    if (n.mask) out.push({ s: n.mask, x: n.mask.x, y: n.mask.y });
    n.children.forEach(add);
  };
  add(l);
  return out;
}

/** A layer and everything in it changed (a move): cached effects and thumbnails are made again. */
function touchAll(l: Layer) { l.touch(); l.children.forEach(touchAll); }

/** A layer's lifted piece. `back`: the layer's pixels there before it was lifted (null for an Alt copy, which cuts nothing). */
type Float = {
  canvas: HTMLCanvasElement; x: number; y: number; layer: Layer; back: HTMLCanvasElement | null; put: Put | null;
  /** the layer's marks of change from before it was lifted (see Surface.marks) */
  marks: Set<number> | null;
  /** the hole it was cut from by a soft selection, wherever it has been moved to since */
  hole?: Hole;
  /** the box around the piece's pixels (in it), once asked for (see previewBounds) */
  opaque?: Rect | null;
};
/**
 * A piece a move put down: what it covers (`under`), and the layer as the move left it (its version and canvas).
 * `onMask`: a piece of the layer's mask (put down by putMaskPiece, within the selection's piece `mask`). `hole`: see
 * Float. `look`: the layer there as the move left it, reduced (see liesThere).
 */
type Put = {
  layerId: number; canvas: HTMLCanvasElement; x: number; y: number; under: HTMLCanvasElement; mask: HTMLCanvasElement; onMask?: boolean;
  hole?: Hole; look: Uint8ClampedArray;
};
/** What a move keeps with its History step: the pieces it put down, still floating, and the selection it left. */
type FloatSnap = { puts: Put[]; sel: Selection };
/**
 * The selected part of the mask edited, lifted (a selection moved while a layer's mask is edited): its values cut to
 * the selection (`piece`), the selection's piece (`cut`), where it was taken from, the mask there before (`back`) and
 * the whole mask without the piece (`base`, what it is shown over while dragged); `shown`: where it was last shown.
 */
type MaskFloat = {
  layer: Layer; m: LayerMask; piece: HTMLCanvasElement; cut: HTMLCanvasElement; x: number; y: number;
  back: HTMLCanvasElement; base: HTMLCanvasElement; shown: Rect | null; hole?: Hole; marks: Set<number> | null;
};

/** The hole selection sel leaves where its piece p is cut out; undefined with hard edges all round. */
function holeOf(sel: Selection, p: { mask: HTMLCanvasElement; x: number; y: number }): Hole | undefined {
  return sel.soft ? { cut: p.mask, x: p.x, y: p.y, soft: softParts(p.mask, p.x, p.y) } : undefined;
}

/**
 * While a mask's soft piece is dragged (it is shown in the mask itself, at full size): the most pixels of it lying over
 * the hole it left for the hole to be filled on every step. Past that it is filled once the piece is let go.
 */
const MASK_FILL = 2e6;

/** Part w × h at (x, y) of a layer's canvas, reduced to 256 pixels at most. */
function reducedLook(src: HTMLCanvasElement, x: number, y: number, w: number, h: number): Uint8ClampedArray {
  const k = Math.min(1, 256 / Math.max(w, h)), sw = Math.max(1, Math.round(w * k)), sh = Math.max(1, Math.round(h * k));
  const c = createCanvas(sw, sh), g = ctx2d(c);
  g.imageSmoothingQuality = 'low';
  g.drawImage(src, x, y, w, h, 0, 0, sw, sh);
  return readPixels(c, 0, 0, sw, sh).data;
}

/**
 * The surface (a layer's pixels or its mask) still is as the move left it there: the piece over what it covered (an
 * edit since would be lost). Compared at a reduced size: reading a large piece back whole took a good part of a second
 * on a laptop, and a step's pieces only go with that step, so what is checked is that nothing has been drawn over them
 * since. (Not with the piece laid over what it covered once more: WebKit on Linux rounds that otherwise, by up to 15
 * levels where it is nearly transparent. The piece was not known again, and moved on it left a second hole.)
 */
function liesThere(s: Surface, u: Put): boolean {
  const w = u.canvas.width, h = u.canvas.height, lx = u.x - s.x, ly = u.y - s.y;
  if (lx < 0 || ly < 0 || lx + w > s.canvas.width || ly + h > s.canvas.height) return false;
  const a = u.look, b = reducedLook(s.canvas, lx, ly, w, h);
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 3) return false;
  return true;
}

/** The same selection piece (as History rebuilds a selection, it may be another object). */
function sameMask(a: HTMLCanvasElement, b: HTMLCanvasElement): boolean {
  if (a === b) return true;
  if (a.width !== b.width || a.height !== b.height) return false;
  const x = readPixels(a, 0, 0, a.width, a.height).data, y = readPixels(b, 0, 0, b.width, b.height).data;
  for (let i = 3; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) > 1) return false;
  return true;
}

/**
 * The piece the move of the current History step put down on this surface (a layer's pixels, or its mask: `onMask`)
 * where the selection's piece p is now, while the surface is as that move left it there: moved again, it is lifted
 * off what it covered.
 */
function lastPut(d: Doc, sel: Selection, p: { mask: HTMLCanvasElement; x: number; y: number }, layerId: number, s: Surface, onMask: boolean): Put | null {
  const fl = d.history.entries[d.history.index]?.snap.float as FloatSnap | undefined;
  return fl?.puts.find(u => u.layerId === layerId && !!u.onMask === onMask && u.x === p.x && u.y === p.y
    && u.canvas.width === p.mask.width && u.canvas.height === p.mask.height
    && (fl.sel === sel || sameMask(u.mask, p.mask)) && liesThere(s, u)) ?? null;
}

/** The layer, or a group it is in, has effects: what it shows is composited again whole (they reach past a change). */
function inEffects(l: Layer): boolean {
  for (let x: Layer | null = l; x; x = x.parent) if (hasEffects(x.effects)) return true;
  return false;
}

function unionRect(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Whether document point (x, y) falls inside rectangle `r`. */
function inRect(r: Rect | null | undefined, x: number, y: number): boolean {
  return !!r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
}

/** What is seen of a layer's box from outside the groups it is in and the layer it is clipped to; null: nothing. */
type Seen = (r: Rect) => Rect | null;

/** What must show for layer l to: its pixels, and its mask when it is on. */
const surfacesOf = (l: Layer): Surface[] => (l.mask?.enabled ? [l.content, l.mask] : [l.content]);

/**
 * Topmost visible leaf layer whose visible bounding box covers document point (x, y), respecting masks, group masks,
 * clipping masks and opacity. Uses the same cached bounding boxes as Show Layer Edges so transparent holes or gaps
 * between text glyphs do not drop the layer under the pointer. A group's mask cuts each layer in it by itself, as it
 * does the objects things stick to (see visibleBoxes): one it hides is not taken, though it shows others around it.
 * `near`: only a layer with something to see within so many document pixels of the point (where the layer it is clipped
 * to shows too); a type layer, or one with a change not made a step yet, counts by its box all the same.
 */
function pickIn(children: readonly Layer[], x: number, y: number, d: Doc, seen: Seen, near: number | null): Layer | null {
  // (zoomed out, one pixel of the picture for about one of the screen's is enough: see shownNear)
  const every = Math.max(1, Math.floor(1 / d.zoom));
  /** Within group g: cut by its mask first, then as g itself is. */
  const within = (g: Layer, out: Seen): Seen => r => {
    const rev = groupReveal(g, r, d, 'normal', true), vis = rev === undefined ? r : rev && rectIntersect(r, rev);
    return vis && out(vis);
  };
  const pick = (l: Layer, out: Seen, base?: Layer): Layer | null => {
    if (!l.visible || l.opacity <= 0) return null;
    if (l.isGroup) return pickIn(l.children, x, y, d, within(l, out), near);
    if (l.fillOpacity <= 0 && !hasEffects(l.effects)) return null;
    // (before its box, which may have to be read from the canvas: this is asked of memory)
    if (near !== null && l.kind !== 'text' && shownNear([...surfacesOf(l), ...(base?.kind === 'raster' ? surfacesOf(base) : [])], x, y, near, d, every) === false) return null;
    // (its own box first: the masks are read only for a layer that lies there)
    const b = pixelBounds(l, d);
    return b && inRect(b, x, y) && inRect(out(b), x, y) ? l : null;
  };
  for (let i = children.length - 1; i >= 0; i--) {
    // a layer with those clipped to it (the first one has nothing to be clipped to)
    let j = i;
    while (j > 0 && children[j].clipped) j--;
    const base = children[j], hit = pick(base, seen);
    // (a transparent fill hides what is clipped to the layer, though its effects show)
    if (hit && i > j && (base.isGroup || base.fillOpacity > 0)) {
      const frame = edgesOf(base, d), inner = base.isGroup ? within(base, seen) : seen;
      const over: Seen = r => { const v = frame && rectIntersect(r, frame); return v && inner(v); };
      for (let k = i; k > j; k--) { const c = pick(children[k], over, base); if (c) return c; }
    }
    if (hit) return hit;
    i = j;
  }
  return null;
}

/** How near the pointer something of a layer must be seen for Auto-Select to take it before those under it (screen pixels). */
const NEAR = 22;

/**
 * The layer Auto-Select takes at document point (x, y): the topmost one seen near it (a photo seen between the stripes
 * of a layer above it, not the stripes), or where nothing is, the topmost one whose box is there (a frame on
 * transparency is taken by its empty middle).
 */
export function pickLayerAt(x: number, y: number, d: Doc = app.doc!): Layer | null {
  if (!d || x < 0 || y < 0 || x >= d.width || y >= d.height) return null;
  const all = d.root.children, whole: Seen = r => r;
  return pickIn(all, x, y, d, whole, NEAR / d.zoom) ?? pickIn(all, x, y, d, whole, null);
}

/** Delay (ms) before the first hover boundary appears so sweeping across the canvas does not flicker. */
const HOVER_DELAY = 180;
/** Grace period (ms) over empty space before resetting the first-boundary delay. */
const HOVER_GRACE = 250;
/** Is layer l one of these, or inside one of them (a group)? */
const amongOrInside = (l: Layer, of: Layer[]) => { for (let p: Layer | null = l; p; p = p.parent) if (of.includes(p)) return true; return false; };
/** Where document d lies in the view, and the History step it is at. */
const viewOf = (d: Doc) => `${d.id} ${d.zoom} ${d.panX} ${d.panY} ${d.history.index} ${d.history.made}`;

export class MoveTool extends Tool<MoveOpts> implements TabDragSource {
  readonly id = 'move';
  readonly iconName = 'move';
  readonly key = 'V';
  // an arrow with the move badge, not the plain pointer: shows that dragging moves the layer
  cursor = arrowBadgeCursor('move');
  private start: { x: number; y: number } | null = null;
  private items: ReturnType<typeof movable> = [];
  /** the selected pixels lifted, one piece for each layer they are moved on */
  private floats: Float[] = [];
  /** the selection they were lifted with */
  private fsel: Selection | null = null;
  /** where the pieces were last shown (the area composited again on the next step of the drag) */
  private shown: Rect | null = null;
  /** the selected part of the mask edited, lifted (the layer's pixels stay) */
  private mfloat: MaskFloat | null = null;

  private moved = false;
  /** the layers being moved: all those selected in the Layers panel (the active one among them) */
  private layers: Layer[] = [];
  /** the box around what is moved, as it lay when the drag began: it is what sticks (View → Snap) */
  private startBounds: Rect | null = null;
  /** what it sticks to: the canvas, the guides and what the layers that stay show */
  private scene: Scene | null = null;
  /** the drag's last pointer event: Ctrl or Shift pressed or let go applies to it at once (see keyChanged) */
  private last: PEvent | null = null;
  /** the layer currently under the pointer on the canvas (highlighted before dragging when Auto-Select is active) */
  private hoverLayer: Layer | null = null;
  /** whether the first hover boundary has appeared after the initial pause */
  private hoverShown = false;
  private hoverTimer = 0;
  private graceTimer = 0;
  /** the view it was looked for in (the document, its zoom, place and step), '' while none is looked for (see viewChanged) */
  private hoverView = '';

  constructor() { super({ autoSelect: true }); }

  /**
   * With a selection a drag moves only the selected piece: of the layers it would take (see down), or of the mask edited.
   * A type layer moves whole all the same. With no selection and no Auto-Select, it is the layer chosen in the panel that
   * moves, wherever the pointer is.
   */
  get hintKey() {
    const d = app.doc;
    if (d?.selection) {
      const hasPixels = (l: Layer): boolean => (l.isGroup ? l.children.some(hasPixels) : l.kind !== 'text');
      const sel = app.layersPanel.selected(), hit = this.hoverLayer;
      if (hit && !amongOrInside(hit, sel) ? hasPixels(hit) : d.maskEdited || sel.some(hasPixels)) return 'hint.move.piece';
    }
    return this.o.autoSelect ? 'hint.move' : 'hint.move.selected';
  }

  private clearHover() {
    clearTimeout(this.hoverTimer); this.hoverTimer = 0;
    clearTimeout(this.graceTimer); this.graceTimer = 0;
    // (with a selection the hint goes by the layer under the pointer, here and in hover)
    if (this.hoverLayer) app.update('status');
    this.hoverLayer = null;
    this.hoverShown = false;
    this.hoverView = '';
  }

  hoverLeave() { this.clearHover(); }

  /**
   * Scrolled or zoomed under a still pointer, or a step undone or redone, the picture has another layer there: that one
   * is what a drag would move.
   */
  viewChanged() {
    const d = app.doc, v = app.viewport;
    if (!d || !this.hoverView || this.hoverView === viewOf(d) || !v.pointer.inside) return;
    this.hover({ ...v.toDoc(v.pointer.sx, v.pointer.sy), ctrl: v.ctrlHeld });
  }

  hover(e: Pick<PEvent, 'x' | 'y' | 'ctrl'>) {
    const d = app.doc;
    if (!d || this.start || !(this.o.autoSelect || e.ctrl) || app.viewport.overGuideOrRuler()) {
      this.clearHover();
      return;
    }
    const hit = pickLayerAt(e.x, e.y, d);
    if (hit !== this.hoverLayer) app.update('status');
    this.hoverLayer = hit;
    this.hoverView = viewOf(d);
    if (!hit) {
      clearTimeout(this.hoverTimer); this.hoverTimer = 0;
      if (this.hoverShown && !this.graceTimer) {
        this.graceTimer = window.setTimeout(() => { this.graceTimer = 0; this.hoverShown = false; }, HOVER_GRACE);
      }
      return;
    }
    clearTimeout(this.graceTimer); this.graceTimer = 0;
    // Once the first boundary is visible (or Ctrl explicitly peeks while Auto-Select is off), follow immediately.
    if (this.hoverShown || (!this.o.autoSelect && e.ctrl)) {
      this.hoverShown = true;
      return;
    }
    clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      this.hoverTimer = 0;
      if (!this.start && this.hoverLayer && app.viewport.pointer.inside) {
        this.hoverShown = true;
        app.update('overlay');
      }
    }, HOVER_DELAY);
  }

  /**
   * The layer(s) whose boundary is highlighted on canvas hover before dragging: what a drag at the pointer will move.
   * Always null while a drag is under way so the user can align the layer cleanly without the frame in the way.
   */
  hoverLayers(d: Doc): Layer[] | null {
    const v = app.viewport;
    if (!this.hoverShown || this.start || app.doc !== d || !v.pointer.inside || app.colorPick || v.isPanTool() || v.draggingGuide || v.isLocked || v.overGuideOrRuler()) return null;
    if (!(this.o.autoSelect || v.ctrlHeld)) return null;
    const hit = this.hoverLayer;
    if (!hit || d.find(hit.id) !== hit || !hit.effectiveVisible) return null;
    const sel = app.layersPanel.selected();
    const inSel = amongOrInside(hit, sel);
    const base = inSel ? (sel.length ? sel : [hit]) : [hit];
    return d.selection ? base : withLinked(base, d.layers);
  }

  /** Refresh canvas hover under a stationary pointer when Ctrl toggles Auto-Select while the option is off. */
  private refreshHover(ctrl: boolean) {
    const d = app.doc, v = app.viewport;
    if (this.start || this.o.autoSelect || !d || !v.pointer.inside) return;
    if (!ctrl || app.colorPick || v.isPanTool() || v.draggingGuide || v.isLocked || v.overGuideOrRuler()) {
      const was = this.hoverShown && !!this.hoverLayer;
      this.clearHover();
      if (was) app.update('overlay');
      return;
    }
    const p = v.toDoc(v.pointer.sx, v.pointer.sy);
    const next = pickLayerAt(p.x, p.y, d);
    const changed = next !== this.hoverLayer || !this.hoverShown;
    this.hoverLayer = next;
    this.hoverView = viewOf(d);
    this.hoverShown = !!next;
    if (changed) app.update('overlay');
  }

  down(e: PEvent) {
    const d = app.doc!;
    const hadHover = this.hoverShown && !!this.hoverLayer;
    this.clearHover();
    // a move left unfinished (its release never came) is finished first: a new one took its lifted pixels' place
    if (this.start) this.up();
    // (not for an arrow key, which has no place: it picked the layer in the corner)
    if ((this.o.autoSelect || e.ctrl) && e.button >= 0) {
      const hit = pickLayerAt(e.x, e.y, d);
      // grabbing one of the layers selected in the panel moves them all
      // (another layer taken: its pixels move, as after a click on its row, not its mask, though another layer's mask
      // was the one edited)
      if (hit && hit.id !== d.activeId && !amongOrInside(hit, app.layersPanel.selected())) { d.setActive(hit); d.editMask = false; app.layersPanel.clearMulti(); d.history.selectionChanged(); app.update('layers'); }
    }
    const l = d.active;
    if (!l) { if (hadHover) app.update('overlay'); return; }
    this.start = { x: e.x, y: e.y };
    this.moved = false;
    (this as any)._d = null;
    // the layers selected in the panel (a group stands for its layers): with a selection, its pixels move on each of
    // them; a type layer among them moves whole (its pixels are drawn from the text)
    const chosen: Layer[] = [];
    const addLayer = (x: Layer) => { if (x.isGroup) x.children.forEach(addLayer); else if (!chosen.includes(x)) chosen.push(x); };
    const panelSel = app.layersPanel.selected();
    (panelSel.length ? panelSel : [l]).forEach(addLayer);
    const rasters = chosen.filter(x => x.kind !== 'text');
    const mask = d.maskEdited;
    if (d.selection && mask) {
      // the mask edited (a group's too): its selected part moves, the layer's pixels stay
      const sel = d.selection, p = sel.piece(), put = lastPut(d, sel, p, l.id, mask, true);
      this.liftMask(l, mask, p, e.alt, put);
      const f = this.mfloat!;
      if (!e.alt) f.hole = put ? put.hole : holeOf(sel, p);
      this.fsel = sel;
      this.items = [];
      this.layers = [l];
      this.startBounds = { x: p.x, y: p.y, w: p.mask.width, h: p.mask.height };
    } else if (d.selection && rasters.length) {
      // move selected pixels: lift them into floating pieces (with what an earlier move took past the document's
      // edge: the selection keeps that part, so it comes back whole)
      const sel = d.selection;
      const p = sel.piece();
      const b = { x: p.x, y: p.y, w: p.mask.width, h: p.mask.height };
      // The pieces the move of this History step put down still float: moved again with the
      // selection it left (after an undo or redo too), each is lifted off what it covered, which shows again, so a
      // piece moved several times leaves one hole, where it was first taken from, not one at every place it lay.
      // (Only while its layer is as that move left it there.)
      this.floats = rasters.map(x => this.lift(x, p.mask, b, e.alt, lastPut(d, sel, p, x.id, x.content, false)));
      // (with a soft selection, the hole goes with the piece from move to move; a copy leaves none)
      let hole: Hole | undefined;
      for (const f of this.floats) f.hole = f.put ? f.put.hole : f.back ? hole ??= holeOf(sel, p) : undefined;
      this.fsel = sel;
      this.shown = null;
      const texts = chosen.filter(x => x.kind === 'text');
      this.items = texts.flatMap(movable);
      this.layers = [...rasters, ...texts];
      // what snaps: the pieces' opaque part, or for a large piece (whose pixels it took long to read back) the
      // selection's own bounds
      let sb: Rect | null = null;
      for (const f of this.floats) {
        const ab = b.w * b.h <= 4e6 ? alphaBounds(f.canvas) : { x: 0, y: 0, w: b.w, h: b.h };
        if (ab) sb = unionRect(sb, { x: b.x + ab.x, y: b.y + ab.y, w: ab.w, h: ab.h });
      }
      const tb = texts.length && e.button >= 0 && snapEnabled() ? shownBounds(texts) : null;
      if (tb) sb = unionRect(sb, tb);
      this.startBounds = sb;
    } else {
      // every layer selected in the panel moves together (Ctrl/Shift+click there), and so do the layers linked with
      // them (a selected group stands for its layers, the active one among them); selected pixels, above, move on the
      // selected layers only
      const sel = app.layersPanel.selected();
      this.layers = withLinked(sel.length ? sel : [l], d.layers);
      this.items = this.layers.flatMap(movable);
      this.startBounds = null;
    }
    // What sticks is what the eye sees move: the box around what the moved layers show (a photo clipped to a frame
    // counts by the frame, not by its own hidden edges), over the boxes of what the other layers show. (Not for an
    // arrow key, which moves by exact steps.)
    this.scene = null;
    this.last = null;
    if (e.button >= 0 && snapEnabled()) {
      const s = snapScene(new Set(this.layers), d);
      if (!this.floats.length && !this.mfloat) this.startBounds = s.moved;
      if (this.startBounds) this.scene = s.scene;
    } else this.startBounds = null;
    // dragged onto another document's tab, the layers are copied there (layerdrag.ts); a piece of a mask is not a
    // layer: it stays in this document, and no tab takes it
    if (e.button === 0 && !this.mfloat) dragLayersToTabs(d, this);
    // hide any hover boundary immediately when the drag starts
    if (hadHover) app.update('overlay');
  }

  /**
   * For a drag that left for another document (layerdrag.ts): the dragged layers copied as they were before the
   * drag, or the lifted pixels of each layer as a new layer, in their order; the move here is undone.
   */
  takeCopies(): { layers: Layer[]; label: string } | null {
    if (!this.start || this.mfloat) return null;
    const d = app.doc!;
    const out: { src: Layer; copy: Layer }[] = this.floats.map(f => {
      const n = newRasterLayer(f.layer.name, f.canvas.width, f.canvas.height, f.x, f.y);
      n.content.ctx.drawImage(f.canvas, 0, 0);
      // (under the layer's name, with its colour label)
      n.color = f.layer.color;
      return { src: f.layer, copy: n };
    });
    const pieces = out.length;
    const whole = this.wholeLayers();
    this.cancel();
    // (in their order; layers linked with each other stay linked there, in a link group of their own; a clipped layer
    // stays clipped only when the layer its clipping rests on comes along: copiesForOtherDoc)
    const layers = copiesForOtherDoc(d, whole, out);
    return layers.length ? { layers, label: pieces ? 'h.paste' : 'cmd.duplicate' } : null;
  }

  /**
   * The copies (of layers of `from`) into the current document, above its active layer: centred, or at the same place
   * (Shift); one step. See placeCopies in layerdoc.ts.
   */
  placeCopies(copies: Layer[], samePlace: boolean, label: string, from: Doc) {
    const d = app.doc;
    if (!d) return;
    placeCopies(d, copies, samePlace, from);
    // (several: all of them selected, to be moved on together)
    if (copies.length > 1) app.layersPanel.setSelected(d, copies); else app.layersPanel.clearMulti();
    app.commit(label);
  }

  move(e: PEvent) {
    if (!this.start) return;
    this.last = e;
    let dx = Math.round(e.x - this.start.x), dy = Math.round(e.y - this.start.y);
    if (e.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
    clearSmart();
    // (Ctrl held: moved freely for the moment)
    if (this.startBounds && this.scene && !e.ctrl) {
      const b = this.startBounds;
      // with Shift the move is held to one direction: it sticks along it only
      const fx = !(e.shift && dx === 0), fy = !(e.shift && dy === 0);
      const s = snapBox({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }, this.scene, { x: fx, y: fy, whole: true });
      // (a layer lies on whole pixels: a line half a pixel off, as the middle of an odd width is, is met as nearly as they allow)
      dx += Math.round(s.dx); dy += Math.round(s.dy);
      showHints({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }, this.scene, { whole: true, x: fx ? undefined : [], y: fy ? undefined : [] });
    }
    if (dx || dy) this.moved = true;
    this.apply(dx, dy);
  }

  /** Ctrl or Shift pressed or let go during a drag: the move is worked out again where the pointer is, at once. */
  private keyChanged(e: KeyboardEvent) {
    if (!this.start || !this.last || e.repeat || !['Shift', 'Control', 'Meta'].includes(e.key)) return;
    this.move({ ...this.last, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
    app.update('overlay');
  }

  keyup(e: KeyboardEvent) {
    this.keyChanged(e);
    if (!this.start && (e.key === 'Control' || e.key === 'Meta')) this.refreshHover(e.ctrlKey || e.metaKey);
  }

  private apply(dx: number, dy: number) {
    if (this.mfloat) { this.showMask(dx, dy); return; }
    for (const f of this.floats) {
      const l = f.layer;
      previews.set(l.id, g => {
        g.drawImage(l.canvas, l.x, l.y);
        fillHole(g, f.hole, l.content, f.canvas, false, f.x + dx, f.y + dy);
        // (drawn at the size of the screen, see below: smoothly, as its edge was worked out)
        if (f.hole) g.imageSmoothingQuality = 'high';
        g.drawImage(f.canvas, f.x + dx, f.y + dy);
        g.imageSmoothingQuality = 'low';
      });
    }
    if (this.floats.length) {
      app.selOffset = { x: dx, y: dy }; (this as any)._d = { dx, dy };
      // Only where the pieces were and where they are now is composited and drawn again, as under a brush: the
      // whole picture on every mouse move made the drag lag on a large one. (All of it with a layer moved whole
      // alongside, or effects, which reach past the pieces; and with a soft piece, whose hole is filled at the size of
      // the screen then, see Viewport.livePicture: at full size a step took half a second on a large one.)
      const f0 = this.floats[0];
      const now = { x: f0.x + dx, y: f0.y + dy, w: f0.canvas.width, h: f0.canvas.height };
      const was = this.shown ?? { x: f0.x, y: f0.y, w: now.w, h: now.h };
      this.shown = now;
      if (!this.items.length && !this.floats.some(f => f.hole || inEffects(f.layer))) { app.paintDirty(unionRect(was, now)); return; }
    }
    if (this.items.length) {
      for (const it of this.items) { it.s.x = it.x + dx; it.s.y = it.y + dy; }
      // (every layer in a moved group too: its effects and thumbnail are cached by its own version)
      for (const l of this.wholeLayers()) touchAll(l);
    }
    app.update('canvas');
  }

  /**
   * Where layer l shows while its lifted pixels are dragged (View → Show Layer Edges): `own`, the box around its pixels
   * as they are, with the piece where it is now; undefined for a layer whose pixels are not lifted.
   */
  previewBounds(l: Layer, own: Rect | null): Rect | null | undefined {
    const f = this.start ? this.floats.find(x => x.layer === l) : undefined;
    if (!f) return undefined;
    // (a large piece, whose pixels take long to read back, by its own bounds, as for snapping in down())
    const c = f.canvas;
    if (f.opaque === undefined) f.opaque = c.width * c.height <= 4e6 ? canvasBounds(c) : { x: 0, y: 0, w: c.width, h: c.height };
    const { dx, dy } = (this as any)._d || { dx: 0, dy: 0 };
    const p = f.opaque;
    return p ? unionRect(own, { x: f.x + dx + p.x, y: f.y + dy + p.y, w: p.w, h: p.h }) : own;
  }

  /** The layers moved whole (not by a lifted piece). */
  private wholeLayers() { return this.mfloat ? [] : this.layers.filter(l => !this.floats.some(f => f.layer === l)); }

  /**
   * The selected part of a mask lifted (as lift() does a layer's): what it leaves hides the layer, as after Delete;
   * `copy` (Alt) leaves the mask as it is; `put`: the piece the last move put down there, lifted off what it covered.
   */
  private liftMask(l: Layer, m: LayerMask, p: { mask: HTMLCanvasElement; x: number; y: number }, copy: boolean, put: Put | null) {
    const b = { x: p.x, y: p.y, w: p.mask.width, h: p.mask.height };
    // (a mask that shows the layer beyond its own area is given that area where the piece is taken from)
    if (m.fill === 255) m.ensureCovers(b);
    const g = m.ctx, x = b.x - m.x, y = b.y - m.y, marks = m.marks();
    const back = createCanvas(b.w, b.h);
    ctx2d(back).drawImage(m.canvas, -x, -y);
    let piece: HTMLCanvasElement;
    if (put && !copy) piece = put.canvas;
    else {
      piece = createCanvas(b.w, b.h);
      const pg = ctx2d(piece);
      pg.drawImage(back, 0, 0);
      pg.globalCompositeOperation = 'destination-in';
      pg.drawImage(p.mask, 0, 0);
    }
    if (!copy) {
      if (put) {
        g.save();
        g.beginPath(); g.rect(x, y, b.w, b.h); g.clip();
        g.globalCompositeOperation = 'copy';
        g.drawImage(put.under, x, y);
        g.restore();
      } else {
        g.globalCompositeOperation = 'destination-out';
        g.drawImage(p.mask, x, y);
        g.globalCompositeOperation = 'source-over';
      }
      m.markDirtyDoc(b);
    }
    this.mfloat = { layer: l, m, piece, cut: p.mask, x: b.x, y: b.y, back, base: cloneCanvas(m.canvas), shown: null, marks };
  }

  /** The mask without the lifted piece in r (document coordinates), as it was when the piece was lifted. */
  private maskBase(f: MaskFloat, r: Rect) {
    const g = f.m.ctx;
    g.save();
    g.beginPath(); g.rect(r.x - f.m.x, r.y - f.m.y, r.w, r.h); g.clip();
    g.globalCompositeOperation = 'copy';
    g.drawImage(f.base, 0, 0);
    g.restore();
  }

  /** While dragged, the mask's piece shown in the mask itself, moved by (dx, dy): the area it left and the one it is in redrawn. */
  private showMask(dx: number, dy: number) {
    const f = this.mfloat!, w = f.piece.width, h = f.piece.height;
    const now = { x: f.x + dx, y: f.y + dy, w, h };
    const was = f.shown ?? { x: f.x, y: f.y, w, h };
    this.maskBase(f, was);
    if (f.hole && Math.max(0, w - Math.abs(now.x - f.hole.x)) * Math.max(0, h - Math.abs(now.y - f.hole.y)) <= MASK_FILL) fillHole(f.m.ctx, f.hole, { canvas: f.base, x: f.m.x, y: f.m.y }, f.piece, true, now.x, now.y, f.m);
    putMaskPiece(f.m.ctx, f.piece, f.cut, now.x - f.m.x, now.y - f.m.y);
    f.shown = now;
    app.selOffset = { x: dx, y: dy }; (this as any)._d = { dx, dy };
    f.layer.touch();
    if (inEffects(f.layer)) app.update('canvas'); else app.paintDirty(unionRect(was, now));
  }

  /** The mask's piece put down where it was dragged, as one History step (a click without a move puts it back). */
  private dropMask(d: Doc) {
    const f = this.mfloat!, m = f.m, w = f.piece.width, h = f.piece.height;
    const { dx, dy } = (this as any)._d || { dx: 0, dy: 0 };
    this.mfloat = null; (this as any)._d = null;
    app.selOffset = { x: 0, y: 0 };
    if (f.shown) this.maskBase(f, f.shown);
    if (!dx && !dy) {
      // a click without a move: the mask as it was, exactly, and no step in History
      this.putMaskBack(f);
      this.fsel = null;
      return;
    }
    const nx = f.x + dx, ny = f.y + dy;
    m.ensureCovers({ x: nx, y: ny, w, h });
    // (what the piece covers, kept: moved on, the piece is lifted off it again)
    const under = createCanvas(w, h);
    ctx2d(under).drawImage(m.canvas, m.x - nx, m.y - ny);
    fillHole(m.ctx, f.hole, { canvas: under, x: nx, y: ny }, f.piece, true, nx, ny, m);
    putMaskPiece(m.ctx, f.piece, f.cut, nx - m.x, ny - m.y);
    m.markDirtyDoc({ x: nx, y: ny, w, h });
    m.markDirtyDoc({ x: f.x, y: f.y, w, h });
    f.layer.touch();
    d.selection = this.fsel!.translate(dx, dy);
    this.fsel = null;
    app.commit('h.move');
    // the piece put down floats on with this step (see lastPut)
    const entry = d.history.entries[d.history.index];
    if (entry && d.selection) {
      const put: Put = { layerId: f.layer.id, canvas: f.piece, x: nx, y: ny, under, mask: d.selection.piece().mask, onMask: true, hole: f.hole, look: reducedLook(m.canvas, nx - m.x, ny - m.y, w, h) };
      entry.snap.float = { puts: [put], sel: d.selection } satisfies FloatSnap;
    }
  }

  /** The mask's lifted piece back in its place, the mask exactly as before the move began. */
  private putMaskBack(f: MaskFloat) {
    const g = f.m.ctx, x = f.x - f.m.x, y = f.y - f.m.y;
    g.save();
    g.beginPath(); g.rect(x, y, f.back.width, f.back.height); g.clip();
    g.globalCompositeOperation = 'copy';
    g.drawImage(f.back, x, y);
    g.restore();
    if (!f.m.unchanged(f.marks)) f.m.markDirtyDoc({ x: f.x, y: f.y, w: f.back.width, h: f.back.height });
    f.layer.touch();
  }

  /**
   * One layer's selected pixels lifted into a floating piece. `put`: the piece the last move put down there, lifted
   * off again, so that what it covered shows again (instead of a second hole).
   */
  private lift(l: Layer, mask: HTMLCanvasElement, b: Rect, copy: boolean, put: Put | null): Float {
    const lg = l.content.ctx, marks = l.content.marks();
    if (put && !copy) {
      const back = createCanvas(b.w, b.h);
      ctx2d(back).drawImage(l.canvas, l.x - b.x, l.y - b.y);
      lg.save();
      lg.beginPath(); lg.rect(b.x - l.x, b.y - l.y, b.w, b.h); lg.clip();
      lg.globalCompositeOperation = 'copy';
      lg.drawImage(put.under, b.x - l.x, b.y - l.y);
      lg.restore();
      l.content.markDirtyDoc(b);
      // (its pixels changed, within b: what is kept by its version, as the box around them, is made again)
      pixelsChanged(l.content, b);
      l.touch();
      return { canvas: put.canvas, x: b.x, y: b.y, layer: l, back, put, marks };
    }
    const fc = createCanvas(b.w, b.h);
    const g = ctx2d(fc);
    g.drawImage(l.canvas, l.x - b.x, l.y - b.y);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(mask, 0, 0);
    let back: HTMLCanvasElement | null = null;
    // (Alt+drag duplicates the selection's contents: the layer stays intact)
    if (!copy) {
      // (kept to be put back exactly: a soft edge cut and drawn back over itself loses some of its opacity)
      back = createCanvas(b.w, b.h);
      ctx2d(back).drawImage(l.canvas, l.x - b.x, l.y - b.y);
      lg.globalCompositeOperation = 'destination-out';
      lg.drawImage(mask, b.x - l.x, b.y - l.y);
      lg.globalCompositeOperation = 'source-over';
      l.content.markDirtyDoc(b);
      pixelsChanged(l.content, b);
      l.touch();
    }
    return { canvas: fc, x: b.x, y: b.y, layer: l, back, put: null, marks };
  }

  up() {
    if (!this.start) return;
    this.start = null;
    clearSmart();
    const d = app.doc!;
    if (this.mfloat) this.dropMask(d);
    else if (this.floats.length) {
      const { dx, dy } = (this as any)._d || { dx: 0, dy: 0 };
      for (const f of this.floats) previews.delete(f.layer.id);
      app.selOffset = { x: 0, y: 0 };
      if (!dx && !dy) {
        // a click without a move: the layers as they were, exactly, and no step in History
        // (what floated floats still: the layers are as the step left them)
        for (const f of this.floats) this.putBack(f);
        this.floats = []; this.fsel = null; (this as any)._d = null;
        this.items = []; this.layers = [];
        app.update('canvas', 'overlay');
        return;
      }
      const puts: Put[] = [];
      for (const f of this.floats) {
        const nx = f.x + dx, ny = f.y + dy, w = f.canvas.width, h = f.canvas.height, s = f.layer.content;
        s.ensureCovers({ x: nx, y: ny, w, h });
        // (what the piece covers, kept: moved on, the piece is lifted off it again)
        const under = createCanvas(w, h);
        ctx2d(under).drawImage(f.layer.canvas, f.layer.x - nx, f.layer.y - ny);
        fillHole(s.ctx, f.hole, { canvas: under, x: nx, y: ny }, f.canvas, false, nx, ny, s);
        s.ctx.drawImage(f.canvas, nx - f.layer.x, ny - f.layer.y);
        s.markDirtyDoc({ x: nx, y: ny, w, h });
        s.markDirtyDoc({ x: f.x, y: f.y, w, h });
        f.layer.touch();
        puts.push({ layerId: f.layer.id, canvas: f.canvas, x: nx, y: ny, under, mask: f.canvas, hole: f.hole, look: reducedLook(s.canvas, nx - s.x, ny - s.y, w, h) });
      }
      d.selection = this.fsel!.translate(dx, dy);
      this.floats = []; this.fsel = null;
      (this as any)._d = null;
      app.commit('h.move');
      // the pieces put down float on with this step (History keeps them for recent steps)
      const entry = d.history.entries[d.history.index];
      if (entry && d.selection) {
        const m = d.selection.piece().mask;
        for (const u of puts) u.mask = m;
        entry.snap.float = { puts, sel: d.selection } satisfies FloatSnap;
      }
    } else if (this.moved) app.commit('h.move');
    // the move is done: nothing left for cancel() to put back (it moved the layers back after leaving the tab)
    this.items = []; this.layers = [];
    app.update('canvas', 'overlay');
  }

  cancel() {
    if (!this.start) return;
    clearSmart();
    const mf = this.mfloat;
    if (mf) {
      this.mfloat = null;
      if (mf.shown) this.maskBase(mf, mf.shown);
      this.putMaskBack(mf);
      app.selOffset = { x: 0, y: 0 };
    }
    if (this.floats.length) {
      for (const f of this.floats) { previews.delete(f.layer.id); this.putBack(f); }
      app.selOffset = { x: 0, y: 0 };
    }
    for (const it of this.items) { it.s.x = it.x; it.s.y = it.y; }
    for (const l of this.wholeLayers()) touchAll(l);
    this.floats = []; this.fsel = null;
    this.items = []; this.layers = [];
    this.start = null;
    (this as any)._d = null;
    // at once: a pane switch in Compare cancels the move, and the other picture becomes the current one
    app.doc?.invalidate();
    app.update('canvas', 'overlay');
  }

  /** The lifted piece's place in the layer as it was before (nothing to do for an Alt copy). */
  private putBack(f: Float) {
    if (!f.back) return;
    const g = f.layer.content.ctx, x = f.x - f.layer.x, y = f.y - f.layer.y;
    g.save();
    g.beginPath(); g.rect(x, y, f.back.width, f.back.height); g.clip();
    g.globalCompositeOperation = 'copy';
    g.drawImage(f.back, x, y);
    g.restore();
    if (!f.layer.content.unchanged(f.marks)) f.layer.content.markDirtyDoc({ x: f.x, y: f.y, w: f.back.width, h: f.back.height });
    f.layer.touch();
  }

  busy() { return !!this.start; }

  // another tool taken during a drag that left for another document's tab: nothing is copied
  deactivate() { this.clearHover(); stopLayerDrag(); super.deactivate(); }

  keydown(e: KeyboardEvent) {
    const k = e.key;
    const arrow = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(k);
    this.keyChanged(e);
    if (!this.start && !e.repeat && (k === 'Control' || k === 'Meta')) this.refreshHover(e.ctrlKey || e.metaKey);
    // during a drag: Esc puts everything back; an arrow waits for the release (it lifted the dragged pixels
    // again, into an empty piece, and they were lost)
    if (this.start) {
      if (k === 'Escape') { this.cancel(); return true; }
      return arrow;
    }
    if (!arrow || e.ctrlKey) return false;
    const d = app.doc;
    if (!d?.active) return false;
    const n = e.shiftKey ? 10 : 1;
    const dx = k === 'ArrowLeft' ? -n : k === 'ArrowRight' ? n : 0;
    const dy = k === 'ArrowUp' ? -n : k === 'ArrowDown' ? n : 0;
    this.down({ x: 0, y: 0, sx: 0, sy: 0, shift: false, alt: false, ctrl: false, button: -1, pressure: 1, pen: false });
    this.startBounds = null; this.scene = null;
    this.moved = true;
    this.apply(dx, dy);
    this.up();
    return true;
  }

  options() {
    const al = (k: AlignKind, ico: string, key: string) => iconButton(ico, t(key), () => alignLayers(k));
    return [
      checkbox(t('opt.autoSelect'), this.o.autoSelect, v => { this.set('autoSelect', v); if (!v) this.clearHover(); app.update('overlay'); }),
      sep(),
      al('left', 'layAlignL', 'opt.alLeft'), al('cx', 'layAlignCX', 'opt.alCX'), al('right', 'layAlignR', 'opt.alRight'),
      al('top', 'layAlignT', 'opt.alTop'), al('cy', 'layAlignCY', 'opt.alCY'), al('bottom', 'layAlignB', 'opt.alBottom'),
      sep(),
      el2span(t('opt.layerGroup')),
      cmdBtn('rotateLayerCCW', 'rotCCW'), cmdBtn('rotateLayerCW', 'rotCW'), cmdBtn('rotateLayer180', 'rot180'),
      cmdBtn('flipLayerH', 'flipH'), cmdBtn('flipLayerV', 'flipV'),
      sep(),
      el2span(t('opt.canvasGroup')),
      cmdBtn('rotCCW', 'rotCCW'), cmdBtn('rotCW', 'rotCW'), cmdBtn('rot180', 'rot180'), cmdBtn('rotArbitrary', 'rotAny'),
      cmdBtn('flipCanvasH', 'canvasFlipH'), cmdBtn('flipCanvasV', 'canvasFlipV'),
    ];
  }
}

/** Icon button running a registered command; tooltip = command name. */
function cmdBtn(cmd: string, ico: string) {
  const c = app.commands.get(cmd);
  let title = t('cmd.' + cmd);
  if (cmd.startsWith('rot') && !cmd.includes('Layer')) title = `${t('cmd.rotation')}: ${title}`;
  const b = iconButton(ico, title, () => app.run(cmd));
  if (c?.enabled && !c.enabled()) b.disabled = true;
  return b;
}

type AlignKind = 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom';

/** Align selected layers to the selection, to each other (several layers) or to the canvas. */
export function alignLayers(kind: AlignKind) {
  const d = app.doc;
  if (!d) return;
  const layers = app.layersPanel.selected();
  const bounds = layers.map(l => layerBounds(l));
  let ref: Rect;
  if (d.selection) ref = d.selection.bounds;
  else if (layers.length > 1) {
    const bs = bounds.filter(Boolean) as Rect[];
    if (!bs.length) return;
    const x0 = Math.min(...bs.map(b => b.x)), y0 = Math.min(...bs.map(b => b.y));
    ref = { x: x0, y: y0, w: Math.max(...bs.map(b => b.x + b.w)) - x0, h: Math.max(...bs.map(b => b.y + b.h)) - y0 };
  } else ref = { x: 0, y: 0, w: d.width, h: d.height };
  let changed = false;
  layers.forEach((l, i) => {
    const b = bounds[i];
    if (!b) return;
    let dx = 0, dy = 0;
    if (kind === 'left') dx = ref.x - b.x;
    if (kind === 'cx') dx = ref.x + ref.w / 2 - (b.x + b.w / 2);
    if (kind === 'right') dx = ref.x + ref.w - (b.x + b.w);
    if (kind === 'top') dy = ref.y - b.y;
    if (kind === 'cy') dy = ref.y + ref.h / 2 - (b.y + b.h / 2);
    if (kind === 'bottom') dy = ref.y + ref.h - (b.y + b.h);
    dx = Math.round(dx); dy = Math.round(dy);
    if (!dx && !dy) return;
    for (const it of movable(l)) { it.s.x = it.x + dx; it.s.y = it.y + dy; }
    // (a group's layers too: their effects and thumbnails are cached by their own version)
    touchAll(l);
    changed = true;
  });
  if (changed) app.commit('h.align');
}

/* ---------------- Hand ---------------- */
export class HandTool extends Tool {
  readonly id = 'hand';
  readonly iconName = 'hand';
  readonly key = 'H';
  cursor = 'grab';
  constructor() { super({}); }
  options() {
    return [
      el2('button', 'btn sm', t('cmd.actual'), () => app.run('actual')),
      el2('button', 'btn sm', t('cmd.fit'), () => app.run('fit')),
    ];
  }
}

function el2(tag: string, cls: string, text: string, onClick: () => void) {
  const b = document.createElement(tag);
  b.className = cls; b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

/* ---------------- Eyedropper ---------------- */
interface EyeOpts { sample: number; allLayers: boolean }

export class EyedropperTool extends Tool<EyeOpts> {
  readonly id = 'eyedropper';
  readonly iconName = 'eyedropper';
  readonly key = 'I';
  cursor = eyedropper;
  private active = false;
  private which: 'fg' | 'bg' = 'fg';
  private preview: RGB | null = null;
  constructor() { super({ sample: 1, allLayers: true }); }

  down(e: PEvent) { this.active = true; this.which = e.alt ? 'bg' : 'fg'; this.pick(e); }
  move(e: PEvent) { if (this.active) this.pick(e); }
  up() { this.active = false; this.preview = null; app.update('overlay'); }

  private pick(e: PEvent) {
    const p = app.viewport.pixelAt(e.sx, e.sy), c = sampleColor(p.x, p.y, this.o.sample, this.o.allLayers);
    if (c) { app.setColor(this.which, c); this.preview = c; }
  }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.active || !this.preview) return;
    const { sx, sy } = app.viewport.pointer;
    g.save();
    g.lineWidth = 14;
    g.beginPath(); g.arc(sx, sy, 34, -Math.PI / 2, Math.PI / 2); g.strokeStyle = css(this.preview); g.stroke();
    g.beginPath(); g.arc(sx, sy, 34, Math.PI / 2, Math.PI * 1.5); g.strokeStyle = css(this.which === 'fg' ? app.bg : app.fg); g.stroke();
    g.lineWidth = 1; g.strokeStyle = 'rgba(0,0,0,.4)';
    g.beginPath(); g.arc(sx, sy, 41, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(sx, sy, 27, 0, Math.PI * 2); g.stroke();
    g.restore();
  }

  options() {
    return [
      el2span(t('opt.sample') + ':'),
      select([{ value: '1', label: t('opt.point') }, { value: '3', label: t('opt.avg3') }, { value: '5', label: t('opt.avg5') }], String(this.o.sample) as any,
        v => this.set('sample', parseInt(v))),
      select([{ value: 'all', label: t('opt.allLayers') }, { value: 'cur', label: t('opt.currentLayer') }], this.o.allLayers ? 'all' : 'cur',
        v => this.set('allLayers', v === 'all')),
    ];
  }
}

function el2span(text: string) { const s = document.createElement('span'); s.className = 'muted sm'; s.textContent = text; return s; }

/* ---------------- Paint bucket ---------------- */
interface BucketOpts { tolerance: number; contiguous: boolean; allLayers: boolean; antialias: boolean; opacity: number }

export class BucketTool extends Tool<BucketOpts> {
  readonly id = 'bucket';
  readonly iconName = 'bucket';
  cursor = arrowBadgeCursor('bucket');
  constructor() { super({ tolerance: 32, contiguous: true, allLayers: false, antialias: true, opacity: 100 }); }

  down(e: PEvent) {
    const d = app.doc!;
    const target = app.paintTarget();
    if (!target) return;
    const p = app.viewport.pixelAt(e.sx, e.sy);
    if (p.x < 0 || p.y < 0 || p.x >= d.width || p.y >= d.height) return;
    // (without All Layers, what it fills is read: the layer's pixels, or the mask's greys)
    let img: ImageData | GrayImage;
    if (this.o.allLayers) img = d.compositeRead().getImageData(0, 0, d.width, d.height);
    else if (target.isMask) img = d.maskGray(target.layer);
    else img = d.layerImageData(target.layer);
    // only the filled area: the paint, and what history keeps
    const b = { x0: 0, y0: 0, x1: 0, y1: 0 };
    const cov = floodMask(img, p.x, p.y, this.o.tolerance, this.o.contiguous, this.o.antialias, b);
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    if (bw <= 0 || bh <= 0) return;
    const part = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) part.set(cov.subarray((b.y0 + y) * d.width + b.x0, (b.y0 + y) * d.width + b.x1), y * bw);
    const buf = createCanvas(bw, bh);
    ctx2d(buf).putImageData(coverageToImageData(part, bw, bh, app.fg.r, app.fg.g, app.fg.b), 0, 0);
    applyBuffer(target, buf, b.x0, b.y0, this.o.opacity / 100, app.fg);
    target.surface.markDirtyDoc({ x: b.x0, y: b.y0, w: bw, h: bh });
    app.commit('h.bucket');
  }

  options() {
    return [
      numberField({ label: t('opt.opacity'), value: this.o.opacity, min: 1, max: 100, unit: '%', onChange: v => this.set('opacity', v) }),
      numberField({ label: t('opt.tolerance'), value: this.o.tolerance, min: 0, max: 255, onChange: v => this.set('tolerance', v) }),
      sep(),
      checkbox(t('opt.antialias'), this.o.antialias, v => this.set('antialias', v)),
      checkbox(t('opt.contiguous'), this.o.contiguous, v => this.set('contiguous', v)),
      checkbox(t('opt.allLayers'), this.o.allLayers, v => this.set('allLayers', v)),
    ];
  }
}

/* ---------------- Gradient ---------------- */
interface GradOpts { type: 'linear' | 'radial'; colors: 'fgbg' | 'fgtr'; reverse: boolean; opacity: number }

export class GradientTool extends Tool<GradOpts> {
  readonly id = 'gradient';
  readonly iconName = 'gradient';
  readonly key = 'G';
  private a: { x: number; y: number } | null = null;
  private b: { x: number; y: number } | null = null;
  private backup: HTMLCanvasElement | null = null;
  private target: ReturnType<typeof app.paintTarget> = null;
  /** document-sized canvases reused for every move of a drag (allocating two per move was most of its cost) */
  private buf: HTMLCanvasElement | null = null;
  private scratch: HTMLCanvasElement | null = null;
  /** the gradient at the size of the canvas the preview is drawn on (see showPreview) */
  private pbuf: HTMLCanvasElement | null = null;

  constructor() { super({ type: 'linear', colors: 'fgbg', reverse: false, opacity: 100 }); }

  get hintKey() { return 'hint.gradient.' + this.o.type; }

  down(e: PEvent) {
    this.target = app.paintTarget();
    if (!this.target) return;
    const d = app.doc!;
    this.target.surface.ensureCovers({ x: 0, y: 0, w: d.width, h: d.height });
    // (a layer stays as it is until release, the gradient only shown over it: only a mask, filled on every move, needs
    // its pixels kept to start from again and to be put back)
    this.backup = this.target.isMask ? cloneCanvas(this.target.surface.canvas) : null;
    this.a = { x: e.x, y: e.y };
    this.b = { x: e.x, y: e.y };
  }

  move(e: PEvent) {
    if (!this.a) return;
    this.b = e.shift ? snap45(this.a, { x: e.x, y: e.y }) : { x: e.x, y: e.y };
    // On a layer the gradient is only shown while it is dragged, drawn where the picture is composited (on a large
    // photo, at the size the screen shows it); it goes into the layer, at full size, once on release. Filling the whole
    // layer at full size on every mouse move made the drag lag. (A mask is filled as before.)
    if (this.target && !this.target.isMask) { this.showPreview(); app.update('canvas'); }
    else this.render();
  }

  /** The gradient from a to b on g (in document coordinates); true when it replaces a mask's values (see render). */
  private paint(g: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }, isMask: boolean): boolean {
    const gr = this.o.type === 'linear'
      ? g.createLinearGradient(a.x, a.y, b.x, b.y)
      : g.createRadialGradient(a.x, a.y, 0, a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y));
    let c0 = css(app.fg), c1 = this.o.colors === 'fgbg' ? css(app.bg) : css(app.fg, 0);
    // on a mask, foreground to background replaces the mask's values; foreground to transparent paints the
    // foreground's grey fading out, like a brush, so that the mask stays as it was where it is transparent
    const replace = isMask && this.o.colors === 'fgbg';
    if (replace) {
      // masks: encode gray as alpha of white
      const g0 = (app.fg.r * 0.299 + app.fg.g * 0.587 + app.fg.b * 0.114) / 255;
      const g1 = (app.bg.r * 0.299 + app.bg.g * 0.587 + app.bg.b * 0.114) / 255;
      c0 = `rgba(255,255,255,${g0})`; c1 = `rgba(255,255,255,${g1})`;
    }
    if (this.o.reverse) [c0, c1] = [c1, c0];
    gr.addColorStop(0, c0); gr.addColorStop(1, c1);
    g.fillStyle = gr;
    return replace;
  }

  /**
   * The layer with the gradient on it, as render() will put it there, drawn instead of the layer while it is dragged:
   * at the resolution of the canvas it is drawn on (render.ts previews, in document coordinates).
   */
  private showPreview() {
    const tg = this.target!, l = tg.layer;
    if (previews.has(l.id)) return;
    previews.set(l.id, g => {
      g.drawImage(l.canvas, l.x, l.y);
      const d = app.doc, a = this.a, b = this.b;
      if (!d || !a || !b || Math.hypot(b.x - a.x, b.y - a.y) < 1) return;
      const W = g.canvas.width, H = g.canvas.height;
      if (!this.pbuf || this.pbuf.width !== W || this.pbuf.height !== H) this.pbuf = createCanvas(W, H);
      const pg = ctx2d(this.pbuf);
      pg.setTransform(1, 0, 0, 1, 0, 0);
      pg.globalCompositeOperation = 'source-over'; pg.globalAlpha = 1;
      pg.clearRect(0, 0, W, H);
      pg.setTransform(g.getTransform());
      this.paint(pg, a, b, false);
      pg.fillRect(0, 0, d.width, d.height);
      if (d.selection) { pg.globalCompositeOperation = 'destination-in'; pg.drawImage(d.selection.mask, 0, 0); }
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      compositeStroke(g, this.pbuf, tg, 'paint', this.o.opacity / 100, app.fg);
      g.restore();
    });
  }

  private hidePreview() {
    if (this.target) previews.delete(this.target.layer.id);
    this.pbuf = null;
  }

  private render() {
    const d = app.doc!, a = this.a!, b = this.b!, tg = this.target!;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1) return;
    if (!this.buf || this.buf.width !== d.width || this.buf.height !== d.height) { this.buf = createCanvas(d.width, d.height); this.scratch = null; }
    const buf = this.buf;
    const g = ctx2d(buf);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
    g.clearRect(0, 0, d.width, d.height);
    const replace = this.paint(g, a, b, tg.isMask);
    g.fillRect(0, 0, d.width, d.height);
    if (replace) {
      // replace mask values within selection
      const s = tg.surface, sg = s.ctx;
      sg.globalCompositeOperation = 'copy'; sg.drawImage(this.backup!, 0, 0); sg.globalCompositeOperation = 'source-over';
      const cut = createCanvas(d.width, d.height), cg = ctx2d(cut);
      cg.fillStyle = '#fff'; cg.fillRect(0, 0, d.width, d.height);
      if (d.selection) { cg.globalCompositeOperation = 'destination-in'; cg.drawImage(d.selection.mask, 0, 0); }
      sg.globalAlpha = this.o.opacity / 100;
      sg.globalCompositeOperation = 'destination-out'; sg.drawImage(cut, -s.x, -s.y);
      if (d.selection) { g.globalCompositeOperation = 'destination-in'; g.drawImage(d.selection.mask, 0, 0); }
      // added, not laid over: m(1 − c) + gradient·c, so a soft selection edge does not darken the mask
      sg.globalCompositeOperation = 'lighter'; sg.drawImage(buf, -s.x, -s.y);
      sg.globalCompositeOperation = 'source-over';
      sg.globalAlpha = 1;
      tg.layer.touch();
    } else applyBuffer(tg, buf, 0, 0, this.o.opacity / 100, app.fg, this.backup ?? undefined, tg.isMask ? (this.scratch ??= createCanvas(d.width, d.height)) : undefined);
    app.update('canvas');
  }

  up() {
    if (!this.a) return;
    const moved = this.b && Math.hypot(this.b.x - this.a.x, this.b.y - this.a.y) >= 1;
    this.hidePreview();
    if (moved && this.target && !this.target.isMask) this.render();
    this.a = null;
    if (moved && this.target) {
      const d = app.doc!;
      this.target.surface.markDirtyDoc({ x: 0, y: 0, w: d.width, h: d.height });
      app.commit('h.gradient');
    }
    this.target = this.backup = null;
    this.buf = this.scratch = null;
    app.update('overlay');
  }

  cancel() {
    this.hidePreview();
    if (this.a && this.backup && this.target) {
      const g = this.target.surface.ctx;
      g.globalCompositeOperation = 'copy'; g.drawImage(this.backup, 0, 0); g.globalCompositeOperation = 'source-over';
      this.target.layer.touch();
    }
    if (this.a) app.update('canvas');
    this.a = null;
    this.target = this.backup = this.buf = this.scratch = null;
  }

  busy() { return !!this.a; }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.a || !this.b) return;
    const v = app.viewport;
    const a = v.toScreen(this.a.x, this.a.y), b = v.toScreen(this.b.x, this.b.y);
    g.save();
    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,.5)';
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.stroke();
    for (const p of [a, b]) { g.beginPath(); g.arc(p.x, p.y, 4, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke(); }
    g.restore();
  }

  options() {
    return [
      segmented<'linear' | 'radial'>([
        { value: 'linear', label: t('opt.linear'), title: t('opt.linear') },
        { value: 'radial', label: t('opt.radial'), title: t('opt.radial') },
      ], this.o.type, v => this.set('type', v)),
      select([{ value: 'fgbg', label: t('opt.fgToBg') }, { value: 'fgtr', label: t('opt.fgToTransparent') }], this.o.colors, v => this.set('colors', v)),
      checkbox(t('opt.reverse'), this.o.reverse, v => this.set('reverse', v)),
      sep(),
      numberField({ label: t('opt.opacity'), value: this.o.opacity, min: 1, max: 100, unit: '%', onChange: v => this.set('opacity', v) }),
    ];
  }
}

/* ---------------- Placeholder for later stages ---------------- */
export class SoonTool extends Tool {
  implemented = false;
  constructor(readonly id: string, readonly iconName: string, readonly key: string = '') { super({}); }
}

export { alphaBounds };
