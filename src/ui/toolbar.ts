import { app } from '../app';
import { el } from '../core/util';
import { css } from '../core/color';
import { t } from '../i18n';
import { icon } from './icons';
import { openColorPicker } from './colorpicker';
import { showContextMenu, showPopup, closeContextMenu, CtxItem } from './contextmenu';
import { parseHiddenTools, toolbarItems, ALWAYS_SHOWN, TOOL_GUIDE } from './hiddentools';

export class Toolbar {
  private list: HTMLElement;
  private colors: HTMLElement;
  private buttons = new Map<string, HTMLButtonElement>();
  /** «•••» at the end of the tools, there while some are hidden: it lists them. */
  private more: HTMLButtonElement;
  /** A hidden tool that is on: its own button, lit, right after «•••» (there only while it is on). */
  private temp: HTMLButtonElement;
  /** The hidden tools the list was built for: Reset All Settings changes the settings under it. */
  private builtFor = '';

  constructor(public el: HTMLElement) {
    this.list = el.appendChild(document.createElement('div'));
    this.list.className = 'tools';
    this.colors = el.appendChild(document.createElement('div'));
    this.colors.className = 'colors';
    this.more = this.buildMore();
    this.temp = this.buildTemp();
    this.build();
    this.buildColors();
    // laid out at once, before the frame is drawn (put off to the next frame, the desktop app opening maximized
    // showed one frame with all tools in a row across the top). The area around is watched, whose size does not
    // follow the toolbar's width, so that the new width does not set it off again.
    new ResizeObserver(() => this.layout()).observe(el.parentElement ?? el);
  }

  /**
   * One column when there is room, otherwise as many as it takes, filled row by row: in two columns the tools go in
   * pairs side by side (Move and Marquee, Lasso and Magic Wand…; the order is that of tools/index.ts).
   */
  private layout() {
    const avail = this.el.clientHeight - this.colors.offsetHeight - 20;
    // (the buttons shown: the hidden tools' are not in the list, «•••» is, and the button of a hidden one that is on)
    const n = this.list.querySelectorAll('.tool-btn').length;
    const rows = Math.max(1, Math.floor((avail + 2) / 32));
    const cols = Math.ceil(n / rows);
    const colsCss = `repeat(${cols}, 30px)`, wCss = cols * 30 + (cols - 1) * 3 + 'px';
    if (this.list.style.gridTemplateColumns !== colsCss) this.list.style.gridTemplateColumns = colsCss;
    if (this.list.style.width !== wCss) this.list.style.width = wCss;
  }

  /** The tools hidden from the toolbar, in its order (as remembered in the settings). */
  hiddenTools(): string[] {
    const hidden = parseHiddenTools(app.settings.hiddenTools, app.tools.map(tl => tl.id));
    return app.tools.map(tl => tl.id).filter(id => hidden.includes(id));
  }

  /** Hide a tool from the toolbar or show it again; remembered. A hidden tool still works by its key. */
  setHidden(id: string, hide: boolean) {
    const hidden = this.hiddenTools().filter(x => x !== id);
    if (hide && id !== ALWAYS_SHOWN) hidden.push(id);
    this.store(hidden);
  }

  showAll() { this.store([]); }

  private store(hidden: string[]) {
    if (hidden.length) app.settings.hiddenTools = hidden; else delete app.settings.hiddenTools;
    app.saveSettings();
    this.build();
    this.render();
    this.layout();
  }

  private build() {
    const hidden = this.hiddenTools();
    this.builtFor = hidden.join(',');
    if (!this.buttons.size) {
      for (const tl of app.tools) {
        const b = el('button', { class: 'tool-btn' + (tl.implemented ? '' : ' soon') }, icon(tl.iconName, 19)) as HTMLButtonElement;
        b.dataset.icon = tl.iconName;
        b.addEventListener('click', () => app.setTool(tl.id));
        b.addEventListener('contextmenu', e => { e.preventDefault(); this.toolMenu(tl.id, e.clientX, e.clientY); });
        this.buttons.set(tl.id, b);
      }
    }
    // (the separators are there for the groups, kept even where they are not drawn)
    const items = toolbarItems(app.tools.map(tl => tl.id), hidden).map(id => (id === '-' ? el('div', { class: 'tool-sep' }) : this.buttons.get(id)!));
    if (hidden.length) items.push(this.more);
    this.list.replaceChildren(...items);
  }

  /** A right click on a tool's button: Hide from Toolbar, Show Help (and Show All Tools, when some are hidden). */
  private toolMenu(id: string, x: number, y: number) {
    const items: CtxItem[] = [
      id === ALWAYS_SHOWN ? { label: t('tools.hideMove'), run: () => {}, disabled: true } : { label: t('tools.hide'), run: () => this.setHidden(id, true) },
      this.helpItem(id),
    ];
    if (this.hiddenTools().length) items.push('-', { label: t('tools.showAll'), run: () => this.showAll() });
    showContextMenu(x, y, items);
  }

  /** Show Help: Learn, at the tool's description. */
  private helpItem(id: string): CtxItem {
    return { label: t('tools.help'), run: () => { void import('./guide').then(m => m.openGuide(TOOL_GUIDE[id])); } };
  }

  /** Return to Toolbar: a hidden tool shown on the toolbar again (it is not chosen by it). */
  private returnItem(id: string): CtxItem {
    return { label: t('tools.return'), run: () => this.setHidden(id, false) };
  }

  /** The button of a hidden tool that is on: a click on it as on any tool's button; a right click returns it. */
  private buildTemp() {
    const b = el('button', { class: 'tool-btn tool-temp on' }) as HTMLButtonElement;
    b.dataset.tipPos = 'right';
    b.addEventListener('click', () => { if (b.dataset.tool) app.setTool(b.dataset.tool); });
    b.addEventListener('contextmenu', e => {
      e.preventDefault();
      const id = b.dataset.tool;
      if (id) showContextMenu(e.clientX, e.clientY, [this.returnItem(id), this.helpItem(id)]);
    });
    return b;
  }

  private buildMore() {
    const b = el('button', { class: 'tool-btn tool-more', 'aria-haspopup': 'menu' }, icon('more', 19)) as HTMLButtonElement;
    b.dataset.icon = 'more';
    b.dataset.tipPos = 'right';
    // (a second click closes the list: the mouse's is taken by the popup itself, Enter or Space on the button come here)
    b.addEventListener('click', () => { if (document.querySelector('.hidden-tools')) closeContextMenu(); else this.openHidden(); });
    b.addEventListener('contextmenu', e => { e.preventDefault(); showContextMenu(e.clientX, e.clientY, [{ label: t('tools.showAll'), run: () => this.showAll() }]); });
    return b;
  }

  /**
   * The list of the hidden tools, beside «•••»: a click on one chooses it (it stays hidden), its eye returns it
   * to the toolbar, a right click on it has Return to Toolbar and Show Help (as the button of a hidden tool that is
   * on), and Show All Tools at the end shows them all.
   */
  private openHidden() {
    const hidden = this.hiddenTools();
    if (!hidden.length) return;
    const pop = el('div', { class: 'menu-drop ctx-menu hidden-tools', role: 'menu', 'aria-label': t('tools.hidden') });
    const unhide = (id: string) => { this.setHidden(id, false); closeContextMenu(); if (this.hiddenTools().length) this.openHidden(); };
    for (const id of hidden) {
      const tl = app.tools.find(x => x.id === id)!;
      const name = t(tl.nameKey), on = tl === app.tool;
      const show = el('button', { class: 'ht-show', type: 'button', 'aria-label': `${t('tools.return')}: ${name}` }, icon('eye', 15));
      show.dataset.tip = t('tools.return');
      show.addEventListener('click', e => { e.stopPropagation(); unhide(id); });
      const row = el('div', { class: 'menu-item ht-item' + (on ? ' on' : '') + (tl.implemented ? '' : ' soon'), role: 'menuitemradio', 'aria-checked': String(on), 'data-tool': id },
        el('span', { class: 'mi-check' }, on ? '✓' : ''), icon(tl.iconName, 17), el('span', { class: 'mi-label' }, name), el('span', { class: 'mi-key' }, tl.key ?? ''), show);
      row.addEventListener('click', () => { closeContextMenu(); app.setTool(id); });
      row.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, [this.returnItem(id), this.helpItem(id), '-', { label: t('tools.showAll'), run: () => this.showAll() }]);
      });
      pop.append(row);
    }
    const all = el('div', { class: 'menu-item ht-all', role: 'menuitem' }, el('span', { class: 'mi-check' }), el('span', { class: 'mi-label' }, t('tools.showAll')));
    all.addEventListener('click', () => { closeContextMenu(); this.showAll(); });
    pop.append(el('div', { class: 'menu-sep' }), all);
    const r = this.more.getBoundingClientRect();
    // (a list of items: Enter and the arrow keys stay with it, rather than reach the tool behind it)
    showPopup(pop, r.right + 6, r.top, this.more, true);
    // beside the button, its top level with the button's, or higher where the window has no room below
    pop.style.top = Math.max(4, Math.min(r.top, window.innerHeight - pop.offsetHeight - 4)) + 'px';
  }

  render() {
    if (this.hiddenTools().join(',') !== this.builtFor) { this.build(); this.layout(); }
    for (const tl of app.tools) {
      const b = this.buttons.get(tl.id)!;
      b.classList.toggle('on', tl === app.tool);
      // tools with types (marquee, lasso) show the chosen one at once
      if (b.dataset.icon !== tl.iconName) { b.dataset.icon = tl.iconName; b.replaceChildren(icon(tl.iconName, 19)); }
      b.dataset.tip = t(tl.nameKey) + (tl.key ? ` (${tl.key})` : '') + (tl.implemented ? '' : ` — ${t('app.soon')}`);
      b.dataset.tipPos = 'right';
      b.setAttribute('aria-label', t(tl.nameKey));
    }
    this.more.dataset.tip = t('tools.hidden');
    this.more.setAttribute('aria-label', t('tools.hidden'));
    // a hidden tool that is on: a button of its own right after «•••», as long as it is on (and while a temporary tool,
    // free transform or the like, is used in its place: the toolbar keeps its columns, the canvas does not jump)
    const base = app.baseTool;
    const cur = this.builtFor && this.hiddenTools().includes(base.id) ? base : null;
    const b = this.temp, was = b.isConnected;
    if (cur) {
      const own = this.buttons.get(cur.id)!;
      b.dataset.tool = cur.id;
      // (lit as the other tools' buttons: not while the temporary tool is in hand)
      b.classList.toggle('on', cur === app.tool);
      if (b.dataset.icon !== cur.iconName) { b.dataset.icon = cur.iconName; b.replaceChildren(icon(cur.iconName, 19)); }
      b.dataset.tip = own.dataset.tip!;
      b.setAttribute('aria-label', own.getAttribute('aria-label')!);
      if (b.previousElementSibling !== this.more) this.more.after(b);
    } else {
      delete b.dataset.tool;
      b.remove();
    }
    if (b.isConnected !== was) this.layout();
  }

  private buildColors() {
    const fg = el('button', { class: 'swatch fg' });
    const bg = el('button', { class: 'swatch bg' });
    const swap = el('button', { class: 'mini-btn swap' }, icon('swap', 14));
    const reset = el('button', { class: 'mini-btn reset' }, el('span', { class: 'reset-ico' }, el('i'), el('i')));
    fg.addEventListener('click', () => openColorPicker(app.fg, t('dlg.color.fg'), c => app.setColor('fg', c)));
    bg.addEventListener('click', () => openColorPicker(app.bg, t('dlg.color.bg'), c => app.setColor('bg', c)));
    swap.addEventListener('click', () => app.swapColors());
    reset.addEventListener('click', () => app.resetColors());
    this.colors.append(el('div', { class: 'swatches' }, bg, fg, swap, reset));
  }

  renderColors() {
    const fg = this.colors.querySelector('.swatch.fg') as HTMLElement;
    const bg = this.colors.querySelector('.swatch.bg') as HTMLElement;
    fg.style.background = css(app.fg);
    bg.style.background = css(app.bg);
    fg.dataset.tip = t('colors.fg');
    bg.dataset.tip = t('colors.bg');
    (this.colors.querySelector('.swap') as HTMLElement).dataset.tip = t('colors.swap');
    (this.colors.querySelector('.reset') as HTMLElement).dataset.tip = t('colors.reset');
    for (const n of this.colors.querySelectorAll<HTMLElement>('[data-tip]')) n.dataset.tipPos = 'right';
  }
}
