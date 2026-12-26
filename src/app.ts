import { Doc, cloneDoc, duplicateDoc, forgetLayerRead, sameGuideColor } from './core/document';
import { RGB, BLACK, WHITE } from './core/color';
import { Layer, Surface } from './core/layer';
import { Selection } from './core/selection';
import { el, setGpuAllowed } from './core/util';
import { HISTORY_STEPS, setHistoryLimit } from './core/history';
import { bindGoogleConsent } from './core/gfonts';
import { t, setLang, getLang } from './i18n';
import { Tool } from './tools/tool';
import { createTools } from './tools';
import { Viewport } from './ui/viewport';
import { MenuBar } from './ui/menubar';
import { Toolbar } from './ui/toolbar';
import { OptionsBar } from './ui/optionsbar';
import { StatusBar } from './ui/statusbar';
import { Tabs } from './ui/tabs';
import { NavigatorPanel } from './ui/panels/navigator';
import { HistoryPanel } from './ui/panels/history';
import { LayersPanel } from './ui/panels/layers';
import { installPanelResizers } from './ui/panels/panel';
import { installLayerEdges } from './ui/layeredges';
import { installEffects } from './core/effects';
import { registerCommands } from './commands';
import { initDesktop, reportUnsaved } from './io/desktop';
import { showMacMenu } from './io/macmenu';
import { initLaunchQueue } from './io/launch';
import { initRecent } from './io/recent';
import { updateCheckAtStart } from './io/updater';
import { dropOldKeys } from './io/settingsfile';
import { dialogOpen, onceNoneOpen, toast, confirmDialog, askSaveChanges, sideDialogs, sideDialogOpen, onSideDialogsChange, nudgeSideDialog, busy, busyHoldsClose, aboveBusy, cancelSideDialogs } from './ui/dialog';
import { handlePaste, oncePlaced, saveDoc, writes, writesOver } from './io/files';
import { keptInPsd } from './io/saverules';
import { closeContextMenu } from './ui/contextmenu';
import { installFileDrop } from './ui/filedrop';
import { MAX_BRUSH_SIZE } from './ui/sizecurve';
import { forgetSharp } from './ui/resample';
import { emptyPool } from './core/render';
import { onThemeChange } from './ui/theme';
import { isUndoKey } from './ui/controls';
import { showBuildInTitle } from './version';
import { showPageMeta } from './pagemeta';

export interface Command {
  id: string;
  label?: string;           // i18n key (defaults to cmd.<id>)
  keys?: string[];          // e.g. 'Ctrl+Shift+Z'
  run: () => void | Promise<void>;
  enabled?: () => boolean;
  checked?: () => boolean;
}

/** 'paint': pixels changed in a rectangle already passed to doc.invalidateRect (brush strokes). */
export type UpdateFlag = 'canvas' | 'paint' | 'view' | 'overlay' | 'layers' | 'history' | 'tabs' | 'options' | 'colors' | 'status' | 'all';

export interface PaintTarget { layer: Layer; surface: Surface; isMask: boolean }

export let app: App;
export function createApp(root: HTMLElement) { app = new App(root); app.init(); return app; }

/**
 * A copy of a document (Duplicate, Compare) is built from its History's step, where a group is open or closed as it
 * was when that step was made: opening or closing it in the Layers panel is no step. The copy's groups are open or
 * closed as the original's are now.
 */
function keepExpanded(src: Doc, copy: Doc) {
  const walk = (a: Layer, b: Layer) => {
    b.expanded = a.expanded;
    if (a.children.length === b.children.length) a.children.forEach((c, i) => walk(c, b.children[i]));
  };
  walk(src.root, copy.root);
}

/** The picture's own file is a PSD, which keeps its guides (no other format does). */
const keepsGuides = keptInPsd;

export class App {
  docs: Doc[] = [];
  doc: Doc | null = null;
  fg: RGB = { ...BLACK };
  bg: RGB = { ...WHITE };
  tools!: Tool[];
  tool!: Tool;
  commands = new Map<string, Command>();
  /** what was copied, where, from a document of what size and resolution */
  clipboard: { canvas: HTMLCanvasElement; x: number; y: number; docW: number; docH: number; ppi: number } | null = null;
  /**
   * The selection last dropped in each picture (Select → Reselect brings it back there only); lastSelection: the
   * current picture's.
   */
  readonly lastSelections = new WeakMap<Doc, Selection>();
  get lastSelection(): Selection | null { return (this.doc && this.lastSelections.get(this.doc)) ?? null; }
  set lastSelection(s: Selection | null) { if (this.doc) { if (s) this.lastSelections.set(this.doc, s); else this.lastSelections.delete(this.doc); } }
  /** Offset applied when drawing selection ants (move tool preview). */
  selOffset = { x: 0, y: 0 };
  /** Hide marching ants (selection is being transformed). */
  /** The picture whose selection outline is not drawn now: Free Transform shows its own frame in its place. */
  hideSelection: Doc | null = null;
  /** Set while the color picker is open: clicks on the canvas sample a color. */
  colorPick: ((c: RGB) => void) | null = null;
  settings: any = {};
  /** Controls of an open correction window shown in the options bar instead of the tool's (Adjust presets). */
  sideOptions: { icon: string; title: string; items: () => (HTMLElement | null)[] } | null = null;
  spaceDown = false;
  /** The button focused with the keyboard (see the focusin listener), or null. */
  private keyFocused: HTMLElement | null = null;
  /** The key that pressed such a button, until it is let go (its auto-repeats are not the editor's). */
  private pressedKey: string | null = null;
  /**
   * What got the focus with the keyboard last (Tab). Noted as it gets it: Chromium counts a button that was clicked as
   * such too once a key is pressed on it. (In a weak set: a field or a button of what is closed since would hold its
   * document.)
   */
  tabbed = new WeakSet<Element>();

  viewport!: Viewport;
  /** Compare: left and right panes (viewport is the active one) */
  viewportA!: Viewport;
  viewportB!: Viewport;
  split: { a: Doc; b: Doc } | null = null;
  private viewportsEl!: HTMLElement;
  menubar!: MenuBar;
  toolbar!: Toolbar;
  optionsbar!: OptionsBar;
  statusbar!: StatusBar;
  tabs!: Tabs;
  navigator!: NavigatorPanel;
  historyPanel!: HistoryPanel;
  layersPanel!: LayersPanel;

  private pending = new Set<UpdateFlag>();
  private raf = 0;

  constructor(public root: HTMLElement) {
    try { this.settings = JSON.parse(localStorage.getItem('pp.settings') || '{}'); } catch { this.settings = {}; }
    // (the API key of a cloud service PhotoPane does not work with any more is not kept)
    if (dropOldKeys(this.settings)) try { localStorage.setItem('pp.settings', JSON.stringify(this.settings)); } catch {}
    if (this.settings.fg) this.fg = this.settings.fg;
    if (this.settings.bg) this.bg = this.settings.bg;
    // (the mouse wheel's mode was a choice of two: 'zoom' is Zoom with scroll wheel turned on)
    if ('wheel' in this.settings) { if (this.settings.wheel === 'zoom') this.settings.wheelZoom = true; delete this.settings.wheel; }
    // Edit → Settings → Performance
    setGpuAllowed(this.settings.gpu !== false);
    setHistoryLimit(this.settings.historySteps ?? HISTORY_STEPS.def);
    // the answer to "download fonts from Google?" (asked before the first download; a switch in Settings → Fonts),
    // the same in every open tab of the app
    this.consentStored = this.settings.googleFonts;
    bindGoogleConsent({
      get: () => { this.syncConsent(); return this.settings.googleFonts; },
      set: allow => { this.syncConsent(); this.settings.googleFonts = allow; this.saveSettings(); },
    });
    window.addEventListener('storage', e => { if (e.key === 'pp.settings' || e.key === null) this.syncConsent(); });
  }

  /** The answer about downloading fonts from Google as this tab last read it from the storage, or wrote it there. */
  private consentStored: unknown;
  /**
   * The answer about downloading fonts from Google, taken from the storage when another tab of the app has changed
   * it there (each tab reads its settings once, at the start, and writes them whole): a refusal made in one tab
   * holds in the others at once, and a tab that saves some other setting does not write its old answer back.
   */
  private syncConsent() {
    let stored: unknown;
    try { stored = JSON.parse(localStorage.getItem('pp.settings') || '{}').googleFonts; } catch { return; }
    if (stored === this.consentStored) return;
    this.consentStored = stored;
    if (stored === undefined) delete this.settings.googleFonts; else this.settings.googleFonts = stored;
  }

  init() {
    setLang(getLang());
    showPageMeta();
    // another theme (Settings): the rulers, drawn in its colours, anew
    onThemeChange(() => this.update('view'));
    installEffects();
    this.tools = createTools();
    for (const tl of this.tools) tl.loadOptions(this.settings.tools?.[tl.id]);
    this.tool = this.tools.find(x => x.id === (this.settings.tool || 'brush')) || this.tools[0];
    registerCommands(this);

    const menubarEl = el('header', { class: 'menubar' });
    const optionsEl = el('div', { class: 'optionsbar' });
    const toolbarEl = el('aside', { class: 'toolbar' });
    const tabsEl = el('div', { class: 'tabs' });
    const viewportEl = el('div', { class: 'viewport' });
    const viewportElB = el('div', { class: 'viewport hidden' });
    this.viewportsEl = el('div', { class: 'viewports' }, viewportEl, viewportElB);
    const panelsEl = el('aside', { class: 'panels' });
    const statusEl = el('footer', { class: 'statusbar' });
    this.root.append(
      menubarEl, optionsEl,
      el('div', { class: 'main' }, toolbarEl, el('section', { class: 'center' }, tabsEl, this.viewportsEl), panelsEl),
      statusEl,
    );
    this.viewport = this.viewportA = new Viewport(viewportEl);
    this.viewportB = new Viewport(viewportElB);
    this.menubar = new MenuBar(menubarEl);
    // (a test build, the dev server: the window's title says which)
    showBuildInTitle();
    this.toolbar = new Toolbar(toolbarEl);
    this.optionsbar = new OptionsBar(optionsEl);
    this.statusbar = new StatusBar(statusEl);
    this.tabs = new Tabs(tabsEl);
    this.navigator = new NavigatorPanel();
    this.historyPanel = new HistoryPanel();
    this.layersPanel = new LayersPanel();
    panelsEl.append(this.navigator.el, this.historyPanel.el, this.layersPanel.el);
    installPanelResizers(panelsEl, [this.navigator, this.historyPanel, this.layersPanel]);
    // View → Show Layer Edges: the frame of the layer whose row the pointer is over
    installLayerEdges(this.layersPanel.body);

    window.addEventListener('keydown', e => this.saveKeys(e), true);
    window.addEventListener('keydown', e => this.onKeyDown(e));
    window.addEventListener('keyup', e => this.onKeyUp(e));
    // a button of the layers list (an effect's cross or eye, the fold arrow) reached with the keyboard (Tab) takes
    // Enter and Space itself (onKeyDown); one clicked does not (a click leaves the button focused in Chromium, and Space
    // after it still pans, Enter still applies a crop). Other buttons leave the keys to the editor: Enter applies a crop
    // or a transform, and presses the button only when nothing takes it
    window.addEventListener('focusin', e => {
      const tgt = e.target as HTMLElement;
      this.tabbed = new WeakSet(tgt.matches?.(':focus-visible') ? [tgt] : []);
      this.keyFocused = tgt?.tagName === 'BUTTON' && tgt.matches(':focus-visible') && !!tgt.closest('.layers-list') ? tgt : null;
    });
    // while a text is edited the keys are its own: what took them from it (a button, a ruler or a row that was pressed, a
    // field left since) gives them back at once, unless a field or a window has them now
    window.addEventListener('focusout', () => this.tool.keyboardBack());
    // what is typed in a field counts for quitting till the field is left (see reportCare)
    window.addEventListener('input', e => { this.typed.add(e.target as Element); this.reportCare(); });
    window.addEventListener('focusout', e => { this.typed.delete(e.target as Element); this.reportCare(); });
    // back on the pointer (a press anywhere, the pointer moved over the canvas), the user has left that button, though
    // it keeps the focus: Enter and Space are the editor's again (Space pans, Enter applies a transform)
    const pointerBack = () => { this.keyFocused = null; };
    window.addEventListener('pointerdown', pointerBack, true);
    for (const vp of [this.viewportA, this.viewportB]) vp.overlay.addEventListener('pointermove', pointerBack);
    // Linux: letting go of the middle button pastes the text last selected anywhere in the system, as a paste event.
    // Outside a text field (where it still pastes) it is no paste: the wheel pressed to move the picture pasted
    // PhotoPane's clipboard as a new layer, and finished what the tool had under way (a lasso's points were gone).
    // The release is cancelled, which stops that paste; a paste that comes with it all the same is ignored.
    let middleUp = false;
    const noMiddlePaste = (e: MouseEvent) => {
      if (e.button !== 1 || (e.target as HTMLElement)?.closest?.('input, textarea, [contenteditable="true"]')) return;
      e.preventDefault();
      middleUp = true;
      setTimeout(() => { middleUp = false; });
    };
    window.addEventListener('pointerup', noMiddlePaste, true);
    window.addEventListener('mouseup', noMiddlePaste, true);
    // (a paste from the keyboard comes after its key press, the middle button's never does: a press ends the wait at once)
    window.addEventListener('keydown', () => { middleUp = false; }, true);
    window.addEventListener('paste', e => { if (middleUp) e.preventDefault(); else handlePaste(e); });
    // the browser's own menu (Reload, Save page as, Print the window, Share a link) makes no sense in the editor;
    // text fields keep theirs (copy, paste)
    window.addEventListener('contextmenu', e => { if (!(e.target as HTMLElement)?.closest?.('input, textarea, [contenteditable="true"]')) e.preventDefault(); });
    // (a transform still under way is unsaved work too, and so is a file still being written)
    // (a number typed and not entered, or a layer's name, is a change to save too)
    window.addEventListener('beforeunload', e => { this.leaveField(); if (this.docs.some(d => d.dirty) || this.tool.busy() || writes.left) { e.preventDefault(); e.returnValue = ''; } });
    // (a side window opened or closed changes what quitting has to take care of: see quitNeedsCare)
    onSideDialogsChange(() => {
      this.reportCare();
      this.viewport.updateCursor();
      // (the canvas is held by it, or free again: so is the tool, and its hint)
      this.update('status');
    });
    if ((window as any).__TAURI_INTERNALS__) { void this.guardWindowClose(); void initDesktop(); void showMacMenu(); updateCheckAtStart(); }
    // the installed web version: images opened with it from the system
    else initLaunchQueue();
    // a model file nothing uses any more (IS-Net's old 8-bit one) leaves the cache a while after start
    setTimeout(() => void import('./ai/models').then(m => m.dropUnusedModelFiles()).catch(() => {}), 15000);
    window.addEventListener('blur', () => {
      this.viewport.updateCursorModifiers();
      if (this.spaceDown) { this.spaceDown = false; this.viewport.updateCursor(); }
    });
    // drag & drop files: onto the canvas they become layers, elsewhere they open as documents
    installFileDrop(this.root);
    // File → Open Recent: the files opened or saved before
    initRecent();

    this.tool.activate();
    this.update('all');
  }

  /** Desktop app: the window's close button asks about unsaved work (the webview ignores beforeunload there). */
  private async guardWindowClose() {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const win = getCurrentWindow();
      await win.onCloseRequested(async e => {
        let held = false;
        if (await this.windowCloseRequested(() => { held = true; e.preventDefault(); }) && held) await win.destroy();
      });
    } catch (err) { console.error(err); }
  }

  /**
   * Quitting has something to take care of first: a picture with unsaved changes, a tool's work under way, a file still
   * being written, or a side window open (a correction or Apply Image shows its result in the layer's or the mask's own
   * pixels until OK, and a filter whose OK was pressed may wait in the adjustment chain behind another window, not yet a
   * change of the picture: written when that window is cancelled, see beforeQuit).
   */
  quitNeedsCare(): boolean { return this.docs.some(d => d.dirty) || !!this.tool?.busy() || writes.left > 0 || sideDialogOpen(); }

  /** The field something has been typed in since it was gone to. (In a weak set, as `tabbed`.) */
  private typed = new WeakSet<Element>();
  /**
   * Tells the desktop app whether quitting has something to take care of (macOS quits at once with nothing): what is
   * typed in a field and not entered yet too. The window, asked to close then, leaves the field first, and asks only if
   * that has changed a picture.
   */
  private reportCare() {
    const f = this.openField();
    reportUnsaved(this.quitNeedsCare() || (!!f && this.typed.has(f)));
  }

  private closeAsking = false;
  /**
   * The desktop app's window asked to close (its ×, Alt+F4, Quit on macOS). True once it may close: at once with
   * nothing to take care of (`hold` not called: the window just closes), else after the questions (beforeQuit), the
   * window held meanwhile with `hold`. The busy screen up: the first close asked shakes its card and waits (what it
   * shows, a batch writing files, a paid cloud request, an update, is not dropped by a slip from Minimize beside ×);
   * asked again, it closes as usual, the questions coming above the screen (an operation that hangs cannot keep the app
   * open; only a file being written can, until the system gives it up).
   */
  async windowCloseRequested(hold: () => void): Promise<boolean> {
    if (busyHoldsClose()) { hold(); return false; }
    // (a number typed and not entered is a change to save too)
    this.leaveField();
    if (!this.quitNeedsCare()) return true;
    hold();
    if (this.closeAsking) return false;
    this.closeAsking = true;
    try { return await this.beforeQuit(); }
    finally { this.closeAsking = false; }
  }

  /**
   * Quitting with unsaved work (the desktop app's window closed): each picture with unsaved changes in turn, Save,
   * Don't Save or Cancel (which stops); then the files still being written (Export, a save) are waited for, and one that
   * could not be keeps the app open. True when the app may close.
   */
  async beforeQuit(): Promise<boolean> {
    // the side windows are cancelled first, as by their Cancel: a correction or Apply Image shows its result in the
    // layer's or the mask's own pixels until OK, and a picture saved now would keep what was never confirmed
    if (!(await cancelSideDialogs())) return false;
    // (a transform under way is applied, as before any command)
    this.tool.finish();
    if (this.tool.busy()) return false;
    // (each picture is shown as it is asked about; stopped, the one shown before comes back: a window still open
    // over it, Image Size say, works on the picture shown)
    const was = this.doc;
    const go = await aboveBusy(async () => {
      // (until none is left: one saved already is unsaved again once another is saved over its file, see giveFile in
      // io/files.ts. One not to be saved is asked about once)
      const dropped = new Set<Doc>();
      const { failed } = writes;
      for (;;) {
        const d = this.docs.find(x => x.dirty && !dropped.has(x));
        if (d) {
          if (!(await this.saveBeforeClosing(d))) return false;
          if (d.dirty) dropped.add(d);
        } else if (writes.left) {
          const hold = busy(t('app.saving'), undefined, { after: 400 });
          try { await writesOver(); } finally { hold.close(); }
        } else return writes.failed === failed;
      }
    });
    if (!go) { if (!was || this.docs.includes(was)) this.setDoc(was); return false; }
    return true;
  }

  /* ---------------- settings ---------------- */
  saveSettings() {
    this.syncConsent();
    this.settings.tools = Object.fromEntries(this.tools.map(tl => [tl.id, tl.o]));
    this.settings.tool = (this.prevTool ?? this.tool).id;
    this.settings.fg = this.fg;
    this.settings.bg = this.bg;
    try {
      localStorage.setItem('pp.settings', JSON.stringify(this.settings));
      this.consentStored = this.settings.googleFonts;
    } catch {}
  }

  /* ---------------- updates ---------------- */
  update(...flags: UpdateFlag[]) {
    for (const f of flags) this.pending.add(f);
    if (!this.raf) this.raf = requestAnimationFrame(() => this.flush());
    // (each change of a picture's saved state comes with an update; told at once, not in the next frame, which a
    // window out of sight may not get)
    this.reportCare();
  }

  /**
   * What waits for the next frame (see update) done now: afterwards nothing is left to draw. For the test access
   * (testhooks.ts), so that what it reads is the picture and the panels as they are drawn, whether or not frames come;
   * for Undo pressed in a field (onKeyDown); and for a save, which reads the picture (io/files.ts).
   */
  flushPending() {
    if (!this.raf) return;
    cancelAnimationFrame(this.raf);
    this.flush();
  }

  /** Document area changed by paint strokes since the last frame (redrawn on its own, see paintDirty). */
  private paintRect: { x: number; y: number; w: number; h: number } | null = null;
  private paintStyled = false;

  /**
   * A brush dab changed this document rectangle: only it is composited again and redrawn on screen, so
   * painting stays smooth on large pictures (a whole 11 MP picture used to be redrawn on every move). `styled`: layer
   * styles are drawn anew in it, which takes a moment at full size (see Viewport.renderPaint).
   */
  paintDirty(r: { x: number; y: number; w: number; h: number }, styled = false) {
    this.paintStyled ||= styled;
    this.doc?.invalidateRect(r);
    const p = this.paintRect;
    this.paintRect = !p ? { ...r } : {
      x: Math.min(p.x, r.x), y: Math.min(p.y, r.y),
      w: Math.max(p.x + p.w, r.x + r.w) - Math.min(p.x, r.x), h: Math.max(p.y + p.h, r.y + r.h) - Math.min(p.y, r.y),
    };
    this.update('paint');
  }

  /**
   * What is drawn next answers Undo or Redo, or a change made in a field or a list of a panel: the one that has the
   * keyboard then keeps it though it is drawn anew. (After a change made elsewhere the keys are the editor's.)
   */
  keepKeys = false;

  /** Synchronous canvas refresh (used during strokes). */
  private flush() {
    this.raf = 0;
    const p = this.pending;
    this.pending = new Set();
    const keepKeys = this.keepKeys;
    this.keepKeys = false;
    const all = p.has('all');
    const full = all || p.has('canvas');
    if (full) this.doc?.invalidate();
    const canvas = full || p.has('paint');
    if (canvas) this.layersPanel.refreshThumbs();
    const paintOnly = !full && !p.has('view') && this.paintRect;
    if (canvas || p.has('view')) {
      if (paintOnly) this.viewport.renderPaint(this.paintRect!, this.paintStyled); else this.viewport.render();
      this.navigator.render();
    }
    this.paintRect = null;
    this.paintStyled = false;
    // (another layer chosen in the Layers panel: View → Show Layer Edges frames it)
    if (canvas || p.has('view') || p.has('overlay') || (p.has('layers') && this.settings.layerEdges === true)) this.viewport.renderOverlay();
    if (this.split && (canvas || p.has('view'))) this.syncPartner();
    if (all || p.has('layers')) this.layersPanel.render(keepKeys);
    if (all || p.has('history')) this.historyPanel.render();
    if (all || p.has('tabs')) this.tabs.render();
    else if (canvas || p.has('view')) this.tabs.refreshZoom();
    if (all || p.has('options') || this.optionsbar.outdated) { this.optionsbar.render(keepKeys); this.toolbar.render(); }
    if (all || p.has('colors')) this.toolbar.renderColors();
    if (all || p.has('status') || canvas || p.has('view')) this.statusbar.render(); else this.statusbar.renderHint();
    if (all) this.menubar.render();
    // (a list chosen from in a panel, and drawn anew with it, had the keyboard: WebKit does not tell that it lost it)
    this.tool.keyboardBack();
  }

  /** Re-render everything after a language change. */
  relocalize() {
    this.menubar.render();
    void showMacMenu();
    showPageMeta();
    showBuildInTitle();
    this.update('all');
    // (the Learn window's module is loaded only with it: imported here, it would load with the editor)
    void import('./ui/guide').then(m => m.relocalizeGuide());
  }

  /* ---------------- documents ---------------- */
  /**
   * The empty tab "+" opens (the start screen, as with no picture): its place among the documents' tabs, before
   * docs[newTabAt]; null when there is none. One at most: it is shown when no document is (doc is null), the next
   * picture opened or created then takes its place; switching to another tab keeps it, as in a browser.
   */
  newTabAt: number | null = null;
  /** The empty tab is the one shown. */
  get newTabActive() { return this.newTabAt !== null && !this.doc; }

  /** The tabs in their order: the documents, and null for the empty tab. */
  tabOrder(): (Doc | null)[] {
    const o: (Doc | null)[] = [...this.docs];
    if (this.newTabAt !== null) o.splice(this.newTabAt, 0, null);
    return o;
  }

  /** The same tabs put in another order (dragged on the tab bar). */
  setTabOrder(o: (Doc | null)[]) {
    this.docs.splice(0, this.docs.length, ...o.filter((d): d is Doc => !!d));
    const i = o.indexOf(null);
    this.newTabAt = i < 0 ? null : i;
    this.update('tabs');
  }

  /** A document into the tabs at this index of docs (the empty tab stays after it when it was there). */
  private insertDoc(doc: Doc, at: number) {
    this.docs.splice(at, 0, doc);
    if (this.newTabAt !== null && at <= this.newTabAt) this.newTabAt++;
  }

  /** "+": the empty tab, made if there is none, is shown. */
  openNewTab() {
    if (!this.docs.length) return;   // (with no picture the start screen shows anyway, and no tabs)
    if (this.newTabAt === null) this.newTabAt = this.docs.length;
    this.setDoc(null);
    this.update('all');
  }

  /** The empty tab's ×: it goes (nothing to save); shown, it gives way to the tab after it, else the one before. */
  closeNewTab() {
    const i = this.newTabAt;
    if (i === null) return;
    const shown = this.newTabActive;
    this.newTabAt = null;
    if (shown) this.setDoc(this.docs[Math.min(i, this.docs.length - 1)] ?? null);
    this.update('all');
  }

  /** `after`: the document whose tab the new one comes right after (its copy), instead of last. */
  addDoc(doc: Doc, historyLabel = 'h.open', after?: Doc) {
    const at = after ? this.docs.indexOf(after) : -1;
    if (at >= 0) this.insertDoc(doc, at + 1);
    // the empty tab, when it is the one shown, gives its place to the new picture
    else if (this.newTabActive) { this.docs.splice(this.newTabAt!, 0, doc); this.newTabAt = null; }
    else this.insertDoc(doc, this.docs.length);
    doc.history.push(historyLabel);
    this.setDoc(doc);
    this.viewport.fit(true);
    // (another tab chosen by then keeps its zoom; the new picture is fitted as it is shown again)
    requestAnimationFrame(() => { if (doc.autoFit && this.doc === doc) this.viewport.fit(true); });
  }

  /** The field outside the windows that has the keyboard and gives what is typed in it once it is left, if one has. */
  private openField(): HTMLElement | null {
    const f = document.activeElement as HTMLElement | null;
    return f?.matches('.num-input, .zoom-input, .nav-pct, .layers-list .text-input') && !f.closest('.dlg') ? f : null;
  }

  /**
   * Another picture is about to be shown, or this one or the app to close: a number typed in a field and not entered
   * yet, or a layer's name, is given to the one it was typed in (left by the press that shows the other, the field gave
   * the number to that one, and the name was lost).
   */
  private leaveField() { this.openField()?.blur(); }

  setDoc(doc: Doc | null) {
    if (this.doc !== doc) this.leaveField();
    if (this.split) {
      const pane = doc === this.split.a ? this.viewportA : doc === this.split.b ? this.viewportB : null;
      if (pane) { this.activatePane(pane); return; }
      this.endCompare();
    }
    if (this.doc === doc) return;
    // a transform under way is applied (as by Enter), not lost; typed text is kept
    this.tool.finish();
    this.doc = doc;
    // the pointer's look depends on whether there is a picture (closing the last one shows the welcome screen)
    this.viewport.updateCursor();
    this.update('all');
  }

  /**
   * A document with unsaved changes, before it closes: shown, and asked about, Save being the
   * answer Enter gives (the question used to be "close without saving?", and Enter lost the work). True when it
   * may close: saved, or not to be saved. While the tool has work under way in the picture shown (a Free Transform in
   * the tab Close Others was asked on), that one stays shown: the question names the document, and Save writes it
   * from where it is, so that Cancel leaves the work under way as it was (showing the other tab would finish it).
   */
  async saveBeforeClosing(doc: Doc): Promise<boolean> {
    const shown = this.doc;
    if (this.doc !== doc && !this.tool.busy()) this.setDoc(doc);
    try {
      const a = await askSaveChanges(doc.name);
      if (a === 'cancel') return false;
      if (a === 'discard') return true;
      // (a document kept in a PSD is saved into it, as by Ctrl+S; any other through the save window, where the format is
      // chosen: a PSD beside the original JPEG, say; the picture's own name and format write over its file. Where the
      // window opens for a PSD too, one with what PhotoPane does not keep or with no file to write into, a flat file
      // saved there leaves the document unsaved: it stays open)
      try { return (await saveDoc(!keptInPsd(doc), doc, true)) && !doc.dirty; }
      // (named: of several closed one after another, it may not be the one shown)
      catch (err: any) { console.error(err); toast(`${doc.fileName ?? doc.name}: ${err?.message || err}`, 'error', 5000); return false; }
    } finally {
      // (the question, and the save window after it, took the keyboard from a text being typed in the picture that
      // stayed shown: it gets it back, so that the next key is typed, D and X among them, not taken for a shortcut)
      if (shown !== doc && this.doc === shown) this.tool.keyboardBack();
    }
  }

  /** True once the document is closed (false: its question was cancelled, or its tool's work is still under way). */
  async closeDoc(doc: Doc): Promise<boolean> {
    // what the tool has under way is finished first, so that a transform counts as a change to save; a question
    // it asks on the way (rasterize the type?) is answered before the picture can close
    if (!this.docs.includes(doc)) return true;
    if (doc === this.doc) { this.leaveField(); this.tool.finish(); if (this.tool.busy()) return false; }
    if (doc.dirty && !(await this.saveBeforeClosing(doc))) return false;
    // (closed meanwhile, while the question was open: nothing more to close)
    if (!this.docs.includes(doc)) return true;
    forgetLayerRead();
    forgetSharp();
    emptyPool();
    // (the other pane of Compare closing: the one shown stays, and what the tool has under way there goes on)
    if (this.split && (doc === this.split.a || doc === this.split.b)) this.endCompare(doc === this.doc);
    if (doc === this.doc) this.tool.cancel();
    const k = this.tabOrder().indexOf(doc), i = this.docs.indexOf(doc);
    this.docs.splice(i, 1);
    if (this.newTabAt !== null && this.newTabAt > i) this.newTabAt--;
    // (no picture left: the start screen, without tabs)
    if (!this.docs.length) this.newTabAt = null;
    // the tab after it is shown, else the one before (the empty tab, maybe)
    if (this.doc === doc) { const o = this.tabOrder(); this.doc = null; this.setDoc(o[Math.min(k, o.length - 1)] ?? null); }
    // (another tab closed, with its cross perhaps, whose click took the keyboard: a text being typed in the picture shown
    // gets it back, so that the next key is typed, not taken for a shortcut)
    else this.tool.keyboardBack();
    // setDoc(null) changes nothing when the last picture closes (doc is already null): the pointer here
    this.viewport.updateCursor();
    this.update('all');
    return true;
  }

  private closingOthers = false;
  /**
   * The tab menu's Close Others: every tab but `keep` (a document's, or null for the empty tab) closes, in the tabs'
   * order. `keep` is shown from the start, so nothing else flashes by; a document with unsaved changes is shown and
   * asked about in its turn, as when it is closed alone (Save, Don't Save, Cancel), and Cancel stops there: the tabs
   * before it are closed already, it and those after it stay.
   */
  async closeOtherTabs(keep: Doc | null) {
    if (this.closingOthers || (keep ? !this.docs.includes(keep) : this.newTabAt === null)) return;
    // (what the tool has under way is finished first, as before any tab closes, when its picture is one of those
    // that go; in the picture that stays it goes on, as when the other tabs are closed with their crosses)
    if (keep !== this.doc) {
      this.tool.finish();
      if (this.tool.busy()) return;
    }
    this.closingOthers = true;
    try {
      this.setDoc(keep);
      for (const d of this.tabOrder()) {
        if (d === keep) continue;
        if (!d) { this.closeNewTab(); continue; }
        if (!(await this.closeDoc(d))) return;
        // (the question showed that document, and closing it its neighbour)
        if (keep ? this.docs.includes(keep) : this.newTabAt !== null) this.setDoc(keep);
      }
    } finally { this.closingOthers = false; }
  }

  /**
   * The tab menu's Duplicate: a copy of the document in a tab of its own, right after it, and shown. The picture as it
   * is now (see duplicateDoc in core/document.ts), named as a copy, with a History of its own that starts here; it has
   * no file and is not saved yet. The original, its file and its unsaved changes stay as they are.
   */
  duplicateDoc(src: Doc) {
    if (!this.docs.includes(src)) return;
    // (a transform under way in it is applied first, as before a command: the copy is of the picture as it leaves it)
    if (src === this.doc && this.tool.busy()) { this.tool.finish(); if (this.tool.busy()) return; }
    const copy = duplicateDoc(src, t('app.compareCopy', src.name));
    keepExpanded(src, copy);
    this.addDoc(copy, 'h.duplicateDoc', src);
  }

  /* ---------------- compare ---------------- */
  /**
   * Split the view in two: the right pane gets an independent copy of the document with its whole history,
   * so each side can step back in history or be edited on its own. Zoom and position follow the active side.
   */
  startCompare() {
    const a = this.doc;
    if (!a || this.split) return;
    this.tool.finish();
    const center = this.viewport.toDoc(this.viewport.w / 2, this.viewport.h / 2);
    const b = cloneDoc(a, t('app.compareCopy', a.name));
    keepExpanded(a, b);
    this.insertDoc(b, this.docs.indexOf(a) + 1);
    this.split = { a, b };
    this.viewportA.bound = a;
    this.viewportB.bound = b;
    this.viewportB.el.classList.remove('hidden');
    this.viewportsEl.classList.add('split');
    this.viewport = this.viewportA;
    this.markActivePane();
    this.afterLayout(() => { for (const vp of [this.viewportA, this.viewportB]) if (vp.doc?.autoFit) vp.fit(true); else vp.centerOn(center); this.update('all'); });
    this.update('all');
  }

  /**
   * Back to one view; both documents stay open as tabs. `finish` false: what the tool has under way in the active
   * pane's picture goes on (the other pane's document is closing, the active one stays shown).
   */
  endCompare(finish = true) {
    if (!this.split) return;
    if (finish) this.tool.finish();
    const center = this.viewport.toDoc(this.viewport.w / 2, this.viewport.h / 2);
    const keep = this.viewport.bound;
    this.split = null;
    this.viewportA.bound = null;
    this.viewportB.bound = null;
    this.viewportB.el.classList.add('hidden');
    this.viewportsEl.classList.remove('split');
    this.viewport = this.viewportA;
    this.doc = keep ?? this.doc;
    this.markActivePane();
    // (what the tool goes on with was in the right pane perhaps: the text being typed there)
    this.tool.paneMoved();
    this.afterLayout(() => { if (this.doc?.autoFit) this.viewport.fit(true); else this.viewport.centerOn(center); this.update('all'); });
    this.update('all');
  }

  /** Make a Compare pane the active one (its document becomes the current document). */
  activatePane(vp: Viewport) {
    if (!this.split || vp === this.viewport) return;
    this.leaveField();
    this.tool.finish();
    this.viewport = vp;
    this.doc = vp.bound;
    this.markActivePane();
    this.update('all');
  }

  private markActivePane() {
    this.viewportA.el.classList.toggle('pane-active', !!this.split && this.viewport === this.viewportA);
    this.viewportB.el.classList.toggle('pane-active', !!this.split && this.viewport === this.viewportB);
  }

  /**
   * The inactive pane follows the active one's zoom and position. When one side was resampled (upscaled 2× or
   * 4×, Image Size), it is shown at the zoom that makes both pictures the same size on screen, so they still
   * match point for point. It goes by Doc.scaleX/scaleY, not by the sizes: a crop to half is no 2×
   * enlargement. Stretched unevenly, the zoom matches the two directions on average (geometric, so switching
   * panes gives back the same zoom).
   */
  private syncPartner() {
    const s = this.split!;
    const other = this.viewport === this.viewportA ? this.viewportB : this.viewportA;
    const d = this.doc, od = other.doc;
    if (d && od && (d === s.a || d === s.b)) {
      const k = Math.sqrt((od.scaleX / d.scaleX) * (od.scaleY / d.scaleY)) || 1;
      od.zoom = d.zoom / k; od.panX = d.panX; od.panY = d.panY; od.autoFit = d.autoFit; od.fitted = true;
      od.viewW = d.viewW; od.viewH = d.viewH;
    }
    other.render();
    other.renderOverlay();
  }

  private afterLayout(fn: () => void) { requestAnimationFrame(() => requestAnimationFrame(fn)); }

  /**
   * Jump in history. When the document size changed: a resample alone (an upscale undone or redone: the size
   * changed exactly as the resample factor did) keeps the zoom and the middle of the view; anything else (a crop,
   * a canvas size or rotation, a crop to an exact size in pixels, several steps at once) refits a picture fitted to
   * the window (never past 100 %) and otherwise keeps the zoom and centres the picture.
   */
  historyGo(fn: (d: Doc) => void) {
    const d = this.doc;
    if (!d) return;
    this.keepKeys = true;
    // a tool's work under way (a transform, a stroke) is only cancelled, as by Esc: the step before it stays
    // (it was undone too, and a layer just pasted to be scaled went with the transform)
    if (this.tool.busy()) { this.tool.cancel(); return; }
    this.tool.cancel();
    const w = d.width, h = d.height, sx = d.scaleX, sy = d.scaleY, step = d.history.entries[d.history.index];
    fn(d);
    // (composited anew from here on, not from the next frame: Ctrl+S pressed before it wrote the picture as it was)
    d.invalidate();
    // (guides alone undone or redone: a change to save only where the file keeps them, see guidesEdited)
    if (keepsGuides(d) || !d.history.samePicture(step, d.history.entries[d.history.index])) d.dirty = true;
    if (d.width !== w || d.height !== h) {
      const kx = d.scaleX / sx, ky = d.scaleY / sy;
      const resample = Number.isFinite(kx) && Number.isFinite(ky) && kx > 0 && ky > 0 && (kx !== 1 || ky !== 1)
        && Math.abs(d.width - w * kx) <= 1 && Math.abs(d.height - h * ky) <= 1;
      // (a picture fitted to the window is fitted again, a resample too)
      if (resample && !d.autoFit) this.viewport.keepView(kx, ky, d);
      else if (d.autoFit) this.viewport.fit(true);
      else this.viewport.centerPicture();
    }
    this.update('canvas', 'layers', 'history', 'overlay', 'tabs');
    // (the Type tool's options show the text's own size, font and the rest; another tool's stay as they are, with a
    // slider open in them)
    if (this.tool.id === 'text') this.update('options');
  }

  /**
   * The guides of a document were changed by hand (added, moved, removed, or cleared): a History step of their own,
   * which changes nothing else, whatever a tool or a correction window has under way (see History.pushGuides).
   * A PSD keeps its guides, so a picture kept in one has unsaved changes once its guides change.
   */
  guidesEdited(d: Doc, label = 'h.moveGuide') {
    const snap = d.history.entries[d.history.index]?.snap;
    const sameAxis = (k: 'h' | 'v') => {
      const a = snap?.guides?.[k], b = d.guides[k];
      if (!a || a.length !== b.length) return false;
      const ac = snap?.guideColors?.[k], bc = d.guideColors[k];
      for (let i = 0; i < b.length; i++) {
        if (a[i] !== b[i] || !sameGuideColor(ac?.[i], bc?.[i])) return false;
      }
      return true;
    };
    if (sameAxis('h') && sameAxis('v')) return;
    d.history.pushGuides(label);
    if (keepsGuides(d)) d.dirty = true;
    this.update('history', 'overlay', 'tabs');
  }

  /**
   * Record a history step for the current document (or the one a long operation started on). `shown`: the picture on
   * screen is already as the step leaves it (a brush stroke, composited and drawn part by part as it was painted):
   * composited and drawn again as a whole, it cost a pause after every stroke on a large picture.
   */
  commit(label: string, d: Doc | null = this.doc, shown = false) {
    if (!d) return;
    d.history.push(label);
    d.dirty = true;
    if (shown && d === this.doc) { this.update('layers', 'history', 'tabs'); return; }
    // composited anew when drawn: the current picture would be anyway, and another one (the other side of
    // Compare, or the one left by Compare's pane switch) must not keep a cached preview
    d.invalidate();
    this.update('canvas', 'layers', 'history', 'tabs');
  }

  /* ---------------- tools ---------------- */
  private prevTool: Tool | null = null;
  /** The tool chosen on the toolbar: the one in hand, or under a temporary one (free transform etc.) the one it gives way back to. */
  get baseTool(): Tool { return this.prevTool ?? this.tool; }

  /** Temporarily switch to a tool that is not on the toolbar (free transform etc.). */
  pushTool(tl: Tool) {
    // (an open popup menu goes with the tool it was made for, here and below)
    closeContextMenu();
    this.prevTool = this.tool;
    this.tool.deactivate();
    this.tool = tl;
    tl.activate();
    this.viewport.updateCursor();
    this.update('options', 'overlay', 'status');
  }

  popTool() {
    const p = this.prevTool;
    this.prevTool = null;
    if (!p) return;
    closeContextMenu();
    this.tool = p;
    p.activate();
    this.viewport.updateCursor();
    this.update('options', 'overlay', 'status');
  }

  setTool(id: string) {
    const tl = this.tools.find(x => x.id === id);
    if (!tl) return;
    if (!tl.implemented) { toast(`${t(tl.nameKey)}: ${t('app.soon')}`); return; }
    if (tl === this.tool) return;
    closeContextMenu();
    this.prevTool = null;
    this.tool.deactivate();
    this.tool = tl;
    tl.activate();
    this.saveSettings();
    this.viewport.updateCursor();
    this.update('options', 'overlay', 'status');
  }

  setColor(which: 'fg' | 'bg', c: RGB) {
    this[which] = { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
    this.colorsChanged(which === 'fg');
  }

  /** The foreground and background colours change places (X, the toolbar's arrows). */
  swapColors() {
    const f = this.fg;
    this.fg = this.bg; this.bg = f;
    this.colorsChanged(true);
  }

  /** Black foreground, white background (D, the toolbar's button). */
  resetColors() {
    this.fg = { ...BLACK }; this.bg = { ...WHITE };
    this.colorsChanged(true);
  }

  /**
   * The user has changed the foreground or background colour (every such change comes here): kept, the toolbar's
   * squares redrawn, and the tool told, as it may work in them (Shape fills with the one and strokes with the other,
   * the text being edited is in the foreground colour). `fg`: the foreground colour was set, perhaps to the colour it
   * had (a pick of the same colour is still a pick).
   */
  private colorsChanged(fg: boolean) {
    this.saveSettings();
    this.update('colors');
    this.tool.colorsChanged(fg);
  }

  /** Where painting tools draw: active layer pixels or its mask. */
  paintTarget(): PaintTarget | null {
    const d = this.doc;
    const l = d?.active;
    if (!d || !l) return null;
    if (d.editMask && l.mask) return { layer: l, surface: l.mask, isMask: true };
    if (l.isGroup) { toast(t('app.groupSelected')); return null; }
    if (l.kind === 'text') { this.askRasterize(); return null; }
    return { layer: l, surface: l.content, isMask: false };
  }

  /** Command currently starting (lets an action resume after a confirmation such as rasterizing). */
  private startingCmd: string | null = null;
  private rasterAsking = false;

  /**
   * A pixel operation hit a type layer. Ask before rasterizing: it is usually a mistake
   * (the wrong layer is selected). After confirmation the layer is rasterized as its own history step and
   * the command that asked is run again; a tool action (brush stroke…) is simply repeated by the user.
   */
  askRasterize() {
    const d = this.doc, l = d?.active;
    if (!d || !l || l.kind !== 'text' || this.rasterAsking) return;
    const retry = this.startingCmd;
    this.rasterAsking = true;
    confirmDialog(t('app.rasterizeAsk'), t('cmd.rasterize')).then(ok => {
      this.rasterAsking = false;
      if (!ok || this.doc !== d || d.active !== l || l.kind !== 'text') return;
      l.kind = 'raster'; l.text = null; l.touch();
      this.commit('cmd.rasterize');
      if (retry) this.run(retry);
    });
  }

  /* ---------------- commands & keys ---------------- */
  register(c: Command) { this.commands.set(c.id, c); }

  /** Commands that only change the view: available while correction/filter windows are open. */
  // (the settings too: the language changes with correction windows open, and a transform under way waits; and
  // clearing the recent files list, which touches no picture)
  static readonly VIEW_COMMANDS = new Set(['zoomIn', 'zoomOut', 'fit', 'actual', 'rulers', 'showGuides', 'layerEdges', 'snap', 'resetLayout', 'shortcuts', 'about', 'reportProblem', 'settings', 'metadata', 'checkUpdates', 'clearRecent']);
  /** Correction and filter windows: different ones combine (the adjustment chain), each once. */
  static readonly CHAIN_COMMANDS = new Set([
    'enhance', 'levels', 'curves', 'hslMixer', 'toning', 'gaussian', 'unsharp', 'noise', 'motionBlur', 'radialBlur', 'surfaceBlur', 'highPass', 'dehaze',
    'denoise', 'glow', 'chromatic', 'pixelate', 'halftone', 'sepia', 'posterize', 'threshold', 'emboss', 'gradientMap', 'lut',
    'desaturate', 'invert', 'findEdges',
  ]);
  /** While side windows are open: only viewing, and other correction/filter windows (an open one is pointed at). */
  commandLocked(id: string) {
    const open = sideDialogs();
    if (!open.length || App.VIEW_COMMANDS.has(id) || open.some(d => d.key === id)) return false;
    return !(App.CHAIN_COMMANDS.has(id) && open.every(d => d.chain));
  }

  /**
   * Commands that do not wait for a picture just pasted or dropped (see ask): what touches no layer, and what a browser
   * lets a page do only straight from the user's action (the clipboard, its file windows).
   */
  private static readonly AT_ONCE = new Set([...App.VIEW_COMMANDS, 'new', 'newFromClipboard', 'open', 'place', 'save', 'saveAs', 'export', 'batch', 'print', 'close', 'copy', 'copyMerged', 'cut', 'paste', 'compare', 'guide']);

  /**
   * A command by its key or from the menu bar. While a large picture just pasted or dropped is still being read it waits
   * for it: Ctrl+T then is for that one, not for the layer chosen until it is there.
   */
  ask(id: string) { if (App.AT_ONCE.has(id) || !oncePlaced(() => this.run(id))) this.run(id); }

  /** `goesOn`: the tool's work under way is not finished (see saveKeys). */
  run(id: string, goesOn = false) {
    const c = this.commands.get(id);
    if (!c) { toast(t('app.soon')); return; }
    // the same window again: point at it; an edit that cannot join the open windows: point at them
    if (sideDialogs().some(d => d.key === id)) { nudgeSideDialog(id); return; }
    if (this.commandLocked(id)) { nudgeSideDialog(); return; }
    if (c.enabled && !c.enabled()) return;
    // a command finishes what the tool has under way (a transform is applied as by Enter); a question asked on
    // the way (rasterize the type?) holds the command back until it is answered
    // (what only changes the view or shows something, Help's windows and the update check, leaves the tool's
    // work as it is; undo cancels it)
    if (!goesOn && this.tool.busy() && !App.VIEW_COMMANDS.has(id) && !['undo', 'redo', 'guide'].includes(id)) {
      this.tool.finish();
      if (this.tool.busy()) return;
      // (what was finished may have taken away what the command needs: a transform that moved the selection off)
      if (c.enabled && !c.enabled()) return;
    }
    this.startingCmd = id;
    let res: unknown;
    try { res = c.run(); }
    catch (err: any) { console.error(err); toast(`${t('app.error')}: ${err?.message || err}`, 'error', 5000); }
    finally { this.startingCmd = null; }
    Promise.resolve(res).catch(err => { console.error(err); toast(`${t('app.error')}: ${err?.message || err}`, 'error', 5000); });
  }

  static comboFromEvent(e: KeyboardEvent): string {
    let k = e.code;
    if (k.startsWith('Key')) k = k.slice(3);
    else if (k.startsWith('Digit')) k = k.slice(5);
    else if (k.startsWith('Numpad')) k = ({ NumpadAdd: '=', NumpadSubtract: '-', NumpadEnter: 'Enter' } as any)[k] ?? k.slice(6);
    else k = ({ BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.' } as any)[k] ?? k;
    const parts: string[] = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    parts.push(k);
    return parts.join('+');
  }

  /**
   * Ctrl+S and Ctrl+Shift+S, seen before anything on the page. In the text being typed, the fields of the options bar
   * and the panels, and Learn, which all keep their keys to themselves, they save as File → Save and Save As do. The
   * field is left for a moment, which applies what was typed in it, and has the keyboard again after. A text being typed
   * becomes a step as it is so far and goes on, its caret where it was; what else the tool has under way is finished by
   * the command. A window the save opens has the keyboard while it is open, then the field or the text again. (Elsewhere
   * the keys come to onKeyDown.) With a window open that holds the editor nothing is saved. The browser's own window for
   * saving the page opens nowhere.
   */
  private saveKeys(e: KeyboardEvent) {
    const combo = App.comboFromEvent(e), id = combo === 'Ctrl+S' ? 'save' : combo === 'Ctrl+Shift+S' ? 'saveAs' : null;
    if (!id) return;
    e.preventDefault();
    if (dialogOpen()) return;
    const tgt = e.target as HTMLElement, field = !!tgt.closest?.('input, textarea, select, [contenteditable="true"], .dlg');
    if (field) tgt.blur();
    const goesOn = this.tool.stepSoFar();
    if (!field && !goesOn) return;
    e.stopPropagation();
    closeContextMenu();
    // (a panel drawn anew for what was typed gives the keyboard to the field in the place of this one)
    if (field) { tgt.focus({ preventScroll: true }); this.flushPending(); }
    const at = field ? document.activeElement as HTMLElement | null : null;
    this.run(id, goesOn);
    onceNoneOpen(() => {
      const now = document.activeElement, free = !now || now === document.body || !!now.closest('.dlg-overlay.closing');
      if (!at?.isConnected || at === document.body) { if (goesOn) this.tool.keyboardBack(); }
      else if (free) at.focus({ preventScroll: true });
    });
  }

  private onKeyDown(e: KeyboardEvent) {
    this.viewport.updateCursorModifiers(e);
    if (dialogOpen()) return;
    const tgt = e.target as HTMLElement;
    const typing = tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.tagName === 'SELECT' || tgt.isContentEditable);
    // (Undo and Redo come through from a number field in which nothing is typed, see numberField, and from the blend list)
    if (typing && !(isUndoKey(e) && tgt.matches('.num-input, .num-pop .range, .blend-select'))) return;
    // (text selected in the window beside the picture that has the keyboard, a value in Metadata: Ctrl+C is the browser's,
    // and copies it. The text stays selected after a click on the picture or a panel, where the key copies the layer)
    if (App.comboFromEvent(e) === 'Ctrl+C' && tgt.closest?.('.dlg') && getSelection()?.toString().trim()) return;
    // (Enter and Space on a button of the layers list reached with the keyboard press it, as the browser does: not a
    // shortcut. Space with the pointer over the canvas pans all the same)
    const overCanvas = this.viewportA.pointer.inside || this.viewportB.pointer.inside;
    if ((e.key === 'Enter' || (e.key === ' ' && !overCanvas)) && tgt === this.keyFocused && document.activeElement === tgt && !e.ctrlKey && !e.metaKey && !e.altKey) { this.pressedKey = e.key; return; }
    // (held down on such a button: the list is drawn again after its press, the focus falls to the page, and the key's
    // auto-repeats reached the tool: Enter applied a crop, closed a lasso, typed line breaks into a text)
    if (e.repeat && e.key === this.pressedKey) { e.preventDefault(); return; }
    this.pressedKey = null;
    if (this.viewport.draggingGuide) { e.preventDefault(); return; }
    if (e.code === 'Space') {
      e.preventDefault();
      // (typed in a text being edited, see TextTool.keydown)
      if (this.tool.keydown(e)) return;
      if (!this.spaceDown) { this.spaceDown = true; this.viewport.updateCursor(); }
      return;
    }
    // (an arrow moves the picture just pasted, see ask)
    if (e.key.startsWith('Arrow') && oncePlaced(() => this.tool.keydown(e))) { e.preventDefault(); return; }
    // (a key the editor takes: the user is back at editing, and the button focused with the keyboard is left)
    if (this.tool.keydown(e)) { this.keyFocused = null; e.preventDefault(); return; }
    const combo = App.comboFromEvent(e);
    for (const c of this.commands.values()) {
      if (c.keys?.includes(combo)) {
        if (combo === 'Ctrl+V') return; // handled by the paste event
        e.preventDefault();
        this.keyFocused = null;
        // (Delete held down takes one layer, not one after another, and erases a selection once; held on an effect's
        // cross, it deletes that effect and nothing more)
        if (e.repeat && c.id === 'clear') return;
        // an open popup menu goes, as the menu bar's does: its items were made for what was there before
        closeContextMenu();
        this.ask(c.id);
        // (from a field: drawn now, not in the next frame, as an arrow key right after goes on from the value shown;
        // not for each repeat of the key held down, which takes a while each on a large picture)
        if (typing && !e.repeat) this.flushPending();
        return;
      }
    }
    // (with ⌘ the system's: ⌥⌘H hides the other apps)
    if (e.ctrlKey || e.metaKey || e.altKey) { if (e.altKey && !e.metaKey) e.preventDefault(); return; }
    const key = combo.replace('Shift+', '');
    // tool shortcuts: a key chooses its one tool (each tool has its own button, none are grouped under another)
    const keyed = this.tools.find(x => x.key === key);
    if (keyed) {
      e.preventDefault();
      this.keyFocused = null;
      this.setTool(keyed.id);
      return;
    }
    if (/^[XD[\]0-9]$/.test(key)) this.keyFocused = null;
    if (key === 'X') this.swapColors();
    else if (key === 'D') this.resetColors();
    else if (key === '[' || key === ']') {
      const o = this.tool.o as any;
      if (e.shiftKey && typeof o.hardness === 'number') { o.hardness = Math.max(0, Math.min(100, o.hardness + (key === ']' ? 25 : -25))); }
      else if (typeof o.size === 'number') {
        const s = o.size;
        const stepv = s < 10 ? 1 : s < 50 ? 5 : s < 100 ? 10 : s < 300 ? 25 : 50;
        o.size = Math.max(1, Math.min(MAX_BRUSH_SIZE, s + (key === ']' ? stepv : -stepv)));
      }
      this.saveSettings();
      this.update('options', 'overlay');
    } else if (/^[0-9]$/.test(key)) {
      const o = this.tool.o as any;
      if (typeof o.opacity === 'number') { o.opacity = key === '0' ? 100 : parseInt(key) * 10; this.saveSettings(); this.update('options', 'overlay'); }
    }
  }

  private onKeyUp(e: KeyboardEvent) {
    this.viewport.updateCursorModifiers(e);
    if (e.key === this.pressedKey) this.pressedKey = null;
    if (e.code === 'Space' && this.spaceDown) { this.spaceDown = false; this.viewport.updateCursor(); }
    this.tool.keyup(e);
  }
}
