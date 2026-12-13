import { app } from '../app';
import { windowsDesktop, windowControls, inTauri } from '../io/desktop';
import { recentSupported, recentFiles, openRecent, forgetRecent, type RecentFile } from '../io/recent';
import { el } from '../core/util';
import { t, isMac, keyLabels } from '../i18n';
import { icon } from './icons';
import { buildMark, versionLabel } from '../version';

type Item = string | { sub: string; items: Item[] };

// One obvious path per action: selection commands live in the canvas context menu, layer commands in the
// Layers panel (buttons and right-click menu), the language and the app's options in Edit → Settings. Shortcuts
// keep working.
/** Items of the desktop app on every system (updates come only to it). */
const APP_ONLY = new Set(['checkUpdates']);
/** File → Open Recent: a submenu of the files themselves (io/recent.ts), drawn each time the menu opens. */
const RECENT = 'openRecent';

const MENUS: { key: string; items: Item[] }[] = [
  { key: 'menu.file', items: ['new', 'newFromClipboard', 'open', RECENT, '-', 'place', '-', 'save', 'saveAs', 'export', '-', 'print', '-', 'batch', '-', 'close'] },
  { key: 'menu.edit', items: ['undo', 'redo', '-', 'cut', 'copy', 'copyMerged', 'paste', 'clear', '-', 'settings'] },
  { key: 'menu.image', items: [
    'enhance', 'levels', 'curves', 'hslMixer', 'toning', '-',
    'imageSize', 'canvasSize',
    { sub: 'cmd.rotation', items: ['rot180', 'rotCW', 'rotCCW', 'rotArbitrary', '-', 'flipCanvasH', 'flipCanvasV'] }, 'cropToSel', '-',
    'applyImage', '-',
    'upscale', 'enhanceQuality', 'removeBg', 'selectSubject', '-', 'colorProfile', 'metadata'] },
  // all filters at once, in four groups as people look for them: blur, sharpness & noise, effects, colour (LUT last)
  { key: 'menu.filter', items: [
    'gaussian', 'motionBlur', 'radialBlur', 'surfaceBlur', 'fieldBlur', 'irisBlur', 'tiltShift', '-',
    'unsharp', 'highPass', 'dehaze', 'denoise', 'noise', '-',
    'glow', 'chromatic', 'emboss', 'findEdges', 'pixelate', 'halftone', '-',
    'desaturate', 'sepia', 'invert', 'posterize', 'threshold', 'gradientMap', 'lut',
  ] },
  { key: 'menu.view', items: ['zoomIn', 'zoomOut', 'fit', 'actual', '-', 'compare', '-', 'rulers', 'showGuides', 'layerEdges', 'snap', '-', 'newGuide', 'clearGuides', '-', 'resetLayout'] },
  { key: 'menu.help', items: ['guide', 'shortcuts', '-', 'reportProblem', '-', 'checkUpdates', '-', 'about'] },
];

/**
 * A shortcut as menus show it: «Ctrl+Shift+S», on a Mac «⇧⌘S». (A lone Delete, which keyLabels leaves as it is, is ⌫
 * on a Mac too: see MAC_KEYS.)
 */
export function prettyKey(k: string) {
  return keyLabels(k.replace('Backspace', '⌫').replace('Delete', isMac ? '⌫' : 'Del').replace('Escape', 'Esc'));
}

export class MenuBar {
  private open: HTMLElement | null = null;

  constructor(public el: HTMLElement) {
    document.addEventListener('pointerdown', e => { if (this.open && !this.el.contains(e.target as Node)) this.close(); });
    window.addEventListener('blur', () => this.close());
    window.addEventListener('keydown', e => {
      if (!this.open) return;
      if (e.key === 'Escape') { e.stopPropagation(); this.close(); }
      // a shortcut pressed while a menu is open does its work and the menu goes (a modifier alone is not one yet)
      else if (!['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) this.close();
    }, true);
    this.render();
  }

  close() {
    this.el.querySelectorAll('.menu-drop').forEach(n => n.remove());
    this.el.querySelectorAll('.menu.open').forEach(n => n.classList.remove('open'));
    this.open = null;
  }

  /**
   * The menus, one element for good: made inert under a modal window while the rest of the Windows app's title bar
   * keeps working (dialog.ts), it stays so when the bar is drawn anew meanwhile.
   */
  private readonly menus = el('nav', { class: 'menus' });

  render() {
    this.el.innerHTML = '';
    const logo = el('div', { class: 'brand' }, icon('logo', 18), el('span', {}, 'PhotoPane'));
    // a test build («beta 67») and the dev server («dev») say so beside the name; the whole label in its tooltip
    const mark = buildMark();
    if (mark) logo.append(el('span', { class: 'brand-mark', 'data-tip': versionLabel() }, mark));
    const menus = this.menus;
    menus.replaceChildren();
    for (const m of MENUS) {
      const btn = el('button', { class: 'menu-btn' }, t(m.key));
      const wrap = el('div', { class: 'menu' }, btn);
      btn.addEventListener('pointerdown', e => {
        e.preventDefault();
        if (this.open === wrap) { this.close(); return; }
        this.show(wrap, m.items, m.key === 'menu.filter');
      });
      btn.addEventListener('pointerenter', () => { if (this.open && this.open !== wrap) this.show(wrap, m.items, m.key === 'menu.filter'); });
      menus.append(wrap);
    }
    const gap = el('div', { style: { flex: '1' } });
    this.el.append(logo, menus, gap);
    if (windowsDesktop()) {
      // the Windows app has no system frame: the menu bar is the title bar (drag to move, double click to
      // maximize) with the window buttons at its right
      for (const n of [this.el, logo, gap]) n.setAttribute('data-tauri-drag-region', '');
      this.el.classList.add('titlebar');
      // (modal windows and the busy screen leave it free, styles.css)
      document.documentElement.classList.add('app-titlebar');
      // made once: the bar is drawn again on start right after its first drawing, and each drawing used to make
      // its own set, so two sets showed until the next redraw (appending the same element twice only moves it)
      this.controls ??= windowControls();
      void this.controls.then(c => { if (c) this.el.append(c); });
    }
  }
  private controls: Promise<HTMLElement | null> | null = null;

  /** `noKeys`: the Filters menu lists every filter equally, so no shortcut stands out (they still work). */
  private show(wrap: HTMLElement, items: Item[], noKeys = false) {
    this.close();
    wrap.append(this.buildList(items, noKeys));
    wrap.classList.add('open');
    this.open = wrap;
  }

  private buildList(items: Item[], noKeys = false): HTMLElement {
    const list = el('div', { class: 'menu-drop' });
    // the items this app has (Check for Updates only in the desktop app), and a separator only between two groups:
    // one left alone by a missing item would draw a double line
    const shown: Item[] = [];
    for (const it of items) {
      if (typeof it === 'string' && APP_ONLY.has(it) && !inTauri()) continue;
      // (only where a file can be opened again: the desktop app, browsers that give the files' handles; in Safari
      // and Firefox the list could never fill, and a submenu that is always empty only looks broken)
      if (it === RECENT && !recentSupported()) continue;
      if (it === '-' && (!shown.length || shown[shown.length - 1] === '-')) continue;
      shown.push(it);
    }
    if (shown[shown.length - 1] === '-') shown.pop();
    for (const it of shown) {
      if (it === '-') { list.append(el('div', { class: 'menu-sep' })); continue; }
      if (typeof it === 'object' || it === RECENT) {
        const sub = el('div', { class: 'menu-item has-sub' }, el('span', { class: 'mi-check' }), el('span', { class: 'mi-label' }, t(typeof it === 'object' ? it.sub : 'cmd.' + it)), icon('chevronRight', 14));
        const child = typeof it === 'object' ? this.buildList(it.items) : this.recentList();
        child.classList.add('sub');
        sub.append(child);
        list.append(sub);
        continue;
      }
      list.append(this.commandRow(it, noKeys));
    }
    return list;
  }

  private commandRow(it: string, noKeys = false): HTMLElement {
    const c = app.commands.get(it);
    const enabled = !!c && (!c.enabled || c.enabled()) && !app.commandLocked(it);
    const checked = !!c?.checked?.();
    const row = el('div', { class: 'menu-item' + (enabled ? '' : ' disabled') },
      el('span', { class: 'mi-check' }, checked ? icon('check', 13) : ''),
      el('span', { class: 'mi-label' }, t(c?.label || 'cmd.' + it)),
      el('span', { class: 'mi-key' }, c?.keys?.[0] && !noKeys ? prettyKey(c.keys[0]) : ''));
    if (!c) row.title = t('app.soon');
    row.addEventListener('click', e => {
      e.stopPropagation();
      if (!enabled) return;
      this.close();
      app.run(it);
    });
    return row;
  }

  /**
   * The recent files, newest first (the folder in the tooltip where it is known), each with an × that takes it out
   * of the list (the menu stays open), and Clear Recent after them.
   */
  private recentList(): HTMLElement {
    const list = el('div', { class: 'menu-drop recent-menu' });
    // a double click counts once: its second click would land on the row that moved up under the pointer after a
    // removal (another file's ×, or Clear Recent after the last one)
    list.addEventListener('click', e => { if (e.detail > 1) e.stopPropagation(); }, true);
    const fill = () => {
      const files = recentFiles();
      list.replaceChildren();
      if (!files.length) {
        list.append(el('div', { class: 'menu-item disabled' }, el('span', { class: 'mi-check' }), el('span', { class: 'mi-label' }, t('recent.none'))));
        return;
      }
      // (as File → Open: not while a correction window is open)
      const enabled = !app.commandLocked('open');
      for (const f of files) list.append(this.recentRow(f, enabled, fill));
      list.append(el('div', { class: 'menu-sep' }), this.commandRow('clearRecent'));
    };
    fill();
    return list;
  }

  private recentRow(f: RecentFile, enabled: boolean, refill: () => void): HTMLElement {
    const del = el('button', { class: 'icon-btn recent-del', type: 'button', title: t('recent.remove') }, icon('x', 12));
    const label = el('span', { class: 'mi-label' }, f.name);
    const row = el('div', { class: 'menu-item recent-item' + (enabled ? '' : ' disabled') }, el('span', { class: 'mi-check' }), label, del);
    // the tooltip beside the row, not over the next one: the path, or (a browser knows no folders) the name when it
    // is cut short (set as the pointer comes, before the tooltip looks for it)
    row.dataset.tipPos = 'right';
    if (f.path) row.title = f.path;
    else row.addEventListener('pointerover', () => { if (label.scrollWidth > label.clientWidth) row.dataset.tip = f.name; });
    row.addEventListener('click', e => {
      e.stopPropagation();
      if (!enabled) return;
      this.close();
      void openRecent(f);
    });
    del.addEventListener('click', e => {
      e.stopPropagation();
      void forgetRecent(f);
      refill();
    });
    return row;
  }
}
