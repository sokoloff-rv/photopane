/**
 * Local subject segmentation (Remove Background & Select Subject) running in `ai/ortworker.ts`:
 * - BiRefNet_lite FP16 (wonfy/BiRefNet_lite-ONNX-webgpu, MIT, 118 MiB): accurate hair & fine edges.
 * - IS-Net FP16 (onnx-community/ISNet-ONNX, AGPL-3.0, 84 MiB): faster and lighter, on CPU/WASM too.
 *
 * Returns a canvas matching `src` whose alpha channel is the foreground matte.
 */
import { ensureModelLoaded, runModel, isAbortError } from './ortclient';

export type MattingModel = 'birefnet' | 'isnet';

const SIZE = 1024;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

export async function localSubjectAlpha(
  src: HTMLCanvasElement,
  model: MattingModel,
  onProgress: (stage: 'download' | 'run', p?: number) => void,
  signal?: AbortSignal,
): Promise<HTMLCanvasElement | null> {
  try {
    await ensureModelLoaded(model, p => onProgress('download', p), signal);
    if (signal?.aborted) return null;
    onProgress('run');

    const W = src.width, H = src.height;
    // Composite onto mid-grey before resizing so transparent margins do not cause dark fringes.
    const small = document.createElement('canvas');
    small.width = SIZE; small.height = SIZE;
    const sg = small.getContext('2d', { willReadFrequently: true })!;
    sg.fillStyle = '#808080';
    sg.fillRect(0, 0, SIZE, SIZE);
    sg.imageSmoothingQuality = 'high';
    sg.drawImage(src, 0, 0, SIZE, SIZE);
    const px = sg.getImageData(0, 0, SIZE, SIZE).data;

    const plane = SIZE * SIZE;
    const input = new Float32Array(3 * plane);
    if (model === 'birefnet') {
      const s0 = 1 / (255 * STD[0]), s1 = 1 / (255 * STD[1]), s2 = 1 / (255 * STD[2]);
      const o0 = MEAN[0] / STD[0], o1 = MEAN[1] / STD[1], o2 = MEAN[2] / STD[2];
      for (let i = 0; i < plane; i++) {
        const p = i * 4;
        input[i] = px[p] * s0 - o0;
        input[plane + i] = px[p + 1] * s1 - o1;
        input[2 * plane + i] = px[p + 2] * s2 - o2;
      }
    } else {
      // IS-Net preprocessor: (byte - 128) / 256
      for (let i = 0; i < plane; i++) {
        const p = i * 4;
        input[i] = (px[p] - 128) / 256;
        input[plane + i] = (px[p + 1] - 128) / 256;
        input[2 * plane + i] = (px[p + 2] - 128) / 256;
      }
    }

    const outputs = await runModel(
      model,
      [{ name: model === 'birefnet' ? 'input_image' : 'input', dims: [1, 3, SIZE, SIZE], data: input }],
      { signal },
    );
    if (signal?.aborted) return null;

    const raw = outputs[0].data;
    const maskSmall = document.createElement('canvas');
    maskSmall.width = SIZE; maskSmall.height = SIZE;
    const mg = maskSmall.getContext('2d')!;
    const img = mg.createImageData(SIZE, SIZE);
    const md = img.data;
    const isLogits = model === 'birefnet';
    for (let i = 0; i < plane; i++) {
      const v = raw[i];
      const a = isLogits
        ? (v >= 0 ? 1 / (1 + Math.exp(-v)) : Math.exp(v) / (1 + Math.exp(v)))
        : Math.max(0, Math.min(1, v));
      // Snap near-zero / near-one tails so the background is cleanly transparent (0) and the interior opaque (255)
      let byte = Math.round(a * 255);
      // (below 4: a stray value or two in a corner stretched the selection's bounds, and Crop to Selection with it)
      if (byte < 4) byte = 0;
      else if (byte > 253) byte = 255;
      const p = i * 4;
      md[p] = 255; md[p + 1] = 255; md[p + 2] = 255; md[p + 3] = byte;
    }
    mg.putImageData(img, 0, 0);

    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const og = out.getContext('2d')!;
    og.imageSmoothingQuality = 'high';
    og.drawImage(maskSmall, 0, 0, W, H);
    // Keep already-transparent pixels of the source layer transparent
    og.globalCompositeOperation = 'destination-in';
    og.drawImage(src, 0, 0, W, H);
    og.globalCompositeOperation = 'source-over';
    return out;
  } catch (e) {
    if (isAbortError(e)) return null;
    throw e;
  }
}
