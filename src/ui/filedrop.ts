/**
 * Files dragged into the window, as in Photoshop: dropped on the editing area of an open picture (the canvas and
 * the grey space around it) they are added to it as new layers; dropped on the tab bar, or anywhere else (panels,
 * tools, menus), each opens as a document of its own. With no picture open, a drop anywhere opens them.
 * While dragging, a frame shows the zone the files will go to, with a short hint.
 *
 * (The desktop app gets the same HTML5 drag events: Tauri's own file drop is switched off, dragDropEnabled in
 * tauri.conf.json.)
 */
import { app } from '../app';
import { el } from '../core/util';
import { t } from '../i18n';
import { openFiles, type PickedFile } from '../io/files';
import { recentSupported } from '../io/recent';
import { inTauri } from '../io/desktop';
import { sideDialogOpen, nudgeSideDialog } from './dialog';
import type { Viewport } from './viewport';

/** Where dropped files go: opened as documents, or added as layers to the picture of a pane. */
export type DropZone = { kind: 'open'; frame: HTMLElement } | { kind: 'layer'; pane: Viewport; frame: HTMLElement };

/** The zone under a point of the page (a drag event's target, or document.elementFromPoint). */
export function dropZoneAt(node: Node | null): DropZone {
  // (in Compare each pane is a zone of its own: its picture gets the layers; the line between them counts as the
  // active one)
  const pane = [app.viewportA, app.viewportB].find(vp => vp.el.contains(node))
    ?? (node === app.viewportA.el.parentElement ? app.viewport : undefined);
  if (pane?.doc) return { kind: 'layer', pane, frame: pane.el };
  // the tab bar, where the documents show (the start screen while it is shown, with no picture or in the empty
  // tab, which they fill)
  return { kind: 'open', frame: app.doc ? app.tabs.el : app.viewport.el };
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');

/** Files being dragged (known during the drag in Chromium; 0 where the browser does not say). */
function fileCount(dt: DataTransfer) {
  let n = 0;
  for (let i = 0; i < dt.items.length; i++) if (dt.items[i].kind === 'file') n++;
  return n;
}

export function installFileDrop(root: HTMLElement) {
  const label = el('span', { class: 'drop-zone-label' });
  const box = el('div', { class: 'drop-zone' }, label);
  root.append(box);
  let shown: { frame: HTMLElement; text: string } | null = null;

  const show = (z: DropZone, count: number) => {
    const text = t(z.kind === 'layer' ? (count > 1 ? 'drop.layers' : 'drop.layer') : (count > 1 ? 'drop.openMany' : 'drop.open'));
    if (shown?.frame === z.frame && shown.text === text) return;
    shown = { frame: z.frame, text };
    // the editing area is framed a little inside its edges, the tab bar as it is
    const strip = z.frame === app.tabs.el;
    const r = z.frame.getBoundingClientRect(), inset = strip ? 2 : 6;
    Object.assign(box.style, { left: r.left + inset + 'px', top: r.top + inset + 'px', width: r.width - inset * 2 + 'px', height: r.height - inset * 2 + 'px' });
    box.classList.toggle('strip', strip);
    box.classList.toggle('empty', !app.doc);
    label.textContent = text;
    box.classList.add('on');
    // on the tab bar the hint stands after the tabs and "+"; when the tabs fill the bar, just before "+"
    label.style.marginLeft = '';
    if (strip) {
      const plus = app.tabs.el.querySelector('.tab-add')!.getBoundingClientRect();
      let x = plus.right - r.left + 8;
      if (x + label.offsetWidth > r.width - 10) x = plus.left - r.left - label.offsetWidth - 8;
      label.style.marginLeft = Math.max(4, x - inset) + 'px';
    }
  };
  const hide = () => { shown = null; box.classList.remove('on'); };

  // only files from outside show the frame (a layer dragged in the Layers panel is not a file)
  const over = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    // a correction window open: no frame, the drop only nudges it
    if (sideDialogOpen()) { hide(); return; }
    show(dropZoneAt(e.target as Node), fileCount(e.dataTransfer!));
  };
  root.addEventListener('dragenter', over);
  root.addEventListener('dragover', over);
  // out of the window, or the drag cancelled (Esc): the browser sends dragleave with nothing to enter
  root.addEventListener('dragleave', e => { if (!root.contains(e.relatedTarget as Node | null)) hide(); });
  // over the windows outside the editor (Learn, dialogs, the busy screen) files are refused: dropped unhandled,
  // the browser (the desktop app's webview too) would open the picture in place of the editor
  const refuse = (e: DragEvent) => {
    if (!hasFiles(e) || root.contains(e.target as Node)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'none';
  };
  window.addEventListener('dragenter', refuse);
  window.addEventListener('dragover', refuse);
  window.addEventListener('drop', e => { if (hasFiles(e) && !root.contains(e.target as Node)) e.preventDefault(); });
  root.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hide();
    // a correction window previews on the current layer: finish it first
    if (sideDialogOpen()) { nudgeSideDialog(); return; }
    const files = [...e.dataTransfer!.files];
    if (!files.length) return;
    const handles = dropHandles(e.dataTransfer!, files.length);
    const z = dropZoneAt(e.target as Node);
    // (Compare: the pane dropped on becomes the active one)
    if (z.kind === 'layer') app.activatePane(z.pane);
    // a transform under way is applied first, as for a command (the layers go over it)
    if (app.tool.busy()) { app.tool.finish(); if (app.tool.busy()) return; }
    void handles.then(hs => openFiles(files.map((file, i): PickedFile => ({ file, recent: hs[i] })), z.kind === 'layer' ? 'place' : 'open'));
  });
}

/**
 * The dropped files' handles in a Chromium browser, for File → Open Recent (asked for during the drop: the items
 * are gone after it); none in other browsers and in the desktop app, which gets no paths from a drop.
 */
function dropHandles(dt: DataTransfer, count: number): Promise<any[]> {
  const items = [...dt.items].filter(i => i.kind === 'file');
  if (inTauri() || !recentSupported() || items.length !== count || !items.every(i => 'getAsFileSystemHandle' in i)) return Promise.resolve([]);
  const handle = (i: DataTransferItem) => {
    try { return (i as any).getAsFileSystemHandle().then((h: any) => (h?.kind === 'file' ? h : undefined), () => undefined); }
    catch { return undefined; }
  };
  const all = Promise.all(items.map(handle));
  // (the files open anyway, should the browser not answer)
  return Promise.race([all, new Promise<any[]>(r => setTimeout(() => r([]), 1000))]);
}
