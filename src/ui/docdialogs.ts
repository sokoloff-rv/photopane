import { app } from '../app';
import { Doc, DEFAULT_GUIDE_COLOR, copyGuideColors } from '../core/document';
import { Layer, Surface } from '../core/layer';
import { Selection } from '../core/selection';
import { createCanvas, ctx2d, el, clamp } from '../core/util';
import { css, type RGB } from '../core/color';
import { transformText } from '../core/text';
import { cropDocument, transformLayer } from '../core/ops';
import { scaledEffects } from '../core/effects';
import { t, fmtNum } from '../i18n';
import { openDialog, onDialogClose, toast, holdDialog } from './dialog';
import { clipboardImageSize, clipboardImageSizeQuietly, type Size } from '../io/files';
import { numberField, select, checkbox, segmented, colorSwatch } from './controls';
import { evalNumber } from './numexpr';

type Method = 'auto' | 'bicubic' | 'bilinear' | 'nearest';

/**
 * The largest picture: 30000 pixels a side (what the size fields allow for a new size) and 16384 × 16384 pixels in
 * all, the most a canvas holds in Chromium and WebKit alike (a larger one is made empty: nothing can be drawn into it
 * or read).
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
  const colors = copyGuideColors(d.guideColors);
  d.guides = { h: d.guides.h.map(y => y * sy), v: d.guides.v.map(x => x * sx) };
  d.guideColors = colors;
  d.width = W; d.height = H;
  d.invalidate();
}

const formRow = (label: string, ...controls: HTMLElement[]) => el('div', { class: 'form-row' }, el('label', {}, label), ...controls);

/** `px` pixels printed at `ppi` pixels per inch, in centimetres (exactly, not rounded). */
export const pxToCm = (px: number, ppi: number) => px * 2.54 / ppi;
/** Centimetres printed at `ppi` pixels per inch, in whole pixels (at least one). */
export const cmToPx = (cm: number, ppi: number) => Math.max(1, Math.round(cm * ppi / 2.54));
/** Centimetres as the size fields show them, to two decimals. */
const shownCm = (cm: number) => Math.round(cm * 100) / 100;

/**
 * The size fields Image Size and Canvas Size share: the current size, Units (pixels or centimetres, remembered for both
 * windows), Scale (both sides by one percentage of the current size), Width and Height, and Constrain proportions (on, a
 * side typed sets the other one in the picture's proportions; `linked`: whether it starts on). `line`: the two sides in
 * percent and the pixels in all, for the window to put under its other choices. `size`: the size set, in whole pixels; a
 * scale, a linked side or another resolution can give more than the fields allow, so the window checks it
 * (docSizeProblem) before it is used. `focus`: the field that takes the focus when the window opens, Width (a number
 * typed right away is most likely the size). `ppi`: the resolution the centimetres go by; when it changes, the window
 * calls `ppiChanged`: the unit shown is the one that stays, the pixels or the printed centimetres.
 */
function sizeFields(d: Doc, linked: boolean, ppi: () => number) {
  const size = { w: d.width, h: d.height };
  // the same size printed, in centimetres not rounded: as typed, or as the pixels set come to. So another resolution and
  // back gives the very pixels there were, and what was typed never changes by itself
  const own = { w: pxToCm(d.width, d.ppi), h: pxToCm(d.height, d.ppi) }, cm = { ...own };
  type Side = keyof typeof size;
  const setPx = (s: Side, px: number) => { size[s] = px; cm[s] = pxToCm(px, ppi()); };
  const setCm = (s: Side, v: number) => { cm[s] = v; size[s] = cmToPx(v, ppi()); };
  const ratio = d.width / d.height;
  // (a picture already larger than the limit, opened from a file: a side can be as long as its longest one, as
  // docSizeProblem allows, so that it can be made a little smaller)
  const max = Math.max(MAX_DOC_SIDE, d.width, d.height);
  const line = el('span', { class: 'muted sm mono' });
  const updLine = () => { line.textContent = `${fmtNum(size.w / d.width * 100, 1)}% × ${fmtNum(size.h / d.height * 100, 1)}%  ·  ${fmtNum(size.w * size.h / 1e6, 1)} ${t('meta.mp')}`; };
  // the scale shows the width's percentage (within its range) once the width or height is set (the line under
  // them shows both)
  const sizeSet = () => { pctField.set(Math.min(1000, Math.max(1, Math.round(size.w / d.width * 1000) / 10))); updLine(); };
  let inCm = app.settings.sizeUnit === 'cm';
  /** Width or Height: its field, and in centimetres the pixels they come to after it. */
  const side = (s: Side, changed: () => void) => {
    const px = el('span', { class: 'muted' });
    const updPx = () => { px.textContent = inCm ? `${size[s]} ${t('dlg.px')}` : ''; };
    const field = numberField({
      value: size[s], min: 1, max, unit: t('dlg.px'), unitOutside: true, width: 64,
      onChange: v => {
        // (the number shown, or the picture's own size, typed again is exactly that size, not the two decimals of it)
        if (inCm) { setCm(s, [cm[s], own[s]].find(x => Math.abs(shownCm(x) - v) < 0.005) ?? v); size[s] = Math.min(max, size[s]); } else setPx(s, v);
        updPx(); changed();
      },
    });
    const show = () => { field.set(inCm ? shownCm(cm[s]) : size[s]); updPx(); };
    const showUnit = () => {
      field.adapt(inCm
        ? { min: Math.max(0.01, shownCm(pxToCm(1, ppi()))), max: shownCm(pxToCm(max, ppi())), step: 0.01, unit: t('dlg.cm') }
        : { min: 1, max, step: 1, unit: t('dlg.px') });
      show();
    };
    return { field, px, show, showUnit };
  };
  /** Side `to` in the picture's proportions with the other one, `k` times as long as it. */
  const follow = (to: Side, from: Side, k: number) => { if (inCm) setCm(to, cm[from] * k); else setPx(to, Math.max(1, Math.round(size[from] * k))); };
  const W = side('w', () => { if (linked) { follow('h', 'w', 1 / ratio); H.show(); } sizeSet(); });
  const H = side('h', () => { if (linked) { follow('w', 'h', ratio); W.show(); } sizeSet(); });
  const pctField = numberField({ value: 100, min: 1, max: 1000, step: 0.1, unit: '%', unitOutside: true, width: 64, onChange: v => { setPx('w', Math.max(1, Math.round(d.width * v / 100))); setPx('h', Math.max(1, Math.round(d.height * v / 100))); W.show(); H.show(); updLine(); } });
  updLine();
  const current = el('span', { class: 'mono' });
  const showUnits = () => {
    // (the picture as it is now, at the resolution it has now)
    current.textContent = inCm ? `${fmtNum(own.w, 2)} × ${fmtNum(own.h, 2)} ${t('dlg.cm')} · ${fmtNum(d.ppi, 2)} ${t('dlg.ppi')}` : `${d.width} × ${d.height} ${t('dlg.px')}`;
    W.showUnit(); H.showUnit();
  };
  showUnits();
  const units = segmented<'px' | 'cm'>([{ value: 'px', label: t('dlg.px'), title: t('dlg.unitPx') }, { value: 'cm', label: t('dlg.cm'), title: t('dlg.unitCm') }], inCm ? 'cm' : 'px', v => {
    inCm = v === 'cm';
    app.settings.sizeUnit = v; app.saveSettings();
    showUnits();
  });
  const focus = W.field.querySelector<HTMLInputElement>('input.num-input')!;
  // (a unit clicked hands the focus on to Width, its number selected: left on the button, Enter clicked it again instead
  // of OK, and a number typed went nowhere; chosen by the keyboard, it keeps the focus)
  units.addEventListener('click', e => { if (e.detail > 0) { focus.focus(); focus.select(); } });
  const ppiChanged = () => {
    // (not held to the fields' limit: a size too large is said on OK, and the centimetres typed stay)
    for (const s of ['w', 'h'] as const) if (inCm) setCm(s, cm[s]); else setPx(s, size[s]);
    showUnits(); sizeSet();
  };
  const rows = [
    formRow(t('dlg.current'), current),
    formRow(t('dlg.units'), units),
    formRow(t('dlg.scale'), pctField),
    formRow(t('dlg.width'), W.field, W.px),
    formRow(t('dlg.height'), H.field, H.px),
    formRow('', checkbox(t('dlg.constrain'), linked, v => (linked = v))),
  ];
  return { size, rows, line, ppiChanged, focus };
}

/** What File → New learns of the clipboard before it opens: see clipboardImageSizeQuietly. */
type ClipAnswer = Size | null | 'ask';

/**
 * How long File → New waits at most for the clipboard's answer before its window opens. The desktop app's comes in a
 * few milliseconds, a browser's at once where it would have to ask; a picture as large as a screenshot of a 4K screen,
 * decoded to tell its size, takes a few tenths of a second.
 */
const CLIP_WAIT_MS = 400;
let newDocComing: Promise<void> | null = null;
/** File → New's window on its way, waiting for the clipboard's answer: settled once the window is open. */
export const newDocWindowComing = () => newDocComing;

/**
 * File → New. The size is the one used last (1920 × 1080 at first). When the clipboard holds a picture, its size is
 * the first preset («Clipboard 250×40»), and it is set at once where the clipboard can be read without asking the user
 * (clipboardImageSizeQuietly: the desktop app always, a browser once allowed). The window waits a moment for that
 * answer, so it opens with the preset in its place, or with none when there is no picture. Where reading would ask,
 * the preset («Clipboard») reads it when clicked. An answer slower than that comes into a place kept at the end of the
 * row (newDocWindow). The presets of the size set are marked; Enter creates the document, also right after a preset is
 * clicked.
 */
export function newDocDialog() {
  // (Ctrl+N again meanwhile: the one window)
  if (newDocComing) return;
  // keys and pastes meanwhile do not reach the editor, as under an open window: they were meant for the window (V
  // chose the Move tool, Ctrl+Alt+I opened Image Size under it)
  const release = holdDialog();
  const answer = clipboardImageSizeQuietly().catch((e): null => { console.warn(e); return null; });
  const timeUp = new Promise<null>(res => setTimeout(() => res(null), CLIP_WAIT_MS));
  newDocComing = Promise.race([answer.then(r => ({ r })), timeUp]).then(known => {
    newDocComing = null;
    release();
    newDocWindow(answer, known ?? undefined);
  });
}

/**
 * The New Document window. `known`: the clipboard's answer, when it came before the window opens; otherwise it comes
 * from `answer` while the window is open, and the size is taken unless one has been typed or chosen by then.
 */
function newDocWindow(answer: Promise<ClipAnswer>, known?: { r: ClipAnswer }) {
  const s = app.settings.newDoc || { w: 1920, h: 1080, bg: 'white' };
  const first = known?.r && known.r !== 'ask' ? known.r : null;
  let w = first?.w ?? s.w, h = first?.h ?? s.h, bg = s.bg;
  // a size typed or chosen: the clipboard's answer, coming later, leaves it as it is
  let chosen = false;
  const name = el('input', { class: 'text-input', value: t('app.untitled') }) as HTMLInputElement;
  const wf = numberField({ value: w, min: 1, max: 30000, unit: t('dlg.px'), unitOutside: true, width: 64, onChange: v => { w = v; chosen = true; mark(); } });
  const hf = numberField({ value: h, min: 1, max: 30000, unit: t('dlg.px'), unitOutside: true, width: 64, onChange: v => { h = v; chosen = true; mark(); } });
  // (a number being typed counts at once: the field takes it only on Enter or when left)
  for (const f of [wf, hf]) f.addEventListener('input', () => { chosen = true; });
  const setSize = (pw: number, ph: number) => { w = pw; h = ph; wf.set(pw); hf.set(ph); mark(); };
  // a preset clicked takes no focus (Chrome gives a clicked button the focus, and Enter then clicked it again instead
  // of creating the document): Create takes it, so that Enter creates the document, also when another preset had the
  // focus from Tab (Enter clicked that one). One reached with Tab still answers Enter and Space
  const chip = (label: string, attrs: Record<string, string> = {}) => {
    const b = el('button', { class: 'chip', ...attrs }, label);
    b.addEventListener('mousedown', e => e.preventDefault());
    // (a click of the mouse: one by the keyboard has no count of clicks)
    b.addEventListener('click', e => { if (e.detail > 0) b.closest('.dlg')?.querySelector<HTMLButtonElement>('.dlg-foot .btn.primary')?.focus(); });
    return b;
  };
  // (a size for print comes with its resolution: a document of that size gets it, the others 72)
  const presets: [string, number, number, number?][] = [['Full HD 1920×1080', 1920, 1080], ['4K 3840×2160', 3840, 2160], ['Instagram 1080×1080', 1080, 1080],
    ['Instagram Story 1080×1920', 1080, 1920], ['YouTube 1280×720', 1280, 720], ['A4 300 dpi 2480×3508', 2480, 3508, 300], ['800×600', 800, 600]];
  const chips = presets.map(([label, pw, ph]) => {
    const b = chip(label);
    b.addEventListener('click', () => { chosen = true; setSize(pw, ph); });
    return { b, w: pw, h: ph };
  });
  // the clipboard's picture: its size once known. Answered before the window opens, its preset comes first, or there
  // is none. An answer that comes later must move nothing (a preset moved under the pointer as it is clicked was
  // clicked by mistake): the preset's place is kept from the start, last and as wide as its longest label; shown when
  // the answer comes, named anew or left hidden, it moves no other preset and leaves the window's height as it is
  let clip: Size | null = null;
  const clipChip = chip(t('dlg.clipboard'), { class: 'chip clip', title: t('dlg.clipboardTip') });
  const showClip = (size: Size | null) => {
    clip = size;
    clipChip.textContent = size ? `${t('dlg.clipboard')} ${size.w}×${size.h}` : t('dlg.clipboard');
    clipChip.style.visibility = '';
    mark();
  };
  let presetRow: HTMLElement;
  if (known) {
    presetRow = el('div', { class: 'preset-row' }, ...(known.r ? [clipChip] : []), ...chips.map(c => c.b));
    if (known.r) showClip(known.r === 'ask' ? null : known.r);
  } else {
    clipChip.style.visibility = 'hidden';
    const clipSlot = el('span', { class: 'chip-slot' }, el('span', { class: 'chip', 'aria-hidden': 'true' }, `${t('dlg.clipboard')} 30000×30000`), clipChip);
    presetRow = el('div', { class: 'preset-row' }, ...chips.map(c => c.b), clipSlot);
  }
  let closed = false;
  clipChip.addEventListener('click', async () => {
    chosen = true;
    if (clip) { setSize(clip.w, clip.h); return; }
    // (read straight from the click: Safari and the WebKit apps show their Paste button for it)
    const size = await clipboardImageSize();
    if (closed) return;
    // (the Paste button dismissed, or reading refused: nothing said, as by Edit → Paste)
    if (size === 'refused') return;
    if (!size) { toast(t('dlg.noClipboardImage')); return; }
    showClip(size);
    setSize(size.w, size.h);
  });
  function mark() {
    for (const c of chips) c.b.classList.toggle('on', c.w === w && c.h === h);
    clipChip.classList.toggle('on', !!clip && clip.w === w && clip.h === h);
  }
  mark();
  const body = el('div', { class: 'form' },
    formRow(t('dlg.name'), name),
    formRow(t('dlg.width'), wf),
    formRow(t('dlg.height'), hf),
    formRow(t('dlg.background'),
      select([{ value: 'white', label: t('dlg.bg.white') }, { value: 'black', label: t('dlg.bg.black') }, { value: 'transparent', label: t('dlg.bg.transparent') }, { value: 'bgcolor', label: t('dlg.bg.bgColor') }], bg, v => (bg = v))),
    el('div', { class: 'form-label' }, t('dlg.presets')), presetRow);
  const dlg = openDialog({
    title: t('dlg.new.title'), body, width: 460, okLabel: t('dlg.create'),
    onOk: () => {
      const why = docSizeProblem(w, h);
      if (why) { toast(why, 'error', 6000); return false; }
      app.settings.newDoc = { w, h, bg }; app.saveSettings();
      const color = bg === 'white' ? '#fff' : bg === 'black' ? '#000' : bg === 'bgcolor' ? css(app.bg) : null;
      const d = Doc.blank(name.value || t('app.untitled'), w, h, color);
      d.root.children[0].name = color ? t('layers.background') : t('layers.layer') + ' 1';
      d.ppi = presets.find(p => p[1] === w && p[2] === h)?.[3] ?? d.ppi;
      app.addDoc(d, 'h.new');
    },
  });
  onDialogClose(dlg.root, () => { closed = true; });
  if (!known) void answer.then(r => {
    if (closed || r === null) return;
    showClip(r === 'ask' ? null : r);
    if (r !== 'ask' && !chosen) setSize(r.w, r.h);
  });
}

export function imageSizeDialog() {
  const d = app.doc;
  if (!d) return;
  let ppi = d.ppi;
  let method: Method = (app.settings.resample as Method) || 'auto';
  const sf = sizeFields(d, true, () => ppi), size = sf.size;
  // the print density kept with the file: with the size in pixels it changes no pixel, with the size in centimetres the
  // printed size stays and the pixels follow (the usual densities in a list: a slider over 1…30000 would serve none of them)
  const ppiField = numberField({ value: ppi, min: 1, max: 30000, unit: t('dlg.ppi'), unitOutside: true, width: 64, presets: [72, 96, 150, 300], onChange: v => { ppi = v; sf.ppiChanged(); } });
  const body = el('div', { class: 'form' },
    ...sf.rows,
    formRow(t('dlg.resample'),
      select<Method>([{ value: 'auto', label: t('dlg.rs.auto') }, { value: 'bicubic', label: t('dlg.rs.bicubic') }, { value: 'bilinear', label: t('dlg.rs.bilinear') }, { value: 'nearest', label: t('dlg.rs.nearest') }], method, v => (method = v))),
    formRow('', sf.line),
    // (below Resample, which has nothing to do with it)
    el('div', { class: 'form-row' }, el('label', { title: t('dlg.resolutionTip') }, t('dlg.resolution')), ppiField));
  openDialog({
    title: t('cmd.imageSize'), body, width: 420, focus: sf.focus,
    onOk: () => {
      const { w, h } = size;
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
  // (proportions off at first: a border is as often added to one side as to both; a sum typed in a field, «1072+200»,
  // adds to a side)
  const sf = sizeFields(d, false, () => d.ppi), size = sf.size;
  let ax = 1, ay = 1;
  let fill: 'transparent' | 'bg' | 'white' | 'black' = 'transparent';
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
    ...sf.rows,
    formRow('', sf.line),
    formRow(t('dlg.anchor'), grid),
    formRow(t('dlg.extension'),
      select([{ value: 'transparent', label: t('dlg.bg.transparent') }, { value: 'bg', label: t('dlg.bg.bgColor') }, { value: 'white', label: t('dlg.bg.white') }, { value: 'black', label: t('dlg.bg.black') }], fill, v => (fill = v as any))));
  openDialog({
    title: t('cmd.canvasSize'), body, width: 420, focus: sf.focus,
    onOk: () => {
      const { w: W, h: H } = size;
      if (W === d.width && H === d.height) return;
      // (a scale or a linked side can give more than the fields allow; the window stays open with the values)
      const why = docSizeProblem(W, H, d);
      if (why) { toast(why, 'error', 6000); return false; }
      // (toward zero: shrunk and enlarged back by an odd number of pixels, the picture comes back to its place)
      const x = -Math.trunc((W - d.width) * ax / 2), y = -Math.trunc((H - d.height) * ay / 2);
      const oldW = d.width, oldH = d.height, fitted = d.autoFit;
      // only the canvas changes: what layers have beyond its edge is kept (hidden, not cut)
      cropDocument(d, { x, y, w: W, h: H }, false);
      if (fill !== 'transparent' && (W > oldW || H > oldH)) {
        const color = fill === 'bg' ? css(app.bg) : fill;
        // the bottom layer, under which the colour goes, is the picture's background: what it kept hidden beyond
        // the old edge is cut from it, so that it does not cover the new border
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
    el('div', { class: 'form-row' }, el('label', {}, t('opt.angle')), numberField({ value: angle, min: 0, max: 359.99, step: 0.01, unit: '°', unitOutside: true, width: 60, onChange: v => (angle = v) })),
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

let lastGuideAxis: 'v' | 'h' = 'v';

/** View → Create Guide: choose orientation, pixel offset (empty means 0), and colour (defaults to cyan). */
export function newGuideDialog() {
  const d = app.doc;
  if (!d) return;
  let axis: 'v' | 'h' = lastGuideAxis;
  let color: RGB = { ...DEFAULT_GUIDE_COLOR };
  const orient = segmented(
    [
      { value: 'v', label: t('dlg.guide.vertical'), title: t('dlg.guide.vertical') },
      { value: 'h', label: t('dlg.guide.horizontal'), title: t('dlg.guide.horizontal') },
    ],
    axis,
    v => (axis = v),
  );
  const posInput = el('input', {
    class: 'text-input',
    type: 'text',
    value: '',
    placeholder: '0',
    style: { width: 'calc(90px * var(--text-k, 1))' },
  }) as HTMLInputElement;
  let lastValid = '';
  const stepBy = (delta: number) => {
    const cur = posInput.value.trim() === '' ? 0 : (evalNumber(posInput.value) ?? 0);
    const next = clamp(Math.round((cur + delta) * 100) / 100, -MAX_DOC_SIDE, MAX_DOC_SIDE);
    posInput.value = String(next);
    lastValid = posInput.value;
  };
  posInput.addEventListener('change', () => {
    const raw = posInput.value.trim();
    if (!raw) { posInput.value = ''; lastValid = ''; return; }
    const v = evalNumber(raw);
    if (v !== null) {
      const clamped = clamp(Math.round(v * 100) / 100, -MAX_DOC_SIDE, MAX_DOC_SIDE);
      posInput.value = String(clamped);
      lastValid = posInput.value;
    } else {
      posInput.value = lastValid;
    }
  });
  posInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      stepBy((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1));
    }
  });
  const posWrap = el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, posInput, el('span', { class: 'num-unit' }, t('dlg.px')));
  const body = el('div', { class: 'form' },
    formRow(t('dlg.guide.type'), orient),
    formRow(t('dlg.guide.position'), posWrap),
    formRow(t('dlg.color'), colorSwatch(color, t('dlg.color'), c => (color = c))));
  openDialog({
    title: t('cmd.newGuide'),
    body,
    width: 380,
    okLabel: t('dlg.create'),
    focus: posInput,
    onOk: () => {
      const raw = posInput.value.trim();
      const parsed = raw === '' ? 0 : evalNumber(raw);
      const pos = parsed === null ? 0 : clamp(Math.round(parsed * 100) / 100, -MAX_DOC_SIDE, MAX_DOC_SIDE);
      lastGuideAxis = axis;
      if (app.settings.showGuides === false) { app.settings.showGuides = true; app.saveSettings(); }
      d.addGuide(axis, pos, color);
      app.guidesEdited(d, 'h.newGuide');
    },
  });
}
