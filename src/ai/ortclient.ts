/**
 * Main-thread client for `ai/ortworker.ts`: downloads/caches models, keeps one warm worker between
 * operations, and aborts downloads or terminates the worker immediately when the user cancels.
 */
import { ModelId, fetchModelBytes, deleteCachedModel, clearModelCache } from './models';
import { gpuAllowed } from '../core/util';
import { t } from '../i18n';
import type { WireTensor, WorkerReq, WorkerRes } from './ortworker';

/** A model's input: float32 values, or bytes (Uint8Array, for a model that takes uint8). */
export interface TensorInput { name?: string; dims: number[]; data: Float32Array | Uint8Array }
export interface TensorOutput { name: string; dims: number[]; data: Float32Array | Uint8Array }

let worker: Worker | null = null;
let loadedModel: ModelId | null = null;
/** whether the loaded model was let use the graphics card (the settings may have changed since) */
let loadedGpu = true;
let nextId = 1;
const pending = new Map<number, { resolve: (r: WorkerRes) => void; reject: (e: Error) => void }>();

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./ortworker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerRes>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data);
      else p.reject(new Error(e.data.error));
    };
    worker.onerror = e => killWorker(new Error(e.message || 'ONNX worker failed'));
  }
  return worker;
}

function killWorker(reason?: Error) {
  if (worker) { worker.terminate(); worker = null; }
  loadedModel = null;
  const err = reason ?? new DOMException('Aborted', 'AbortError');
  for (const [, p] of pending) p.reject(err as Error);
  pending.clear();
}

function callWorker(req: Omit<WorkerReq, 'id'>, transfer: Transferable[] = [], signal?: AbortSignal): Promise<WorkerRes> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  const w = ensureWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const onAbort = () => killWorker(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
      resolve: r => { signal?.removeEventListener('abort', onAbort); resolve(r); },
      reject: e => { signal?.removeEventListener('abort', onAbort); reject(e); },
    });
    w.postMessage({ ...req, id }, transfer);
  });
}

export const isAbortError = (e: unknown) =>
  (e instanceof DOMException && e.name === 'AbortError') || (e as any)?.name === 'AbortError';

export async function ensureModelLoaded(
  modelId: ModelId,
  onDownload?: (p: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const gpu = gpuAllowed();
  if (worker && loadedModel === modelId && loadedGpu === gpu) return;
  const bytes = await fetchModelBytes(modelId, onDownload, signal);
  // (the worker lets the model it has go before it loads this one: should the load fail, none is loaded)
  loadedModel = null;
  try {
    await callWorker({ kind: 'load', modelId, bytes, gpu } as any, [bytes], signal);
  } catch (e) {
    // a file the runtime cannot read as a model (a damaged download, a page saved in its place by an earlier
    // version): removed, so that the next run downloads it again instead of failing the same way for good. Other
    // failures (no memory, the runtime not loaded) leave the file
    if (!isAbortError(e) && /ERROR_CODE: (7|10)\b|protobuf/i.test((e as Error)?.message ?? '')) {
      console.error(e);
      await deleteCachedModel(modelId);
      // (batch processing stops at it: every other file needs the same model)
      throw Object.assign(new Error(t('ai.err.modelBroken')), { everyFile: true });
    }
    throw e;
  }
  loadedModel = modelId;
  loadedGpu = gpu;
}

export async function runModel(
  modelId: ModelId,
  inputs: TensorInput[],
  opts?: { onDownload?: (p: number) => void; signal?: AbortSignal },
): Promise<TensorOutput[]> {
  await ensureModelLoaded(modelId, opts?.onDownload, opts?.signal);
  const wire: WireTensor[] = [];
  const transfer: Transferable[] = [];
  for (const inp of inputs) {
    const buf = inp.data.byteOffset === 0 && inp.data.byteLength === inp.data.buffer.byteLength
      ? inp.data.buffer as ArrayBuffer
      : inp.data.slice().buffer as ArrayBuffer;
    wire.push({ name: inp.name ?? '', type: inp.data instanceof Uint8Array ? 'uint8' : 'float32', dims: inp.dims, data: buf });
    transfer.push(buf);
  }
  const res = await callWorker({ kind: 'run', modelId, inputs: wire } as any, transfer, opts?.signal);
  if (!res.ok || !res.outputs) throw new Error('No output from model');
  return res.outputs.map(o => ({ name: o.name, dims: o.dims, data: o.type === 'uint8' ? new Uint8Array(o.data) : new Float32Array(o.data) }));
}

export async function removeLocalModel(id: ModelId): Promise<void> {
  if (worker && loadedModel === id) {
    loadedModel = null;
    await callWorker({ kind: 'release', modelId: id } as any).catch(() => {});
  }
  await deleteCachedModel(id);
}

export async function purgeLocalModels(): Promise<void> {
  if (worker) {
    loadedModel = null;
    await callWorker({ kind: 'release' } as any).catch(() => {});
  }
  await clearModelCache();
}
