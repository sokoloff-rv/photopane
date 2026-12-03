/**
 * Layers dragged with the Move tool onto another document's tab are copied into that document, as in Photoshop.
 * Resting on the tab a moment shows its document (the move in the source is undone then, its document left as it
 * was); letting go over that document's canvas or its tab drops the copy, centred, or with Shift at the same place,
 * as one History step of the target. Let go on a tab before its document is shown, the drag is an ordinary move
 * (the tab bar is right above the canvas: a move that overshoots copies nothing by accident).
 */
import { app } from '../app';
import type { Doc } from '../core/document';
import type { Layer } from '../core/layer';

/** How long the pointer rests on a tab before its document is shown (passing over the tabs switches nothing). */
const HOVER_MS = 500;

/** What the Move tool gives a drag that left for another document. */
export interface TabDragSource {
  /** The dragged layers (or lifted pixels) copied, at their places before the drag, the move itself undone; null: nothing to copy. */
  takeCopies(): { layers: Layer[]; label: string } | null;
  /** The copies added to the current document (centred, or at the same place), as one History step. */
  placeCopies(copies: Layer[], samePlace: boolean, label: string): void;
}

let stopCurrent: (() => void) | null = null;

/** The drag ends without a copy (the Move tool was put down: another tool taken mid-drag). */
export function stopLayerDrag() { stopCurrent?.(); }

/** A Move drag began in `src`: from now until the button is let go, another document's tab can take the layers. */
export function dragLayersToTabs(src: Doc, tool: TabDragSource) {
  stopCurrent?.();
  /** another document's tab under the pointer */
  let over: Doc | null = null;
  let timer = 0;
  /** the copies, once another document was shown (the move in the source is undone by then) */
  let taken: { layers: Layer[]; label: string } | null = null;
  /** the document shown for the drop */
  let target: Doc | null = null;

  const tabAt = (e: PointerEvent) => { const d = app.tabs.docAt(e.clientX, e.clientY); return d && d !== src ? d : null; };
  /** Over the shown document's canvas or tab, where letting go drops the copy. */
  const onTarget = (e: PointerEvent) => {
    if (!taken || !target || app.doc !== target) return false;
    if (app.tabs.docAt(e.clientX, e.clientY) === target) return true;
    const r = app.viewport.el.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom;
  };
  const show = (d: Doc) => {
    if (!taken) taken = tool.takeCopies();
    if (!taken) { stop(); return; }
    target = d;
    app.setDoc(d);
  };

  const onMove = (e: PointerEvent) => {
    if (!e.isPrimary) return;
    // (the button was let go where no pointerup came, outside the window)
    if (e.pointerType === 'mouse' && !e.buttons) { stop(); return; }
    const d = tabAt(e);
    if (d !== over) {
      over = d;
      clearTimeout(timer);
      app.tabs.markDrop(d);
      if (d && d !== app.doc) timer = window.setTimeout(() => show(d), HOVER_MS);
    }
    document.documentElement.classList.toggle('layer-drop', onTarget(e));
  };
  // (before the canvas's own pointerup, which finishes an ordinary move in the source)
  const onUp = (e: PointerEvent) => {
    if (!e.isPrimary) return;
    if (taken && onTarget(e)) tool.placeCopies(taken.layers, e.shiftKey, taken.label);
    stop();
  };
  // Esc: nothing is copied (before another document was shown, the Move tool puts the layers back itself)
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
