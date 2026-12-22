import { app } from '../app';
import { t, keyLabels } from '../i18n';
import { Tool, PEvent, PointerPosition } from './tool';
import { Selection, SelMode } from '../core/selection';
import { floodMask, GrayImage } from '../core/fill';
import { numberField, checkbox, segmented, sep } from '../ui/controls';
import { iconCursor, arrowBadgeCursor } from '../ui/icons';
import { snapScene, snapBox, snapPointIn, snapCornerIn, showHints, clearSmart, snapEnabled, Scene } from '../core/snap';
import { keepExtent } from '../core/snapgeometry';
import type { Doc } from '../core/document';
import type { HistoryEntry } from '../core/history';
import type { Point, Rect } from '../core/util';

/** Selection mode from modifiers at the start of an operation (Shift adds, Alt subtracts, both intersect). */
export function modeFromEvent(e: { shift: boolean; alt: boolean }, def: SelMode): SelMode {
  if (e.shift && e.alt) return 'intersect';
  if (e.shift) return 'add';
  if (e.alt) return 'subtract';
  return def;
}

export function modeButtons(value: SelMode, onChange: (m: SelMode) => void) {
  return segmented<SelMode>([
    { value: 'new', icon: 'modeNew', title: t('opt.mode.new') },
    { value: 'add', icon: 'modeAdd', title: t('opt.mode.add') + ` (${keyLabels('Shift')})` },
    { value: 'subtract', icon: 'modeSub', title: t('opt.mode.subtract') + ` (${keyLabels('Alt')})` },
    { value: 'intersect', icon: 'modeInt', title: t('opt.mode.intersect') + ` (${keyLabels('Shift+Alt')})` },
  ], value, onChange);
}

/**
 * Arrow keys with a selection tool move the selection outline (not the pixels) by a pixel, with Shift by
 * ten; each press is a step in History.
 */
export function nudgeSelection(e: KeyboardEvent): boolean {
  const k = e.key;
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(k) || e.ctrlKey || e.altKey || e.metaKey) return false;
  const d = app.doc;
  if (!d?.selection) return false;
  const n = e.shiftKey ? 10 : 1;
  const dx = k === 'ArrowLeft' ? -n : k === 'ArrowRight' ? n : 0;
  const dy = k === 'ArrowUp' ? -n : k === 'ArrowDown' ? n : 0;
  const moved = d.selection.translate(dx, dy);
  if (!moved) return true;   // it would leave the document entirely: it stays where it is
  d.selection = moved;
  app.commit('h.nudgeSel');
  app.update('overlay');
  return true;
}

/** `d`: the picture it is for (an operation that finished after another one was shown), the current one by default. */
export function applySelection(shape: Selection | null, mode: SelMode, feather = 0, d = app.doc!) {
  if (shape && feather > 0) shape = shape.feather(feather);
  const before = d.selection;
  d.selection = Selection.combine(d.selection, shape, mode, d.width, d.height);
  if (d.selection !== before) {
    // (Reselect brings it back in this picture, which may not be the one shown now)
    if (!d.selection && before) app.lastSelections.set(d, before);
    app.commit(d.selection ? 'h.select' : 'h.deselect', d);
  }
  app.update('overlay');
}

/** Selection tools move the outline in New Selection mode, while the mask itself stays put until release. */
abstract class SelectionTool<O extends { mode: SelMode }> extends Tool<O> {
  /**
   * `scene`: what the outline sticks to as it is dragged (View → Snap): the canvas, the guides and what the layers show
   * (found once it is a drag, see `moved`: a click reads no layer; undefined till then);
   * `moved`: the pointer has gone more than a few screen pixels from the press (`press`, on the screen); till then
   * nothing moves: a click inside it, though the pointer wobbled, moves nothing;
   * `box`: the box of the whole selection's marching ants, its part past the picture's edges included (all of it moves;
   * a feathered selection sticks by its ants, not by its faint outer edge);
   * `last`: the drag's last pointer event: Ctrl pressed or let go applies to it at once
   */
  private outlineDrag: {
    doc: Doc; selection: Selection; start: Point; press: Point; scene?: Scene | null; moved: boolean; box: Rect; last?: PEvent;
  } | null = null;

  private selectionAt(p: PointerPosition): Selection | null {
    const selection = app.doc?.selection;
    return !this.busy() && !p.ctrl && modeFromEvent(p, this.o.mode) === 'new' && selection?.contains(p.x, p.y) ? selection : null;
  }

  cursorAt(p: PointerPosition) { return this.outlineDrag || this.selectionAt(p) ? 'move' : this.cursor; }
  busy() { return this.outlineDrag !== null; }

  down(e: PEvent) {
    const selection = this.selectionAt(e);
    if (selection) {
      this.outlineDrag = {
        doc: app.doc!, selection, start: { x: e.x, y: e.y }, press: { x: e.sx, y: e.sy }, moved: false, box: selection.outlineBox(),
      };
    }
    else this.beginShape(e);
  }

  move(e: PEvent) {
    if (!this.outlineDrag) { this.moveShape(e); return; }
    const drag = this.outlineDrag, { start, press, box: b } = drag;
    drag.last = e;
    // (as a Perspective Crop frame: a click is a click though the pointer wobbled a little)
    if (Math.hypot(e.sx - press.x, e.sy - press.y) > 3) drag.moved = true;
    clearSmart();
    if (!drag.moved) { app.selOffset = { x: 0, y: 0 }; return; }
    if (drag.scene === undefined) drag.scene = snapEnabled() ? snapScene(null, drag.doc).scene : null;
    const scene = drag.scene;
    let dx = Math.round(e.x - start.x), dy = Math.round(e.y - start.y);
    // the outline sticks as a moved layer does (Ctrl held: moved freely for the moment), and stays on whole pixels
    if (scene && !e.ctrl) {
      const s = snapBox({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }, scene, { whole: true });
      dx += Math.round(s.dx); dy += Math.round(s.dy);
      showHints({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }, scene, { whole: true });
    }
    app.selOffset = { x: dx, y: dy };
  }

  up(e: PEvent) {
    const drag = this.outlineDrag;
    if (!drag) { this.endShape(e); return; }
    if (!e.cancelled) {
      this.move(e);
      const { x, y } = app.selOffset;
      if ((x || y) && drag.doc === app.doc && drag.selection === drag.doc.selection) {
        const moved = drag.selection.translate(x, y);
        if (moved) {
          drag.doc.selection = moved;
          app.commit('h.moveSel', drag.doc, true);
        }
      }
    }
    this.cancelOutlineDrag();
  }

  private cancelOutlineDrag() {
    this.outlineDrag = null;
    clearSmart();
    app.selOffset = { x: 0, y: 0 };
    app.update('overlay');
  }

  cancel() { if (this.outlineDrag) this.cancelOutlineDrag(); }

  keydown(e: KeyboardEvent) {
    this.ctrlChanged(e);
    if (this.outlineDrag && e.key === 'Escape') { this.cancelOutlineDrag(); return true; }
    return !this.busy() && nudgeSelection(e);
  }

  keyup(e: KeyboardEvent) { this.ctrlChanged(e); }

  /** Ctrl pressed or let go while the outline is dragged: it sticks again, or moves freely, at once where the pointer is. */
  private ctrlChanged(e: KeyboardEvent) {
    const last = this.outlineDrag?.last;
    if (!last || e.repeat || (e.key !== 'Control' && e.key !== 'Meta')) return;
    this.move({ ...last, ctrl: e.ctrlKey || e.metaKey });
    app.update('overlay');
  }

  protected abstract beginShape(e: PEvent): void;
  protected moveShape(_e: PEvent) {}
  protected endShape(_e: PEvent) {}
}

/** A frame being drawn sticks by its edges (its middle is not where anything is put). */
export const EDGES = ['min', 'max'] as const;

/* ---------------- Marquee ---------------- */
interface MarqueeOpts { shape: 'rect' | 'ellipse'; mode: SelMode; feather: number; antialias: boolean }

export class MarqueeTool extends SelectionTool<MarqueeOpts> {
  readonly id = 'marquee';
  readonly key = 'M';
  get iconName() { return this.o.shape === 'ellipse' ? 'ellipse' : 'marquee'; }
  private start: { x: number; y: number } | null = null;
  private cur: { x: number; y: number } | null = null;
  /** where the frame was pressed: as the pointer was, and as it stuck (the same until it sticks) */
  private pressed = { raw: { x: 0, y: 0 }, stuck: { x: 0, y: 0 } };
  private mode: SelMode = 'new';
  private modsAtStart = { shift: false, alt: false };
  private live = { shift: false, alt: false };
  /**
   * what the frame's edges stick to while it is drawn (View → Snap); found, and the press stuck to it, once the frame
   * is a pixel or more each way (less is a click, which reads no layer, though the pointer wobbled): undefined till then
   */
  private scene: Scene | null | undefined = null;
  /** Ctrl was held at the press: where it was pressed does not stick */
  private ctrlAtStart = false;
  /** the frame's last pointer event: Ctrl pressed or let go applies to it at once */
  private last: PEvent | null = null;

  constructor() { super({ shape: 'rect', mode: 'new', feather: 0, antialias: true }); }

  /** With a selection there already, what becomes of it (a new one replaces it only in New Selection mode). */
  get hintKey() { return 'hint.marquee.' + this.o.shape + (this.o.mode === 'new' && app.doc?.selection ? '.more' : ''); }

  busy() { return !!this.start || super.busy(); }

  protected beginShape(e: PEvent) {
    this.mode = modeFromEvent(e, this.o.mode);
    this.modsAtStart = { shift: e.shift, alt: e.alt };
    this.ctrlAtStart = e.ctrl;
    this.scene = undefined;
    this.last = null;
    this.start = { x: e.x, y: e.y };
    this.cur = { ...this.start };
    this.pressed = { raw: { ...this.start }, stuck: { ...this.start } };
  }

  protected moveShape(e: PEvent) {
    if (!this.start) return;
    this.last = e;
    this.live = { shift: e.shift && !this.modsAtStart.shift, alt: e.alt && !this.modsAtStart.alt };
    if (this.scene === undefined) {
      this.cur = { x: e.x, y: e.y };
      const r = this.rect();
      if (r.w >= 1 && r.h >= 1) {
        this.scene = snapEnabled() ? snapScene(null).scene : null;
        if (this.scene && !this.ctrlAtStart) this.pressed.stuck = snapPointIn(this.pressed.raw.x, this.pressed.raw.y, this.scene);
      }
    }
    // (Ctrl held: drawn freely for the moment)
    const snap = this.scene && !e.ctrl ? this.scene : null;
    const whole = this.o.shape === 'rect';
    const target = snap
      ? (this.live.alt ? snapPointIn(e.x, e.y, snap) : snapCornerIn(this.pressed.stuck, e, snap, { whole }))
      : { x: e.x, y: e.y };
    // (a narrow frame across an edge, both its sides stuck to it, is not squeezed flat: see keepExtent)
    const k = keepExtent(this.pressed.raw, e, this.pressed.stuck, target);
    this.start = k.a; this.cur = k.b;
    clearSmart();
    // the lines its edges lie on, and equal gaps / margins for the moving sides, as the frame comes out
    if (snap) {
      const gapX = !this.live.alt && k.b.x !== k.a.x ? [k.b.x > k.a.x ? 'max' : 'min'] as const : [];
      const gapY = !this.live.alt && k.b.y !== k.a.y ? [k.b.y > k.a.y ? 'max' : 'min'] as const : [];
      showHints(this.rect(), snap, { whole, gaps: !this.live.alt, x: EDGES, y: EDGES, gapX, gapY });
    }
  }

  keydown(e: KeyboardEvent) { this.frameCtrl(e); return super.keydown(e); }
  keyup(e: KeyboardEvent) { this.frameCtrl(e); super.keyup(e); }

  /** Ctrl pressed or let go while the frame is drawn: it sticks again, or is drawn freely, at once where the pointer is. */
  private frameCtrl(e: KeyboardEvent) {
    if (!this.start || !this.last || e.repeat || (e.key !== 'Control' && e.key !== 'Meta')) return;
    this.moveShape({ ...this.last, ctrl: e.ctrlKey || e.metaKey });
    app.update('overlay');
  }

  private rect() {
    const s = this.start!, c = this.cur!;
    let w = c.x - s.x, h = c.y - s.y;
    if (this.live.shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
    let x = s.x, y = s.y;
    if (this.live.alt) { x = s.x - w; y = s.y - h; w *= 2; h *= 2; }
    const x0 = Math.min(x, x + w), y0 = Math.min(y, y + h);
    const snap = this.o.shape === 'rect';
    if (snap) {
      const rx = Math.round(x0), ry = Math.round(y0);
      return { x: rx, y: ry, w: Math.round(x0 + Math.abs(w)) - rx, h: Math.round(y0 + Math.abs(h)) - ry };
    }
    return { x: x0, y: y0, w: Math.abs(w), h: Math.abs(h) };
  }

  protected endShape() {
    if (!this.start) return;
    const r = this.rect();
    this.start = null;
    clearSmart();
    const d = app.doc!;
    if (r.w < 1 || r.h < 1) {
      if (this.mode === 'new' && d.selection) applySelection(null, 'new');
      return;
    }
    const shape = Selection.fromDraw(d.width, d.height, g => {
      g.imageSmoothingEnabled = this.o.antialias;
      if (this.o.shape === 'rect') g.fillRect(r.x, r.y, r.w, r.h);
      else { g.beginPath(); g.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2); g.fill(); }
    });
    applySelection(shape, this.mode, this.o.feather);
  }

  cancel() { super.cancel(); this.start = null; clearSmart(); app.update('overlay'); }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.start || !this.cur) return;
    const r = this.rect();
    const v = app.viewport;
    const a = v.toScreen(r.x, r.y), b = v.toScreen(r.x + r.w, r.y + r.h);
    g.save();
    g.beginPath();
    if (this.o.shape === 'rect') g.rect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y);
    else g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    g.fillStyle = 'rgba(91,140,255,0.08)'; g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
    g.setLineDash([4, 4]); g.strokeStyle = '#000'; g.stroke();
    g.restore();
    app.statusbar.setCursor({ x: r.w, y: r.h });
  }

  options() {
    return [
      segmented<'rect' | 'ellipse'>([
        { value: 'rect', icon: 'marquee', title: t('opt.rect') },
        { value: 'ellipse', icon: 'ellipse', title: t('opt.ellipse') },
      ], this.o.shape, v => { this.set('shape', v); app.update('options'); }),
      sep(),
      modeButtons(this.o.mode, m => this.set('mode', m)),
      sep(),
      numberField({ label: t('opt.feather'), value: this.o.feather, min: 0, max: 250, unit: 'px', onChange: v => this.set('feather', v) }),
      this.o.shape === 'ellipse' ? checkbox(t('opt.antialias'), this.o.antialias, v => this.set('antialias', v)) : null,
    ];
  }
}

/* ---------------- Lasso: freehand, polygonal, magnetic ---------------- */
type LassoType = 'free' | 'poly' | 'magnetic';
interface LassoOpts { type: LassoType; mode: SelMode; feather: number; antialias: boolean }
type P = { x: number; y: number };
const LASSO_ICONS: Record<LassoType, string> = { free: 'freeLasso', poly: 'polyLasso', magnetic: 'magLasso' };

/**
 * One lasso tool; the type is chosen in the options bar (like the marquee's rectangle/ellipse):
 * freehand (drag), polygonal (click points) and magnetic (move along an edge: the path follows the
 * strongest contrast between the last anchor and the cursor, anchors are added automatically).
 *
 * With Ctrl (Cmd) held, an open polygonal or magnetic outline waits and its points can be dragged: a point missed
 * fifteen points back is put right without removing all the later ones. A magnetic outline's two stretches beside
 * the point follow the edge again; a polygon's stay straight. Released, the outline goes on from its last point.
 * The cursor stays the arrow it is while placing points: the points grow while Ctrl is held and the one under the
 * cursor changes colour (a hand or a four-way arrow covered the small point).
 *
 * Undo right after a polygonal or magnetic outline was closed (by a click on the first point, a double click or
 * Enter: easily done by accident) opens it again as it was, its selection taken back without a trace in History,
 * and it goes on. While an outline is open, Undo takes back its last point (as Backspace does).
 */
export class LassoTool extends SelectionTool<LassoOpts> {
  readonly id = 'lasso';
  readonly key = 'L';
  // the toolbar shows the chosen type (as the marquee shows rectangle or ellipse)
  get iconName() { return this.typeIcon; }
  private get typeIcon() { return LASSO_ICONS[this.o.type] ?? 'freeLasso'; }
  cursor = arrowBadgeCursor('freeLasso');
  private pts: P[] = [];
  private hoverPt: P | null = null;
  private mode: SelMode = 'new';
  /** time and screen point of the last click: a double click closes the polygon */
  private lastClick = { t: 0, sx: 0, sy: 0 };
  private dragging = false;
  // magnetic
  private anchors: number[] = [];      // indices in pts
  private wire: P[] = [];              // live path from the last anchor to the cursor
  private grad: Uint8Array | null = null;
  private gw = 0;
  private gh = 0;
  // Ctrl: dragging points
  /** Ctrl held over an open outline: it waits, its points can be taken */
  private editing = false;
  /** the point under the cursor while editing (index into handles()), or -1 */
  private hot = -1;
  /** the point being dragged */
  private grab: number | null = null;
  /**
   * The outline just closed, as it was before closing: Undo opens it again while nothing else has happened since
   * (its step is still the current one in History, the selection the same, the tool and the picture not left)
   */
  private closed: {
    doc: Doc; entry: HistoryEntry; committed: boolean; sel: Selection | null;
    type: LassoType; mode: SelMode; pts: P[]; anchors: number[];
  } | null = null;

  constructor() { super({ type: 'free', mode: 'new', feather: 0, antialias: true }); }

  busy() { return this.pts.length > 0 || super.busy(); }
  cancel() {
    super.cancel();
    this.pts = []; this.anchors = []; this.wire = []; this.hoverPt = null; this.dragging = false;
    this.editing = false; this.hot = -1; this.grab = null;
    // (an undo or a jump in History, another picture, another lasso type: the closed outline is not opened again)
    if (this.closed) { this.closed = null; app.update('status'); }
    app.update('overlay');
  }
  /** Each type has its own hint, and one more while its outline is open; after a close, that Undo opens it again. */
  get hintKey() {
    if (this.canReopen()) return 'hint.lasso.reopen';
    return 'hint.lasso.' + this.o.type + (this.o.type !== 'free' && this.pts.length ? '.open' : '');
  }

  canUndo() { return (this.o.type !== 'free' && this.pts.length > 0) || this.canReopen(); }
  undo() {
    if (this.o.type !== 'free' && this.pts.length) { this.removeLast(); return true; }
    return this.reopen();
  }

  private canReopen() {
    const c = this.closed, d = app.doc;
    if (!c || !d || d !== c.doc || app.tool !== this || this.busy() || this.o.type !== c.type) return false;
    const h = d.history;
    return h.entries[h.index] === c.entry && d.selection === c.sel && (!c.committed || h.canUndo);
  }

  /** The outline closed a moment ago opens again, its selection's step taken out of History (no redo left). */
  private reopen() {
    const c = this.closed;
    if (!c || !this.canReopen()) return false;
    if (c.committed) {
      // (a layer chosen since the close stays chosen: choosing one is no step in History)
      const id = c.doc.activeId, mask = c.doc.editMask;
      app.historyGo(d => {
        d.history.undo(); d.history.entries.splice(d.history.index + 1);
        const l = d.find(id);
        if (l) { d.activeId = id; d.editMask = mask && !!l.mask; }
      });
    }
    this.closed = null;
    this.mode = c.mode;
    this.pts = c.pts; this.anchors = c.anchors; this.wire = []; this.hoverPt = null;
    // (the next click puts a point, even on the spot of a double click that closed it)
    this.lastClick = { t: 0, sx: 0, sy: 0 };
    if (c.type === 'magnetic' && !this.grad) this.prepareEdges();
    this.followPointer();
    app.update('overlay', 'status');
    return true;
  }

  /** The last point goes (Backspace, Undo); with none left the outline is gone. */
  private removeLast() {
    this.grab = null;
    if (this.o.type === 'poly') { this.pts.pop(); if (!this.pts.length) this.cancel(); }
    else if (this.anchors.length > 1) { this.anchors.pop(); this.pts.length = this.anchors[this.anchors.length - 1] + 1; this.wire = []; }
    else this.cancel();
    app.update('overlay');
  }

  /** The outline follows the cursor again from where it is (when it is over the picture). */
  private followPointer() {
    const v = app.viewport;
    if (this.pts.length && v.pointer.inside) {
      const c = v.toDoc(v.pointer.sx, v.pointer.sy);
      if (this.o.type === 'magnetic') this.updateWire(c); else this.hoverPt = c;
    }
  }
  activate() { this.cursor = arrowBadgeCursor(this.typeIcon); }
  deactivate() { this.cancel(); this.grad = null; }

  protected beginShape(e: PEvent) {
    const type = this.o.type;
    // Ctrl on an open outline: take the point under the cursor (a Ctrl+click elsewhere adds nothing)
    if (type !== 'free' && this.pts.length && e.ctrl) {
      const h = this.handleAt(e.sx, e.sy);
      if (h >= 0) { this.grab = h; this.wire = []; this.hoverPt = null; app.update('overlay'); }
      return;
    }
    if (type === 'free') {
      this.mode = modeFromEvent(e, this.o.mode);
      this.pts = [{ x: e.x, y: e.y }];
      this.dragging = true;
      return;
    }
    const now = performance.now();
    if (!this.pts.length) {
      // a new outline: the one closed before is not opened again
      if (this.closed) { this.closed = null; app.update('status'); }
      this.mode = modeFromEvent(e, this.o.mode);
      this.lastClick = { t: now, sx: e.sx, sy: e.sy };
      const p = { x: e.x, y: e.y };
      this.pts = [p];
      if (type === 'magnetic') { this.prepareEdges(); this.anchors = [0]; this.wire = []; }
      app.update('overlay');
      return;
    }
    // close on the first point or on a double click: two clicks on the same spot, not just two quick
    // clicks (placing points fast used to close the polygon too early)
    const f = app.viewport.toScreen(this.pts[0].x, this.pts[0].y);
    const nearStart = this.pts.length > 2 && Math.hypot(f.x - e.sx, f.y - e.sy) < 8;
    const lc = this.lastClick;
    const dbl = now - lc.t < 350 && Math.hypot(e.sx - lc.sx, e.sy - lc.sy) < 5;
    if (nearStart || (dbl && this.pts.length > 2)) { this.close(); return; }
    if (dbl) return;   // a double click on the second point: nothing to close yet, no duplicate point
    this.lastClick = { t: now, sx: e.sx, sy: e.sy };
    if (type === 'poly') {
      let p = { x: e.x, y: e.y };
      if (e.shift) p = snap45(this.pts[this.pts.length - 1], p);
      this.pts.push(p);
    } else {
      this.updateWire({ x: e.x, y: e.y });
      this.commitWire();
    }
    app.update('overlay');
  }

  hover(e: PEvent) {
    if (!this.pts.length) { if (this.editing) { this.editing = false; this.hot = -1; } return; }
    if (this.o.type !== 'free' && e.ctrl) {
      // the outline waits while Ctrl is held; the point under the cursor is shown
      this.editing = true;
      this.hot = this.handleAt(e.sx, e.sy);
      app.update('overlay');
      return;
    }
    if (this.editing) { this.editing = false; this.hot = -1; }
    if (this.o.type === 'poly') this.hoverPt = e.shift ? snap45(this.pts[this.pts.length - 1], { x: e.x, y: e.y }) : { x: e.x, y: e.y };
    else if (this.o.type === 'magnetic') { this.updateWire({ x: e.x, y: e.y }); app.update('overlay'); }
  }

  protected moveShape(e: PEvent) {
    if (this.grab !== null) { this.moveHandle(this.grab, { x: e.x, y: e.y }); app.update('overlay'); return; }
    if (this.o.type !== 'free') { this.hover(e); return; }
    if (!this.dragging || !this.pts.length) return;
    const last = this.pts[this.pts.length - 1];
    const minDist = 1 / (app.doc?.zoom || 1);
    if (Math.hypot(e.x - last.x, e.y - last.y) >= minDist) this.pts.push({ x: e.x, y: e.y });
    app.update('overlay');
  }

  protected endShape() {
    if (this.grab !== null) { this.grab = null; app.update('overlay'); return; }
    if (this.o.type !== 'free' || !this.dragging) return;
    this.dragging = false;
    const d = app.doc!;
    if (this.pts.length < 3) {
      this.pts = [];
      if (this.mode === 'new' && d.selection) applySelection(null, 'new');
      app.update('overlay');
      return;
    }
    this.close();
  }

  // the double click is recognised in down() (same spot, 350 ms); the system one would also fire for two
  // separate quick clicks
  dblclick() {}

  keydown(e: KeyboardEvent) {
    if (!this.pts.length) return super.keydown(e);
    // (a freehand outline being drawn has no point to take back, and the keys do not delete layers meanwhile)
    if (this.o.type === 'free') return e.key === 'Backspace' || e.key === 'Delete';
    if (e.key === 'Control' || e.key === 'Meta') {
      // the outline stops following the cursor at once, before the mouse moves
      if (!this.editing) { this.editing = true; this.wire = []; this.hoverPt = null; app.update('overlay'); }
      return false;
    }
    if (this.grab !== null && e.key === 'Enter') this.grab = null;
    if (e.key === 'Enter') { this.close(); return true; }
    if (e.key === 'Escape') { this.cancel(); return true; }
    if (e.key === 'Backspace' || e.key === 'Delete') { this.removeLast(); return true; }
    return false;
  }

  keyup(e: KeyboardEvent) {
    // (an outline being moved, Ctrl let go: it sticks again)
    super.keyup(e);
    if ((e.key === 'Control' || e.key === 'Meta') && this.editing) {
      this.editing = false; this.hot = -1;
      this.followPointer();
      app.update('overlay');
    }
  }

  /** The points that can be dragged: every point of a polygon, the anchors of a magnetic outline. */
  private handles(): P[] { return this.o.type === 'poly' ? this.pts : this.anchors.map(i => this.pts[i]); }

  /** The point within a few screen pixels of (sx, sy), the nearest one; -1 if none. */
  private handleAt(sx: number, sy: number): number {
    const v = app.viewport;
    let best = -1, bd = 8;
    this.handles().forEach((p, i) => {
      const s = v.toScreen(p.x, p.y), dd = Math.hypot(s.x - sx, s.y - sy);
      if (dd < bd) { bd = dd; best = i; }
    });
    return best;
  }

  /**
   * Point h moved to p. A polygon's point just moves. A magnetic anchor takes the two stretches beside it along
   * with it: from the anchor before to p and from p to the anchor after, each found along the edge again; the
   * anchors after it shift by the change in the number of points.
   */
  private moveHandle(h: number, p: P) {
    if (h < 0 || h >= this.handles().length) { this.grab = null; return; }
    if (this.o.type === 'poly') { this.pts[h] = p; return; }
    const A = this.anchors, last = A.length - 1;
    const before = h > 0 ? this.pts.slice(0, A[h - 1] + 1) : [];
    const toP = h > 0 ? this.liveWire(this.pts[A[h - 1]], p).slice(1) : [p];
    const fromP = h < last ? this.liveWire(p, this.pts[A[h + 1]]).slice(1, -1) : [];
    const after = h < last ? this.pts.slice(A[h + 1]) : [];
    const shift = before.length + toP.length + fromP.length - (h < last ? A[h + 1] : 0);
    this.pts = [...before, ...toP, ...fromP, ...after];
    A[h] = before.length + toP.length - 1;
    for (let i = h + 1; i <= last; i++) A[i] += shift;
  }

  private close() {
    // (as it is before the closing stretches: what Undo opens again; a freehand outline is drawn anew)
    const type = this.o.type;
    const was = type !== 'free' ? { type, mode: this.mode, pts: this.pts.slice(), anchors: this.anchors.slice() } : null;
    if (this.o.type === 'magnetic' && this.pts.length > 1) {
      // follow the edge back to the start
      this.commitWire();
      const first = this.pts[0];
      this.updateWire(first, false);
      this.commitWire();
    }
    const pts = this.pts;
    this.pts = []; this.anchors = []; this.wire = []; this.hoverPt = null;
    this.editing = false; this.hot = -1; this.grab = null;
    if (pts.length < 3) { app.update('overlay'); return; }
    const d = app.doc!;
    const shape = Selection.fromDraw(d.width, d.height, g => {
      g.beginPath();
      g.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) g.lineTo(p.x, p.y);
      g.closePath();
      g.fill();
    });
    const h = d.history, before = h.entries[h.index];
    applySelection(shape, this.mode, this.o.feather);
    const entry = h.entries[h.index];
    this.closed = was && entry ? { ...was, doc: d, entry, committed: entry !== before, sel: d.selection } : null;
    app.update('status');
  }

  /* ---------- magnetic lasso ---------- */
  /** Edge strength of the visible image (Sobel on luminance), 0..255. */
  private prepareEdges() {
    const d = app.doc!;
    const W = d.width, H = d.height;
    const src = d.compositeRead().getImageData(0, 0, W, H).data;
    const L = new Float32Array(W * H);
    for (let i = 0, p = 0; p < L.length; i += 4, p++) L[p] = (0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]) * src[i + 3] / 255;
    const mag = new Float32Array(W * H);
    let max = 1;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx = L[i - W + 1] + 2 * L[i + 1] + L[i + W + 1] - L[i - W - 1] - 2 * L[i - 1] - L[i + W - 1];
      const gy = L[i + W - 1] + 2 * L[i + W] + L[i + W + 1] - L[i - W - 1] - 2 * L[i - W] - L[i - W + 1];
      const m = Math.sqrt(gx * gx + gy * gy);
      mag[i] = m; if (m > max) max = m;
    }
    const g = new Uint8Array(W * H);
    const k = 255 / (max * 0.5);
    for (let i = 0; i < g.length; i++) g[i] = Math.min(255, mag[i] * k);
    this.grad = g; this.gw = W; this.gh = H;
  }

  /** Cheapest path along edges between two points (Dijkstra in a window around them). */
  private liveWire(a: P, b: P): P[] {
    const G = this.grad;
    if (!G) return [a, b];
    const M = 16;
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x)) - M), y0 = Math.max(0, Math.floor(Math.min(a.y, b.y)) - M);
    const x1 = Math.min(this.gw - 1, Math.ceil(Math.max(a.x, b.x)) + M), y1 = Math.min(this.gh - 1, Math.ceil(Math.max(a.y, b.y)) + M);
    const W = x1 - x0 + 1, H = y1 - y0 + 1;
    if (W < 2 || H < 2 || W * H > 200000) return [a, b];
    const idx = (p: P) => (Math.min(H - 1, Math.max(0, Math.round(p.y - 0.5) - y0))) * W + Math.min(W - 1, Math.max(0, Math.round(p.x - 0.5) - x0));
    const s = idx(a), t = idx(b);
    const dist = new Float32Array(W * H).fill(Infinity);
    const prev = new Int32Array(W * H).fill(-1);
    const done = new Uint8Array(W * H);
    // binary heap with lazy deletion
    let hk = new Float32Array(1024), hv = new Int32Array(1024), hn = 0;
    const push = (k: number, v: number) => {
      if (hn === hk.length) { const nk = new Float32Array(hn * 2); nk.set(hk); hk = nk; const nv = new Int32Array(hn * 2); nv.set(hv); hv = nv; }
      let i = hn++;
      while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
      hk[i] = k; hv[i] = v;
    };
    const pop = () => {
      const v = hv[0], lk = hk[--hn], lv = hv[hn];
      let i = 0;
      for (;;) { let c = 2 * i + 1; if (c >= hn) break; if (c + 1 < hn && hk[c + 1] < hk[c]) c++; if (hk[c] >= lk) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
      hk[i] = lk; hv[i] = lv;
      return v;
    };
    dist[s] = 0; push(0, s);
    const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], DL = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
    while (hn) {
      const u = pop();
      if (done[u]) continue;
      done[u] = 1;
      if (u === t) break;
      const ux = u % W, uy = (u - ux) / W;
      for (let k = 0; k < 8; k++) {
        const vx = ux + DX[k], vy = uy + DY[k];
        if (vx < 0 || vy < 0 || vx >= W || vy >= H) continue;
        const v = vy * W + vx;
        if (done[v]) continue;
        const e = 1 - G[(vy + y0) * this.gw + vx + x0] / 255;
        const nd = dist[u] + DL[k] * (e * e + 0.03);
        if (nd < dist[v]) { dist[v] = nd; prev[v] = u; push(nd, v); }
      }
    }
    if (prev[t] < 0 && s !== t) return [a, b];
    const path: P[] = [];
    for (let v = t; v >= 0; v = prev[v]) { const vx = v % W; path.push({ x: vx + x0 + 0.5, y: (v - vx) / W + y0 + 0.5 }); if (v === s) break; }
    path.reverse();
    return path;
  }

  /** Recompute the live path to `c`; long paths get anchors automatically. */
  private updateWire(c: P, auto = true) {
    const zoom = app.doc?.zoom || 1;
    const freq = Math.max(12, 45 / zoom);
    for (let guard = 0; guard < 8; guard++) {
      const a = this.pts[this.pts.length - 1];
      this.wire = this.liveWire(a, c);
      if (!auto || this.wire.length <= freq) return;
      const k = Math.floor(freq * 0.7);
      this.pts.push(...this.wire.slice(1, k + 1));
      this.anchors.push(this.pts.length - 1);
    }
  }

  private commitWire() {
    if (this.wire.length > 1) { this.pts.push(...this.wire.slice(1)); this.anchors.push(this.pts.length - 1); }
    this.wire = [];
  }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.pts.length) return;
    const v = app.viewport;
    const sp = this.pts.map(p => v.toScreen(p.x, p.y));
    const edit = this.editing || this.grab !== null;
    if (!edit && this.o.type === 'poly' && this.hoverPt) sp.push(v.toScreen(this.hoverPt.x, this.hoverPt.y));
    if (!edit && this.o.type === 'magnetic') for (const p of this.wire.slice(1)) sp.push(v.toScreen(p.x, p.y));
    if (sp.length < 2 && this.o.type === 'free') return;
    g.save();
    g.beginPath();
    g.moveTo(sp[0].x, sp[0].y);
    for (const p of sp.slice(1)) g.lineTo(p.x, p.y);
    g.lineWidth = 1;
    g.strokeStyle = '#fff'; g.stroke();
    g.setLineDash([4, 4]); g.strokeStyle = '#000'; g.stroke();
    g.setLineDash([]);
    const marks = this.o.type === 'free' ? [] : this.handles();
    // with Ctrl the points grow and the one under the cursor (or held) is marked: they can be dragged
    const r = edit ? 3.5 : 2, on = this.grab ?? this.hot;
    marks.forEach((m, i) => {
      const p = v.toScreen(m.x, m.y);
      g.fillStyle = edit && i === on ? '#5b8cff' : '#fff'; g.fillRect(p.x - r, p.y - r, 2 * r, 2 * r);
      g.strokeStyle = '#000'; g.strokeRect(p.x - r - 0.5, p.y - r - 0.5, 2 * r + 1, 2 * r + 1);
    });
    // highlight the first point when the path can be closed there
    const tip = sp[sp.length - 1];
    if (this.o.type !== 'free' && this.pts.length > 2 && Math.hypot(sp[0].x - tip.x, sp[0].y - tip.y) < 8) {
      g.beginPath(); g.arc(sp[0].x, sp[0].y, 6, 0, Math.PI * 2); g.strokeStyle = '#5b8cff'; g.lineWidth = 2; g.stroke();
    }
    g.restore();
  }

  options() {
    return [
      segmented<LassoType>([
        { value: 'free', icon: 'freeLasso', title: t('opt.lassoFree') },
        { value: 'magnetic', icon: 'magLasso', title: t('opt.lassoMag') },
        { value: 'poly', icon: 'polyLasso', title: t('opt.lassoPoly') },
      ], this.o.type, v => { this.cancel(); this.set('type', v); this.cursor = arrowBadgeCursor(this.typeIcon); app.viewport.updateCursor(); app.update('options'); }),
      sep(),
      modeButtons(this.o.mode, m => this.set('mode', m)),
      sep(),
      numberField({ label: t('opt.feather'), value: this.o.feather, min: 0, max: 250, unit: 'px', onChange: v => this.set('feather', v) }),
    ];
  }
}

function snap45(a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy);
  return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}
export { snap45 };

/* ---------------- Magic wand ---------------- */
interface WandOpts { mode: SelMode; tolerance: number; contiguous: boolean; allLayers: boolean; antialias: boolean }

export class WandTool extends SelectionTool<WandOpts> {
  readonly id = 'wand';
  readonly iconName = 'wand';
  readonly key = 'W';
  cursor = arrowBadgeCursor('wand');

  constructor() { super({ mode: 'new', tolerance: 32, contiguous: true, allLayers: false, antialias: true }); }

  protected beginShape(e: PEvent) {
    const d = app.doc!;
    const mode = modeFromEvent(e, this.o.mode);
    const l = d.active;
    // (without All Layers: the layer's pixels, the mask's greys when the mask is edited, a group's too)
    let img: ImageData | GrayImage;
    if (!this.o.allLayers && l && d.maskEdited) img = d.maskGray(l);
    else if (this.o.allLayers || !l || l.isGroup) {
      img = d.compositeRead().getImageData(0, 0, d.width, d.height);
    } else img = d.layerImageData(l);
    const box = { x0: 0, y0: 0, x1: 0, y1: 0 };
    const p = app.viewport.pixelAt(e.sx, e.sy), cov = floodMask(img, p.x, p.y, this.o.tolerance, this.o.contiguous, this.o.antialias, box);
    applySelection(Selection.fromAlphaArray(cov, d.width, d.height, box), mode);
  }

  options() {
    return [
      modeButtons(this.o.mode, m => this.set('mode', m)),
      sep(),
      numberField({ label: t('opt.tolerance'), value: this.o.tolerance, min: 0, max: 255, onChange: v => this.set('tolerance', v) }),
      checkbox(t('opt.antialias'), this.o.antialias, v => this.set('antialias', v)),
      checkbox(t('opt.contiguous'), this.o.contiguous, v => this.set('contiguous', v)),
      checkbox(t('opt.allLayers'), this.o.allLayers, v => this.set('allLayers', v)),
    ];
  }
}
