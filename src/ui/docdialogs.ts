import { app } from '../app';
import { Doc } from '../core/document';
import { Layer, Surface } from '../core/layer';
import { Selection } from '../core/selection';
import { createCanvas, ctx2d, el } from '../core/util';
import { css } from '../core/color';
import { transformText } from '../core/text';
import { cropDocument, transformLayer } from '../core/ops';
import { scaledEffects } from '../core/effects';
import { t, fmtNum } from '../i18n';
import { openDialog, toast } from './dialog';
import { numberField, select, checkbox } from './controls';

type Method = 'auto' | 'bicubic' | 'bilinear' | 'nearest';

/**
 * The largest picture: 30000 pixels a side (what the size fields allow) and 16384 × 16384 pixels in all, the most a
 * canvas holds in Chromium and WebKit alike (a larger one is made empty: nothing can be drawn into it or read).
 */
export const MAX_DOC_SIDE = 30000, MAX_DOC_AREA = 16384 * 16384;
/**
 * Why a picture of w × h pixels cannot be made (said to the user), or null when it can. `now`: the picture it is
 * made from, when a side of it is already over 30000 (opened from a file): a side may then be as long as its
 * longest one, so that it can still be made smaller.
 */
export function docSizeProblem(w: number, h: number, now?: { width: number; height: number }): string | null {
  const side = Math.max(MAX_DOC_SIDE, now?.width ?? 0, now?.height ?? 0);
  if (w <= side && h <= side && w * h <= MAX_DOC_AREA) return null;
  // (megapixels rounded up, the limit down: just over it never reads as the limit itself)
  return t('dlg.tooBig', `${fmtNum(w)} × ${fmtNum(h)}`, fmtNum(Math.ceil(w * h / 1e5) / 10, 1), fmtNum(side), fmtNum(Math.floor(MAX_DOC_AREA / 1e5) / 10, 1));
}

/** High quality resampling (stepwise halving for strong downscales). */
export function resample(src: HTMLCanvasElement, w: number, h: number, method: Method): HTMLCanvasElement {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  let cur = src;
  if (method !== 'nearest') {
    while (cur.width / 2 >= w && cur.height / 2 >= h) {
      const half = createCanvas(Math.ceil(cur.width / 2), Math.ceil(cur.height / 2));
      const g = ctx2d(half);
      g.imageSmoothingQuality = 'high';
      g.drawImage(cur, 0, 0, half.width, half.height);
      cur = half;
    }
  }
  const out = createCanvas(w, h);
  const g = ctx2d(out);
  g.imageSmoothingEnabled = method !== 'nearest';
  g.imageSmoothingQuality = method === 'bilinear' ? 'medium' : 'high';
  g.drawImage(cur, 0, 0, w, h);
  return out;
}

export function resizeDocument(d: Doc, W: number, H: number, method: Method) {
  const sx = W / d.width, sy = H / d.height;
  d.scaleX *= sx; d.scaleY *= sy;
  const scaleSurface = (s: Surface) => {
    const nx = Math.round(s.x * sx), ny = Math.round(s.y * sy);
    const nw = Math.max(1, Math.round((s.x + s.w) * sx) - nx), nh = Math.max(1, Math.round((s.y + s.h) * sy) - ny);
    s.replace(resample(s.canvas, nw, nh, method), nx, ny);
  };
  // the layer styles keep their size in the picture (stretched unevenly: by the average of the two directions)
  const k = Math.sqrt(sx * sy);
  const walk = (l: Layer) => {
    if (l.kind === 'text' && l.text) transformText(l, new DOMMatrix().scale(sx, sy));
    else if (!l.isGroup) scaleSurface(l.content);
    if (l.mask) scaleSurface(l.mask);
    l.effects = scaledEffects(l.effects, k);
    l.children.forEach(walk);
    l.touch();
  };
  d.root.children.forEach(walk);
  if (d.selection) {
    const c = createCanvas(W, H);
    const g = ctx2d(c); g.imageSmoothingQuality = 'high';
    g.drawImage(d.selection.mask, 0, 0, W, H);
    d.selection = Selection.fromMask(c);
  }
  d.guides = { h: d.guides.h.map(y => y * sy), v: d.guides.v.map(x => x * sx) };
  d.width = W; d.height = H;
  d.invalidate();
}

export function imageSizeDialog() {
  const d = app.doc;
  if (!d) return;
  let w = d.width, h = d.height, linked = true, ppi = d.ppi;
  let method: Method = (app.settings.resample as Method) || 'auto';
  const ratio = d.width / d.height;
  const pct = el('span', { class: 'muted sm mono' });
  const updPct = () => { pct.textContent = `${Math.round(w / d.width * 1000) / 10}% × ${Math.round(h / d.height * 1000) / 10}%  ·  ${(w * h / 1e6).toFixed(1)} MP`; };
  // the scale shows the width's percentage (within its range) once the width or height is set (the line under
  // them shows both)
  const sizeSet = () => { pctField.set(Math.min(1000, Math.max(1, Math.round(w / d.width * 1000) / 10))); updPct(); };
  const wf = numberField({ value: w, min: 1, max: 30000, unit: t('dlg.px'), width: 64, onChange: v => { w = v; if (linked) { h = Math.max(1, Math.round(v / ratio)); hf.set(h); } sizeSet(); } });
  const hf = numberField({ value: h, min: 1, max: 30000, unit: t('dlg.px'), width: 64, onChange: v => { h = v; if (linked) { w = Math.max(1, Math.round(v * ratio)); wf.set(w); } sizeSet(); } });
  const pctField = numberField({ value: 100, min: 1, max: 1000, step: 0.1, unit: '%', width: 52, onChange: v => { w = Math.max(1, Math.round(d.width * v / 100)); h = Math.max(1, Math.round(d.height * v / 100)); wf.set(w); hf.set(h); updPct(); } });
  // the print density kept with the file: it changes no pixel, and the pixel size does not change it
  const ppiField = numberField({ value: ppi, min: 1, max: 30000, unit: t('dlg.ppi'), width: 64, onChange: v => (ppi = v) });
  updPct();
  const body = el('div', { class: 'form' },
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.current')), el('span', { class: 'mono' }, `${d.width} × ${d.height} ${t('dlg.px')}`)),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.scale')), pctField),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.width')), wf),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.height')), hf),
    el('div', { class: 'form-row' }, el('label', {}, ''), checkbox(t('dlg.constrain'), linked, v => (linked = v))),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.resample')),
      select<Method>([{ value: 'auto', label: t('dlg.rs.auto') }, { value: 'bicubic', label: t('dlg.rs.bicubic') }, { value: 'bilinear', label: t('dlg.rs.bilinear') }, { value: 'nearest', label: t('dlg.rs.nearest') }], method, v => (method = v))),
    el('div', { class: 'form-row' }, el('label', {}, ''), pct),
    // (below Resample, which has nothing to do with it)
    el('div', { class: 'form-row' }, el('label', { title: t('dlg.resolutionTip') }, t('dlg.resolution')), ppiField));
  openDialog({
    title: t('cmd.imageSize'), body, width: 420,
    onOk: () => {
      const sized = w !== d.width || h !== d.height;
      if (!sized && ppi === d.ppi) return;
      // (a scale or a linked side can give more than the fields allow; the window stays open with the values)
      const why = sized ? docSizeProblem(w, h, d) : null;
      if (why) { toast(why, 'error', 6000); return false; }
      // the resolution alone: a step of its own, no pixel touched
      d.ppi = ppi;
      if (!sized) { app.commit('cmd.imageSize'); return; }
      app.settings.resample = method; app.saveSettings();
      // a picture fitted to the window is fitted again; one zoomed by hand keeps its zoom and what is in the middle
      const fitted = d.autoFit, ow = d.width, oh = d.height;
      resizeDocument(d, w, h, method);
      app.commit('cmd.imageSize');
      if (fitted) app.viewport.fit(true); else app.viewport.keepView(d.width / ow, d.height / oh);
    },
  });
}

export function canvasSizeDialog() {
  const d = app.doc;
  if (!d) return;
  /** width and height in pixels or in percent of the current size (the last unit chosen is kept) */
  let unit: 'px' | 'pct' = app.settings.canvasUnit === 'pct' ? 'pct' : 'px';
  let relative = false;
  let w = unit === 'px' ? d.width : 100, h = unit === 'px' ? d.height : 100;
  let ax = 1, ay = 1;
  let fill: 'transparent' | 'bg' | 'white' | 'black' = 'transparent';
  const px = (v: number, now: number) => (unit === 'px' ? v : Math.round(now * v / 100));
  /** a side of the new canvas in whole pixels (up to 30000, as everywhere), from a field's value in pixels */
  const side = (v: number, now: number) => Math.max(1, Math.min(30000, relative ? now + v : v));
  const newSize = () => [d.width, d.height].map((now, i) => side(px(i ? h : w, now), now));
  const result = el('span', { class: 'muted sm mono' });
  const updResult = () => {
    const [W, H] = newSize();
    result.textContent = `${W} × ${H} ${t('dlg.px')}  ·  ${Math.round(W / d.width * 1000) / 10}% × ${Math.round(H / d.height * 1000) / 10}%`;
  };
  const field = (v: number, set: (v: number) => void) => unit === 'px'
    ? numberField({ value: v, min: -30000, max: 30000, unit: t('dlg.px'), width: 64, onChange: x => { set(x); updResult(); } })
    : numberField({ value: v, min: -100, max: 1000, step: 0.1, unit: '%', width: 64, onChange: x => { set(x); updResult(); } });
  let wf = field(w, v => (w = v)), hf = field(h, v => (h = v));
  const unitSel = select<'px' | 'pct'>([{ value: 'px', label: t('dlg.unitPx') }, { value: 'pct', label: t('dlg.unitPct') }], unit, u => {
    if (u === unit) return;
    // the same size in the other unit: the canvas it gives (within the limits), the percentage not rounded, so
    // switching back gives the same pixels
    const r = (v: number, now: number) => { const s = side(px(v, now), now) - (relative ? now : 0); return u === 'px' ? s : s / now * 100; };
    w = r(w, d.width); h = r(h, d.height); unit = u;
    const nw = field(w, v => (w = v)), nh = field(h, v => (h = v));
    wf.replaceWith(nw); hf.replaceWith(nh); wf = nw; hf = nh;
    updResult();
  });
  updResult();
  const grid = el('div', { class: 'align-grid' });
  const renderGrid = () => {
    grid.innerHTML = '';
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const b = el('button', { class: i === ax && j === ay ? 'on' : '' });
      b.addEventListener('click', () => { ax = i; ay = j; renderGrid(); });
      grid.append(b);
    }
  };
  renderGrid();
  const body = el('div', { class: 'form' },
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.current')), el('span', { class: 'mono' }, `${d.width} × ${d.height} ${t('dlg.px')}`)),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.units')), unitSel),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.width')), wf),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.height')), hf),
    el('div', { class: 'form-row' }, el('label', {}, ''), checkbox(t('dlg.relative'), relative, v => {
      relative = v;
      w = v ? 0 : unit === 'px' ? d.width : 100; h = v ? 0 : unit === 'px' ? d.height : 100; wf.set(w); hf.set(h);
      updResult();
    })),
    el('div', { class: 'form-row' }, el('label', {}, ''), result),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.anchor')), grid),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.extension')),
      select([{ value: 'transparent', label: t('dlg.bg.transparent') }, { value: 'bg', label: t('dlg.bg.bgColor') }, { value: 'white', label: t('dlg.bg.white') }, { value: 'black', label: t('dlg.bg.black') }], fill, v => (fill = v as any))));
  openDialog({
    title: t('cmd.canvasSize'), body, width: 420,
    onOk: () => {
      app.settings.canvasUnit = unit; app.saveSettings();
      const [W, H] = newSize();
      if (W === d.width && H === d.height) return;
      const why = docSizeProblem(W, H);
      if (why) { toast(why, 'error', 6000); return false; }
      // (toward zero: shrunk and enlarged back by an odd number of pixels, the picture comes back to its place)
      const x = -Math.trunc((W - d.width) * ax / 2), y = -Math.trunc((H - d.height) * ay / 2);
      const oldW = d.width, oldH = d.height, fitted = d.autoFit;
      // as in Photoshop, only the canvas changes: what layers have beyond its edge is kept (hidden, not cut)
      cropDocument(d, { x, y, w: W, h: H }, false);
      if (fill !== 'transparent' && (W > oldW || H > oldH)) {
        const color = fill === 'bg' ? css(app.bg) : fill;
        // the bottom layer, under which the colour goes, is the picture's background, as Photoshop's Background
        // (which Canvas Size does cut): what it kept hidden beyond the old edge does not cover the new border
        const base = d.root.children[0];
        if (base && base.kind === 'raster') {
          const s = base.content, g = s.ctx;
          g.save();
          g.beginPath(); g.rect(0, 0, s.w, s.h); g.rect(-x - s.x, -y - s.y, oldW, oldH); g.clip('evenodd');
          g.clearRect(0, 0, s.w, s.h);
          g.restore();
          s.dirty = 'all'; base.touch();
        }
        const l = new Layer('raster', t('layers.background'), W, H);
        const g = l.content.ctx;
        g.fillStyle = color; g.fillRect(0, 0, W, H);
        g.clearRect(-x, -y, oldW, oldH);
        d.root.children.unshift(l); l.parent = d.root;
        if (d.root.children[1]) d.root.children[1].clipped = false;
      }
      app.commit('cmd.canvasSize');
      // a picture fitted to the window is fitted again; zoomed by hand, the zoom stays and the picture stays where it was
      if (fitted) app.viewport.fit(true);
      else { d.panX += x * d.zoom; d.panY += y * d.zoom; app.viewport.snapPan(); app.update('view'); }
    },
  });
}

export function rotateArbitraryDialog() {
  const d = app.doc;
  if (!d) return;
  let angle = app.settings.rotAngle ?? 15;
  let cw = true;
  const body = el('div', { class: 'form' },
    el('div', { class: 'form-row' }, el('label', {}, t('opt.angle')), numberField({ value: angle, min: 0, max: 359.99, step: 0.01, unit: '°', width: 60, onChange: v => (angle = v) })),
    el('div', { class: 'form-row' }, el('label', {}, ''),
      select([{ value: 'cw', label: t('dlg.cw') }, { value: 'ccw', label: t('dlg.ccw') }], 'cw', v => (cw = v === 'cw'))));
  openDialog({
    title: t('cmd.rotArbitrary'), body, width: 360,
    onOk: () => {
      if (!angle) return;
      app.settings.rotAngle = angle; app.saveSettings();
      const fitted = d.autoFit;
      rotateDocument(d, (cw ? 1 : -1) * angle);
      app.commit('cmd.rotation');
      if (fitted) app.viewport.fit(true); else app.viewport.centerPicture();
    },
  });
}

/** Rotate the whole document by an arbitrary angle; the canvas grows to fit. */
export function rotateDocument(d: Doc, deg: number) {
  const r = deg * Math.PI / 180;
  const W = d.width, H = d.height;
  const nw = Math.ceil(Math.abs(W * Math.cos(r)) + Math.abs(H * Math.sin(r)));
  const nh = Math.ceil(Math.abs(W * Math.sin(r)) + Math.abs(H * Math.cos(r)));
  const m = new DOMMatrix().translate(nw / 2, nh / 2).rotate(deg).translate(-W / 2, -H / 2);
  for (const l of d.root.children) transformLayer(l, m);
  if (d.selection) {
    const c = createCanvas(nw, nh);
    const g = ctx2d(c); g.setTransform(m); g.drawImage(d.selection.mask, 0, 0);
    d.selection = Selection.fromMask(c);
  }
  d.width = nw; d.height = nh;
  d.guides = { h: [], v: [] };
  d.invalidate();
}
