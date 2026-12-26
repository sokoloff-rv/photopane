/**
 * Several adjustment and filter windows open at once, combined like a stack of corrections:
 * the layer as it was → the first window → the second window → … → the screen.
 *
 * - Every window is a stage. Changing a window recomputes the chain from that stage on; the outputs of
 *   the stages before it are kept, so the windows after it react as fast as on their own.
 * - A chain of only Adjust, Levels and Curves runs entirely on the GPU (smooth on large photos).
 *   With a heavy filter in the chain, or without a graphics card, large layers show a reduced draft while the
 *   sliders move and the full result (heavy filters in a worker) once they rest and are let go.
 * - OK writes a stage into the layer as its own history step as soon as every stage before it is done;
 *   until then it waits (the window closes, the picture stays the same). Cancel removes only its stage.
 * - Each stage is blended with the selection; the before/after line shows the layer as it was.
 * - On the mask edited the chain works on the mask's greys (an opaque grey picture), and what it makes of them goes
 *   into the mask as its values whenever it is shown or written.
 */
import { app, PaintTarget } from '../app';
import type { Doc } from './document';
import { createCanvas, ctx2d, readPixels } from './util';
import { t } from '../i18n';
import { toast } from '../ui/dialog';
import { alphaToGray, grayToAlpha, invertFill } from './maskpixels';
import { GpuChain, GpuStageDesc, GPU_FX } from './gpuchain';
import { runJob, FxJob } from './fxjobs';
import { keepAlpha } from './fx';
import { splitCompareTool } from '../tools/splitcompare';
import { previews } from './render';
import { pointerHeld } from '../ui/viewport';

export type PixelFn = (src: Uint8ClampedArray, dst: Uint8ClampedArray) => void;

/** The pixels a stage works on: size and layer offset (k < 1 for the reduced draft, scaling sizes in px). */
export interface StageCtx { w: number; h: number; ox: number; oy: number; k: number }

export interface StageSpec {
  /** Command that opened the window (one window per command). */
  key: string;
  /** History label. */
  label: string;
  /** CPU computation for the current settings. */
  cpu: (c: StageCtx) => PixelFn;
  /** The current settings for the GPU (Adjust, Levels, Curves). */
  gpu?: () => GpuStageDesc;
  /** A filter as a data job: on the GPU where it can run there, else (on large layers) in the worker. */
  job?: (c: StageCtx) => FxJob;
  /** The job is quick on the CPU too: computed at once rather than in the worker. */
  light?: boolean;
  /** Preserve transparency (filters that have the option). */
  keepAlpha?: () => boolean;
}

let nextId = 1;
export class Stage {
  readonly id = nextId++;
  version = 0;
  /** OK was pressed; written into the layer once the stages before it are done. */
  frozen = false;
  constructor(readonly spec: StageSpec) {}
  get tag() { return `${this.id}.${this.version}`; }
}

/** Layers above about this size (× 1.8) compute heavy filters in the worker, smaller ones at once. */
const DRAFT_PIXELS = 0.6e6;

/** A filter worker. kill() stops a job that is no longer wanted; the next run starts a fresh worker. */
class FxRunner {
  private w: Worker | null = null;
  private failed = false;
  private jobs = new Map<number, (d: Uint8ClampedArray | null) => void>();
  private id = 0;
  get busy() { return this.jobs.size > 0; }
  available(): boolean {
    if (!this.w && !this.failed) {
      try {
        const w = new Worker(new URL('./fxworker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (e: MessageEvent) => {
          const { id, dst } = e.data as { id: number; dst: Uint8ClampedArray };
          this.jobs.get(id)?.(dst);
          this.jobs.delete(id);
        };
        w.onerror = () => { this.failed = true; this.kill(); };
        this.w = w;
      } catch { this.failed = true; }
    }
    return !!this.w;
  }
  run(job: FxJob, input: Uint8ClampedArray, w: number, h: number): Promise<Uint8ClampedArray | null> {
    return new Promise(res => {
      const id = ++this.id;
      this.jobs.set(id, res);
      const src = input.slice();
      this.w!.postMessage({ id, job, src, w, h }, [src.buffer]);
    });
  }
  kill() {
    this.w?.terminate(); this.w = null;
    this.jobs.forEach(r => r(null)); this.jobs.clear();
  }
}

/** The correction and filter windows show a thin running bar while a full-size result is being computed. */
function setComputing(on: boolean) {
  document.querySelectorAll('.dlg-overlay.side .dlg').forEach(c => c.classList.toggle('computing', on));
}

/** dst = src + (dst − src)·selection (a stage only acts inside the selection). */
function blendSel(src: Uint8ClampedArray, dst: Uint8ClampedArray, sel: Uint8Array | null) {
  if (!sel) return;
  for (let i = 0, p = 0; i < dst.length; i += 4, p++) {
    const a = sel[p];
    if (a === 255) continue;
    if (a === 0) { dst[i] = src[i]; dst[i + 1] = src[i + 1]; dst[i + 2] = src[i + 2]; dst[i + 3] = src[i + 3]; continue; }
    const k = a / 255;
    dst[i] = src[i] + (dst[i] - src[i]) * k; dst[i + 1] = src[i + 1] + (dst[i + 1] - src[i + 1]) * k;
    dst[i + 2] = src[i + 2] + (dst[i + 2] - src[i + 2]) * k; dst[i + 3] = src[i + 3] + (dst[i + 3] - src[i + 3]) * k;
  }
}

export class AdjustChain {
  static current: AdjustChain | null = null;

  /** Add a window's stage to the chain (starting the chain on the active layer if there is none). */
  static join(spec: StageSpec): { chain: AdjustChain; stage: Stage } | null {
    let c = AdjustChain.current;
    if (!c) {
      const target = app.paintTarget();
      if (!target) return null;
      c = AdjustChain.current = new AdjustChain(target);
    }
    const stage = new Stage(spec);
    c.stages.push(stage);
    return { chain: c, stage };
  }

  readonly target: PaintTarget;
  /** The document the chain works on (history steps go there even if another one became active). */
  readonly doc: Doc;
  readonly w: number; readonly h: number;
  /** document coordinates of the layer surface origin */
  readonly ox: number; readonly oy: number;
  /** The layer as committed so far (the chain input) and its cache key. */
  private base: Uint8ClampedArray;
  private baseKey = 'b';
  readonly sel: Uint8Array | null = null;
  readonly stages: Stage[] = [];
  /** Before/after line (document x), null = off. */
  split: number | null = null;

  private gpu: GpuChain | null | undefined;
  /** full-size output of each stage, valid for its key */
  private outs = new Map<number, { key: string; data: Uint8ClampedArray }>();
  private raf = 0;
  private fullTimer = 0;
  /** a full-size result is being computed; another one is wanted after it */
  private fullBusy = false;
  private fullAgain = false;
  /** bumped on every change; async results for older states are dropped */
  private gen = 0;
  private last: { kind: 'gpu' } | { kind: 'full'; data: Uint8ClampedArray } | null = null;
  private outImg: ImageData | null = null;
  private baseCanvas: HTMLCanvasElement | null = null;
  /** full-size results of filters the GPU does not run; previews at screen size have a worker of their own */
  private full = new FxRunner();
  private prev = new FxRunner();
  private previewSeq = 0;
  /** a preview is being computed; another one is wanted after it, with the settings as they are then */
  private previewBusy = false;
  private previewAgain = false;
  /** the preview on screen, drawn over the layer (see drawShown): its pixels and the part of the layer they cover */
  private shown: { c: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null = null;
  /** the change (gen) whose full result is on screen: a slower preview of it is not drawn over it */
  private fullShownGen = -1;
  private settlingBusy = false;
  private barTimer = 0;
  private settling: Promise<void> = Promise.resolve();
  private splitListeners = new Set<(on: boolean) => void>();

  private constructor(target: PaintTarget) {
    this.target = target;
    const d = this.doc = app.doc!;
    const s = target.surface;
    // (a mask is given the whole picture first: what it shows beyond its own area changes too)
    if (target.isMask) s.ensureCovers({ x: 0, y: 0, w: d.width, h: d.height });
    this.w = s.w; this.h = s.h; this.ox = s.x; this.oy = s.y;
    d.holdPreview = () => AdjustChain.current === this && !!this.shown && (!!this.fullTimer || this.fullBusy);
    this.base = readPixels(s.canvas, 0, 0, s.w, s.h).data;
    if (target.isMask) alphaToGray(this.base);
    // (all of the picture selected: a mask is changed as with no selection, past the picture's edges too)
    if (d.selection && !(target.isMask && d.selection.whole)) {
      const c = createCanvas(s.w, s.h);
      ctx2d(c).drawImage(d.selection.mask, -s.x, -s.y);
      const a = ctx2d(c).getImageData(0, 0, s.w, s.h).data;
      const sel = new Uint8Array(s.w * s.h);
      for (let i = 0; i < sel.length; i++) sel[i] = a[i * 4 + 3];
      this.sel = sel;
    }
  }

  /* ---------------- public ---------------- */

  /** A window's settings changed. */
  changed(stage: Stage) {
    stage.version++;
    this.gen++;
    // a full-size result for the old settings is no longer wanted: stop it instead of waiting for it
    if (this.fullBusy && !this.settlingBusy) this.full.kill();
    this.request();
  }

  /** OK in a window: its stage is written into the layer once the stages before it are done. */
  ok(stage: Stage): Promise<void> {
    stage.frozen = true;
    return this.settle();
  }

  /**
   * Cancel in a window: only its stage goes away. Resolves once the windows after it that already had OK
   * are written (the cancelled window stays open until then, so the editor stays locked meanwhile).
   */
  cancel(stage: Stage): Promise<void> {
    const i = this.stages.indexOf(stage);
    if (i < 0) return Promise.resolve();
    this.stages.splice(i, 1);
    this.outs.delete(stage.id);
    this.gen++;
    return this.settle();
  }

  /**
   * Full-size input of a stage (what the earlier windows made of the layer), for Auto and histograms:
   * given at once when that is quick, else when the worker has computed the heavy filters before it.
   */
  inputOf(stage: Stage, use: (data: Uint8ClampedArray) => void) {
    const i = this.stages.indexOf(stage), n = i < 0 ? this.stages.length : i;
    const heavy = this.w * this.h > DRAFT_PIXELS * 1.8 &&
      this.stages.slice(0, n).some((s, j) => this.cpuHeavy(s) && this.outs.get(s.id)?.key !== this.keyAt(j));
    if (!heavy || !this.full.available()) { use(this.computeSync(n)); return; }
    document.body.classList.add('busy-cursor');
    void this.computeAsync(n).then(d => {
      document.body.classList.remove('busy-cursor');
      if (d && AdjustChain.current === this) use(d);
    });
  }

  /** Before/after line on or off (shared by all windows). */
  setSplit(on: boolean) {
    if (on === (this.split != null)) return;
    if (on) { splitCompareTool.attach(this, () => this.refreshView()); app.pushTool(splitCompareTool); }
    else this.endSplit();
    this.splitListeners.forEach(f => f(on));
    this.refreshView();
  }

  /** Keep a window's before/after checkbox in step; returns the unsubscribe function. */
  onSplit(f: (on: boolean) => void) { this.splitListeners.add(f); return () => this.splitListeners.delete(f); }

  /* ---------------- rendering ---------------- */

  private request() {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }

  private ctx(k = 1, w = this.w, h = this.h): StageCtx { return { w, h, ox: this.ox * k, oy: this.oy * k, k }; }

  /** Cache key of the output of stage i (it depends on the base and every stage up to i). */
  private keyAt(i: number): string {
    let k = this.baseKey;
    for (let j = 0; j <= i; j++) k += '>' + this.stages[j].tag;
    return k;
  }

  /** How the GPU runs a stage: its own description (Adjust, Levels…) or its filter job when the GPU knows it. */
  private gpuDesc(st: Stage): GpuStageDesc | null {
    if (st.spec.gpu) return st.spec.gpu();
    if (!st.spec.job) return null;
    const job = st.spec.job(this.ctx());
    return GPU_FX.has(job[0]) ? { kind: 'fx', job, keep: !!st.spec.keepAlpha?.() } : null;
  }
  /** A stage that has to be computed on the CPU (in the worker on large layers). */
  private cpuHeavy(st: Stage) { return !!st.spec.job && !st.spec.light && !(this.gpuDesc(st) && this.getGpu()); }

  private getGpu(): GpuChain | null {
    if (this.gpu === undefined) {
      this.gpu = GpuChain.create(this.w, this.h, this.ox, this.oy, this.sel);
      this.gpu?.setBase(this.base);
    }
    if (this.gpu && !this.gpu.ok) this.dropGpu();
    return this.gpu;
  }

  /** The GPU gave up (lost context, buffer too small): free it and go on with the CPU. */
  private dropGpu() {
    this.gpu?.dispose();
    this.gpu = null;
  }

  private splitCut(): number | null {
    return this.split == null ? null : Math.max(0, Math.min(this.w, Math.round(this.split - this.ox)));
  }

  private render() {
    if (AdjustChain.current !== this) return;
    if (!this.stages.length) { this.showData(this.base); return; }
    const doc = this.doc;
    // only stages the GPU can run (Adjust, Levels, Curves, HSL, Toning, the blurs…): everything on the GPU
    const descs = this.stages.map(s => this.gpuDesc(s));
    if (descs.every(Boolean) && this.getGpu()) {
      const c = this.gpu!.display(descs.map((d, i) => ({ d: d!, key: this.keyAt(i) })), this.baseKey, this.splitCut(), doc.width, doc.height);
      if (c) { this.drawCanvas(c); this.last = { kind: 'gpu' }; return; }
      this.dropGpu();
    }
    const lastSt = this.stages[this.stages.length - 1];
    const hit = this.outs.get(lastSt.id);
    if (hit && hit.key === this.keyAt(this.stages.length - 1)) { this.showFull(hit.data); this.fullShownGen = this.gen; return; }
    // A filter the GPU does not run, or no graphics card at all, on a large layer: what the screen shows is computed
    // at once at the screen's own resolution (it looks the same as the full result at this zoom), the full-size result
    // follows (heavy filters in the worker) once the sliders rest and are let go: computed on every step of a slider,
    // Adjust or Levels took about a second per step on a large photo without a graphics card. A thin bar shows only if
    // that takes a while.
    if ((this.stages.some(s => this.cpuHeavy(s)) || !this.getGpu()) && this.w * this.h > DRAFT_PIXELS * 1.8) {
      void this.preview();
      clearTimeout(this.fullTimer);
      this.fullTimer = window.setTimeout(this.fullLater, 400);
      clearTimeout(this.barTimer);
      this.barTimer = window.setTimeout(() => { if (this.fullBusy || (this.fullTimer && !pointerHeld())) setComputing(true); }, 300);
      return;
    }
    this.showFull(this.computeSync(this.stages.length));
  }

  /** The full-size result once the sliders rest, when the slider is let go (the preview stays while it is held). */
  private fullLater = () => {
    if (pointerHeld()) { this.fullTimer = window.setTimeout(this.fullLater, 150); return; }
    clearTimeout(this.barTimer);
    this.barTimer = window.setTimeout(() => { if (this.fullBusy) setComputing(true); }, 300);
    void this.runFull();
  };

  /**
   * The full-size result once the sliders rest. Worker jobs cannot be stopped, so only one runs at a time:
   * a change meanwhile asks for one more run after it with the latest settings (not a queue of stale ones).
   */
  private async runFull() {
    this.fullTimer = 0;
    if (this.fullBusy) { this.fullAgain = true; return; }
    this.fullBusy = true;
    try {
      do {
        this.fullAgain = false;
        const gen = this.gen;
        const data = await this.computeAsync(this.stages.length, gen);
        if (data && gen === this.gen && AdjustChain.current === this) { this.showFull(data); this.fullShownGen = gen; }
      } while (this.fullAgain && AdjustChain.current === this);
    } finally {
      this.fullBusy = false;
      this.fullTimer = 0;
      if (!this.fullAgain) { clearTimeout(this.barTimer); setComputing(false); }
    }
  }

  /**
   * The visible part of the layer at the resolution it has on screen (zoomed in: the visible part at full
   * size), the filters the GPU does not run in the preview worker. Shown over that part of the layer. One at a time:
   * a change meanwhile asks for one more after it (stopping it for every step of a slider showed nothing until the
   * slider rested).
   */
  private async preview() {
    if (this.previewBusy) { this.previewAgain = true; return; }
    this.previewBusy = true;
    try {
      do { this.previewAgain = false; await this.previewOnce(); }
      while (this.previewAgain && AdjustChain.current === this);
    } finally { this.previewBusy = false; }
  }

  private async previewOnce() {
    const my = ++this.previewSeq, gen = this.gen;
    const v = app.viewport, d = this.doc;
    if (v.doc !== d) return;
    const k = Math.min(1, d.zoom * (window.devicePixelRatio || 1));
    const a = v.toDoc(0, 0), b = v.toDoc(v.w, v.h);
    const m = 24;   // layer pixels around the view, for the filters' neighbourhood
    const cl = (x: number, hi: number) => Math.max(0, Math.min(hi, x));
    const rx = cl(Math.floor(a.x - this.ox) - m, this.w), ry = cl(Math.floor(a.y - this.oy) - m, this.h);
    const rw = cl(Math.ceil(b.x - this.ox) + m, this.w) - rx, rh = cl(Math.ceil(b.y - this.oy) + m, this.h) - ry;
    if (rw <= 0 || rh <= 0) return;
    const pw = Math.max(1, Math.round(rw * k)), ph = Math.max(1, Math.round(rh * k));
    const pc = createCanvas(pw, ph), pg = pc.getContext('2d', { willReadFrequently: true })!;
    pg.imageSmoothingEnabled = true; pg.imageSmoothingQuality = 'high';
    pg.drawImage(this.baseImage(), rx, ry, rw, rh, 0, 0, pw, ph);
    let cur: Uint8ClampedArray = pg.getImageData(0, 0, pw, ph).data;
    let sel: Uint8Array | null = null;
    if (this.sel) {
      const big = createCanvas(rw, rh), mi = new ImageData(rw, rh);
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) mi.data[(y * rw + x) * 4 + 3] = this.sel[(ry + y) * this.w + rx + x];
      ctx2d(big).putImageData(mi, 0, 0);
      const sc = createCanvas(pw, ph), sg = sc.getContext('2d', { willReadFrequently: true })!;
      sg.imageSmoothingEnabled = true; sg.imageSmoothingQuality = 'high';
      sg.drawImage(big, 0, 0, pw, ph);
      const sa = sg.getImageData(0, 0, pw, ph).data;
      sel = new Uint8Array(pw * ph);
      for (let i = 0; i < sel.length; i++) sel[i] = sa[i * 4 + 3];
    }
    const c: StageCtx = { w: pw, h: ph, ox: (this.ox + rx) * k, oy: (this.oy + ry) * k, k };
    for (const st of this.stages) {
      let out: Uint8ClampedArray | null;
      if (this.cpuHeavy(st)) {
        if (!this.prev.available()) return;
        out = await this.prev.run(st.spec.job!(c), cur, pw, ph);
        if (!out || my !== this.previewSeq || AdjustChain.current !== this) return;
      } else {
        out = new Uint8ClampedArray(cur.length);
        if (st.spec.job) runJob(st.spec.job(c), cur, out, pw, ph); else st.spec.cpu(c)(cur, out);
      }
      if (st.spec.keepAlpha?.()) keepAlpha(cur, out);
      blendSel(cur, out, sel);
      cur = out;
    }
    // (not over the full result of these settings or later ones)
    if (my !== this.previewSeq || AdjustChain.current !== this || gen <= this.fullShownGen) return;
    const res = createCanvas(pw, ph);
    ctx2d(res).putImageData(new ImageData(cur as Uint8ClampedArray<ArrayBuffer>, pw, ph), 0, 0);
    this.setShown({ c: res, x: rx, y: ry, w: rw, h: rh });
    app.update('canvas');
  }

  /**
   * A preview shown over the layer (null: none). It is drawn where the picture is composited, not into the layer:
   * scaled up into a large layer, it cost a full-size draw on every step, and the screen shows it reduced anyway.
   */
  private setShown(p: { c: HTMLCanvasElement; x: number; y: number; w: number; h: number } | null) {
    this.shown = p;
    const l = this.target.layer;
    if (this.target.isMask) { if (p) this.drawShownOnMask(p); return; }
    if (p) previews.set(l.id, this.drawShown); else if (previews.get(l.id) === this.drawShown) previews.delete(l.id);
  }

  /**
   * A mask: the preview's greys go into the mask itself, as its values, over their part (right of the before/after
   * line); the full result, or the end of the chain, draws the whole mask anew.
   */
  private drawShownOnMask(p: { c: HTMLCanvasElement; x: number; y: number; w: number; h: number }) {
    const x0 = Math.max(p.x, this.splitCut() ?? 0);
    if (x0 >= p.x + p.w) return;
    const img = readPixels(p.c, 0, 0, p.c.width, p.c.height);
    grayToAlpha(img.data);
    const vc = createCanvas(p.c.width, p.c.height);
    ctx2d(vc).putImageData(img, 0, 0);
    const g = this.target.surface.ctx;
    g.save();
    g.beginPath(); g.rect(x0, p.y, p.x + p.w - x0, p.h); g.clip();
    g.globalCompositeOperation = 'copy';
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(vc, p.x, p.y, p.w, p.h);
    g.restore();
    this.target.layer.touch();
  }

  /** The layer with the preview over its part (the original left of the before/after line, as drawSplitFromBase). */
  private drawShown = (g: CanvasRenderingContext2D) => {
    const l = this.target.layer, p = this.shown;
    g.drawImage(l.canvas, l.x, l.y);
    if (!p) return;
    const x0 = Math.max(p.x, this.splitCut() ?? 0);
    if (x0 >= p.x + p.w) return;
    g.save();
    g.beginPath(); g.rect(this.ox + x0, this.oy + p.y, p.x + p.w - x0, p.h); g.clip();
    g.globalCompositeOperation = 'copy';
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(p.c, this.ox + p.x, this.oy + p.y, p.w, p.h);
    g.restore();
  };

  /** The chain input as a canvas (previews, the before/after line). */
  private baseImage(): HTMLCanvasElement {
    if (!this.baseCanvas) { this.baseCanvas = createCanvas(this.w, this.h); ctx2d(this.baseCanvas).putImageData(new ImageData(new Uint8ClampedArray(this.base), this.w, this.h), 0, 0); }
    return this.baseCanvas;
  }

  /** Redraw after the before/after line moved, without recomputing. */
  private refreshView() {
    const l = this.last;
    if (!l || l.kind === 'gpu') this.request();
    else this.showFull(l.data);
  }

  private drawCanvas(c: HTMLCanvasElement, split = false) {
    this.setShown(null);
    // (a mask: the greys are drawn into a canvas of their own, then go into the mask as its values)
    const mask = this.target.isMask;
    const g = mask ? (this.greys ??= createCanvas(this.w, this.h).getContext('2d', { willReadFrequently: true })!) : this.target.surface.ctx;
    g.save();
    g.globalCompositeOperation = 'copy';
    g.drawImage(c, 0, 0, this.w, this.h);
    g.restore();
    if (split) this.drawSplitFromBase(g);
    if (mask) {
      const img = g.getImageData(0, 0, this.w, this.h);
      grayToAlpha(img.data);
      this.target.surface.ctx.putImageData(img, 0, 0);
    }
    this.target.layer.touch();
    app.update('canvas');
  }
  private greys: CanvasRenderingContext2D | null = null;

  /** The original left of the before/after line, on top of a drawn result (on g: the layer's, or a mask's greys). */
  private drawSplitFromBase(g: CanvasRenderingContext2D) {
    const cut = this.splitCut();
    if (!cut) return;
    g.save();
    g.globalCompositeOperation = 'copy';
    g.beginPath(); g.rect(0, 0, cut, this.h); g.clip();
    g.drawImage(this.baseImage(), 0, 0);
    g.restore();
  }

  private showData(data: Uint8ClampedArray) {
    this.setShown(null);
    const out = (this.outImg ??= new ImageData(this.w, this.h));
    out.data.set(data);
    if (this.target.isMask) grayToAlpha(out.data);
    this.target.surface.ctx.putImageData(out, 0, 0);
    this.target.layer.touch();
    app.update('canvas');
  }

  /**
   * Show a full result. It is put into a canvas once; moving the before/after line then only redraws that
   * canvas and the original left of the line (copying 24 MP of pixels on every move made the line lag).
   */
  private showFull(data: Uint8ClampedArray) {
    if (this.resultOf !== data || !this.resultCanvas) {
      const c = (this.resultCanvas ??= createCanvas(this.w, this.h));
      const out = (this.outImg ??= new ImageData(this.w, this.h));
      out.data.set(data);
      ctx2d(c).putImageData(out, 0, 0);
      this.resultOf = data;
    }
    this.drawCanvas(this.resultCanvas, true);
    this.last = { kind: 'full', data };
  }
  private resultCanvas: HTMLCanvasElement | null = null;
  private resultOf: Uint8ClampedArray | null = null;

  /* ---------------- full-size computation ---------------- */

  /** One stage at full size on the main thread (GPU when it has a GPU form). */
  private stageSync(st: Stage, input: Uint8ClampedArray): Uint8ClampedArray {
    const desc = this.gpuDesc(st);
    if (desc && this.getGpu()) {
      const r = this.gpu!.run(desc, input, this.doc.width, this.doc.height);
      if (r) return r;
      this.dropGpu();
    }
    const out = new Uint8ClampedArray(input.length);
    const c = this.ctx();
    if (st.spec.job) runJob(st.spec.job(c), input, out, this.w, this.h); else st.spec.cpu(c)(input, out);
    return this.finish(st, input, out);
  }

  private finish(st: Stage, input: Uint8ClampedArray, out: Uint8ClampedArray) {
    if (st.spec.keepAlpha?.()) keepAlpha(input, out);
    blendSel(input, out, this.sel);
    return out;
  }

  /** Output of the first n stages (n = 0: the base), computed now. */
  private computeSync(n: number): Uint8ClampedArray {
    let input = this.base;
    for (let i = 0; i < n; i++) {
      const st = this.stages[i], key = this.keyAt(i);
      const hit = this.outs.get(st.id);
      if (hit && hit.key === key) { input = hit.data; continue; }
      input = this.stageSync(st, input);
      this.outs.set(st.id, { key, data: input });
    }
    return input;
  }

  /** Output of the first n stages, heavy filters in the worker; null if the chain changed meanwhile. */
  private async computeAsync(n: number, gen?: number): Promise<Uint8ClampedArray | null> {
    let input = this.base;
    for (let i = 0; i < n; i++) {
      const st = this.stages[i], key = this.keyAt(i);
      const hit = this.outs.get(st.id);
      if (hit && hit.key === key) { input = hit.data; continue; }
      let out: Uint8ClampedArray | null = null;
      if (this.cpuHeavy(st) && this.full.available()) {
        const raw = await this.full.run(st.spec.job!(this.ctx()), input, this.w, this.h);
        if (AdjustChain.current !== this || this.stages[i] !== st || this.keyAt(i) !== key) return null;
        if (!raw && gen !== undefined && gen !== this.gen) return null;   // stopped: the settings changed
        if (raw) out = this.finish(st, input, raw);
        // still valid for this stage even if a later window moved meanwhile: kept, not computed again
        if (out) this.outs.set(st.id, { key, data: out });
        if (gen !== undefined && gen !== this.gen) return null;
      }
      input = out ?? this.stageSync(st, input);
      this.outs.set(st.id, { key, data: input });
    }
    return input;
  }

  /* ---------------- committing ---------------- */

  /** Write the finished stages at the front of the chain into the layer, one history step each. */
  private settle(): Promise<void> {
    this.settling = this.settling.then(async () => {
      while (this.stages.length && this.stages[0].frozen) {
        const st = this.stages[0];
        document.body.classList.add('busy-cursor');
        let data: Uint8ClampedArray | null;
        this.settlingBusy = true;
        try { data = await this.computeAsync(1); }
        finally { document.body.classList.remove('busy-cursor'); this.settlingBusy = false; }
        if (this.stages[0] !== st) continue;   // the chain changed while it was computed
        data ??= this.computeSync(1);
        const s = this.target.surface, px = new Uint8ClampedArray(data);
        s.ctx.putImageData(new ImageData(this.target.isMask ? grayToAlpha(px) : px, this.w, this.h), 0, 0);
        // (Invert at 100 % is what Ctrl+I does)
        const [op, amount] = st.spec.job?.(this.ctx()) ?? [];
        if (op === 'invert' && amount === 100 && this.target.isMask && !this.sel) invertFill(s, this.base);
        this.target.layer.touch();
        s.markDirty();
        app.commit(st.spec.label, this.doc);
        // the chain now starts from the committed layer; later stages keep their cached results
        this.baseKey = this.keyAt(0);
        this.base = data;
        this.stages.shift();
        this.outs.delete(st.id);
        this.gpu?.setBase(data);
        this.baseCanvas = null;
      }
      if (!this.stages.length) this.end();
      else { this.gen++; this.request(); }
    }).catch(err => {
      // keep the chain usable (later OK and Cancel still work) and say what went wrong
      console.error(err);
      toast(`${t('app.error')}: ${err?.message || err}`, 'error', 5000);
    });
    return this.settling;
  }

  private endSplit() {
    splitCompareTool.detach();
    if (app.tool === splitCompareTool) app.popTool();
    app.update('overlay');
  }

  private end() {
    if (AdjustChain.current !== this) return;
    AdjustChain.current = null;
    if (this.doc.holdPreview) this.doc.holdPreview = null;
    setComputing(false);
    cancelAnimationFrame(this.raf);
    clearTimeout(this.fullTimer);
    if (this.split != null) this.endSplit();
    this.showData(this.base);
    this.gpu?.dispose();
    this.full.kill(); this.prev.kill();
    clearTimeout(this.barTimer);
    this.outs.clear();
  }
}
