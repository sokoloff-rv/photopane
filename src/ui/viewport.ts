import type { Selection } from '../core/selection';
import { sideDialogOpen, nudgeSideDialog } from './dialog';
import { app } from '../app';
import { el, clamp } from '../core/util';
import { t } from '../i18n';
import { PEvent, Tool } from '../tools/tool';
import { icon } from './icons';
import { snapScene, snapGuideIn, clearSmart, snapEnabled } from '../core/snap';
import type { Scene } from '../core/snap';
import { drawSnapHints } from './snaphints';
import { openCanvasContextMenu } from './contextmenu';
import { cursorCss, eyedropper, onCursorsChange } from './cursors';
import { sampleColor } from '../tools/paint';
import { resampleSharp, resampleSharpPart, sharpAvailable } from './resample';
import { themeColor } from './theme';
import { checkerPattern, checkerColors } from './checker';
import { panLimits } from './panlimits';
import { devicePixel, pictureBounds, pixelAt, SQUARE_FROM, type PictureBounds } from './picturebounds';
import { drawLayerEdges } from './layeredges';
import type { Doc } from '../core/document';
import type { Space } from '../core/render';

const RB = 18; // ruler band size
/** The height of the top ruler (and width of the left one), when the rulers are shown. */
export const RULER_BAND = RB;

const ZOOM_STEPS = [0.01, 0.02, 0.03, 0.04, 0.05, 0.0625, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 32, 48, 64];

/*
 * A mouse button or pen is held anywhere in the window: a brush stroke on the canvas, a slider in a correction or
 * filter window, the opacity field. Work that redoes the whole picture (the sharp reduced view, the navigator's
 * and the Layers panel's thumbnails) waits until it is let go: on a large picture on a laptop each took a good
 * part of the time of every stroke and slider drag.
 */
let pressed: Node | null = null, pressedAt = 0;
/** The browser's own drag and drop has begun (a layer's row): the pointer is told of no more till its `dragend`. */
let dropping = false;
/** What waits for the press to be over (see waitsForPress). */
const waiting = new Set<() => void>();
const over = () => {
  pressed = null; dropping = false;
  const fs = [...waiting];
  waiting.clear();
  for (const f of fs) f();
};
/** The press is over, unless it has become a drag and drop, which its own end is waited for. */
const letGo = () => { if (dropping) pressed = null; else over(); };
window.addEventListener('pointerdown', e => { over(); pressed = e.target as Node; pressedAt = performance.now(); }, true);
window.addEventListener('pointerup', over, true);
// (a drag and drop begins with `dragstart`, and `pointercancel` after it; a finger's press taken to scroll with has that alone)
window.addEventListener('dragstart', e => { if (!e.defaultPrevented) dropping = true; });
window.addEventListener('dragend', over, true);
window.addEventListener('pointercancel', letGo, true);
window.addEventListener('blur', letGo);
// (a native list chosen in one press-drag-release, the blend mode: its release never reaches the page, its change does;
// that of a field left by the press says nothing of it)
window.addEventListener('change', e => { if (e.target instanceof HTMLSelectElement) letGo(); }, true);
// (let go outside the window, where no pointerup comes; none comes during a drag and drop)
window.addEventListener('pointermove', e => { if (!e.buttons) over(); }, true);
export const pointerHeld = () => !!pressed;

/**
 * Whether something in `parts` is pressed now: they are not to be drawn anew then, as what is pressed, taken out of the
 * page, would get no click and no more of a drag. `redraw` is called once the press is over, a little before its click.
 * A press whose end is never told (a drag out of the window, a native window opened by it) is over with the next move
 * with no button held, the next press, or as the window loses the focus, and for this `most` ms after it began at the
 * latest (a longer one is no click). A drag and drop is over with its own end, or with the first of those that comes.
 */
export function waitsForPress(parts: Iterable<Element>, redraw: () => void, most = Infinity): boolean {
  const left = pressedAt + most - performance.now();
  if (!pressed || left <= 0 || ![...parts].some(p => p.contains(pressed))) return false;
  waiting.add(redraw);
  if (left < Infinity) setTimeout(() => { if (!dropping && waiting.delete(redraw)) redraw(); }, left);
  return true;
}

// a pinch in Safari never zooms the page itself: over the canvas it zooms the picture (Viewport.onPinch); over the
// panels, a dialog or the start screen it does nothing
for (const type of ['gesturestart', 'gesturechange']) document.addEventListener(type, e => e.preventDefault(), { passive: false });

export class Viewport {
  main: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  welcome: HTMLElement;
  w = 0; h = 0; dpr = 1;
  pointer: { sx: number; sy: number; inside: boolean } = { sx: 0, sy: 0, inside: false };
  private cursorMods = { shift: false, alt: false, ctrl: false };
  private antsPhase = 0;
  /** The marching ants' outline for the current selection and view (see renderOverlay). */
  private ants: { sel: Selection; z: number; ox: number; oy: number; w: number; h: number; path: Path2D | null; img: HTMLCanvasElement | null; still: boolean } | null = null;
  private dragging: 'tool' | 'pan' | 'guide' | 'pick' | null = null;
  /**
   * The last two presses of a pointer anywhere in the window, the latest last: the tool each was given to by this
   * pane (the Hand, when it began a pan), or null when it went elsewhere (a button, a menu, a window, the other
   * pane, a pane only made active, a pan with Space or the wheel, a guide, a ruler, the colour picker). See the
   * double click below.
   */
  private presses: [Tool | null, Tool | null] = [null, null];
  /**
   * The guide being dragged. `from`: where it was (none: a new one, pulled out of a ruler); `press`: where the pointer
   * was pressed on it, across it (screen coordinates).
   */
  private guideDrag: { axis: 'h' | 'v'; index: number; from?: number; press?: number; scene?: Scene | null; last?: PEvent } | null = null;
  /** A guide is being dragged (the keyboard waits: an undo or a new step meanwhile would take it with the step). */
  get draggingGuide() { return this.dragging === 'guide'; }
  private panStart = { x: 0, y: 0, px: 0, py: 0 };
  /** A trackpad pinch under way (see onPinch): the picture and its zoom when the pinch began. */
  private pinch: { doc: Doc; zoom: number } | null = null;
  /** When the last pinch event came (a Ctrl + wheel close to it belongs to the same pinch). */
  private pinchAt = -Infinity;
  /** Exact canvas size in physical pixels reported by the browser (avoids a resampled, soft canvas) */
  private devSize: { w: number; h: number } | null = null;
  /** Cached sharp downscale of the picture for zooms below 100% (`doc` its id: a closed document is not held by it). */
  private scaled: { canvas: HTMLCanvasElement; doc: number; ver: number; w: number; h: number; ok: boolean } | null = null;
  /** When the picture last changed, and the pending sharp redraw after a burst of changes. */
  private lastChange = 0;
  private sharpTimer = 0;

  /** Compare: the document shown in this pane (null = the current document). */
  bound: Doc | null = null;
  get doc(): Doc | null { return this.bound ?? app?.doc ?? null; }
  /** The pane that receives tool input (the only one outside Compare). */
  get active(): boolean { return !app || app.viewport === this; }

  constructor(public el: HTMLElement) {
    this.main = document.createElement('canvas');
    this.overlay = document.createElement('canvas');
    this.main.className = 'vp-main';
    this.overlay.className = 'vp-overlay';
    this.welcome = this.buildWelcome();
    el.append(this.main, this.overlay, this.welcome);
    const ro = new ResizeObserver(entries => {
      const dp = entries[0]?.devicePixelContentBoxSize?.[0];
      this.devSize = dp ? { w: dp.inlineSize, h: dp.blockSize } : null;
      // at once, before the frame is drawn: put off to the next frame, the canvas showed the picture stretched
      // from its old size for a frame (the desktop app opening maximized)
      this.resize();
    });
    try { ro.observe(this.main, { box: 'device-pixel-content-box' }); } catch { ro.observe(this.main); }
    // the window on a screen of another scale, its size the same: Safari, which does not know that box, tells the
    // observer nothing, and the picture stayed soft until the window was resized
    const onScale = () => matchMedia(`(-webkit-device-pixel-ratio: ${window.devicePixelRatio})`).addEventListener('change', () => { this.resize(); onScale(); }, { once: true });
    onScale();
    this.resize();
    onCursorsChange(() => { this.overlay.style.cursor = cursorCss(this.lastCursor); });

    const ov = this.overlay;
    ov.addEventListener('pointerdown', e => this.onDown(e));
    ov.addEventListener('pointermove', e => this.onMove(e));
    ov.addEventListener('pointerup', e => this.onUp(e));
    ov.addEventListener('pointercancel', e => this.onUp(e));
    // (Ctrl pressed or let go while a guide is dragged: it sticks again, or goes freely, at once where the pointer is)
    for (const type of ['keydown', 'keyup'] as const) window.addEventListener(type, e => this.guideCtrl(e));
    // (before any press reaches what it is aimed at: it is no press of a tool until onDown gives it to one)
    window.addEventListener('pointerdown', () => { this.presses = [this.presses[1], null]; }, true);
    ov.addEventListener('dblclick', e => {
      if (!this.doc || !this.active || app.colorPick || app.spaceDown || this.locked()) return;
      // A double click is the tool's only when both of its clicks were. The browser sends one to the canvas when just
      // the second click landed on it: after the first one closed a window or a menu lying over the picture (OK
      // clicked twice), or made this pane the active one in Compare. Such a double click applied the crop frame or
      // the transform under it.
      if (this.presses[0] !== app.tool || this.presses[1] !== app.tool) return;
      if (this.isPanTool()) this.fit(false); else app.tool.dblclick(this.ev(e));
    });
    ov.addEventListener('pointerenter', e => { this.trackPointer(this.ev(e)); this.renderOverlay(); });
    ov.addEventListener('pointerleave', () => { this.pointer.inside = false; if (this.active) app.tool.hoverLeave(); this.renderOverlay(); app.statusbar.setCursor(null); });
    ov.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) ov.addEventListener(type, e => this.onPinch(e as PinchEvent), { passive: false });
    ov.addEventListener('contextmenu', e => { e.preventDefault(); if (this.locked()) { nudgeSideDialog(); return; } if (this.doc && this.active && !app.spaceDown) openCanvasContextMenu(e, this.ev(e)); });

    setInterval(() => {
      if ((this.doc?.selection && !this.ants?.still) || (this.active && app.tool.id === 'lasso')) { this.antsPhase = (this.antsPhase + 1) % 1e6; this.renderOverlay(); }
    }, 90);
  }

  private buildWelcome() {
    const b1 = el('button', { class: 'btn primary lg' }, icon('fileNew', 18), el('span', {}, ''));
    const b2 = el('button', { class: 'btn lg' }, icon('folderOpen', 18), el('span', {}, ''));
    b1.addEventListener('click', () => app.run('new'));
    b2.addEventListener('click', () => app.run('open'));
    const w = el('div', { class: 'welcome' },
      el('div', { class: 'welcome-logo', html: '' }),
      el('h1', {}, ''), el('p', {}, ''),
      el('div', { class: 'welcome-actions' }, b1, b2));
    return w;
  }

  private renderWelcome() {
    const w = this.welcome;
    w.style.display = this.doc ? 'none' : '';
    if (this.doc) return;
    const logo = w.querySelector('.welcome-logo')!;
    if (!logo.firstChild) logo.append(icon('logo', 56));
    w.querySelector('h1')!.textContent = t('app.welcome.title');
    w.querySelector('p')!.textContent = t('app.welcome.sub');
    const spans = w.querySelectorAll('.welcome-actions span:not(.ico)');
    spans[0].textContent = t('cmd.new');
    spans[1].textContent = t('cmd.open');
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = r.width; this.h = r.height;
    // the backing store must match the physical pixels exactly, otherwise the browser rescales the canvas
    const dw = this.devSize?.w ?? Math.round(r.width * this.dpr), dh = this.devSize?.h ?? Math.round(r.height * this.dpr);
    for (const c of [this.main, this.overlay]) {
      if (c.width !== Math.max(1, dw)) c.width = Math.max(1, dw);
      if (c.height !== Math.max(1, dh)) c.height = Math.max(1, dh);
    }
    const d = this.doc;
    if (d) this.relayout(d);
    this.render();
    this.renderOverlay();
  }

  /**
   * A document keeps its pan for the pane size it was set in. Shown in a pane of another size (Compare
   * ended, another tab, window resized) it keeps the same point in the middle, or refits if it is auto-fitted.
   */
  private relayout(d: Doc) {
    if (this.w < 10 || this.h < 10 || (d.viewW === this.w && d.viewH === this.h && d.fitted)) return;
    if (!d.fitted || d.autoFit) { this.fit(true); return; }
    if (d.viewW && d.viewH) { d.panX += (this.w - d.viewW) / 2; d.panY += (this.h - d.viewH) / 2; }
    this.snapPan();
  }

  /* ---------- coordinates ---------- */
  toDoc(sx: number, sy: number) {
    const d = this.doc!;
    return { x: (sx - d.panX) / d.zoom, y: (sy - d.panY) / d.zoom };
  }
  toScreen(x: number, y: number) {
    const d = this.doc!;
    return { x: x * d.zoom + d.panX, y: y * d.zoom + d.panY };
  }
  /**
   * The picture's pixel seen under the pointer: a colour is picked from it, a fill and the Magic Wand begin from it.
   * toDoc gives a place for drawing, from the corner of the pointer's device pixel at the nominal zoom: near the edge
   * between two pixels it may be in the one next to it.
   */
  pixelAt(sx: number, sy: number) {
    const r = this.overlay.getBoundingClientRect(), k = this.dpr;
    return pixelAt(pictureBounds(this.doc!, k), devicePixel(sx, r.left, k), devicePixel(sy, r.top, k));
  }

  fit(onlyShrink: boolean) {
    const d = this.doc;
    if (!d || this.w < 10) return;
    const pad = 48;
    const a = this.area();
    let z = Math.min((a.w - pad) / d.width, (a.h - pad) / d.height);
    // 100% = one image pixel per physical screen pixel, regardless of Windows scaling
    if (onlyShrink) z = Math.min(z, 1 / this.dpr);
    // prefer exact 100% over a slightly smaller zoom when only the decorative margin is in the way
    if (z < 1 / this.dpr && d.width / this.dpr <= a.w - 4 && d.height / this.dpr <= a.h - 4) z = 1 / this.dpr;
    d.zoom = clamp(z, 0.01, 64);
    d.panX = Math.round(a.x + (a.w - d.width * d.zoom) / 2);
    d.panY = Math.round(a.y + (a.h - d.height * d.zoom) / 2);
    d.fitted = true;
    d.autoFit = onlyShrink;
    this.snapPan();
    app.update('view');
  }

  /** Zoom in device pixels: image pixels per physical screen pixel. */
  deviceZoom(): number { return (this.doc?.zoom ?? 1) * this.dpr; }
  setDeviceZoom(z: number, sx?: number, sy?: number) { this.setZoom(z / this.dpr, sx, sy); }

  /** The part of the pane where the picture is visible (the rulers cover a band at the top and left). */
  private area() {
    const r = app.settings.rulers ? RB : 0;
    return { x: r, y: r, w: this.w - r, h: this.h - r };
  }

  /**
   * As soon as the picture does not fit entirely in the view (with Settings → Workspace scrolling, always) it can be
   * moved past any edge until a 64-pixel strip of it is left in sight; otherwise it stays exactly centred (see
   * panLimits).
   */
  private constrainPan(d: Doc | null = this.doc) {
    if (!d || this.w < 10 || this.h < 10) return;
    const r = panLimits(this.area(), d.width * d.zoom, d.height * d.zoom, app.settings.overscroll === true);
    d.panX = clamp(d.panX, r.x.min, r.x.max);
    d.panY = clamp(d.panY, r.y.min, r.y.max);
  }

  /** Keep the view within bounds and align the image to physical pixels so 100% is perfectly sharp. */
  snapPan(d: Doc | null = this.doc) {
    if (!d) return;
    this.constrainPan(d);
    d.panX = Math.round(d.panX * this.dpr) / this.dpr;
    d.panY = Math.round(d.panY * this.dpr) / this.dpr;
    if (this.w >= 10 && this.h >= 10) { d.viewW = this.w; d.viewH = this.h; }
  }

  /** Keep the document point `p` in the middle of the view (after the pane size changed). */
  centerOn(p: { x: number; y: number }) {
    const d = this.doc;
    if (!d) return;
    d.panX = this.w / 2 - p.x * d.zoom;
    d.panY = this.h / 2 - p.y * d.zoom;
    this.snapPan();
  }

  /**
   * After a crop: the zoom stays as it was and the picture is placed at panX, panY (kept within the usual
   * bounds; centred if it now fits). Fitting the picture to the window instead changed the zoom every time.
   * `d`: another document than the one shown (a crop that finished after another tab was opened).
   */
  place(zoom: number, panX: number, panY: number, d: Doc | null = this.doc) {
    if (!d) return;
    d.zoom = clamp(zoom, 0.01, 64);
    d.panX = panX; d.panY = panY;
    d.fitted = true; d.autoFit = false;
    this.snapPan(d);
    app.update('view');
  }

  /**
   * After the canvas was rotated or flipped by `m` (old document coordinates to new; w, h: the size before): a
   * picture fitted to the window is fitted again, never past 100 %; one that was wholly in view stays so, centred,
   * zoomed out only as far as it must be; otherwise the zoom stays, and the point in the middle of the view stays
   * there, turned with the picture. Fitting it to the window instead blew a small picture up to 350 %.
   */
  afterTurn(m: DOMMatrix, w: number, h: number) {
    const d = this.doc;
    if (!d) return;
    if (d.autoFit) { this.fit(true); return; }
    const a = this.area();
    // (wholly in view: its place on the screen within the view, not only its size)
    if (d.panX >= a.x - 0.5 && d.panY >= a.y - 0.5 && d.panX + w * d.zoom <= a.x + a.w + 0.5 && d.panY + h * d.zoom <= a.y + a.h + 0.5) {
      const pad = 48;
      const z = Math.min(d.zoom, Math.max(0.01, Math.min((a.w - pad) / d.width, (a.h - pad) / d.height)));
      const z1 = d.width * d.zoom <= a.w + 0.5 && d.height * d.zoom <= a.h + 0.5 ? d.zoom : z;
      this.place(z1, a.x + (a.w - d.width * z1) / 2, a.y + (a.h - d.height * z1) / 2);
      return;
    }
    const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
    const p = new DOMPoint((cx - d.panX) / d.zoom, (cy - d.panY) / d.zoom).matrixTransform(m);
    this.place(d.zoom, cx - p.x * d.zoom, cy - p.y * d.zoom);
  }

  /** The zoom stays and the picture is centred in the view (kept within reach when it is larger). */
  centerPicture() {
    const d = this.doc;
    if (!d) return;
    const a = this.area();
    this.place(d.zoom, a.x + (a.w - d.width * d.zoom) / 2, a.y + (a.h - d.height * d.zoom) / 2);
  }

  /**
   * After the picture was resampled by kx, ky (upscaled, or such a step undone): the zoom stays as it was, and
   * the point that was in the middle of the view stays there. Fitting it to the window instead blew a small
   * picture up to 347 %, where its pixels showed.
   */
  keepView(kx: number, ky: number, d: Doc | null = this.doc) {
    if (!d) return;
    // (the zoom as it will be kept: a Compare partner may have been taken past the limit)
    const z = clamp(d.zoom, 0.01, 64);
    if (d === this.doc) {
      // the middle of what is visible (the rulers cover a band at the top and left)
      const a = this.area();
      const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
      const px = ((cx - d.panX) / d.zoom) * kx, py = ((cy - d.panY) / d.zoom) * ky;
      this.place(z, cx - px * z, cy - py * z, d);
      return;
    }
    // a document in another tab: kept for the pane it was last shown in, fitted to this one when shown again
    const cx = (d.viewW || this.w) / 2, cy = (d.viewH || this.h) / 2;
    const px = ((cx - d.panX) / d.zoom) * kx, py = ((cy - d.panY) / d.zoom) * ky;
    d.zoom = z; d.panX = cx - px * z; d.panY = cy - py * z;
    d.fitted = true; d.autoFit = false;
  }

  setZoom(z: number, sx = this.w / 2, sy = this.h / 2) {
    const d = this.doc;
    if (!d) return;
    z = clamp(z, 0.01, 64);
    d.autoFit = false;
    const p = this.toDoc(sx, sy);
    const px = d.panX, py = d.panY;
    d.zoom = z;
    d.panX = sx - p.x * z;
    d.panY = sy - p.y * z;
    this.snapPan();
    // zoomed in the middle of a pan drag (wheel, pinch, keys): the drag goes on from the new place (the next move
    // made the picture jump to where the drag would have had it at the old zoom)
    if (this.dragging === 'pan') { this.panStart.px += d.panX - px; this.panStart.py += d.panY - py; }
    app.update('view');
  }

  zoomStep(dir: 1 | -1, sx?: number, sy?: number) {
    const d = this.doc;
    if (!d) return;
    const z = d.zoom;
    const dz = z * this.dpr;
    let next = dir > 0 ? ZOOM_STEPS.find(s => s > dz * 1.001) : [...ZOOM_STEPS].reverse().find(s => s < dz / 1.001);
    if (next == null) next = dz;
    this.setZoom(next / this.dpr, sx, sy);
  }

  /* ---------- rendering ---------- */
  /** What the last full render() drew: a paint update may redraw just a part only while this still holds. */
  private drawn: { doc: number; zoom: number; panX: number; panY: number; w: number; h: number; dpr: number } | null = null;
  private paintPart: HTMLCanvasElement | null = null;

  /** Clip to whole device pixels. Only the transparency grid's square size is in CSS pixels. */
  private drawChecker(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
    g.beginPath(); g.rect(x, y, w, h); g.clip();
    const k = this.dpr;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.fillStyle = checkerPattern(g, 8);
    g.fillRect(x / k, y / k, w / k, h / k);
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  /**
   * Redraw only the part of the picture a brush changed (document rect `r`), on top of what is on screen.
   * Falls back to a full render when the view itself changed or when zoomed in (then little is visible anyway).
   * `styled` (see App.paintDirty): while such changes follow each other (letters typed in a text with a shadow) the
   * quick preview is shown, and the part is composited at full size once they rest (see livePicture).
   */
  renderPaint(r: { x: number; y: number; w: number; h: number }, styled = false) {
    // (once it is on the screen, however long that takes: what comes soon after that still follows it, and the wait for
    // the exact picture begins then. Counted from the start of a slow frame, both were over before the next letter)
    if (styled) setTimeout(() => { this.lastStale = performance.now(); if (this.previewing) this.sharpLater(); }, 0);
    const d = this.doc, s = this.drawn;
    // (above 100 % only the changed part is drawn as well, as drawPicture draws it; from 1200 % on, where the
    // pixel grid is drawn over the picture, the whole view is)
    if (!d || !s || s.doc !== d.id || s.zoom !== d.zoom || s.panX !== d.panX || s.panY !== d.panY || s.w !== this.w || s.h !== this.h || s.dpr !== this.dpr || d.zoom * this.dpr >= 12 || (styled && this.changing())) {
      this.render(styled);
      return;
    }
    if (this.active) app.tool.viewChanged();
    const comp = d.displayComposite();
    // (from when it is made: where that takes long, the next change is still one that follows at once)
    if (styled) this.lastStale = performance.now();
    const k = this.dpr, dz = d.zoom * k;
    const { x: dx, y: dy, w: dw, h: dh, sx: sc, sy: sv } = pictureBounds(d, k);
    const up = dz > 1 + 1e-6;
    // the changed area in device pixels (whole pixels, a little margin for the filter), inside the picture
    const x0 = Math.max(dx, Math.floor(dx + r.x * sc) - 2), y0 = Math.max(dy, Math.floor(dy + r.y * sv) - 2);
    const x1 = Math.min(dx + dw, Math.ceil(dx + (r.x + r.w) * sc) + 2), y1 = Math.min(dy + dh, Math.ceil(dy + (r.y + r.h) * sv) + 2);
    if (x1 <= x0 || y1 <= y0) return;
    const g = this.main.getContext('2d')!;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    this.drawChecker(g, x0, y0, x1 - x0, y1 - y0);
    // (pixels are drawn square from 200 % on, as in drawPicture)
    g.imageSmoothingEnabled = !up || dz < SQUARE_FROM; g.imageSmoothingQuality = 'high';
    // The same mapping as the full draw (picture at dx, dy, dw × dh), only the changed part of it. The part is
    // first copied 1:1 into a small canvas: scaling the large picture itself makes the browser rebuild its
    // reduced copies of the whole picture (about 12 ms on 11 MP) on every change.
    const sx = (x0 - dx) / sc, sy = (y0 - dy) / sv, sw = (x1 - x0) / sc, sh = (y1 - y0) / sv;
    const m = Math.ceil(2 / Math.min(sc, sv));   // source margin, so the filter sees the neighbours
    const rx = Math.max(0, Math.floor(sx) - m), ry = Math.max(0, Math.floor(sy) - m);
    const rw = Math.min(d.width, Math.ceil(sx + sw) + m) - rx, rh = Math.min(d.height, Math.ceil(sy + sh) + m) - ry;
    const part = this.paintPart ??= document.createElement('canvas');
    // exactly the part's size: its reduced copies are what the browser builds for the scaled draw
    if (part.width !== rw || part.height !== rh) { part.width = rw; part.height = rh; }
    const pg = part.getContext('2d')!;
    pg.globalCompositeOperation = 'copy';
    pg.drawImage(comp, rx, ry, rw, rh, 0, 0, rw, rh);
    // above 100 % the whole part at the full draw's own mapping (the clip keeps it to the changed area): a cut-out
    // drawn at its own place picked the neighbouring picture pixel where a screen pixel's centre fell on the edge
    // between two, so the swath was a screen pixel off from the rest until the stroke ended (and Safari showed
    // seams at 110–175 %). From 200 % on both draws are nudged by 1/64 px, off those edges, alike.
    if (up) { const e = dz >= SQUARE_FROM ? 1 / 64 : 0; g.drawImage(part, dx + rx * sc + e, dy + ry * sv + e, rw * sc, rh * sv); }
    else g.drawImage(part, sx - rx, sy - ry, sw, sh, x0, y0, x1 - x0, y1 - y0);
    g.restore();
    // the sharp resampling follows once painting pauses (without it, the browser's filter drawn here is what the
    // picture gets anyway: nothing to draw again)
    this.lastChange = performance.now();
    clearTimeout(this.sharpTimer);
    if (dz < 1 && sharpAvailable()) this.sharpLater();
  }

  /** The sharp reduced picture a moment after the last change, once no stroke is under way any more. */
  private sharpLater() {
    clearTimeout(this.sharpTimer);
    this.sharpTimer = window.setTimeout(() => { if (pointerHeld()) this.sharpLater(); else this.render(); }, 260);
  }

  /** `styled`: only parts changed since the last time, with layer styles in them (see renderPaint). */
  render(styled = false) {
    this.renderWelcome();
    if (this.active) app.tool.viewChanged();
    const g = this.main.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.main.width, this.main.height);
    const d = this.doc;
    if (!d) { this.previewing = false; return; }
    this.relayout(d);
    const bounds = pictureBounds(d, this.dpr);
    const live = this.livePicture(d, bounds, styled);
    this.previewing = !!live;
    const comp = live ? null : d.displayComposite();
    // (a brush's part is drawn over the exact picture only)
    this.drawn = live ? null : { doc: d.id, zoom: d.zoom, panX: d.panX, panY: d.panY, w: this.w, h: this.h, dpr: this.dpr };
    if (!live) d.dropPreview();
    const { x, y, w, h } = bounds;
    // shadow
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.35)';
    g.shadowBlur = 16;
    g.shadowOffsetY = 2;
    g.fillStyle = checkerColors()[0];
    g.fillRect(x, y, w, h);
    g.restore();
    g.save();
    this.drawChecker(g, x, y, w, h);
    if (live) this.drawLive(g, live, d); else this.drawPicture(g, comp!, d, bounds);
    // pixel grid at high zoom
    if (d.zoom * this.dpr >= 12) {
      g.strokeStyle = 'rgba(128,128,128,0.25)';
      g.lineWidth = 1;
      g.beginPath();
      const { sx, sy } = bounds;
      const x0 = Math.max(0, Math.floor(-x / sx)), x1 = Math.min(d.width, Math.ceil((this.main.width - x) / sx));
      const y0 = Math.max(0, Math.floor(-y / sy)), y1 = Math.min(d.height, Math.ceil((this.main.height - y) / sy));
      for (let i = x0; i <= x1; i++) { const px = Math.round(x + i * sx) + 0.5; g.moveTo(px, y); g.lineTo(px, y + h); }
      for (let j = y0; j <= y1; j++) { const py = Math.round(y + j * sy) + 0.5; g.moveTo(x, py); g.lineTo(x + w, py); }
      g.stroke();
    }
    g.restore();
  }

  /** When the picture last had to be composited again as a whole, or styles in a part of it (see livePicture). */
  private lastStale = 0;
  /** Such a change came just before, or a button is held: more are likely to follow. */
  private changing() { return pointerHeld() || performance.now() - this.lastStale < 250; }
  /** The view shows the preview of livePicture (the navigator waits for the full picture). */
  previewing = false;

  /**
   * While the picture keeps changing as a whole (a layer dragged, a gradient, a free transform, a brush on a layer
   * with effects, a slider), it is composited only where it is in view and at the size it is shown there: below
   * 100 % reduced, zoomed in the part in view at full size. On a large photo the whole picture at full size on every
   * mouse move made all of these lag. The full composite follows once the changes rest and no button is held
   * (sharpLater). Returns the preview and where it goes on the canvas (physical pixels), or null for the full picture.
   */
  private livePicture(d: Doc, bounds: PictureBounds, styled = false): { c: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null {
    if (!d.compositeStale && !styled) return null;
    const busy = this.changing() || !!d.holdPreview?.();
    this.lastStale = performance.now();
    if (!busy) return null;
    const dz = d.zoom * this.dpr;
    const { x: dx, y: dy, w: dw, h: dh, sx, sy } = bounds;
    const cw = this.main.width, ch = this.main.height;
    let sp: Space, x: number, y: number, w: number, h: number;
    if (dz < 1 - 1e-6) {
      // the picture where drawPicture puts it (dx, dy, dw × dh), the part of it on the canvas
      const x0 = Math.max(0, dx), y0 = Math.max(0, dy), x1 = Math.min(cw, dx + dw), y1 = Math.min(ch, dy + dh);
      if (x1 <= x0 || y1 <= y0) return null;
      sp = { w: x1 - x0, h: y1 - y0, sx, sy, ox: dx - x0, oy: dy - y0 };
      x = x0; y = y0; w = sp.w; h = sp.h;
    } else {
      // the picture's pixels in view, and one more around for the smoothing at the edges, drawn as drawPicture draws
      const rx = Math.max(0, Math.floor(-dx / sx) - 1), ry = Math.max(0, Math.floor(-dy / sy) - 1);
      const rx1 = Math.min(d.width, Math.ceil((cw - dx) / sx) + 1), ry1 = Math.min(d.height, Math.ceil((ch - dy) / sy) + 1);
      if (rx1 <= rx || ry1 <= ry) return null;
      sp = { w: rx1 - rx, h: ry1 - ry, sx: 1, sy: 1, ox: -rx, oy: -ry };
      const e = dz >= SQUARE_FROM ? 1 / 64 : 0;
      x = dx + rx * sx + e; y = dy + ry * sy + e; w = sp.w * sx; h = sp.h * sy;
    }
    this.sharpLater();
    return { c: d.previewComposite(sp), x, y, w, h };
  }

  /** The preview of livePicture in its place: 1:1, or the part in view scaled up as drawPicture scales the picture. */
  private drawLive(g: CanvasRenderingContext2D, p: { c: HTMLCanvasElement; x: number; y: number; w: number; h: number }, d: Doc) {
    const dz = d.zoom * this.dpr;
    if (dz <= 1 + 1e-6) g.drawImage(p.c, p.x, p.y);
    else {
      g.imageSmoothingEnabled = dz < SQUARE_FROM;
      g.imageSmoothingQuality = 'high';
      g.drawImage(p.c, p.x, p.y, p.w, p.h);
    }
  }

  /**
   * Draw the picture in physical pixels: exactly 1:1 at 100%, sharp bicubic below 100%
   * (the browser's own filter is bilinear and softens the image), smooth/pixelated above.
   */
  private drawPicture(g: CanvasRenderingContext2D, comp: HTMLCanvasElement, d: Doc, bounds: PictureBounds) {
    const dz = d.zoom * this.dpr;
    const { x: dx, y: dy, w: dw, h: dh } = bounds;
    if (Math.abs(dz - 1) < 1e-6) {
      g.drawImage(comp, dx, dy);
    } else if (dz < 1) {
      let s = this.scaled;
      if (!s || s.doc !== d.id || s.ver !== d.version || s.w !== dw || s.h !== dh) {
        // while the picture keeps changing (painting, sliders, filter previews) the sharp resampling of the
        // whole image (tens of ms on a large photo) waits: the browser's quick filter is drawn meanwhile,
        // and the sharp version follows a moment after the last change
        const now = performance.now();
        // (a mouse button held counts too: where each step was slow, more than 250 ms apart, every step of a
        // slider drag made the sharp version, which made each step slower still)
        const burst = s && s.doc === d.id && s.w === dw && s.h === dh && (now - this.lastChange < 250 || pointerHeld());
        this.lastChange = now;
        if (burst) {
          // (without the sharp resampling the browser's filter is what the picture gets anyway)
          if (sharpAvailable()) this.sharpLater();
          g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
          g.drawImage(comp, dx, dy, dw, dh);
          return;
        }
        const canvas = s?.canvas ?? document.createElement('canvas');
        // only a part changed since the sharp copy was made (a brush stroke): only that part is resampled again (the
        // whole picture took a moment after every stroke)
        const part = s && s.ok && s.doc === d.id && s.w === dw && s.h === dh ? d.changedSince(s.ver) : null;
        const ok = (!!part && resampleSharpPart(comp, dw, dh, canvas, part)) || resampleSharp(comp, dw, dh, canvas, true);
        s = this.scaled = { canvas, doc: d.id, ver: d.version, w: dw, h: dh, ok };
      }
      if (s.ok) g.drawImage(s.canvas, dx, dy);
      else { g.imageSmoothingQuality = 'high'; g.drawImage(comp, dx, dy, dw, dh); }
    } else {
      g.imageSmoothingEnabled = dz < SQUARE_FROM;
      g.imageSmoothingQuality = 'high';
      // (from 200 % on nudged by 1/64 px, as renderPaint draws a changed part)
      const e = dz >= SQUARE_FROM ? 1 / 64 : 0;
      g.drawImage(comp, dx + e, dy + e, dw, dh);
    }
  }

  renderOverlay() {
    const g = this.overlay.getContext('2d')!;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    const d = this.doc;
    const cursor = this.updateCursorStyle();
    if (!d) return;
    // View → Show Layer Edges (under the selection's outline and the tool's own frames)
    if (this.active) drawLayerEdges(g, this);
    // marching ants: thin black/white dashes flowing along continuous contours,
    // drawn in device pixels and snapped to the pixel grid so they stay crisp on HiDPI screens
    if (!d.selection) this.ants = null;
    if (d.selection && app.hideSelection !== d) {
      const k = this.dpr;
      const z = d.zoom * k;
      const offset = this.active ? app.selOffset : { x: 0, y: 0 };
      const ox = (d.panX + offset.x * d.zoom) * k, oy = (d.panY + offset.y * d.zoom) * k;
      const sel = d.selection, W = g.canvas.width, H = g.canvas.height;
      let ac = this.ants;
      if (!ac || ac.sel !== sel || ac.z !== z || ac.ox !== ox || ac.oy !== oy || ac.w !== W || ac.h !== H) {
        // A very complex edge (a speckled magic-wand selection, tens of thousands of islands): stroking it
        // as dashed lines took about a second, on every animation step. It is drawn as screen pixels instead
        // (edge pixels in a black and white pattern) and kept still; ordinary selections keep moving ants.
        const raster = sel.complexity > 40000;
        ac = this.ants = { sel, z, ox, oy, w: W, h: H, path: null, img: raster ? rasterAnts(sel, z, ox, oy, W, H) : null, still: raster };
        if (!raster) {
          // the outline path is built once per selection and view, not on every mouse move and animation step
          const path = new Path2D();
          for (const loop of sel.outline) {
            for (let i = 0; i < loop.length; i += 2) {
              const x = Math.round(loop[i] * z + ox) + 0.5, y = Math.round(loop[i + 1] * z + oy) + 0.5;
              if (i) path.lineTo(x, y); else path.moveTo(x, y);
            }
            path.closePath();
          }
          ac.path = path;
        }
      }
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      if (ac.img) g.drawImage(ac.img, 0, 0);
      else if (ac.path) {
        const dash = Math.max(3, Math.round(4 * k));
        g.lineWidth = k >= 1.5 ? 1.3 : 1;
        g.strokeStyle = '#fff';
        g.stroke(ac.path);
        g.strokeStyle = '#000';
        g.setLineDash([dash, dash]);
        g.lineDashOffset = -((this.antsPhase * Math.max(1, Math.round(k))) % (dash * 2));
        g.stroke(ac.path);
      }
      g.restore();
    }
    // A stamp preview would cover the pixel the eyedropper reads, or the point chosen as its source.
    const bs = this.active ? app.tool.brushSize() : 0;
    if (this.active && (!bs || cursor === 'none')) app.tool.overlay(g);
    this.drawGuides(g);
    // brush outline
    if (bs > 0 && this.pointer.inside && cursor === 'none') {
      const r = (bs * d.zoom) / 2;
      const { sx, sy } = this.pointer;
      g.save();
      g.beginPath();
      g.arc(sx, sy, Math.max(r, 1), 0, Math.PI * 2);
      g.strokeStyle = 'rgba(0,0,0,0.7)'; g.lineWidth = 2.5; g.stroke();
      g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 1; g.stroke();
      if (r < 4) {
        g.beginPath();
        g.moveTo(sx - 6, sy); g.lineTo(sx + 6, sy); g.moveTo(sx, sy - 6); g.lineTo(sx, sy + 6);
        g.stroke();
      }
      g.restore();
    }
    if (app.settings.rulers) this.drawRulers(g);
    if (this.active) this.drawGuideBadge(g);
  }

  pickAt(pe: PEvent) {
    const p = this.pixelAt(pe.sx, pe.sy), c = sampleColor(p.x, p.y, 1, true);
    if (c && app.colorPick) app.colorPick(c);
  }

  /* ---------- guides & rulers ---------- */
  private drawGuides(g: CanvasRenderingContext2D) {
    const d = this.doc!;
    g.save();
    g.lineWidth = 1;
    if (app.settings.showGuides !== false) {
      const byColor = new Map<string, { axis: 'h' | 'v'; pos: number }[]>();
      const add = (axis: 'h' | 'v', pos: number, i: number) => {
        const c = d.guideColor(axis, i);
        const key = `rgba(${c.r}, ${c.g}, ${c.b}, 0.9)`;
        let list = byColor.get(key);
        if (!list) { list = []; byColor.set(key, list); }
        list.push({ axis, pos });
      };
      for (let i = 0; i < d.guides.h.length; i++) add('h', d.guides.h[i], i);
      for (let i = 0; i < d.guides.v.length; i++) add('v', d.guides.v[i], i);
      for (const [stroke, list] of byColor) {
        g.strokeStyle = stroke;
        g.beginPath();
        for (const item of list) {
          if (item.axis === 'h') { const sy = Math.round(item.pos * d.zoom + d.panY) + 0.5; g.moveTo(0, sy); g.lineTo(this.w, sy); }
          else { const sx = Math.round(item.pos * d.zoom + d.panX) + 0.5; g.moveTo(sx, 0); g.lineTo(sx, this.h); }
        }
        g.stroke();
      }
    }
    g.restore();
    // what a dragged thing sticks to (in the view the drag is in)
    if (this.active) drawSnapHints(g, d, this.w, this.h);
  }

  /** Offset readout shown beside the pointer while a guide is dragged. */
  get guideDragBadge(): string | null {
    const gd = this.guideDrag, d = this.doc;
    if (this.dragging !== 'guide' || !gd || !d) return null;
    const pos = d.guides[gd.axis][gd.index];
    if (!Number.isFinite(pos)) return null;
    const val = Math.round(pos * 10) / 10;
    return `${gd.axis === 'v' ? 'X' : 'Y'}: ${val} ${t('dlg.px')}`;
  }

  private drawGuideBadge(g: CanvasRenderingContext2D) {
    const text = this.guideDragBadge;
    if (!text) return;
    const padX = 7, h = 20, offset = 16, margin = 6;
    g.save();
    g.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    const tw = Math.ceil(g.measureText(text).width) + padX * 2;
    const minX = (app.settings.rulers ? RB : 0) + margin;
    const minY = (app.settings.rulers ? RB : 0) + margin;
    let x = this.pointer.sx + offset;
    let y = this.pointer.sy + offset;
    if (x + tw + margin > this.w) x = this.pointer.sx - offset - tw;
    if (y + h + margin > this.h) y = this.pointer.sy - offset - h;
    x = Math.round(clamp(x, minX, Math.max(minX, this.w - tw - margin)));
    y = Math.round(clamp(y, minY, Math.max(minY, this.h - h - margin)));
    g.beginPath();
    g.roundRect(x, y, tw, h, 6);
    g.fillStyle = 'rgba(20, 20, 20, 0.82)';
    g.fill();
    g.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    g.lineWidth = 1;
    g.stroke();
    g.fillStyle = '#fff';
    g.fillText(text, x + padX, y + h / 2 + 0.5);
    g.restore();
  }

  private drawRulers(g: CanvasRenderingContext2D) {
    const d = this.doc!;
    const z = d.zoom;
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
    const step = steps.find(s => s * z >= 60) || 10000;
    const minor = step / (String(step).startsWith('25') ? 5 : step >= 10 && !String(step).startsWith('2') ? 10 : 4);
    g.save();
    // in the theme's colours: the window's, its separator and its quieter texts
    g.fillStyle = themeColor('--win');
    g.fillRect(0, 0, this.w, RB);
    g.fillRect(0, 0, RB, this.h);
    g.strokeStyle = themeColor('--sep-strong');
    g.beginPath(); g.moveTo(0, RB - 0.5); g.lineTo(this.w, RB - 0.5); g.moveTo(RB - 0.5, 0); g.lineTo(RB - 0.5, this.h); g.stroke();
    g.font = '9.5px ' + getComputedStyle(document.body).fontFamily;
    g.fillStyle = themeColor('--text2');
    g.strokeStyle = themeColor('--text3');
    g.beginPath();
    const x0 = Math.floor(-d.panX / z / minor) * minor, x1 = (this.w - d.panX) / z;
    for (let v = x0; v <= x1; v += minor) {
      const sx = Math.round(v * z + d.panX) + 0.5;
      if (sx < RB) continue;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      g.moveTo(sx, major ? 2 : RB - 5); g.lineTo(sx, RB);
      if (major) g.fillText(String(Math.round(v)), sx + 3, 10);
    }
    const y0 = Math.floor(-d.panY / z / minor) * minor, y1 = (this.h - d.panY) / z;
    for (let v = y0; v <= y1; v += minor) {
      const sy = Math.round(v * z + d.panY) + 0.5;
      if (sy < RB) continue;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      g.moveTo(major ? 2 : RB - 5, sy); g.lineTo(RB, sy);
      if (major) { g.save(); g.translate(10, sy + 3); g.rotate(-Math.PI / 2); g.fillText(String(Math.round(v)), -g.measureText(String(Math.round(v))).width - 3, 0); g.restore(); }
    }
    g.stroke();
    // pointer position markers
    if (this.pointer.inside) {
      g.strokeStyle = themeColor('--text-hi');
      g.beginPath();
      g.moveTo(Math.round(this.pointer.sx) + 0.5, 0); g.lineTo(Math.round(this.pointer.sx) + 0.5, RB);
      g.moveTo(0, Math.round(this.pointer.sy) + 0.5); g.lineTo(RB, Math.round(this.pointer.sy) + 0.5);
      g.stroke();
    }
    g.fillStyle = themeColor('--win');
    g.fillRect(0, 0, RB, RB);
    g.restore();
  }

  /**
   * Where the guide being dragged goes: under the pointer, on a whole pixel; with View → Snap it sticks to the edges
   * and middles of what the layers show and of the canvas, as well as symmetric/matching margins and equal intervals
   * with the other guides (Ctrl held: freely for the moment). The lines and gaps it sticks to are shown. With the
   * pointer out of the picture (or over its ruler) it does not stick: let go there, it is removed (see onUp), so it
   * is drawn where the pointer is, not on the edge it would stay on.
   */
  private guidePlace(pe: PEvent): number {
    const g = this.guideDrag!, d = this.doc!;
    const at = g.axis === 'h' ? pe.y : pe.x;
    const cross = g.axis === 'h' ? pe.x : pe.y;
    clearSmart();
    if (pe.ctrl || !snapEnabled() || this.guideOut(pe)) return Math.round(at);
    if (g.scene === undefined) {
      const otherGuides = {
        h: d.guides.h.filter((_, i) => !(g.axis === 'h' && i === g.index)),
        v: d.guides.v.filter((_, i) => !(g.axis === 'v' && i === g.index)),
      };
      g.scene = { ...snapScene(null, d).scene, guides: otherGuides };
    }
    return snapGuideIn(g.axis, at, cross, g.scene!).pos;
  }

  /** Ctrl pressed or let go while a guide is dragged: placed again where the pointer last was, sticking or not. */
  private guideCtrl(e: KeyboardEvent) {
    const g = this.guideDrag, last = g?.last;
    if (this.dragging !== 'guide' || !g || !last || !this.doc || e.repeat || (e.key !== 'Control' && e.key !== 'Meta')) return;
    g.last = { ...last, ctrl: e.ctrlKey || e.metaKey };
    this.doc.guides[g.axis][g.index] = this.guidePlace(g.last);
    this.renderOverlay();
  }

  /** Is the pointer, dragging a guide, out of the picture or over its ruler (let go there, the guide is removed)? */
  private guideOut(pe: PEvent): boolean {
    const g = this.guideDrag!, d = this.doc!, ptr = Math.round(g.axis === 'h' ? pe.y : pe.x);
    return g.axis === 'h' ? pe.sy < RB || ptr < 0 || ptr > d.height : pe.sx < RB || ptr < 0 || ptr > d.width;
  }

  private guideAt(pe: Pick<PEvent, 'sx' | 'sy'>): { axis: 'h' | 'v'; index: number } | null {
    const d = this.doc!;
    if (app.settings.showGuides === false) return null;
    for (let i = 0; i < d.guides.h.length; i++) if (Math.abs(d.guides.h[i] * d.zoom + d.panY - pe.sy) < 4) return { axis: 'h', index: i };
    for (let i = 0; i < d.guides.v.length; i++) if (Math.abs(d.guides.v[i] * d.zoom + d.panX - pe.sx) < 4) return { axis: 'v', index: i };
    return null;
  }

  /* ---------- cursor ---------- */
  isPanTool() { return !app.colorPick && (app.spaceDown || app.tool.id === 'hand'); }
  get ctrlHeld() { return this.cursorMods.ctrl; }
  get isLocked() { return this.locked(); }
  overGuideOrRuler(): boolean {
    if (!this.doc || !this.pointer.inside) return false;
    return !!(this.rulerAt(this.pointer) || (app.tool.id === 'move' && this.guideAt(this.pointer)));
  }

  private rulerAt({ sx, sy }: Pick<PEvent, 'sx' | 'sy'>) {
    if (!app.settings.rulers || (sx < RB) === (sy < RB)) return null;
    return sy < RB ? 'h' : 'v';
  }

  // The same priority as onDown. In particular, moving over a guide must never override the colour picker.
  private currentCursor(): string {
    if (!this.doc || !this.active) return 'default';
    if (this.dragging === 'pan') return 'grabbing';
    if (app.colorPick) return eyedropper;
    if (!this.dragging && this.isPanTool()) return 'grab';
    if (this.locked()) return 'default';
    const tool = app.tool;
    const { sx, sy, inside } = this.pointer;
    if (this.guideDrag) return this.guideDrag.axis === 'h' ? 'ns-resize' : 'ew-resize';
    if (inside && !this.dragging) {
      const axis = this.rulerAt(this.pointer) ?? (tool.id === 'move' ? this.guideAt(this.pointer)?.axis : null);
      if (axis) return axis === 'h' ? 'ns-resize' : 'ew-resize';
    }
    if (inside && tool.cursorAt) {
      const { shift, alt, ctrl } = this.cursorMods;
      return tool.cursorAt({ ...this.toDoc(sx, sy), sx, sy, shift, alt, ctrl });
    }
    return tool.brushSize() > 0 ? 'none' : tool.cursor;
  }

  // Keep the requested value: WebKit can serialize a URL differently when reading style.cursor back.
  private lastCursor = '';
  private updateCursorStyle() {
    const c = this.currentCursor();
    if (c !== this.lastCursor) {
      this.overlay.style.cursor = cursorCss(c);
      this.lastCursor = c;
    }
    return c;
  }

  updateCursor() { this.renderOverlay(); }

  /** Tools can change under a stationary pointer when a modifier is pressed or released. */
  updateCursorModifiers(e?: KeyboardEvent) {
    const next = { shift: !!e?.shiftKey, alt: !!e?.altKey, ctrl: !!(e?.ctrlKey || e?.metaKey) };
    const old = this.cursorMods;
    this.cursorMods = next;
    if (!app.tool.cursorAt || (old.shift === next.shift && old.alt === next.alt && old.ctrl === next.ctrl)) return;
    if (app.tool.brushSize()) this.renderOverlay();
    else this.updateCursorStyle();
  }

  /* ---------- input ---------- */
  private trackPointer(pe: PEvent) {
    this.pointer.sx = pe.sx; this.pointer.sy = pe.sy; this.pointer.inside = true;
    this.cursorMods = pe;
  }

  ev(e: PointerEvent | MouseEvent): PEvent {
    const r = this.overlay.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const p = this.doc ? this.toDoc(sx, sy) : { x: 0, y: 0 };
    const pe = e as PointerEvent;
    const pen = pe.pointerType === 'pen';
    return {
      x: p.x, y: p.y, sx, sy, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, button: e.button,
      pressure: pen ? (pe.pressure || 0.5) : 1, pen,
    };
  }

  /** An Adjust/filter window is open: the canvas only pans, zooms and moves its before/after line. */
  private locked() { return sideDialogOpen() && app.tool.id !== 'splitCompare' && app.tool.id !== 'blurGallery'; }

  private onDown(e: PointerEvent) {
    if (!this.doc) return;
    if (!this.active) { if (this.bound && !nudgeIfLocked()) app.activatePane(this); return; }
    // another button while a drag is under way (the wheel pressed to pan) waits: the drag was left unfinished,
    // and the next press began a new one over it (the Move tool's lifted pixels were lost)
    if (this.dragging) return;
    (document.activeElement as HTMLElement)?.blur?.();
    this.overlay.setPointerCapture(e.pointerId);
    if (this.isPanTool() || e.button === 1) {
      // (the Hand's own press: two of them are its double click, which fits the picture to the window)
      if (e.button === 0 && !app.spaceDown) this.presses[1] = app.tool;
      this.dragging = 'pan';
      const d = this.doc;
      this.panStart = { x: e.clientX, y: e.clientY, px: d.panX, py: d.panY };
      this.updateCursor();
      return;
    }
    if (e.button !== 0) return;
    const pe = this.ev(e);
    this.trackPointer(pe);
    const d = this.doc;
    // the colour picker's eyedropper reads the image, so it works from Gradient Map and Layer Style too
    if (app.colorPick) { this.dragging = 'pick'; this.pickAt(pe); return; }
    if (this.locked()) { nudgeSideDialog(); return; }
    // new guide dragged out of a ruler
    const axis = this.rulerAt(pe);
    if (axis) {
      if (app.settings.showGuides === false) { app.settings.showGuides = true; app.saveSettings(); }
      const index = d.addGuide(axis, axis === 'h' ? Math.round(pe.y) : Math.round(pe.x));
      this.guideDrag = { axis, index };
      this.dragging = 'guide';
      this.updateCursor();
      return;
    }
    if (app.tool.id === 'move') {
      const gh = this.guideAt(pe);
      if (gh) { this.guideDrag = { ...gh, from: d.guides[gh.axis][gh.index], press: gh.axis === 'h' ? pe.sy : pe.sx }; this.dragging = 'guide'; this.updateCursorStyle(); this.renderOverlay(); return; }
    }
    this.dragging = 'tool';
    this.presses[1] = app.tool;
    app.tool.down(pe);
    if (app.tool.cursorAt) this.updateCursorStyle();
  }

  private onMove(e: PointerEvent) {
    const pe = this.ev(e);
    this.trackPointer(pe);
    if (!this.doc || !this.active) return;
    app.statusbar.setCursor(this.pixelAt(pe.sx, pe.sy));
    if (this.dragging === 'pan') {
      const d = this.doc;
      const px = d.panX, py = d.panY;
      d.panX = this.panStart.px + (e.clientX - this.panStart.x);
      d.panY = this.panStart.py + (e.clientY - this.panStart.y);
      this.snapPan();
      // (no longer fitted only if the picture moved: one that fits in the window does not)
      if (d.panX !== px || d.panY !== py) d.autoFit = false;
      app.update('view');
      return;
    }
    if (this.dragging === 'pick') { this.pickAt(pe); return; }
    if (this.dragging === 'guide' && this.guideDrag) {
      this.guideDrag.last = pe;
      this.doc.guides[this.guideDrag.axis][this.guideDrag.index] = this.guidePlace(pe);
      this.renderOverlay();
      return;
    }
    // the button was let go where no pointerup came (outside the window): the drag ends here
    if (this.dragging && e.pointerType === 'mouse' && !e.buttons) { this.onUp(e); return; }
    if (this.dragging === 'tool') {
      const evs = (e.getCoalescedEvents?.() || []) as PointerEvent[];
      if (evs.length > 1) for (const ce of evs) app.tool.move(this.ev(ce));
      else app.tool.move(pe);
    } else if (!app.colorPick && !this.isPanTool() && !this.locked()) app.tool.hover(pe);
    this.renderOverlay();
  }

  private onUp(e: PointerEvent) {
    if (!this.dragging) return;
    const was = this.dragging;
    this.dragging = null;
    try { this.overlay.releasePointerCapture(e.pointerId); } catch {}
    if (was === 'tool' && this.doc) {
      const pe = this.ev(e);
      this.cursorMods = pe;
      app.tool.up({ ...pe, cancelled: e.type === 'pointercancel' });
    }
    if (was === 'guide' && this.guideDrag && this.doc) {
      const pe = this.ev(e);
      const g = this.guideDrag;
      const d = this.doc;
      // (a guide that was dragged goes where it is let go, sticking or not as Ctrl is then; one only clicked stays)
      if (g.last) d.guides[g.axis][g.index] = this.guidePlace(pe);
      const pos = d.guides[g.axis][g.index];
      // dragged out of the picture, or back onto its ruler, a guide is removed; one that lies outside the picture (a
      // PSD can have such) and was only clicked stays where it is. Out of the picture is where the pointer is let go
      // (there the guide does not stick to the edge, see guidePlace; one on the edge dragged just past it is taken
      // away too, as the pointer has moved).
      const outside = this.guideOut(pe);
      const moved = pos !== g.from || (g.press !== undefined && (g.axis === 'h' ? pe.sy : pe.sx) !== g.press);
      const removed = outside && moved;
      if (removed) d.removeGuide(g.axis, g.index);
      const label = g.from === undefined ? 'h.newGuide' : removed ? 'h.deleteGuide' : 'h.moveGuide';
      app.guidesEdited(d, label);
      this.guideDrag = null;
      clearSmart();
      this.renderOverlay();
    }
    this.updateCursor();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    if (!this.active && this.bound) { if (nudgeIfLocked()) return; app.activatePane(this); }
    const d = this.doc;
    if (!d) return;
    // a pinch already zooms by its gesture events: should WebKit send it as Ctrl + wheel as well, it would zoom twice
    if (e.ctrlKey && performance.now() - this.pinchAt < 250) return;
    const r = this.overlay.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    // the wheel scrolls (Ctrl or Alt + wheel zooms); with Settings → Zoom with scroll wheel it zooms around the
    // pointer (Shift + wheel and a sideways wheel still scroll). A touchpad's pinch comes as Ctrl + wheel: it zooms
    // either way (in Safari and the macOS app it comes as gesture events instead, see onPinch).
    const zooms = app.settings.wheelZoom === true && !e.shiftKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX);
    if (e.ctrlKey || e.altKey || e.metaKey || zooms) {
      const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
      this.setZoom(d.zoom * f, sx, sy);
    } else {
      const k = e.deltaMode === 1 ? 20 : 1;
      const px = d.panX, py = d.panY;
      if (e.shiftKey) d.panX -= (e.deltaY || e.deltaX) * k;
      else { d.panX -= e.deltaX * k; d.panY -= e.deltaY * k; }
      this.snapPan();
      if (d.panX !== px || d.panY !== py) d.autoFit = false;
      app.update('view');
    }
  }

  /**
   * A trackpad pinch in Safari and the macOS app: WebKit sends it as gesture events instead of Ctrl + wheel, and
   * zooms the whole page unless they are cancelled. `scale` is how far the fingers have spread since the pinch
   * began, so the picture takes the zoom it had then times `scale`, around the pointer (within the usual zoom
   * limits, whatever Zoom with scroll wheel says).
   */
  private onPinch(e: PinchEvent) {
    e.preventDefault();
    this.pinchAt = performance.now();
    if (e.type === 'gesturestart') {
      this.pinch = null;
      if (!this.active && this.bound) { if (nudgeIfLocked()) return; app.activatePane(this); }
      if (this.doc) this.pinch = { doc: this.doc, zoom: this.doc.zoom };
      return;
    }
    const p = this.pinch;
    // the last change already set the zoom (the end event's scale is not to be relied on)
    if (e.type === 'gestureend') { this.pinch = null; return; }
    if (!p || p.doc !== this.doc || !(e.scale! > 0)) return;
    const r = this.overlay.getBoundingClientRect();
    const at = typeof e.clientX === 'number' && typeof e.clientY === 'number' ? { sx: e.clientX - r.left, sy: e.clientY - r.top }
      : this.pointer.inside ? this.pointer : { sx: this.w / 2, sy: this.h / 2 };
    this.setZoom(p.zoom * e.scale!, at.sx, at.sy);
  }
}

/** WebKit's gesture event (a trackpad pinch in Safari and the macOS app), missing from the DOM typings. */
type PinchEvent = Event & { scale?: number; clientX?: number; clientY?: number };

/** True (and the open side window shakes) when an Adjust/filter window blocks switching panes. */
function nudgeIfLocked(): boolean { return sideDialogOpen() && nudgeSideDialog(); }

/**
 * The selection edge as screen pixels: the selection mask scaled to the view, and every inside pixel next to
 * an outside one painted black or white in 4-pixel steps (still marching ants, at any number of islands).
 */
function rasterAnts(sel: Selection, z: number, ox: number, oy: number, W: number, H: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = z < 1;
  g.drawImage(sel.mask, ox, oy, sel.width * z, sel.height * z);
  const src = g.getImageData(0, 0, W, H), a = src.data;
  const out = g.createImageData(W, H), o = out.data;
  // zoomed out, a small island becomes a faint pixel: any coverage counts, so it keeps an outline
  const th = z < 1 ? 1 : 128;
  const inside = (i: number) => a[i * 4 + 3] >= th;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) {
      if (!inside(i) || (inside(i - 1) && inside(i + 1) && inside(i - W) && inside(i + W))) continue;
      const v = ((x + y) >> 2) & 1 ? 0 : 255;
      const p = i * 4;
      o[p] = o[p + 1] = o[p + 2] = v; o[p + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  return c;
}
