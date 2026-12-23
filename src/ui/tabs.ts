import { app } from '../app';
import type { Doc } from '../core/document';
import { el } from '../core/util';
import { t, isMac } from '../i18n';
import { dialogOpen, toast } from './dialog';
import { icon } from './icons';
import { showContextMenu, type CtxItem } from './contextmenu';
import { waitsForPress } from './viewport';
import { dropPanelLayers, type TabDrop } from '../tools/layerdrag';
import { inTauri, docPath, fileManager, revealFile, copyText, REVEAL_GONE } from '../io/desktop';
import { ownExtension } from '../io/saverules';

/** A tab: a document's, or null for the empty tab ("+"). */
type TabItem = Doc | null;

/** The zoom a document's tab shows, as the status bar does (image pixels per screen pixel). */
const zoomLabel = (d: Doc) => Math.round(d.zoom * app.viewport.dpr * 100) + '%';

/**
 * What a document's tab is called: its name (cut short where it does not fit), the extension of its file, which says
 * whether Ctrl+S saves a PSD or a picture (none where the format is still to be chosen, see ownExtension), and a mark of
 * unsaved changes, both always in view. (The extension is drawn by the style, from the attribute: the text of the
 * element stays the document's own name and its mark.)
 */
function tabName(d: TabItem): HTMLElement {
  const ext = d ? ownExtension(d) : '';
  return el('span', { class: 'tab-name' }, el('span', { class: 'tab-base' }, d ? d.name : t('tabs.newTab')),
    !!ext && el('span', { class: 'tab-ext', 'data-ext': ext }), !!d?.dirty && el('span', { class: 'tab-dirty' }, ' •'));
}

/** A press on a tab turns into a drag after the pointer moves this far (a click, the ×, stay clicks). */
const DRAG_START = 5;
/** Dragged near an end of a bar that scrolls, the tabs scroll: this close to the end, at most this fast (px a frame). */
const EDGE = 32, EDGE_SPEED = 16;

/**
 * The tab bar: a tab for each document (and the empty tab), in the order of app.tabOrder(). A press shows the tab;
 * dragged along the bar, it follows the pointer and the others make room, the documents taking the new order.
 * "+" after the tabs (in view when they overflow and scroll) opens the empty tab with the start screen.
 * A right click on a tab opens its menu (closing, a copy in a tab of its own; in the desktop app, where its file is).
 * Layers dragged onto the bar are copied out of their document: see dropAt and tools/layerdrag.ts.
 */
export class Tabs {
  /** the tabs, scrolled sideways when they do not fit */
  private list = el('div', { class: 'tabs-list' });
  private add = el('button', { class: 'tab-add' }, icon('plus', 14));
  private els = new Map<TabItem, HTMLElement>();
  /** the tab shown at the last render (scrolled into view when another one is shown) */
  private shown: TabItem | undefined;
  /** said after "+" while layers are dragged over the bar where they make a new document */
  private hint = el('span', { class: 'tabs-drop-hint' });
  /** what layers dragged over the bar would go to: the document of the tab they are over, or a new one (layerdrag.ts) */
  private dropTo: TabDrop | null = null;
  private dropMany = false;
  /** a press on a tab: `on` once it is a drag; `grab` is where the tab was taken, from its left edge */
  private drag: { item: TabItem; id: number; x0: number; x: number; grab: number; on: boolean; raf: number } | null = null;

  constructor(public el: HTMLElement) {
    // (blurred: kept focused, Enter pressed later opened it again)
    this.add.addEventListener('click', () => { this.add.blur(); app.openNewTab(); });
    el.append(this.list, this.add, this.hint);
    // rows dragged out of the Layers panel (the browser's own drag and drop) over the bar, and let go on it
    const over = (e: DragEvent) => {
      const at = this.layersOver(e);
      const ls = at ? app.layersPanel.draggedLayers() : [];
      this.markDrop(at, ls.length > 1 || ls.some(l => l.isGroup));
      if (!at) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    };
    // (marked from the moment the row comes over the bar, not only once it moves on there)
    el.addEventListener('dragenter', over);
    el.addEventListener('dragover', over);
    el.addEventListener('dragleave', e => { if (!el.contains(e.relatedTarget as Node | null)) this.markDrop(null); });
    el.addEventListener('drop', e => {
      const at = this.layersOver(e);
      this.markDrop(null);
      if (!at) return;
      e.preventDefault();
      dropPanelLayers(at);
    });
    // a mouse wheel turned over tabs that do not fit scrolls them sideways (a sideways scroll stays the browser's)
    this.list.addEventListener('wheel', e => {
      const L = this.list;
      if (L.scrollWidth <= L.clientWidth || e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      L.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    }, { passive: false });
  }

  private redraw = () => app.update('tabs');

  render() {
    // (a cross pressed stays till it is let go: a number typed in a field is taken as the field is left by that very press,
    // which marks the document as changed, and the click was lost with the cross it was on)
    if (waitsForPress(this.list.querySelectorAll('.tab-x'), this.redraw)) return;
    this.el.style.display = app.docs.length ? '' : 'none';
    this.add.dataset.tip = t('tabs.newTab');
    this.hint.textContent = t(this.dropMany ? 'tabs.dropNewMany' : 'tabs.dropNew');
    const dragging = !!this.drag?.on;
    // (a list built anew forgets how far it was scrolled)
    const scroll = this.list.scrollLeft;
    this.list.innerHTML = '';
    this.els.clear();
    for (const d of app.tabOrder()) {
      const on = d ? d === app.doc : app.newTabActive;
      const x = el('button', { class: 'tab-x', title: t('cmd.close') }, icon('x', 12));
      const tab = el('div', { class: 'tab' + (on ? ' on' : '') + ((d ? d === this.dropTo : this.dropTo === 'newTab') ? ' drop-target' : '') },
        tabName(d), d && el('span', { class: 'tab-zoom' }, zoomLabel(d)), x);
      // (no tooltip while dragging: it would show over the dragged tab)
      if (!dragging) tab.title = d ? `${(d.fileHandle && d.fileName) || d.name} — ${d.width}×${d.height}` : t('tabs.newTab');
      tab.addEventListener('pointerdown', e => this.down(e, d));
      x.addEventListener('pointerdown', e => { e.stopPropagation(); });
      x.addEventListener('click', e => { e.stopPropagation(); this.close(d); });
      tab.addEventListener('contextmenu', e => { e.preventDefault(); this.menu(e, d); });
      this.list.append(tab);
      this.els.set(d, tab);
    }
    this.list.scrollLeft = scroll;
    if (dragging) this.place();
    else {
      // another tab shown: in view
      const cur: TabItem | undefined = app.doc ?? (app.newTabActive ? null : undefined);
      if (cur !== this.shown && cur !== undefined) this.reveal(this.els.get(cur));
      this.shown = cur;
    }
  }

  /**
   * The view was zoomed (wheel, pinch, keys, the navigator, fitting): each tab's zoom follows, its text set in place
   * rather than the bar built anew at every step.
   */
  refreshZoom() {
    for (const [d, tab] of this.els) {
      const z = d && tab.querySelector('.tab-zoom');
      if (!z) continue;
      const s = zoomLabel(d);
      if (z.textContent !== s) z.textContent = s;
    }
  }

  /** The document whose tab is at this point of the window (null: none there, or the empty tab). */
  docAt(x: number, y: number): Doc | null {
    const lr = this.list.getBoundingClientRect();
    if (this.el.style.display === 'none' || x < lr.left || x >= lr.right || y < lr.top || y >= lr.bottom) return null;
    for (const [d, tab] of this.els) {
      const r = tab.getBoundingClientRect();
      if (d && x >= r.left && x < r.right && y >= r.top && y < r.bottom) return d;
    }
    return null;
  }

  /**
   * What layers let go at this point of the window go to: the document whose tab is there (anywhere in the bar's
   * height, and in the gap beside the tab), 'new' over "+" (and over what it says once it is marked),
   * 'newTab' over the empty tab, null elsewhere: off the bar, and on its empty part, which lies right over the picture (a layer moved a
   * little too far up makes no document of it).
   */
  dropAt(x: number, y: number): TabDrop | null {
    const r = this.el.getBoundingClientRect();
    if (this.el.style.display === 'none' || x < r.left || x >= r.right || y < r.top || y >= r.bottom) return null;
    const lr = this.list.getBoundingClientRect();
    if (x >= lr.left && x < lr.right) for (const [d, tab] of this.els) {
      const tr = tab.getBoundingClientRect();
      if (x >= tr.left - 1 && x < tr.right + 1) return d ?? 'newTab';
    }
    const ar = this.add.getBoundingClientRect();
    const end = this.el.classList.contains('drop-new') ? Math.max(ar.right, this.hint.getBoundingClientRect().right) : ar.right;
    return x >= ar.left - 3 && x < end + 3 ? 'new' : null;
  }

  /**
   * What dragged layers are over, marked as ready to take them: a document's tab, or "+" for a new document (null:
   * nothing). `many`: several layers, or a group, are dragged (what "+" says).
   */
  markDrop(to: TabDrop | null, many = false) {
    this.dropTo = to;
    this.dropMany = many;
    this.hint.textContent = t(many ? 'tabs.dropNewMany' : 'tabs.dropNew');
    for (const [x, tab] of this.els) tab.classList.toggle('drop-target', x ? x === to : to === 'newTab');
    this.el.classList.toggle('drop-new', to === 'new');
  }

  /**
   * Where rows dragged out of the Layers panel would go, let go at this point of the bar: another document's tab, or
   * a new document; null when no row is dragged (files are: ui/filedrop.ts), over their own document's tab, or while
   * a window is open.
   */
  private layersOver(e: DragEvent): TabDrop | null {
    const src = app.doc;
    if (!src || !app.layersPanel.dragging || dialogOpen()) return null;
    const at = this.dropAt(e.clientX, e.clientY);
    return at === src ? null : at;
  }

  /**
   * A tab's menu (a right click on it): for that tab, which need not be the one shown, and is not shown by the click.
   * Where the document's file is on disk is known in the desktop app only (a browser tells a page a file's name, never
   * its folder), so the two items about it are there alone; they wait for a document kept in a file.
   */
  private menu(e: MouseEvent, d: TabItem) {
    const here = () => (d ? app.docs.includes(d) : app.newTabAt !== null);
    const items: CtxItem[] = [
      { label: t('cmd.close'), run: () => { if (here()) this.close(d); } },
      { label: t('tabs.closeOthers'), run: () => { if (here()) void app.closeOtherTabs(d); }, disabled: app.tabOrder().length < 2 },
      '-',
      { label: t('tabs.duplicate'), run: () => { if (d) app.duplicateDoc(d); }, disabled: !d },
    ];
    if (inTauri()) {
      const path = d ? docPath(d) : null;
      items.push('-',
        {
          label: t('tabs.reveal.' + fileManager()), disabled: !path,
          run: () => void revealFile(path!).catch(err => {
            console.warn('PhotoPane: reveal file', err);
            // (the file is not there any more, or it is and the file manager could not show it: a path too long for it)
            toast(t(err === REVEAL_GONE ? 'tabs.revealGone' : 'tabs.revealFailed.' + fileManager()), 'error', 5000);
          }),
        },
        {
          label: t('tabs.copyPath'), disabled: !path,
          run: () => void copyText(path!).then(ok => (ok ? toast(t('tabs.pathCopied'), 'info', 1600) : toast(t('tabs.copyFailed'), 'error', 5000))),
        });
    }
    showContextMenu(e.clientX, e.clientY, items);
  }

  private show(d: TabItem) { if (d) app.setDoc(d); else app.openNewTab(); }
  private close(d: TabItem) { if (d) void app.closeDoc(d); else app.closeNewTab(); }

  /** Scroll the bar so that this tab is in view. */
  private reveal(tab: HTMLElement | undefined) {
    if (!tab) return;
    const L = this.list, pad = 6;
    if (tab.offsetLeft - pad < L.scrollLeft) L.scrollLeft = tab.offsetLeft - pad;
    else if (tab.offsetLeft + tab.offsetWidth + pad > L.scrollLeft + L.clientWidth) L.scrollLeft = tab.offsetLeft + tab.offsetWidth + pad - L.clientWidth;
  }

  /* ---------- dragging a tab ---------- */
  private down(e: PointerEvent, d: TabItem) {
    if (e.button === 1) { e.preventDefault(); this.close(d); return; }
    // (a right click opens the tab's menu and shows nothing: a tab can be closed or copied without going to it; on a
    // Mac a click with Control is that right click, though it comes as a press of the main button)
    if (e.button === 2 || (isMac && e.button === 0 && e.ctrlKey)) return;
    this.show(d);
    if (e.button !== 0 || this.drag) return;
    this.drag = { item: d, id: e.pointerId, x0: e.clientX, x: e.clientX, grab: 0, on: false, raf: 0 };
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
    window.addEventListener('blur', this.end);
  }

  private onMove = (e: PointerEvent) => {
    const g = this.drag;
    if (!g || e.pointerId !== g.id) return;
    g.x = e.clientX;
    if (!g.on) {
      if (Math.abs(g.x - g.x0) < DRAG_START) return;
      const tab = this.els.get(g.item);
      // (showing the tab asked something first: a window is open)
      if (!tab || dialogOpen()) { this.end(); return; }
      g.on = true;
      g.grab = g.x0 - tab.getBoundingClientRect().left;
      this.el.classList.add('dragging');
      g.raf = requestAnimationFrame(this.tick);
    }
    this.follow();
  };

  private onUp = (e: PointerEvent) => { if (e.pointerId === this.drag?.id) this.end(); };

  private end = () => {
    const g = this.drag;
    if (!g) return;
    cancelAnimationFrame(g.raf);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onUp);
    window.removeEventListener('blur', this.end);
    this.drag = null;
    this.el.classList.remove('dragging');
    if (g.on) this.render();
  };

  /** Where the dragged tab's left edge is wanted, in the list's (scrolled) coordinates: under the pointer, inside the bar. */
  private wanted(tab: HTMLElement) {
    const g = this.drag!, L = this.list;
    const tabs = [...this.els.values()];
    const min = Math.min(...tabs.map(x => x.offsetLeft)), max = Math.max(...tabs.map(x => x.offsetLeft + x.offsetWidth)) - tab.offsetWidth;
    return Math.max(min, Math.min(max, g.x - g.grab - L.getBoundingClientRect().left + L.scrollLeft));
  }

  /**
   * The dragged tab under the pointer; once its edge is past the middle of a neighbour, it takes the neighbour's
   * place (by edges, not by its middle: tabs differ in width, and at an end of the bar the edge gets there).
   */
  private follow() {
    const g = this.drag!;
    const order = app.tabOrder(), from = order.indexOf(g.item);
    // the dragged tab closed meanwhile (Ctrl+W, the empty tab filled): the drag ends; tabs opened or closed since
    // the bar was drawn: drawn anew first
    if (from < 0) { this.end(); return; }
    if (order.length !== this.els.size || order.some(x => !this.els.has(x))) { this.render(); return; }
    const tab = this.els.get(g.item)!;
    const left = this.wanted(tab), right = left + tab.offsetWidth;
    const others = order.filter(x => x !== g.item);
    const mid = (x: TabItem) => { const o = this.els.get(x)!; return o.offsetLeft + o.offsetWidth / 2; };
    // the tabs before it stay before it until its left edge passes their middle, those after it come before it
    // once its right edge passes theirs
    const to = others.filter((x, i) => (i < from ? mid(x) <= left : mid(x) < right)).length;
    if (to !== from) {
      others.splice(to, 0, g.item);
      app.setTabOrder(others);
      this.render();
    } else this.place();
  }

  private place() {
    const tab = this.els.get(this.drag!.item);
    if (!tab) return;
    tab.classList.add('dragged');
    tab.style.transform = `translateX(${this.wanted(tab) - tab.offsetLeft}px)`;
  }

  /** Each frame of a drag: held near an end of a bar that scrolls, the tabs scroll. */
  private tick = () => {
    const g = this.drag;
    if (!g?.on) return;
    const L = this.list, r = L.getBoundingClientRect();
    const v = g.x < r.left + EDGE ? -Math.min(1, (r.left + EDGE - g.x) / EDGE) : g.x > r.right - EDGE ? Math.min(1, (g.x - r.right + EDGE) / EDGE) : 0;
    if (v && L.scrollWidth > L.clientWidth) {
      const s = L.scrollLeft;
      L.scrollLeft += Math.round(v * EDGE_SPEED) || Math.sign(v);
      if (L.scrollLeft !== s) this.follow();
    }
    g.raf = requestAnimationFrame(this.tick);
  };
}
