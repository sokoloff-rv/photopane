/**
 * The rules of saving that need no screen: which format a file name is written in, whether a document has layers a
 * flat file would lose, and whether a name typed in the save window is the picture's own file. (Apart from io/files.ts
 * so that they can be checked on their own.)
 */
import type { Doc } from '../core/document';
import { listedEffects } from '../core/layer';
import { isMac } from '../i18n';

export type Fmt = 'psd' | 'png' | 'jpeg' | 'webp' | 'pdf';

/** The names a JPEG file goes by. */
export const JPEG_NAME = /\.(jpe?g|jpe|jfif)$/i;

export function baseName(name: string) { return name.replace(/\.[^.]+$/, ''); }

/**
 * The name the save window offers for a document: its file's name without the extension, or, with no file (a new
 * picture, a copy), its own name as it is (a dot in it is no extension: «Poster.v2 (copy)»).
 */
export function saveBaseName(d: Pick<Doc, 'fileName' | 'name'>): string { return d.fileName ? baseName(d.fileName) : d.name; }

/** The format a file of this name is written in; none for a format PhotoPane does not write (GIF, BMP, AVIF). */
export const fmtOf = (name: string): Fmt | null => (/\.psd$/i.test(name) ? 'psd' : /\.png$/i.test(name) ? 'png' : /\.webp$/i.test(name) ? 'webp'
  : /\.pdf$/i.test(name) ? 'pdf' : JPEG_NAME.test(name) ? 'jpeg' : null);

/**
 * Whether the document is kept in a PSD: opened from one, or saved as one at least once. It stays tied to that PSD (or
 * to the next one it is saved as): Ctrl+S writes there, and Save As into a flat format makes a file apart, which changes
 * nothing about the document. So no picture without its layers takes the PSD's place, and the document is not marked
 * saved while its PSD is not.
 */
export const keptInPsd = (d: Pick<Doc, 'fileName'>): boolean => !!d.fileName && fmtOf(d.fileName) === 'psd';

/**
 * Whether Ctrl+S writes into the document's own file with no save window: it has one, in a format PhotoPane writes, and
 * is no PSD with what PhotoPane does not keep.
 */
export const savesInPlace = (d: Pick<Doc, 'fileHandle' | 'fileName' | 'psdLosses'>): boolean =>
  !!d.fileHandle && !!d.fileName && !!fmtOf(d.fileName) && !d.psdLosses.length;

/**
 * The extension of the document's own file, as its name has it (".psd", ".JPG"), for the tab: what Ctrl+S saves. ''
 * where that is not known until the save window: with no file to write into (a new picture, a copy, one the browser
 * opened without access to its file or saved as a download) and for a format PhotoPane does not write. A PSD with what
 * PhotoPane does not keep has it too, though Ctrl+S opens the save window for it, to save a copy (see saveDoc).
 */
export const ownExtension = (d: Pick<Doc, 'fileHandle' | 'fileName'>): string => (d.fileHandle && d.fileName && fmtOf(d.fileName) ? d.fileName.slice(baseName(d.fileName).length) : '');

/**
 * Whether the document has layers a flat file (JPEG, PNG, WebP, PDF) would lose: anything but one visible pixel
 * layer drawn as it is (a type layer, a mask, a layer style, even one hidden with its eye, a blend mode or a lowered
 * opacity is lost when flattened).
 */
export function hasLayers(d: Pick<Doc, 'layers'>): boolean {
  const ls = d.layers;
  if (ls.length !== 1) return true;
  const l = ls[0];
  return l.kind !== 'raster' || !l.visible || !!l.mask || listedEffects(l.effects) || l.blend !== 'normal' || l.opacity < 1 || l.fillOpacity < 1;
}

/**
 * The picture's own file under its name and format (photo.JPG saved as "photo" in JPEG): written over in place, as
 * Save does; another name or format (a PSD beside the original JPEG) is a new file.
 */
export function isOwnFile(d: Pick<Doc, 'fileHandle' | 'fileName'>, fmt: Fmt, name: string): boolean {
  return !!d.fileHandle && !!d.fileName && fmtOf(d.fileName) === fmt && baseName(d.fileName) === baseName(name);
}

/**
 * What was typed in the save window's name field, without the extension the window adds itself, typed all the same
 * ("photo.psd" for a PSD, "photo.jpeg" for a JPEG). Another one is a part of the name, as is that of a file named so
 * already ("photo.psd.psd", offered as "photo.psd").
 */
export const typedBaseName = (d: Pick<Doc, 'fileHandle' | 'fileName'>, typed: string, fmt: Fmt): string =>
  (fmtOf(typed) === fmt && !isOwnFile(d, fmt, `${typed}.${fmt}`) ? baseName(typed) : typed);

/**
 * A desktop path as one file has it however it is written: a Windows path in lower case with backslashes, any path in
 * lower case with `caseless` (a Mac's disks tell no case apart either, unless made to), its letters in one form with
 * `unicode` (see below); "." and empty parts left out, ".." taking the part before it away (never the drive, the share
 * or the root).
 */
function normPath(p: string, caseless: boolean, unicode: boolean): string {
  const win = /^[a-z]:[\\/]|^\\\\/i.test(p);
  const sep = win ? '\\' : '/';
  const s = win ? p.replace(/\//g, '\\') : p;
  // (a Mac's disks take a letter written as one character or as two, with its accent apart, for the same, those that
  // tell case apart too)
  const one = unicode ? s.normalize('NFC') : s;
  const parts = (win ? s.toLowerCase() : caseless ? one.toLowerCase() : one).split(sep);
  // (what ".." stops at: the drive ["c:"], a share ["", "", server, share], the root [""])
  const root = !win ? (parts[0] === '' ? 1 : 0) : parts[0] === '' ? 4 : 1;
  const out = parts.slice(0, root);
  for (const s of parts.slice(root)) {
    if (s === '' || s === '.') continue;
    if (s === '..' && out.length > root && out[out.length - 1] !== '..') out.pop();
    else if (s !== '..' || !root) out.push(s);
  }
  return out.join(sep);
}

/**
 * Whether two files the app writes to (what saveTarget gives: a browser's file handle, or the desktop app's
 * `{ tauriPath }`) are the same file: one handle, one path (Windows paths in any case and with either slash, on a Mac
 * (`caseless`) any path in any case, with `unicode` a letter written with its accent apart or not, any path with "." or
 * ".." in it: see normPath), or two handles a browser says are of one entry (the same file picked twice). (Two paths
 * to one file through a link or a junction are not seen as one.)
 */
export async function sameFile(a: any, b: any, caseless = isMac, unicode = caseless): Promise<boolean> {
  if (!a || !b || a === 'download' || b === 'download') return false;
  if (a === b) return true;
  if (typeof a.tauriPath === 'string' || typeof b.tauriPath === 'string') {
    if (typeof a.tauriPath !== 'string' || typeof b.tauriPath !== 'string') return false;
    return normPath(a.tauriPath, caseless, unicode) === normPath(b.tauriPath, caseless, unicode);
  }
  try { return typeof a.isSameEntry === 'function' && !!(await a.isSameEntry(b)); }
  catch { return false; }
}

/**
 * The documents tied to this file, `but` this one: one at most. (A file open already is not opened again, and one saved
 * over from another tab leaves the document it had: see openFiles and giveFile in io/files.ts.)
 */
export async function tiedTo<D extends Pick<Doc, 'fileHandle'>>(file: any, docs: readonly D[], but?: D): Promise<D[]> {
  const out: D[] = [];
  for (const d of [...docs]) if (d !== but && (await sameFile(d.fileHandle, file))) out.push(d);
  return out;
}

/**
 * Whether the file picked in the system's save window is the picture's own file, whose metadata a JPEG written over it
 * keeps (as Save does): the same path, case counted even on a Mac, where a letter written with its accent apart or not
 * is still the same. (A Mac's disk can be made to tell case apart: there "photo.jpg" is a new file beside "Photo.jpg",
 * and must not get the metadata the save window showed as left out; "Café.jpg" in either form is one file on every
 * Mac disk, and keeps it.)
 */
export function pickedOwnFile(picked: any, own: any): Promise<boolean> { return sameFile(picked, own, false, isMac); }
