/**
 * Access to installed fonts that the browser does not expose to CSS by name (e.g. fonts installed only for the
 * current Windows user). Uses the Local Font Access API: with the user's permission the font files are read and
 * registered as FontFace objects under the family names our text styles use.
 */

import { repairFont } from './fontrepair';

export interface FontNeed { psName: string; family: string; bold: boolean; italic: boolean; weight?: number }

interface LocalFontData { postscriptName: string; fullName: string; family: string; style: string; blob(): Promise<Blob> }

let localFonts: LocalFontData[] | null = null;
const registered = new Set<string>();

export const localFontsSupported = () => typeof (window as any).queryLocalFonts === 'function';

/** The desktop app (Tauri): its web view is part of PhotoPane, not a browser of the user's. */
export const inDesktopApp = () => !!(window as any).__TAURI_INTERNALS__;

/**
 * The Windows desktop app: PhotoPane gives its page access to the computer's fonts itself (allow_local_fonts in
 * main.rs) once the user has agreed in PhotoPane's own window. Left to WebView2, the access was asked a second time,
 * in a window of the web view's own on behalf of "http://tauri.localhost".
 */
const appGrantsFonts = () => inDesktopApp() && /Windows/i.test(navigator.userAgent);

export async function localFontsPermission(): Promise<PermissionState | 'unsupported'> {
  if (!localFontsSupported()) return 'unsupported';
  let state: PermissionState;
  try { state = (await navigator.permissions.query({ name: 'local-fonts' as PermissionName })).state; }
  catch { return 'prompt'; }
  // (the Windows app: a refusal can only come from the web view's own window, which PhotoPane 0.9.0 left to ask; the
  // user is asked in PhotoPane's window again, and agreeing there gives the access over that refusal)
  return state === 'denied' && appGrantsFonts() ? 'prompt' : state;
}

/**
 * Query installed fonts (asks for permission the first time; must run from a user gesture then). In the Windows app
 * the access is given by the app first, so the web view does not ask again.
 */
export async function loadLocalFontList(): Promise<LocalFontData[] | null> {
  if (localFonts) return localFonts;
  if (!localFontsSupported()) return null;
  if (appGrantsFonts()) {
    // (should it fail, the web view asks in its own window, as before; the user's click still counts for that, a
    // few seconds long)
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('allow_local_fonts');
    } catch (e) { console.warn('PhotoPane: access to local fonts', e); }
  }
  try { localFonts = await (window as any).queryLocalFonts(); return localFonts; }
  catch { return null; }
}

export function localFamilies(): string[] | null {
  return localFonts ? [...new Set(localFonts.map(f => f.family))] : null;
}

const weightOf = (style: string) => /black|heavy/i.test(style) ? '900' : /bold/i.test(style) ? '700' : /semi|demi/i.test(style) ? '600' : /medium/i.test(style) ? '500' : /light/i.test(style) ? '300' : /thin/i.test(style) ? '200' : '400';
const italicOf = (style: string) => /italic|oblique/i.test(style) ? 'italic' : 'normal';

async function register(fd: LocalFontData, family: string, weight: string, style: string) {
  const key = `${family}|${weight}|${style}`;
  if (registered.has(key)) return;
  const buf = await (await fd.blob()).arrayBuffer();
  // fonts with a broken or byte-only character map are rejected by the browser — rebuild the map first
  const fixed = repairFont(buf);
  for (const data of fixed.repaired ? [fixed.buffer, buf] : [buf]) {
    try {
      const face = new FontFace(family, data, { weight, style });
      await face.load();
      document.fonts.add(face);
      registered.add(key);
      return;
    } catch { /* try the next variant */ }
  }
  console.warn('PhotoPane: could not load font', fd.postscriptName);
}

/** Register the faces our styles need. Returns the PostScript names that were found. */
export async function registerNeeded(needs: FontNeed[]): Promise<string[]> {
  const list = await loadLocalFontList();
  if (!list) return [];
  const found: string[] = [];
  for (const n of needs) {
    const fd = list.find(f => f.postscriptName === n.psName) || list.find(f => f.fullName.replace(/\s+/g, '') === n.psName.replace(/-/g, ''));
    if (!fd) continue;
    // exactly the family / weight our text style asks for …
    const w = String(n.weight ?? (n.bold ? 700 : 400));
    await register(fd, n.family, w, n.italic ? 'italic' : 'normal');
    // … and the font's own family with its real weight (for the font menu and later edits)
    await register(fd, fd.family, weightOf(fd.style), italicOf(fd.style));
    if (registered.has(`${n.family}|${w}|${n.italic ? 'italic' : 'normal'}`)) found.push(n.psName);
  }
  return found;
}

/** Make every face of a family usable (when picked in the font menu). */
export async function registerFamily(family: string) {
  const list = localFonts;
  if (!list) return;
  for (const fd of list.filter(f => f.family === family)) await register(fd, fd.family, weightOf(fd.style), italicOf(fd.style));
}
