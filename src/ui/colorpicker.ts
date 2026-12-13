import { RGB, rgbToHsv, hsvToRgb, rgbToHex, hexToRgb, css } from '../core/color';
import { el, clamp } from '../core/util';
import { t } from '../i18n';
import { openDialog, onDialogClose } from './dialog';
import { numberInput } from './numexpr';
import { app } from '../app';
import { eyedropper } from './cursors';

/** Fill and Stroke keep the editor inert. Only the part of their backdrop over the active canvas can sample. */
function sampleThroughBackdrop(backdrop: HTMLElement) {
  const view = app.viewport;
  const target = el('div', { style: { position: 'fixed', zIndex: '-1', cursor: eyedropper, touchAction: 'none' } });
  const place = () => {
    const { left, top, width, height } = view.overlay.getBoundingClientRect();
    Object.assign(target.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
  };
  backdrop.append(target);
  place();
  const observer = new ResizeObserver(place);
  observer.observe(view.overlay);
  target.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    target.setPointerCapture(e.pointerId);
    view.pickAt(view.ev(e));
  });
  target.addEventListener('pointermove', e => {
    if (target.hasPointerCapture(e.pointerId)) view.pickAt(view.ev(e));
  });
  return () => { observer.disconnect(); target.remove(); };
}

/** The colours last picked, newest first (kept apart from the settings; Transfer Settings carries them). */
export const RECENT_KEY = 'pp.recentColors';

/** Cancels the picker that is open (there is one at a time). */
let cancelOpen: (() => void) | null = null;

/** The colour picked being handed on (onPick): what the tool was doing as the picker opened (see pickTarget). */
let handing: { target: unknown } | null = null;
/**
 * While a colour picked is handed on: the tool's work under way when the picker opened (Tool.colorTarget), null
 * otherwise. The picker lets clicks through to the tabs and panels: the text being edited then may be finished, and
 * another one (in another picture) edited, by the time OK is clicked; the pick is not put there.
 */
export const pickTarget = () => handing;

/**
 * `from`: what was clicked to open it. A picker opened from a window (Layer Style, Fill) is cancelled when that window
 * closes: its colour would otherwise land in a layer the window no longer edits, with no step in the history.
 */
export function openColorPicker(initial: RGB, title: string, onPick: (c: RGB) => void, from?: Element) {
  // a picker already open is cancelled (with several open, a click on the image went to the last one only, and
  // closing any of them stopped the sampling for all)
  cancelOpen?.();
  let { h, s, v } = rgbToHsv(initial);
  const sv = el('canvas', { class: 'cp-sv', width: 256, height: 256 }) as HTMLCanvasElement;
  const hue = el('canvas', { class: 'cp-hue', width: 20, height: 256 }) as HTMLCanvasElement;
  const svKnob = el('div', { class: 'cp-knob' });
  const hueKnob = el('div', { class: 'cp-hknob' });
  const newSw = el('div', { class: 'cp-sw' });
  const oldSw = el('div', { class: 'cp-sw', style: { background: css(initial) } });
  oldSw.addEventListener('click', () => setRgb(initial));
  const inputs: Record<string, HTMLInputElement> = {};
  const field = (k: string, label: string, max: number, unit = '') => {
    const i = numberInput(el('input', { class: 'text-input sm' }) as HTMLInputElement, 0, max);
    inputs[k] = i;
    i.addEventListener('input', () => fromInputs(k));
    // once typed, the field shows the value taken (a whole number, within its range)
    i.addEventListener('change', () => sync());
    return el('label', { class: 'cp-field' }, el('span', {}, label), i, el('span', { class: 'muted' }, unit));
  };
  const hex = el('input', { class: 'text-input', maxLength: 7, style: { width: 'calc(84px * var(--text-k, 1))' } }) as HTMLInputElement;
  hex.addEventListener('change', () => { const c = hexToRgb(hex.value); if (c) setRgb(c); });

  let recent: string[] = [];
  try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch {}
  const recentRow = el('div', { class: 'cp-recent' }, ...recent.map(hx => {
    const b = el('button', { class: 'cp-rsw', style: { background: hx }, title: hx });
    b.addEventListener('click', () => { const c = hexToRgb(hx); if (c) setRgb(c); });
    return b;
  }));

  const body = el('div', { class: 'cp' },
    el('div', { class: 'cp-sv-wrap' }, sv, svKnob),
    el('div', { class: 'cp-hue-wrap' }, hue, hueKnob),
    el('div', { class: 'cp-side' },
      el('div', { class: 'cp-compare' }, el('div', {}, el('small', {}, t('dlg.color.new')), newSw), el('div', {}, el('small', {}, t('dlg.color.current')), oldSw)),
      el('div', { class: 'cp-fields' },
        field('h', 'H', 360, '°'), field('s', 'S', 100, '%'), field('v', 'B', 100, '%'),
        field('r', 'R', 255), field('g', 'G', 255), field('b', 'B', 255)),
      el('label', { class: 'cp-field' }, el('span', {}, '#'), hex)),
    recent.length ? recentRow : null);

  const drawHue = () => {
    const g = hue.getContext('2d')!;
    const gr = g.createLinearGradient(0, 0, 0, 256);
    for (let i = 0; i <= 6; i++) gr.addColorStop(i / 6, `hsl(${360 - i * 60},100%,50%)`);
    g.fillStyle = gr; g.fillRect(0, 0, 20, 256);
  };
  const drawSV = () => {
    const g = sv.getContext('2d')!;
    g.fillStyle = `hsl(${h},100%,50%)`; g.fillRect(0, 0, 256, 256);
    const w = g.createLinearGradient(0, 0, 256, 0); w.addColorStop(0, '#fff'); w.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = w; g.fillRect(0, 0, 256, 256);
    const b = g.createLinearGradient(0, 0, 0, 256); b.addColorStop(0, 'rgba(0,0,0,0)'); b.addColorStop(1, '#000');
    g.fillStyle = b; g.fillRect(0, 0, 256, 256);
  };
  const cur = () => hsvToRgb(h, s, v);
  const sync = (skip?: string) => {
    const c = cur();
    drawSV();
    svKnob.style.left = s * 100 + '%'; svKnob.style.top = (1 - v) * 100 + '%';
    hueKnob.style.top = (1 - h / 360) * 100 + '%';
    newSw.style.background = css(c);
    const vals: Record<string, number> = { h: Math.round(h), s: Math.round(s * 100), v: Math.round(v * 100), r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
    for (const k in inputs) if (k !== skip) inputs[k].value = String(vals[k]);
    if (skip !== 'hex') hex.value = rgbToHex(c);
  };
  const setRgb = (c: RGB) => { ({ h, s, v } = rgbToHsv(c)); sync(); };
  const fromInputs = (k: string) => {
    const n = (x: string) => clamp(parseFloat(inputs[x].value) || 0, 0, 360);
    if ('hsv'.includes(k)) { h = clamp(n('h'), 0, 360); s = clamp(n('s'), 0, 100) / 100; v = clamp(n('v'), 0, 100) / 100; }
    else ({ h, s, v } = rgbToHsv({ r: clamp(n('r'), 0, 255), g: clamp(n('g'), 0, 255), b: clamp(n('b'), 0, 255) }));
    sync(k);
  };
  const drag = (target: HTMLElement, fn: (x: number, y: number) => void) => {
    target.addEventListener('pointerdown', e => {
      target.setPointerCapture(e.pointerId);
      const r = target.getBoundingClientRect();
      const go = (ev: PointerEvent) => fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1));
      go(e);
      const mv = (ev: PointerEvent) => go(ev);
      const up = () => { target.removeEventListener('pointermove', mv); target.removeEventListener('pointerup', up); };
      target.addEventListener('pointermove', mv);
      target.addEventListener('pointerup', up);
    });
  };
  drag(sv.parentElement!, (x, y) => { s = x; v = 1 - y; sync(); });
  drag(hue.parentElement!, (_x, y) => { h = (1 - y) * 360; sync(); });
  drawHue();
  sync();

  // (what the tool is doing now: see pickTarget)
  const target = app.tool.colorTarget();
  // while the picker is open, clicking the image samples a color
  const pick = (c: RGB) => setRgb(c);
  app.colorPick = pick;
  app.viewport.updateCursor();
  let unhook = () => {};
  const stopPick = () => {
    if (cancelOpen === cancel) cancelOpen = null;
    unhook();
    if (app.colorPick === pick) { app.colorPick = null; app.viewport.updateCursor(); }
  };
  const dlg = openDialog({
    title, body, width: 520, passthrough: true,
    // (not when another picker opening or the window it came from closing cancels it: see cancel below)
    onCancel: () => { stopPick(); app.tool.keyboardBack(); },
    onOk: () => {
      stopPick();
      const c = cur();
      const hx = rgbToHex(c);
      recent = [hx, ...recent.filter(x => x !== hx)].slice(0, 14);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch {}
      handing = { target };
      try { onPick(c); } finally { handing = null; }
    },
  });
  const cancel = () => { stopPick(); dlg.close(); };
  cancelOpen = cancel;
  const owner = from?.closest('.dlg');
  if (owner) {
    const off = onDialogClose(owner, cancel);
    const backdrop = owner.parentElement;
    const stop = backdrop?.matches('.dlg-overlay:not(.side):not(.pass)') ? sampleThroughBackdrop(backdrop) : null;
    unhook = () => { off(); stop?.(); };
  }
}
