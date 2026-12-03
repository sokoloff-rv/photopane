/**
 * File → Open Recent: the last files opened or saved, newest first, a file once (opened again, it goes to the top).
 * The desktop app keeps their paths (localStorage, beside the other settings: the portable version keeps them in its
 * own folder). Chromium browsers keep the files' handles (IndexedDB): the browser may ask once a session to let the
 * page read a file again. Other browsers (Safari, Firefox) give no handles: there is no list there.
 */
import { app } from '../app';
import { t } from '../i18n';
import { toast, nudgeSideDialog } from '../ui/dialog';
import { inTauri } from './desktop';
import { openFiles } from './files';

const RECENT_MAX = 20;

/** `path`: the desktop app's file; `handle`: a browser's FileSystemFileHandle. */
export interface RecentFile { id: string; name: string; path?: string; handle?: any }

const PATHS_KEY = 'pp.recentFiles';
const DB_NAME = 'pp.recentFiles', STORE = 'files', LIST = 'list';

let list: RecentFile[] = [];

/** Where files can be opened again: the desktop app (by path), browsers with the File System Access API (handles). */
export const recentSupported = () => inTauri() || 'showOpenFilePicker' in window;

/** The list as it is now (filled from storage shortly after start). */
export const recentFiles = (): readonly RecentFile[] => list;

const nameOf = (p: string) => p.split(/[\\/]/).pop() || p;
/** (C:\a\b.jpg and c:/a/B.JPG are one file on Windows; macOS disks ignore case too, as a rule) */
const samePath = (a: string, b: string) => {
  const ua = navigator.userAgent;
  const n = (p: string) => (/Windows/i.test(ua) ? p.replace(/\//g, '\\').toLowerCase() : /Mac/i.test(ua) ? p.toLowerCase() : p);
  return n(a) === n(b);
};
/** Only a full path can be opened again later (a relative one from a command line depends on its folder). */
const absolute = (p: string) => /^([a-z]:[\\/]|[\\/])/i.test(p);

/* ---------- storage ---------- */
function idb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbDo<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await idb();
  try {
    return await new Promise<T>((res, rej) => {
      const tx = db.transaction(STORE, mode);
      const q = op(tx.objectStore(STORE));
      tx.oncomplete = () => res(q.result);
      tx.onerror = tx.onabort = () => rej(tx.error || q.error);
    });
  } finally { db.close(); }
}

async function load(): Promise<RecentFile[]> {
  if (inTauri()) {
    let paths: unknown = [];
    try { paths = JSON.parse(localStorage.getItem(PATHS_KEY) || '[]'); } catch {}
    return (Array.isArray(paths) ? paths : []).filter((p): p is string => typeof p === 'string')
      .map(p => ({ id: p, name: nameOf(p), path: p }));
  }
  if (!recentSupported()) return [];
  const v = await idbDo<RecentFile[] | undefined>('readonly', s => s.get(LIST));
  return Array.isArray(v) ? v.filter(x => x?.handle) : [];
}

async function store(l: RecentFile[]) {
  if (inTauri()) { try { localStorage.setItem(PATHS_KEY, JSON.stringify(l.map(x => x.path))); } catch {} return; }
  await idbDo('readwrite', s => s.put(l.map(({ id, name, handle }) => ({ id, name, handle })), LIST));
}

/**
 * Changes go one after another, each on the list as stored (another window of the app may have added a file),
 * and the list kept here follows.
 */
let queue: Promise<unknown> = Promise.resolve();
function change(fn: (l: RecentFile[]) => RecentFile[] | Promise<RecentFile[]>): Promise<unknown> {
  queue = queue.then(async () => {
    const next = (await fn(await load())).slice(0, RECENT_MAX);
    list = next;
    await store(next);
  }).catch(e => console.warn('PhotoPane: recent files', e));
  return queue;
}

/** At start: the list kept from before. */
export function initRecent() {
  if (!recentSupported()) return;
  queue = queue.then(async () => { list = await load(); }).catch(e => console.warn('PhotoPane: recent files', e));
}

/**
 * A file opened or saved: first in the list. `h`: what the document keeps for its file (the desktop app's
 * { tauriPath }, a browser's file handle).
 */
export function rememberRecent(h: any) {
  if (!h || !recentSupported()) return;
  if (inTauri()) {
    const p = h.tauriPath;
    if (typeof p !== 'string' || !absolute(p)) return;
    void change(l => [{ id: p, name: nameOf(p), path: p }, ...l.filter(x => !samePath(x.path!, p))]);
    return;
  }
  if (h.kind !== 'file' || typeof h.isSameEntry !== 'function') return;
  void change(async l => {
    const rest: RecentFile[] = [];
    for (const x of l) if (!(await x.handle.isSameEntry(h).catch(() => false))) rest.push(x);
    return [{ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), name: h.name, handle: h }, ...rest];
  });
}

/** One file out of the list (the menu shows the list without it at once). */
export function forgetRecent(f: RecentFile) {
  list = list.filter(x => x.id !== f.id);
  return change(l => l.filter(x => x.id !== f.id));
}

/** File → Open Recent → Clear Recent. */
export function clearRecent() {
  list = [];
  return change(() => []);
}

/** A file of the list, opened as by File → Open (Ctrl+S writes back to it); one that is gone leaves the list. */
export async function openRecent(f: RecentFile) {
  // (as a command: not while a correction window is open, and after the tool's work under way is finished)
  if (app.commandLocked('open')) { nudgeSideDialog(); return; }
  if (app.tool.busy()) { app.tool.finish(); if (app.tool.busy()) return; }
  const gone = () => { toast(t('recent.missing', f.name), 'error', 4000); void forgetRecent(f); };
  try {
    if (f.path) {
      const fs = await import('@tauri-apps/plugin-fs');
      if (!(await fs.exists(f.path))) { gone(); return; }
      const file = new File([await fs.readFile(f.path)], nameOf(f.path));
      await openFiles([{ file, handle: { tauriPath: f.path, name: file.name } }], 'open');
      return;
    }
    const h = f.handle;
    // (read access, as File → Open gives: saving asks the browser for writing, as it does for a file opened there.
    // Refused, in the browser's question or by the site's settings with no question, the file stays in the list)
    const mode = { mode: 'read' };
    if (h.queryPermission && (await h.queryPermission(mode)) !== 'granted' && (await h.requestPermission(mode)) !== 'granted') {
      toast(t('recent.denied', f.name), 'info', 4000);
      return;
    }
    await openFiles([{ file: await h.getFile(), handle: h }], 'open');
  } catch (e: any) {
    if (e?.name === 'NotFoundError') { gone(); return; }
    console.warn('PhotoPane: open recent', e);
    toast(`${t('app.openFailed')}: ${f.name}`, 'error');
  }
}

