/**
 * Local ONNX models: on-demand download with progress and cancellation, stored in Cache Storage under
 * `photopane-models-v1` (the same cache `esrgan.ts` already uses). Nothing is bundled in the installer.
 */
import { t } from '../i18n';

export type ModelId = 'esrgan' | 'realplksr2' | 'realplksr4' | 'birefnet' | 'isnet' | 'migan' | 'lama';

export type ModelGroup = 'upscale' | 'subject' | 'fill';

export interface LocalModelInfo {
  id: ModelId;
  url: string;
  /** File size on Hugging Face (bytes), used for UI labels and fallback progress. */
  bytes: number;
  /** Short model display name («BiRefNet Lite», «RealPLKSR 2×»). */
  title: string;
  group: ModelGroup;
  nameKey: string;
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
    title: 'RealPLKSR 2×',
    group: 'upscale',
    nameKey: 'ai.model.realplksr2',
  },
  realplksr4: {
    id: 'realplksr4',
    url: 'https://huggingface.co/gumka/realplksr-onnx/resolve/main/model_x4.onnx',
    bytes: 29_711_010,
    title: 'RealPLKSR 4×',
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
    url: 'https://huggingface.co/onnx-community/ISNet-ONNX/resolve/main/onnx/model_int8.onnx',
    bytes: 44_313_923,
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

export const hasWebGpu = () => typeof navigator !== 'undefined' && 'gpu' in navigator;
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

export async function listCachedModels(): Promise<CachedModelEntry[]> {
  const cache = await openCache();
  if (!cache) return [];
  const out: CachedModelEntry[] = [];
  for (const id of ALL_MODEL_IDS) {
    const m = LOCAL_MODELS[id];
    const hit = await cache.match(m.url).catch(() => undefined);
    if (!hit) continue;
    const len = +(hit.headers.get('content-length') || 0);
    out.push({ id, bytes: len || m.bytes });
  }
  return out;
}

export async function deleteCachedModel(id: ModelId): Promise<void> {
  const cache = await openCache();
  if (cache) await cache.delete(LOCAL_MODELS[id].url).catch(() => {});
}

export async function clearModelCache(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(MODEL_CACHE).catch(() => {});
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

  let r: Response;
  try {
    r = await fetch(info.url, { signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new Error(t('ai.err.modelDownload'));
  }
  if (!r.ok || !r.body) throw new Error(t('ai.err.modelDownload'));

  const total = +(r.headers.get('content-length') || 0) || info.bytes;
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
    throw new Error(t('ai.err.modelDownload'));
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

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
  }
  return buf.buffer;
}
