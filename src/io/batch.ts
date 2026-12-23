/**
 * Batch processing: the same operations on many images (AI quality enhancement, upscaling and background removal,
 * the long side made a given size, Auto or a saved Adjust preset, format conversion), saved into a separate folder or
 * over the originals.
 *
 * Files are read and written through Tauri in the desktop app (paths) and through the File System Access API
 * in the browser (handles).
 */
import { ENHANCE_DEFAULTS, EnhanceParams, autoEnhanceParams, enhance, DetailCache } from '../core/adjust';
import { GpuChain } from '../core/gpuchain';
import { findAdjustPreset } from '../core/presets';
import { resampleSharp } from '../ui/resample';
import { extractExif, insertExif } from './exif';
import { readPpi, withPpi } from './resolution';
import { hasWebGpu } from '../ai/models';
import { isService, subjectEngines, upscaleEngines, type SubjectEngine, type UpscaleEngine } from '../ai/cloudlist';
import { t } from '../i18n';

export type BatchFormat = 'same' | 'jpeg' | 'png' | 'webp';
export interface BatchOps {
  /**
   * AI quality enhancement (the picture enlarged 2× and scaled back, its size kept), the first step. The window
   * offers it or the upscaling, not both: the upscaling does the same enlarging and keeps its result
   */
  enhance: boolean; enhanceEngine: UpscaleEngine;
  /** AI upscaling `scale` times, before anything but the enhancement */
  upscale: boolean; scale: 2 | 4; upscaleEngine: UpscaleEngine;
  /** AI background removal (transparent), after the upscaling */
  removeBg: boolean; bgEngine: SubjectEngine;
  /** the longer side made `long` px, the other in proportion; a picture with a shorter one is enlarged only with `enlarge` */
  resize: boolean; long: number; enlarge: boolean;
  /** '' = no correction, '__auto' = Auto, else a preset name */
  adjust: string;
  format: BatchFormat;
  quality: number;
  keepExif: boolean;
  /** true: replace the originals; false: a separate folder */
  overwrite: boolean;
}
export const BATCH_DEFAULTS: BatchOps = {
  enhance: false, enhanceEngine: 'local', upscale: false, scale: 2, upscaleEngine: 'local', removeBg: false, bgEngine: 'local',
  resize: true, long: 2000, enlarge: false, adjust: '', format: 'same', quality: 90, keepExif: true, overwrite: false,
};

/**
 * The numbers the window takes: the long side in pixels and the quality in percent, whole numbers in these ranges.
 * A remembered one outside them (from a settings file or anywhere else) is not used: the default is.
 */
export const BATCH_RANGES = { long: [16, 30000], quality: [10, 100] } as const;
const FORMATS: BatchFormat[] = ['same', 'jpeg', 'png', 'webp'];
/** A long side the batch can make: a whole number within the window's range. */
const longOk = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= BATCH_RANGES.long[0] && (v as number) <= BATCH_RANGES.long[1];

/**
 * The options remembered (`app.settings.batch`), with the defaults for what is missing: the local models (the
 * lighter background remover without WebGPU), and the long side of the frame pictures were fitted into before.
 */
export function batchOps(saved: Record<string, any> | undefined): BatchOps {
  const o: BatchOps & Record<string, any> = { ...BATCH_DEFAULTS, bgEngine: hasWebGpu() ? 'local' : 'localFast', ...(saved || {}) };
  // (0.8 fitted them into maxW × maxH, only reducing: the frame's longer side is the long side now)
  if (saved && saved.long === undefined && (saved.maxW > 0 || saved.maxH > 0)) o.long = Math.max(saved.maxW || 0, saved.maxH || 0);
  delete o.maxW; delete o.maxH;
  // each option of its kind, else its default (a wrong one could make the batch write broken files over the originals)
  for (const [k, d] of Object.entries(BATCH_DEFAULTS)) if (typeof o[k] !== typeof d) o[k] = d;
  if (!FORMATS.includes(o.format)) o.format = BATCH_DEFAULTS.format;
  if (!(Number.isInteger(o.quality) && o.quality >= BATCH_RANGES.quality[0] && o.quality <= BATCH_RANGES.quality[1])) o.quality = BATCH_DEFAULTS.quality;
  if (o.scale !== 4) o.scale = 2;
  // (an engine that is there to choose: a service may have closed, or not work in the browser)
  if (!upscaleEngines().includes(o.upscaleEngine)) o.upscaleEngine = 'local';
  if (!upscaleEngines().includes(o.enhanceEngine)) o.enhanceEngine = 'local';
  // (one of the two, as the window offers them)
  if (o.enhance && o.upscale) o.enhance = false;
  if (!subjectEngines().includes(o.bgEngine)) o.bgEngine = hasWebGpu() ? 'local' : 'localFast';
  if (!longOk(o.long)) o.long = BATCH_DEFAULTS.long;
  return o;
}

/**
 * The AI steps, given by the window (they say what they are doing); null from one: the batch was cancelled meanwhile.
 * Errors are thrown, and listed with their file.
 */
export interface BatchAi {
  /** the picture enhanced, at its own size */
  enhance(c: HTMLCanvasElement): Promise<HTMLCanvasElement | null>;
  upscale(c: HTMLCanvasElement): Promise<HTMLCanvasElement | null>;
  /** a canvas of the picture's size whose alpha is the subject */
  matte(c: HTMLCanvasElement): Promise<HTMLCanvasElement | null>;
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp)$/i;
const MIME: Record<Exclude<BatchFormat, 'same'>, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const EXT: Record<Exclude<BatchFormat, 'same'>, string> = { jpeg: '.jpg', png: '.png', webp: '.webp' };

/** `file`: what a document opened from it keeps for its file (see PickedFile in files.ts). */
export interface BatchItem { name: string; file?: any; read(): Promise<Uint8Array>; write(data: Uint8Array, name: string): Promise<void> }
/** The separate folder the results go into. */
export interface BatchOutput {
  /** a file (or folder) of this name is there already, e.g. from an earlier run */
  taken(name: string): Promise<boolean>;
  write(data: Uint8Array, name: string): Promise<void>;
}
export interface BatchSource {
  /** a whole folder, or some files of a folder */
  kind: 'folder' | 'files';
  /** folder name shown to the user */
  folder: string;
  items: BatchItem[];
  /** Where a separate output folder goes (for the summary line). */
  outLabel: string;
  /** Prepare the separate output folder. */
  openOutput(): Promise<BatchOutput>;
}

const inTauri = () => !!(window as any).__TAURI_INTERNALS__;

/** Name of the separate folder: next to a picked folder, inside the folder of picked files. */
export const outFolderName = (src: { kind: 'folder' | 'files'; folder: string }, processed: string) =>
  src.kind === 'folder' ? `${src.folder} (${processed})` : processed;

/* ---------------- picking ---------------- */

/** Whether files can be picked here and written: in a browser, only where it gives access to folders (Chrome and Edge do; Safari and Firefox do not). */
export const batchSupported = () => inTauri() || 'showDirectoryPicker' in window;

export async function pickSource(kind: 'folder' | 'files', processed: string): Promise<BatchSource | null> {
  return inTauri() ? pickTauri(kind, processed) : pickBrowser(kind, processed);
}

async function pickTauri(kind: 'folder' | 'files', processed: string): Promise<BatchSource | null> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const fs = await import('@tauri-apps/plugin-fs');
  const path = await import('@tauri-apps/api/path');
  // (a failed write leaves an original as it was, and no broken file in the separate folder)
  const { writeFileSafely } = await import('./safewrite');
  let dir: string;
  let files: string[];
  if (kind === 'folder') {
    const picked = await open({ directory: true });
    if (!picked || Array.isArray(picked)) return null;
    dir = picked;
    const entries = await fs.readDir(dir);
    files = await Promise.all(entries.filter(e => e.isFile && IMAGE_EXT.test(e.name)).map(e => path.join(dir, e.name)));
  } else {
    const picked = await open({ multiple: true, filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }] });
    if (!picked) return null;
    files = (Array.isArray(picked) ? picked : [picked]).filter(p => IMAGE_EXT.test(p));
    if (!files.length) return null;
    dir = await path.dirname(files[0]);
  }
  const folder = await path.basename(dir);
  const outDir = kind === 'folder' ? await path.join(await path.dirname(dir), outFolderName({ kind, folder }, processed)) : await path.join(dir, processed);
  const items: BatchItem[] = await Promise.all(files.sort((a, b) => a.localeCompare(b)).map(async p => {
    const name = await path.basename(p);
    return {
      name, file: { tauriPath: p, name },
      read: () => fs.readFile(p),
      write: async (data: Uint8Array, outName: string) => writeFileSafely(await path.join(await path.dirname(p), outName), data),
    };
  }));
  return {
    kind, folder, items, outLabel: outDir,
    openOutput: async () => {
      await fs.mkdir(outDir, { recursive: true });
      return {
        taken: async name => fs.exists(await path.join(outDir, name)),
        write: async (data, name) => writeFileSafely(await path.join(outDir, name), data),
      };
    },
  };
}

async function pickBrowser(kind: 'folder' | 'files', processed: string): Promise<BatchSource | null> {
  const w = window as any;
  try {
    if (kind === 'folder') {
      if (!w.showDirectoryPicker) return null;
      const dir = await w.showDirectoryPicker({ mode: 'readwrite' });
      const items: BatchItem[] = [];
      for await (const [name, h] of dir.entries()) {
        if (h.kind !== 'file' || !IMAGE_EXT.test(name)) continue;
        items.push(handleItem(name, h));
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      // the browser cannot write next to the picked folder: the separate folder goes inside it
      const outName = processed;
      return {
        kind, folder: dir.name, items, outLabel: `${dir.name}/${outName}`,
        openOutput: async () => dirOutput(await dir.getDirectoryHandle(outName, { create: true })),
      };
    }
    if (!w.showOpenFilePicker) return null;
    const hs = await w.showOpenFilePicker({ multiple: true, types: [{ description: 'Images', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'] } }] });
    const items = (hs as any[]).filter(h => IMAGE_EXT.test(h.name)).map(h => handleItem(h.name, h));
    if (!items.length) return null;
    return {
      kind, folder: '', items, outLabel: '',
      // picked files give no access to their folder: ask where the separate folder may go
      openOutput: async () => {
        const dir = await w.showDirectoryPicker({ mode: 'readwrite' });
        return dirOutput(await dir.getDirectoryHandle(processed, { create: true }));
      },
    };
  } catch (e: any) {
    if (e?.name === 'AbortError') return null;
    throw e;
  }
}

function handleItem(name: string, h: any): BatchItem {
  return {
    name, file: h,
    read: async () => new Uint8Array(await (await h.getFile()).arrayBuffer()),
    write: async (data, outName) => {
      if (outName !== name) throw new Error('rename');
      await writeHandle(h, data);
    },
  };
}

/** The separate folder in the browser (a directory handle). */
function dirOutput(out: any): BatchOutput {
  return {
    // (asked without creating: a free name is not found; a folder of that name is taken too)
    taken: name => out.getFileHandle(name).then(() => true, (e: any) => {
      if (e?.name === 'NotFoundError') return false;
      if (e?.name === 'TypeMismatchError') return true;
      throw e;
    }),
    write: async (data, name) => writeHandle(await out.getFileHandle(name, { create: true }), data),
  };
}

async function writeHandle(h: any, data: Uint8Array) {
  const ws = await h.createWritable();
  await ws.write(data);
  await ws.close();
}

/* ---------------- processing ---------------- */

const formatOf = (name: string): Exclude<BatchFormat, 'same'> =>
  /\.jpe?g$/i.test(name) ? 'jpeg' : /\.webp$/i.test(name) ? 'webp' : 'png';

const aborted = () => new DOMException('Aborted', 'AbortError');

/**
 * Process one image; returns the encoded file and its name. The steps, in this order: AI quality enhancement, AI
 * upscaling, background removal, the long side, the correction, the format.
 */
export async function processImage(bytes: Uint8Array, name: string, ops: BatchOps, ai?: BatchAi): Promise<{ data: Uint8Array; name: string }> {
  const srcFmt = formatOf(name);
  const fmt = ops.overwrite || ops.format === 'same' ? srcFmt : ops.format;
  // (a long side the window cannot give is refused before anything is made: a canvas sized past its limit wraps
  // around to a tiny one, and that picture would be written, over the original too)
  if (ops.resize && !longOk(ops.long)) throw new Error(t('batch.badSize', String(ops.long)));
  // (a damaged file: said in the interface's language, not the browser's)
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: 'from-image' } as any)
    .catch(() => { throw new Error(t('app.openFailed')); });
  // the print resolution the file states (72 when none, as Export writes it), kept in the JPEG or PNG made of it
  const ppi = readPpi(bytes.slice(0, 1 << 20).buffer) ?? 72;
  let c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  // the enhancement and the upscaling first, from the pixels of the file: the background remover then looks at the
  // cleaned picture (and with the background already removed, the upscaling network would blend the black left around
  // the subject into its edges)
  if (ops.enhance && ai) {
    const e = await ai.enhance(c);
    if (!e) throw aborted();
    c = e;
  }
  if (ops.upscale && ai) {
    const u = await ai.upscale(c);
    if (!u) throw aborted();
    c = u;
  }
  // the background removed before the size changes: the model looks at a 1024 px copy, which a picture reduced
  // first (to 800 px) would give less detail
  if (ops.removeBg && ai) {
    const a = await ai.matte(c);
    if (!a) throw aborted();
    const g = c.getContext('2d')!;
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(a, 0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-over';
  }
  // the longer side made `long` (a shorter one enlarged only when asked)
  const side = Math.max(c.width, c.height);
  if (ops.resize && (side > ops.long || (ops.enlarge && side < ops.long))) {
    const k = ops.long / side;
    const dw = Math.max(1, Math.round(c.width * k)), dh = Math.max(1, Math.round(c.height * k));
    const out = document.createElement('canvas');
    // (the sharp resampling is made for reducing: an enlarged picture is drawn with the browser's smooth filter)
    if (k > 1 || !resampleSharp(c, dw, dh, out)) {
      out.width = dw; out.height = dh;
      const g = out.getContext('2d')!;
      g.imageSmoothingQuality = 'high';
      g.drawImage(c, 0, 0, dw, dh);
    }
    // (the canvas did not take that size: nothing is written rather than a picture of another size)
    if (out.width !== dw || out.height !== dh) throw new Error(t('batch.badSize', `${dw} × ${dh}`));
    c = out;
  }
  // Auto or a saved Adjust preset
  if (ops.adjust) {
    const w = c.width, h = c.height;
    const g = c.getContext('2d')!;
    const img = g.getImageData(0, 0, w, h);
    let p: EnhanceParams | null;
    if (ops.adjust === '__auto') p = { ...ENHANCE_DEFAULTS, ...autoEnhanceParams(img.data, w, h, null) };
    else { const pr = findAdjustPreset(ops.adjust); p = pr ? { ...ENHANCE_DEFAULTS, ...pr.p } : null; }
    if (p) {
      const gpu = GpuChain.create(w, h, 0, 0, null);
      let res = gpu?.run({ kind: 'enhance', p }, img.data, w, h) ?? null;
      gpu?.dispose();
      if (!res) { res = new Uint8ClampedArray(img.data.length); enhance(p, { w, h, ox: 0, oy: 0, docW: w, docH: h }, new DetailCache(), img.data, res); }
      g.putImageData(new ImageData(res as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    }
  }
  // JPEG has no transparency: white behind it (as Export does), not black
  if (fmt === 'jpeg') {
    const g = c.getContext('2d')!;
    g.save(); g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.restore();
  }
  let blob = await new Promise<Blob>((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('encode'))), MIME[fmt], ops.quality / 100));
  if (fmt === 'jpeg' && ops.keepExif && srcFmt === 'jpeg') {
    const exif = extractExif(bytes.slice().buffer);
    if (exif) blob = await insertExif(blob, exif);
  }
  blob = await withPpi(blob, ppi);
  // the same format keeps the file name (and its extension spelling); another one gets its extension
  const outName = fmt === srcFmt && formatOf(name) === fmt && !/\.(gif|bmp)$/i.test(name) ? name : name.replace(/\.[^.]+$/, '') + EXT[fmt];
  return { data: new Uint8Array(await blob.arrayBuffer()), name: outName };
}

/**
 * Run the batch, writing into `out` (the separate folder, opened by the caller) or over the originals (null);
 * `progress(index, total, name)` before each file; `cancelled()` stops between files, and inside an AI step that
 * gives up (that file is left). An error with a file is listed and the next one goes on, unless it is not about
 * the file (a cloud service refusing the key or the account, or out of reach): every other file would fail the
 * same way; nor does it go on after a result that could not be written when a cloud service is paid for each file.
 * `stopped`: files were left.
 */
export async function runBatch(
  src: BatchSource, ops: BatchOps, out: BatchOutput | null,
  progress: (index: number, total: number, name: string) => void, cancelled: () => boolean, ai?: BatchAi,
): Promise<{ done: number; errors: { name: string; message: string }[]; stopped: boolean }> {
  const errors: { name: string; message: string }[] = [];
  /**
   * names written into the separate folder: nothing there is overwritten, neither a file of this run (a.jpg and
   * a.png both as JPEG) nor one already there (the results of an earlier run): « (2)», « (3)»… added
   */
  const used = new Set<string>();
  const unique = async (name: string) => {
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    let n = name;
    for (let k = 2; used.has(n.toLowerCase()) || (await out?.taken(n)); k++) n = `${stem} (${k})${ext}`;
    used.add(n.toLowerCase());
    return n;
  };
  /** a step sends every file to a cloud service, which charges for it */
  const paid = (ops.enhance && isService(ops.enhanceEngine)) || (ops.upscale && isService(ops.upscaleEngine)) || (ops.removeBg && isService(ops.bgEngine));
  let done = 0, i = 0;
  const total = src.items.length;
  for (; i < total; i++) {
    const it = src.items[i];
    if (cancelled()) break;
    progress(i, total, it.name);
    try {
      // over the originals a file keeps its name; GIF and BMP are saved as PNG, which would be a new file
      if (!out && /\.(gif|bmp)$/i.test(it.name)) throw new Error(t('batch.noOverwrite'));
      const r = await processImage(await it.read(), it.name, ops, ai);
      // (cancelled while it was being made, e.g. a cloud request that came back after: left, not written)
      if (cancelled()) break;
      try {
        if (out) {
          const name = await unique(r.name);
          // (cancelled while a free name was looked for in the folder)
          if (cancelled()) break;
          await out.write(r.data, name);
        } else await it.write(r.data, r.name);
      } catch (e: any) {
        // a result that cannot be written (the disk full, the drive gone, the permission lost) stops a batch that
        // sends the files to a cloud service: every file after it would be paid for and lost the same way
        console.error(e);
        throw Object.assign(new Error(t('batch.writeFailed', e?.message || String(e))), { everyFile: paid });
      }
      done++;
    } catch (e: any) {
      // (cancelled while this file was being made: it is left, without an error)
      if (cancelled()) break;
      console.error(e);
      errors.push({ name: it.name, message: e?.message || String(e) });
      if (e?.everyFile) { i++; break; }
    }
    // let the progress bar paint
    await new Promise(r => setTimeout(r, 0));
  }
  progress(total, total, '');
  return { done, errors, stopped: i < total };
}
