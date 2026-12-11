/**
 * The rules of saving that need no screen: which format a file name is written in, whether a document has layers a
 * flat file would lose, and whether a name typed in the save window is the picture's own file. (Apart from io/files.ts
 * so that they can be checked on their own.)
 */
import type { Doc } from '../core/document';
import { listedEffects } from '../core/layer';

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
 * Whether two files the app writes to (what saveTarget gives: a browser's file handle, or the desktop app's
 * `{ tauriPath }`) are the same file: one handle, one path (Windows paths in any case and with either slash), or two
 * handles a browser says are of one entry (the same file opened twice).
 */
export async function sameFile(a: any, b: any): Promise<boolean> {
  if (!a || !b || a === 'download' || b === 'download') return false;
  if (a === b) return true;
  if (typeof a.tauriPath === 'string' || typeof b.tauriPath === 'string') {
    if (typeof a.tauriPath !== 'string' || typeof b.tauriPath !== 'string') return false;
    const norm = (p: string) => (/^[a-z]:[\\/]|^\\\\/i.test(p) ? p.replace(/\//g, '\\').toLowerCase() : p);
    return norm(a.tauriPath) === norm(b.tauriPath);
  }
  try { return typeof a.isSameEntry === 'function' && !!(await a.isSameEntry(b)); }
  catch { return false; }
}
