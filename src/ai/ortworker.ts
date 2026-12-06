/**
 * Dedicated Web Worker running ONNX Runtime Web (WebGPU with per-model WASM fallback) so single-shot
 * models never block the editor UI or the Cancel button. Keeps at most one session loaded at a time.
 */
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import type { ModelId } from './models';

/** The element types the models take and give: most are float32, MI-GAN works on bytes. */
export type TensorType = 'float32' | 'uint8';

export interface WireTensor {
  name: string;
  type: TensorType;
  dims: number[];
  data: ArrayBuffer;
}

export type WorkerReq =
  /** `gpu`: false when the graphics card is turned off in the settings (the model then runs on the CPU) */
  | { id: number; kind: 'load'; modelId: ModelId; bytes: ArrayBuffer; gpu?: boolean }
  | { id: number; kind: 'run'; modelId: ModelId; inputs: WireTensor[] }
  | { id: number; kind: 'release'; modelId?: ModelId };

export type WorkerRes =
  | { id: number; ok: true; gpu?: boolean; outputs?: WireTensor[] }
  | { id: number; ok: false; error: string };

type Ort = typeof import('onnxruntime-web/webgpu');

let ortP: Promise<Ort> | null = null;
function getOrt(): Promise<Ort> {
  return (ortP ||= import('onnxruntime-web/webgpu').then(ort => {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl, mjs: mjsUrl };
    ort.env.wasm.proxy = false;
    return ort;
  }));
}

interface ActiveSession {
  modelId: ModelId;
  /** Kept until the first GPU run succeeds, in case the driver fails mid-run and we fall back to CPU. */
  bytes: Uint8Array | null;
  gpu: boolean;
  /** the graphics card was allowed when it was loaded */
  allowGpu: boolean;
  s: import('onnxruntime-web').InferenceSession;
}

let active: ActiveSession | null = null;
const gpuFailed = new Set<ModelId>();

async function releaseActive() {
  if (!active) return;
  const old = active;
  active = null;
  await old.s.release().catch(() => {});
}

async function createSession(modelId: ModelId, bytes: Uint8Array, allowGpu: boolean): Promise<ActiveSession> {
  const ort = await getOrt();
  if (allowGpu && !gpuFailed.has(modelId) && 'gpu' in navigator) {
    try {
      const s = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] });
      return { modelId, bytes, gpu: true, allowGpu, s };
    } catch (e) {
      console.warn(`PhotoPane: WebGPU unavailable for ${modelId}, using CPU`, e);
      gpuFailed.add(modelId);
    }
  }
  const s = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  return { modelId, bytes: null, gpu: false, allowGpu, s };
}

async function handle(req: WorkerReq) {
  const post = (msg: WorkerRes, transfer: Transferable[] = []) =>
    (self as unknown as Worker).postMessage(msg, transfer);

  try {
    if (req.kind === 'release') {
      if (!req.modelId || active?.modelId === req.modelId) await releaseActive();
      post({ id: req.id, ok: true });
      return;
    }

    if (req.kind === 'load') {
      const allowGpu = req.gpu !== false;
      if (active?.modelId === req.modelId && active.allowGpu === allowGpu) {
        post({ id: req.id, ok: true, gpu: active.gpu });
        return;
      }
      await releaseActive();
      active = await createSession(req.modelId, new Uint8Array(req.bytes), allowGpu);
      post({ id: req.id, ok: true, gpu: active.gpu });
      return;
    }

    if (req.kind === 'run') {
      if (!active || active.modelId !== req.modelId) throw new Error(`Model ${req.modelId} is not loaded`);
      const ort = await getOrt();
      const buildFeeds = () => {
        const feeds: Record<string, import('onnxruntime-web').Tensor> = {};
        for (let i = 0; i < req.inputs.length; i++) {
          const inp = req.inputs[i];
          const data = inp.type === 'uint8' ? new Uint8Array(inp.data) : new Float32Array(inp.data);
          feeds[inp.name || active!.s.inputNames[i]] = new ort.Tensor(inp.type, data, inp.dims);
        }
        return feeds;
      };

      let res: Record<string, import('onnxruntime-web').Tensor>;
      try {
        res = await active.s.run(buildFeeds());
        if (active.gpu && active.bytes) active.bytes = null;
      } catch (e) {
        if (!active.gpu || !active.bytes) throw e;
        console.warn(`PhotoPane: WebGPU run failed for ${req.modelId}, falling back to CPU`, e);
        gpuFailed.add(req.modelId);
        const { modelId, bytes, allowGpu } = active;
        await releaseActive();
        active = await createSession(modelId, bytes, allowGpu);
        res = await active.s.run(buildFeeds());
      }

      const outputs: WireTensor[] = [];
      const transfer: Transferable[] = [];
      for (const name of active.s.outputNames) {
        const tensor = res[name];
        // (copied out of the runtime's memory before the tensor is let go)
        const type: TensorType = tensor.type === 'uint8' ? 'uint8' : 'float32';
        const copy = type === 'uint8' ? new Uint8Array(tensor.data as Uint8Array) : new Float32Array(tensor.data as Float32Array);
        tensor.dispose?.();
        outputs.push({ name, type, dims: [...tensor.dims], data: copy.buffer });
        transfer.push(copy.buffer);
      }
      post({ id: req.id, ok: true, gpu: active.gpu, outputs }, transfer);
    }
  } catch (e: any) {
    post({ id: req.id, ok: false, error: e?.message || String(e) });
  }
}

let chain = Promise.resolve();
self.onmessage = (e: MessageEvent<WorkerReq>) => {
  chain = chain.then(() => handle(e.data));
};
