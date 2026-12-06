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

export async function isModelCached(id: ModelId): Promise<boolean> {
  const cache = await openCache();
  if (!cache) return false;
  return !!(await cache.match(LOCAL_MODELS[id].url).catch(() => undefined));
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
  const cache = await openCache();
  if (cache) for (const url of [LOCAL_MODELS[id].url, ...(LOCAL_MODELS[id].others ?? [])]) await cache.delete(url).catch(() => {});
}

/** Models the user has agreed to download (asked with the model's size before anything is fetched). */
const agreed = new Set<ModelId>();
export function allowDownload(id: ModelId) { agreed.add(id); }

export async function clearModelCache(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(MODEL_CACHE).catch(() => {});
}

/**
 * A downloaded file of the size the model has: exactly, for a model pinned to a revision (that file never changes);
 * within half to twice it for one taken from the main branch, which its author may replace with another export.
 */
function expectedSize(info: LocalModelInfo, n: number): boolean {
  return /\/resolve\/[0-9a-f]{40}\//.test(info.url) ? n === info.bytes : n > info.bytes / 2 && n < info.bytes * 2;
}

/**
 * Return a model's ONNX bytes from Cache Storage, or download and cache them once.
 * Throws AbortError when cancelled via `signal`.
 */
export async function fetchModelBytes(
  id: ModelId,
  onProgress?: (p: number) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const info = LOCAL_MODELS[id];
  const cache = await openCache();
  const hit = cache ? await cache.match(info.url).catch(() => undefined) : undefined;
  if (hit) return hit.arrayBuffer();
  // never without the user's yes: a way in that forgot to ask fails instead of downloading unasked
  if (!agreed.has(id)) throw new Error(t('ai.err.modelNotAgreed'));

  let r: Response;
  try {
    r = await fetch(info.url, { signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    console.error(e);
    throw new Error(t('ai.err.modelDownload'));
  }
  if (!r.ok || !r.body) { console.error(`PhotoPane: ${id} download failed: HTTP ${r.status}`); throw new Error(t('ai.err.modelDownload')); }
  // a page in place of the file (a Wi-Fi sign-in page, a proxy's notice) is not kept as the model
  const type = r.headers.get('content-type') ?? '';
  if (/^text\/|html|json|xml/i.test(type)) {
    await r.body.cancel().catch(() => {});
    console.error(`PhotoPane: ${id} download failed: ${type} instead of the model`);
    throw new Error(t('ai.err.modelDownload'));
  }

  const declared = +(r.headers.get('content-length') || 0);
  const total = declared || info.bytes;
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  try {
    for (;;) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new DOMException('Aborted', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      got += value.length;
      if (total) onProgress?.(Math.min(1, got / total));
    }
  } catch (e: any) {
    await reader.cancel().catch(() => {});
    if (e?.name === 'AbortError') throw e;
    console.error(e);
    throw new Error(t('ai.err.modelDownload'));
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  // a download cut short, or a file that is not the model, is not kept either: less than the server said it sent
  // (more is a compressed transfer), or not the size the model has
  if ((declared && got < declared) || !expectedSize(info, got)) {
    console.error(`PhotoPane: ${id} download failed: ${got} bytes received, ${declared || '?'} sent, ${info.bytes} expected`);
    throw new Error(t('ai.err.modelDownload'));
  }

  const buf = new Uint8Array(got);
  let off = 0;
  for (const p of parts) { buf.set(p, off); off += p.length; }
  if (cache) {
    await cache.put(
      info.url,
      new Response(buf.slice().buffer, {
        headers: { 'content-type': 'application/octet-stream', 'content-length': String(got) },
      }),
    ).catch(() => {});
    // the same model in another precision, downloaded earlier, is not needed any more
    for (const url of info.others ?? []) await cache.delete(url).catch(() => {});
  }
  return buf.buffer;
}
