import { app } from '../app';
import { t } from '../i18n';
import { Tool, PEvent, type PointerPosition } from './tool';
import { Rect, normRect, alphaBounds } from '../core/util';
import { cropDocument } from '../core/ops';
import { Layer } from '../core/layer';
import type { Doc } from '../core/document';
import { warpMask } from '../core/maskpixels';
import { P, Quad, homography, applyH, pointInPoly, warp, rectQuad } from '../core/geom';
import { snapPointTo, snapRect, collectTargets, clearSmart, snapEnabled, smartLines, tol, Targets } from '../core/snap';
import { contentTargets, snapEdges } from '../core/contentbounds';
import { select, checkbox, iconButton, sep, labelled, isUndoKey } from '../ui/controls';
import { waitsForPress } from '../ui/viewport';
import { span, spacer, endGroup, textButton } from './transform';
import { convexQuad, cropCorner } from './transformgeometry';
import { css } from '../core/color';
import { arrowBadgeCursor } from '../ui/icons';
import { openDialog, confirmDialog } from '../ui/dialog';
import { el } from '../core/util';
import { evalNumber, numberInput } from '../ui/numexpr';
import { resizeDocument, docSizeProblem } from '../ui/docdialogs';
import { outpaintAfterCrop, outpaintArea, askOutpaint, type OutpaintChoice } from '../ui/aidialogs';
import { aiSettings, defaultFillMethod, FillMethod } from '../ai/cloud';
import { cloudOffered } from '../ai/cloudlist';
import { toast } from '../ui/dialog';
import { extendWithContent, confirmFillModel, fillMethodOptions } from '../ui/contentfill';
import { hasWebGpu } from '../ai/models';

/** A crop preset: an aspect ratio, or an exact size in pixels (the result is resampled to it). */
interface CropPreset { value: string; label: string; r: number; px?: { w: number; h: number }; custom?: boolean }

const RATIOS: CropPreset[] = [
  { value: 'free', label: '', r: 0 },
  { value: 'orig', label: '', r: -1 },
  { value: '1:1', label: '1 : 1', r: 1 },
  { value: '4:5', label: '4 : 5', r: 4 / 5 },
  { value: '3:2', label: '3 : 2', r: 3 / 2 },
  { value: '4:3', label: '4 : 3', r: 4 / 3 },
  { value: '16:9', label: '16 : 9', r: 16 / 9 },
];
const PX = (w: number, h: number, name: string): CropPreset => ({ value: `px:${w}x${h}`, label: `${w} × ${h} — ${name}`, r: w / h, px: { w, h } });
const PIXEL_PRESETS: CropPreset[] = [
  PX(1080, 1080, 'Instagram'),
  PX(1080, 1350, 'Instagram 4:5'),
  PX(1080, 1920, 'Stories / Reels'),
  PX(1200, 630, 'Facebook / Open Graph'),
  PX(1280, 720, 'HD'),
  PX(1920, 1080, 'Full HD'),
  PX(3840, 2160, '4K'),
  PX(2560, 1440, 'YouTube'),
  PX(1500, 500, 'X / Twitter'),
];

/** A preset the user saved (settings). */
interface SavedPreset { kind: 'ratio' | 'px'; w: number; h: number; name?: string }
const savedPresets = (): SavedPreset[] => app.settings.cropPresets || [];
/** A saved preset's value in the list (and in the tool's option): its numbers and name. */
const savedValue = (p: SavedPreset) => (p.kind === 'px' ? `cpx:${p.w}x${p.h}:${p.name || ''}` : `cr:${p.w}:${p.h}:${p.name || ''}`);

/** Saved user presets (settings). */
function customPresets(): CropPreset[] {
  return savedPresets().map(p => p.kind === 'px'
    ? { ...PX(p.w, p.h, p.name || t('opt.cropCustom')), value: savedValue(p), custom: true }
    : { value: savedValue(p), label: `${p.w} : ${p.h}${p.name ? ' — ' + p.name : ''}`, r: p.w / p.h, custom: true });
}
function allPresets(): CropPreset[] { return [...RATIOS, ...PIXEL_PRESETS, ...customPresets()]; }

/**
 * The fields of a saved preset, for Create New Preset and Edit Presets: its type, width and height (arithmetic works in
 * them) and name. Another type keeps the proportions: a size in pixels becomes its smallest ratio, a ratio a size
 * 1920 px on its longer side (numbers that large already stay). `read` gives the preset, or null with the field
 * that is not a valid size selected. `short`: the type's names as in the options bar's unit list.
 */
function presetFields(p: SavedPreset, short: boolean) {
  let kind = p.kind;
  const name = el('input', { class: 'text-input', type: 'text', value: p.name || '', maxlength: 60, placeholder: t(short ? 'opt.cropNameLabel' : 'opt.cropName'), title: t('opt.cropNameLabel') }) as HTMLInputElement;
  const w = numberInput(el('input', { class: 'text-input num', value: p.w, title: t('opt.cropWidth') }) as HTMLInputElement, 1);
  const h = numberInput(el('input', { class: 'text-input num', value: p.h, title: t('opt.cropHeight') }) as HTMLInputElement, 1);
  for (const i of [name, w, h]) i.addEventListener('keydown', e => e.stopPropagation());
  const by = el('span', { class: 'muted' }, kind === 'px' ? '×' : ':');
  const kindSel = select<'ratio' | 'px'>([
    { value: 'ratio', label: t(short ? 'opt.cropUnitRatio' : 'opt.cropKindRatio') }, { value: 'px', label: t(short ? 'opt.cropUnitPx' : 'opt.cropKindPx') },
  ], kind, v => {
    kind = v;
    by.textContent = v === 'px' ? '×' : ':';
    const a = evalNumber(w.value) ?? 0, b = evalNumber(h.value) ?? 0;
    if (!(a > 0 && b > 0)) return;
    const A = Math.round(a), B = Math.round(b);
    if (v === 'ratio') { if (A && B) { const g = gcd(A, B); w.value = String(A / g); h.value = String(B / g); } }
    else if (Math.max(a, b) < 50) { const s = 1920 / Math.max(a, b); w.value = String(Math.round(a * s)); h.value = String(Math.round(b * s)); }
  });
  /** a size in whole pixels (up to 30000, as in Image Size), a ratio to two decimals (2.39 : 1) */
  const num = (i: HTMLInputElement) => {
    const n = evalNumber(i.value) ?? NaN;
    const v = kind === 'px' ? Math.round(n) : Math.round(n * 100) / 100;
    return v > 0 && (kind === 'ratio' || v <= 30000) ? v : NaN;
  };
  const read = (): SavedPreset | null => {
    const W = num(w), H = num(h);
    const bad = !(W > 0) ? w : !(H > 0) ? h : null;
    if (bad) { bad.focus(); bad.select(); return null; }
    return { kind, w: W, h: H, name: name.value.trim() || undefined };
  };
  return { name, w, h, by, kindSel, read };
}

/**
 * `ratio`: the chosen preset, or 'custom': the numbers typed in the options bar (customKind says whether they
 * are an aspect ratio or a size in pixels), used at once without saving a preset.
 */
interface CropOpts {
  ratio: string; portrait: boolean; deletePixels: boolean; fill: 'transparent' | 'bg' | 'content' | 'ai';
  customKind: 'ratio' | 'px'; customW: number; customH: number;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
/** Delete or Backspace alone (with Alt or Ctrl they fill with a colour). */
const plainDelete = (e: KeyboardEvent) => (e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey;

/** What the layers have beyond the canvas (`r`, all of it) is cut away; the guides stay where they are, in their colours. */
function trimToCanvas(d: Doc, r: Rect) {
  const g = d.guides, c = d.guideColors;
  cropDocument(d, r, true);
  d.guides = g; d.guideColors = c;
}

export class CropTool extends Tool<CropOpts> {
  readonly id = 'crop';
  readonly iconName = 'crop';
  readonly key = 'C';
  cursor = arrowBadgeCursor('crop');
  private rect: Rect | null = null;
  private docId = -1;
  /** The size the picture had when the frame was looked at last. */
  private docSize = '';
  /** `last`: the drag's latest pointer event, which Shift and Alt pressed or let go apply to at once. */
  private drag: { mode: 'new' | 'move' | 'handle'; h?: [number, number]; start: P; r: Rect; last?: PEvent } | null = null;
  /** Last free-mode orientation swap, so turning back before editing restores the exact frame without drift. */
  private swapped: { doc: number; from: Rect; to: Rect } | null = null;

  constructor() { super({ ratio: 'free', portrait: false, deletePixels: true, fill: 'transparent', customKind: 'ratio', customW: 3, customH: 2 }); }

  /** (after a crop or Esc there is no frame: a new one is drawn) */
  get hintKey() { return this.rect ? 'hint.crop' : 'hint.crop.none'; }

  activate() { this.reset(); }
  private reset() {
    const d = app.doc;
    this.rect = d ? { x: 0, y: 0, w: d.width, h: d.height } : null;
    this.docId = d?.id ?? -1;
    this.swapped = null;
    // start with the largest centered frame of the chosen aspect ratio
    if (d && this.ratio()) this.fitRatio();
    app.update('overlay', 'options');
  }
  /**
   * Is there a document; resets the frame when the document changed. When its size did by something else (Image Size, a
   * turn, Undo), the frame there is stands along the picture's edges again. `rect` may be null after Esc.
   */
  private ensure() {
    const d = app.doc;
    if (!d) return false;
    const size = `${d.width}×${d.height}`;
    if (this.docId !== d.id) this.reset();
    // (without asking for a redraw: one is under way, and a field of the bar would lose the keyboard with another)
    else if (this.rect && this.docSize !== size) { this.rect = { x: 0, y: 0, w: d.width, h: d.height }; this.swapped = null; this.fitFrame(); }
    this.docSize = size;
    return true;
  }

  /** The frame as it is now (document pixels), or null when there is none. */
  frame(): Rect | null { return this.rect ? { ...this.rect } : null; }

  /** What the frame's proportions follow: the preset's ratio or size in pixels, and the orientation. */
  frameShape(): string {
    const p = this.preset();
    return JSON.stringify([p?.r ?? 0, p?.px ?? null, this.o.portrait]);
  }

  /**
   * The options were replaced (settings imported) while the frame is up: when its proportions changed (`before` was
   * frameShape then), the frame of the new ones, as on choosing the preset; the same ones keep the frame.
   */
  optionsReplaced(before: string) {
    if (this.frameShape() !== before && this.rect) this.fitRatio();
  }

  /** Remove the crop frame (Esc / Cancel); a new one can be drawn by dragging. */
  private clear() { this.rect = null; this.drag = null; this.swapped = null; app.update('overlay', 'options'); }

  private preset(): CropPreset | undefined {
    if (this.o.ratio === 'custom') {
      const { customW: w, customH: h, customKind: k } = this.o;
      return { value: 'custom', label: t('opt.cropCustomValues'), r: w / h, px: k === 'px' ? { w, h } : undefined };
    }
    return allPresets().find(x => x.value === this.o.ratio);
  }

  /**
   * What the width and height fields show: the typed numbers, the chosen preset's ratio or size (turned
   * with the orientation), or with no constraint the frame's size in pixels.
   */
  private fieldValues(): { w: number; h: number; kind: 'ratio' | 'px' } {
    const d = app.doc;
    const o = this.o;
    if (o.ratio === 'custom') return { w: o.customW, h: o.customH, kind: o.customKind };
    const p = this.preset();
    const turn = (w: number, h: number, kind: 'ratio' | 'px') => (o.portrait ? { w: h, h: w, kind } : { w, h, kind });
    if (p?.px) return turn(p.px.w, p.px.h, 'px');
    if (p && p.r === -1 && d) { const g = gcd(d.width, d.height) || 1; return turn(d.width / g, d.height / g, 'ratio'); }
    if (p && p.r > 0) {
      const m = /^(?:cr:)?(\d+(?:\.\d+)?)[:](\d+(?:\.\d+)?)/.exec(p.value);
      if (m) return turn(+m[1], +m[2], 'ratio');
    }
    const r = this.rect ?? (d ? { x: 0, y: 0, w: d.width, h: d.height } : { x: 0, y: 0, w: 1, h: 1 });
    return { w: Math.round(r.w), h: Math.round(r.h), kind: 'px' };
  }

  /**
   * Numbers typed in the options bar: an aspect ratio gives the largest frame of it in the middle (as a
   * preset does); a size in pixels gives a frame of exactly that many image pixels around the frame's centre
   * (resized later, the result is scaled to that size on Apply, as with the pixel presets). The bar is left to the
   * caller: drawn anew, or set in place (see options).
   */
  private setCustom(kind: 'ratio' | 'px', w: number, h: number) {
    if (!(w > 0 && h > 0)) return;
    // (a size in pixels up to 30000, as in Image Size)
    if (kind === 'px') { w = Math.min(30000, w); h = Math.min(30000, h); }
    this.o.customKind = kind; this.o.customW = w; this.o.customH = h;
    this.o.portrait = false;
    this.set('ratio', 'custom');
    const d = app.doc;
    if (kind === 'px' && d) {
      const c = this.rect ? { x: this.rect.x + this.rect.w / 2, y: this.rect.y + this.rect.h / 2 } : { x: d.width / 2, y: d.height / 2 };
      this.rect = roundRect({ x: c.x - w / 2, y: c.y - h / 2, w, h });
    } else this.fitFrame();
    app.update('overlay');
  }

  /** The width × height fields and the unit, in the options bar. `taken`: a number typed in them has been taken. */
  private sizeFields(taken: () => void): HTMLElement {
    const v = this.fieldValues();
    const field = (side: 'w' | 'h', tip: string) => {
      const i = el('input', { class: 'num-input', type: 'text', style: { width: 'calc(40px * var(--text-k, 1))' } }) as HTMLInputElement;
      let shown = '';
      const show = () => { i.value = shown = String(+this.fieldValues()[side].toFixed(2)); };
      show();
      i.addEventListener('change', () => {
        const n = evalNumber(i.value), v = this.fieldValues();
        if (n !== null && n > 0) { v[side] = v.kind === 'px' ? Math.round(n) : n; this.setCustom(v.kind, v.w, v.h); taken(); }
        W.show(); H.show();
      });
      i.addEventListener('keydown', e => {
        // (Undo and Redo are the editor's while nothing is typed, as in a number field)
        if (isUndoKey(e) && i.value === shown) return;
        if (e.key === 'Enter') { e.preventDefault(); i.blur(); }
        e.stopPropagation();
      });
      return { box: el('div', { class: 'num-box crop-num', title: tip }, i), show };
    };
    const kindSel = select<'ratio' | 'px'>([{ value: 'ratio', label: t('opt.cropUnitRatio') }, { value: 'px', label: t('opt.cropUnitPx') }], v.kind, k => {
      // the same frame, its numbers in the other unit: its size in pixels, or that size as the smallest ratio
      const r = this.rect;
      const d = app.doc;
      const fw = Math.round(r?.w ?? d?.width ?? 1), fh = Math.round(r?.h ?? d?.height ?? 1);
      if (k === 'px') this.setCustom('px', fw, fh);
      else { const g = gcd(fw, fh) || 1; this.setCustom('ratio', fw / g, fh / g); }
      app.update('options');
    });
    const W = field('w', t('opt.cropWidth')), H = field('h', t('opt.cropHeight'));
    return el('div', { class: 'crop-size' }, W.box, el('span', { class: 'muted' }, v.kind === 'ratio' ? ':' : '×'), H.box, kindSel);
  }

  private ratio(): number {
    const r = this.preset()?.r ?? 0;
    const d = app.doc!;
    let v = r === -1 ? d.width / d.height : r;
    if (v && this.o.portrait) v = 1 / v;
    return v;
  }

  private handleAt(e: PointerPosition): [number, number] | null {
    const r = this.rect;
    if (!r) return null;
    const v = app.viewport;
    for (const hx of [-1, 0, 1]) for (const hy of [-1, 0, 1]) {
      if (!hx && !hy) continue;
      const p = v.toScreen(r.x + (hx + 1) / 2 * r.w, r.y + (hy + 1) / 2 * r.h);
      if (Math.hypot(p.x - e.sx, p.y - e.sy) < 9) return [hx, hy];
    }
    return null;
  }

  cursorAt(e: PointerPosition) {
    if (!this.ensure()) return this.cursor;
    const h = this.drag ? this.drag.h : this.handleAt(e);
    const r = this.rect;
    const inside = this.drag ? this.drag.mode === 'move' : !!r && e.x > r.x && e.y > r.y && e.x < r.x + r.w && e.y < r.y + r.h;
    if (!h) return inside ? 'move' : this.cursor;
    if (!h[0] || !h[1]) return h[0] ? 'ew-resize' : 'ns-resize';
    return h[0] === h[1] ? 'nwse-resize' : 'nesw-resize';
  }

  /**
   * What the frame's edges stick to: the picture's edges, its middle and the guides, and where the picture's content
   * ends when it has transparent margins (the outermost pixels of all the visible layers together that are not
   * transparent), so that the margins can be cut off exactly.
   */
  private targets(): Targets {
    const tg = collectTargets();
    if (!snapEnabled()) return tg;
    const c = contentTargets(app.doc!);
    return { xs: [...tg.xs, ...c.xs], ys: [...tg.ys, ...c.ys] };
  }

  down(e: PEvent) {
    if (!this.ensure()) return;
    const h = this.handleAt(e);
    const r = this.rect;
    const inside = !!r && e.x > r.x && e.y > r.y && e.x < r.x + r.w && e.y < r.y + r.h;
    const start = h || inside ? { x: e.x, y: e.y } : snapPointTo(e.x, e.y, this.targets());
    this.drag = { mode: h ? 'handle' : inside ? 'move' : 'new', h: h || undefined, start, r: r ? { ...r } : { x: start.x, y: start.y, w: 0, h: 0 } };
  }

  move(e: PEvent) {
    const dr = this.drag;
    if (!dr || !app.doc) return;
    dr.last = e;
    const tg = this.targets();
    const p = snapPointTo(e.x, e.y, tg);
    const ratio = this.ratio() || (e.shift ? (dr.mode === 'new' ? 1 : dr.r.w / dr.r.h) : 0);
    if (dr.mode === 'move') {
      // moved whole, the frame's edges (and middle) stick to the picture's edges, middle and guides within a few
      // screen pixels, so a frame as wide or as high as the picture is easy to place exactly; it can go past them
      const r0 = { ...dr.r, x: dr.r.x + e.x - dr.start.x, y: dr.r.y + e.y - dr.start.y };
      const s = snapRect(r0, collectTargets());
      // its edges (not its middle) stick to where the picture's content ends as well, each way to whichever is nearer
      if (snapEnabled()) {
        const c = snapEdges(r0, contentTargets(app.doc), tol());
        for (const axis of ['x', 'y'] as const) {
          const near = c[axis], key = axis === 'x' ? 'dx' : 'dy';
          const i = smartLines.findIndex(l => l[axis] !== undefined);
          if (!near || (i >= 0 && Math.abs(s[key]) <= Math.abs(near.d))) continue;
          s[key] = near.d;
          if (i >= 0) smartLines.splice(i, 1);
          smartLines.push({ [axis]: near.t });
        }
      }
      this.rect = { ...dr.r, x: Math.round(r0.x + s.dx), y: Math.round(r0.y + s.dy) };
    } else if (dr.mode === 'new') {
      let w = p.x - dr.start.x, h = p.y - dr.start.y;
      if (ratio) {
        const byW = Math.abs(w) / ratio > Math.abs(h);
        if (byW) h = Math.sign(h || 1) * Math.abs(w) / ratio; else w = Math.sign(w || 1) * Math.abs(h) * ratio;
        // the edge the ratio sets sticks to the picture's edges, middle and guides too, as with a corner handle
        // (unless the pointer's own edge has stuck to something)
        if (snapEnabled() && !smartLines.some(s => s[byW ? 'x' : 'y'] !== undefined)) {
          const T = tol();
          const o = byW ? dr.start.y : dr.start.x, cur = byW ? h : w;
          let best: { d: number; t: number } | null = null;
          for (const t of byW ? tg.ys : tg.xs) {
            const dd = Math.abs(t - (o + cur)), size = t - o;
            // (the pointer's edge moves with it: by no more than ordinary snapping would move an edge, about)
            const moves = byW ? Math.abs(size - cur) * ratio : Math.abs(size - cur) / ratio;
            if (dd <= T && moves <= 2 * T && size * cur > 0 && (!best || dd < best.d)) best = { d: dd, t };
          }
          if (best) {
            if (byW) { h = best.t - o; w = Math.sign(w || 1) * Math.abs(h) * ratio; smartLines.push({ y: best.t }); }
            else { w = best.t - o; h = Math.sign(h || 1) * Math.abs(w) / ratio; smartLines.push({ x: best.t }); }
          }
        }
      }
      // (Alt: drawn from the centre, where the press was)
      const [ox, oy] = e.alt ? [w, h] : [0, 0];
      this.rect = roundRect(normRect(dr.start.x - ox, dr.start.y - oy, dr.start.x + w, dr.start.y + h));
      this.keepTrueLines();
    } else {
      const [hx, hy] = dr.h!;
      let x0 = dr.r.x, y0 = dr.r.y, x1 = dr.r.x + dr.r.w, y1 = dr.r.y + dr.r.h;
      const cx = dr.r.x + dr.r.w / 2, cy = dr.r.y + dr.r.h / 2;
      // Alt: about the frame's centre, the opposite edge goes the other way by as much (the pointer's edge on a whole
      // pixel, so that the opposite one is on one too and the centre stays exactly where it is)
      if (e.alt) { p.x = Math.round(p.x); p.y = Math.round(p.y); }
      if (hx < 0) x0 = p.x; if (hx > 0) x1 = p.x;
      if (hy < 0) y0 = p.y; if (hy > 0) y1 = p.y;
      if (e.alt) {
        if (hx < 0) x1 = 2 * cx - x0; if (hx > 0) x0 = 2 * cx - x1;
        if (hy < 0) y1 = 2 * cy - y0; if (hy > 0) y0 = 2 * cy - y1;
      }
      /** the ways the frame keeps its middle: across the handle's own way, and with Alt both */
      const midX = !hx || e.alt, midY = !hy || e.alt;
      /** the edges the ratio moves have stuck to something (their lines are shown) */
      let derived = false;
      if (ratio) {
        let w = x1 - x0, h = y1 - y0;
        // the dragged edge sets the size; at a corner the longer way does
        const byW = !hy || (!!hx && Math.abs(w) / ratio > Math.abs(h));
        // (a corner exactly on the fixed corner's line keeps the frame on its side: the other way's sign was taken as +)
        if (!hy) h = w / ratio; else if (!hx) w = h * ratio; else if (byW) h = Math.abs(w) / ratio * (Math.sign(h) || 1); else w = Math.abs(h) * ratio * (Math.sign(w) || 1);
        const place = () => {
          if (midX) { x0 = cx - w / 2; x1 = cx + w / 2; } else if (hx < 0) x0 = x1 - w; else x1 = x0 + w;
          if (midY) { y0 = cy - h / 2; y1 = cy + h / 2; } else if (hy < 0) y0 = y1 - h; else y1 = y0 + h;
        };
        place();
        // The edges the ratio moves stick to the picture's edges, middle and guides too (dragging the top, the
        // sides): unless the dragged edge itself has stuck to one, the size is set so that the nearest of them
        // lands on its target
        const dragAxis = byW ? 'x' : 'y';
        if (snapEnabled() && !smartLines.some(s => s[dragAxis] !== undefined)) {
          const T = tol();
          let best: { d: number; size: number; line: { x?: number; y?: number } } | null = null;
          const tryEdge = (edge: number, targets: number[], toSize: (t: number) => number, axis: 'x' | 'y', cur: number) => {
            for (const t of targets) {
              const dd = Math.abs(t - edge), size = toSize(t);
              // the dragged edge moves with it, the more the wider the ratio: no further than ordinary snapping
              // would move an edge, about (at 16:9 the frame jumped some 25 screen pixels past the pointer)
              // (with Alt it takes half of that, the opposite edge the other half)
              const moves = (axis === 'x' ? Math.abs(size - cur) / ratio : Math.abs(size - cur) * ratio) / (e.alt ? 2 : 1);
              if (dd <= T && moves <= 2 * T && size * cur > 0 && (!best || dd < best.d)) best = { d: dd, size, line: axis === 'x' ? { x: t } : { y: t } };
            }
          };
          if (!byW && midX) { tryEdge(x0, tg.xs, t => 2 * (cx - t), 'x', w); tryEdge(x1, tg.xs, t => 2 * (t - cx), 'x', w); }
          else if (byW && midY) { tryEdge(y0, tg.ys, t => 2 * (cy - t), 'y', h); tryEdge(y1, tg.ys, t => 2 * (t - cy), 'y', h); }
          else if (byW) tryEdge(hy < 0 ? y0 : y1, tg.ys, t => (hy < 0 ? y1 - t : t - y0), 'y', h);
          else tryEdge(hx < 0 ? x0 : x1, tg.xs, t => (hx < 0 ? x1 - t : t - x0), 'x', w);
          const b = best as { d: number; size: number; line: { x?: number; y?: number } } | null;
          if (b) {
            if (b.line.x !== undefined) { w = b.size; h = hx && hy ? Math.abs(w) / ratio * (Math.sign(h) || 1) : w / ratio; }
            else { h = b.size; w = hx && hy ? Math.abs(h) * ratio * (Math.sign(w) || 1) : h * ratio; }
            place();
            derived = true;
            // the lines shown: the edges the frame now sticks to (both sides of a centred one)
            smartLines.length = 0;
            const on = (v: number, ts: number[]) => ts.some(t => Math.abs(t - v) < 0.5);
            if (b.line.x !== undefined) { for (const v of [x0, x1]) if (on(v, tg.xs)) smartLines.push({ x: v }); }
            else for (const v of [y0, y1]) if (on(v, tg.ys)) smartLines.push({ y: v });
          }
        }
      }
      // a side handle moves its own edge only: no line for where the pointer is the other way
      if ((!hx || !hy) && !derived) {
        const other = hx ? 'y' : 'x';
        for (let i = smartLines.length - 1; i >= 0; i--) if (smartLines[i][other] !== undefined) smartLines.splice(i, 1);
      }
      this.rect = roundRect(normRect(x0, y0, x1, y1));
      this.keepTrueLines();
    }
    app.update('overlay', 'options');
  }

  /** Only the snapping lines the frame's edges really lie on (a ratio moves one way's edge away from where the pointer stuck). */
  private keepTrueLines() {
    const fr = this.rect;
    if (!fr) return;
    // (the frame is in whole pixels: a guide at a fraction of one counts where it rounds to)
    const onX = (v: number) => Math.round(v) === fr.x || Math.round(v) === fr.x + fr.w;
    const onY = (v: number) => Math.round(v) === fr.y || Math.round(v) === fr.y + fr.h;
    for (let i = smartLines.length - 1; i >= 0; i--) {
      const s = smartLines[i];
      if ((s.x !== undefined && !onX(s.x)) || (s.y !== undefined && !onY(s.y))) smartLines.splice(i, 1);
    }
  }

  up() {
    // a click without dragging on empty space leaves no frame
    if (this.drag?.mode === 'new' && this.rect && (this.rect.w < 2 || this.rect.h < 2)) this.rect = null;
    this.drag = null; clearSmart(); app.update('overlay', 'options');
  }

  dblclick() { this.apply(); }

  /**
   * Shift (the proportions) or Alt (about the centre) pressed or let go while the frame is dragged: worked out again
   * where the pointer is, without waiting for the mouse to move.
   */
  private keyChanged(e: KeyboardEvent) {
    const last = this.drag?.last;
    if (last && !e.repeat && (e.key === 'Shift' || e.key === 'Alt')) this.move({ ...last, shift: e.shiftKey, alt: e.altKey });
  }
  keyup(e: KeyboardEvent) { this.keyChanged(e); }

  keydown(e: KeyboardEvent) {
    this.keyChanged(e);
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { if (this.rect) { this.clear(); return true; } return false; }
    // (with a frame on the picture Delete and Backspace delete nothing, neither the frame nor the layer under it;
    // Alt and Ctrl with them still fill)
    if (plainDelete(e) && this.ensure() && this.rect) return true;
    // arrows move the frame by a screen pixel, with Shift by ten: in image pixels at the
    // current zoom, so the frame moves visibly on a large picture too, and never by less than one image pixel
    const k = e.key;
    if (this.rect && !this.drag && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(k) && !e.ctrlKey && !e.altKey) {
      const n = Math.max(1, Math.round((e.shiftKey ? 10 : 1) / app.viewport.deviceZoom()));
      this.rect = { ...this.rect, x: this.rect.x + (k === 'ArrowLeft' ? -n : k === 'ArrowRight' ? n : 0), y: this.rect.y + (k === 'ArrowUp' ? -n : k === 'ArrowDown' ? n : 0) };
      app.update('overlay', 'options');
      return true;
    }
    return false;
  }

  loadOptions(saved: any) {
    super.loadOptions(saved);
    // (an extension no longer offered, saved by an earlier build: the default)
    if (!['transparent', 'bg', 'content', ...(cloudOffered().length ? ['ai'] : [])].includes(this.o.fill)) this.o.fill = 'transparent';
  }

  /** what the window of «Extend with AI» was answered with for this frame: the crop goes ahead */
  private aiChoice: OutpaintChoice | null = null;
  /** the content-aware fill's model that is downloaded, or whose download was accepted: the crop goes ahead with it */
  private modelConfirmed: FillMethod | null = null;
  /** the latest Apply that checks for the model: an earlier one still checking gives way to it */
  private modelAsk = 0;

  apply() {
    if (!this.ensure()) return;
    const d = app.doc!;
    const r = this.rect;
    if (!r || r.w < 1 || r.h < 1) return;
    // pixel preset: the result is scaled to the exact size (portrait swaps width and height)
    const px = this.preset()?.px;
    // (in whole pixels, at least one: a stored size of 640.5 × 0.5 gave the picture a size it could not be saved with)
    const whole1 = (v: number) => Math.max(1, Math.round(v));
    const W = px ? whole1(this.o.portrait ? px.h : px.w) : d.width, H = px ? whole1(this.o.portrait ? px.w : px.h) : d.height;
    // the frame is the whole image: nothing to cut, but a pixel preset still changes the size (4K → Full HD)
    const whole = r.x === 0 && r.y === 0 && r.w === d.width && r.h === d.height;
    // With Delete Cropped Pixels a whole frame still cuts away what layers have beyond the canvas (kept by
    // Canvas Size or a move), before a pixel preset resizes the picture
    const beyond = (s: { x: number; y: number; w: number; h: number } | null) => !!s && (s.x < 0 || s.y < 0 || s.x + s.w > d.width || s.y + s.h > d.height);
    // (only when something shows there: a layer merely reaching past the edge, transparent there, adds no step)
    const shows = (l: { isGroup: boolean; content: { x: number; y: number; w: number; h: number; canvas: HTMLCanvasElement } }) => {
      if (l.isGroup || !beyond(l.content)) return false;
      const ab = alphaBounds(l.content.canvas);
      return !!ab && beyond({ x: l.content.x + ab.x, y: l.content.y + ab.y, w: ab.w, h: ab.h });
    };
    const trim = whole && this.o.deletePixels && d.layers.some(shows);
    // the same picture comes out: the frame goes as after any crop, so Apply visibly finishes the crop, instead of
    // the frame staying as if Apply had not been pressed
    if (whole && d.width === W && d.height === H) {
      if (trim) {
        trimToCanvas(d, r);
        app.commit('tool.crop', d);
      }
      this.rect = null; this.drag = null; app.update('overlay', 'options');
      return;
    }
    // a frame dragged or typed beyond what a picture can be (or a pixel preset that large): said, the frame stays
    const why = docSizeProblem(Math.round(r.w), Math.round(r.h), d) ?? (px ? docSizeProblem(W, H, d) : null);
    if (why) { toast(why, 'error', 6000); return; }
    const extends_ = r.x < 0 || r.y < 0 || r.x + r.w > d.width || r.y + r.h > d.height;
    // AI outpainting: the service, what it is to draw and the price are settled before the crop is made (cancelled, the
    // frame stays as it was). Where nothing is left to draw (the frame goes beyond the canvas by less than a pixel, or
    // the layers have picture all over there), it is a crop like any other
    const choice = this.aiChoice, ai = extends_ && this.o.fill === 'ai' ? outpaintArea(d, r, px ? W : 0, px ? H : 0) : null;
    if (extends_ && this.o.fill === 'ai' && !ai) { toast(t('ai.outpaintNothing'), 'error', 6000); return; }
    if (ai?.left && !choice) {
      void askOutpaint(d, ai).then(c => {
        if (!c || this.rect !== r || app.doc !== d) return;
        this.aiChoice = c;
        try { this.apply(); } finally { this.aiChoice = null; }
      });
      return;
    }
    // content-aware by a local model not downloaded yet: the download is accepted before the crop is made (not asked
    // when the picture is empty: nothing to take the fill from, which the fill says at once)
    const method = defaultFillMethod();
    if (extends_ && this.o.fill === 'content' && method !== 'patch' && this.modelConfirmed !== method && alphaBounds(d.composite())) {
      // (still the latest Apply, the crop still the tool, with the same frame, document and method; otherwise
      // nothing is asked, or done)
      const ask = ++this.modelAsk;
      const same = () => ask === this.modelAsk && app.tool === this && this.rect === r && app.doc === d && this.o.fill === 'content' && defaultFillMethod() === method;
      // (should the check fail all the same: nothing is done, and the next Apply asks again)
      void confirmFillModel(method, same).catch(() => false).then(ok => {
        if (!ok || !same()) return;
        this.modelConfirmed = method;
        try { this.apply(); } finally { this.modelConfirmed = null; }
      });
      return;
    }
    const rr = { ...r };
    // the view keeps its zoom, and what is left of the picture stays where it was on the screen
    const z = d.zoom, sx = d.panX + rr.x * z, sy = d.panY + rr.y * z;
    // where the old picture lands in the cropped document (cropDocument rounds the frame the same way)
    const inner = { x: -Math.round(r.x), y: -Math.round(r.y), w: d.width, h: d.height };
    if (!whole) cropDocument(d, r, this.o.deletePixels);
    // (a whole-frame trim keeps the guides, which the resize to the preset then scales)
    else if (trim) trimToCanvas(d, r);
    if (extends_ && this.o.fill === 'bg') {
      const l = new Layer('raster', t('layers.background'), d.width, d.height);
      const g = l.content.ctx; g.fillStyle = css(app.bg); g.fillRect(0, 0, d.width, d.height);
      d.root.children.unshift(l); l.parent = d.root;
      if (d.root.children[1]) d.root.children[1].clipped = false;
    }
    const finish = () => {
      if (px && (d.width !== W || d.height !== H)) resizeDocument(d, W, H, 'auto');
      // (after the content-aware fill another document may have been opened meanwhile, from outside)
      app.commit('tool.crop', d);
      app.viewport.place(z, sx, sy, d);
      // done: the frame goes (a new one is dragged out, or a preset puts one); it used to come back at once
      // around the whole picture, as if the crop were still waiting
      this.rect = null; this.drag = null; this.docId = d.id;
      app.update('overlay', 'options');
      // AI outpainting of the new area as its own history step, at the size the picture has now (a preset's too)
      if (ai && choice) void outpaintAfterCrop(ai.old, choice);
    };
    // the new area is filled from the picture before the crop goes into History, in the same step (the
    // progress window holds the editor meanwhile; cancelled, the area stays transparent). Should the fill fail,
    // the crop is made already: it still goes into History, its new area transparent, and the error is said
    if (extends_ && this.o.fill === 'content') {
      this.rect = null;
      void extendWithContent(d, inner, method)
        .catch((e: any) => { console.error(e); toast(`${t('app.error')}: ${e?.message || e}`, 'error', 5000); })
        .then(finish);
      return;
    }
    finish();
  }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.ensure() || !this.rect) return;
    const v = app.viewport;
    const r = this.rect;
    const a = v.toScreen(r.x, r.y), b = v.toScreen(r.x + r.w, r.y + r.h);
    g.save();
    g.beginPath(); g.rect(0, 0, v.w, v.h); g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    g.fillStyle = 'rgba(0,0,0,0.55)'; g.fill('evenodd');
    // every line has a dark edge under the white one: the frame stays visible on white and on black
    const twice = (path: () => void, width: number, white: string) => {
      g.beginPath(); path();
      g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = width + 2; g.stroke();
      g.strokeStyle = white; g.lineWidth = width; g.stroke();
    };
    twice(() => {
      for (let i = 1; i < 3; i++) {
        const x = Math.round(a.x + (b.x - a.x) * i / 3) + 0.5, y = Math.round(a.y + (b.y - a.y) * i / 3) + 0.5;
        g.moveTo(x, a.y); g.lineTo(x, b.y); g.moveTo(a.x, y); g.lineTo(b.x, y);
      }
    }, 1, 'rgba(255,255,255,0.5)');
    twice(() => g.rect(a.x + 0.5, a.y + 0.5, b.x - a.x - 1, b.y - a.y - 1), 1, '#fff');
    // corner brackets
    const L = 14;
    const corners: [number, number, number, number][] = [[a.x, a.y, 1, 1], [b.x, a.y, -1, 1], [b.x, b.y, -1, -1], [a.x, b.y, 1, -1]];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    twice(() => {
      for (const [x, y, sx, sy] of corners) { g.moveTo(x + sx * L, y + sy * 1.5); g.lineTo(x + sx * 1.5, y + sy * 1.5); g.lineTo(x + sx * 1.5, y + sy * L); }
      g.moveTo(mx - L / 2, a.y + 1.5); g.lineTo(mx + L / 2, a.y + 1.5);
      g.moveTo(mx - L / 2, b.y - 1.5); g.lineTo(mx + L / 2, b.y - 1.5);
      g.moveTo(a.x + 1.5, my - L / 2); g.lineTo(a.x + 1.5, my + L / 2);
      g.moveTo(b.x - 1.5, my - L / 2); g.lineTo(b.x - 1.5, my + L / 2);
    }, 3, '#fff');
    g.restore();
  }

  options() {
    const method = this.methodSelect(), presets = this.presetSelect();
    // what goes by the numbers in the fields: the buttons of a preset of one's own and, with a ratio, the frame's size
    // in pixels
    const beside = el('span', { style: { display: 'contents' } });
    const showBeside = () => {
      const r = this.rect;
      beside.replaceChildren(
        ...(this.preset()?.custom ? [
          iconButton('pencil', t('opt.cropEdit'), () => this.editPresetsDialog()),
          iconButton('trash', t('opt.cropDelete'), () => this.deletePreset()),
        ] : []),
        ...(r && this.fieldValues().kind === 'ratio' ? [span(`${Math.round(r.w)} × ${Math.round(r.h)} ${t('dlg.px')}`)] : []));
    };
    showBeside();
    // (a number typed changes only what goes by it, in place: the bar, drawn anew as the field was left for the other one
    // or by a press on Apply, took that one away with the number typed in it next, or the button before its click. Once
    // that press is over, as the list, wider now, would move what is pressed from under the mouse)
    const taken = () => {
      if (waitsForPress([app.optionsbar.el], () => setTimeout(taken))) return;
      if (presets.value !== 'custom') { presets.options[RATIOS.length - 1].after(el('option', { value: 'custom' }, t('opt.cropCustomValues'))); presets.value = 'custom'; }
      showBeside();
    };
    return [
      presets,
      this.sizeFields(taken),
      iconButton('leftright', t('opt.swapRatio'), () => {
        // typed numbers are swapped themselves; a preset turns; with no constraint the frame itself turns
        if (this.o.ratio === 'custom') { this.setCustom(this.o.customKind, this.o.customH, this.o.customW); app.update('options'); return; }
        if (!this.ratio()) { this.turnFrame(); return; }
        this.set('portrait', !this.o.portrait); this.fitRatio();
      }),
      beside,
      sep(),
      checkbox(t('opt.deleteCropped'), this.o.deletePixels, v => this.set('deletePixels', v)),
      labelled(t('opt.extend'), this.extendSelect(method), method),
      endGroup(textButton(t('dlg.cancel'), () => this.clear()), textButton(t('opt.apply'), () => this.apply(), true)),
    ];
  }

  /**
   * What the area the crop adds is filled with. The method list next to it is there only for the content-aware
   * extension: shown and hidden in place, so that a list changed from the keyboard keeps the focus (a redrawn bar
   * would drop it, and the next arrow key would move the frame).
   */
  private extendSelect(method: HTMLElement) {
    const showMethod = (v: CropOpts['fill']) => { method.style.display = v === 'content' ? '' : 'none'; };
    showMethod(this.o.fill);
    return select<CropOpts['fill']>([
      { value: 'transparent', label: t('opt.extendTransparent') }, { value: 'bg', label: t('opt.extendBg') },
      { value: 'content', label: t('opt.extendContent') },
      ...(cloudOffered().length ? [{ value: 'ai' as const, label: t('opt.extendAi') }] : []),
    ], this.o.fill, v => { this.set('fill', v); showMethod(v); }, 'fit');
  }

  /**
   * The content-aware extension's method, next to it: the same setting as Edit → Fill's. Each list is as wide as
   * its choice, so that the bar keeps to one row on a common screen.
   */
  private methodSelect() {
    const tip = (m: FillMethod) => t('fill.method.' + m + 'Desc') + (m === 'lama' && !hasWebGpu() ? ' ' + t('fill.lamaCpuNote') : '');
    const s = select<FillMethod>(fillMethodOptions(), defaultFillMethod(), v => { aiSettings().fillMethod = v; app.saveSettings(); s.title = tip(v); }, 'fit');
    s.title = tip(defaultFillMethod());
    return s;
  }

  /** Ratios, sizes in pixels, the user's own presets, "Create New Preset" and (with presets of one's own) "Edit Presets". */
  private presetSelect() {
    const lab = (x: CropPreset) => x.value === 'free' ? t('opt.ratioFree') : x.value === 'orig' ? t('opt.ratioOrig') : x.label;
    const custom = customPresets();
    const opts: { value: string; label: string }[] = [
      ...RATIOS.map(x => ({ value: x.value, label: lab(x) })),
      // the numbers typed in the fields (shown while they are in use)
      ...(this.o.ratio === 'custom' ? [{ value: 'custom', label: t('opt.cropCustomValues') }] : []),
      { value: '-', label: '' },
      ...PIXEL_PRESETS.map(x => ({ value: x.value, label: x.label })),
      ...(custom.length ? [{ value: '-', label: '' }, ...custom.map(x => ({ value: x.value, label: x.label }))] : []),
      { value: '-', label: '' },
      { value: '__new', label: t('opt.cropNew') },
      ...(custom.length ? [{ value: '__edit', label: t('opt.cropEdit') }] : []),
    ];
    const s = select(opts, this.o.ratio, v => {
      if (v === '__new') { s.value = this.o.ratio; this.newPresetDialog(); return; }
      if (v === '__edit') { s.value = this.o.ratio; this.editPresetsDialog(); return; }
      this.set('ratio', v); this.fitRatio();
    }, 'crop-preset fit');
    return s;
  }

  private newPresetDialog() {
    const f = presetFields({ kind: 'ratio', w: 3, h: 2 }, false);
    const body = el('div', { class: 'form' },
      el('div', { class: 'form-row' }, el('label', {}, t('opt.cropKind')), f.kindSel),
      el('div', { class: 'form-row' }, el('label', {}, t('opt.cropSize')), f.w, f.by, f.h),
      el('div', { class: 'form-row' }, el('label', {}, t('opt.cropNameLabel')), f.name));
    openDialog({
      title: t('opt.cropNewTitle'), body, width: 360,
      onOk: () => {
        const p = f.read();
        if (!p) return false;
        app.settings.cropPresets = [...savedPresets(), p];
        this.set('ratio', savedValue(p));
        this.fitRatio();
      },
    });
  }

  /**
   * The user's own presets, to change: each one's numbers, type and name, its place in the list (↑ ↓), or removed;
   * Add puts a new one at the end. OK keeps it all, Cancel nothing. The preset in use follows its row: the frame
   * takes its new proportions; removed, the crop is left free.
   */
  private editPresetsDialog() {
    const saved = savedPresets();
    // the preset in use, by its place in the list (the first of equal ones)
    const inUse = saved.findIndex(p => savedValue(p) === this.o.ratio);
    type Row = ReturnType<typeof presetFields> & { from: number; row: HTMLElement; up: HTMLButtonElement; down: HTMLButtonElement };
    const rows: Row[] = [];
    const list = el('div', { class: 'crop-presets' });
    const none = el('div', { class: 'muted' }, t('opt.cropNone'));
    const render = () => {
      list.replaceChildren(...(rows.length ? rows.map(r => r.row) : [none]));
      rows.forEach((r, i) => { r.up.disabled = i === 0; r.down.disabled = i === rows.length - 1; });
    };
    const move = (r: Row, by: number, b: HTMLButtonElement) => {
      const i = rows.indexOf(r);
      rows.splice(i, 1); rows.splice(i + by, 0, r);
      render();
      // the focus stays on the button, to move the row on (at the end of the list, on the other one)
      (b.disabled ? (b === r.up ? r.down : r.up) : b).focus();
    };
    const add = (p: SavedPreset, from: number) => {
      const r = { ...presetFields(p, true), from } as Row;
      r.up = iconButton('chevronUp', t('opt.cropUp'), () => move(r, -1, r.up));
      r.down = iconButton('chevronDown', t('opt.cropDown'), () => move(r, 1, r.down));
      const del = iconButton('trash', t('opt.cropDelete'), () => { rows.splice(rows.indexOf(r), 1); render(); });
      r.row = el('div', { class: 'form-row' }, r.w, r.by, r.h, r.kindSel, r.name, r.up, r.down, del);
      rows.push(r);
      return r;
    };
    saved.forEach(add);
    render();
    const addBtn = el('button', { class: 'btn' }, t('opt.cropAdd'));
    addBtn.addEventListener('click', () => { const r = add({ kind: 'ratio', w: 3, h: 2 }, -1); render(); r.w.focus(); r.w.select(); });
    openDialog({
      title: t('opt.cropEditTitle'), body: list, width: 680, extraButtons: [addBtn],
      onOk: () => {
        const next: SavedPreset[] = [];
        for (const r of rows) { const p = r.read(); if (!p) return false; next.push(p); }
        const at = rows.findIndex(r => r.from === inUse && inUse >= 0);
        const before = this.preset()?.r;
        app.settings.cropPresets = next;
        if (inUse >= 0 && at < 0) this.set('ratio', 'free');
        else if (at >= 0) {
          this.set('ratio', savedValue(next[at]));
          // new proportions: the frame of them, as on choosing the preset (the same ones keep the frame)
          if (this.preset()?.r !== before) { this.fitRatio(); return; }
        }
        app.saveSettings();
        app.update('options');
      },
    });
  }

  /**
   * The free frame (or, with none, the whole picture) turned: its width and height swapped about its centre, so the
   * width and height fields, which show its size, swap too. Moved back inside the picture along a side it fits in.
   * Turning again before moving or resizing the frame restores the previous frame verbatim, avoiding edge-clamp
   * shifts and half-pixel rounding drift.
   */
  private turnFrame() {
    const d = app.doc;
    if (!d) return;
    const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
    if (this.rect && this.swapped && this.swapped.doc === d.id && same(this.rect, this.swapped.to)) {
      const { from, to } = this.swapped;
      this.rect = { ...from };
      this.swapped = { doc: d.id, from: to, to: from };
      app.update('overlay', 'options');
      return;
    }
    const r = this.rect ?? { x: 0, y: 0, w: d.width, h: d.height };
    const w = r.h, h = r.w;
    const place = (centre: number, size: number, room: number) => {
      const at = centre - size / 2;
      return size <= room ? Math.min(Math.max(at, 0), room - size) : at;
    };
    const next = roundRect({ x: place(r.x + r.w / 2, w, d.width), y: place(r.y + r.h / 2, h, d.height), w, h });
    this.swapped = { doc: d.id, from: { ...r }, to: { ...next } };
    this.rect = next;
    app.update('overlay', 'options');
  }

  private deletePreset() {
    const cur = this.o.ratio;
    app.settings.cropPresets = savedPresets().filter(p => savedValue(p) !== cur);
    this.set('ratio', 'free');
    app.update('options');
  }

  /**
   * A new preset or orientation always gives the largest frame of that ratio, centred on the image (fitting
   * it into the current frame made the frame shrink with every orientation swap).
   */
  private fitRatio() { this.fitFrame(); app.update('overlay', 'options'); }
  private fitFrame() {
    const ratio = this.ratio();
    const d = app.doc;
    if (ratio && d) {
      let w = d.width, h = w / ratio;
      if (h > d.height) { h = d.height; w = h * ratio; }
      this.rect = roundRect({ x: (d.width - w) / 2, y: (d.height - h) / 2, w, h });
    }
  }
}

function roundRect(r: Rect): Rect {
  const x = Math.round(r.x), y = Math.round(r.y);
  return { x, y, w: Math.max(1, Math.round(r.x + r.w) - x), h: Math.max(1, Math.round(r.y + r.h) - y) };
}

/* ---------------- Perspective crop ---------------- */
export class PerspCropTool extends Tool {
  readonly id = 'perspCrop';
  readonly iconName = 'perspCrop';
  cursor = arrowBadgeCursor('perspCrop');
  private quad: Quad | null = null;
  private docId = -1;
  /** The size the picture had when the frame was looked at last. */
  private docSize = '';
  /** The corner dragged (0 to 3), 4 for the whole frame, −1 for a new rectangle. */
  private drag: { i: number; start: P; quad: Quad } | null = null;
  /** Esc / Cancel removed the frame: no frame until a new one is dragged out (like the crop tool). */
  private cleared = false;
  /** Where the press under way began on the screen, and whether it and the press before it were drags, not clicks. */
  private press = { sx: 0, sy: 0, dragged: false, draggedBefore: false };

  constructor() { super({}); }

  /** (as in the Crop tool: with no frame, a new one is drawn) */
  get hintKey() { return this.quad ? 'hint.perspCrop' : 'hint.perspCrop.none'; }

  activate() { this.reset(); }
  private reset() {
    const d = app.doc;
    this.cleared = false;
    if (!d) { this.quad = null; return; }
    const ix = d.width * 0.1, iy = d.height * 0.1;
    this.quad = rectQuad({ x: ix, y: iy, w: d.width - 2 * ix, h: d.height - 2 * iy });
    this.docId = d.id;
    app.update('overlay');
  }
  private ensure() {
    const d = app.doc;
    if (!d) return false;
    const size = `${d.width}×${d.height}`;
    // (brought to another size by something else, Image Size say: a frame there is made anew, as with the Crop tool)
    if (this.docId !== d.id || (this.quad && this.docSize !== size)) this.reset();
    else if (!this.quad && !this.cleared) this.reset();
    this.docSize = size;
    return !!this.quad;
  }
  /** The frame's four corners as they are now (document pixels, clockwise from the top left), or null when there is none. */
  corners(): P[] | null { return this.quad ? this.quad.map(p => ({ ...p })) : null; }
  private clear() {
    this.quad = null; this.drag = null; this.cleared = true; this.docId = app.doc?.id ?? -1;
    app.update('overlay', 'options');
    app.viewport.updateCursor();
  }

  /** The corner of the frame under the pointer (its number), or -1. */
  private cornerAt(e: PointerPosition): number {
    const v = app.viewport;
    // (the nearest corner within reach: corners brought close together are each taken where they are)
    let best = -1, bd = 10;
    this.quad?.forEach((p, i) => { const s = v.toScreen(p.x, p.y), d = Math.hypot(s.x - e.sx, s.y - e.sy); if (d < bd) { best = i; bd = d; } });
    return best;
  }

  down(e: PEvent) {
    if (!app.doc) return;
    this.press = { sx: e.sx, sy: e.sy, dragged: false, draggedBefore: this.press.dragged };
    if (!this.ensure()) {
      // no frame: drag out a new rectangle, its corners can then be moved
      this.quad = rectQuad({ x: e.x, y: e.y, w: 0, h: 0 });
      this.cleared = false;
      this.drag = { i: -1, start: { x: e.x, y: e.y }, quad: this.quad };
      return;
    }
    const q = this.quad!;
    let idx = this.cornerAt(e);
    if (idx < 0 && pointInPoly({ x: e.x, y: e.y }, q)) idx = 4;
    if (idx < 0) return;
    this.drag = { i: idx, start: { x: e.x, y: e.y }, quad: q.map(p => ({ ...p })) as Quad };
  }

  move(e: PEvent) {
    // (further than a hand shakes during a click: a drag)
    if (Math.hypot(e.sx - this.press.sx, e.sy - this.press.sy) > 3) this.press.dragged = true;
    const dr = this.drag;
    if (!dr) return;
    const dx = e.x - dr.start.x, dy = e.y - dr.start.y;
    if (dr.i === -1) {
      const x0 = Math.min(dr.start.x, e.x), y0 = Math.min(dr.start.y, e.y);
      this.quad = rectQuad({ x: x0, y: y0, w: Math.abs(dx), h: Math.abs(dy) });
      app.update('overlay', 'options');
      return;
    }
    const q = dr.quad.map(p => ({ ...p })) as Quad;
    if (dr.i === 4) q.forEach(p => { p.x += dx; p.y += dy; });
    else {
      q[dr.i] = cropCorner(dr.quad, dr.i, { x: q[dr.i].x + dx, y: q[dr.i].y + dy }, 1 / app.doc!.zoom);
      if (!convexQuad(q)) return;
    }
    this.quad = q;
    app.update('overlay');
  }

  up() {
    // a click without dragging leaves no frame, nor does a drag along a line (a frame flat as a line, no crop gives)
    if (this.drag?.i === -1 && this.quad && (Math.abs(this.quad[2].x - this.quad[0].x) < 2 || Math.abs(this.quad[2].y - this.quad[0].y) < 2)) this.clear();
    this.drag = null;
  }

  /**
   * A double click inside the frame applies the crop, as Enter and the Apply button do. Nothing happens on a corner
   * (corners are for moving), outside the frame, with no frame (the first click of the two never puts one), and when
   * either press of the two was a drag: a frame just dragged out, moved or reshaped is not applied by the click
   * that follows it at once.
   */
  dblclick(e: PEvent) {
    const d = app.doc;
    if (!d || this.docId !== d.id || !this.quad || this.drag) return;
    if (this.press.dragged || this.press.draggedBefore) return;
    if (this.cornerAt(e) >= 0 || !pointInPoly({ x: e.x, y: e.y }, this.quad)) return;
    this.apply();
  }

  cursorAt(e: PointerPosition) {
    if (!this.ensure()) return this.cursor;
    if (this.drag) return this.drag.i === 4 ? 'move' : this.cursor;
    const onCorner = this.cornerAt(e) >= 0;
    return !onCorner && pointInPoly(e, this.quad!) ? 'move' : this.cursor;
  }

  keydown(e: KeyboardEvent) {
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { if (this.quad) { this.clear(); return true; } return false; }
    // (as in the Crop tool)
    if (plainDelete(e) && this.ensure()) return true;
    return false;
  }

  /** `rasterize`: the type layers there are may become pixels (asked for first, as Free Transform does before a distortion). */
  apply(rasterize = false) {
    if (!this.ensure()) return;
    const d = app.doc!;
    const q = this.quad!;
    // three corners in a line, two in one place, a crossed or caved-in frame: no straightening gives it (the result
    // would be sampled from a line, a transparent picture); said, the frame stays to be changed
    if (!convexQuad(q)) { toast(t('app.perspCropShape'), 'error', 6000); return; }
    const len = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
    const W = Math.max(1, Math.round((len(q[0], q[1]) + len(q[3], q[2])) / 2));
    const H = Math.max(1, Math.round((len(q[0], q[3]) + len(q[1], q[2])) / 2));
    // a frame dragged out beyond what a picture can be: said, the frame stays
    const why = docSizeProblem(W, H, d);
    if (why) { toast(why, 'error', 6000); return; }
    const texts = d.layers.filter(l => l.kind === 'text').length;
    if (texts && !rasterize) {
      void confirmDialog(t(texts > 1 ? 'app.rasterizeAskMany' : 'app.rasterizeAsk'), t('cmd.rasterize')).then(ok => { if (ok && app.doc === d && app.tool === this && this.quad === q) this.apply(true); });
      return;
    }
    // the view keeps its zoom; the straightened result is centred where the frame's centre was
    const z = d.zoom;
    const c = app.viewport.toScreen((q[0].x + q[1].x + q[2].x + q[3].x) / 4, (q[0].y + q[1].y + q[2].y + q[3].y) / 4);
    const inv = homography(rectQuad({ x: 0, y: 0, w: W, h: H }), q); // dst -> src
    const dst = { x: 0, y: 0, w: W, h: H };
    const walk = (l: Layer) => {
      if (l.kind === 'text') { l.kind = 'raster'; l.text = null; }
      if (!l.isGroup) l.content.replace(warp(l.canvas, l.x, l.y, inv, dst), 0, 0);
      if (l.mask) l.mask.replace(warpMask(l.mask, inv, dst), 0, 0);
      l.children.forEach(walk);
      l.touch();
    };
    d.root.children.forEach(walk);
    d.width = W; d.height = H;
    d.selection = null;
    d.guides = { h: [], v: [] };
    d.invalidate();
    app.commit('tool.perspCrop');
    app.viewport.place(z, c.x - W * z / 2, c.y - H * z / 2);
    // done: show the result without a frame (a new one is dragged out to crop again)
    this.clear();
  }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.ensure()) return;
    const v = app.viewport;
    const q = this.quad!;
    const s = q.map(p => v.toScreen(p.x, p.y));
    g.save();
    g.beginPath(); g.rect(0, 0, v.w, v.h);
    s.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.closePath();
    g.fillStyle = 'rgba(0,0,0,0.5)'; g.fill('evenodd');
    // perspective grid
    const h = homography(rectQuad({ x: 0, y: 0, w: 1, h: 1 }), q);
    g.beginPath();
    for (let i = 1; i < 6; i++) {
      const tt = i / 6;
      const a1 = applyH(h, tt, 0), b1 = applyH(h, tt, 1), a2 = applyH(h, 0, tt), b2 = applyH(h, 1, tt);
      const sa1 = v.toScreen(a1.x, a1.y), sb1 = v.toScreen(b1.x, b1.y), sa2 = v.toScreen(a2.x, a2.y), sb2 = v.toScreen(b2.x, b2.y);
      g.moveTo(sa1.x, sa1.y); g.lineTo(sb1.x, sb1.y); g.moveTo(sa2.x, sa2.y); g.lineTo(sb2.x, sb2.y);
    }
    g.strokeStyle = 'rgba(255,255,255,0.3)'; g.lineWidth = 1; g.stroke();
    g.beginPath(); s.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath();
    g.strokeStyle = '#fff'; g.stroke();
    for (const p of s) {
      g.fillStyle = '#fff'; g.fillRect(p.x - 4, p.y - 4, 8, 8);
      g.strokeStyle = 'rgba(0,0,0,0.6)'; g.strokeRect(p.x - 4, p.y - 4, 8, 8);
    }
    g.restore();
  }

  options() {
    return [spacer(), textButton(t('dlg.cancel'), () => this.clear()), textButton(t('opt.apply'), () => this.apply(), true)];
  }
}
