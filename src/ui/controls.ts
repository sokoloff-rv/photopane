import { el, clamp } from '../core/util';
import { icon } from './icons';
import { RGB, css } from '../core/color';
import { openColorPicker } from './colorpicker';
import { sizeToPos, posToSize } from './sizecurve';
import { evalNumber } from './numexpr';

/** Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y (⌘ on a Mac): the editor's Undo and Redo. */
export const isUndoKey = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyZ' || (e.code === 'KeyY' && !e.shiftKey));

/**
 * What hands the keyboard on from this number field, about to be drawn anew, to the one drawn in its place: to its box,
 * with the caret (or what is selected) where it was from the end of the number, so that typing goes on there; or to its
 * slider (reached with Tab). Null when neither has it.
 */
export function keysOf(field: Element): ((to: Element) => void) | null {
  const a = document.activeElement;
  if (!a || !field.contains(a) || !a.matches('.num-input, .range')) return null;
  const focus = (to: Element, part: string) => { const n = to.querySelector<HTMLInputElement>(part)!; n.focus({ preventScroll: true }); return n; };
  // (the slider is there to take the keys only while it is open)
  if (a.matches('.range')) return to => { to.querySelector<HTMLElement>('.num-arrow')!.click(); focus(to, '.range'); };
  const { value, selectionStart: from, selectionEnd } = a as HTMLInputElement, after = value.length - selectionEnd!, caret = from === selectionEnd;
  return to => { const n = focus(to, '.num-input'), end = Math.max(0, n.value.length - after); n.setSelectionRange(caret ? end : Math.min(from!, end), end); };
}

/** The end of a drag: the button let go, or the finger's drag taken by the browser (to scroll): no more of it comes. */
const LET_GO = ['pointerup', 'pointercancel'] as const;

/**
 * Compact numeric field: a label that changes the value when dragged sideways, and an arrow that opens a slider (or
 * a list of usual values) under the field.
 */
export function numberField(opts: {
  label?: string; value: number; min: number; max: number; step?: number; unit?: string; width?: number;
  title?: string; onChange: (v: number, final: boolean) => void;
  /** Usual values to pick from (a list opens instead of the slider); typing any value still works. */
  presets?: number[];
  /**
   * Sizes (1…2500 px, or from 0 such as a corner radius): the slider moves on a size scale (ui/sizecurve.ts) that
   * gives the small sizes more room: 200 px at 80 % of the track, almost even below it; typing any value still works.
   */
  log?: boolean;
  /**
   * The unit written after the field, as a label (in windows, where there is room), instead of inside its box (in
   * the options bar and the panels).
   */
  unitOutside?: boolean;
}): HTMLElement & { set(v: number): void; adapt(o: { min: number; max: number; step: number; unit: string }): void } {
  let step = opts.step ?? 1;
  let value = opts.value;
  const decimals = () => (step < 1 ? Math.max(0, -Math.floor(Math.log10(step))) : 0);
  let dec = decimals();
  // (wider with a larger text size, styles.css --text-k)
  const input = el('input', { class: 'num-input', type: 'text', value: value.toFixed(dec), style: { width: `calc(${opts.width ?? 44}px * var(--text-k, 1))` } }) as HTMLInputElement;
  const lg = !!opts.log && opts.min >= 0;
  /** slider position (0…1000 on the size scale) ↔ value */
  const toPos = (v: number) => (lg ? Math.round(sizeToPos(v, opts.min, opts.max)) : v);
  const fromPos = (p: number) => (lg ? posToSize(p, opts.min, opts.max) : p);
  const range = el('input', lg
    ? { class: 'range', type: 'range', min: 0, max: 1000, step: 1, value: toPos(value) }
    : { class: 'range', type: 'range', min: opts.min, max: opts.max, step, value }) as HTMLInputElement;
  const list = opts.presets ? el('div', { class: 'num-presets' }) : null;
  const pop = el('div', { class: 'num-pop' + (list ? ' list' : '') }, list ?? range);
  const arrow = el('button', { class: 'num-arrow', tabIndex: -1 }, icon('chevronDown', 12));
  const label = opts.label ? el('span', { class: 'num-label', title: opts.title || '' }, opts.label) : null;
  const unit = opts.unit ? el('span', { class: 'num-unit' }, opts.unit) : null;
  const box = el('div', { class: 'num-box' }, input, opts.unitOutside ? null : unit, arrow);
  const root = el('div', { class: 'num-field' }, label, box, opts.unitOutside ? unit : null, pop) as any;

  /** What the box showed before anything was typed in it. */
  let shown = input.value;
  const show = (text: string) => { input.value = shown = text; };
  /** The value shown has been given, but not for good yet: a drag, or a key held down, is under way. */
  let pending = false;
  /** A value as the field takes it: on its steps, within its limits. */
  const fit = (v: number) => clamp(Math.round(v / step) * step, opts.min, opts.max);
  const apply = (v: number, final: boolean, bySlider = false) => {
    v = fit(v);
    value = v;
    pending = !final;
    show(v.toFixed(dec));
    if (!bySlider) range.value = String(toPos(v));
    opts.onChange(v, final);
  };
  /** What was under way is over: the value is given for good. */
  const finish = () => {
    window.removeEventListener('keyup', keyUp, true);
    if (pending) apply(value, true);
  };
  const keyUp = (e: KeyboardEvent) => { if (e.key.startsWith('Arrow')) finish(); };
  /**
   * A step by an arrow key, for good once the key is let go or the field is left: held down it is one change, not one
   * for each repeat, which filled History. (Let go anywhere: a field taken out of the page meanwhile, with a panel
   * drawn anew, gets no more keys, and WebKit does not tell it that it was left.) It goes on from `from`: a number typed
   * in the box and not given yet, if there is one.
   */
  const stepBy = (d: number, from: number | null = null) => { window.addEventListener('keyup', keyUp, true); apply((from ?? value) + d, false); };
  root.set = (v: number) => { value = v; show(v.toFixed(dec)); range.value = String(toPos(v)); };
  /** The field made one for another unit (it has one, and no size scale); its value is then `set` in that unit. */
  root.adapt = (o: { min: number; max: number; step: number; unit: string }) => {
    Object.assign(opts, o);
    step = o.step; dec = decimals();
    range.min = String(o.min); range.max = String(o.max); range.step = String(o.step);
    unit!.textContent = o.unit;
  };
  /**
   * The popup is placed in the browser window (position: fixed), so that a scrolling window body or panel the field
   * is in does not cut it off: under the field's box, right-aligned with it, or from the box's left edge where that
   * would cross the left edge of the window or panel the field is in (a field near the left edge of a dialog); above
   * the box where there is no room under it; inside the browser window always.
   */
  const placePopup = () => {
    const b = box.getBoundingClientRect(), m = 4, gap = 6;
    // (a list at least as wide as the field, its label included; not the unit written after it)
    if (list) pop.style.minWidth = (opts.unitOutside ? b.width : root.getBoundingClientRect().width) + 'px';
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left = b.right - pw;
    for (let n = root.parentElement; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') { if (left < n.getBoundingClientRect().left + m) left = b.left; break; }
    }
    const below = innerHeight - b.bottom - gap - m, above = b.top - gap - m;
    const top = ph <= below || below >= above ? b.bottom + gap : b.top - gap - ph;
    pop.style.left = clamp(left, m, Math.max(m, innerWidth - pw - m)) + 'px';
    pop.style.top = clamp(top, m, Math.max(m, innerHeight - ph - m)) + 'px';
  };
  const closePopup = () => {
    root.classList.remove('open');
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('animationstart', onMoved, true);
    window.removeEventListener('resize', closePopup);
  };
  const onDown = (ev: Event) => { if (!root.contains(ev.target as Node)) closePopup(); };
  // (placed in the browser window, the popup would stay behind when what the field is in scrolls; a scroll in its
  // own list leaves it open)
  const onScroll = (ev: Event) => { const n = ev.target as Node; if (n === document || n.contains?.(root)) closePopup(); };
  /**
   * Animations that move what the field is in: a window opening (it grows a little) or shaking (something outside
   * it was clicked while it has to be finished first). While one runs, the window holds the popup as its own (a
   * transform): placed in the browser window, it would show away from the field.
   */
  const moving = () => {
    const all: Animation[] = [];
    for (let n = root.parentElement; n; n = n.parentElement) {
      for (const a of n.getAnimations?.() ?? []) if (a.playState !== 'finished' && a.effect?.getTiming().iterations !== Infinity) all.push(a);
    }
    return all;
  };
  // (so a window that starts to move closes it: it shakes when something outside it was clicked or chosen, which is
  // done outside the popup too; but not the start of an animation already under way when the popup opened, which
  // comes late when it was opened in the window's first moments, the opening still to begin; a shake started again
  // is a new animation)
  let held: Animation[] = [];
  const onMoved = (ev: Event) => {
    const t = ev.target as Element, name = (ev as AnimationEvent).animationName;
    if (!t.contains?.(root)) return;
    const was = held.find(a => (a as CSSAnimation).animationName === name && (a.effect as KeyframeEffect | null)?.target === t);
    const now = t.getAnimations?.().find(a => (a as CSSAnimation).animationName === name);
    if (was && (!now || now === was)) return;
    closePopup();
  };
  if (list) {
    const fill = () => {
      list.innerHTML = '';
      for (const pv of opts.presets!) {
        const b = el('button', { class: 'num-preset' + (Math.abs(pv - value) < 1e-9 ? ' on' : '') }, pv.toFixed(dec) + (opts.unit ? ' ' + opts.unit : ''));
        b.addEventListener('mousedown', e => e.preventDefault());   // keep the text selection of the text tool
        b.addEventListener('click', e => { e.stopPropagation(); closePopup(); apply(pv, true); });
        list.append(b);
      }
    };
    (root as any)._fill = fill;
  }

  // a number or arithmetic on numbers («1920*2»); anything else puts the value back
  input.addEventListener('change', () => { const v = evalNumber(input.value); if (v !== null) apply(v, true); else show(value.toFixed(dec)); });
  // (emptied from outside, where the layers it is for differ)
  input.addEventListener('focus', () => { shown = input.value; });
  /**
   * Undo and Redo are the editor's (app.ts onKeyDown) while nothing has been typed in the box since its value was
   * given; the text typed has the browser's own Undo. What an arrow key held down has changed is a step first. (With
   * a window open the editor takes no keys, from a field of the window neither.)
   */
  const lettingUndo = (e: KeyboardEvent) => {
    if (!isUndoKey(e) || input.value !== shown) return false;
    finish();
    return true;
  };
  input.addEventListener('keydown', e => {
    if (lettingUndo(e)) return;
    if (e.key === 'Enter') { input.blur(); }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      stepBy((e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1), input.value === shown ? null : evalNumber(input.value));
    }
    e.stopPropagation();
  });
  for (const n of [input, range]) n.addEventListener('blur', finish);
  // the slider gives its value as it moves, and for good when it is let go. Its `change` alone does not tell that:
  // WebKit sends none when a script has set the slider's value during the drag (so it is not set meanwhile: a size
  // that did not fall right on a position of the slider was lost), and no browser does when it is let go where it was
  // taken, or was taken out of the page
  const letGo = () => {
    for (const ev of LET_GO) window.removeEventListener(ev, letGo);
    finish();
    // (let go by the mouse it gives up the keyboard, which Chromium gave it: Ctrl+Z is the editor's next. In a window
    // it keeps it, for its arrow keys: the editor's own keys wait there)
    if (!range.closest('.dlg')) range.blur();
  };
  range.addEventListener('pointerdown', () => { for (const ev of LET_GO) window.addEventListener(ev, letGo); });
  range.addEventListener('input', () => apply(fromPos(parseFloat(range.value)), false, true));
  range.addEventListener('keydown', e => {
    if (lettingUndo(e)) return;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!dir) return;
    e.preventDefault(); e.stopPropagation();
    // (on the size scale about 4 % per press, at least one step, so small and large sizes move alike)
    stepBy(dir * (lg ? Math.max(step, Math.round(value * 0.04 / step) * step) : step));
  });
  range.addEventListener('change', finish);
  arrow.addEventListener('click', e => {
    e.stopPropagation();
    if (root.classList.contains('open')) { closePopup(); return; }
    document.querySelectorAll('.num-field.open').forEach(n => n.classList.remove('open'));
    (root as any)._fill?.();
    root.classList.add('open');
    placePopup();
    // (opened while the window is still opening or shaking: it shows once the window stands still)
    const anims = held = moving();
    if (anims.length) {
      pop.style.visibility = 'hidden';
      void Promise.all(anims.map(a => a.finished.catch(() => undefined))).then(() => {
        pop.style.visibility = '';
        if (root.classList.contains('open')) placePopup();
      });
    }
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('animationstart', onMoved, true);
    window.addEventListener('resize', closePopup);
  });
  if (label) {
    label.addEventListener('pointerdown', e => {
      e.preventDefault();
      const sx = e.clientX, sv = value;
      const range = opts.max - opts.min;
      // (nothing is set until the drag changes the value: a click on the label, or a move only up or down, changes
      // nothing and makes no step, where a value set may go to several layers, the opacity of those selected)
      let changed = false;
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - sx;
        const per = range > 200 ? 1 : range / 200;
        // on a log scale the drag moves along the same curve as the slider (2 positions per pixel)
        // (back where it started: the exact value, not the nearest slider position, which a large one is not on)
        const v = lg ? (dx ? fromPos(toPos(sv) + dx * 2 * (ev.shiftKey ? 5 : 1)) : sv) : sv + dx * Math.max(step, per) * (ev.shiftKey ? 10 : 1);
        if (!changed && fit(v) === fit(sv)) return;
        changed = true;
        apply(v, false);
      };
      const onUp = () => { window.removeEventListener('pointermove', onMove); for (const ev of LET_GO) window.removeEventListener(ev, onUp); finish(); };
      window.addEventListener('pointermove', onMove);
      for (const ev of LET_GO) window.addEventListener(ev, onUp);
    });
  }
  return root;
}

export function checkbox(label: string, value: boolean, onChange: (v: boolean) => void, title?: string): HTMLElement {
  const input = el('input', { type: 'checkbox', checked: value }) as HTMLInputElement;
  input.addEventListener('change', () => onChange(input.checked));
  return el('label', { class: 'check', title: title || '' }, input, el('span', { class: 'check-box' }, icon('check', 11)), el('span', {}, label));
}

/** Controls of the options bar under one label in front of them (as a number field's). */
export function labelled(text: string, ...controls: (HTMLElement | null)[]): HTMLElement {
  return el('label', { class: 'opt-labelled' }, el('span', {}, text), ...controls);
}

export function select<T extends string>(options: { value: T; label: string }[], value: T, onChange: (v: T) => void, cls = ''): HTMLSelectElement {
  const s = el('select', { class: 'select ' + cls }) as HTMLSelectElement;
  for (const o of options) {
    if (o.value === ('-' as T)) { const opt = el('option', { disabled: true }, '──────────'); s.append(opt); continue; }
    s.append(el('option', { value: o.value }, o.label));
  }
  s.value = value;
  s.addEventListener('change', () => onChange(s.value as T));
  // (Undo and Redo go on to the editor, which takes them from the blend list: app.ts onKeyDown)
  s.addEventListener('keydown', e => { if (!isUndoKey(e)) e.stopPropagation(); });
  if (/\bfit\b/.test(cls)) roomInDropDown(s);
  return s;
}

/**
 * A list as wide as its choice: its drop-down, drawn by the browser (and by the Windows app's WebView2), is as wide
 * as the longest item and sets it 2 px from the right edge, while the left keeps the list's padding; no style
 * reaches the drop-down. While it is open each item ends in an em space, so the longest has room on the right too.
 * The list keeps its width meanwhile, and the items are as before once it is closed (a choice, focus leaving,
 * the next press or key).
 */
function roomInDropDown(s: HTMLSelectElement) {
  const PAD = '\u2003';
  let open = false;
  const restore = () => {
    if (!open) return;
    open = false;
    for (const o of s.options) if (o.text.endsWith(PAD)) o.text = o.text.slice(0, -PAD.length);
    s.style.width = ''; s.style.textOverflow = '';
    window.removeEventListener('pointerdown', restore, true);
    window.removeEventListener('keydown', restore, true);
  };
  const widen = () => {
    if (open) return;
    open = true;
    s.style.width = s.getBoundingClientRect().width + 'px'; s.style.textOverflow = 'clip';
    for (const o of s.options) if (!o.disabled) o.text = o.text + PAD;
    window.addEventListener('pointerdown', restore, true);
    window.addEventListener('keydown', restore, true);
  };
  s.addEventListener('pointerdown', e => { if (e.button === 0) { restore(); widen(); } });
  s.addEventListener('keydown', e => {
    if (e.key === 'F4' || e.key === ' ' || e.key === 'Enter' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) widen();
  });
  s.addEventListener('change', restore);
  s.addEventListener('blur', restore);
}

export function segmented<T extends string>(items: { value: T; icon?: string; label?: string; title: string }[], value: T, onChange: (v: T) => void): HTMLElement & { set(v: T): void } {
  const root = el('div', { class: 'seg' }) as any;
  const btns: HTMLButtonElement[] = [];
  for (const it of items) {
    const b = el('button', { class: 'seg-btn' + (it.value === value ? ' on' : ''), title: it.title },
      it.icon ? icon(it.icon, 16) : null, it.label ? el('span', {}, it.label) : null) as HTMLButtonElement;
    b.dataset.v = it.value;
    b.addEventListener('click', () => { root.set(it.value); onChange(it.value); });
    btns.push(b);
    root.append(b);
  }
  root.set = (v: T) => btns.forEach(b => b.classList.toggle('on', b.dataset.v === v));
  return root;
}

export function iconButton(name: string, title: string, onClick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  const b = el('button', { class: 'icon-btn ' + cls, title }, icon(name, 16)) as HTMLButtonElement;
  b.addEventListener('click', onClick);
  return b;
}

export const sep = () => el('div', { class: 'opt-sep' });

/** Small color swatch that opens the color picker. */
export function colorSwatch(color: RGB, title: string, onPick: (c: RGB) => void): HTMLElement {
  const b = el('button', { class: 'opt-swatch', title, style: { background: css(color) } });
  // (the picker opens at the colour picked last, not the one the swatch was made with)
  let cur = color;
  b.addEventListener('click', () => openColorPicker(cur, title, c => { cur = c; b.style.background = css(c); onPick(c); }, b));
  return b;
}
