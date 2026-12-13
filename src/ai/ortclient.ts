/**
 * Main-thread client for `ai/ortworker.ts`: downloads/caches models, keeps one warm worker between
 * operations, lets it go after a while without use, and aborts downloads or terminates the worker immediately when
 * the user cancels.
 */
import { ModelId, fetchModelBytes, deleteCachedModel, clearModelCache, keepModels } from './models';
import { gpuAllowed } from '../core/util';
import { t } from '../i18n';
import type { WireTensor, WorkerReq, WorkerRes } from './ortworker';

/** A model's input: float32 values, or bytes (Uint8Array, for a model that takes uint8). */
export interface TensorInput { name?: string; dims: number[]; data: Float32Array | Uint8Array }
export interface TensorOutput { name: string; dims: number[]; data: Float32Array | Uint8Array }

/**
 * How long the worker, with the model it has loaded, is kept after its last use. Then it is terminated: releasing
 * the session alone would give nothing back, as the runtime's WebAssembly memory, grown to hold the model, never
 * shrinks; only the end of the worker frees it (and the model's buffers on the graphics card). The next use starts a
 * new worker and loads the model from the cache again, a matter of seconds.
 */
export const MODEL_IDLE_MS = 5 * 60_000;

const realWorker = () => new Worker(new URL('./ortworker.ts', import.meta.url), { type: 'module' });
let createWorker: () => Worker = realWorker;
let worker: Worker | null = null;
let loadedModel: ModelId | null = null;
/** whether the loaded model was let use the graphics card (the settings may have changed since) */
let loadedGpu = true;
/**
 * Models that ended on the processor though the graphics card was allowed (WebGPU failed for them, at loading or in
 * a run): loaded for the processor from then on. The worker remembers this too, but only for as long as it lives.
 */
const cpuOnly = new Set<ModelId>();
let nextId = 1;
const pending = new Map<number, { model?: ModelId; resolve: (r: WorkerRes) => void; reject: (e: Error) => void }>();
/** the jobs under way that keep the worker whatever the pauses in them (see modelJob) */
let jobs = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The worker's idle time starts anew: counted only while it has nothing to do (no request waiting for its answer, no
 * job under way), so it never ends in the middle of an operation.
 */
function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (!worker || pending.size || jobs) return;
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (worker && !pending.size && !jobs) killWorker();
  }, MODEL_IDLE_MS);
}

function ensureWorker(): Worker {
  if (!worker) {
    const w = worker = createWorker();
    // (a worker already let go has nothing more to say here: neither a late answer nor an error of its ending)
    w.onmessage = (e: MessageEvent<WorkerRes>) => {
      if (worker !== w) return;
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok) {
        if (e.data.gpu === false && loadedGpu && p.model) cpuOnly.add(p.model);
        p.resolve(e.data);
      } else p.reject(new Error(e.data.error));
      armIdle();
    };
    w.onerror = e => { if (worker === w) killWorker(new Error(e.message || 'ONNX worker failed')); };
  }
  return worker;
}

function killWorker(reason?: Error) {
  clearTimeout(idleTimer);
  idleTimer = undefined;
  if (worker) { const w = worker; worker = null; w.terminate(); }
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
      model: (req as { modelId?: ModelId }).modelId,
      resolve: r => { signal?.removeEventListener('abort', onAbort); resolve(r); },
      reject: e => { signal?.removeEventListener('abort', onAbort); reject(e); },
    });
    // (at work: not idle)
    clearTimeout(idleTimer);
    idleTimer = undefined;
    w.postMessage({ ...req, id }, transfer);
  });
}

/**
 * A long job that uses these models begins (a batch): until the function returned is called, the worker is not let
 * go for being idle, however long the pauses between its pictures, and those of the models that could not be cached
 * stay in memory (see `keepModels`).
 */
export function modelJob(ids: ModelId[]): () => void {
  jobs++;
  clearTimeout(idleTimer);
  idleTimer = undefined;
  const release = keepModels(ids);
  let over = false;
  return () => {
    if (over) return;
    over = true;
    jobs--;
    release();
    armIdle();
  };
}

/**
 * For the tests: a stand-in for the worker (no runtime, no model), or the real one again with null. The worker at
 * work, if any, is let go.
 */
export function setWorkerFactory(make: (() => Worker) | null) {
  killWorker();
  createWorker = make ?? realWorker;
}

/** For the tests: the model the worker has loaded (null: none, or no worker). */
export const loadedModelId = (): ModelId | null => (worker ? loadedModel : null);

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
    // (set before the answer: it says whether the card was really used, see cpuOnly)
    loadedGpu = gpu;
    await callWorker({ kind: 'load', modelId, bytes, gpu: gpu && !cpuOnly.has(modelId) } as any, [bytes], signal);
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

/**
 * The loaded model let go (any model without `id`): with the worker, which is what gives its memory back, unless the
 * worker is at work; then only the session goes.
 */
async function unload(id?: ModelId) {
  if (!worker || (id && loadedModel !== id)) return;
  if (!pending.size && !jobs) { killWorker(); return; }
  loadedModel = null;
  await callWorker({ kind: 'release', modelId: id } as any).catch(() => {});
}

export async function removeLocalModel(id: ModelId): Promise<void> {
  await unload(id);
  await deleteCachedModel(id);
}

export async function purgeLocalModels(): Promise<void> {
  await unload();
  await clearModelCache();
}
