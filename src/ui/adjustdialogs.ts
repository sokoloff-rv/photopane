import { app } from '../app';
import { el, clamp, nextNumberedName } from '../core/util';
import { t, tAll } from '../i18n';
import { openDialog, promptText, confirmDialog, toast } from './dialog';
import { showPopup, closeContextMenu } from './contextmenu';
import { icon } from './icons';
import { adjustPresets, saveAdjustPreset, deleteAdjustPreset } from '../core/presets';
import { checkbox, select } from './controls';
import { evalNumber } from './numexpr';
import { onThemeChange, themeColor, ink } from './theme';
import {
  DetailCache, enhance, EnhanceParams, ENHANCE_DEFAULTS, ENHANCE_RANGES, autoEnhanceParams, applyLUTs,
} from '../core/adjust';
import { histogram, levelsLUT, curveLUT, composeLUT, gaussianBlur, clipPoints, Histogram, unsharp, addNoise } from '../core/filters';
import { FxJob } from '../core/fxjobs';
import { AdjustChain, PixelFn, StageCtx } from '../core/adjustchain';
import { GpuStageDesc } from '../core/gpuchain';

/* ---------------- controls ---------------- */
export interface SliderSpec {
  key: string; label: string; min: number; max: number; def: number; step?: number; unit?: string;
  /** A gradient for the track that shows what the slider does (the colour sliders of Adjust). */
  track?: string;
}

export function sliderRow(spec: SliderSpec, value: number, onInput: (v: number) => void) {
  const range = el('input', { type: 'range', class: 'range' + (spec.min < 0 ? ' bipolar' : ''), min: spec.min, max: spec.max, step: spec.step ?? 1, value }) as HTMLInputElement;
  const val = el('input', { class: 'slider-val', value: String(value) + (spec.unit || '') }) as HTMLInputElement;
  const label = el('label', { title: t('adj.resetHint') }, spec.label);
  if (spec.track) range.style.background = spec.track;
  let cur = value;
  const show = (v: number) => { cur = v; range.value = String(v); val.value = String(v) + (spec.unit || ''); };
  const set = (v: number) => { v = clamp(v, spec.min, spec.max); show(v); onInput(v); };
  range.addEventListener('input', () => set(parseFloat(range.value)));
  // a typed number or arithmetic («4*2»), to the slider's step (whole numbers stay whole); anything else is put back
  const step = spec.step ?? 1, dec = step < 1 ? Math.max(0, -Math.floor(Math.log10(step))) : 0;
  val.addEventListener('change', () => {
    const v = evalNumber(val.value);
    if (v === null) show(cur); else set(+(Math.round(v / step) * step).toFixed(dec));
  });
  val.addEventListener('keydown', e => e.stopPropagation());
  label.addEventListener('dblclick', () => set(spec.def));
  range.addEventListener('dblclick', () => set(spec.def));
  const row = el('div', { class: 'slider-row' }, label, val, range) as unknown as HTMLElement & { set(v: number): void };
  row.set = show;
  return row;
}

/**
 * A correction or filter window. It joins the adjustment chain (core/adjustchain.ts): several different
 * windows can be open at once and combine in the order they were opened; the same window cannot be opened
 * twice. "Before / after" (shared by all open windows) puts a draggable line on the canvas.
 */
export function adjustDialog(opts: {
  title: string; body: HTMLElement; width?: number; label: string;
  /** CPU computation for the current settings on the stage input. */
  compute: (c: StageCtx) => PixelFn;
  /** The current settings for the GPU (Adjust, Levels, Curves): smooth chains on large photos. */
  gpu?: () => GpuStageDesc;
  /** A filter as a data job: on the GPU where it can run there, else (on large layers) in the worker. */
  job?: (c: StageCtx) => FxJob;
  /** The job is quick on the CPU too: computed at once rather than in the worker. */
  light?: boolean;
  extra?: HTMLElement[];
  alpha?: boolean;
  /** Called when the window closes (OK or Cancel). */
  onClose?: () => void;
  /** Keys the window takes for itself (see DialogOptions.keys); true when handled. */
  keys?: (e: KeyboardEvent) => boolean;
}) {
  const key = opts.label.replace(/^cmd\./, '');
  let keepA = opts.alpha ? !!app.settings.fltKeepAlpha : false;
  // the window's own option, or the layer's "lock transparency"
  const layer = app.doc?.active;
  const joined = AdjustChain.join({ key, label: opts.label, cpu: opts.compute, gpu: opts.gpu, job: opts.job, light: opts.light, keepAlpha: () => keepA || !!layer?.lockAlpha });
  if (!joined) return null;
  const { chain, stage } = joined;
  const refresh = () => chain.changed(stage);
  const split = checkbox(t('adj.beforeAfter'), chain.split != null, v => chain.setSplit(v));
  const splitInput = split.querySelector('input') as HTMLInputElement;
  const unsub = chain.onSplit(on => { splitInput.checked = on; });
  const rows: HTMLElement[] = [split];
  if (opts.alpha) rows.push(checkbox(t('adj.keepAlpha'), keepA, v => { keepA = v; app.settings.fltKeepAlpha = v; app.saveSettings(); refresh(); }));
  // before/after and the window's own buttons (Auto, Reset) first: they are what you reach for at the start
  opts.body.prepend(el('div', { class: 'adj-foot adj-foot-wrap adj-top' }, ...rows, ...(opts.extra || [])));
  let closing = false;
  openDialog({
    title: opts.title, body: opts.body, width: opts.width || 340, side: true, sideKey: key, chain: true, keys: opts.keys,
    onOk: async () => {
      if (closing) return false;
      closing = true;
      unsub();
      opts.onClose?.();
      await chain.ok(stage);
    },
    // the window stays until windows after it that already had OK are written
    onCancel: () => { unsub(); opts.onClose?.(); return chain.cancel(stage); },
  });
  return { refresh, chain, stage, sel: chain.sel, input: (use: (data: Uint8ClampedArray) => void) => chain.inputOf(stage, use) };
}

/* ---------------- Enhance / Vignette ---------------- */
/**
 * The tracks of the sliders show where each way leads, in muted greys and colours that read on a dark or a light
 * window. The light sliders go from a dark grey to a light one (darker ↔ lighter), the vignette's amount the other
 * way (lighter ↔ darker edges); the detail sliders stay plain. The colour sliders: cooler ↔ warmer,
 * greener ↔ more magenta, greyer ↔ more colourful, pinker ↔ more golden skin; Hue shows what red turns into (the
 * colours of a picture all turn the same way round the colour wheel). The middle, where the slider changes nothing,
 * is muted: grey, a plain skin colour for Skin tone, red (the colour it starts from) for Hue.
 */
const TRACK_DARK = '#454545', TRACK_LIGHT = '#9c9c9c';
/** The grey at the colourless end of a saturation track (also in the HSL mixer and Toning). */
export const TRACK_GREY = '#7a7a7a';
const tones = `linear-gradient(90deg, ${TRACK_DARK}, ${TRACK_LIGHT})`;
const colorful = `linear-gradient(90deg, ${TRACK_GREY}, #74808c 50%, #4a8fc0 62%, #46a77c 75%, #bfb043 88%, #cc5a43)`;
const TRACKS: Partial<Record<keyof EnhanceParams, string>> = {
  exposure: tones, brightness: tones, contrast: tones, highlights: tones, shadows: tones, whites: tones, blacks: tones,
  vignette: `linear-gradient(90deg, ${TRACK_LIGHT}, ${TRACK_DARK})`,
  warmth: 'linear-gradient(90deg, #4677c8, #848484 50%, #cfab3d)',
  tint: 'linear-gradient(90deg, #4a9c4f, #848484 50%, #b453b0)',
  saturation: colorful,
  vibrance: colorful,
  skin: 'linear-gradient(90deg, #c97a92, #b49282 50%, #cc9b48)',
  hue: 'linear-gradient(90deg, hsl(180,50%,50%), hsl(240,50%,58%) 16.7%, hsl(300,50%,52%) 33.3%, hsl(0,55%,52%) 50%, hsl(60,50%,48%) 66.7%, hsl(120,45%,45%) 83.3%, hsl(180,50%,50%))',
};

/** The blocks of the Adjust window the user folded (Light, Color…), kept in the settings. */
const foldedBlocks = () => new Set<string>(Array.isArray(app.settings.enhanceFolded) ? app.settings.enhanceFolded : []);

/** View → Reset layout: every block of the Adjust window unfolded, in the open window too. */
export function unfoldAdjustBlocks() {
  delete app.settings.enhanceFolded;
  app.saveSettings();
  document.querySelectorAll('.adj-group.collapsed').forEach(g => {
    g.classList.remove('collapsed');
    g.querySelector('.adj-group-head')?.setAttribute('aria-expanded', 'true');
  });
}

export function enhanceDialog(vignetteOnly = false) {
  const p: EnhanceParams = { ...ENHANCE_DEFAULTS };
  if (vignetteOnly) p.vignette = 40;
  const body = el('div', { class: 'adj' });
  const rows: { spec: SliderSpec; row: HTMLElement & { set(v: number): void } }[] = [];
  let refresh = () => {};
  /** Name of the preset the sliders show (until one is moved). */
  let current: string | null = null;
  const forgetPreset = () => { if (current) { current = null; app.update('options'); } };
  // the blocks fold with a click on their title (or Enter / Space on it), remembered for the next time; the
  // sliders of a folded block keep their values and keep working, and a dot by its title tells that some of them
  // were moved
  const groups: { box: HTMLElement; specs: SliderSpec[] }[] = [];
  const markChanged = () => { for (const g of groups) g.box.classList.toggle('changed', g.specs.some(s => (p as any)[s.key] !== s.def)); };
  /** The sliders show the settings after Reset, Auto or a preset. */
  const showAll = () => { rows.forEach(r => r.row.set((p as any)[r.spec.key])); markChanged(); refresh(); };
  // a block unfolded at the bottom: the window stays on screen and its sliders come into view
  const reveal = (box: HTMLElement) => {
    const card = body.closest('.dlg') as HTMLElement | null;
    if (card?.style.position === 'fixed' && card.getBoundingClientRect().bottom > window.innerHeight) card.style.top = Math.max(0, window.innerHeight - card.offsetHeight) + 'px';
    const sc = body.closest('.dlg-body');
    if (!sc) return;
    const b = box.getBoundingClientRect(), s = sc.getBoundingClientRect();
    if (b.bottom > s.bottom) sc.scrollTop += Math.min(b.bottom - s.bottom, b.top - s.top);
  };
  const section = (id: string, title: string, specs: SliderSpec[]) => {
    const made = specs.map(spec => {
      const row = sliderRow(spec, (p as any)[spec.key], v => { (p as any)[spec.key] = v; markChanged(); refresh(); forgetPreset(); });
      rows.push({ spec, row });
      return row;
    });
    // (the Vignette window has this block alone: nothing to fold)
    if (vignetteOnly) { body.append(el('div', { class: 'adj-section' }, title), ...made); return; }
    const head = el('button', { type: 'button', class: 'adj-section adj-group-head' }, el('span', {}, title), el('span', { class: 'adj-group-dot' }), icon('chevronDown', 14));
    const box = el('div', { class: 'adj-group' }, head, el('div', { class: 'adj-group-body' }, ...made));
    const fold = (on: boolean) => { box.classList.toggle('collapsed', on); head.setAttribute('aria-expanded', String(!on)); };
    fold(foldedBlocks().has(id));
    head.addEventListener('click', e => {
      const on = !box.classList.contains('collapsed');
      fold(on);
      // (read again: Reset layout may have unfolded them all since the window opened)
      const folded = foldedBlocks();
      if (on) folded.add(id); else folded.delete(id);
      app.settings.enhanceFolded = [...folded];
      app.saveSettings();
      if (!on) reveal(box);
      // a mouse click leaves no focus on the title (Chrome and the Windows app focus a clicked button): Enter
      // afterwards is the window's OK, not another fold; Enter or Space on the title keeps it focused
      if (e.detail) head.blur();
    });
    groups.push({ box, specs });
    body.append(box);
  };
  // (the ranges are also what a preset from a settings file is checked against: io/settingsfile.ts)
  const S = (key: keyof EnhanceParams, step?: number): SliderSpec => {
    const [min, max] = ENHANCE_RANGES[key];
    return { key, label: t('adj.' + key), min, max, def: ENHANCE_DEFAULTS[key], step, track: TRACKS[key] };
  };
  if (!vignetteOnly) {
    section('light', t('adj.sec.light'), [S('exposure', 0.05), S('brightness'), S('contrast'), S('highlights'), S('shadows'), S('whites'), S('blacks')]);
    section('color', t('adj.sec.color'), [S('saturation'), S('vibrance'), S('warmth'), S('tint'), S('skin'), S('hue')]);
    section('detail', t('adj.sec.detail'), [S('sharpness'), S('clarity'), S('grain')]);
  }
  section('vignette', t('adj.sec.vignette'), [S('vignette'), S('vigMidpoint'), S('vigRoundness'), S('vigFeather')]);
  const reset = el('button', { class: 'btn sm' }, t('adj.reset'));
  reset.addEventListener('click', () => {
    Object.assign(p, ENHANCE_DEFAULTS);
    if (vignetteOnly) p.vignette = 40;
    showAll();
  });
  // presets: saved sets of all the sliders, applied in one click
  const applyAll = (q: Partial<EnhanceParams>) => {
    Object.assign(p, ENHANCE_DEFAULTS, q);
    showAll();
  };
  // presets live in the options bar while Adjust is open, to keep the window itself compact
  const openPresets = (presetBtn: HTMLElement) => {
    const menu = el('div', { class: 'menu-drop ctx-menu preset-menu' });
    const list = adjustPresets();
    if (!list.length) menu.append(el('div', { class: 'menu-item disabled' }, el('span', { class: 'mi-label' }, t('adj.noPresets'))));
    for (const pr of list) {
      const del = el('button', { class: 'icon-btn preset-del', title: t('adj.presetDeleteTip') }, icon('trash', 13));
      const row = el('div', { class: 'menu-item preset-item' }, el('span', { class: 'mi-label' }, pr.name), del);
      row.addEventListener('click', () => { closeContextMenu(); applyAll(pr.p); current = pr.name; app.update('options'); });
      del.addEventListener('click', async e => {
        e.stopPropagation();
        closeContextMenu();
        if (await confirmDialog(t('adj.presetDelete', pr.name), t('adj.delete'))) deleteAdjustPreset(pr.name);
      });
      menu.append(row);
    }
    menu.append(el('div', { class: 'menu-sep' }));
    const save = el('div', { class: 'menu-item' }, el('span', { class: 'mi-label' }, t('adj.presetSave')));
    save.addEventListener('click', async () => {
      closeContextMenu();
      // (numbered after the presets saved, in either language: a name offered is never one taken already)
      const offered = nextNumberedName(adjustPresets().map(x => x.name), t('adj.preset'), tAll('adj.preset'));
      const name = await promptText(t('adj.presetNew'), t('adj.presetName'), offered, t('adj.save'));
      if (!name) return;
      saveAdjustPreset(name, p);
      current = name;
      app.update('options');
      toast(t('adj.presetSaved', name));
    });
    menu.append(save);
    const r = presetBtn.getBoundingClientRect();
    menu.style.minWidth = `max(${r.width}px, calc(220px * var(--text-k, 1)))`;
    showPopup(menu, r.left, r.bottom + 4, presetBtn);
  };
  const presetBar = () => {
    const b = el('button', { class: 'preset-pick bar', title: t('adj.presets') }, el('span', {}, current ?? t('adj.presets')), icon('chevronDown', 14));
    b.addEventListener('click', () => openPresets(b));
    return [b];
  };
  // Auto: moves the light and colour sliders at once, like Camera Raw (detail and vignette stay as they are)
  const auto = el('button', { class: 'btn sm' }, t('adj.auto'));
  let res: ReturnType<typeof adjustDialog> = null;
  auto.addEventListener('click', () => {
    const r0 = res;
    r0?.input(data => {
      Object.assign(p, autoEnhanceParams(data, r0.chain.w, r0.chain.h, r0.sel, p));
      showAll();
      forgetPreset();
    });
  });
  const cache = new DetailCache();
  // the presets picker in the options bar while this window is open (its title follows the language)
  const presetsBar = { icon: 'sliders', get title() { return t('cmd.enhance'); }, items: presetBar };
  res = adjustDialog({
    title: vignetteOnly ? t('cmd.vignette') : t('cmd.enhance'), body, width: 320,
    label: vignetteOnly ? 'cmd.vignette' : 'cmd.enhance',
    compute: c => (src, dst) => enhance(p, c, cache, src, dst),
    // the same maths on the GPU: smooth sliders even on large photos (the CPU stays as the fallback)
    gpu: () => ({ kind: 'enhance', p: { ...p } }),
    extra: vignetteOnly ? [el('div', { style: { flex: '1' } }), reset] : [el('div', { style: { flex: '1' } }), auto, reset],
    onClose: () => { if (app.sideOptions === presetsBar) { app.sideOptions = null; app.update('options'); } },
  });
  if (res) {
    refresh = res.refresh;
    if (vignetteOnly) refresh();
    else { app.sideOptions = presetsBar; app.update('options'); }
  }
}

/* ---------------- histogram drawing ---------------- */
function drawHistogram(c: HTMLCanvasElement, h: Histogram, ch: 'rgb' | 'r' | 'g' | 'b', overlay?: (g: CanvasRenderingContext2D, W: number, H: number) => void) {
  const dpr = window.devicePixelRatio || 1;
  const W = c.clientWidth || 280, H = c.clientHeight || 110;
  c.width = W * dpr; c.height = H * dpr;
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const arr = ch === 'r' ? h.r : ch === 'g' ? h.g : ch === 'b' ? h.b : h.l;
  let max = 1;
  const sorted = [...arr].sort((a, b) => b - a);
  max = Math.max(1, sorted[2] || sorted[0]);
  g.fillStyle = ch === 'r' ? 'rgba(255,90,90,.75)' : ch === 'g' ? 'rgba(90,220,120,.75)' : ch === 'b' ? 'rgba(90,150,255,.8)' : ink(0.5);
  g.beginPath();
  g.moveTo(0, H);
  for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.min(1, arr[i] / max) * (H - 4));
  g.lineTo(W, H);
  g.fill();
  overlay?.(g, W, H);
}

/* ---------------- Levels ---------------- */
type Ch = 'rgb' | 'r' | 'g' | 'b';
interface LevelsCh { inB: number; inW: number; gamma: number; outB: number; outW: number }

export function levelsDialog() {
  const chs: Record<Ch, LevelsCh> = { rgb: def(), r: def(), g: def(), b: def() };
  function def(): LevelsCh { return { inB: 0, inW: 255, gamma: 1, outB: 0, outW: 255 }; }
  let ch: Ch = 'rgb';
  const hc = el('canvas', { class: 'hist-canvas' }) as HTMLCanvasElement;
  const inTrack = el('canvas', { class: 'lv-track' }) as HTMLCanvasElement;
  const outTrack = el('canvas', { class: 'lv-track' }) as HTMLCanvasElement;
  const info = el('div', { class: 'curve-info' });
  const outInfo = el('div', { class: 'curve-info' });
  let hist: Histogram = histogram(new Uint8ClampedArray(0));
  let refresh = () => {};
  const L = () => chs[ch];
  // the tracks stick out by a handle's half (PAD) on each side of the histogram, whose 0…255 they share
  const PAD = 5;
  const drawTrack = (c: HTMLCanvasElement, handles: { v: number; color: string }[], gradient: boolean) => {
    const dpr = window.devicePixelRatio || 1;
    const CW = c.clientWidth || 290, H = 16;
    c.width = CW * dpr; c.height = H * dpr;
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, PAD * dpr, 0);
    const W = CW - 2 * PAD;
    // (the bar framed, the handles outlined in the theme's colours: the white ones stay seen on a light window)
    if (gradient) {
      const gr = g.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, '#000'); gr.addColorStop(1, '#fff'); g.fillStyle = gr; g.fillRect(0, 2, W, 4);
      g.strokeStyle = ink(0.2); g.lineWidth = 1; g.strokeRect(0.5, 1.5, W - 1, 5);
    }
    for (const h of handles) {
      const x = (h.v / 255) * W;
      g.beginPath(); g.moveTo(x, 6); g.lineTo(x - 5, 15); g.lineTo(x + 5, 15); g.closePath();
      g.fillStyle = h.color; g.fill(); g.strokeStyle = themeColor('--handle-edge'); g.lineWidth = 1; g.stroke();
    }
  };
  const midPos = (l: LevelsCh) => l.inB + (l.inW - l.inB) * Math.pow(0.5, l.gamma);
  const redraw = () => {
    const l = L();
    drawHistogram(hc, hist, ch);
    drawTrack(inTrack, [{ v: l.inB, color: '#111' }, { v: midPos(l), color: '#888' }, { v: l.inW, color: '#fff' }], false);
    drawTrack(outTrack, [{ v: l.outB, color: '#111' }, { v: l.outW, color: '#fff' }], true);
    info.textContent = `${t('adj.input')}: ${Math.round(l.inB)}   ${l.gamma.toFixed(2)}   ${Math.round(l.inW)}`;
    outInfo.textContent = `${t('adj.output')}: ${Math.round(l.outB)}   ${Math.round(l.outW)}`;
  };
  const dragTrack = (c: HTMLCanvasElement, isIn: boolean) => {
    c.addEventListener('pointerdown', e => {
      c.setPointerCapture(e.pointerId);
      const r = c.getBoundingClientRect();
      const l = L();
      const val = (ev: PointerEvent) => clamp(((ev.clientX - r.left - PAD) / (r.width - 2 * PAD)) * 255, 0, 255);
      const v0 = val(e);
      const cands = isIn ? [['inB', l.inB], ['mid', midPos(l)], ['inW', l.inW]] as const : [['outB', l.outB], ['outW', l.outW]] as const;
      let which = cands[0][0] as string, best = 1e9;
      for (const [k, v] of cands) if (Math.abs(v - v0) < best) { best = Math.abs(v - v0); which = k; }
      const move = (ev: PointerEvent) => {
        const v = val(ev);
        if (which === 'inB') l.inB = Math.min(v, l.inW - 2);
        else if (which === 'inW') l.inW = Math.max(v, l.inB + 2);
        else if (which === 'mid') { const tt = clamp((v - l.inB) / (l.inW - l.inB), 0.01, 0.99); l.gamma = clamp(Math.log(tt) / Math.log(0.5), 0.1, 9.99); }
        else if (which === 'outB') l.outB = v; else l.outW = v;
        redraw(); refresh();
      };
      move(e);
      const up = () => { c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); };
      c.addEventListener('pointermove', move); c.addEventListener('pointerup', up);
    });
  };
  dragTrack(inTrack, true); dragTrack(outTrack, false);
  const chSel = select<Ch>([{ value: 'rgb', label: 'RGB' }, { value: 'r', label: t('adj.red') }, { value: 'g', label: t('adj.green') }, { value: 'b', label: t('adj.blue') }], 'rgb', v => { ch = v; redraw(); });
  const autoBtn = el('button', { class: 'btn sm' }, t('adj.auto'));
  const body = el('div', { class: 'adj' }, el('div', { class: 'form-row' }, el('span', { class: 'muted' }, t('adj.channel')), chSel), hc, inTrack, info, el('div', { style: { height: '8px' } }), outTrack, outInfo);
  const lutFor = (l: LevelsCh) => levelsLUT(l.inB, l.inW, l.gamma, l.outB, l.outW);
  const luts = () => { const m = lutFor(chs.rgb); return [composeLUT(m, lutFor(chs.r)), composeLUT(m, lutFor(chs.g)), composeLUT(m, lutFor(chs.b))]; };
  // (the histogram is drawn in the theme's colours)
  const offTheme = onThemeChange(() => redraw());
  const res = adjustDialog({
    title: t('cmd.levels'), body, width: 320, label: 'cmd.levels', onClose: () => offTheme(),
    compute: () => { const [r, g, b] = luts(); return (src, dst) => applyLUTs(src, dst, r, g, b); },
    gpu: () => { const [r, g, b] = luts(); return { kind: 'lut', r, g, b }; },
    extra: [el('div', { style: { flex: '1' } }), autoBtn],
  });
  if (!res) { offTheme(); return; }
  refresh = res.refresh;
  res.input(data => { hist = histogram(data, res.sel); redraw(); });
  autoBtn.addEventListener('click', () => {
    for (const c of ['r', 'g', 'b'] as const) { const [lo, hi] = clipPoints(hist[c], hist.total, 0.001); chs[c] = { ...def(), inB: lo, inW: hi }; }
    chs.rgb = def();
    redraw(); refresh();
  });
  requestAnimationFrame(redraw);
}

/* ---------------- Curves ---------------- */
export function curvesDialog() {
  type Pt = { x: number; y: number };
  const curves: Record<Ch, Pt[]> = { rgb: base(), r: base(), g: base(), b: base() };
  function base(): Pt[] { return [{ x: 0, y: 0 }, { x: 255, y: 255 }]; }
  let ch: Ch = 'rgb';
  let sel = -1;
  const cv = el('canvas', { class: 'curves-canvas' }) as HTMLCanvasElement;
  const info = el('div', { class: 'curve-info' });
  let hist: Histogram = histogram(new Uint8ClampedArray(0));
  let refresh = () => {};
  const SZ = 280;
  const toPx = (p: Pt) => ({ x: (p.x / 255) * SZ, y: SZ - (p.y / 255) * SZ });
  const redraw = () => {
    const dpr = window.devicePixelRatio || 1;
    cv.width = SZ * dpr; cv.height = SZ * dpr;
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, SZ, SZ);
    // histogram
    const arr = ch === 'rgb' ? hist.l : hist[ch];
    const max = Math.max(1, [...arr].sort((a, b) => b - a)[2]);
    g.fillStyle = ink(0.08);
    g.beginPath(); g.moveTo(0, SZ);
    for (let i = 0; i < 256; i++) g.lineTo((i / 255) * SZ, SZ - Math.min(1, arr[i] / max) * SZ * 0.9);
    g.lineTo(SZ, SZ); g.fill();
    // grid
    g.strokeStyle = ink(0.1); g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 4; i++) { const v = Math.round((i / 4) * SZ) + 0.5; g.moveTo(v, 0); g.lineTo(v, SZ); g.moveTo(0, v); g.lineTo(SZ, v); }
    g.stroke();
    g.beginPath(); g.moveTo(0, SZ); g.lineTo(SZ, 0); g.strokeStyle = ink(0.18); g.stroke();
    // other channels faint
    const color = (c: Ch) => c === 'r' ? '#ff6b6b' : c === 'g' ? '#5cd68a' : c === 'b' ? '#6aa0ff' : themeColor('--text');
    const drawCurve = (c: Ch, alpha: number) => {
      const lut = curveLUT(curves[c]);
      g.beginPath();
      for (let i = 0; i < 256; i++) { const x = (i / 255) * SZ, y = SZ - (lut[i] / 255) * SZ; i ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.globalAlpha = alpha; g.strokeStyle = color(c); g.lineWidth = 1.5; g.stroke(); g.globalAlpha = 1;
    };
    for (const c of ['r', 'g', 'b', 'rgb'] as Ch[]) if (c !== ch && curves[c].length > 2 || (c !== ch && JSON.stringify(curves[c]) !== JSON.stringify(base()))) drawCurve(c, 0.35);
    drawCurve(ch, 1);
    curves[ch].forEach((p, i) => {
      const q = toPx(p);
      g.beginPath(); g.rect(q.x - 4, q.y - 4, 8, 8);
      g.fillStyle = i === sel ? themeColor('--text-hi') : themeColor('--raised'); g.fill();
      g.strokeStyle = themeColor('--text-hi'); g.lineWidth = 1; g.stroke();
    });
    const sp = curves[ch][sel];
    info.textContent = sp ? `${t('adj.input')}: ${Math.round(sp.x)}   ${t('adj.output')}: ${Math.round(sp.y)}` : t('adj.curvesHint');
  };
  cv.addEventListener('pointerdown', e => {
    cv.setPointerCapture(e.pointerId);
    const r = cv.getBoundingClientRect();
    const pos = (ev: PointerEvent) => ({ x: clamp(((ev.clientX - r.left) / r.width) * 255, 0, 255), y: clamp((1 - (ev.clientY - r.top) / r.height) * 255, 0, 255), outside: ev.clientX < r.left - 20 || ev.clientX > r.right + 20 || ev.clientY < r.top - 20 || ev.clientY > r.bottom + 20 });
    const pts = curves[ch];
    const p0 = pos(e);
    let idx = pts.findIndex(p => Math.hypot((p.x - p0.x) / 255 * SZ, (p.y - p0.y) / 255 * SZ) < 9);
    if (idx < 0) { pts.push({ x: p0.x, y: p0.y }); pts.sort((a, b) => a.x - b.x); idx = pts.findIndex(p => p.x === p0.x && p.y === p0.y); }
    sel = idx;
    let removed = false;
    const move = (ev: PointerEvent) => {
      const p = pos(ev);
      const pt = pts[sel];
      if (!pt) return;
      const endpoint = sel === 0 || sel === pts.length - 1;
      if (p.outside && !endpoint && pts.length > 2) { if (!removed) { pts.splice(sel, 1); removed = true; sel = -1; } }
      else if (!removed) {
        const lo = sel > 0 ? pts[sel - 1].x + 1 : 0, hi = sel < pts.length - 1 ? pts[sel + 1].x - 1 : 255;
        pt.x = clamp(p.x, lo, hi); pt.y = p.y;
      }
      redraw(); refresh();
    };
    move(e);
    const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); };
    cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
  });
  // Delete or Backspace takes out the chosen point while the curve has the keyboard (after a click on it); the
  // window's keys go through it (a listener on the curve itself never hears them)
  const removePoint = (e: KeyboardEvent) => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || document.activeElement !== cv || !(sel > 0 && sel < curves[ch].length - 1)) return false;
    curves[ch].splice(sel, 1); sel = -1; redraw(); refresh();
    return true;
  };
  cv.tabIndex = 0;
  const chSel = select<Ch>([{ value: 'rgb', label: 'RGB' }, { value: 'r', label: t('adj.red') }, { value: 'g', label: t('adj.green') }, { value: 'b', label: t('adj.blue') }], 'rgb', v => { ch = v; sel = -1; redraw(); });
  const reset = el('button', { class: 'btn sm' }, t('adj.reset'));
  reset.addEventListener('click', () => { curves.rgb = base(); curves.r = base(); curves.g = base(); curves.b = base(); sel = -1; redraw(); refresh(); });
  const body = el('div', { class: 'adj' }, el('div', { class: 'form-row' }, el('span', { class: 'muted' }, t('adj.channel')), chSel), cv, info);
  const luts = () => { const m = curveLUT(curves.rgb); return [composeLUT(m, curveLUT(curves.r)), composeLUT(m, curveLUT(curves.g)), composeLUT(m, curveLUT(curves.b))]; };
  // (the curve and its grid are drawn in the theme's colours)
  const offTheme = onThemeChange(() => redraw());
  const res = adjustDialog({
    title: t('cmd.curves'), body, width: 320, label: 'cmd.curves', onClose: () => offTheme(), keys: removePoint,
    compute: () => { const [r, g, b] = luts(); return (src, dst) => applyLUTs(src, dst, r, g, b); },
    gpu: () => { const [r, g, b] = luts(); return { kind: 'lut', r, g, b }; },
    extra: [el('div', { style: { flex: '1' } }), reset],
  });
  if (!res) { offTheme(); return; }
  refresh = res.refresh;
  redraw();
  res.input(data => { hist = histogram(data, res.sel); redraw(); });
}

/* ---------------- Filters ---------------- */
export function gaussianDialog() {
  let radius = app.settings.gaussR ?? 4;
  let refresh = () => {};
  const body = el('div', { class: 'adj' }, sliderRow({ key: 'r', label: t('dlg.radius'), min: 0.1, max: 250, step: 0.1, def: 4, unit: ' px' }, radius, v => { radius = v; app.settings.gaussR = v; refresh(); }));
  const res = adjustDialog({
    title: t('cmd.gaussian'), body, label: 'cmd.gaussian', alpha: true,
    compute: c => (src, dst) => dst.set(gaussianBlur(src, c.w, c.h, radius * c.k)),
    job: c => ['gaussian', radius * c.k],
  });
  if (res) { refresh = res.refresh; refresh(); }
}

export function unsharpDialog() {
  const p = { amount: 100, radius: 1.5, threshold: 0 };
  let refresh = () => {};
  const body = el('div', { class: 'adj' },
    sliderRow({ key: 'a', label: t('adj.amount'), min: 1, max: 500, def: 100, unit: '%' }, p.amount, v => { p.amount = v; refresh(); }),
    sliderRow({ key: 'r', label: t('dlg.radius'), min: 0.1, max: 100, step: 0.1, def: 1.5, unit: ' px' }, p.radius, v => { p.radius = v; refresh(); }),
    sliderRow({ key: 't', label: t('adj.threshold'), min: 0, max: 255, def: 0 }, p.threshold, v => { p.threshold = v; refresh(); }));
  const res = adjustDialog({
    title: t('cmd.unsharp'), body, label: 'cmd.unsharp',
    compute: c => (src, dst) => unsharp(src, dst, gaussianBlur(src, c.w, c.h, p.radius * c.k), p.amount, p.threshold),
    // on large photos: a draft while the sliders move, the full result from the worker
    job: c => ['unsharp', p.amount, p.radius * c.k, p.threshold],
  });
  if (res) { refresh = res.refresh; refresh(); }
}

export function noiseDialog() {
  const p = { amount: 10, gaussian: true, mono: false };
  let refresh = () => {};
  const body = el('div', { class: 'adj' },
    sliderRow({ key: 'a', label: t('adj.amount'), min: 0.1, max: 100, step: 0.1, def: 10, unit: '%' }, p.amount, v => { p.amount = v; refresh(); }),
    el('div', { class: 'form-row' }, select([{ value: 'g', label: t('adj.gaussian') }, { value: 'u', label: t('adj.uniform') }], 'g', v => { p.gaussian = v === 'g'; refresh(); })),
    checkbox(t('adj.mono'), false, v => { p.mono = v; refresh(); }));
  const res = adjustDialog({
    title: t('cmd.noise'), body, label: 'cmd.noise',
    compute: () => (src, dst) => addNoise(src, dst, p.amount, p.gaussian, p.mono),
    // on large photos computed in the worker (it used to freeze the window on every slider move)
    job: () => ['noise', p.amount, p.gaussian, p.mono],
  });
  if (res) { refresh = res.refresh; refresh(); }
}
