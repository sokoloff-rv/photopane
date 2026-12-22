/**
 * Local ONNX models: on-demand download with progress and cancellation, stored in Cache Storage under
 * `photopane-models-v1` (the same cache `esrgan.ts` already uses). Nothing is bundled in the installer, and
 * nothing is downloaded before the user has agreed to it (ui/modeldownload.ts, or the AI settings' download button).
 */
import { t } from '../i18n';
import { gpuAllowed } from '../core/util';

export type ModelId = 'esrgan' | 'realplksr2' | 'realplksr4' | 'birefnet' | 'isnet' | 'migan' | 'lama';

export type ModelGroup = 'upscale' | 'subject' | 'fill';

export interface LocalModelInfo {
  id: ModelId;
  url: string;
  /** File size on Hugging Face (bytes), used for UI labels and fallback progress. */
  bytes: number;
  /** Short model display name («BiRefNet Lite», «RealPLKSR 2x»). */
  title: string;
  group: ModelGroup;
  nameKey: string;
  /** Files of the same model that earlier versions downloaded (another precision): removed from the cache. */
  others?: string[];
}

export const MODEL_GROUPS: { id: ModelGroup; labelKey: string }[] = [
  { id: 'upscale', labelKey: 'ai.role.upscale' },
  { id: 'subject', labelKey: 'ai.role.subject' },
  { id: 'fill', labelKey: 'ai.role.fill' },
];

export const MODEL_CACHE = 'photopane-models-v1';


export const LOCAL_MODELS: Record<ModelId, LocalModelInfo> = {
  esrgan: {
    id: 'esrgan',
    url: 'https://huggingface.co/jonathanst29/tinier-upscale-models/resolve/main/realesr-general-x4v3.onnx',
    bytes: 4_866_396,
    title: 'Real-ESRGAN',
    group: 'upscale',
    nameKey: 'ai.model.esrgan',
  },
  realplksr2: {
    id: 'realplksr2',
    url: 'https://huggingface.co/gumka/realplksr-onnx/resolve/main/model_x2.onnx',
    bytes: 29_627_920,
    title: 'RealPLKSR 2x',
    group: 'upscale',
    nameKey: 'ai.model.realplksr2',
  },
  realplksr4: {
    id: 'realplksr4',
    url: 'https://huggingface.co/gumka/realplksr-onnx/resolve/main/model_x4.onnx',
    bytes: 29_711_010,
    title: 'RealPLKSR 4x',
    group: 'upscale',
    nameKey: 'ai.model.realplksr4',
  },
  birefnet: {
    id: 'birefnet',
    url: 'https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu/resolve/main/onnx/model_fp16.onnx',
    bytes: 123_210_389,
    title: 'BiRefNet Lite',
    group: 'subject',
    nameKey: 'ai.model.birefnet',
  },
  isnet: {
    id: 'isnet',
    // half precision (float32 in and out): the 8-bit file (model_int8.onnx) runs neither on WebGPU, which has no
    // 8-bit operations, nor fast on the processor; 1024 × 1024 took 66 s with it either way, 0.06 s on WebGPU
    // and 11 s on the processor (one thread) in half precision
    url: 'https://huggingface.co/onnx-community/ISNet-ONNX/resolve/3fe6e3db3e32c69aadde61fe388ddb1a0574440c/onnx/model_fp16.onnx',
    bytes: 88_116_798,
    others: ['https://huggingface.co/onnx-community/ISNet-ONNX/resolve/main/onnx/model_int8.onnx'],
    title: 'IS-Net',
    group: 'subject',
    nameKey: 'ai.model.isnet',
  },
  // the content-aware fill's neural methods (pinned to a revision: the files are not taken on trust as they change)
  migan: {
    id: 'migan',
    // (published by MI-GAN's first author, Picsart AI Research, MIT)
    url: 'https://huggingface.co/andraniksargsyan/migan/resolve/406830d0fa60666da0071c342ad2fbc8f30c5c64/migan.onnx',
    bytes: 29_546_882,
    title: 'MI-GAN',
    group: 'fill',
    nameKey: 'ai.model.migan',
  },
  lama: {
    id: 'lama',
    // (big-lama exported to ONNX by Carve, Apache-2.0)
    url: 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx',
    bytes: 208_044_816,
    title: 'LaMa',
    group: 'fill',
    nameKey: 'ai.model.lama',
  },
};

export const ALL_MODEL_IDS = Object.keys(LOCAL_MODELS) as ModelId[];

/** The models run on the graphics card (WebGPU): the browser has it, and it is not turned off in the settings. */
export const hasWebGpu = () => gpuAllowed() && typeof navigator !== 'undefined' && 'gpu' in navigator;
export const modelSizeMb = (id: ModelId) => Math.max(1, Math.round(LOCAL_MODELS[id].bytes / 1_048_576));

async function openCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  // (the storage can refuse even to be reached, a SecurityError thrown at once: then there is no cache)
  try { return await caches.open(MODEL_CACHE); } catch { return null; }
}

/** The model's file is in the cache storage of this computer. */
export async function isModelCached(id: ModelId): Promise<boolean> {
  const cache = await openCache();
  if (!cache) return false;
  return !!(await cache.match(LOCAL_MODELS[id].url).catch(() => undefined));
}

/** Nothing has to be downloaded to use the model: its file is in the cache, or kept in memory (see `held`). */
export async function isModelDownloaded(id: ModelId): Promise<boolean> {
  return held.has(id) || isModelCached(id);
}

export interface CachedModelEntry { id: ModelId; bytes: number }

/** Files of models that nothing uses any more (IS-Net's 8-bit one), removed from the cache: a while after start. */
export async function dropUnusedModelFiles() {
  const cache = await openCache();
  if (!cache) return;
  for (const id of ALL_MODEL_IDS) for (const url of LOCAL_MODELS[id].others ?? []) await cache.delete(url).catch(() => {});
}

export async function listCachedModels(): Promise<CachedModelEntry[]> {
  const cache = await openCache();
  if (!cache) return [];
  const out: CachedModelEntry[] = [];
  for (const id of ALL_MODEL_IDS) {
    const m = LOCAL_MODELS[id];
    // a file of the model that nothing uses any more (IS-Net's 8-bit one): not kept, nor counted
    for (const url of m.others ?? []) await cache.delete(url).catch(() => {});
    const hit = await cache.match(m.url).catch(() => undefined);
    if (!hit) continue;
    const len = +(hit.headers.get('content-length') || 0);
    out.push({ id, bytes: len || m.bytes });
  }
  return out;
}

export async function deleteCachedModel(id: ModelId): Promise<void> {
  dropHeldModel(id);
  const cache = await openCache();
  if (cache) for (const url of [LOCAL_MODELS[id].url, ...(LOCAL_MODELS[id].others ?? [])]) await cache.delete(url).catch(() => {});
}

/** Models the user has agreed to download (asked with the model's size before anything is fetched). */
const agreed = new Set<ModelId>();
export function allowDownload(id: ModelId) { agreed.add(id); }

export async function clearModelCache(): Promise<void> {
  dropHeldModel();
  if (typeof caches !== 'undefined') await caches.delete(MODEL_CACHE).catch(() => {});
}

/* ---------------- models the browser would not keep ---------------- */
/**
 * The bytes of models that could not be put into the cache storage (a private window has none, or the room the
 * browser gives the site has run out): kept in memory in the file's place until the program is closed, so that the
 * model is not downloaded again each time it is needed. The most recently used is last. The last one always stays;
 * earlier ones stay while all of them together are within `modelMemory.limit`, and those a running job needs (a batch
 * with two models: `keepModels`) stay for as long as it runs.
 */
const held = new Map<ModelId, ArrayBuffer>();
/**
 * How much of them is kept at most, beyond the last one and those in use: room for the two largest models that are
 * used in turn (LaMa's fill and BiRefNet's background removal, 316 MiB together).
 */
export const modelMemory = { limit: 330 * 1_048_576 };
const inUse = new Map<ModelId, number>();
/** Models let go from memory to make room for others: the next use of one has to download it again, and says so. */
const madeRoom = new Set<ModelId>();
/** The model was kept in memory in place of a file and had to give its place to others (until it is downloaded again). */
export const wasDroppedForRoom = (id: ModelId) => madeRoom.has(id);

function trimHeld() {
  let total = 0;
  for (const b of held.values()) total += b.byteLength;
  const ids = [...held.keys()];
  for (const id of ids.slice(0, -1)) {
    if (total <= modelMemory.limit) break;
    if (inUse.get(id)) continue;
    total -= held.get(id)!.byteLength;
    held.delete(id);
    madeRoom.add(id);
  }
}

function hold(id: ModelId, bytes: ArrayBuffer) {
  held.delete(id);
  held.set(id, bytes);
  madeRoom.delete(id);
  trimHeld();
}

/** The models kept in memory in place of a file in the cache, with their sizes. */
export const heldModels = (): CachedModelEntry[] => [...held].map(([id, b]) => ({ id, bytes: b.byteLength }));

/** A model's bytes kept in memory let go (all of them without `id`). */
export function dropHeldModel(id?: ModelId) {
  if (id) held.delete(id); else held.clear();
}

/**
 * A job that goes from one of these models to another again and again begins (a batch that enhances and removes the
 * background): those of them that are kept in memory stay there whatever their size, until the function returned is
 * called.
 */
export function keepModels(ids: ModelId[]): () => void {
  for (const id of ids) inUse.set(id, (inUse.get(id) ?? 0) + 1);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    for (const id of ids) { const n = (inUse.get(id) ?? 1) - 1; if (n > 0) inUse.set(id, n); else inUse.delete(id); }
    trimHeld();
  };
}

/** Told the first time a model could not be put into the cache storage (once for the program's run). */
let notSavedListener: (() => void) | null = null;
let notSavedSaid = false;
export const onModelNotSaved = (fn: () => void) => { notSavedListener = fn; };
function notSaved() {
  if (notSavedSaid) return;
  notSavedSaid = true;
  notSavedListener?.();
}

/**
 * A downloaded file of the size the model has: exactly, for a model pinned to a revision (that file never changes);
 * within half to twice it for one taken from the main branch, which its author may replace with another export.
 */
const pinned = (info: LocalModelInfo) => /\/resolve\/[0-9a-f]{40}\//.test(info.url);
function expectedSize(info: LocalModelInfo, n: number): boolean {
  return pinned(info) ? n === info.bytes : n > info.bytes / 2 && n < info.bytes * 2;
}

/** The bytes handed to the cache storage a piece at a time: views of the one buffer, nothing copied here. */
const PUT_CHUNK = 1 << 20;
function piecesOf(buf: Uint8Array): ReadableStream<Uint8Array> {
  let off = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (off >= buf.length) { c.close(); return; }
      const end = Math.min(buf.length, off + PUT_CHUNK);
      c.enqueue(buf.subarray(off, end));
      off = end;
    },
  });
}

/** The model's file put into the cache storage; false when the browser would not keep it. */
async function store(cache: Cache, info: LocalModelInfo, buf: Uint8Array): Promise<boolean> {
  const headers = { 'content-type': 'application/octet-stream', 'content-length': String(buf.length) };
  try {
    await cache.put(info.url, new Response(piecesOf(buf), { headers }));
  } catch (e: any) {
    if (e?.name === 'QuotaExceededError') return false;
    // (a browser that does not take the bytes piece by piece: given whole, which it copies)
    try { await cache.put(info.url, new Response(buf as BufferSource as BodyInit, { headers })); } catch { return false; }
  }
  // (a storage that takes the file and keeps nothing is no cache either)
  return !!(await cache.match(info.url).catch(() => undefined));
}

/**
 * Return a model's ONNX bytes from Cache Storage, or download and cache them once. The buffer is the caller's own (it
 * is handed over to the worker).
 * Throws AbortError when cancelled via `signal`.
 */
export const fetchModelBytes = (id: ModelId, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<ArrayBuffer> =>
  obtain(id, true, onProgress, signal) as Promise<ArrayBuffer>;

/** The model downloaded and cached when it is not there yet (before a job that needs it, or from the AI settings). */
export async function downloadModel(id: ModelId, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<void> {
  await obtain(id, false, onProgress, signal);
}

/** (whatever else needs the same model would fail the same way, after another attempt to download it) */
const notDownloaded = () => Object.assign(new Error(t('ai.err.modelDownload')), { everyFile: true });

/**
 * The model's file made available, and its bytes when `want`. While it downloads the bytes are in one buffer of the
 * file's size, written into as they come; the cache storage is given views of that buffer, and the buffer itself is
 * what is returned. A file the browser would not keep stays in memory instead (`held`), said once.
 */
async function obtain(id: ModelId, want: boolean, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const info = LOCAL_MODELS[id];
  const mem = held.get(id);
  // (kept in memory: the worker gets a copy, this one stays for the next time)
  if (mem) { hold(id, mem); return want ? mem.slice(0) : null; }
  const cache = await openCache();
  const hit = cache ? await cache.match(info.url).catch(() => undefined) : undefined;
  if (hit) return want ? hit.arrayBuffer() : null;
  // never without the user's yes: a way in that forgot to ask fails instead of downloading unasked
  if (!agreed.has(id)) throw new Error(t('ai.err.modelNotAgreed'));

  let r: Response;
  try {
    r = await fetch(info.url, { signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    console.error(e);
    throw notDownloaded();
  }
  if (!r.ok || !r.body) { console.error(`PhotoPane: ${id} download failed: HTTP ${r.status}`); throw notDownloaded(); }
  // a page in place of the file (a Wi-Fi sign-in page, a proxy's notice) is not kept as the model
  const type = r.headers.get('content-type') ?? '';
  if (/^text\/|html|json|xml/i.test(type)) {
    await r.body.cancel().catch(() => {});
    console.error(`PhotoPane: ${id} download failed: ${type} instead of the model`);
    throw notDownloaded();
  }

  const declared = +(r.headers.get('content-length') || 0);
  const total = declared || info.bytes;
  // the most a file taken for this model can have: what comes beyond it is not waited for, nor given memory
  const most = pinned(info) ? info.bytes : info.bytes * 2 - 1;
  const reader = r.body.getReader();
  // one buffer of the size the file is expected to have (a server that sends more makes it grow, which is rare)
  let buf = new Uint8Array(Math.min(most, Math.max(declared, info.bytes)));
  let got = 0;
  try {
    for (;;) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new DOMException('Aborted', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (got + value.length > most) { got += value.length; await reader.cancel().catch(() => {}); break; }
      if (got + value.length > buf.length) {
        const grown = new Uint8Array(Math.min(most, Math.max(got + value.length, Math.ceil(buf.length * 1.5))));
        grown.set(buf.subarray(0, got));
        buf = grown;
      }
      buf.set(value, got);
      got += value.length;
      if (total) onProgress?.(Math.min(1, got / total));
    }
  } catch (e: any) {
    await reader.cancel().catch(() => {});
    if (e?.name === 'AbortError') throw e;
    console.error(e);
    throw notDownloaded();
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  // a download cut short, or a file that is not the model, is not kept either: less than the server said it sent
  // (more is a compressed transfer), or not the size the model has
  if ((declared && got < declared) || !expectedSize(info, got)) {
    console.error(`PhotoPane: ${id} download failed: ${got} bytes received, ${declared || '?'} sent, ${info.bytes} expected`);
    throw notDownloaded();
  }
  // (a buffer larger than the file, when the server did not say its size: cut to it, in place where the browser can)
  if (got < buf.length) {
    const whole = buf.buffer as ArrayBuffer & { transfer?: (n: number) => ArrayBuffer };
    buf = typeof whole.transfer === 'function' ? new Uint8Array(whole.transfer(got)) : buf.slice(0, got);
  }

  madeRoom.delete(id);
  if (cache && await store(cache, info, buf)) {
    // the same model in another precision, downloaded earlier, is not needed any more
    for (const url of info.others ?? []) await cache.delete(url).catch(() => {});
    return buf.buffer as ArrayBuffer;
  }
  // not kept by the browser: kept here until the program is closed, and said once
  hold(id, buf.buffer as ArrayBuffer);
  notSaved();
  return want ? (buf.buffer as ArrayBuffer).slice(0) : null;
}
