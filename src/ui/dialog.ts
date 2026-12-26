import { el } from '../core/util';
import { t } from '../i18n';
import { icon } from './icons';
import { evalNumber, numberInput } from './numexpr';

export interface DialogOptions {
  title: string;
  body: HTMLElement;
  /**
   * null: no OK button. With no Cancel and no extra buttons either, the window has no button row at all (an
   * information window: the × closes it, as do Esc and Enter).
   */
  okLabel?: string | null;
  cancelLabel?: string | null;
  width?: number;
  onOk?: () => boolean | void | Promise<boolean | void>;
  /** May return a promise: the window stays open (and blocks the editor) until it settles. */
  onCancel?: () => void | Promise<void>;
  extraButtons?: HTMLElement[];
  /** Non-dimming dialog placed beside the image (adjustments with live preview). */
  side?: boolean;
  /** Side dialog: the command that opened it (the same one cannot be opened twice). */
  sideKey?: string;
  /** Side dialog that combines with other such windows (the adjustment chain). */
  chain?: boolean;
  /** Non-dimming dialog that lets clicks through to the canvas (color picker eyedropper). */
  passthrough?: boolean;
  /** Where the window was dragged is remembered under this name (default: the side key or the title). */
  posKey?: string;
  /**
   * An information window that stays open while you work (Show Metadata): no dimming, clicks go through
   * around it, it blocks no other window or shortcut, and takes Esc / Enter only when it has the focus.
   */
  floating?: boolean;
  /** Keys the window lets its tool have (Delete removes a Field Blur pin); return true when handled. */
  keys?: (e: KeyboardEvent) => boolean;
  /** false: no field takes the focus on opening (the window is mostly buttons, its field is a side option). */
  autoFocus?: boolean;
  /** The field that takes the focus on opening, its text selected (by default the first one). */
  focus?: HTMLInputElement | HTMLTextAreaElement;
}

/* ---------- remembered window positions (kept in this browser / app profile) ---------- */
const POS_STORE = 'pp.dialogPos';
function savedPositions(): Record<string, { x: number; y: number }> {
  try { return JSON.parse(localStorage.getItem(POS_STORE) || '{}'); } catch { return {}; }
}
function rememberPosition(key: string, x: number, y: number) {
  try {
    const all = savedPositions();
    all[key] = { x: Math.round(x), y: Math.round(y) };
    localStorage.setItem(POS_STORE, JSON.stringify(all));
  } catch { /* storage unavailable: positions are just not kept */ }
}
/** View → Reset layout: forget where windows were dragged; open ones go back to their usual place. */
export function resetDialogPositions() {
  try { localStorage.removeItem(POS_STORE); } catch { /* nothing kept */ }
  document.querySelectorAll<HTMLElement>('.dlg-overlay .dlg').forEach(card => {
    card.style.position = ''; card.style.left = ''; card.style.top = ''; card.style.margin = '';
  });
}

/** The Windows app's own title bar (the menu bar, see menubar.ts); null elsewhere. */
const titleBar = () => document.querySelector<HTMLElement>('#app > .titlebar');

/**
 * Put a window at x, y, wholly on screen (the app window may be smaller or on another monitor since then), and below
 * the Windows app's title bar: over it, it would hide the window buttons.
 */
function placeCard(card: HTMLElement, x: number, y: number) {
  // layout size, not the on-screen one (the opening animation scales the window a little)
  const w = card.offsetWidth, h = card.offsetHeight;
  card.style.position = 'fixed';
  card.style.margin = '0';
  card.style.left = Math.max(0, Math.min(x, window.innerWidth - w)) + 'px';
  card.style.top = Math.max(titleBar()?.getBoundingClientRect().bottom ?? 0, Math.min(y, window.innerHeight - h)) + 'px';
}

let openCount = 0;
/** `besides`: more than so many are open (those the caller has open itself). */
export const dialogOpen = (besides = 0) => openCount > besides;
/**
 * Resolves once no window is open and no busy screen is up: what the system asks for meanwhile (a file to open) waits.
 * A side window on top shakes, to say so.
 */
export async function windowsClosed(): Promise<void> {
  if (!dialogOpen()) return;
  nudgeSideDialog();
  await new Promise<void>(res => { const tick = () => (dialogOpen() ? setTimeout(tick, 250) : res()); tick(); });
}
/** Something modal that is not a dialog (a busy overlay): the editor's shortcuts wait as for a dialog. */
export function holdDialog(): () => void {
  openCount++;
  let held = true;
  return () => { if (held) { held = false; openCount--; } };
}

/**
 * Open side windows (Adjust, Levels, filters, Layer Style). They preview on the layer, so while any is open
 * the rest of the editor must not change the document: no tab switching, history jumps, layer changes or
 * painting. Different correction and filter windows can be open together (the adjustment chain); viewing
 * (zoom, pan, the before/after line) stays available.
 */
export interface SideDialog { card: HTMLElement; key?: string; chain: boolean; cancel: () => Promise<void> }
const sides: SideDialog[] = [];
export const sideDialogOpen = () => sides.length > 0;
export const sideDialogs = (): readonly SideDialog[] => sides;
/** Told each time a side window opens or closes (the desktop app says whether quitting has anything to take care of). */
let sidesChanged: (() => void) | null = null;
export function onSideDialogsChange(fn: () => void) { sidesChanged = fn; }

/**
 * Every side window cancelled, as by its Cancel, the top one first: what they show is not confirmed, and some show it
 * in the layer's or the mask's own pixels (a correction, Apply Image on a mask), which a file saved now would keep.
 * Their layers and masks are as before they opened. True when none is left open (one still writing what its OK
 * confirmed stays until that is done).
 */
export async function cancelSideDialogs(): Promise<boolean> {
  for (const d of [...sides].sort((a, b) => stack.indexOf(b.card) - stack.indexOf(a.card))) await d.cancel();
  return !sides.length;
}

/** Dialogs from bottom to top; only the top one takes the keyboard (Esc, Enter). */
const stack: HTMLElement[] = [];
function raise(card: HTMLElement) {
  const i = stack.indexOf(card);
  if (i >= 0) stack.splice(i, 1);
  stack.push(card);
  // (from a window above the busy screen up, the windows over it are above it too)
  let lift = false;
  stack.forEach((c, k) => { lift ||= aboveBusyCards.has(c); (c.parentElement as HTMLElement).style.zIndex = String((lift ? 901 : 300) + k); });
  if (blockers.length) syncInert();
}

/**
 * The floating windows (Learn, Metadata), under every other window (z 290): the one opened, clicked or raised last
 * lies above the others (291).
 */
const floats = new Set<HTMLElement>();
export function raiseFloating(card: HTMLElement) {
  const overlay = card.parentElement as HTMLElement;
  if (!floats.has(overlay)) return;
  for (const o of floats) o.style.zIndex = o === overlay ? '291' : '290';
}

/** Windows opened while the busy screen is up within aboveBusy: they come above it (z 900). */
const aboveBusyCards = new WeakSet<HTMLElement>();
let aboveBusyDepth = 0;
/**
 * Windows opened meanwhile come above the busy screen, if it is up: the questions of a close asked for again while
 * an operation is under way (Save changes?, the save window). Only these: popups drawn on the page (z 700) would be
 * hidden under such a window.
 */
export async function aboveBusy<T>(fn: () => Promise<T>): Promise<T> {
  aboveBusyDepth++;
  try { return await fn(); } finally { aboveBusyDepth--; }
}

/**
 * While a modal window or the busy overlay is up, what lies under it is inert: Tab cannot reach its buttons (Space on
 * Delete Layer behind Image Size deleted the layer) and nothing there can be clicked. Side windows, the colour picker
 * and the floating ones (Learn, Metadata) leave the editor working; a window opened over a modal one (a colour picker
 * from Fill) works too.
 */
const blockers: HTMLElement[] = [];   // overlays of the open modal windows and busy overlays
let inerted: HTMLElement[] = [];
/** A modal window or the busy screen is up: the editor under it takes nothing. */
export const editorBlocked = () => blockers.length > 0;
function syncInert() {
  for (const e of inerted) e.inert = false;
  inerted = [];
  if (!blockers.length) return;
  const z = (e: HTMLElement) => parseInt(getComputedStyle(e).zIndex) || 0;
  const top = Math.max(...blockers.map(z));
  // (the busy screen too, under a window opened above it)
  const under = [...document.querySelectorAll<HTMLElement>('body > .dlg-overlay, body > .busy')].filter(e => z(e) < top);
  for (const e of [...editorParts(), ...under]) { e.inert = true; inerted.push(e); }
}
/**
 * The editor, made inert under a modal window or the busy screen. The Windows app's own title bar is left working
 * (the overlays leave it free too, styles.css): the window can still be moved, minimized, maximized, and closed from
 * under a window (the close request in app.ts); only its menus are blocked.
 */
function editorParts(): HTMLElement[] {
  const app = document.getElementById('app');
  const bar = titleBar();
  if (!app || !bar) return app ? [app] : [];
  const parts = [...app.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e !== bar);
  const menus = bar.querySelector<HTMLElement>('.menus');
  return menus ? [...parts, menus] : parts;
}
function block(overlay: HTMLElement): () => void {
  blockers.push(overlay);
  syncInert();
  return () => {
    const i = blockers.indexOf(overlay);
    if (i >= 0) { blockers.splice(i, 1); syncInert(); }
  };
}

/** What is done when a window closes, however it closes (a colour picker opened from it is cancelled with it). */
const closeHooks = new WeakMap<Element, Set<() => void>>();
/** Run `fn` once the window `card` closes; returns what takes it back. */
export function onDialogClose(card: Element, fn: () => void): () => void {
  const hooks = closeHooks.get(card) ?? new Set<() => void>();
  closeHooks.set(card, hooks);
  hooks.add(fn);
  return () => { hooks.delete(fn); };
}

/** Run `fn` once no window is open: at once, or when the one on top now has closed, and any that opened in its place. */
export function onceNoneOpen(fn: () => void) {
  if (stack.length) onDialogClose(stack[stack.length - 1], () => setTimeout(() => onceNoneOpen(fn), 0)); else fn();
}

/**
 * Briefly shake a side window to show it is already open or has to be finished first: the one opened by
 * `key`, else the topmost. Returns false if there is none, or if another window or the busy screen is above the side
 * windows (raised over a modal window, the side window took its keys, Esc closing it instead of the window on top).
 */
export function nudgeSideDialog(key?: string): boolean {
  const top = stack[stack.length - 1];
  if (blockers.length || (top && !sides.some(s => s.card === top))) return false;
  const d = (key && sides.find(x => x.key === key)) || [...sides].sort((a, b) => stack.indexOf(b.card) - stack.indexOf(a.card))[0];
  if (!d) return false;
  const c = d.card;
  raise(c);
  c.classList.remove('nudge');
  void c.offsetWidth;
  c.classList.add('nudge');
  return true;
}

/** Parts of the window that change the document; the navigator panel only moves the view. */
const LOCKED_WHILE_SIDE = '.tabs, .toolbar, .optionsbar, .panel.layers, .panel.hist';
function sideGuard(e: Event) {
  const target = e.target as Element | null;
  if (!sides.length || !target?.closest?.(LOCKED_WHILE_SIDE) || target.closest('.side-opts')) return;
  e.preventDefault(); e.stopPropagation();
  if (e.type === 'pointerdown') nudgeSideDialog();
}
const GUARDED = ['pointerdown', 'click', 'dblclick', 'contextmenu'];

export function openDialog(o: DialogOptions): { close: () => void; root: HTMLElement } {
  if (!o.floating) openCount++;
  const ok = o.okLabel === null ? null : el('button', { class: 'btn primary' }, o.okLabel || t('dlg.ok'));
  const cancel = o.cancelLabel === null ? null : el('button', { class: 'btn' }, o.cancelLabel || t('dlg.cancel'));
  const closeX = el('button', { class: 'icon-btn dlg-x' }, icon('x', 16));
  const header = el('div', { class: 'dlg-head' }, el('div', { class: 'dlg-title' }, o.title), closeX);
  const foot = ok || cancel || o.extraButtons?.length
    ? el('div', { class: 'dlg-foot' }, ...(o.extraButtons || []), el('div', { style: { flex: '1' } }), cancel, ok) : null;
  // (wider with a larger text size, styles.css --text-k; never wider than the page)
  const card = el('div', { class: 'dlg' + (foot ? '' : ' no-foot'), style: { width: `calc(${o.width || 420}px * var(--text-k, 1))` } },
    header,
    el('div', { class: 'dlg-body' }, o.body),
    foot);
  const overlay = el('div', { class: 'dlg-overlay' + (o.side ? ' side' : '') + (o.passthrough || o.floating ? ' pass' : '') }, card);
  // under the correction windows and other dialogs, outside their keyboard order
  if (o.floating) {
    floats.add(overlay);
    card.addEventListener('pointerdown', () => raiseFloating(card), true);
  }
  if (o.side) {
    // next to the side windows already open, towards the left
    const offset = sides.reduce((x, d) => x + d.card.offsetWidth + 12, 0);
    if (offset) overlay.style.paddingRight = `calc(var(--panels-w, var(--panels-w-def)) + ${16 + offset}px)`;
    if (!sides.length) for (const type of GUARDED) window.addEventListener(type, sideGuard, { capture: true });
    sides.push({ card, key: o.sideKey, chain: !!o.chain, cancel: () => doCancel() });
    card.addEventListener('pointerdown', () => raise(card), true);
    sidesChanged?.();
  }
  // the button that opened it (OK of the window below) keeps no focus behind it: Enter pressed it again there
  // instead of answering this window (Chrome and the Windows app focus a clicked button)
  if (!o.floating) { const a = document.activeElement as HTMLElement | null; if (a && a !== document.body && !card.contains(a)) a.blur?.(); }
  document.body.append(overlay);
  // the place the user last dragged this window to
  const posKey = o.posKey ?? o.sideKey ?? o.title;
  const saved = savedPositions()[posKey];
  if (saved) placeCard(card, saved.x, saved.y);
  if (!o.floating && aboveBusyDepth && document.querySelector('body > .busy')) aboveBusyCards.add(card);
  if (!o.floating) raise(card); else raiseFloating(card);
  const unblock = o.side || o.floating || o.passthrough ? null : block(overlay);
  // (a floating window opened while a modal one is up lies under it, out of reach as well)
  if (o.floating && blockers.length) syncInert();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (!o.floating) openCount--;
    floats.delete(overlay);
    const si = sides.findIndex(d => d.card === card);
    if (si >= 0) {
      sides.splice(si, 1);
      if (!sides.length) for (const type of GUARDED) window.removeEventListener(type, sideGuard, { capture: true });
      sidesChanged?.();
    }
    const ki = stack.indexOf(card);
    if (ki >= 0) stack.splice(ki, 1);
    overlay.classList.add('closing');
    setTimeout(() => overlay.remove(), 120);
    window.removeEventListener('keydown', onKey, true);
    unblock?.();
    const hooks = closeHooks.get(card);
    closeHooks.delete(card);
    hooks?.forEach(fn => fn());
  };
  // OK or Cancel still working (a filter being written into the layer): further clicks and keys wait
  let pending = false;
  const settleWith = async (fn: () => unknown) => {
    if (pending || closed) return undefined;
    pending = true;
    try { return await fn(); } finally { pending = false; }
  };
  const doCancel = async () => {
    if (pending || closed) return;
    await settleWith(() => o.onCancel?.());
    close();
  };
  const doOk = async () => {
    if (pending || closed) return;
    const r = await settleWith(() => o.onOk?.());
    if (r !== false) close();
  };
  const onKey = (e: KeyboardEvent) => {
    // (a floating window's text clicked, to scroll it or select words, has the focus, so that a text being edited does not
    // take it; its keys are the editor's all the same, where the browser has no use for them)
    if (o.floating) { const a = document.activeElement as HTMLElement; if (!card.contains(a) || a.tabIndex < 0) return; }
    else if (stack[stack.length - 1] !== card) return;   // another dialog is on top
    if (document.body.dataset.popup) return;          // a popup menu of the dialog handles its own keys
    const inField = (e.target as HTMLElement)?.matches?.('input, select, textarea');
    if (o.keys && !inField && o.keys(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    // typing in a field outside the window (the zoom value in the navigator or status bar) is that field's own
    const tgt = e.target as HTMLElement | null;
    if (tgt && tgt !== document.body && !card.contains(tgt) && tgt.matches?.('input, select, textarea, [contenteditable]')) return;
    // (Enter or Escape that ends a word composed in a field, as Chinese is typed, is that word's: it was an OK, to a paid
    // service too. WebKit ends the word first, and only its key code, 229, tells)
    if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
    // stopImmediatePropagation: the window below, now on top, must not take the same key and close too
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); void doCancel(); }
    // (an Enter held down from before the window opened, repeating, is not an OK: a crop applied with Enter
    // would accept the download or the cloud charge it asks about)
    else if (e.key === 'Enter' && e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); }
    // (Enter in a search field searches, on a link opens it: it is not the window's OK; in a field of several lines it
    // begins the next one, and Ctrl+Enter is the OK, as it ends the typing of a text on the canvas)
    else if (e.key === 'Enter' && (!(e.target instanceof HTMLTextAreaElement) || e.ctrlKey || e.metaKey) && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLAnchorElement) && !(e.target as HTMLElement)?.matches?.('input[type=search]')) {
      e.preventDefault(); e.stopImmediatePropagation();
      (document.activeElement as HTMLElement)?.blur?.();
      // (pressed while OK is off, it agrees to nothing that is chosen in the moment before it is taken: a paid service)
      const off = ok?.disabled;
      setTimeout(() => { if (!off || ok!.disabled) void doOk(); }, 0);
    }
    // (↑ ↓ in a field are its own: they step a number field's value)
    else if (!(inField && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))) e.stopPropagation();
  };
  window.addEventListener('keydown', onKey, true);
  ok?.addEventListener('click', doOk);
  cancel?.addEventListener('click', doCancel);
  closeX.addEventListener('click', doCancel);

  // draggable by header
  header.addEventListener('pointerdown', e => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = card.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    card.style.position = 'fixed';
    card.style.margin = '0';
    const move = (ev: PointerEvent) => { card.style.left = ev.clientX - dx + 'px'; card.style.top = ev.clientY - dy + 'px'; };
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      // kept on screen, and stored as the same style position it is restored with
      placeCard(card, parseFloat(card.style.left) || 0, parseFloat(card.style.top) || 0);
      rememberPosition(posKey, parseFloat(card.style.left) || 0, parseFloat(card.style.top) || 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  // (not when a field of the window has the focus by then: clicked into at once, or late on a busy machine; taking it
  // away would send the typing to another field and scroll the window back to it. Nor once the window is closed: Esc
  // pressed at once left the focus in the window going away, not where its closing had put it)
  if (o.autoFocus !== false) setTimeout(() => {
    if (closed || card.contains(document.activeElement)) return;
    (o.focus ?? card.querySelector('input:not([type=checkbox]):not([type=range])') as HTMLInputElement | null)?.select?.();
  }, 30);
  return { close, root: card };
}

/**
 * A document with unsaved changes is about to close: Save (the default, on Enter: closing with
 * Enter keeps the work), Don't Save, or Cancel.
 */
export function askSaveChanges(name: string): Promise<'save' | 'discard' | 'cancel'> {
  return new Promise(res => {
    const discard = el('button', { class: 'btn' }, t('app.dontSave'));
    const dlg = openDialog({
      title: 'PhotoPane', body: el('p', { class: 'dlg-text' }, t('app.saveBeforeClose', name)), okLabel: t('cmd.save'), width: 420,
      extraButtons: [discard], onOk: () => res('save'), onCancel: () => res('cancel'),
    });
    discard.addEventListener('click', () => { res('discard'); dlg.close(); });
  });
}

export function confirmDialog(text: string, okLabel?: string): Promise<boolean> {
  return new Promise(res => {
    openDialog({ title: 'PhotoPane', body: el('p', { class: 'dlg-text' }, text), okLabel, width: 380, onOk: () => res(true), onCancel: () => res(false) });
  });
}

/** Ask for a short text (a name); null when cancelled or empty. */
export function promptText(title: string, label: string, value: string, okLabel?: string): Promise<string | null> {
  return new Promise(res => {
    const input = el('input', { class: 'text-input', type: 'text', value, maxlength: 60 }) as HTMLInputElement;
    const body = el('div', { class: 'form-row' }, el('label', {}, label), input);
    openDialog({
      title, body, width: 380, okLabel,
      onOk: () => { const v = input.value.trim(); res(v || null); },
      onCancel: () => res(null),
    });
  });
}

export function promptNumber(title: string, label: string, value: number, min: number, max: number, unit = ''): Promise<number | null> {
  return new Promise(res => {
    const input = numberInput(el('input', { class: 'text-input', value }) as HTMLInputElement, min, max);
    const body = el('div', { class: 'form-row' }, el('label', {}, label), input, unit ? el('span', { class: 'muted' }, unit) : null);
    openDialog({
      title, body, width: 340,
      onOk: () => { const v = evalNumber(input.value); res(v === null ? null : Math.max(min, Math.min(max, v))); },
      onCancel: () => res(null),
    });
  });
}

/* ---------- toasts ---------- */
let toastHost: HTMLElement | null = null;
/**
 * `ms` 0: it stays until its × is clicked, for what must not be missed by someone who has looked away (a screen reader reads
 * it out); said again, it is still there once. It holds nothing up: clicks go through all of it but the ×, as through any
 * toast, and the × leaves the keyboard to what has it (a text being typed).
 */
export function toast(text: string, kind: 'info' | 'error' = 'info', ms = 2600) {
  if (!toastHost) { toastHost = el('div', { class: 'toasts' }); document.body.append(toastHost); }
  const tEl = el('div', { class: 'toast ' + kind }, text);
  const go = () => { tEl.classList.add('out'); setTimeout(() => tEl.remove(), 250); };
  if (ms) setTimeout(go, ms);
  else {
    for (const e of toastHost.querySelectorAll('.stays')) if (e.textContent === text) e.remove();
    const x = el('button', { class: 'icon-btn', title: t('cmd.close') }, icon('x', 14));
    x.addEventListener('mousedown', e => e.preventDefault());
    x.addEventListener('click', go);
    tEl.classList.add('stays');
    tEl.setAttribute('role', 'alert');
    tEl.append(x);
  }
  toastHost.append(tEl);
}

/* ---------------- busy overlay with progress and cancel ---------------- */
/** `after`: the card shows only after so many ms (the editor takes nothing from the start); a quick operation shows none. */
export function busy(text: string, onCancel?: () => void, o: { after?: number } = {}) {
  const label = el('div', { class: 'busy-text' }, text);
  // a second line under the status (what a cloud operation costs), empty and hidden until set
  const sub = el('div', { class: 'busy-note muted sm' });
  sub.style.display = 'none';
  const bar = el('div', { class: 'busy-bar' }, el('div', { class: 'busy-fill' }));
  const cancel = onCancel ? el('button', { class: 'btn sm' }, t('dlg.cancel')) : null;
  cancel?.addEventListener('click', () => onCancel?.());
  const card = el('div', { class: 'busy-card' }, el('div', { class: 'busy-spin' }), label, sub, bar, cancel);
  const root = el('div', { class: 'busy' }, card);
  let shown = 0;
  if (o.after) { card.style.visibility = 'hidden'; shown = window.setTimeout(() => { card.style.visibility = ''; }, o.after); }
  document.body.append(root);
  // shortcuts (Ctrl+N, Ctrl+Z…) wait too: the result is written when it arrives; Tab reaches nothing under it
  const release = holdDialog();
  const unblock = block(root);
  return {
    set(text: string, p?: number) {
      label.textContent = text;
      bar.style.visibility = p === undefined ? 'hidden' : 'visible';
      if (p !== undefined) (bar.firstChild as HTMLElement).style.width = Math.round(p * 100) + '%';
    },
    note(text: string) { sub.textContent = text; sub.style.display = text ? '' : 'none'; },
    close() { clearTimeout(shown); root.remove(); release(); unblock(); },
  };
}

const closeAsked = new WeakSet<HTMLElement>();
/**
 * The window is asked to close while the busy screen is up. The first time for that screen, its card shakes and the
 * answer is true: the close waits (a slip from Minimize must not drop a batch, a paid cloud request, an update).
 * Asked again, false: it closes as usual, so an operation that hangs cannot keep the app open.
 */
export function busyHoldsClose(): boolean {
  const root = [...document.querySelectorAll<HTMLElement>('body > .busy')].pop();
  if (!root || closeAsked.has(root)) return false;
  closeAsked.add(root);
  const card = root.querySelector<HTMLElement>('.busy-card')!;
  card.classList.remove('nudge');
  void card.offsetWidth;
  card.classList.add('nudge');
  return true;
}
