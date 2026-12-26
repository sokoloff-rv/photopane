import { app } from '../../app';
import { el } from '../../core/util';
import { t } from '../../i18n';
import { Layer, BLEND_MODES, BlendMode, FX_KINDS, fxOf, listedEffects, removeEffect, LayerColor, LABEL_COLORS } from '../../core/layer';
import { Doc } from '../../core/document';
import { Panel } from './panel';
import { icon } from '../icons';
import { numberField, select, iconButton, keysOf } from '../controls';
import { toast } from '../dialog';
import { layerStyleDialog } from '../layerstyle';
import { showContextMenu, CtxItem } from '../contextmenu';
import { pointerHeld, waitsForPress } from '../viewport';
import { checkerPattern } from '../checker';
import { moveLayers } from '../../core/ops';
import { linkAction, linkGroups, chainRows, ChainMark } from '../../core/links';

const TW = 40, TH = 30;
/** What a layer dragged onto the panel's buttons does to all the selected layers when it is one of them (see renderBottom). */
const MANY_DROP = new Set(['groupLayers', 'duplicate', 'deleteLayer']);
/** The tooltips of the chains at the ends of the rows (see chainRows). */
const CHAIN_TIPS = { selected: 'layers.linked', moves: 'layers.linkedMoves', inside: 'layers.linkedInside' };
/** How far the rows of a layer's effects stand in from its «Effects» row (px): one group step. */
const FX_NEST = 14;

export class LayersPanel extends Panel {
  private list: HTMLElement;
  private top: HTMLElement;
  private bottom: HTMLElement;
  private thumbTimer = 0;
  /** Layers whose effects list is expanded (shown under the layer). */
  private fxOpen = new Set<number>();
  private fxSeen = new Set<number>();
  /**
   * Layers whose effects are folded under their «Effects» row (its arrow): that row alone is shown. Kept while the
   * whole list is folded with the fx button; the panel's state for the session, not the document's.
   */
  private fxFolded = new Set<number>();
  private dragId = -1;
  /** A layer's name being typed in its row (rename): the field is kept through a redraw of the list. */
  private renaming: { id: number; input: HTMLInputElement } | null = null;
  /** (the list is being drawn again: its field taken out of the page for that is not done with) */
  private redrawing = false;
  /**
   * When an effect was last deleted with the cross of its row, or a further click of that double click was swallowed
   * (0: the click after it has been let through).
   */
  private fxDeleted = 0;

  constructor() {
    super('panel.layers', 'layers');
    this.top = el('div', { class: 'layers-top' });
    this.list = el('div', { class: 'layers-list' });
    this.bottom = el('div', { class: 'layers-bottom' });
    this.body.append(this.top, this.list, this.bottom);
    this.top.addEventListener('focusin', () => { this.topEntered = true; });
    this.list.addEventListener('dragover', e => this.onDragOver(e));
    this.list.addEventListener('drop', e => this.onDrop(e));
    this.list.addEventListener('dragleave', () => this.clearDrop());
    // the further clicks of a double (or triple) click on an effect's cross do nothing: they would land on what moved
    // under the pointer after the deletion (the next effect's cross, or the next layer's row, selecting it)
    this.list.addEventListener('click', e => {
      if (!this.fxDeleted) return;
      if (e.detail > 1 && performance.now() - this.fxDeleted < 500) { e.stopPropagation(); this.fxDeleted = performance.now(); return; }
      this.fxDeleted = 0;
    }, true);
  }

  /** Layers selected in the panel (always includes the active one), in stack order. */
  selected(): Layer[] {
    const d = app.doc;
    if (!d) return [];
    const ids = d.picked;
    const all = d.layers;
    const res = all.filter(l => ids.has(l.id) || l.id === d.activeId);
    // drop layers whose ancestor is selected as well
    return res.filter(l => { for (let p = l.parent; p; p = p.parent) if (res.includes(p)) return false; return true; });
  }

  clearMulti() { const d = app.doc; if (d) d.picked = new Set(); }

  /** More than one row selected in the panel: what works on one layer only (filters, Layer Style, masks) is unavailable. */
  several(): boolean { const d = app.doc; return !!d && this.chosen(d).length > 1; }

  /** The thumbnail Ctrl+clicked (a layer's pixels, or its mask), while its command loads it as the selection. */
  ctrlThumb: { layer: Layer; mask: boolean } | null = null;
  /** Ctrl+click on a thumbnail: what it shows loaded as the selection, as a command; nothing else changes. */
  private loadThumb(l: Layer, mask: boolean) {
    this.ctrlThumb = { layer: l, mask };
    try { app.run('loadThumb'); } finally { this.ctrlThumb = null; }
  }

  /**
   * The active layer's mask is what is edited (its thumbnail chosen) and no other layer is selected: Delete (with no
   * selection on the canvas) and the bin take the mask away, and the layer stays. (Rows counted as the mask commands
   * count them: a group's mask chosen with a layer in the group selected too is not one layer's, and the layers go.)
   */
  deletesMask(): boolean {
    return !!app.doc?.maskEdited && !this.several();
  }

  /** These layers selected together (layers copied in from another document); the active one stays active. */
  setSelected(d: Doc, layers: Layer[]) { d.picked = new Set(layers.map(l => l.id)); }

  /** The picture whose layers are shown. */
  private shown: Doc | null = null;
  private redraw = () => app.update('layers');

  /** `keepKeys`: the control at its top that has the keyboard goes on having it (see App.keepKeys). */
  render(keepKeys = false) {
    // (a row or a button pressed stays till it is let go: a size typed in the options, or a name in the list, is taken
    // as its field is left by that very press, which makes a step, and the click was lost with the row it was on.
    // Another picture's layers are shown at once)
    if (this.shown === app.doc && waitsForPress([this.list, this.bottom], this.redraw, 1000)) return;
    this.shown = app.doc;
    this.renderTitle();
    this.renderTop(keepKeys);
    this.renderBottom();
    // a name being typed stays, with its text and cursor, in the row drawn anew (a redraw asked for by the first click
    // of the double click that began it came after it, and took the field away)
    const typing = this.renaming, sel = typing && [typing.input.selectionStart, typing.input.selectionEnd] as const;
    this.redrawing = true;
    try {
      this.list.innerHTML = '';
      const d = app.doc;
      if (d) {
        const ids = d.picked;
        // a chain on the rows of the linked layers that move with the selected ones
        const chains = chainRows(this.chosen(d), d.layers);
        const addRows = (children: Layer[], depth: number) => {
          for (let i = children.length - 1; i >= 0; i--) {
            const l = children[i];
            this.list.append(this.row(d, l, depth, ids, chains.get(l)));
            if (listedEffects(l.effects) && this.fxOpen.has(l.id)) this.fxRows(d, l, depth);
            // the end of the layer's block (its row, or the last of its effects): the space above the line between
            // layers is its own (styles.css)
            this.list.lastElementChild!.classList.add('end');
            if (l.isGroup && l.expanded) addRows(l.children, depth + 1);
          }
        };
        addRows(d.root.children, 0);
        this.drawThumbs();
      }
    } finally { this.redrawing = false; }
    if (typing && this.renaming === typing) {
      // (its layer gone: nothing to name. Before another picture is shown the name is taken, see App.leaveField)
      if (!typing.input.isConnected) this.renaming = null;
      else if (document.activeElement !== typing.input) { typing.input.focus(); typing.input.setSelectionRange(sel![0], sel![1]); }
    }
  }

  /**
   * The layer and what of it (and of the others selected) the controls at the top were drawn for; '' once something is
   * set in one of them, which shows that then, whatever becomes of the layer (undone at once, a transform not applied).
   */
  private topLayer: Layer | null | undefined;
  private topShows = '';
  /** One of them has got the keyboard since they were last asked to be drawn. */
  private topEntered = false;
  /** What they would show, drawn now (see topShows). */
  private topNow(): string {
    const cmd = app.commands.get('lockAlpha');
    return JSON.stringify([app.doc?.id, this.chosen().map(x => [x.id, x.isGroup, x.blend, x.opacity]), cmd?.checked?.(), cmd?.enabled?.(), t('layers.opacity')]);
  }

  private renderTop(keepKeys: boolean) {
    // (drawn anew only when they show something else. A size typed in the options, or a layer's name, is taken as its
    // field is left by a press here, and that press was lost with the control it was on, the drop-down it opened too.
    // The control gone to keeps the keyboard; one that had it before gives it up, as when it is drawn anew)
    const active = app.doc?.active, shows = this.topNow();
    const same = active === this.topLayer && shows === this.topShows, entered = this.topEntered;
    this.topLayer = active; this.topShows = shows; this.topEntered = false;
    if (same) { if (!keepKeys && !entered) this.top.querySelector<HTMLElement>(':focus')?.blur(); return; }
    // (a change made here draws them anew, but for a number typed, see below: the control the keys were going to gets them again, or the next arrow key
    // moved the layer. Not the list after a choice with the mouse)
    const keys = keepKeys ? keysOf(this.top) : null, listKeys = keepKeys && !!this.top.querySelector('.blend-select:focus:not([data-by-mouse])');
    this.top.innerHTML = '';
    const d = app.doc, l = d?.active;
    // (they show the active layer's values, or «—» where the selected layers differ; what is set goes to every layer
    // selected, as one step: from «—», the value the active layer has too)
    const all = () => (d && app.doc === d ? this.chosen(d) : []);
    const ls = all(), pct = (x: Layer) => Math.round(x.opacity * 100);
    const modes = BLEND_MODES.filter(m => m !== '-' || true).map(m => ({ value: m as BlendMode, label: m === '-' ? '-' : t('blend.' + m) }));
    if (l?.isGroup) modes.unshift({ value: 'pass-through', label: t('blend.pass-through') });
    const blend = select(modes, (l?.blend || 'normal') as BlendMode, v => {
      app.keepKeys = true;
      this.topShows = '';
      if (!l || !this.finishTool(l)) { app.update('layers'); return; }
      // (Pass Through is a group's only)
      for (const x of all()) if (v !== 'pass-through' || x.isGroup) { x.blend = v; x.touch(); }
      app.commit('h.layerProps');
    }, 'blend-select');
    blend.disabled = !l;
    blend.addEventListener('pointerdown', () => { blend.dataset.byMouse = ''; });
    blend.addEventListener('keydown', e => {
      // (Esc closes the drop-down the mouse has opened)
      if (e.key !== 'Escape') delete blend.dataset.byMouse;
      // (a key held down chooses once, not a mode and a step for each repeat; Tab goes on)
      if (e.repeat && e.key !== 'Tab') e.preventDefault();
    });
    if (l && ls.some(x => x.blend !== l.blend)) {
      const mixed = el('option', { value: '', disabled: true }, '—') as HTMLOptionElement;
      blend.prepend(mixed);
      mixed.selected = true;
    }
    /** The opacity of each before the change under way (a slider dragged), to tell whether it changed anything. */
    let was: string | null = null;
    const opacities = () => (d ? this.chosen(d) : []).map(x => x.opacity).join();
    const opacity = numberField({
      label: t('layers.opacity'), value: Math.round((l?.opacity ?? 1) * 100), min: 0, max: 100, unit: '%', width: 28,
      onChange: (v, final) => {
        // (another picture shown during a drag, a file that has just opened: what was set by then is a step of the
        // picture it was set in, and the rest of the drag sets nothing)
        if (app.doc !== d) {
          if (was !== null && opacities() !== was && app.docs.includes(d!)) app.commit('h.layerProps', d);
          was = null;
          return;
        }
        app.keepKeys = true;
        this.topShows = '';
        if (!l || !this.finishTool(l)) { app.update('layers'); return; }
        was ??= opacities();
        for (const x of all()) { x.opacity = v / 100; x.touch(); }
        app.update('canvas');
        if (!final) return;
        // (moved away and back, it is no step: one marked the picture as changed and took Redo away)
        if (opacities() !== was) app.commit('h.layerProps');
        was = null;
      },
    });
    const input = opacity.querySelector<HTMLInputElement>('input.num-input')!;
    // (a number typed, once taken as its field is left, shows there already: they are not drawn anew under the press that
    // left it, on the lock, the list or the arrow, whose click was lost. Not taken, while a transform asks first, it goes)
    input.addEventListener('change', () => {
      const xs = all();
      if (this.topShows || !xs.length || xs.some(x => pct(x) !== +input.value)) return;
      this.topShows = this.topNow();
      input.placeholder = '';
    });
    if (l && ls.some(x => pct(x) !== pct(l))) { input.value = ''; input.placeholder = '—'; }
    // (on when every layer it would lock is locked; unavailable for groups alone, which have no such lock)
    const lockCmd = app.commands.get('lockAlpha');
    const lock = el('button', { class: 'icon-btn toggle' + (lockCmd?.checked?.() ? ' on' : ''), title: t('layers.lockAlpha') }, icon('lock', 15)) as HTMLButtonElement;
    lock.disabled = !!l && !(lockCmd?.enabled?.() ?? true);
    lock.addEventListener('click', () => app.run('lockAlpha'));
    // one row: blend mode, opacity, lock (its tooltip names it); a narrow panel moves the last ones down
    this.top.append(el('div', { class: 'layers-top-row' }, blend, opacity, lock));
    if (keys) keys(opacity); else if (listKeys) blend.focus({ preventScroll: true });
    this.topEntered = false;
  }

  private renderBottom() {
    this.bottom.innerHTML = '';
    /**
     * Each button: its click, and what a layer dragged onto it does (onto the bin deletes it,
     * onto New Layer or Duplicate copies it, onto the folder groups it, onto the mask button adds a mask).
     * A layer dragged from among the selected ones takes them all along onto the bin, New Layer, Duplicate and the
     * folder. Layer Style and the mask button are one layer's: unavailable while several layers are selected, they
     * take no layer dropped on them then.
     * The name shows as the toolbar's quick tooltip, above the button.
     */
    const btn = (name: string, tip: string, run: () => void, onDrop: string | null, end = false) => {
      const b = iconButton(name, '', run);
      b.removeAttribute('title');
      b.dataset.tip = tip;
      b.dataset.tipPos = end ? 'up-end' : 'up';
      if (onDrop) {
        // (an unavailable button takes nothing)
        b.addEventListener('dragover', e => { if (this.dragId < 0 || b.disabled) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; b.classList.add('drop-on'); });
        b.addEventListener('dragleave', () => b.classList.remove('drop-on'));
        b.addEventListener('drop', e => {
          e.preventDefault(); b.classList.remove('drop-on');
          const d = app.doc, l = d?.find(this.dragId);
          if (!d || !l || b.disabled) return;
          // (the bin taking the mask edited, the layer's own row or its mask's thumbnail dropped there takes the mask
          // only, as a click on it does)
          if (onDrop === 'deleteLayer' && l.id === d.activeId && this.deletesMask()) { app.run('maskDelete'); return; }
          const all = MANY_DROP.has(onDrop) && this.chosen(d).includes(l);
          if (all) {
            // (it becomes the active one, and all of them stay selected, as for the layer menu)
            if (d.activeId !== l.id) { d.picked.add(d.activeId); d.setActive(l); d.editMask = false; }
          } else if (d.activeId !== l.id || this.several()) { d.setActive(l); d.editMask = false; this.clearMulti(); }
          // (chosen by hand: undone, the step gives them back, see History.selectionChanged)
          d.history.selectionChanged();
          app.run(onDrop);
        });
      }
      return b;
    };
    // (unavailable, as in the menu, when no layer would be left; with the mask edited, the mask goes, the layer stays,
    // also when that layer is dropped on it. Another layer dropped on it goes)
    const maskOnly = this.deletesMask();
    const bin = btn('trash', t(maskOnly ? 'layers.deleteMask' : 'layers.delete'), () => app.run(this.deletesMask() ? 'maskDelete' : 'deleteLayer'), 'deleteLayer', true);
    bin.disabled = !!app.doc && !maskOnly && !(app.commands.get('deleteLayer')?.enabled?.() ?? true);
    // links the selected layers, or unlinks them when they are all linked with each other (unavailable for one layer
    // that is not linked, and with no picture)
    const d = app.doc, linking = d ? linkAction(this.selected(), d.layers) : null;
    const link = btn('chain', t(linking === 'unlink' ? 'layers.unlink' : 'layers.link'), () => app.run('linkLayers'), null);
    link.classList.add('layers-link');
    link.disabled = !linking;
    // (a style and a mask are one layer's: unavailable while several layers are selected)
    const several = this.several();
    const fx = btn('fx', t('layers.fx'), () => app.run('layerStyle'), 'layerStyle');
    const mask = btn('mask', t('layers.mask'), () => app.run(app.doc?.active?.mask ? 'maskDelete' : 'maskReveal'), 'maskReveal');
    fx.disabled = mask.disabled = several;
    this.bottom.append(
      link, fx, mask,
      // several layers selected: they are put into a new group; one: a new empty group
      btn('folderPlus', t(several ? 'layers.groupSel' : 'layers.group'), () => app.run(this.several() ? 'groupLayers' : 'newGroup'), 'groupLayers'),
      btn('newLayer', t('layers.new'), () => app.run('newLayer'), 'duplicate'),
      btn('copy', t('layers.duplicate'), () => app.run('duplicate'), 'duplicate', true),
      bin,
    );
  }

  /** `chain`: the chain at the end of the row, none for 'none' (see chainRows). */
  private row(d: Doc, l: Layer, depth: number, ids: Set<number>, chain: ChainMark | undefined): HTMLElement {
    const active = l.id === d.activeId;
    // (a layer left at the bottom of its stack has nothing to clip to: drawn unclipped, so shown so)
    const clipped = l.clipped && !!l.parent && l.parent.children.indexOf(l) > 0;
    const r = el('div', {
      class: 'lrow' + (active ? ' on' : '') + (ids.has(l.id) ? ' sel' : '') + (clipped ? ' clipped' : '') + (l.isGroup ? ' group' : '') + (!l.effectiveVisible ? ' hidden' : ''),
      draggable: true,
    });
    r.dataset.id = String(l.id);
    // (where the line above the row starts: styles.css)
    if (depth) r.style.setProperty('--indent', depth * 14 + 'px');
    // the colour label: a backing under the eye (styles.css)
    if (l.color !== 'none') r.dataset.lc = l.color;
    const eye = el('button', { class: 'lrow-eye', title: t('layers.visibility') }, icon(l.visible ? 'eye' : 'eyeOff', 15));
    eye.addEventListener('click', e => {
      e.stopPropagation();
      if (!this.finishTool(l)) return;
      l.visible = !l.visible; l.touch();
      app.commit('h.visibility');
    });
    r.append(eye, el('span', { class: 'lrow-indent', style: { width: depth * 14 + 'px' } }));
    // the clipping arrow, a clipped group's too
    if (clipped) r.append(el('span', { class: 'lrow-clip', title: t('layers.clipped') }, icon('clip', 13)));
    if (l.isGroup) {
      const chev = el('button', { class: 'lrow-chev' }, icon(l.expanded ? 'chevronDown' : 'chevronRight', 14));
      chev.addEventListener('click', e => { e.stopPropagation(); l.expanded = !l.expanded; app.update('layers'); });
      r.append(chev, el('span', { class: 'lrow-folder' }, icon(l.expanded ? 'folderOpen' : 'folder', 18)));
    } else {
      const th = el('canvas', { class: 'lthumb' + (active && !d.editMask ? ' target' : ''), width: TW * 2, height: TH * 2, title: t('layers.thumb') }) as HTMLCanvasElement;
      (th as any)._layer = l;
      th.addEventListener('click', e => {
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) { this.loadThumb(l, false); return; }
        // double click on the thumbnail: edit a text layer, else Layer Style
        if (this.isDouble(`${l.id}:thumb`, e)) {
          if (l.kind === 'text') { app.setTool('text'); (app.tool as any).edit?.(l); } else app.run('layerStyle');
          return;
        }
        this.activate(d, l, e, false);
      });
      r.append(th);
      if (l.kind === 'text') th.classList.add('text');
    }
    if (l.mask) {
      const mt = el('canvas', { class: 'lthumb mask' + (active && d.editMask ? ' target' : '') + (l.mask.enabled ? '' : ' off'), width: TW * 2, height: TH * 2, title: t('layers.maskThumb') }) as HTMLCanvasElement;
      (mt as any)._mask = l;
      mt.addEventListener('click', e => {
        e.stopPropagation();
        // Ctrl+click: the mask loaded as the selection, as the layer's pixels are from its thumbnail
        if (e.ctrlKey || e.metaKey) { this.loadThumb(l, true); return; }
        if (e.shiftKey) { if (this.finishTool(l)) { l.mask!.enabled = !l.mask!.enabled; l.touch(); app.commit('h.layerProps'); } return; }
        this.activate(d, l, e, true);
      });
      r.append(mt);
    }
    // before the name: what kind of layer it is (T: text)
    const name = el('span', { class: 'lrow-name' }, l.kind === 'text' ? icon('text', 12) : null, el('span', {}, l.name));
    r.append(this.renaming?.id === l.id ? this.renaming.input : name);
    let fx: HTMLElement | null = null;
    if (listedEffects(l.effects)) {
      // expanded by default the first time a layer with effects is shown
      if (!this.fxSeen.has(l.id)) { this.fxSeen.add(l.id); this.fxOpen.add(l.id); }
      const open = this.fxOpen.has(l.id);
      // (dimmed while the effects are all turned off with the eye of their «Effects» row, as the rows are)
      fx = el('button', { class: 'lrow-fx' + (l.effects.disabled ? ' off' : ''), title: t('layers.fxHint') }, el('span', {}, 'fx'), icon(open ? 'chevronDown' : 'chevronRight', 11));
      fx.addEventListener('click', e => {
        e.stopPropagation();
        if (open) this.fxOpen.delete(l.id); else this.fxOpen.add(l.id);
        app.update('layers');
        // our own double click, as on the rows: two separate quick clicks (folding the list and unfolding it)
        // were taken by the system as a double click and opened Layer Style
        if (this.isDouble(`fx:${l.id}:button`, e)) this.openStyle(d, l);
      });
    }
    r.addEventListener('contextmenu', e => { e.preventDefault(); this.layerMenu(d, l, e); });
    // the end of the row, against its right edge: the lock of a layer whose transparency is locked, the chain of a
    // linked layer that moves with the selected ones (see chainRows), the fx button; only those the layer has, with no
    // place kept for the others, so the name takes all the room left
    if (l.lockAlpha) r.append(el('span', { class: 'lrow-lock' }, icon('lock', 12)));
    if (chain && chain !== 'none') r.append(el('span', { class: 'lrow-link', title: t(CHAIN_TIPS[chain]) }, icon('chain', 12)));
    if (fx) r.append(fx);
    r.addEventListener('click', e => {
      // (a click in the name being typed places the cursor there)
      if (e.target === this.renaming?.input) return;
      if (e.altKey) {
        // toggle clipping mask
        const p = l.parent!;
        if (p.children.indexOf(l) === 0 || !this.finishTool(l)) return;
        l.clipped = !l.clipped; l.touch();
        app.commit('h.layerProps');
        return;
      }
      // double click on the name renames the layer, elsewhere on the row it opens Layer Style
      const onName = (e.target as HTMLElement).closest<HTMLElement>('.lrow-name');
      if (this.isDouble(`${l.id}:${onName ? 'name' : 'row'}`, e)) {
        if (onName) this.rename(l, onName);
        else if (!l.isGroup) app.run('layerStyle');
        return;
      }
      this.activate(d, l, e, d.editMask && l.id === d.activeId);
    });
    r.addEventListener('dragstart', e => { this.dragId = l.id; e.dataTransfer!.effectAllowed = 'copyMove'; e.dataTransfer!.setData('text/x-layer', String(l.id)); });
    // (cancelled over the tab bar, with Esc: its mark goes)
    r.addEventListener('dragend', () => { this.dragEnded(); app.tabs.markDrop(null); });
    return r;
  }

  /**
   * Effects listed under a layer: the eye of the «Effects» row turns them all off and on again together (each keeps its
   * own state: one hidden with its own eye stays hidden), an effect's eye toggles that effect, the cross at the end of
   * its row (shown on the row pointed at) deletes it; a double click opens Layer Style on it. The effects' rows stand
   * one step in from the «Effects» row, nested in it; the arrow after its label folds them and unfolds them again (the
   * «Effects» row stays).
   */
  private fxRows(d: Doc, l: Layer, depth: number) {
    const indent = depth * 14 + 34;
    // (the effects' eyes one group step in, under the beginning of the «Effects» label)
    const nested = indent + FX_NEST;
    const folded = this.fxFolded.has(l.id);
    // (the space before the eye keeps its width, so the eyes stay in their column in a narrow panel)
    const pad = (w: number) => el('span', { class: 'lfx-pad', style: { width: w + 'px' } });
    // a name cut short in a narrow panel shows whole in its tooltip
    const label = (text: string) => {
      const s = el('span', { class: 'lfx-label' }, text);
      s.addEventListener('pointerover', () => { if (s.scrollWidth > s.clientWidth) s.dataset.tip = text; else delete s.dataset.tip; });
      return s;
    };
    const allOff = !!l.effects.disabled;
    // (the layer's own: on a screen without a pointer to hover, its effects' crosses are shown, styles.css)
    const own = l.id === d.activeId || d.picked.has(l.id) ? ' act' : '';
    // (their state for screen readers too: pressed while the effects are shown, expanded while the list is unfolded)
    const master = el('button', { class: 'lrow-eye sm', title: t('layers.fxAll'), 'aria-pressed': String(!allOff) }, icon(allOff ? 'eyeOff' : 'eye', 13));
    master.addEventListener('click', e => {
      // (not a click of the row: two quick clicks on the eye are not a double click opening Layer Style)
      e.stopPropagation();
      if (!this.finishTool(l, true)) return;
      // (the state now, not as drawn: two clicks before the list is drawn again turn them off and on)
      if (l.effects.disabled) delete l.effects.disabled; else l.effects.disabled = true;
      l.touch();
      app.commit('h.layerProps');
    });
    // (UI state only: no step, the picture is not drawn again; not a click of the row, so two quick clicks on it are no
    // double click opening Layer Style)
    const fold = el('button', { class: 'lfx-fold', title: t('layers.fxFold'), 'aria-expanded': String(!folded) }, icon(folded ? 'chevronRight' : 'chevronDown', 11));
    fold.addEventListener('click', e => {
      e.stopPropagation();
      if (this.fxFolded.has(l.id)) this.fxFolded.delete(l.id); else this.fxFolded.add(l.id);
      app.update('layers');
    });
    const head = el('div', { class: 'lfx-row head' }, pad(indent - 26), master, label(t('layers.effects')), fold);
    // our own double click (isDouble), not the system one: two quick clicks on an effect's eye counted as a
    // double click on its row and opened Layer Style
    head.addEventListener('click', e => { if (this.isDouble(`fx:${l.id}`, e)) this.openStyle(d, l); });
    this.list.append(head);
    if (folded) return;
    for (const k of FX_KINDS) {
      // (several of a kind each have a row, the top one first)
      fxOf(l.effects, k).forEach((fxo, i) => {
        if (!fxo.enabled && !fxo._hidden) return;
        const hidden = !fxo.enabled;
        const eye = el('button', { class: 'lrow-eye sm' }, icon(hidden ? 'eyeOff' : 'eye', 13));
        eye.addEventListener('click', e => {
          e.stopPropagation();
          if (!this.finishTool(l, true)) return;
          // hidden effects keep their settings (each effect's eye only hides it, and shows it again as it was)
          if (l.effects.disabled) {
            // with them all turned off, this one's eye turns them on with this one alone shown (the others hidden with
            // their own eyes), so that the eyes say what is drawn
            delete l.effects.disabled;
            for (const kk of FX_KINDS) for (const o of fxOf(l.effects, kk)) if (o.enabled || o._hidden) { o.enabled = false; o._hidden = true; }
            fxo.enabled = true; delete fxo._hidden;
          }
          // (the state now, not as drawn: two clicks before the list is drawn again turn it off and on)
          else if (!fxo.enabled) { fxo.enabled = true; delete fxo._hidden; } else { fxo.enabled = false; fxo._hidden = true; }
          l.touch();
          app.commit('h.layerProps');
        });
        // the effect deleted, as unchecked in Layer Style (one of several of its kind goes from the list); with all of
        // them turned off, the others stay off
        const del = el('button', { class: 'lfx-del', title: t('layers.fxDelete') }, icon('x', 12));
        // a finger: the cross is not shown on another layer's rows (nothing hovered over it first, on a laptop with a
        // touch screen too), so a tap there is a tap of the row (it deletes nothing). A pen hovers before it touches,
        // as the mouse does: the cross it clicks was shown
        let tapped = false;
        del.addEventListener('pointerdown', e => { tapped = e.pointerType === 'touch'; });
        del.addEventListener('click', e => {
          const tap = tapped;
          tapped = false;
          if (tap && !own) return;
          // (not a click of the row: two quick clicks on crosses are not a double click opening Layer Style)
          e.stopPropagation();
          // (a double click counts once)
          if (e.detail > 1) return;
          if (!this.finishTool(l, true)) return;
          // (where it is now, not as drawn: a second click before the list is drawn again deletes nothing more)
          const at = fxOf(l.effects, k).indexOf(fxo);
          if (at < 0 || !(fxo.enabled || fxo._hidden)) return;
          removeEffect(l.effects, k, at);
          l.touch();
          this.fxDeleted = performance.now();
          app.commit('h.deleteFx');
        });
        // Delete or Backspace on the cross reached with the keyboard deletes its effect, not the layer
        del.addEventListener('keydown', e => {
          if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.ctrlKey || e.metaKey || e.altKey) return;
          e.preventDefault();
          e.stopPropagation();
          del.click();
        });
        // (dimmed when hidden with its own eye, or with all of them)
        const row = el('div', { class: 'lfx-row' + own + (hidden || allOff ? ' off' : '') }, pad(nested - 26), eye, label(t('fx.' + k)), del);
        row.addEventListener('click', e => { if (this.isDouble(`fx:${l.id}:${k}:${i}`, e)) this.openStyle(d, l, k, i); });
        this.list.append(row);
      });
    }
  }

  /**
   * Before a change made here to layer l: a transform under way is applied first, as before a command (it turns the
   * layer masks off while it is shown, and a step made in the middle of it kept them off). What other tools have
   * under way (a lasso's outline, typed text) stays, unless `all`: then it is finished too, as before a command (the
   * effects' eyes and crosses: their step holds the whole picture, and text still being typed in it came back with
   * Redo after it was erased). False: the tool's work is still under way, or l is gone.
   */
  private finishTool(l: Layer, all = false): boolean {
    const t = app.tool;
    if ((all || t.id === 'transform') && t.busy()) { t.finish(); if (t.busy()) return false; }
    return !!app.doc?.find(l.id);
  }

  /**
   * Layer Style from an effect's row or the fx button: as by the command, a tool's work under way is finished first.
   * It is that layer's: the layer alone is selected then.
   */
  private openStyle(d: Doc, l: Layer, tab?: Parameters<typeof layerStyleDialog>[0], index = 0) {
    if (app.tool.busy()) { app.tool.finish(); if (app.tool.busy()) return; }
    if (app.doc !== d) return;
    if (this.several()) { this.clearMulti(); app.update('layers', 'options'); }
    d.setActive(l);
    d.history.selectionChanged();
    layerStyleDialog(tab, index);
  }

  /** Right-click menu on a layer row. */
  private layerMenu(d: Doc, l: Layer, e: MouseEvent) {
    if (!this.leaveText(d, l)) return;
    if (d.activeId !== l.id) {
      // (on one of the selected layers it becomes the active one and all of them stay selected: the menu is for them;
      // on another one, that layer alone)
      if (d.picked.has(l.id)) d.picked.add(d.activeId); else this.clearMulti();
      d.setActive(l);
      // (its pixels are edited, not its mask, as after a click on its row: the mask of the layer before is left)
      d.editMask = false;
      d.history.selectionChanged();
      app.update('layers', 'options');
    }
    // the colour label of the selected layers: the one they all have is ticked
    const chosen = this.chosen(d);
    const same = chosen.every(x => x.color === chosen[0]?.color) ? chosen[0]?.color : undefined;
    const colors: CtxItem[] = LABEL_COLORS.map(c => ({ label: t('layers.color.' + c), dot: c, checked: c === same, run: () => this.setColor(d, c) }));
    // everything the old Layer menu had, in one place
    // (Delete, Edit → Clear's key, deletes the mask when it is edited, else the layer: shown beside the one it deletes)
    const delKey = d.selection ? undefined : 'Delete', maskOnly = this.deletesMask();
    const mask: CtxItem[] = l.mask
      ? [{ cmd: 'maskToggle' }, { cmd: 'maskApply' }, { cmd: 'maskDelete', key: maskOnly ? delKey : undefined }]
      : [{ cmd: 'maskReveal', label: 'layers.mask' }, ...(d.selection ? [{ cmd: 'maskFromSel', label: 'ctx.maskFromSel' } as CtxItem] : [])];
    // (Blending Options was a second way to the same Layer Style window: only Layer Style… stays)
    const items: CtxItem[] = [
      { cmd: 'layerStyle' },
      { cmd: 'copyStyle' },
      { cmd: 'pasteStyle' },
      { cmd: 'clearStyle' },
      '-',
      // (the key goes through Edit → Clear, which deletes the layers when there is no selection)
      { cmd: 'duplicate' }, { cmd: 'deleteLayer', key: maskOnly ? undefined : delKey },
      // (several selected: they can be grouped, and the groups among them taken apart)
      ...(this.several()
        ? [{ cmd: 'groupLayers' }, ...(this.chosen(d).some(x => x.isGroup) ? [{ cmd: 'ungroup' }] : [])] as CtxItem[]
        : [l.isGroup ? { cmd: 'ungroup' } : { cmd: 'groupLayers' }]),
      { cmd: 'linkLayers' },
      ...(linkGroups(d.layers).has(l.link) ? [{ label: t('layers.selectLinked'), run: () => this.selectLinked(d, l) }] : []),
      { label: t('layers.color'), sub: colors },
      '-',
      { cmd: 'selectLayerPixels', label: 'ctx.selectPixels' },
      { cmd: 'rasterize' },
      '-',
      ...mask,
      { cmd: 'clipMask' },
      '-',
      { cmd: 'mergeDown' }, { cmd: 'mergeVisible' }, { cmd: 'stampVisible' }, { cmd: 'flatten' },
    ];
    showContextMenu(e.clientX, e.clientY, items);
  }

  /**
   * Select Linked Layers (the layer menu, for a linked layer): it and every layer linked with it selected in the
   * panel, it the active one; the folded groups they are in are unfolded, so that their rows are seen. Not a History
   * step, as no selection in the panel is.
   */
  private selectLinked(d: Doc, l: Layer) {
    const group = app.doc === d && d.find(l.id) ? linkGroups(d.layers).get(l.link) : undefined;
    if (!group) return;
    for (const x of group) for (let p = x.parent; p?.parent; p = p.parent) p.expanded = true;
    d.picked = new Set(group.map(x => x.id));
    d.setActive(l);
    d.history.selectionChanged();
    app.update('layers', 'options');
  }

  /** Every layer and group selected in the panel (those inside a selected group too), in stack order. */
  chosen(d: Doc | null = app.doc): Layer[] {
    if (!d) return [];
    const ids = d.picked;
    return d.layers.filter(l => ids.has(l.id) || l.id === d.activeId);
  }

  /** The colour label of the selected layers and groups, as one History step (none when they all have it). */
  private setColor(d: Doc, c: LayerColor) {
    if (app.doc !== d) return;
    const ls = this.chosen(d);
    if (!ls.length || ls.every(l => l.color === c) || !this.finishTool(ls[0])) return;
    for (const l of ls) l.color = c;
    // (the picture is as it was: not put together and drawn again, which takes a while on a large one)
    app.commit('h.layerColor', d, true);
  }

  /**
   * Before another layer, l, is chosen: text being typed is finished, as by a click beside it (its options went on
   * changing it, not the text chosen). False: l is gone.
   */
  private leaveText(d: Doc, l: Layer): boolean {
    return !!d.find(l.id) && (app.tool.id !== 'text' || d.activeId === l.id || this.finishTool(l, true));
  }

  private activate(d: Doc, l: Layer, e: MouseEvent, mask: boolean) {
    if (!this.leaveText(d, l)) return;
    let ids = d.picked;
    if (e.ctrlKey || e.metaKey) {
      if (d.activeId !== l.id) ids.add(d.activeId);
      if (ids.has(l.id) && ids.size > 1) {
        // Ctrl+click on a selected layer takes it out (it was made the active one, and so stayed selected);
        // the active one passes to another selected layer
        ids.delete(l.id);
        if (l.id === d.activeId) { const next = d.layers.find(x => ids.has(x.id)); if (next) d.setActive(next); }
        d.history.selectionChanged();
        app.update('layers', 'options');
        return;
      }
      ids.add(l.id);
    } else if (e.shiftKey) {
      const order = [...this.list.querySelectorAll('.lrow')].map(n => +(n as HTMLElement).dataset.id!);
      const a = order.indexOf(d.activeId), b = order.indexOf(l.id);
      ids = new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1));
    } else ids = new Set();
    d.picked = ids;
    d.setActive(l);
    d.editMask = mask && !!l.mask;
    // (no step of its own: the current one keeps it, so that the next step undone gives it back)
    d.history.selectionChanged();
    app.update('layers', 'options');
  }

  /**
   * Our own double click: two clicks on the same part of the same layer within 350 ms and a few pixels.
   * The system one counts clicks on different buttons (the eye clicked twice opened Layer Style) and
   * allows up to half a second, so two separate quick clicks often turned into one double click.
   * Kept on the panel, because the first click may rebuild the row.
   */
  private lastClick = { key: '', t: 0, x: 0, y: 0 };
  private isDouble(key: string, e: MouseEvent): boolean {
    const p = this.lastClick, now = performance.now();
    const dbl = p.key === key && now - p.t < 350 && Math.abs(e.clientX - p.x) < 5 && Math.abs(e.clientY - p.y) < 5;
    this.lastClick = dbl ? { key: '', t: 0, x: 0, y: 0 } : { key, t: now, x: e.clientX, y: e.clientY };
    return dbl;
  }

  private rename(l: Layer, nameEl: HTMLElement) {
    const input = el('input', { class: 'text-input sm', value: l.name }) as HTMLInputElement;
    nameEl.replaceWith(input);
    this.renaming = { id: l.id, input };
    input.focus(); input.select();
    const done = (ok: boolean) => {
      if (this.renaming?.input === input) this.renaming = null;
      // (a new name leaves the picture as it was: not drawn again)
      if (ok && input.value.trim() && input.value !== l.name && this.finishTool(l)) { l.name = input.value.trim(); app.commit('h.rename', app.doc, true); }
      else app.update('layers');
    };
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = l.name; input.blur(); } });
    input.addEventListener('blur', () => { if (!this.redrawing) done(true); });
  }

  /* ---------- drag & drop reordering ---------- */
  private dropInfo: { target: Layer; where: 'above' | 'below' | 'into' } | null = null;

  /** A row is being dragged (the browser's own drag and drop): the tab bar takes it too (ui/tabs.ts). */
  get dragging(): boolean { return this.dragId >= 0; }
  /** The layers the row dragged now takes along (see dragged); none when no row is dragged. */
  draggedLayers(): Layer[] { const d = app.doc; return d && this.dragId >= 0 ? this.dragged(d) : []; }
  /** The drag is over: let go on the tab bar, its row may be gone (another document shown) before the browser says so. */
  dragEnded() { this.dragId = -1; this.clearDrop(); }

  private clearDrop() {
    this.list.querySelectorAll('.drop-above,.drop-below,.drop-into').forEach(n => n.classList.remove('drop-above', 'drop-below', 'drop-into'));
    this.dropInfo = null;
  }

  /**
   * The layers a drag in the list moves: all those selected when the row dragged is one of them (in stack order, a
   * selected group with what it holds), else that layer alone.
   */
  private dragged(d: Doc): Layer[] {
    const l = d.find(this.dragId);
    if (!l) return [];
    return this.chosen(d).includes(l) ? this.selected() : [l];
  }

  private onDragOver(e: DragEvent) {
    const d = app.doc;
    if (!d || this.dragId < 0) return;
    e.preventDefault();
    const rowEl = (e.target as HTMLElement).closest('.lrow') as HTMLElement | null;
    this.clearDrop();
    if (!rowEl) return;
    const target = d.find(+rowEl.dataset.id!);
    // (not onto a layer being dragged, nor into a group being dragged)
    const moving = this.dragged(d);
    if (!target) return;
    for (let p: Layer | null = target; p; p = p.parent) if (moving.includes(p)) return;
    const rc = rowEl.getBoundingClientRect();
    const f = (e.clientY - rc.top) / rc.height;
    const where = target.isGroup && f > 0.3 && f < 0.7 ? 'into' : f < 0.5 ? 'above' : 'below';
    rowEl.classList.add('drop-' + where);
    this.dropInfo = { target, where };
  }

  private onDrop(e: DragEvent) {
    e.preventDefault();
    const d = app.doc;
    const info = this.dropInfo;
    this.clearDrop();
    if (!d || !info) return;
    const layer = d.find(this.dragId);
    if (!layer || !this.finishTool(layer)) return;
    const { target, where } = info;
    // the layers dragged go there together, in their order (see moveLayers); as one step, none when nothing moved
    if (d.find(target.id) && moveLayers(d, this.dragged(d), target, where)) app.commit('h.reorder');
  }

  /* ---------- thumbnails ---------- */
  refreshThumbs() {
    if (this.thumbTimer) return;
    this.thumbTimer = window.setTimeout(() => {
      this.thumbTimer = 0;
      // while a mouse button is held (a stroke, a slider drag) the thumbnails wait: each is made from the whole layer
      if (pointerHeld()) this.refreshThumbs(); else this.drawThumbs(true);
    }, 200);
  }

  /** `changed`: only the thumbnails of layers changed since they were drawn (the rest are kept). */
  private drawThumbs(changed = false) {
    const d = app.doc;
    if (!d) return;
    const scale = Math.min((TW * 2) / d.width, (TH * 2) / d.height);
    const w = d.width * scale, h = d.height * scale;
    const ox = (TW * 2 - w) / 2, oy = (TH * 2 - h) / 2;
    this.list.querySelectorAll('canvas.lthumb').forEach(node => {
      const c = node as HTMLCanvasElement;
      const l: Layer | undefined = (c as any)._layer;
      const ml: Layer | undefined = (c as any)._mask;
      const key = `${(l ?? ml)?.version}|${d.width}x${d.height}`;
      if (changed && (c as any)._drawn === key) return;
      (c as any)._drawn = key;
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, c.width, c.height);
      g.save();
      g.beginPath(); g.rect(ox, oy, w, h); g.clip();
      if (l) {
        drawChecker(g, ox, oy, w, h);
        g.imageSmoothingQuality = 'high';
        g.drawImage(l.canvas, ox + l.x * scale, oy + l.y * scale, l.canvas.width * scale, l.canvas.height * scale);
      } else if (ml?.mask) {
        const m = ml.mask;
        g.fillStyle = m.fill === 255 ? '#fff' : '#000'; g.fillRect(ox, oy, w, h);
        // mask stores coverage in alpha: black under the mask's own area, then its white (beyond it, its default)
        g.fillStyle = '#000';
        g.fillRect(ox + m.x * scale, oy + m.y * scale, m.canvas.width * scale, m.canvas.height * scale);
        g.drawImage(m.canvas, ox + m.x * scale, oy + m.y * scale, m.canvas.width * scale, m.canvas.height * scale);
      }
      g.restore();
    });
  }
}

/**
 * The transparency grid in the tone chosen in Settings, as on the canvas (smaller squares), from the picture's corner
 * (rounded to a whole pixel: the squares stay sharp).
 */
function drawChecker(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const ox = Math.round(x), oy = Math.round(y);
  g.save();
  g.translate(ox, oy);
  g.fillStyle = checkerPattern(g, 6); g.fillRect(x - ox, y - oy, w, h);
  g.restore();
}

export function noLayerToast() { toast(t('app.layerLocked')); }
