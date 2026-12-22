import { app } from '../app';
import { sizeToPos, posToSize, MAX_BRUSH_SIZE } from './sizecurve';
import { el, clamp } from '../core/util';
import { t } from '../i18n';
import { PEvent } from '../tools/tool';
import { ctx2d, readPixels } from '../core/util';
import { cloudOffered } from '../ai/cloudlist';
import { prettyKey } from './menubar';
import { icon } from './icons';

/**
 * A context menu's item: a command (`key`: a shortcut shown beside it that belongs to another command — Delete for
 * Delete Layer, Edit → Clear's), an action (`dot`: a layer colour label's name, shown as a dot in its colour before the
 * label; `disabled`: shown but not available now), a submenu, or a separator.
 */
export type CtxItem = '-' | { cmd: string; label?: string; key?: string } | { label: string; run: () => void; checked?: boolean; dot?: string; disabled?: boolean } | { label: string; sub: CtxItem[] };

let current: HTMLElement | null = null;
/** The button that opened the popup: clicking it again closes the popup (instead of reopening it). */
let anchor: HTMLElement | null = null;
/** What is open is a list of items (showContextMenu), not a popup with controls of its own: see onKey. */
let itemList = false;

/**
 * Close what is open. It took the keyboard from the tool perhaps (a menu's press, the font menu's search field): the
 * tool may take it back (the text being edited: the next key is typed in it, not a shortcut).
 */
export function closeContextMenu() {
  const was = !!current;
  dismiss();
  if (was) app.tool.keyboardBack();
}
/** (closed for another popup to take its place: the keyboard is that one's) */
function dismiss() {
  current?.remove();
  current = null;
  anchor = null;
  itemList = false;
  delete document.body.dataset.popup;
  document.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', closeContextMenu);
}
function onOutside(e: Event) {
  if (!current || current.contains(e.target as Node)) return;
  const a = anchor;
  closeContextMenu();
  // a press on the button that opened it only closes it: its click must not open it again
  if (a && a.contains(e.target as Node)) {
    const swallow = (ev: Event) => { if (a.contains(ev.target as Node)) { ev.stopPropagation(); ev.preventDefault(); } window.removeEventListener('click', swallow, true); };
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 600);
  }
}
/**
 * Esc closes what is open. A list of items also keeps Enter and the arrow keys to itself: Enter closes it, as Esc
 * does, and the arrows do nothing, rather than reach the tool behind it (Free Transform was applied or its box
 * nudged with its menu still open). Any other key goes on to the editor; a shortcut that runs a command closes it.
 * The key that closed it, held down, keeps its auto-repeats from the editor until it is let go (see holdKey).
 */
function onKey(e: KeyboardEvent) {
  const mine = itemList && (e.key === 'Enter' || e.key.startsWith('Arrow'));
  if (e.key !== 'Escape' && !mine) return;
  e.stopPropagation();
  if (mine) e.preventDefault();
  if (!e.key.startsWith('Arrow')) { closeContextMenu(); holdKey(e.key); }
}

/** Ends the current holdKey, if one is on. */
let unhold: (() => void) | null = null;
/**
 * The key that closed a popup is held down: its auto-repeats, until it is let go, go nowhere. They are stopped before
 * anything else sees them (the text being typed in has the keyboard back by then, and Enter typed line breaks into it,
 * Esc ended its editing; Free Transform was applied or cancelled). A new press of it is the editor's again.
 */
function holdKey(key: string) {
  unhold?.();
  const down = (e: KeyboardEvent) => {
    if (e.key !== key) return;
    if (!e.repeat) { stop(); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const up = (e: KeyboardEvent) => { if (e.key === key) stop(); };
  const stop = () => {
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    window.removeEventListener('blur', stop);
    if (unhold === stop) unhold = null;
  };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  window.addEventListener('blur', stop);
  unhold = stop;
}

function place(node: HTMLElement, x: number, y: number) {
  document.body.append(node);
  const r = node.getBoundingClientRect();
  node.style.left = clamp(x, 4, window.innerWidth - r.width - 4) + 'px';
  node.style.top = (y + r.height > window.innerHeight - 4 ? Math.max(4, y - r.height) : y) + 'px';
  current = node;
  // dialogs leave Esc to an open popup
  document.body.dataset.popup = '1';
  // Esc closes it from the moment it shows (pressed right away on a busy page, it came before a timer and was lost;
  // it is opened from a click or a right click, and a key that made one has passed the window already); a press
  // outside it and the window losing focus close it only from the next moment on, so that what opened it does not
  window.addEventListener('keydown', onKey, true);
  setTimeout(() => {
    if (current !== node) return;
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('blur', closeContextMenu);
  }, 0);
}

/**
 * Show a ready-made popup (a menu-drop element) at x, y; it closes on an outside click, Esc, or a second
 * click on `from`, the button that opened it. `items`: it is a list of items, which keeps Enter and the arrow keys
 * to itself (see onKey), not a popup with controls of its own (a field that needs them).
 */
export function showPopup(node: HTMLElement, x: number, y: number, from?: HTMLElement, items = false) {
  dismiss();
  place(node, x, y);
  anchor = from ?? null;
  itemList = items;
}

export function showContextMenu(x: number, y: number, items: CtxItem[]) {
  const list = menuList(items, 'menu-drop ctx-menu');
  if (!list.children.length) { closeContextMenu(); return; }
  dismiss();
  place(list, x, y);
  itemList = true;
}

function menuList(items: CtxItem[], cls: string): HTMLElement {
  const list = el('div', { class: cls });
  for (const it of items) {
    if (it === '-') { if (list.lastElementChild && !list.lastElementChild.classList.contains('menu-sep')) list.append(el('div', { class: 'menu-sep' })); continue; }
    if ('sub' in it) {
      const child = menuList(it.sub, 'menu-drop sub');
      if (!child.children.length) continue;
      const row = el('div', { class: 'menu-item has-sub' }, el('span', { class: 'mi-check' }), el('span', { class: 'mi-label' }, it.label), icon('chevronRight', 14));
      row.append(child);
      // (to the left of the menu and higher up where the window has no room for it: the Layers panel is at its edge)
      row.addEventListener('mouseenter', () => fitSubmenu(row, child));
      list.append(row);
      continue;
    }
    let label: string, run: () => void, enabled = true, key = '', checked = false, dot: string | undefined;
    if ('cmd' in it) {
      const c = app.commands.get(it.cmd);
      if (!c) continue;
      label = t(it.label || c.label || 'cmd.' + it.cmd);
      enabled = !c.enabled || c.enabled();
      const k = it.key ?? c.keys?.[0];
      key = k ? prettyKey(k) : '';
      run = () => app.run(it.cmd);
    } else { label = it.label; run = it.run; checked = !!it.checked; dot = it.dot; enabled = !it.disabled; }
    const row = el('div', { class: 'menu-item' + (enabled ? '' : ' disabled') },
      el('span', { class: 'mi-check' }, checked ? '✓' : ''),
      dot !== undefined ? el('span', { class: 'lc-dot', 'data-lc': dot }) : null,
      el('span', { class: 'mi-label' }, label), el('span', { class: 'mi-key' }, key));
    row.addEventListener('click', () => { if (!enabled) return; closeContextMenu(); run(); });
    list.append(row);
  }
  while (list.lastElementChild?.classList.contains('menu-sep')) list.lastElementChild.remove();
  return list;
}

/** A submenu just shown: beside its row on the side with room for it, within the window's height. */
function fitSubmenu(row: HTMLElement, sub: HTMLElement) {
  sub.classList.remove('left');
  sub.style.marginTop = '';
  const r = row.getBoundingClientRect(), s = sub.getBoundingClientRect();
  if (s.right > window.innerWidth - 4 && r.left - s.width >= 4) sub.classList.add('left');
  const over = s.bottom - (window.innerHeight - 4);
  if (over > 0) sub.style.marginTop = -Math.min(over, s.top - 4) + 'px';
}

/** Brush size / hardness popover (a right click with a brush tool). */
/** Sliders for every brush-like tool option, in the order the options bar shows them. */
const BRUSH_SLIDERS: { key: string; label: string; min: number; max: number; unit: string }[] = [
  { key: 'size', label: 'opt.size', min: 1, max: MAX_BRUSH_SIZE, unit: 'px' },
  { key: 'hardness', label: 'opt.hardness', min: 0, max: 100, unit: '%' },
  { key: 'opacity', label: 'opt.opacity', min: 1, max: 100, unit: '%' },
  { key: 'flow', label: 'opt.flow', min: 1, max: 100, unit: '%' },
  { key: 'strength', label: 'opt.strength', min: 1, max: 100, unit: '%' },
  { key: 'tolerance', label: 'opt.tolerance', min: 1, max: 100, unit: '%' },
];
const BRUSH_CHECKS: { key: string; label: string }[] = [
  { key: 'pressure', label: 'opt.pressure' }, { key: 'aligned', label: 'opt.aligned' }, { key: 'allLayers', label: 'opt.allLayers' },
];

/**
 * Right click with a brush-like tool: the same settings as the options bar, as sliders that are easy to
 * move on the fly (size and hardness first, then opacity, flow, strength/exposure, range…).
 */
function brushPopover(x: number, y: number) {
  dismiss();
  const tool = app.tool;
  const o = tool.o as any;
  const changed = () => { app.saveSettings(); app.update('options', 'overlay'); };
  const row = (label: string, key: string, min: number, max: number, unit: string) => {
    const val = el('span', { class: 'ctx-val mono' }, `${o[key]} ${unit}`);
    // the size on the same scale as the options bar (ui/sizecurve.ts): 200 px at 80 % of the track
    const lg = key === 'size';
    const toPos = (v: number) => (lg ? Math.round(sizeToPos(v, min, max)) : v);
    const fromPos = (p: number) => (lg ? Math.round(posToSize(p, min, max)) : p);
    const r = el('input', { type: 'range', class: 'range', min: lg ? 0 : min, max: lg ? 1000 : max, value: toPos(o[key]) }) as HTMLInputElement;
    r.addEventListener('input', () => { o[key] = fromPos(+r.value); val.textContent = `${o[key]} ${unit}`; changed(); });
    return el('div', { class: 'ctx-row' }, el('div', { class: 'ctx-row-head' }, el('span', {}, label), val), r);
  };
  const rows: HTMLElement[] = [];
  for (const s of BRUSH_SLIDERS) {
    if (typeof o[s.key] !== 'number') continue;
    const label = s.key === 'strength' && (tool.id === 'dodge' || tool.id === 'burn') ? 'opt.exposure' : s.label;
    rows.push(row(t(label), s.key, s.min, s.max, s.unit));
  }
  // dodge / burn range as a segmented choice
  if ((tool.id === 'dodge' || tool.id === 'burn') && typeof o.range === 'string') {
    const seg = el('div', { class: 'seg ctx-seg' });
    for (const v of ['shadows', 'midtones', 'highlights']) {
      const b = el('button', { class: 'seg-btn' + (o.range === v ? ' on' : '') }, t('opt.' + v));
      b.addEventListener('click', () => { o.range = v; seg.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('on', x === b)); changed(); });
      seg.append(b);
    }
    rows.push(seg);
  }
  for (const c of BRUSH_CHECKS) {
    if (typeof o[c.key] !== 'boolean') continue;
    const cb = el('input', { type: 'checkbox' }) as HTMLInputElement;
    cb.checked = o[c.key];
    cb.addEventListener('change', () => { o[c.key] = cb.checked; changed(); });
    rows.push(el('label', { class: 'ctx-check' }, cb, el('span', {}, t(c.label))));
  }
  const pop = el('div', { class: 'menu-drop ctx-menu ctx-pop' }, ...rows);
  place(pop, x, y);
}

/** Layers with visible pixels under a document point, topmost first. */
function layersAt(px: number, py: number) {
  const d = app.doc!;
  return d.layers.filter(l => !l.isGroup && l.effectiveVisible).reverse().filter(l => {
    const lx = Math.floor(px - l.x), ly = Math.floor(py - l.y);
    if (lx < 0 || ly < 0 || lx >= l.canvas.width || ly >= l.canvas.height) return false;
    return readPixels(l.canvas, lx, ly, 1, 1).data[3] > 0;
  });
}

const SELECT_TOOLS = ['marquee', 'lasso', 'wand'];

export function selectionMenu(): CtxItem[] {
  return [
    { cmd: 'deselect', label: 'ctx.deselect' },
    { cmd: 'inverse', label: 'ctx.inverse' },
    { cmd: 'selectSubject', label: 'ctx.selectSubject' },
    '-',
    { cmd: 'feather' }, { cmd: 'expand' }, { cmd: 'contract' }, { cmd: 'smooth' },
    '-',
    { cmd: 'layerViaCopy', label: 'ctx.layerViaCopy' },
    { cmd: 'layerViaCut', label: 'ctx.layerViaCut' },
    { cmd: 'newLayer' },
    '-',
    { cmd: 'freeTransform' },
    { cmd: 'transformSel' },
    '-',
    { cmd: 'fillDialog' },
    ...(cloudOffered().length ? [{ cmd: 'genFill' }] : []),
    { cmd: 'strokeSel' },
  ];
}

/** Right click in the canvas: context menu depending on the tool. */
export function openCanvasContextMenu(e: MouseEvent, pe: PEvent) {
  const d = app.doc;
  if (!d) return;
  // a tool in the middle of its work has its own menu or none (Free Transform's: flips and its modes)
  const own = app.tool.contextMenu();
  if (own) { showContextMenu(e.clientX, e.clientY, own); return; }
  if (app.tool.busy()) return;
  const id = app.tool.id;
  if (app.tool.brushSize() > 0) { brushPopover(e.clientX, e.clientY); return; }
  if (id === 'move') {
    const ls = layersAt(pe.x, pe.y);
    const items: CtxItem[] = ls.map(l => ({ label: l.name, checked: l.id === d.activeId, run: () => { if (l.id !== d.activeId) { d.setActive(l); d.editMask = false; } app.layersPanel.clearMulti(); d.history.selectionChanged(); app.update('layers', 'options'); } }));
    if (d.selection) items.push('-', ...selectionMenu());
    else items.push(...(items.length ? ['-' as const] : []), { cmd: 'freeTransform' });
    showContextMenu(e.clientX, e.clientY, items);
    return;
  }
  if (d.selection) { showContextMenu(e.clientX, e.clientY, selectionMenu()); return; }
  if (SELECT_TOOLS.includes(id)) {
    showContextMenu(e.clientX, e.clientY, [
      { cmd: 'selectAll', label: 'ctx.selectAll' }, { cmd: 'reselect' }, { cmd: 'selectSubject' }, { cmd: 'selectLayerPixels', label: 'ctx.selectPixels' },
      '-', { cmd: 'newLayer' }, { cmd: 'freeTransform' },
    ]);
  }
}
