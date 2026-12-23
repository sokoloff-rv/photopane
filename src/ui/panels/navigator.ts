import { app } from '../../app';
import type { Doc } from '../../core/document';
import { el, clamp } from '../../core/util';
import { Panel } from './panel';
import { iconButton } from '../controls';
import { pointerHeld } from '../viewport';
import { t } from '../../i18n';
import { evalNumber } from '../numexpr';
import { checkerPattern } from '../checker';

export class NavigatorPanel extends Panel {
  private canvas: HTMLCanvasElement;
  private slider: HTMLInputElement;
  private pct: HTMLInputElement;
  private box = { x: 0, y: 0, w: 0, h: 0, scale: 1 };

  constructor() {
    super('panel.navigator', 'nav');
    this.canvas = el('canvas', { class: 'nav-canvas' }) as HTMLCanvasElement;
    this.slider = el('input', { type: 'range', class: 'range', min: -460, max: 416, step: 1 }) as HTMLInputElement;
    this.pct = el('input', { class: 'nav-pct', title: t('nav.zoomHint') }) as HTMLInputElement;
    this.pct.addEventListener('focus', () => this.pct.select());
    // (the press that gives the field the focus does not put the caret into its text: in Safari that undid the
    // selection, and what was typed went into the old number; pressed again, the field is edited as usual)
    this.pct.addEventListener('mousedown', e => { if (document.activeElement !== this.pct) { e.preventDefault(); this.pct.focus(); } });
    this.pct.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') this.pct.blur();
      if (e.key === 'Escape') { this.pct.value = ''; this.pct.blur(); }
    });
    this.pct.addEventListener('change', () => {
      const v = evalNumber(this.pct.value);
      if (v !== null && v > 0 && app.doc) app.viewport.setDeviceZoom(v / 100);
      this.render();
    });
    this.pct.addEventListener('blur', () => setTimeout(() => this.render(), 0));
    this.slider.addEventListener('input', () => app.viewport.setDeviceZoom(Math.pow(2, +this.slider.value / 100)));
    // A double click on the slider: the zoom a picture gets as it is opened, for the view as it is now (fitted into it,
    // never past 100 %), and it follows the window's size again until it is changed by hand. The very call App.addDoc
    // makes, so the two cannot differ. (Its two presses have moved the thumb and the zoom on the way: the fit comes last.)
    const reset = () => { if (app.doc) app.viewport.fit(true); };
    // where and when the slider was last pressed: a press that then moved is a drag of the thumb, no click and no tap
    let press = { at: -1e9, x: 0, y: 0 };
    this.slider.addEventListener('pointerdown', e => { press = { at: e.timeStamp, x: e.clientX, y: e.clientY }; });
    // (a click on the slider and at once a drag from the same spot: the drag's release comes as a double click too,
    // at the place it was let go; the zoom dragged to stays)
    this.slider.addEventListener('dblclick', e => { if (Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 4) reset(); });
    // A finger's taps on a slider move its thumb and are no clicks, so no double click comes of them: two taps close in
    // time and place are one (a tap: let go soon after and where it was pressed, so not the end of a drag), after
    // everything the second tap itself does to the slider.
    let tap = { at: -1e9, x: 0, y: 0 };
    this.slider.addEventListener('pointerup', e => {
      // (let go by the pointer it gives up the keyboard, which Chromium gave it: Ctrl+Z is the editor's next)
      this.slider.blur();
      if (e.pointerType === 'mouse') return;
      const isTap = e.timeStamp - press.at < 300 && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 10;
      const second = isTap && e.timeStamp - tap.at < 400 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 16;
      tap = { at: isTap && !second ? e.timeStamp : -1e9, x: e.clientX, y: e.clientY };
      if (second) setTimeout(reset, 0);
    });
    const out = iconButton('zoomOut', t('cmd.zoomOut'), () => app.viewport.zoomStep(-1));
    const inn = iconButton('zoomIn', t('cmd.zoomIn'), () => app.viewport.zoomStep(1));
    this.body.append(el('div', { class: 'nav-view' }, this.canvas), el('div', { class: 'nav-zoom' }, out, this.slider, inn, this.pct));
    this.canvas.addEventListener('pointerdown', e => {
      this.canvas.setPointerCapture(e.pointerId);
      const go = (ev: PointerEvent) => this.centerAt(ev);
      go(e);
      const up = () => { this.canvas.removeEventListener('pointermove', go); this.canvas.removeEventListener('pointerup', up); };
      this.canvas.addEventListener('pointermove', go);
      this.canvas.addEventListener('pointerup', up);
    });
    new ResizeObserver(() => requestAnimationFrame(() => this.render())).observe(this.canvas.parentElement!);
  }

  /** The copy drawn last (`doc` its document's id: a closed one is not held by it). */
  private thumb: { canvas: HTMLCanvasElement; doc: number; ver: number; at: number } | null = null;
  private thumbTimer = 0;
  /** Small copy of the picture; while it keeps changing it is redrawn at most every 200 ms. */
  private thumbnail(d: Doc, tw: number, th: number): HTMLCanvasElement {
    let t = this.thumb;
    const fresh = t && t.doc === d.id && t.canvas.width === tw && t.canvas.height === th;
    if (fresh && t!.ver === d.version) return t!.canvas;
    const now = performance.now();
    // (while a mouse button is held, a stroke or a slider drag, the copy waits: it is made from the whole picture; so
    // it does while the view shows a preview of the picture still changing, until the view has the whole picture)
    if (fresh && (now - t!.at < 200 || pointerHeld() || app.viewport.previewing)) {
      if (!this.thumbTimer) this.thumbTimer = window.setTimeout(() => { this.thumbTimer = 0; this.render(); }, 220);
      return t!.canvas;
    }
    const c = t?.canvas ?? document.createElement('canvas');
    if (c.width !== tw || c.height !== th) { c.width = tw; c.height = th; }
    const g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    // only a part changed since (a brush stroke): only that part of the copy is drawn again, from that part of the
    // picture (reducing the whole of a large picture took a good moment after every stroke)
    const part = fresh ? d.changedSince(t!.ver) : null;
    if (part) {
      const k = tw / d.width, kh = th / d.height;
      const x0 = Math.max(0, Math.floor(part.x * k) - 2), y0 = Math.max(0, Math.floor(part.y * kh) - 2);
      const x1 = Math.min(tw, Math.ceil((part.x + part.w) * k) + 2), y1 = Math.min(th, Math.ceil((part.y + part.h) * kh) + 2);
      if (x1 > x0 && y1 > y0) {
        g.clearRect(x0, y0, x1 - x0, y1 - y0);
        g.drawImage(d.displayComposite(), x0 / k, y0 / kh, (x1 - x0) / k, (y1 - y0) / kh, x0, y0, x1 - x0, y1 - y0);
      }
    } else {
      g.clearRect(0, 0, tw, th);
      g.drawImage(d.displayComposite(), 0, 0, tw, th);
    }
    t = this.thumb = { canvas: c, doc: d.id, ver: d.version, at: now };
    return c;
  }

  private centerAt(e: PointerEvent) {
    const d = app.doc;
    if (!d) return;
    const r = this.canvas.getBoundingClientRect();
    const x = (e.clientX - r.left - this.box.x) / this.box.scale;
    const y = (e.clientY - r.top - this.box.y) / this.box.scale;
    d.autoFit = false;
    d.panX = app.viewport.w / 2 - x * d.zoom;
    d.panY = app.viewport.h / 2 - y * d.zoom;
    app.viewport.snapPan();
    app.update('view');
  }

  render() {
    this.renderTitle();
    // the slider's tooltip and its name in the language chosen now
    const tip = t('nav.sliderHint');
    if (this.slider.dataset.tip !== tip) { this.slider.dataset.tip = tip; this.slider.setAttribute('aria-label', t('nav.zoom')); }
    const d = app.doc;
    const view = this.canvas.parentElement!;
    const W = Math.max(40, view.clientWidth), H = Math.max(40, view.clientHeight);
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(W * dpr)), ch = Math.max(1, Math.round(H * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    this.canvas.style.width = W + 'px'; this.canvas.style.height = H + 'px';
    const g = this.canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!d) { this.pct.value = ''; this.pct.disabled = true; return; }
    this.pct.disabled = false;
    const scale = Math.min(W / d.width, H / d.height);
    const w = d.width * scale, h = d.height * scale;
    const x = (W - w) / 2, y = (H - h) / 2;
    this.box = { x, y, w, h, scale };
    // the transparent parts over the transparency grid, as on the canvas (smaller squares)
    g.fillStyle = checkerPattern(g, 4); g.fillRect(x, y, w, h);
    g.drawImage(this.thumbnail(d, Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr))), x, y, w, h);
    // viewport rectangle
    const vp = app.viewport;
    const vx = x + (-d.panX / d.zoom) * scale, vy = y + (-d.panY / d.zoom) * scale;
    const vw = (vp.w / d.zoom) * scale, vh = (vp.h / d.zoom) * scale;
    // the view's frame and the dimming outside it are drawn on the picture only, never beside it; with the whole
    // picture in view there is neither. (Drawn over the whole navigator they left lines beside the picture, and the corner
    // clamped while the size was kept dimmed a line along the right and bottom edges.)
    const x0 = clamp(vx, x, x + w), y0 = clamp(vy, y, y + h);
    const x1 = Math.max(x0, clamp(vx + vw, x, x + w)), y1 = Math.max(y0, clamp(vy + vh, y, y + h));
    const whole = x0 <= x + 0.5 && y0 <= y + 0.5 && x1 >= x + w - 0.5 && y1 >= y + h - 0.5;
    if (!whole) {
      g.save();
      g.beginPath(); g.rect(x, y, w, h); g.rect(x0, y0, x1 - x0, y1 - y0);
      g.fillStyle = 'rgba(0,0,0,0.45)'; g.fill('evenodd');
      if (x1 - x0 >= 1 && y1 - y0 >= 1) {
        g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1;
        g.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
      }
      g.restore();
    }
    const dz = app.viewport.deviceZoom();
    // (also while the slider has the focus, reached with Tab: the zoom set by the window resized or by the wheel moves
    // the thumb; while it is dragged this is the value it already has)
    const sv = String(Math.round(Math.log2(dz) * 100));
    if (this.slider.value !== sv) this.slider.value = sv;
    if (document.activeElement !== this.pct) this.pct.value = Math.round(dz * 1000) / 10 + '%';
  }
}
