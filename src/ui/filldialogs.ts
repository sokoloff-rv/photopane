import { app } from '../app';
import { RGB, css, gray } from '../core/color';
import { fillWholeMask } from '../core/maskpixels';
import { createCanvas, ctx2d, el } from '../core/util';
import { compositeStroke } from '../tools/paint';
import { t } from '../i18n';
import { openDialog } from './dialog';
import { numberField, select, colorSwatch } from './controls';
import { confirmFillModel, contentAwareFillSelection, fillMethodOptions, selectionFillHasSource, showFillMethodNote } from './contentfill';
import { aiSettings, defaultFillMethod, FillMethod } from '../ai/cloud';

type FillSource = 'fg' | 'bg' | 'color' | 'content' | 'white' | 'black' | 'gray';
const SOURCES: FillSource[] = ['fg', 'bg', 'color', 'content', 'white', 'black', 'gray'];

/** Composite a document-sized colored buffer onto the paint target. `fill`: it is the colour all over the selection. */
function applyDocBuffer(buf: HTMLCanvasElement, opacity: number, color: RGB, fill = false) {
  const target = app.paintTarget();
  if (!target) return false;
  const d = app.doc!;
  const s = target.surface;
  s.ensureCovers({ x: 0, y: 0, w: d.width, h: d.height });
  if (!(fill && opacity === 1 && target.isMask && fillWholeMask(s, d.selection, gray(color)))) compositeStroke(s.ctx, buf, target, 'paint', opacity, color, -s.x, -s.y);
  s.markDirtyDoc({ x: 0, y: 0, w: d.width, h: d.height });
  target.layer.touch();
  return true;
}

/** Edit → Fill… (Shift+F5) */
export function fillDialog() {
  if (!app.paintTarget()) return;
  const d = app.doc;
  if (!d) return;
  let src: FillSource = SOURCES.includes(app.settings.fillSrc) ? app.settings.fillSrc : 'fg';
  // Content-Aware fills a selected area of a layer's pixels: offered only with a selection, not on a mask
  const contentOk = !!d.selection && !app.paintTarget()?.isMask;
  if (src === 'content' && !contentOk) src = 'fg';
  let custom: RGB = app.settings.fillColor || { r: 128, g: 128, b: 128 };
  let opacity = 100;
  // Content-Aware's method (the same as the crop's), with what it does under it: shown only for Content-Aware
  let method: FillMethod = defaultFillMethod();
  const note = el('div', { class: 'muted sm' });
  const methodRow = el('div', { class: 'form-row' }, el('label', {}, t('ai.engine')),
    select<FillMethod>(fillMethodOptions(), method, v => { method = v; showFillMethodNote(method, note); }));
  const sync = () => {
    methodRow.style.display = note.style.display = src === 'content' ? '' : 'none';
    showFillMethodNote(method, note);
  };
  const sourceSelect = select<FillSource>([
    { value: 'fg', label: t('dlg.fill.fg') }, { value: 'bg', label: t('dlg.fill.bg') }, { value: 'color', label: t('dlg.fill.color') },
    ...(contentOk ? [{ value: 'content' as FillSource, label: t('dlg.fill.content') }] : []),
    { value: 'white', label: t('dlg.bg.white') }, { value: 'black', label: t('dlg.bg.black') }, { value: 'gray', label: t('dlg.fill.gray') },
  ], src, v => { src = v; sync(); });
  const body = el('div', { class: 'form' },
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.contents')),
      sourceSelect,
      colorSwatch(custom, t('dlg.fill.color'), c => { custom = c; src = 'color'; sourceSelect.value = src; sync(); })),
    methodRow, note,
    el('div', { class: 'form-row' }, el('label', {}, t('opt.opacity')), numberField({ value: opacity, min: 1, max: 100, unit: '%', unitOutside: true, onChange: v => (opacity = v) })));
  sync();
  openDialog({
    title: t('dlg.fill.title'), body, width: 420,
    onOk: async () => {
      // a model not downloaded yet: its size is said and agreed to first (declined, this window stays; the method
      // changed behind the question: asked anew; another picture shown meanwhile: this window's is gone, nothing done).
      // Nothing next to the selection to take from (all of the picture selected, an empty layer): not asked, the
      // fill says so at once
      const asked = method, askedSrc = src;
      const ok = src !== 'content' || method !== 'patch' && !selectionFillHasSource(method)
        || await confirmFillModel(method, () => src === askedSrc && method === asked && app.doc === d);
      if (app.doc !== d) return;
      if (!ok || method !== asked || src !== askedSrc) return false;
      app.settings.fillSrc = src; app.settings.fillColor = custom;
      if (src === 'content') aiSettings().fillMethod = method;
      app.saveSettings();
      // (the crop's method list next to its extension shows the same method)
      if (src === 'content') app.update('options');
      // the window closes at once; the fill runs behind its own progress window
      if (src === 'content') { void contentAwareFillSelection(opacity / 100, method); return; }
      const color: RGB = src === 'fg' ? app.fg : src === 'bg' ? app.bg : src === 'color' ? custom
        : src === 'white' ? { r: 255, g: 255, b: 255 } : src === 'black' ? { r: 0, g: 0, b: 0 } : { r: 128, g: 128, b: 128 };
      const buf = createCanvas(d.width, d.height);
      const g = ctx2d(buf);
      g.fillStyle = css(color);
      g.fillRect(0, 0, d.width, d.height);
      if (d.selection) { g.globalCompositeOperation = 'destination-in'; g.drawImage(d.selection.mask, 0, 0); }
      if (applyDocBuffer(buf, opacity / 100, color, true)) app.commit('cmd.fillDialog');
    },
  });
}

/** Edit → Stroke… : outline the selection. */
export function strokeDialog() {
  if (!app.paintTarget()) return;
  const d = app.doc;
  if (!d?.selection) return;
  let width = app.settings.strokeW ?? 3;
  let color: RGB = app.settings.strokeColor || { ...app.fg };
  let pos: 'inside' | 'center' | 'outside' = app.settings.strokePos || 'center';
  let opacity = 100;
  const body = el('div', { class: 'form' },
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.strokeWidth')), numberField({ value: width, min: 1, max: 250, unit: t('dlg.px'), unitOutside: true, onChange: v => (width = v) })),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.color')), colorSwatch(color, t('dlg.color'), c => (color = c))),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.position')),
      select([{ value: 'inside', label: t('dlg.pos.inside') }, { value: 'center', label: t('dlg.pos.center') }, { value: 'outside', label: t('dlg.pos.outside') }], pos, v => (pos = v as any))),
    el('div', { class: 'form-row' }, el('label', {}, t('opt.opacity')), numberField({ value: opacity, min: 1, max: 100, unit: '%', unitOutside: true, onChange: v => (opacity = v) })));
  openDialog({
    title: t('dlg.stroke.title'), body, width: 400,
    onOk: () => {
      app.settings.strokeW = width; app.settings.strokeColor = color; app.settings.strokePos = pos; app.saveSettings();
      const sel = d.selection!;
      const outer = pos === 'inside' ? sel : pos === 'center' ? sel.grow(width / 2) : sel.grow(width);
      const inner = pos === 'outside' ? sel : pos === 'center' ? sel.grow(-width / 2) : sel.grow(-width);
      if (!outer) return;
      const buf = createCanvas(d.width, d.height);
      const g = ctx2d(buf);
      g.drawImage(outer.mask, 0, 0);
      if (inner) { g.globalCompositeOperation = 'destination-out'; g.drawImage(inner.mask, 0, 0); }
      g.globalCompositeOperation = 'source-in';
      g.fillStyle = css(color);
      g.fillRect(0, 0, d.width, d.height);
      if (applyDocBuffer(buf, opacity / 100, color)) app.commit('cmd.strokeSel');
    },
  });
}
