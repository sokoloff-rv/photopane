import { app } from '../app';
import { Doc, docAtStep } from '../core/document';
import type { HistoryEntry } from '../core/history';
import { newRasterLayer } from '../core/layer';
import { createCanvas, ctx2d, canvasToBlob, el, debounce } from '../core/util';
import { t } from '../i18n';
import { openDialog, toast, busy, aboveBusy, editorBlocked, dialogOpen, sideDialogOpen, nudgeSideDialog } from '../ui/dialog';
import { numberField, select, checkbox } from '../ui/controls';
import { pointerHeld } from '../ui/viewport';
import { readPsdDoc, psdComposite, docToPsd, psdHeader, PsdError } from './psd';
import { docSizeProblem } from '../ui/docdialogs';
import { extractExif, insertExif } from './exif';
import { readPpi, withPpi } from './resolution';
import { ensureDocFonts } from '../ui/fontprompt';
import { convertToSRGB } from '../core/colormgmt';
import { resampleSharp } from '../ui/resample';
import { Fmt, JPEG_NAME, baseName, fmtOf, hasLayers, isOwnFile, keptInPsd, pickedOwnFile, sameFile, saveBaseName, savesInPlace, tiedTo, typedBaseName } from './saverules';
import { rememberRecent } from './recent';

const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.psd';

export async function decodeImage(file: Blob): Promise<ImageBitmap> {
  return await createImageBitmap(file, { imageOrientation: 'from-image' } as any);
}

/**
 * `file`: none for one the desktop app is to read by its path (see fileAt);
 * `handle`: the file the document is saved back to (a path in the desktop app, a browser's file handle);
 * `recent`: only for File → Open Recent, where the document keeps none (a file dropped into a browser's window);
 * `copy`: in place of `handle`, a file to read whose document keeps none (a program's temporary copy, see openPaths);
 * `unsaved`: the picture is in no file of the user's (dragged out of a letter or a page), so closing it asks, as for one
 * pasted into a new document.
 */
export interface PickedFile { file?: File; handle?: any; recent?: any; copy?: any; unsaved?: boolean }

/** A file on the disk, in the desktop app: read as its turn to open comes, and not at all when it is open already. */
export const fileAt = (path: string): PickedFile => ({ handle: { tauriPath: path, name: path.split(/[\\/]/).pop() || path } });
async function readFileAt(h: { tauriPath: string; name: string }): Promise<File> {
  const fs = await import('@tauri-apps/plugin-fs');
  return new File([await fs.readFile(h.tauriPath)], h.name);
}

/** Open dialog: the system's own in the desktop app, else the File System Access API where there is one (files can be saved back in place). */
export async function pickFiles(multiple = true): Promise<PickedFile[]> {
  const w = window as any;
  // The desktop app: the system's own dialog, through Tauri, and the file's path, so that Save writes the picture
  // back in place with nothing more asked. (The webview's own pickers asked again on Windows, the browser's
  // "save changes to the file?" after PhotoPane's own question; on macOS their window was in English and opened
  // nothing on a double click.)
  if (inTauri()) {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ multiple, filters: [{ name: t('file.images'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'psd'] }] });
      return (Array.isArray(picked) ? picked : picked ? [picked] : []).map(fileAt);
    } catch (e) { console.warn('PhotoPane: open dialog', e); }
  }
  if (w.showOpenFilePicker) {
    try {
      const handles = await w.showOpenFilePicker({
        multiple,
        types: [{ description: 'Images', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'], 'image/vnd.adobe.photoshop': ['.psd'] } }],
      });
      return Promise.all(handles.map(async (h: any) => ({ file: await h.getFile(), handle: h })));
    } catch (e: any) { if (e?.name === 'AbortError') return []; }
  }
  return new Promise(res => {
    const input = el('input', { type: 'file', accept: IMAGE_ACCEPT, multiple }) as HTMLInputElement;
    input.addEventListener('change', () => res([...(input.files || [])].map(file => ({ file }))));
    input.click();
  });
}

type PlacedImage = { img: CanvasImageSource & { width: number; height: number }; name: string; x?: number; y?: number };

/** The documents a picture is being read for, to be placed in them; in each, the layer chosen and how many steps were made by then. */
const placing = new Map<Doc, { active: number; made: number; done: Promise<unknown> }>();
/** `work`: a picture is being read, to be placed in `d` (none: a new document) as soon as it is. */
export function whilePlacing<T>(d: Doc | null, work: Promise<T>): Promise<T> {
  if (!d) return work;
  const p = { active: d.activeId, made: d.history.made, done: Promise.allSettled([placing.get(d)?.done, work]).then(() => { if (placing.get(d) === p) placing.delete(d); }) };
  placing.set(d, p);
  return work;
}
/**
 * While a picture is being read for the document shown, and nothing has been done there since (another layer chosen, a
 * step made, the tool at work): `then` is called once it is in its place, with another document or a window opened by
 * then not at all. False when there is none.
 */
export function oncePlaced(then: () => void): boolean {
  const d = app.doc, p = d && placing.get(d);
  if (!p || p.active !== d.activeId || p.made !== d.history.made || app.tool.busy()) return false;
  // (in a task of its own: what has been read is placed right after, in this one)
  void p.done.then(() => setTimeout(() => { if (app.doc === d && !dialogOpen()) then(); }));
  return true;
}

/** The file of each document as this tab read it or wrote it last (see stampOf). */
const onDisk = new WeakMap<Doc, string>();
/**
 * What tells a file from the one it was before: when it was changed, and its size; empty where that is not known. `read`:
 * the file as a browser has read it.
 */
async function stampOf(h: any, read?: File): Promise<string> {
  try {
    if (h.tauriPath) {
      const { mtime, size } = await (await import('@tauri-apps/plugin-fs')).stat(h.tauriPath);
      return `${mtime?.getTime()} ${size}`;
    }
    const { lastModified, size } = read ?? await h.getFile();
    return `${lastModified} ${size}`;
  } catch { return ''; }
}

/** Whether a document's file is another than this tab read or wrote. */
async function changedOnDisk(d: Doc): Promise<boolean> {
  const other = async () => { const was = onDisk.get(d), now = was && await stampOf(d.fileHandle); return !!now && now !== was; };
  if (!(await other())) return false;
  // (looked at again once the saves under way, its own perhaps, are over)
  let changed = false;
  await inTurn(async before => { changed = await other(); return before; });
  return changed;
}

/** Layers that the document's file does not have: a flat picture was saved from them (see flattenAgreed). */
const onlyInTab = (d: Doc) => !keptInPsd(d) && hasLayers(d.history);

/**
 * The file of a document with unsaved changes, or with layers the file does not have, asked for again, has changed on the disk: its tab, shown, stays as it is
 * (Enter, Esc), or the file's new version is opened in it (true), the changes lost.
 */
const askReopen = (d: Doc) => aboveBusy(() => new Promise<boolean>(res => {
  app.setDoc(d);
  const reopen = el('button', { class: 'btn' }, t('dlg.reopen.ok'));
  const dlg = openDialog({
    title: 'PhotoPane', body: el('p', { class: 'dlg-text' }, t(d.dirty || !onlyInTab(d) ? 'dlg.reopen.text' : 'dlg.reopen.layers', d.fileName || d.name)),
    okLabel: t('dlg.reopen.keep'), cancelLabel: null, width: 440, extraButtons: [reopen],
    onOk: () => res(false), onCancel: () => res(false),
  });
  reopen.addEventListener('click', () => { res(true); dlg.close(); });
}));

/** A document's changed file, read again as `d`, takes its place: its tab, and its zoom where the size is the same. */
function reopenAs(old: Doc, d: Doc) {
  // (what the tool has under way goes with the changes)
  if (old === app.doc) app.tool.cancel();
  d.fileHandle = old.fileHandle;
  app.addDoc(d, 'h.open', old);
  const { zoom, panX, panY, fitted, autoFit, viewW, viewH } = old;
  if (d.width === old.width && d.height === old.height) Object.assign(d, { zoom, panX, panY, fitted, autoFit, viewW, viewH });
  old.dirty = false;
  void app.closeDoc(old);
  toast(t('app.reopened', d.fileName!), 'info', 4000);
}

let adding: Promise<unknown> = Promise.resolve();
/**
 * A document read from a file (as `stamp` tells it) gets its tab, unless the file has one by now: asked for twice while it
 * was being read, or another document saved over it meanwhile. That document then; undefined once this one is added, or has
 * taken the place of the one read before the file changed. One at a time: files are read side by side, and two readings of
 * one file may end together.
 */
function addUnlessOpen(d: Doc, handle: any, stamp: string): Promise<Doc | undefined> {
  const done = adding.then(async () => {
    const [has] = await tiedTo(handle, app.docs);
    if (has && !(await changedOnDisk(has))) return has;
    // (what a tool has under way is unsaved work too)
    if (has && (has.dirty || onlyInTab(has) || (has === app.doc && app.tool.busy())) && !(await askReopen(has))) return has;
    onDisk.set(d, stamp);
    if (has) reopenAs(has, d); else app.addDoc(d);
  });
  adding = done.catch(() => {});
  return done;
}

/**
 * Opens files as documents, each in a tab of its own, or adds them as layers to the document shown (`place`). A file a
 * document is tied to already is not opened again: its tab is shown, the document in it as it is, and a message says so.
 * (Two tabs of one file wrote over each other's changes unseen.) One that has changed on the disk since is read again into
 * its tab; with unsaved changes there, asked about first.
 */
export async function openFiles(files: (File | PickedFile)[], mode: 'open' | 'place', into = app.doc) {
  // pictures placed into a document are read first and added together, as one step; they go into the one shown when
  // this was asked for (`into`), even if another tab was chosen while they were being read: that one stays shown
  const target = mode === 'place' ? into : null;
  const placed: PlacedImage[] = [];
  // the documents open before, those of them whose files were asked for, and the one to show: the last file's, open
  // already or not (null: the last one opened, which is shown)
  const before = new Set(app.docs), already = new Set<Doc>();
  let show: Doc | null = null;
  // (read, its file has a tab: one opened meanwhile was shown then, and is not shown again over what is done since)
  // (`asked`: the one whose changed file was read again, left as it is by the answer)
  const openedMeanwhile = (has: Doc | undefined, asked?: Doc) => {
    if (!has) show = null;
    else if (before.has(has)) { if (has !== asked) already.add(has); show = has; }
    return !!has;
  };
  for (const item of files) {
    const handle = item instanceof File ? undefined : item.handle;
    const at = item instanceof File ? undefined : handle ?? item.copy;
    const recent = item instanceof File ? undefined : item.handle ?? item.recent;
    const name = item instanceof File ? item.name : item.file?.name ?? at.name;
    const unsaved = !(item instanceof File) && !!item.unsaved;
    let hold: { close(): void } | null = null;
    try {
      const [has] = target ? [] : await tiedTo(at, app.docs);
      // (its tab may be read anew: the editor takes nothing until that is done, as in openPaths, which holds it already)
      if (has && !editorBlocked()) hold = busy(t('app.opening'), undefined, { after: 400 });
      if (has && !(await changedOnDisk(has))) {
        // (one given twice in the same lot has just been opened)
        if (before.has(has)) already.add(has);
        show = has;
        rememberRecent(recent);
        continue;
      }
      const stamp = target ? '' : await stampOf(at, item instanceof File ? item : item.file);
      const f = item instanceof File ? item : item.file ?? await readFileAt(at);
      if (/\.psd$/i.test(f.name)) {
        const buf = await f.arrayBuffer();
        // (a picture larger than a canvas holds is not read at all)
        const head = psdHeader(buf);
        const tooBig = head && docSizeProblem(head.width, head.height);
        if (tooBig) throw new PsdError('size', tooBig);
        if (target) { placed.push({ img: psdComposite(buf), name: baseName(f.name) }); continue; }
        const { doc: d, notice } = readPsdDoc(buf, baseName(f.name));
        d.fileName = f.name;
        d.fileHandle = handle || null;
        d.dirty = unsaved;
        if (openedMeanwhile(await addUnlessOpen(d, at, stamp), has)) continue;
        rememberRecent(recent);
        ensureDocFonts(d);
        if (notice?.kind === 'flat') toast(t('psd.note.flat', f.name), 'info', 8000);
        else if (notice?.kind === 'pixels') {
          const names = notice.layers.slice(0, 3).map(n => t('psd.note.layer', n)).join(', ') + (notice.layers.length > 3 ? ', …' : '');
          toast(t('psd.note.pixels', f.name, names), 'info', 8000);
        }
        continue;
      }
      const bmp = await decodeImage(f);
      if (target) placed.push({ img: bmp, name: baseName(f.name) });
      else {
        const d = Doc.fromImage(baseName(f.name), bmp);
        d.root.children[0].name = t('layers.background');
        d.fileName = f.name;
        d.fileHandle = handle || null;
        d.dirty = unsaved;
        if (JPEG_NAME.test(f.name)) d.exif = extractExif(await f.arrayBuffer());
        // (what a JPEG or PNG states comes in its first segments)
        d.ppi = readPpi(await f.slice(0, 1 << 20).arrayBuffer()) ?? d.ppi;
        if (openedMeanwhile(await addUnlessOpen(d, at, stamp), has)) continue;
        rememberRecent(recent);
      }
    } catch (e) {
      // (what went wrong in full for the console, a report can carry it; in plain words for the user)
      console.error(`PhotoPane: cannot open "${name}"`, e);
      if (e instanceof PsdError) toast(openFailure(name, e), 'error', 8000);
      else toast(`${t('app.openFailed')}: ${name}`, 'error');
    } finally { hold?.close(); }
  }
  if (show && app.docs.includes(show)) app.setDoc(show);
  // (not one closed while the others were being read)
  const names = [...already].filter(d => app.docs.includes(d)).map(d => d.fileName ?? d.name);
  if (names.length) {
    toast(names.length === 1 ? t('app.alreadyOpen', names[0]) : t('app.alreadyOpenMany', names.slice(0, 3).join(', ') + (names.length > 3 ? ', …' : '')), 'info', 4000);
  }
  // (closed meanwhile: nothing is placed)
  if (placed.length && target && app.docs.includes(target)) placeImages(target, placed, 'h.place');
  for (const p of placed) if (p.img instanceof ImageBitmap) p.img.close();
}

/** Why a PSD could not be opened, said in plain words. */
function openFailure(name: string, e: PsdError): string {
  if (e.reason === 'mode') return t('psd.err.mode', name, t('psd.mode.' + e.detail));
  if (e.reason === 'size') return t('psd.err.size', name, e.detail);
  return t('psd.err.' + e.reason, name);
}

/** Add images as new layers, each centered in the document (or at its x,y) above the one before: one history step. */
function placeImages(d: Doc, items: PlacedImage[], label: string) {
  for (const { img, name, x, y } of items) {
    const l = newRasterLayer(name, img.width, img.height,
      x ?? Math.round((d.width - img.width) / 2), y ?? Math.round((d.height - img.height) / 2));
    l.content.ctx.drawImage(img, 0, 0);
    d.add(l);
  }
  d.picked = new Set();
  app.commit(label, d);
  // (another one still being read: this layer is the one chosen until it is there)
  const p = placing.get(d);
  if (p) { p.active = d.activeId; p.made = d.history.made; }
}

/**
 * A picture pasted, once it is read: a layer of the document shown when it was pasted, though another tab is chosen by
 * now (that one closed meanwhile: of none), at its place if it was copied in PhotoPane; with no picture open then, a new
 * document (or a layer of the one made meanwhile by the paste before it).
 */
export async function pastePicture(read: Promise<ImageBitmap | null>) {
  const had = [...app.docs], shown = app.doc;
  const img = await read;
  if (!img) return;
  const d = shown ?? (app.doc && !had.includes(app.doc) ? app.doc : null);
  if (!d) { newDocFromPaste(img); return; }
  if (!app.docs.includes(d)) return;
  // prefer internal clipboard position if it is the same image
  const ic = internalCopyOf(img, d);
  placeImages(d, [{ img: ic?.canvas ?? img, name: t('layers.layer'), x: ic?.x, y: ic?.y }], 'h.paste');
}

export async function handlePaste(e: ClipboardEvent) {
  const tgt = e.target as HTMLElement;
  if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA')) return;
  // a window is open (a correction previews on the current layer): nothing is pasted behind it
  if (dialogOpen()) { if (sideDialogOpen()) nudgeSideDialog(); return; }
  // a transform under way is applied first, as by Edit → Paste (the pasted layer went under it, and its step
  // was saved with the transformed layer's mask switched off)
  if (app.tool.busy()) { app.tool.finish(); if (app.tool.busy()) { e.preventDefault(); return; } }
  const cd = e.clipboardData;
  const items = [...(cd?.items || [])];
  const imgItem = items.find(i => i.type.startsWith('image/'));
  e.preventDefault();
  // (a picture copied in PhotoPane still being written into the system clipboard is pasted, not the one before it)
  if (imgItem && (!app.doc || !ownCopyFirst('image'))) {
    const file = imgItem.getAsFile();
    if (!file) return;
    await pastePicture(whilePlacing(app.doc, decodeImage(file)));
    return;
  }
  const held: Held = imgItem ? 'image' : items.length || cd?.types?.length || cd?.files?.length ? 'other' : 'nothing';
  if (app.clipboard && app.doc && ownCopyFirst(held)) {
    const ic = app.clipboard;
    const same = ic.docW === app.doc.width && ic.docH === app.doc.height;
    placeImages(app.doc, [{ img: ic.canvas, name: t('layers.layer'), x: same ? ic.x : undefined, y: same ? ic.y : undefined }], 'h.paste');
  }
}

/**
 * A new document of a pasted picture, not saved yet: the picture is in no file, and closing asks about it. One copied in
 * PhotoPane keeps the resolution of the document it came from.
 */
export function newDocFromPaste(img: CanvasImageSource & { width: number; height: number }) {
  const d = Doc.fromImage(t('app.untitled'), img);
  d.root.children[0].name = t('layers.layer') + ' 1';
  const ic = internalCopyOf(img);
  if (ic) d.ppi = ic.ppi;
  d.dirty = true;
  app.addDoc(d, 'h.new');
}

/** Pixels read at a time when two pictures are compared (a band of rows: a large picture is not held twice over). */
const BAND = 1 << 21;
/**
 * Whether two pictures of one size have the same pixels, every one of them: each colour within three levels once
 * multiplied by its opacity (a nearly transparent colour, rounded the most on its way through the system clipboard,
 * counts only as much as it shows), each opacity within three. Stops at the first difference.
 */
function samePixels(a: CanvasImageSource & { width: number; height: number }, b: CanvasImageSource): boolean {
  const w = a.width, h = a.height, rows = Math.max(1, Math.min(h, Math.floor(BAND / w)));
  const ca = createCanvas(w, rows), cb = createCanvas(w, rows);
  // (read on the CPU, both alike: the same pixels taken from both)
  const ga = ca.getContext('2d', { willReadFrequently: true })!, gb = cb.getContext('2d', { willReadFrequently: true })!;
  const TOL = 3, LIM = TOL * 255;
  try {
    for (let y = 0; y < h; y += rows) {
      const n = Math.min(rows, h - y);
      ga.clearRect(0, 0, w, n); gb.clearRect(0, 0, w, n);
      ga.drawImage(a, 0, y, w, n, 0, 0, w, n);
      gb.drawImage(b, 0, y, w, n, 0, 0, w, n);
      const p = ga.getImageData(0, 0, w, n).data, q = gb.getImageData(0, 0, w, n).data;
      // (pixels exactly the same, most of them, are passed over four bytes at once)
      const p32 = new Uint32Array(p.buffer, p.byteOffset, p.length >> 2), q32 = new Uint32Array(q.buffer, q.byteOffset, q.length >> 2);
      for (let j = 0; j < p32.length; j++) {
        if (p32[j] === q32[j]) continue;
        const i = j << 2, pa = p[i + 3], qa = q[i + 3];
        if (Math.abs(pa - qa) > TOL || Math.abs(p[i] * pa - q[i] * qa) > LIM || Math.abs(p[i + 1] * pa - q[i + 1] * qa) > LIM
          || Math.abs(p[i + 2] * pa - q[i + 2] * qa) > LIM) return false;
      }
    }
    return true;
  } finally {
    // (their memory given back at once: Safari limits what all canvases together may hold)
    ca.width = ca.height = cb.width = cb.height = 0;
  }
}

/**
 * What was copied in PhotoPane, when the picture pasted is that one: of its size, and the same pixel for pixel. Another
 * picture of that size copied after it is not, a new screenshot of the same screen with one line changed included.
 * `into`: the document it is pasted into, where it goes to its place only when copied from one of that size (the
 * pictures are not compared for another).
 */
export function internalCopyOf(img: CanvasImageSource & { width: number; height: number }, into?: Doc) {
  const ic = app.clipboard;
  if (!ic || ic.canvas.width !== img.width || ic.canvas.height !== img.height) return null;
  if (into && (ic.docW !== into.width || ic.docH !== into.height)) return null;
  return samePixels(img, ic.canvas) ? ic : null;
}

/**
 * The system clipboard: its picture (called, it is handed over, encoded: a large one takes a second), or what it holds
 * instead: 'other' (text, or data of another kind) or 'nothing' at all. Throws where it cannot be read (not allowed, or
 * no such API). In Safari and the WebKit apps it has to be called straight from the user's action, with nothing awaited
 * before.
 */
async function systemClipboard(): Promise<(() => Promise<Blob>) | 'other' | 'nothing'> {
  const items = await navigator.clipboard.read();
  for (const it of items) {
    const type = it.types.find(x => x.startsWith('image/'));
    if (type) return () => it.getType(type);
  }
  return items.some(it => it.types.length) ? 'other' : 'nothing';
}

/** What the system clipboard was found to hold (see systemClipboard); 'unread': it could not be read. */
type Held = 'image' | 'other' | 'nothing' | 'unread';

/**
 * PhotoPane's own copy (its canvas) while it is being written into the system clipboard, and once it has reached it
 * (see writeClipboard). A write there can fail (WebKit may refuse it), and until it is done the system clipboard holds
 * what it held before.
 */
let ownCopyWriting: HTMLCanvasElement | null = null;
let ownCopyInSystem: HTMLCanvasElement | null = null;

/** Whether PhotoPane's own copy is still being written into the system clipboard. */
const ownCopyPending = () => !!app.clipboard && ownCopyWriting === app.clipboard.canvas;

/**
 * Whether a paste takes PhotoPane's own copy rather than what the system clipboard holds (`held`). It does while the
 * copy is being written there (what the clipboard holds was copied before it, a picture too); where the clipboard holds
 * nothing at all (some browsers hand a paste nothing of a picture PhotoPane wrote there) or cannot be read; and where
 * it holds something else than a picture (text) but the copy never reached it, so is newer. Once it did, that was
 * copied after it: no picture is pasted.
 */
function ownCopyFirst(held: Held): boolean {
  const own = app.clipboard?.canvas;
  if (!own) return false;
  if (ownCopyWriting === own) return true;
  if (held === 'image') return false;
  return held !== 'other' || ownCopyInSystem !== own;
}

/**
 * The picture Edit → Paste and File → New from Clipboard take: the system clipboard's, or PhotoPane's own copy (see
 * ownCopyFirst). null: none. `into`: the document it is to be placed in, while it is handed over and read (not while the
 * browser asks whether the clipboard may be read).
 */
export async function readClipboardImage(into: Doc | null = null): Promise<ImageBitmap | null> {
  let held: Held = 'unread';
  // (PhotoPane's copy still being written: the system clipboard is not read)
  if (!ownCopyPending()) {
    try {
      const got = await systemClipboard();
      if (typeof got !== 'string') return await whilePlacing(into, got().then(decodeImage));
      held = got;
    } catch (e) { console.warn(e); }
  }
  if (app.clipboard && ownCopyFirst(held)) return await whilePlacing(into, createImageBitmap(app.clipboard.canvas));
  return null;
}

export interface Size { w: number; h: number }

/** The size a PNG file states in its header (IHDR, the first chunk), or null when the bytes do not start one. */
export function pngSize(b: Uint8Array): Size | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((v, i) => b[i] !== v) || String.fromCharCode(...b.subarray(12, 16)) !== 'IHDR') return null;
  const dv = new DataView(b.buffer, b.byteOffset, 24), w = dv.getUint32(16), h = dv.getUint32(20);
  return w && h ? { w, h } : null;
}

/**
 * The size of an encoded picture: from its first bytes when it is a PNG (as the browsers hand clipboard pictures
 * over: a large screenshot is not decoded for it), else decoded as a paste decodes it.
 */
async function encodedImageSize(blob: Blob): Promise<Size> {
  const head = pngSize(new Uint8Array(await blob.slice(0, 24).arrayBuffer()));
  if (head) return head;
  const bmp = await decodeImage(blob);
  const size = { w: bmp.width, h: bmp.height };
  bmp.close();
  return size;
}

/** The size of what was copied in PhotoPane, or null when nothing was. */
const ownCopySize = (): Size | null => (app.clipboard ? { w: app.clipboard.canvas.width, h: app.clipboard.canvas.height } : null);

/**
 * The size of the picture Edit → Paste takes when the system clipboard was found to hold `held` (`image`: the size of
 * its picture, when it holds one): that picture's, or PhotoPane's own copy's where the copy comes first (see
 * ownCopyFirst). null: no picture.
 */
function pastedSize(held: Held, image?: Size): Size | null {
  if (ownCopyFirst(held)) return ownCopySize();
  return held === 'image' ? image ?? null : null;
}

/**
 * The size of the picture Edit → Paste takes (see readClipboardImage): the system clipboard's, or PhotoPane's own
 * copy's (see ownCopyFirst; where the clipboard cannot be read: its Paste button dismissed, reading blocked). null: no
 * picture; 'refused': the system clipboard could not be read and PhotoPane has no copy of its own. Called straight from
 * the user's click: the browser may ask first (Chrome its permission, Safari and the WebKit apps their Paste button).
 */
export async function clipboardImageSize(): Promise<Size | null | 'refused'> {
  if (ownCopyPending()) return ownCopySize();
  try {
    const got = await systemClipboard();
    if (typeof got !== 'string') return await encodedImageSize(await got());
    return pastedSize(got);
  } catch (e) {
    console.warn(e);
    return ownCopySize() ?? 'refused';
  }
}

/**
 * The size of the picture in the clipboard, only where it can be read without asking the user anything: in the
 * desktop app, which reads the system clipboard itself (desktopClipboardSize); in Chromium (Chrome, Edge) once reading
 * the clipboard has been allowed. Elsewhere reading would ask (Chromium's permission prompt, the Paste button Safari
 * shows), so it is not read: 'ask'. Where the system clipboard cannot be read at all (reading blocked, no such API),
 * or PhotoPane's own copy is still being written there, that copy is what Edit → Paste takes: its size; so it is where
 * the clipboard is read and the copy comes first (see ownCopyFirst). null: no picture.
 */
export async function clipboardImageSizeQuietly(): Promise<Size | null | 'ask'> {
  if (inTauri()) return await desktopClipboardSize();
  if (!navigator.clipboard?.read || ownCopyPending()) return ownCopySize();
  try {
    // (Safari and Firefox know no such permission: the query throws)
    const p = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
    if (p.state === 'denied') return ownCopySize();
    if (p.state !== 'granted') return 'ask';
  } catch { return 'ask'; }
  try {
    const got = await systemClipboard();
    if (typeof got !== 'string') return await encodedImageSize(await got());
    return pastedSize(got);
  } catch (e) {
    // (Chromium reads only for a page that has the focus)
    console.warn(e);
    return 'ask';
  }
}

/**
 * What the desktop app found in the system clipboard (clipboard_image_size in main.rs): a picture and its size (none:
 * one it could not decode, of a size not known), text ('other'), neither ('nothing'). An answer not of these (none at
 * all) counts as one that could not be read: 'unread'.
 */
export function desktopClipboardHeld(answer: unknown): { held: Held; size?: Size } {
  const a = (answer ?? {}) as { kind?: unknown; width?: unknown; height?: unknown };
  if (a.kind === 'other' || a.kind === 'nothing') return { held: a.kind };
  if (a.kind !== 'image') return { held: 'unread' };
  const side = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
  return side(a.width) && side(a.height) ? { held: 'image', size: { w: a.width, h: a.height } } : { held: 'image' };
}

/**
 * The desktop app: the size of the picture Edit → Paste takes (see pastedSize), the system clipboard read by the app
 * itself, which asks the user nothing (the web views of macOS and Linux would show their Paste button, WebView2 asked
 * for permission). It decodes the picture in full to tell its size: a small one is answered at once, one as large as a
 * screenshot of a 4K screen takes a few tenths of a second. Not read while PhotoPane's own copy is still being written
 * there (it holds what was copied before). null: no picture; 'ask': a picture the app could not decode (some programs
 * put one there in a form it does not take), whose size the page reads when asked to (clipboardImageSize: the Windows
 * app asks the user nothing for it either).
 */
async function desktopClipboardSize(): Promise<Size | null | 'ask'> {
  if (ownCopyPending()) return ownCopySize();
  let got: { held: Held; size?: Size } = { held: 'unread' };
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    got = desktopClipboardHeld(await invoke('clipboard_image_size'));
  } catch (e) { console.warn('PhotoPane: clipboard', e); }
  const size = pastedSize(got.held, got.size);
  return !size && got.held === 'image' ? 'ask' : size;
}

/**
 * Called straight from the user's action, with nothing awaited before: the write is asked for at once and the
 * picture handed over as a promise (Safari and the macOS app refuse a write asked for after the PNG is encoded).
 * `canvas`: PhotoPane's own copy (app.clipboard), noted while it is written and once it has reached the system
 * clipboard.
 */
export async function writeClipboard(canvas: HTMLCanvasElement) {
  // (not there until its write is done; the copy before it not held on to)
  ownCopyInSystem = null;
  ownCopyWriting = canvas;
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': canvasToBlob(canvas, 'image/png') })]);
    // (unless copied over meanwhile)
    if (app.clipboard?.canvas === canvas) ownCopyInSystem = canvas;
  } catch (e) { console.warn('clipboard write failed', e); } finally {
    if (ownCopyWriting === canvas) ownCopyWriting = null;
  }
}

/* ---------------- saving ---------------- */
const MIME: Record<Fmt, string> = { psd: 'image/vnd.adobe.photoshop', png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' };
const EXT: Record<Fmt, string> = { psd: '.psd', png: '.png', jpeg: '.jpg', webp: '.webp', pdf: '.pdf' };
/** Every extension a format's files go by, the usual one first: the system's save window offers "photo.jpeg" as it is. */
const EXTENSIONS: Record<Fmt, string[]> = { psd: ['.psd'], png: ['.png'], jpeg: ['.jpg', '.jpeg', '.jpe', '.jfif'], webp: ['.webp'], pdf: ['.pdf'] };
const LABEL: Record<Fmt, string> = { psd: 'PSD', png: 'PNG', jpeg: 'JPEG', webp: 'WebP', pdf: 'PDF' };
/**
 * The quality last chosen for a format, 92 at first. (A stored value that is no whole number from 1 to 100, which the
 * Save window's field cannot give, from a damaged or hand-made settings file, is not used: Ctrl+S writes over the file
 * with it.)
 */
export function qualityFor(fmt: Fmt): number {
  const q = app.settings.quality as Partial<Record<Fmt, unknown>> | undefined;
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100;
  for (const v of [q?.[fmt], app.settings.jpegQuality]) if (ok(v)) return v;
  return 92;
}
function rememberQuality(fmt: Fmt, v: number) {
  app.settings.quality = { ...(app.settings.quality || {}), [fmt]: v };
}

function flattenedFor(d: Doc, fmt: Fmt): HTMLCanvasElement {
  const c = createCanvas(d.width, d.height);
  const g = ctx2d(c);
  if (fmt === 'jpeg' || fmt === 'pdf') { g.fillStyle = '#fff'; g.fillRect(0, 0, d.width, d.height); }
  g.drawImage(d.composite(), 0, 0);
  if (d.colorProfile) {
    // flattened formats are written as sRGB: convert from the document's colour space
    const img = g.getImageData(0, 0, c.width, c.height);
    convertToSRGB(img.data, d.colorProfile);
    g.putImageData(img, 0, 0);
  }
  return c;
}

/**
 * Encode the document; `size` (export) scales the flattened picture with the sharp resampler. `keepExif`: a JPEG
 * with the picture's EXIF (a PSD, the file the work is kept in, always has it).
 */
export async function encode(d: Doc, fmt: Fmt, quality: number, keepExif: boolean, size?: { w: number; h: number }): Promise<Blob> {
  if (fmt === 'psd') return new Blob([docToPsd(d)], { type: MIME.psd });
  let c = flattenedFor(d, fmt);
  if (size && (size.w !== c.width || size.h !== c.height)) {
    const out = createCanvas(size.w, size.h);
    const down = size.w < c.width && size.h < c.height;
    if (!down || !resampleSharp(c, size.w, size.h, out)) { const g = ctx2d(out); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, size.w, size.h); }
    c = out;
  }
  if (fmt === 'pdf') return jpegToPdf(await canvasToBlob(c, 'image/jpeg', quality / 100), c.width, c.height);
  let blob = await canvasToBlob(c, MIME[fmt], quality / 100);
  if (fmt === 'jpeg' && keepExif && d.exif) blob = await insertExif(blob, d.exif);
  return withPpi(blob, d.ppi);
}

/** A one-page PDF with the picture as a JPEG image, the page sized for printing at 300 dpi. */
async function jpegToPdf(jpeg: Blob, w: number, h: number): Promise<Blob> {
  const img = new Uint8Array(await jpeg.arrayBuffer());
  const pw = +(w * 72 / 300).toFixed(2), ph = +(h * 72 / 300).toFixed(2);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const put = (x: string | Uint8Array) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
  const obj = (n: number, body: string) => { offsets[n] = pos; put(`${n} 0 obj\n${body}\nendobj\n`); };
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offsets[4] = pos;
  put(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`);
  put(img);
  put('\nendstream\nendobj\n');
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = pos;
  put(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(n => String(offsets[n]).padStart(10, '0') + ' 00000 n \n').join('')}`);
  put(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: MIME.pdf });
}

/** Desktop app (Tauri) without the File System Access API (macOS WebView): system save dialog + file write. */
const inTauri = () => !!(window as any).__TAURI_INTERNALS__;

/** A browser without a save window of its own (Safari, Firefox): a file goes to the downloads, and is not written to again. */
const onlyDownloads = () => !inTauri() && !(window as any).showSaveFilePicker;

/**
 * Where a picture is to be written: the file picked in the system's save window (the desktop app's, by path, with no
 * question from the webview; or the browser's), which asks before a file there already is written over; 'download' in a
 * browser without one, null once the window is cancelled. `near`: a file whose folder the window opens in (the
 * picture's own file).
 */
async function saveTarget(suggested: string, fmt: Fmt, near?: string): Promise<any> {
  // (the first one is what the window adds to a name without an extension: that of the name offered, so that "photo.jpeg"
  // does not come back as "photo.jpg" where the system shows names without them)
  const own = suggested.slice(baseName(suggested).length).toLowerCase();
  const extensions = [...EXTENSIONS[fmt]].sort((a, b) => +(b === own) - +(a === own));
  if (inTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const defaultPath = near ? near.replace(/[^\\/]*$/, '') + suggested : suggested;
    const picked = await save({ defaultPath, filters: [{ name: fmt.toUpperCase(), extensions: extensions.map(x => x.slice(1)) }] });
    return picked ? { tauriPath: picked, name: picked.split(/[\\/]/).pop() || suggested } : null;
  }
  const w = window as any;
  if (w.showSaveFilePicker) {
    try {
      return await w.showSaveFilePicker({
        suggestedName: suggested,
        types: [{ description: fmt.toUpperCase(), accept: { [MIME[fmt]]: extensions } }],
      });
    } catch (e: any) { if (e?.name === 'AbortError') return null; }
  }
  return 'download';
}

/** Writes a file into what saveTarget gave (a download, where there is no file to write to). */
async function writeTarget(target: any, blob: Blob, suggested: string): Promise<void> {
  if (target === 'download') {
    const a = el('a', { href: URL.createObjectURL(blob), download: suggested }) as HTMLAnchorElement;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } else if (target.tauriPath) {
    // (a failed write leaves the file as it was)
    const { writeFileSafely } = await import('./safewrite');
    await writeFileSafely(target.tauriPath, new Uint8Array(await blob.arrayBuffer()));
  } else {
    const ws = await target.createWritable();
    await ws.write(blob);
    await ws.close();
  }
}

/** What a Ctrl+S has put into a file: the picture as this step has it. */
interface Written { step: HistoryEntry; handle: any }
/**
 * Files are written one at a time, in the order they were asked for: each save waits for the one before it. (Written at
 * once, a slow first save, a large PSD, could finish after a second one made after a new change: the file is put in
 * place as its writing ends, so the older picture was left in it, the tab marked saved. One queue for every picture:
 * one may be saved as the file another tab is still writing, see giveFile.) `job` is told what the save it waited for
 * wrote; nothing when it waited for none.
 */
let writing: Promise<Written | void> = Promise.resolve();
/**
 * How many files are being written or wait for their turn (closing the page or the app now would leave them unwritten), and
 * how many could not be written so far (which is said where it was asked for).
 */
export const writes = { left: 0, failed: 0 };
function inTurn(job: (before: Written | void) => Promise<Written | void>): Promise<unknown> {
  writes.left++;
  // (closing the app has to wait from here on, and no more once it is written: see App.quitNeedsCare)
  app.update();
  const r = writing.then(job);
  // (a write that failed does not hold up the next)
  const mine = writing = r.catch(() => { writes.failed++; }).finally(() => { writes.left--; app.update(); });
  // (none waits behind it: what it wrote is forgotten, and Ctrl+S pressed later writes the file again)
  void mine.then(() => { if (writing === mine) writing = Promise.resolve(); });
  return r;
}
/** Resolves once no file is being written. */
export async function writesOver() { while (writes.left) await writing; }

/**
 * A browser asks before a page writes into a file it was given for reading (File → Open): asked at once, while the
 * click or key that saves still counts as the user's. (Asked as the write's turn came, behind a slow save, the
 * question was refused without being shown.) Refused, the write says so.
 */
async function askToWrite(target: any) {
  const mode = { mode: 'readwrite' };
  try {
    if (target?.queryPermission && (await target.queryPermission(mode)) !== 'granted') await target.requestPermission(mode);
  } catch (e) { console.warn('PhotoPane: write permission', e); }
}

/**
 * The history step the picture is at: every change marking it unsaved is a step made or undone (App.commit,
 * App.historyGo), so a picture still at the step it was written from has nothing more to save.
 */
const savedStep = (d: Doc) => d.history.entries[d.history.index];
/** Whether a file written from `step` has all there is at `now`. (Only a PSD keeps guides: another file does not lack those set since.) */
const hasAll = (d: Doc, step: HistoryEntry, f: Fmt, now = savedStep(d)) =>
  now === step || (f !== 'psd' && d.history.samePicture(step, now));

/**
 * The picture to write for a save asked for at `step`, when its turn has come: a step, never what is not confirmed. The
 * document itself while it is still as that step left it; a copy taken from History once it was changed since, or while
 * something may be under way in it, which shows in the layers themselves and may be cancelled later: a tool's work, a
 * window's preview, a crop whose new area is being filled (the busy screen is up), a slider or a guide being dragged.
 * `own`: how many windows and busy screens the save itself has open.
 */
function pictureAt(d: Doc, step: HistoryEntry, own: number): Doc {
  if (savedStep(d) !== step || dialogOpen(own) || pointerHeld() || (d === app.doc && app.tool.busy())) return docAtStep(d, step);
  // (something cancelled a moment ago may still show in the picture put together before that; that of a document not shown
  // is put together anew only once it is shown again)
  if (d === app.doc) app.flushPending(); else d.invalidate();
  return d;
}

/** The document at `step` encoded (see pictureAt, encode). A copy made for it is let go here, not kept until the file is written. */
async function encodeAt(d: Doc, step: HistoryEntry, own: number, ...how: [fmt: Fmt, quality: number, keepExif: boolean, size?: Size]): Promise<Blob> {
  const pic = pictureAt(d, step, own), blob = await encode(pic, ...how);
  // (the ids its new guides were written with, for the next save: see guidesTo in psd.ts)
  d.psdGuides = pic.psdGuides;
  return blob;
}

/**
 * `d` has been written into this file (Save As, a file saved apart, Export), or a batch has written its result over it (no
 * `d`): the document of it in another tab has no file any more. It is as it was, and unsaved: Ctrl+S in it opens the save
 * window, and closing it asks. So no two documents are of one file, and what is in none is never taken for saved. True
 * where there was one.
 */
export async function giveFile(file: any, d?: Doc): Promise<boolean> {
  const others = await tiedTo(file, app.docs, d);
  // (what its PSD had and PhotoPane does not keep is gone with that file: nothing to save a copy for)
  for (const o of others) { o.fileHandle = null; o.psdLosses = []; o.dirty = true; }
  return others.length > 0;
}

/** Documents whose layers may be flattened into their own flat file by Ctrl+S without asking again (agreed to once). */
const flattenAgreed = new WeakSet<Doc>();

/**
 * Ctrl+S into a flat file of a document with layers: they are flattened in the file (the document keeps them).
 * Flatten and Save (Enter), Save As (the save window, where PSD keeps the layers), or Cancel (Esc).
 */
function askFlatten(d: Doc, fmt: Fmt): Promise<'flatten' | 'saveAs' | 'cancel'> {
  return new Promise(res => {
    const other = el('button', { class: 'btn' }, t('dlg.flatten.saveAs'));
    const dlg = openDialog({
      title: 'PhotoPane', body: el('p', { class: 'dlg-text' }, t('dlg.flatten.text', d.fileName || d.name, LABEL[fmt])),
      okLabel: t('dlg.flatten.ok'), width: 440, extraButtons: [other],
      onOk: () => res('flatten'), onCancel: () => res('cancel'),
    });
    other.addEventListener('click', () => { res('saveAs'); dlg.close(); });
  });
}

/**
 * Ctrl+S writes the changes into the picture's own file, in its format; without a file, for a format PhotoPane does
 * not write (GIF, BMP, AVIF), and asNew (Save As, Save on closing a document not kept in a PSD), the save window, where
 * the format is chosen. A document with layers asks once before they are flattened into a flat file (on closing, the
 * save window offers PSD for it anyway); one opened from a PSD with what PhotoPane does not keep gets the save window,
 * which offers a copy, until a PSD is saved there. Resolves true once a file is written, false if not (a document kept
 * in a PSD and saved there as a flat file is still unsaved: see fileDialog). `d`: the document saved, the one shown
 * unless another is given (a tab closing while the one shown has a tool's work under way, see App.saveBeforeClosing).
 * `closing`: the document, or the app, closes once it is written, so the editor takes nothing meanwhile (a change made
 * then, in another document saved already perhaps, would be gone with no question).
 *
 * Ctrl+S saves the picture as it is when the keys are pressed. The editor goes on working while the write waits for its
 * turn, or for the browser's question: what is done or begun meanwhile is not in the file, and what is done is one more
 * change to save. (The save window, and `closing`, hold the editor until the file is written.)
 */
export async function saveDoc(asNew: boolean, d: Doc | null = app.doc, closing = false): Promise<boolean> {
  if (!d) return false;
  const fmt = d.fileName ? fmtOf(d.fileName) : null;
  if (!asNew && fmt && savesInPlace(d)) {
    if (fmt !== 'psd' && !flattenAgreed.has(d) && hasLayers(d.history)) {
      const a = await askFlatten(d, fmt);
      if (a === 'cancel') return false;
      if (a === 'saveAs') return fileDialog(true, d);
      flattenAgreed.add(d);
    }
    const handle = d.fileHandle, name = d.fileName!;
    // (all there is in the picture now: a command finishes the tool's work first, a text that goes on has had its step
    // made, see App.saveKeys, and Ctrl+S does nothing with a window open)
    const step = savedStep(d);
    const hold = closing ? busy(t('app.saving'), undefined, { after: 400 }) : null;
    let moved = false;
    try {
      await askToWrite(handle);
      await inTurn(async before => {
        // (the file is another document's by now, one saved over it before this save's turn came: see giveFile)
        if (d.fileHandle !== handle) { moved = true; return; }
        // (Ctrl+S pressed twice: the file has this very picture already, from the save this one waited for)
        if (before?.handle !== handle || !hasAll(d, before!.step, fmt, step)) {
          // (written over, the file keeps its metadata: the picture carries its own file's, see fileDialog)
          await writeTarget(handle, await encodeAt(d, step, hold ? 1 : 0, fmt, qualityFor(fmt), true), name);
          onDisk.set(d, await stampOf(handle));
        }
        // (marked saved only if it is still at that step: a change made, or undone, meanwhile is one more to save; undone
        // to the step the save before this one wrote, it was marked saved by that one, and the file is another now)
        d.dirty = !hasAll(d, step, fmt);
        return { step, handle };
      });
    } finally { hold?.close(); }
    // (saved as a document is that has the file it has now, or none: then the save window opens)
    if (moved) return saveDoc(false, d, closing);
    rememberRecent(handle);
    toast(t('app.saved'));
    app.update('tabs');
    return true;
  }
  return fileDialog(true, d);
}

export function exportDialog(_setAsDocFile = false) { void fileDialog(false); }

/**
 * Save As: the file the document is kept in (PSD with layers by default); Ctrl+S then writes there. A document kept in
 * a PSD (see keptInPsd) moves only to another PSD: a flat format is written as a file apart, and the document stays as
 * it was, with its PSD and its unsaved changes. Where the file goes is asked every time, in the system's save window,
 * for the picture's own name and format too: only Save (Ctrl+S) writes over a file with no question.
 * Export As: a copy to publish or send (a PDF page, JPEG, PNG or WebP), optionally at another size; the
 * document stays linked to its own file. Both: the file name, the format as buttons with a one-line hint,
 * quality where it matters and the resulting file size.
 */
function fileDialog(saveAs: boolean, d: Doc | null = app.doc): Promise<boolean> {
  if (!d) return Promise.resolve(false);
  const formats: Fmt[] = saveAs ? ['psd', 'pdf', 'jpeg', 'png', 'webp'] : ['pdf', 'jpeg', 'png', 'webp'];
  // a document with layers (see hasLayers) is saved as PSD unless another format is picked here: a remembered
  // JPEG would flatten it and mark it saved (layers lost on closing without a warning); so is one kept in a PSD
  let fmt: Fmt = saveAs ? (hasLayers(d.history) || keptInPsd(d) ? 'psd' : (app.settings.saveFmt as Fmt) || 'psd') : ((app.settings.exportFmt as Fmt) || 'pdf');
  if (!formats.includes(fmt)) fmt = formats[0];
  let quality = qualityFor(fmt);
  // the qualities set in this window, kept per format once it is confirmed (not on Cancel)
  const picked: Partial<Record<Fmt, number>> = {};
  let keepExif = app.settings.keepExif ?? false;
  let size = { w: d.width, h: d.height };
  // a PSD with what PhotoPane does not keep (adjustment layers, 16 bits…): what would be lost, and a copy offered
  // (the original is written over only if it is picked in the system's window)
  const losses = saveAs ? d.psdLosses : [];
  const baseValue = saveBaseName(d);
  const nameInput = el('input', { class: 'text-input', type: 'text', value: losses.length ? t('app.compareCopy', baseValue) : baseValue, spellcheck: 'false' }) as HTMLInputElement;
  nameInput.addEventListener('keydown', e => e.stopPropagation());
  const extEl = el('span', { class: 'muted mono' }, EXT[fmt]);
  const hint = el('div', { class: 'muted sm save-hint' });
  const sizeEl = el('span', { class: 'mono' }, '…');
  const dimsEl = el('span', { class: 'muted' });
  const qualityRow = el('div', { class: 'form-row' });
  const exifRow = el('div', { class: 'form-row' });
  const foot = el('p', { class: 'muted sm' });
  const typedName = () => (typedBaseName(d, nameInput.value.trim().replace(/[\\/:*?"<>|]+/g, '_'), fmt) || baseValue) + EXT[fmt];
  // the picture's own name and format ("photo" in JPEG for photo.JPG): offered in the system's window as the file has it,
  // so that the file itself can be picked there, not a photo.jpg beside it
  const ownName = () => saveAs && isOwnFile(d, fmt, typedName());
  const targetName = () => (ownName() ? d.fileName! : typedName());
  let seq = 0;
  const updateSize = debounce(async () => {
    const my = ++seq;
    dimsEl.textContent = `${size.w} × ${size.h} ${t('dlg.px')}`;
    if (fmt === 'psd') { sizeEl.textContent = '—'; return; }
    sizeEl.textContent = '…';
    const b = await encode(d, fmt, quality, keepExif, size);
    if (my !== seq) return;
    sizeEl.textContent = b.size > 1048576 ? (b.size / 1048576).toFixed(2) + ' MB' : Math.round(b.size / 1024) + ' KB';
  }, 200);
  const segBtns: HTMLButtonElement[] = [];
  const seg = el('div', { class: 'seg save-formats' });
  for (const f of formats) {
    const b = el('button', { class: 'seg-btn' }, LABEL[f]) as HTMLButtonElement;
    b.addEventListener('click', () => { fmt = f; quality = picked[f] ?? qualityFor(f); renderRows(); updateSize(); });
    segBtns.push(b); seg.append(b);
  }
  const renderRows = () => {
    segBtns.forEach((b, i) => b.classList.toggle('on', formats[i] === fmt));
    hint.textContent = t('fmt.hint.' + fmt);
    foot.textContent = !saveAs ? t('dlg.exportHint') : fmt === 'psd' || !keptInPsd(d) ? t(onlyDownloads() ? 'dlg.saveHintDownload' : 'dlg.saveHint')
      : t(savesInPlace(d) ? 'dlg.saveHintApart' : 'dlg.saveHintApartAsk', d.fileName!);
    qualityRow.innerHTML = '';
    if (fmt === 'jpeg' || fmt === 'webp' || fmt === 'pdf') qualityRow.append(el('label', {}, t('dlg.quality')), numberField({ value: quality, min: 1, max: 100, unit: '%', unitOutside: true, onChange: v => { quality = v; picked[fmt] = v; updateSize(); } }));
    qualityRow.style.display = qualityRow.childElementCount ? '' : 'none';
    renderName();
    renderExif();
  };
  // what follows the name, also when it is typed back to the picture's own, or away from it: the extension as the file
  // will have it; and, the metadata box unticked, that the picture's own file, if it is the one picked, keeps what it has
  const exifNote = el('div', { class: 'muted sm save-hint' }, t('dlg.exifOverOwn'));
  const renderName = () => {
    extEl.textContent = targetName().slice(baseName(targetName()).length);
    exifNote.style.display = fmt === 'jpeg' && !!d.exif && !keepExif && ownName() ? '' : 'none';
  };
  nameInput.addEventListener('input', renderName);
  // metadata only when the source had any (a disabled box with a note only took room). The box is there under the picture's
  // own name too: whether the file will be its own or a new one is known only once the place is picked. For a PSD, the
  // file the work is kept in, which is always written with it (see encode), a note instead of the box
  const renderExif = () => {
    exifRow.innerHTML = '';
    if ((fmt === 'jpeg' || fmt === 'psd') && d.exif) exifRow.append(el('label', {}, ''), fmt === 'psd'
      ? el('span', { class: 'muted sm' }, t('dlg.exifKeptOwn'))
      : el('div', {}, checkbox(t('dlg.keepExif'), keepExif, v => { keepExif = v; renderName(); updateSize(); }), exifNote));
    exifRow.style.display = exifRow.childElementCount ? '' : 'none';
  };
  // Export: another size (proportions kept), e.g. a smaller copy for a site or a messenger
  let sizeRow: HTMLElement | null = null;
  if (!saveAs) {
    const ratio = d.width / d.height;
    let wf: HTMLElement & { set(v: number): void }, hf: HTMLElement & { set(v: number): void }, pf: HTMLElement & { set(v: number): void };
    const setSize = (w: number, h: number, from: 'w' | 'h' | 'p') => {
      // within what a browser canvas can hold (about 160 MP)
      const k = Math.min(1, Math.sqrt(1.6e8 / Math.max(1, w * h)));
      size = { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
      // the field typed in keeps its value unless the size had to be limited
      if (from !== 'w' || k < 1) wf.set(size.w);
      if (from !== 'h' || k < 1) hf.set(size.h);
      if (from !== 'p' || k < 1) pf.set(Math.round(size.w / d.width * 1000) / 10);
      updateSize();
    };
    wf = numberField({ value: d.width, min: 1, max: 30000, width: 48, onChange: (v, fin) => { if (fin) setSize(v, v / ratio, 'w'); } });
    hf = numberField({ value: d.height, min: 1, max: 30000, width: 48, onChange: (v, fin) => { if (fin) setSize(v * ratio, v, 'h'); } });
    pf = numberField({ value: 100, min: 1, max: Math.max(100, Math.floor(Math.min(400, Math.sqrt(1.6e8 / (d.width * d.height)) * 100))), step: 0.1, unit: '%', unitOutside: true, width: 40, onChange: (v, fin) => { if (fin) setSize(d.width * v / 100, d.height * v / 100, 'p'); } });
    sizeRow = el('div', { class: 'form-row' }, el('label', {}, t('dlg.exportSize')),
      el('div', { class: 'save-dims' }, wf, el('span', { class: 'muted' }, '×'), hf, el('span', { class: 'muted' }, t('dlg.px')), pf));
  }
  const body = el('div', { class: 'form save-form' },
    losses.length ? el('p', { class: 'warn-text sm' }, t('dlg.psdLosses', losses.map(k => t('psd.loss.' + k)).join(', '))) : null,
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.fileName')), el('div', { class: 'save-name' }, nameInput, extEl)),
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.format')), seg),
    el('div', { class: 'form-row' }, el('label', {}, ''), hint),
    sizeRow, qualityRow, exifRow,
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.fileSize')), el('div', { class: 'save-result' }, sizeEl, dimsEl)),
    foot);
  renderRows();
  updateSize();
  // (settled once written, or false once the window is cancelled: closing a picture waits for it)
  let done!: (ok: boolean) => void;
  const result = new Promise<boolean>(r => { done = r; });
  openDialog({
    title: saveAs ? t('dlg.save.title') : t('cmd.export'), body, width: 460, okLabel: t(saveAs ? 'cmd.save' : 'dlg.exportOk'),
    onCancel: () => done(false),
    onOk: async () => {
      if (saveAs) app.settings.saveFmt = fmt; else app.settings.exportFmt = fmt;
      for (const [f, v] of Object.entries(picked)) rememberQuality(f as Fmt, v!);
      app.settings.keepExif = keepExif;
      app.saveSettings();
      const name = targetName();
      let withExif = keepExif;
      // (as chosen when OK was pressed: the window's buttons still answer while the file waits for its turn)
      const q = quality, sz = saveAs ? undefined : size;
      let f = fmt, apart = false, misnamed = false, given = false, savedAs = name;
      // whether a browser's save window gave the file, which it has emptied, and the documents of that file in other tabs
      let emptied = false, others: Doc[] = [];
      try {
        // the file is picked at once, the picture read and written in its turn (see inTurn)
        const h = await saveTarget(name, f, d.fileHandle?.tauriPath);
        if (!h) return false;
        savedAs = h.name || name;
        // (a document of a file emptied so is unsaved from here on, as the page may be closed before the file is written. This
        // one is saved once it is; Export, which saves nothing, leaves it be)
        if (h !== 'download' && !h.tauriPath) {
          emptied = true;
          others = await tiedTo(h, app.docs, d);
          for (const o of others) o.dirty = true;
          if (saveAs && (await sameFile(h, d.fileHandle))) d.dirty = true;
        }
        // (a PSD picked in the system's window for another format, its own perhaps, is written as a PSD: a picture without
        // its layers never takes a PSD's place)
        if (fmtOf(savedAs) === 'psd') f = 'psd';
        // (the picture's own JPEG picked in the system's window keeps its metadata too, as Ctrl+S over it does)
        if (f === 'jpeg' && !withExif && (await pickedOwnFile(h, d.fileHandle))) withExif = true;
        await askToWrite(h);
        await inTurn(async () => {
          // (marked saved only if still at the step it was written from, as by Ctrl+S)
          const step = savedStep(d);
          await writeTarget(h, await encodeAt(d, step, 1, f, q, withExif, sz), name);
          given = await giveFile(h, d);
          if (!saveAs) {
            // (over the picture's own file: it holds the exported copy now, and what is on screen is in none)
            if (await sameFile(h, d.fileHandle)) { d.dirty = true; onDisk.set(d, await stampOf(h)); }
            return;
          }
          // a file apart, the document as it was, with its own file, metadata, losses and unsaved changes: a flat file of
          // one kept in a PSD; and a PSD given a name that is no PSD's in the system's window ("photo.jpg", "photo"),
          // which PhotoPane opens only once renamed
          misnamed = f === 'psd' && fmtOf(savedAs) !== 'psd';
          apart = misnamed || (f !== 'psd' && keptInPsd(d));
          if (apart) {
            if (!misnamed) rememberRecent(h);
            // (the picture's own JPEG picked for that PSD: Ctrl+S would write a JPEG over it, so it is its file no more)
            else if (await sameFile(h, d.fileHandle)) { d.fileHandle = null; d.dirty = true; }
            return;
          }
          if (h !== 'download') { d.fileHandle = h; d.fileName = savedAs; d.name = baseName(savedAs); rememberRecent(h); onDisk.set(d, await stampOf(h)); }
          // downloaded (no file to write back to was given): Ctrl+S asks again, and no longer writes into the file
          // the picture came from
          else { d.fileHandle = null; d.fileName = name; }
          // (what the PSD it came from had is lost only if written over it, as asked; Ctrl+S then writes in place)
          d.psdLosses = [];
          // a flat format picked here for a document with layers: Ctrl+S into that file does not ask again
          if (f !== 'psd' && hasLayers(d.history)) flattenAgreed.add(d);
          // the picture's metadata is its file's: a new JPEG written without it has none for Ctrl+S to keep
          if (f === 'jpeg' && !withExif) d.exif = null;
          if (hasAll(d, step, f)) d.dirty = false;
          // (guides moved while a PSD, which keeps them, was being written: one more change to save)
          else if (f === 'psd') d.dirty = true;
        });
      } catch (err: any) {
        // (the window stays open: another name, format or folder can be tried, or the window cancelled)
        console.error(err);
        toast(`${t('app.error')}: ${err?.message || err}`, 'error', 5000);
        // (the picture may be in no file now, though nothing in it has changed: the file may be the one it came from, which is
        // not known of one dropped into the browser's window)
        if (emptied) {
          for (const o of [d, ...others]) o.dirty = true;
          toast(t(others.length ? 'app.fileEmptiedOther' : 'app.fileEmptied', savedAs), 'error', 10000);
          app.update('tabs');
        }
        return false;
      }
      if (apart) toast(`${t(misnamed ? 'app.savedPsdTo' : 'app.savedTo', savedAs)} ${savesInPlace(d) ? t('app.saveStill', d.fileName!) : t('app.saveAsks')}`, 'info', misnamed ? 10000 : 7000);
      else toast(t(saveAs ? 'app.saved' : 'app.exported'));
      if (given) toast(t('app.fileGiven', savedAs), 'info', 10000);
      app.update('tabs');
      done(true);
    },
  });
  return result;
}
