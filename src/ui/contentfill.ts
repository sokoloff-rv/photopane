/**
 * Content-aware fill in the editor: Edit → Fill with «Content-Aware» (the selection on the active layer) and the
 * crop's «Extend: content-aware» (the new area around the picture), by one of its methods: pieces of the picture
 * (core/inpaint.ts, in a worker) or a local neural network (ai/neuralfill.ts, the model in the ONNX worker). Either
 * runs behind a progress window that can be cancelled.
 */
import { app } from '../app';
import { t } from '../i18n';
import { createCanvas, ctx2d, Rect } from '../core/util';
import { Layer } from '../core/layer';
import { goOnOver } from '../core/join';
import type { Doc } from '../core/document';
import { busy, toast } from './dialog';
import type { FillMethod } from '../ai/cloud';
import { LOCAL_MODELS, hasWebGpu, isModelDownloaded, modelSizeMb } from '../ai/models';
import { ensureModelLoaded, isAbortError } from '../ai/ortclient';
import { confirmModelDownload } from './modeldownload';
import type { NeuralLayout, NeuralModel } from '../ai/neuralfill';

/**
 * The picture with the area filled; `hole`: still 1 where a pixel could not be filled (nothing to take from),
 * `left` how many.
 */
interface FillResult { img: Uint8ClampedArray; ok: boolean; hole: Uint8Array; left: number }

/** The fill of the pixels where hole is 1 (2: never taken from), in a worker; null when cancelled or failed. */
function fillInWorker(img: Uint8ClampedArray, w: number, h: number, hole: Uint8Array): Promise<FillResult | null> {
  return new Promise(resolve => {
    let worker: Worker | null = null;
    let settled = false;
    const finish = (r: FillResult | null) => {
      if (settled) return;
      settled = true;
      worker?.terminate();
      ui.close();
      resolve(r);
    };
    const text = t('fill.contentBusy');
    const ui = busy(text, () => finish(null));
    ui.set(text, 0);
    try {
      worker = new Worker(new URL('../core/inpaintworker.ts', import.meta.url), { type: 'module' });
    } catch (e) {
      toast(String(e), 'error');
      finish(null);
      return;
    }
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { progress?: number; done?: boolean; ok?: boolean; img?: Uint8ClampedArray; hole?: Uint8Array };
      if (m.done) {
        let left = 0;
        for (const v of m.hole!) if (v === 1) left++;
        finish({ img: m.img!, ok: !!m.ok, hole: m.hole!, left });
      }
      else if (m.progress !== undefined) ui.set(text, m.progress);
    };
    worker.onerror = e => { toast(e.message || 'Content-aware fill failed', 'error'); finish(null); };
    worker.postMessage({ img, w, h, hole }, [img.buffer, hole.buffer]);
  });
}

/** The fill by a local model, behind its own progress window (the model downloaded first, once); null when cancelled or failed. */
async function fillNeural(img: Uint8ClampedArray, w: number, h: number, hole: Uint8Array, model: NeuralModel, layout: NeuralLayout): Promise<FillResult | null> {
  // (no picture at all to go on, everything selected: said at once, without downloading a model for it)
  if (!hole.includes(0)) {
    let left = 0;
    for (const v of hole) if (v === 1) left++;
    return { img, ok: false, hole, left };
  }
  const ac = new AbortController();
  const text = t('fill.contentBusy');
  const ui = busy(t('ai.preparing'), () => ac.abort());
  ui.note(t(LOCAL_MODELS[model].nameKey));
  try {
    const mb = modelSizeMb(model);
    await ensureModelLoaded(model, p => ui.set(t('ai.downloadingMb', mb), p), ac.signal);
    ui.set(text, 0);
    const { neuralFill } = await import('../ai/neuralfill');
    await neuralFill(img, w, h, hole, model, layout, p => ui.set(text, p), ac.signal);
    let left = 0;
    for (const v of hole) if (v === 1) left++;
    return { img, ok: !left, hole, left };
  } catch (e: any) {
    if (!isAbortError(e)) { console.error(e); toast(`${t('app.error')}: ${e?.message || e}`, 'error', 6000); }
    return null;
  } finally { ui.close(); }
}

/** The fill by the chosen method. */
function runFill(img: Uint8ClampedArray, w: number, h: number, hole: Uint8Array, method: FillMethod, layout: NeuralLayout) {
  return method === 'patch' ? fillInWorker(img, w, h, hole) : fillNeural(img, w, h, hole, method, layout);
}

/** The content-aware fill's methods, for a select. */
export const fillMethodOptions = (): { value: FillMethod; label: string }[] => [
  { value: 'patch', label: t('fill.method.patch') },
  { value: 'migan', label: t('fill.method.migan') },
  { value: 'lama', label: t('fill.method.lama') },
];

/** What a method does and, for a model, what it downloads (or that it is downloaded already), into `out`. */
export function showFillMethodNote(method: FillMethod, out: HTMLElement) {
  const desc = t('fill.method.' + method + 'Desc');
  const my = String(+(out.dataset.seq ?? 0) + 1);
  out.dataset.seq = my;
  if (method === 'patch') { out.textContent = desc; return; }
  // (LaMa on the processor: some 20 s for each 512 × 512 window, against a fifth of a second on WebGPU)
  const cpu = method === 'lama' && !hasWebGpu() ? ' ' + t('fill.lamaCpuNote') : '';
  out.textContent = `${desc} ${t('ai.subjectLocalNote', modelSizeMb(method))}${cpu}`;
  void isModelDownloaded(method).then(hit => {
    if (hit && out.dataset.seq === my) out.textContent = `${desc} ${t('ai.subjectLocalCached')}${cpu}`;
  });
}

/**
 * Before a fill by a local model that is not downloaded yet: which model and how large, asked once. True to go on;
 * false when declined, or, without asking, when `wanted` says the fill is no longer wanted by the time the cache
 * has been looked in.
 */
export async function confirmFillModel(method: FillMethod, wanted: () => boolean = () => true): Promise<boolean> {
  if (method === 'patch') return wanted();
  return confirmModelDownload(method, wanted);
}

function readRegion(src: CanvasImageSource, sx: number, sy: number, w: number, h: number): Uint8ClampedArray {
  const c = createCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, -sx, -sy);
  return g.getImageData(0, 0, w, h).data;
}

/**
 * What Edit → Fill → Content-Aware works on: the neighbourhood the fill can take from (the selection's box with
 * room around it; each separate part of the selection takes from its own, smaller neighbourhood inside this), the
 * active layer's pixels there, the selection's, and the hole (1 to fill, 2 never taken from), with `n` pixels to fill
 * and `source` whether any pixel there can be taken from. Null when there is nothing to fill it on.
 */
function selectionFill(method: FillMethod) {
  const d = app.doc;
  const sel = d?.selection;
  const target = app.paintTarget();
  if (!d || !sel || !target || target.isMask) return null;
  const s = target.surface;
  const b = sel.bounds;
  // (a model sees a window of at least 512 px around a part: a small selection needs more room around it)
  const m = Math.max(method === 'patch' ? 48 : 256, b.w, b.h);
  const x0 = Math.max(0, b.x - m), y0 = Math.max(0, b.y - m);
  const R: Rect = { x: x0, y: y0, w: Math.min(d.width, b.x + b.w + m) - x0, h: Math.min(d.height, b.y + b.h + m) - y0 };
  // the layer's pixels in document coordinates (outside its canvas: transparent)
  const img = readRegion(s.canvas, R.x - s.x, R.y - s.y, R.w, R.h);
  const sa = readRegion(sel.mask, R.x, R.y, R.w, R.h);
  const hole = new Uint8Array(R.w * R.h);
  let n = 0, source = false;
  // the faintest edge of a soft selection would hardly change: left out (less to compute). Fully transparent
  // pixels (beyond the layer, around a cut-out) are never taken from: the fill would come out transparent
  for (let i = 0; i < hole.length; i++) {
    if (sa[i * 4 + 3] > 3) { hole[i] = 1; n++; } else if (!img[i * 4 + 3]) hole[i] = 2; else source = true;
  }
  return { d, sel, target, b, R, img, sa, hole, n, source };
}

/**
 * Whether Edit → Fill → Content-Aware has anything to take its fill from (picture next to the selection, on the
 * layer): without, there is no use asking to download a model first, only to say so after.
 */
export function selectionFillHasSource(method: FillMethod): boolean {
  return !!selectionFill(method)?.source;
}

/**
 * Edit → Fill → Content-Aware: the selected area of the active layer is rebuilt from the layer's own pixels
 * around it. A soft selection blends the fill in by its strength, and `opacity` over that.
 */
export async function contentAwareFillSelection(opacity: number, method: FillMethod) {
  const d0 = app.doc;
  if (!d0) return;
  if (!d0.selection) { toast(t('fill.needSel'), 'error'); return; }
  if (app.paintTarget()?.isMask) { toast(t('ai.needRaster'), 'error'); return; }
  const f = selectionFill(method);
  if (!f) return;
  const { d, sel, target, b, R, img, sa, hole, n } = f;
  const l = target.layer, s = target.surface;
  if (!n) return;
  const res = await runFill(img, R.w, R.h, hole, method, { kind: 'areas' });
  // (the progress window holds the editor, but a file opened from outside can still arrive meanwhile)
  if (!res || !app.docs.includes(d) || !d.find(l.id)) return;
  if (!res.ok) toast(t('fill.nothingToTake'), 'error');
  if (res.left === n) return;   // nothing filled: no History step
  s.ensureCovers(b);
  const g = s.ctx;
  if (l.lockAlpha) {
    // transparency locked: only the colours change, towards the fill's by the selection's strength × opacity
    // (drawn with source-atop, a half-transparent fill pixel would weaken it once more)
    const fx = b.x - s.x, fy = b.y - s.y;
    const cur = g.getImageData(fx, fy, b.w, b.h), cd = cur.data;
    for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) {
      const i = ((b.y - R.y + y) * R.w + (b.x - R.x + x)) * 4, o = (y * b.w + x) * 4;
      const k = (sa[i + 3] / 255) * opacity;
      if (!k || !res.img[i + 3]) continue;
      for (let c = 0; c < 3; c++) cd[o + c] += (res.img[i + c] - cd[o + c]) * k;
    }
    g.putImageData(cur, fx, fy);
  } else {
    // the filled pixels, inside the selection only (by its strength)
    const patch = createCanvas(R.w, R.h), pg = ctx2d(patch);
    pg.putImageData(new ImageData(res.img as Uint8ClampedArray<ArrayBuffer>, R.w, R.h), 0, 0);
    pg.globalCompositeOperation = 'destination-in';
    pg.drawImage(sel.mask, -R.x, -R.y);
    g.save();
    g.globalAlpha = opacity;
    // the layer's pixels give way by the selection's strength, the fill takes their place (a true blend, also
    // where the layer was transparent)
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(sel.mask, R.x, R.y, R.w, R.h, R.x - s.x, R.y - s.y, R.w, R.h);
    g.globalCompositeOperation = 'lighter';
    g.drawImage(patch, R.x - s.x, R.y - s.y);
    g.restore();
  }
  s.markDirtyDoc(b);
  l.touch();
  app.commit('h.contentFill', d);
}

/**
 * The picture without its type layers (and what is clipped to them). Null with none seen, or nothing but them: it goes
 * on as it is.
 */
function withoutType(d: Doc): Uint8ClampedArray | null {
  const type = d.layers.filter(l => l.kind === 'text' && l.visible);
  if (!type.length) return null;
  try {
    for (const l of type) l.visible = false;
    d.invalidate();
    const px = readRegion(d.composite(), 0, 0, d.width, d.height);
    for (let i = 3; i < px.length; i += 4) if (px[i]) return px;
    return null;
  } finally {
    for (const l of type) l.visible = true;
    d.invalidate();
  }
}

/**
 * Crop with «Extend: content-aware»: the area the crop added around the picture is filled from the picture, on a
 * new layer under the others (as «Extend: background color» puts its colour there). `inner` is where the old
 * picture is in the cropped document. A caption is no part of what goes on: the area is filled from what lies under it
 * (pieces of its letters were repeated there), and it stays over the area where it reaches past the old edge.
 */
export async function extendWithContent(d: Doc, inner: Rect, method: FillMethod) {
  const W = d.width, H = d.height;
  const noType = withoutType(d), img = noType ?? readRegion(d.composite(), 0, 0, W, H);
  // half transparent pixels (a shadow or a glow that falls past the edge, a soft edge) are no picture to go on from: the
  // area came out as transparent as they are. Unless most of the picture is so (a photo at 90 % opacity). (A picture
  // resized can have 254 here and there)
  let solid = 0, soft = 0;
  for (let i = 3; i < img.length; i += 4) if (img[i] >= 250) solid++; else if (img[i]) soft++;
  const least = solid > soft ? 250 : 1;
  // the new area: what is not opaque outside the old picture (pixels kept there from an earlier crop with
  // «Delete cropped pixels» off are picture, not area; a shadow there falls on what is filled under it); transparent
  // parts of the picture are never taken from
  const hole = new Uint8Array(W * H);
  const x1 = inner.x + inner.w, y1 = inner.y + inner.h;
  let n = 0;
  for (let y = 0; y < H; y++) {
    const inY = y >= inner.y && y < y1;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (img[i * 4 + 3] >= least) continue;
      if (!inY || x < inner.x || x >= x1) { hole[i] = 1; n++; } else hole[i] = 2;
    }
  }
  if (!n) return;
  const wanted = hole.slice();
  // (a soft edge of the picture next to the area is filled along with it, to get to the opaque picture behind, and stays as it was)
  const through: number[] = [];
  const next = (i: number) => { if (hole[i] === 2 && img[i * 4 + 3]) { hole[i] = 1; through.push(i); } };
  const around = (i: number) => {
    const x = i % W;
    if (x) next(i - 1);
    if (x < W - 1) next(i + 1);
    if (i >= W) next(i - W);
    if (i < W * (H - 1)) next(i + W);
  };
  for (let i = 0; i < W * H; i++) if (wanted[i] === 1) around(i);
  for (const i of through) around(i);
  // (how far the area reaches out from the picture along each edge: the size of a model's tiles, and how its
  // windows reach past the edges)
  const res = await runFill(img, W, H, hole, method, { kind: 'border', inner });
  if (!res) return;
  // a side with nothing to take from (only transparency next to it) stays transparent; the others are kept
  if (!res.ok) toast(t('fill.nothingToTake'), 'error');
  if (res.left === n + through.length) return;
  // the layer holds only what was filled, and goes on a little under the picture (core/join.ts): that stays on its layers
  const out = res.img;
  for (const i of through) out[i * 4 + 3] = 0;
  for (let i = 0; i < W * H; i++) wanted[i] = +(wanted[i] === 1 && res.hole[i] !== 1);
  goOnOver(wanted, out, W, H);
  for (let i = 0; i < W * H; i++) if (!wanted[i]) out[i * 4 + 3] = 0;
  // (the picture as it is seen, where the layer goes on under it)
  const was = noType ? readRegion(d.composite(), 0, 0, W, H) : out;
  const l = new Layer('raster', t('layers.contentFill'), W, H);
  const filled = new ImageData(out as Uint8ClampedArray<ArrayBuffer>, W, H);
  l.content.ctx.putImageData(filled, 0, 0);
  d.root.children.unshift(l); l.parent = d.root;
  if (d.root.children[1]) d.root.children[1].clipped = false;
  l.touch();
  // (under a layer blended with what is below it, in Multiply say, it would show: taken back wherever the picture has changed by it)
  d.invalidate();
  const now = readRegion(d.composite(), 0, 0, W, H);
  let shows = false;
  for (let i = 0; i < W * H; i++) {
    if (wanted[i] !== 2) continue;
    const p = i * 4;
    if (now[p] !== was[p] || now[p + 1] !== was[p + 1] || now[p + 2] !== was[p + 2] || now[p + 3] !== 255) { out[p + 3] = 0; shows = true; }
  }
  if (!shows) return;
  l.content.ctx.putImageData(filled, 0, 0);
  l.touch();
  d.invalidate();
}
