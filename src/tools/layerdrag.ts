/**
 * Layers dragged onto the tab bar are copied out of their document, which stays as it was: onto another document's
 * tab, into that document; onto "+" or the empty tab, into a new document made of them alone. The tab, or "+", is
 * marked as soon as the layers are over it, and takes them the moment they are let go there. The rest of the bar's
 * empty part, right over the picture, takes nothing: a move that goes a little too far up stays a move.
 *
 * Two drags end here. Layers dragged with the Move tool (dragLayersToTabs): let go on a tab, the copy lands in the
 * middle of that document, or with Shift at the same place, as one History step there, and the document is shown.
 * Resting on the tab a moment shows its document first, for those who want to see where they drop: letting go over
 * its canvas or its tab then drops the copy the same way. The move in the source is undone in both cases. And rows
 * dragged out of the Layers panel (dropPanelLayers, from the tab bar's own drop: ui/tabs.ts).
 */
import { app } from '../app';
import type { Doc } from '../core/document';
import type { Layer } from '../core/layer';
import { boundsOfLayers, copiesForOtherDoc, docNameOfLayer, docOfLayers, placeCopies, reachOfLayers } from '../core/layerdoc';
import { t } from '../i18n';
import { withLinked } from '../core/links';
import { toast } from '../ui/dialog';
import { docSizeProblem } from '../ui/docdialogs';

/** How long the pointer rests on a tab before its document is shown (passing over the tabs switches nothing). */
const HOVER_MS = 500;

/**
 * Where on the tab bar layers are let go: a document's tab; "+" ('new'), or the empty tab ('newTab', whose place the
 * new document takes), for a new document.
 */
export type TabDrop = Doc | 'new' | 'newTab';
/** A document's tab, not a place for a new document. */
export const isDocDrop = (to: TabDrop | null): to is Doc => !!to && typeof to !== 'string';

/** What the Move tool gives a drag that left for another document. */
export interface TabDragSource {
  /** The dragged layers (or lifted pixels) copied, at their places before the drag, the move itself undone; null: nothing to copy. */
  takeCopies(): { layers: Layer[]; label: string } | null;
  /** The copies (of layers of `from`) added to the current document (centred, or at the same place), as one History step. */
  placeCopies(copies: Layer[], samePlace: boolean, label: string, from: Doc): void;
}

/**
 * A new document made of the copied layers alone, as large as what they show (see docOfLayers), in a tab of its own:
 * named after the layer (several: «Untitled»), not saved yet. `inNewTab`: let go on the empty tab, it takes that tab's
 * place, as a picture opened there does. Layers without pixels make none, and a short message says so.
 */
function newDocOfLayers(src: Doc, copies: Layer[], inNewTab: boolean) {
  const b = boundsOfLayers(copies);
  if (!b) { toast(t(copies.length > 1 ? 'tabs.dropEmptyMany' : 'tabs.dropEmpty')); return; }
  // (layers lying far apart: their box, with room for their styles, may be larger than a picture can be)
  const r = reachOfLayers(copies);
  const why = docSizeProblem(b.w + 2 * r, b.h + 2 * r);
  if (why) { toast(why, 'error', 6000); return; }
  const d = docOfLayers(src, copies, (copies.length === 1 && docNameOfLayer(copies[0].name)) || t('app.untitled'))!;
  d.dirty = true;
  // (the empty tab shown, the new picture is put in its place)
  if (inNewTab && app.newTabAt !== null) app.openNewTab();
  app.addDoc(d, 'h.new');
}

/**
 * Copies of layers of `src` let go on the tab bar: into the document whose tab it was, which is shown (`place` puts
 * them into the current document, as one History step), or into a new document.
 */
function dropCopies(src: Doc, to: TabDrop, copies: Layer[], place: (copies: Layer[]) => void) {
  if (!isDocDrop(to)) { newDocOfLayers(src, copies, to === 'newTab'); return; }
  // (closed meanwhile)
  if (!app.docs.includes(to)) return;
  app.setDoc(to);
  if (app.doc === to) place(copies);
}

/**
 * Rows dragged out of the Layers panel were let go on the tab bar (ui/tabs.ts): the layers dragged (all the selected
 * ones when the row is one of them, as within the panel) are copied into that document, in its middle, as one
 * History step, or make a new document.
 */
export function dropPanelLayers(to: TabDrop) {
  const src = app.doc;
  const ids = src ? app.layersPanel.draggedLayers().map(l => l.id) : [];
  app.layersPanel.dragEnded();
  if (!src || !ids.length) return;
  // a tool's work under way (a transform) is applied first, as before a command: the layers are copied as it leaves them
  if (app.tool.busy()) { app.tool.finish(); if (app.tool.busy() || app.doc !== src) return; }
  const layers = ids.map(id => src.find(id)).filter((l): l is Layer => !!l);
  if (!layers.length) return;
  dropCopies(src, to, copiesForOtherDoc(src, layers), copies => {
    const d = app.doc!;
    placeCopies(d, copies, false, src);
    // (several: all of them selected, to be moved on together)
    if (copies.length > 1) app.layersPanel.setSelected(d, copies); else app.layersPanel.clearMulti();
    app.commit('cmd.duplicate');
  });
}

let stopCurrent: (() => void) | null = null;

/** The drag ends without a copy (the Move tool was put down: another tool taken mid-drag). */
export function stopLayerDrag() { stopCurrent?.(); }

/** A Move drag began in `src`: from now until the button is let go, the tab bar can take the layers. */
export function dragLayersToTabs(src: Doc, tool: TabDragSource) {
  stopCurrent?.();
  /** what the pointer is over on the tab bar: another document's tab, or the bar where no document's tab is */
  let over: TabDrop | null = null;
  let timer = 0;
  /** the copies, once they were taken (the move in the source is undone by then) */
  let taken: { layers: Layer[]; label: string } | null = null;
  /** the document shown for the drop, after a rest on its tab */
  let target: Doc | null = null;
  /** where the pointer last was; and where it rested when `target` was shown, while it stays there */
  let px = NaN, py = NaN;
  let rest: { x: number; y: number } | null = null;
  /** several layers, or a group, go (as the Move tool takes them: the selected ones, else the active one, and the linked ones) */
  const sel = app.layersPanel.selected(), act = src.active;
  const going = withLinked(sel.length ? sel : act ? [act] : [], src.layers);
  const many = going.length > 1 || going.some(l => l.isGroup);

  /** (the source's own tab takes nothing: let go there, the drag is an ordinary move, or nothing once the copies were taken) */
  const barAt = (e: PointerEvent): TabDrop | null => { const at = app.tabs.dropAt(e.clientX, e.clientY); return at === src ? null : at; };
  /** Over the canvas of the document shown for the drop, where letting go drops the copy too. */
  const onCanvas = (e: PointerEvent) => {
    if (!taken || !target || app.doc !== target) return false;
    const r = app.viewport.el.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
  };
  const take = () => (taken ??= tool.takeCopies());
  const show = (d: Doc) => {
    if (!take()) { stop(); return; }
    target = d;
    rest = { x: px, y: py };
    app.setDoc(d);
  };
  /**
   * What the pointer is over on the bar. Shown after a rest on its tab, the tab is scrolled into view, which can put
   * the next tab under a pointer near the bar's end: until the pointer moves, it is still on the tab it rested on.
   */
  const atBar = (e: PointerEvent): TabDrop | null => {
    if (rest && (e.clientX !== rest.x || e.clientY !== rest.y)) rest = null;
    return rest && target && app.docs.includes(target) ? target : barAt(e);
  };

  const onMove = (e: PointerEvent) => {
    if (!e.isPrimary) return;
    // (the button was let go where no pointerup came, outside the window)
    if (e.pointerType === 'mouse' && !e.buttons) { stop(); return; }
    px = e.clientX; py = e.clientY;
    const at = atBar(e);
    if (at !== over) {
      over = at;
      clearTimeout(timer);
      app.tabs.markDrop(at, many);
      if (isDocDrop(at) && at !== app.doc) timer = window.setTimeout(() => show(at), HOVER_MS);
    }
    document.documentElement.classList.toggle('layer-drop', !!at || onCanvas(e));
  };
  // (before the canvas's own pointerup, which finishes an ordinary move in the source)
  const onUp = (e: PointerEvent) => {
    if (!e.isPrimary) return;
    const at = atBar(e);
    if (at) {
      // on a marked tab, or the bar: taken at once, whether or not the tab's document is shown yet
      const got = take();
      if (got) dropCopies(src, at, got.layers, copies => tool.placeCopies(copies, e.shiftKey, got.label, src));
    } else if (taken && onCanvas(e)) tool.placeCopies(taken.layers, e.shiftKey, taken.label, src);
    stop();
  };
  // Esc: nothing is copied (before the copies were taken, the Move tool puts the layers back itself)
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (taken) { e.preventDefault(); e.stopPropagation(); }
    stop();
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', stop, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', stop);
    app.tabs.markDrop(null);
    document.documentElement.classList.remove('layer-drop');
    if (stopCurrent === stop) stopCurrent = null;
  };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', stop, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', stop);
  stopCurrent = stop;
}
