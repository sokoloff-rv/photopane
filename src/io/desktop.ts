/**
 * Desktop app (Tauri) only: files opened from the system (double click on a .psd, "Open with", a second
 * launch while PhotoPane is open), the Windows window frame drawn by the app, making PhotoPane the
 * program for .psd files, where files dropped into the window are, and where a document's file is on disk (shown in
 * the file manager, its path copied).
 */
import { openFiles, fileAt } from './files';
import { windowsClosed, busy } from '../ui/dialog';
import { t } from '../i18n';

export const inTauri = () => !!(window as any).__TAURI_INTERNALS__;
/** The Windows desktop app: its window has no system frame, the menu bar is the title bar. */
export const windowsDesktop = () => inTauri() && /Windows/i.test(navigator.userAgent);

let portable = false;
/**
 * The portable version (Windows, the zip): it keeps its data in the "PhotoPane Data" folder next to PhotoPane.exe
 * (main.rs), registers nothing in the system (no PSD files) and does not install updates itself. Known once the
 * desktop start has asked (initDesktop), right after the page loads.
 */
export const isPortable = () => portable;

/** Paths handed over by the system and not opened yet (see openPaths), and the opening of them under way. */
const queued: string[] = [];
let opening: Promise<void> | null = null;

/**
 * Open files given by path (read with the fs plugin; saving goes back to the same path). While a window is open or the
 * busy screen is up they wait in turn: shown at once, a new picture would take the place of the one the window works on
 * (a correction or Apply Image shows its result there and writes it on OK, Image Size or the question about saving
 * changes are for it). They are read only then, so a file saved over meanwhile (Save As onto it) opens as it is now. A
 * correction window on top shakes meanwhile, as when a file is dropped on the editor. Resolves once they are open.
 *
 * One in a folder where programs keep their copies (a picture opened straight from a letter, a chat or an archive; main.rs
 * tells it by where it is) opens as one dropped from there: its document has no file, Ctrl+S asks where to save. The copy
 * may be removed at any time, and the work with it.
 */
export function openPaths(paths: string[]): Promise<void> {
  queued.push(...paths);
  opening ??= openQueued().finally(() => {
    opening = null;
    // (handed over just as the last ones were being opened)
    if (queued.length) void openPaths([]);
  });
  return opening;
}

async function openQueued() {
  while (queued.length) {
    await windowsClosed();
    const paths = queued.splice(0);
    // from here until they are open the editor takes nothing (its keys and clicks wait, as under the busy screen,
    // which shows if it takes a while): a correction opened while a large file is read would stay on the picture
    // shown before, the new one shown over it
    const hold = busy(t(paths.length > 1 ? 'app.openingMany' : 'app.opening'), undefined, { after: 400 });
    try {
      const own = await ownFiles(paths);
      await openFiles(paths.map((p, i) => (own[i] === false ? { copy: fileAt(p).handle } : fileAt(p))), 'open');
    }
    finally { hold.close(); }
  }
}

/** Whether each of these files is the user's own (waited for as long as it takes: they are read from the same disks next). */
async function ownFiles(paths: string[]): Promise<boolean[]> {
  try { return (await (await import('@tauri-apps/api/core')).invoke<boolean[]>('are_own_files', { paths })) ?? []; }
  catch (e) { console.warn('PhotoPane: files handed over', e); return []; }
}

/** What a document keeps for its file in the desktop app (see PickedFile in files.ts). */
type PathHandle = { tauriPath: string; name: string };

/** The number of the last drop WebView2 was asked about: an answer to one before it, come late, is not taken. */
let dropAsked = 0;
/**
 * The app's answer about dropped files, waited for no longer than this (the files then open untied): it looks for each
 * on its disk, and one asleep or across a slow network takes seconds. The editor is held meanwhile (filedrop.ts).
 */
const inTime = <T>(answer: Promise<T>) => Promise.race([answer, new Promise<undefined>(r => setTimeout(r, 8000))]);

/**
 * Windows: the paths of files dropped on the page. WebView2 tells them to the app, not to the page: the files are
 * handed to it with a message, and the app answers with an event (answer_dropped_files in main.rs). (The message is a
 * text: any other kind fails in Tauri's own handler, called first, and WebView2 then calls no other.)
 */
async function webView2Paths(files: File[]): Promise<unknown> {
  const view = (window as any).chrome?.webview;
  // (a WebView2 too old for it)
  if (typeof view?.postMessageWithAdditionalObjects !== 'function') return [];
  const { listen } = await import('@tauri-apps/api/event');
  const n = ++dropAsked;
  let answer!: (paths: unknown) => void;
  const answered = new Promise<unknown>(r => { answer = r; });
  const stop = await listen<[number, unknown]>('dropped-files', e => { if (e.payload[0] === n) answer(e.payload[1]); });
  try {
    view.postMessageWithAdditionalObjects('dropped-files:' + n, files);
    return await inTime(answered);
  } finally { stop(); }
}

/**
 * The files dropped into the window, as documents opened from them keep them, in their order, so that Ctrl+S writes
 * back into them as into files opened by File → Open. Null for one that is not the user's own file on the disk: a
 * picture dragged out of a web page, a message or an archive (a temporary copy, main.rs tells it by where it is), a
 * folder. Undefined where that is not known: on Linux, whose web view tells no paths, and when the app has not answered.
 */
export async function droppedHandles(files: File[]): Promise<(PathHandle | null | undefined)[]> {
  let paths: unknown;
  try {
    // (macOS: the app reads them from the drag itself)
    paths = windowsDesktop() ? await webView2Paths(files) : await inTime((await import('@tauri-apps/api/core')).invoke('dragged_files'));
  } catch (e) { console.warn('PhotoPane: dropped files', e); }
  if (!Array.isArray(paths)) return [];
  const nfc = (s: string) => s.normalize('NFC');
  // (of pictures dragged out of a page, a letter or Photos a Mac names none at all: mac_drag in main.rs)
  const copies = !paths.length && /Mac/i.test(navigator.userAgent);
  return files.map(({ name }, i) => {
    const p = (paths as unknown[])[i];
    if (copies || p === null) return null;
    // (a path of another file, should the two lists ever differ, would have Ctrl+S write over that one)
    return typeof p === 'string' && /[\\/]/.test(p) && nfc(p.split(/[\\/]/).pop()!) === nfc(name) ? { tauriPath: p, name } : undefined;
  });
}

/** Settled once the title bar's maximize button shows the window's state (the window is shown after that). */
let buttonsReady: Promise<unknown> = Promise.resolve();

/** At start: the files PhotoPane was launched with, and the ones a later launch passes on. */
export async function initDesktop() {
  if (!inTauri()) return;
  // the window starts hidden, already in place (main.rs): shown once the interface is drawn, it appears
  // whole, at its size, without a white frame first
  // (after two frames, or a moment, whichever comes first: a hidden window may get no animation frames, macOS)
  let shown = false;
  // the interface waits unseen, then comes up softly as the window appears (styles.css)
  const root = document.documentElement;
  root.classList.add('intro-wait');
  const comeUp = () => {
    root.classList.remove('intro-wait');
    root.classList.add('intro');
    setTimeout(() => root.classList.remove('intro'), 400);
  };
  const show = async () => {
    if (shown) return;
    shown = true;
    // (a maximized window showed the maximize button's square for a frame or two, then the restore icon: the
    // window's state is asked asynchronously. A short wait, then a frame for it to be drawn)
    const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
    await Promise.race([buttonsReady, wait(150)]);
    await Promise.race([new Promise(r => requestAnimationFrame(r)), wait(50)]);
    try {
      // (by the app: on Windows a window that opens maximized is shown without the system's opening animation,
      // see show_window in main.rs)
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('show_window');
    } catch (e) {
      console.warn('PhotoPane: show window', e);
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const w = getCurrentWindow();
        await w.show();
        await w.setFocus();
      } catch (e2) { console.warn('PhotoPane: show window', e2); }
    }
    // (in the frame after it is shown; a moment later at most, should no frame come)
    let up = false;
    const once = () => { if (!up) { up = true; comeUp(); } };
    requestAnimationFrame(once);
    setTimeout(once, 60);
  };
  requestAnimationFrame(() => requestAnimationFrame(() => void show()));
  setTimeout(() => void show(), 120);
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    // (asked alongside, not waited for: the files go on at once; the answer is in long before Settings or an update
    // offer needs it)
    void invoke<boolean>('is_portable').then(v => { portable = v === true; }, () => {});
    const { listen } = await import('@tauri-apps/api/event');
    // (listening first: startup_files gives the files PhotoPane was started with and those the system handed over
    // before the page listened, which main.rs keeps till then; after it they come as events)
    await listen<string[]>('open-files', e => void openPaths(e.payload));
    const files = await invoke<string[]>('startup_files');
    if (files.length) await openPaths(files);
  } catch (e) { console.warn('PhotoPane: desktop start', e); }
}

let unsavedSent = false;
let unsavedSending: Promise<unknown> = Promise.resolve();
/**
 * Desktop app: whether quitting has anything to take care of (a picture with unsaved changes, a tool's work under way, a
 * file being written, a side window open, something typed in a field: see App.reportCare), told when it changes. macOS
 * asks the app whether to quit (Quit in the Dock, logging out) and wants the answer at once: with nothing of the kind
 * PhotoPane just quits, otherwise the window asks (main.rs).
 */
export function reportUnsaved(unsaved: boolean) {
  if (unsaved === unsavedSent || !inTauri()) return;
  unsavedSent = unsaved;
  // (one after another, so the last one sent is the one that stays)
  unsavedSending = unsavedSending.then(async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('set_unsaved', { unsaved });
  }).catch(() => {});
}

/** Edit → Settings → Open PSD Files in PhotoPane (Windows; not in the portable version): registers PhotoPane for .psd. */
export async function associatePsd(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('associate_psd');
}

/** Help → About: the source code page, in the system's browser (a link in the app's window goes nowhere). */
export async function openSourcePage(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_source_page');
}

/** Help → About: the support page, in the system's browser (a link in the app's window goes nowhere). */
export async function openSupportPage(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_support_page');
}

/**
 * Where a document's file is on disk: known in the desktop app only, for a document opened from a file or saved into
 * one there (its `fileHandle` is the path then). Null for a document with no file yet, and always in a browser, which
 * tells a page a file's name but never its folder.
 */
export function docPath(d: { fileHandle: any }): string | null {
  const p = inTauri() ? d.fileHandle?.tauriPath : null;
  return typeof p === 'string' && p ? p : null;
}

/** The system's file manager, as the tab menu names it: Explorer on Windows, Finder on a Mac, a folder elsewhere. */
export function fileManager(): 'explorer' | 'finder' | 'folder' {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const sys = nav.userAgentData?.platform || nav.platform || nav.userAgent;
  return /mac/i.test(sys) ? 'finder' : /win/i.test(sys) ? 'explorer' : 'folder';
}

/** revealFile's error when the file is not there any more (REVEAL_GONE in main.rs). */
export const REVEAL_GONE = 'gone';

/**
 * The tab menu's Show in Explorer (Reveal in Finder, Show in Folder): the system's file manager opened at the file's
 * folder, the file selected there (on Linux the folder alone is opened). Fails with REVEAL_GONE when the file is not
 * there any more, with another error when the file manager could not show it.
 */
export async function revealFile(path: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('reveal_file', { path });
}

/**
 * A text into the system clipboard (the tab menu's Copy Path); called straight from the user's action. False when
 * the system refused it. Where the page's clipboard is not allowed to be written (some Linux web views), the text is
 * copied the old way, as a selection in a field.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) { console.warn('PhotoPane: clipboard write', e); }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  Object.assign(field.style, { position: 'fixed', left: '-9999px', top: '0', opacity: '0' });
  document.body.append(field);
  try {
    field.select();
    return document.execCommand('copy');
  } catch { return false; } finally { field.remove(); }
}

/** The window buttons of the app's own title bar (Windows). */
export async function windowControls(): Promise<HTMLElement | null> {
  if (!windowsDesktop()) return null;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const win = getCurrentWindow();
  const svg = (d: string) => `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1">${d}</svg>`;
  const ICON = {
    min: svg('<path d="M0 5.5h10"/>'),
    max: svg('<rect x="0.5" y="0.5" width="9" height="9"/>'),
    restore: svg('<rect x="0.5" y="2.5" width="7" height="7"/><path d="M2.5 2.5V0.5h7v7h-2"/>'),
    close: svg('<path d="M0.5 0.5l9 9M9.5 0.5l-9 9"/>'),
  };
  const box = document.createElement('div');
  box.className = 'win-controls';
  // (they take no focus: a field of an open window keeps it, and Enter does not press the button again)
  box.addEventListener('mousedown', e => e.preventDefault());
  const btn = (cls: string, html: string, run: () => void) => {
    const b = document.createElement('button');
    b.className = 'win-btn ' + cls; b.innerHTML = html; b.tabIndex = -1;
    b.addEventListener('click', run);
    box.append(b);
    return b;
  };
  btn('min', ICON.min, () => void win.minimize());
  const max = btn('max', ICON.max, () => void win.toggleMaximize());
  // close goes through the unsaved-work question (onCloseRequested in app.ts), shown over an open window too
  btn('close', ICON.close, () => void win.close());
  const sync = async () => { max.innerHTML = (await win.isMaximized()) ? ICON.restore : ICON.max; };
  buttonsReady = sync().catch(() => {});
  void win.onResized(() => void sync());
  return box;
}
