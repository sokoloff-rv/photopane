/**
 * Test access to the editor: `window.__photopane`, a small scripting surface over the running app, for the automated
 * tests (tests/e2e) and for tools that drive the editor from outside.
 *
 * It exists only in builds made with the environment variable VITE_TEST_HOOKS=1 (see main.ts): a production build
 * does not contain this module. Everything here works on the app's own objects (the App created in main.ts and
 * the modules it imports), never on second copies of them.
 *
 * Conventions: coordinates are document pixels; colours are [r, g, b, a] of 0…255, not premultiplied; bytes are
 * Uint8Array (a base64 string is accepted wherever bytes are taken, and `base64()` turns bytes into one, for
 * callers that can pass only JSON); documents and layers are named by their numeric ids, the current document and
 * its active layer when the id is left out. Methods that change the picture return once the screen has caught up.
 */
import type { App } from './app';
import { Doc, DEFAULT_GUIDE_COLOR } from './core/document';
import type { RGB } from './core/color';
import { Layer, LayerEffects, BlendMode, LayerColor, newRasterLayer, defaultEffect, defaultEffects, type FxKind } from './core/layer';
import { Selection } from './core/selection';
import { createCanvas } from './core/util';
import { contentAwareFill } from './core/inpaint';
import { maskValues } from './core/maskpixels';
import * as files from './io/files';
import * as saverules from './io/saverules';
import * as batch from './io/batch';
import * as psd from './io/psd';
import * as colorspace from './core/colorspace';
import * as desktop from './io/desktop';
import * as docdialogs from './ui/docdialogs';
import * as models from './ai/models';
import * as cloudlist from './ai/cloudlist';
import * as ortclient from './ai/ortclient';
import type { PEvent } from './tools/tool';
import { TransformTool } from './tools/transform';
import { meshLimits, MESH_MOST, EXACT_MOST } from './core/meshwarp';
import { transformTool } from './commands';
import { CropTool, PerspCropTool } from './tools/crop';
import { arrowBadgeCursor } from './ui/icons';
import { smartLines, smartGaps, snapCounts } from './core/snap';
import { shownEdges, toDevice } from './ui/layeredges';

export type Bytes = Uint8Array | ArrayBuffer | number[] | string;
export type Rgba = [number, number, number, number];

export interface DocInfo {
  id: number; name: string; width: number; height: number; active: boolean;
  fileName: string | null; hasFile: boolean; dirty: boolean; ppi: number; hasExif: boolean; psdLosses: string[];
  layerCount: number; activeLayer: number; zoom: number;
  /** the active layer's mask is what is edited (its thumbnail chosen in the Layers panel), not its pixels */
  editMask: boolean;
  selection: { x: number; y: number; w: number; h: number } | null;
  guides: { h: number[]; v: number[] };
  guideColors: { h: RGB[]; v: RGB[] };
}

export interface LayerInfo {
  id: number; name: string; kind: 'raster' | 'text' | 'group'; parent: number | null; depth: number; active: boolean;
  visible: boolean; opacity: number; fillOpacity: number; blend: BlendMode; clipped: boolean; lockAlpha: boolean;
  /** the colour label in the Layers panel */
  color: LayerColor;
  /** the link group the layer is in (0: none; see core/links.ts), and whether it is linked with another layer now */
  link: number; linked: boolean;
  x: number; y: number; width: number; height: number;
  mask: { x: number; y: number; width: number; height: number; enabled: boolean } | null;
  /** the layer style, as the document keeps it (a copy) */
  effects: LayerEffects;
  text: string | null;
}

export interface LayerProps {
  name?: string; visible?: boolean; opacity?: number; fillOpacity?: number; blend?: BlendMode; clipped?: boolean;
  lockAlpha?: boolean; color?: LayerColor; x?: number; y?: number;
  /** merged into the layer's style kind by kind: `{ stroke: [{ enabled: true, size: 4 }] }`; `disabled`: all turned off together */
  effects?: { [K in keyof LayerEffects]?: LayerEffects[K] extends (infer T)[] ? Partial<T>[] : Partial<LayerEffects[K]> };
}

export interface StrokePoint { x: number; y: number; pressure?: number }
export interface StrokeOptions { shift?: boolean; alt?: boolean; ctrl?: boolean; pen?: boolean }

/** A file kept in memory in place of one on disk: what the app wrote into it, and how its writes behave. */
export interface MemoryFile {
  name: string;
  bytes: Uint8Array;
  /** when it was changed last, as the file handle tells it (raised by each write) */
  modified: number;
  /** how many times the app has written it */
  writes: number;
  /** each write takes this long, in ms (to change the picture while it is being saved) */
  writeDelay: number;
  /** the next writes fail with this message */
  failWith: string | null;
  /** what the app holds in place of a FileSystemFileHandle */
  handle: any;
}

const toBytes = (b: Bytes): Uint8Array => {
  if (typeof b === 'string') { const s = atob(b); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
  return b instanceof Uint8Array ? b : new Uint8Array(b as ArrayBuffer);
};
const toBase64 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

export function installTestHooks(app: App) {
  const memory = new Map<string, MemoryFile>();
  const downloads: { name: string; bytes: Uint8Array }[] = [];
  /** the picture the stand-in background remover was given last, as the model takes it (see stubModels) */
  let shownLast: { id: string; w: number; h: number; data: Float32Array } | null = null;

  /**
   * Everything the app has left to draw is drawn: its redraw for the next frame is done at once (App.flushPending), so
   * what is read next is the picture and the panels as they are now. Two frames are let pass first, for what the app
   * does in a frame of its own (a new picture fitted to the window). In a window out of sight no frames come: a quarter
   * of a second then. In one that is seen they are waited for: on GitHub's machine a frame may take longer than that,
   * and it came in the middle of the test's next steps (the picture fitted again after it was zoomed, a field drawn
   * anew with a number just typed in it).
   */
  const settle = () => new Promise<void>(res => {
    let done = false;
    const end = () => { if (done) return; done = true; setTimeout(() => { app.flushPending(); res(); }, 0); };
    requestAnimationFrame(() => requestAnimationFrame(end));
    setTimeout(end, document.hidden ? 250 : 5000);
  });
  const docOf = (id?: number): Doc => {
    const d = id === undefined ? app.doc : app.docs.find(x => x.id === id);
    if (!d) throw new Error(id === undefined ? 'no document is open' : `no document ${id}`);
    return d;
  };
  const layerOf = (d: Doc, id?: number): Layer => {
    const l = id === undefined ? d.active : d.find(id);
    if (!l) throw new Error(id === undefined ? 'no active layer' : `no layer ${id}`);
    return l;
  };
  const docInfo = (d: Doc): DocInfo => ({
    id: d.id, name: d.name, width: d.width, height: d.height, active: d === app.doc,
    fileName: d.fileName, hasFile: !!d.fileHandle, dirty: d.dirty, ppi: d.ppi, hasExif: !!d.exif, psdLosses: [...d.psdLosses],
    layerCount: d.layers.length, activeLayer: d.activeId, zoom: d.zoom, editMask: !!d.maskEdited,
    selection: d.selection ? { ...d.selection.bounds } : null,
    guides: { h: [...d.guides.h], v: [...d.guides.v] },
    guideColors: {
      h: d.guides.h.map((_, i) => ({ ...(d.guideColors.h[i] ?? DEFAULT_GUIDE_COLOR) })),
      v: d.guides.v.map((_, i) => ({ ...(d.guideColors.v[i] ?? DEFAULT_GUIDE_COLOR) })),
    },
  });
  const layerInfo = (d: Doc, l: Layer): LayerInfo => {
    let depth = 0;
    for (let p = l.parent; p && p !== d.root; p = p.parent) depth++;
    return {
      id: l.id, name: l.name, kind: l.kind, parent: l.parent && l.parent !== d.root ? l.parent.id : null, depth, active: l.id === d.activeId,
      visible: l.visible, opacity: l.opacity, fillOpacity: l.fillOpacity, blend: l.blend, clipped: l.clipped, lockAlpha: l.lockAlpha,
      color: l.color, link: l.link, linked: !!l.link && d.layers.some(o => o !== l && o.link === l.link),
      x: l.x, y: l.y, width: l.content.w, height: l.content.h,
      mask: l.mask ? { x: l.mask.x, y: l.mask.y, width: l.mask.w, height: l.mask.h, enabled: l.mask.enabled } : null,
      effects: JSON.parse(JSON.stringify(l.effects)),
      text: l.text ? l.text.text : null,
    };
  };

  /** The canvas whose pixels are asked for: the whole picture as shown, or one layer's own pixels, in document space. */
  const source = (d: Doc, layer?: number): HTMLCanvasElement => {
    if (layer === undefined) return d.composite();
    const l = layerOf(d, layer);
    const c = createCanvas(d.width, d.height);
    c.getContext('2d')!.drawImage(l.canvas, l.x, l.y);
    return c;
  };
  const read = (d: Doc, layer: number | undefined, x: number, y: number, w: number, h: number): ImageData => {
    const c = createCanvas(w, h);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(source(d, layer), -x, -y);
    return g.getImageData(0, 0, w, h);
  };

  const memoryFile = (name: string, bytes: Uint8Array = new Uint8Array(0)): MemoryFile => {
    const f: MemoryFile = { name, bytes, modified: Date.now(), writes: 0, writeDelay: 0, failWith: null, handle: null };
    // (the part of a FileSystemFileHandle the app uses; without `kind`, so that File → Open Recent leaves it alone)
    f.handle = {
      name, memoryFile: f,
      // (another handle of the same file, as a browser gives each time it is picked, is a copy of this one)
      isSameEntry: async (o: any) => o?.memoryFile === f,
      getFile: async () => new File([f.bytes as BlobPart], name, { lastModified: f.modified }),
      createWritable: async () => {
        const parts: BlobPart[] = [];
        return {
          write: async (data: BlobPart) => { parts.push(data); },
          close: async () => {
            const out = new Uint8Array(await new Blob(parts).arrayBuffer());
            if (f.writeDelay) await new Promise(r => setTimeout(r, f.writeDelay));
            if (f.failWith) throw new Error(f.failWith);
            f.bytes = out; f.modified++; f.writes++;
          },
        };
      },
    };
    memory.set(name, f);
    return f;
  };

  const pe = (p: StrokePoint, o: StrokeOptions): PEvent => {
    const s = app.viewport.toScreen(p.x, p.y);
    return { x: p.x, y: p.y, sx: s.x, sy: s.y, shift: !!o.shift, alt: !!o.alt, ctrl: !!o.ctrl, button: 0, pressure: p.pressure ?? 1, pen: !!o.pen };
  };

  const api = {
    /** raised when the surface changes in a way callers have to follow */
    version: 1,
    /** the editor itself (an escape hatch: prefer the methods below, which stay the same between versions) */
    app,
    /** the app's own module instances, for what has no method here (not a stable surface) */
    internals: { Doc, Layer, Selection, newRasterLayer, defaultEffect, defaultEffects, contentAwareFill, files, saverules, batch, psd, colorspace, docdialogs, desktop, models, ortclient, cloudlist },

    /* ---------------- AI models ---------------- */
    /**
     * The local AI models stood in for, so that no runtime is started and no model is downloaded: the worker is
     * replaced by one that answers at once, and a model's file by `bytes` zero bytes "downloaded" without the network.
     * The stand-in upscalers enlarge by repeating pixels (4×; RealPLKSR 2x: 2×), each first averaged with its eight
     * neighbours, and move every colour halfway to mid-grey (v → v / 2 + 64 or so), which a test can tell from the
     * picture as it was; the background removers find the subject in the left half of the picture (what they were shown:
     * `shownToRemover`). `cacheRefuses`: the browser does not keep the files (its storage is full). `failRuns`: these runs
     * of the models fail (1: the first). Returns the counts, kept up to date: files downloaded and models loaded, by
     * model; runs; workers started and terminated.
     */
    stubModels(o: { bytes?: number; cacheRefuses?: boolean; failRuns?: number[] } = {}) {
      const size = o.bytes ?? 3 * 1_048_576 + 17;
      const stats = { downloads: {} as Record<string, number>, loads: [] as string[], runs: 0, workers: 0, terminated: 0 };
      const byUrl = new Map<string, models.ModelId>();
      for (const id of models.ALL_MODEL_IDS) { models.LOCAL_MODELS[id].bytes = size; byUrl.set(models.LOCAL_MODELS[id].url, id); }
      const realFetch = window.fetch.bind(window);
      window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const id = byUrl.get(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (!id) return realFetch(input, init);
        stats.downloads[id] = (stats.downloads[id] ?? 0) + 1;
        let left = size;
        const body = new ReadableStream<Uint8Array>({
          pull(c) {
            if (!left) { c.close(); return; }
            const n = Math.min(left, 256 * 1024);
            c.enqueue(new Uint8Array(n));
            left -= n;
          },
        });
        return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) } });
      }) as typeof fetch;
      // the models' cache of this page alone, under a name of its own: pages tested side by side may share the
      // browser's cache storage, and one's files are not to be found, or deleted, by another
      const own = `${models.MODEL_CACHE}-${Math.random().toString(36).slice(2)}`;
      // (on the prototype: WebKit makes the `caches` object anew after a garbage collection, and what was put on the
      // object itself is gone with it)
      const proto = CacheStorage.prototype, open = proto.open, drop = proto.delete;
      proto.delete = function (this: CacheStorage, name: string) { return drop.call(this, name === models.MODEL_CACHE ? own : name); };
      proto.open = async function (this: CacheStorage, name: string) {
        if (name !== models.MODEL_CACHE) return open.call(this, name);
        const cache = await open.call(this, own);
        if (!o.cacheRefuses) return cache;
        return new Proxy(cache, {
          get(target, key) {
            if (key === 'put') return async () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
            const v = (target as any)[key];
            return typeof v === 'function' ? v.bind(target) : v;
          },
        });
      };
      const upscale = (id: string, inp: { dims: number[]; data: ArrayBuffer }) => {
        const k = id === 'realplksr2' ? 2 : 4, [, , h, w] = inp.dims, src = new Float32Array(inp.data);
        const W = w * k, H = h * k, out = new Float32Array(3 * W * H), soft = new Float32Array(w * h);
        for (let c = 0; c < 3; c++) {
          // (each pixel with its eight neighbours, as a network looks around a pixel: what lies next to an edge shows in it)
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            let sum = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += src[c * w * h + Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))];
            soft[y * w + x] = sum / 9;
          }
          for (let y = 0; y < H; y++) {
            const row = Math.floor(y / k) * w, orow = c * W * H + y * W;
            for (let x = 0; x < W; x++) out[orow + x] = soft[row + Math.floor(x / k)] * 0.5 + 0.25;
          }
        }
        return { name: 'output', type: 'float32', dims: [1, 3, H, W], data: out.buffer };
      };
      const matte = (id: string, inp: { dims: number[]; data: ArrayBuffer }) => {
        const [, , h, w] = inp.dims, out = new Float32Array(w * h);
        shownLast = { id, w, h, data: new Float32Array(inp.data) };
        // (BiRefNet answers in logits, IS-Net in 0…1)
        const yes = id === 'birefnet' ? 12 : 1, no = id === 'birefnet' ? -12 : 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = x < w / 2 ? yes : no;
        return { name: 'output', type: 'float32', dims: [1, 1, h, w], data: out.buffer };
      };
      ortclient.setWorkerFactory(() => {
        stats.workers++;
        let loaded: string | null = null, dead = false;
        const w = {
          onmessage: null as ((e: { data: unknown }) => void) | null,
          onerror: null as unknown,
          postMessage(req: { id: number; kind: string; modelId?: string; inputs?: { dims: number[]; data: ArrayBuffer }[] }) {
            setTimeout(() => {
              if (dead) return;
              let res: Record<string, unknown> = { id: req.id, ok: true };
              if (req.kind === 'load') { loaded = req.modelId!; stats.loads.push(loaded); }
              else if (req.kind === 'release') loaded = null;
              else if (loaded !== req.modelId) res = { id: req.id, ok: false, error: `Model ${req.modelId} is not loaded` };
              else {
                stats.runs++;
                if (o.failRuns?.includes(stats.runs)) { w.onmessage?.({ data: { id: req.id, ok: false, error: 'stand-in: the run failed' } }); return; }
                const out = req.modelId === 'birefnet' || req.modelId === 'isnet' ? matte(req.modelId, req.inputs![0]) : upscale(req.modelId!, req.inputs![0]);
                res = { id: req.id, ok: true, outputs: [out] };
              }
              w.onmessage?.({ data: res });
            }, 0);
          },
          terminate() { dead = true; stats.terminated++; },
        };
        return w as unknown as Worker;
      });
      return stats;
    },
    /**
     * The colour the stand-in background remover was last shown at a point of its picture (0…1 across and down); where
     * the picture is transparent it lies on mid-grey (see ai/matting.ts).
     */
    shownToRemover(x: number, y: number): [number, number, number] {
      if (!shownLast) throw new Error('no background remover has run');
      const { id, w, h, data } = shownLast, p = Math.floor(y * h) * w + Math.floor(x * w);
      const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
      return [0, 1, 2].map(c => { const v = data[c * w * h + p]; return Math.round(id === 'birefnet' ? (v * std[c] + mean[c]) * 255 : v * 256 + 128); }) as [number, number, number];
    },

    /** Resolves once pending changes are on the screen. */
    settle,
    base64: (b: Bytes) => toBase64(toBytes(b)),
    bytes: toBytes,

    /* ---------------- documents ---------------- */
    documents: (): DocInfo[] => app.docs.map(docInfo),
    document: (id?: number): DocInfo => docInfo(docOf(id)),
    async newDocument(o: { width: number; height: number; name?: string; background?: string | null; ppi?: number }): Promise<DocInfo> {
      const d = Doc.blank(o.name ?? 'Untitled', o.width, o.height, o.background === undefined ? '#ffffff' : o.background);
      if (o.ppi) d.ppi = o.ppi;
      app.addDoc(d, 'h.new');
      await settle();
      return docInfo(d);
    },
    /**
     * Opens a picture from its bytes as File → Open does (`place`: adds it to the current document as a layer). With
     * `file` (the default) the document is tied to a file kept in memory under that name: Save writes there, see
     * `file()`.
     */
    async openFile(bytes: Bytes, name: string, o: { file?: boolean; place?: boolean } = {}): Promise<DocInfo> {
      const data = toBytes(bytes);
      const f = o.file === false || o.place ? null : memoryFile(name, data);
      await files.openFiles([{ file: await f?.handle.getFile() ?? new File([data as BlobPart], name), handle: f?.handle }], o.place ? 'place' : 'open');
      await settle();
      return docInfo(docOf());
    },
    async activate(id: number) { app.setDoc(docOf(id)); await settle(); },
    /** Closes without asking (unsaved changes are dropped). */
    async closeDocument(id?: number) { const d = docOf(id); d.dirty = false; await app.closeDoc(d); await settle(); },
    async closeAll() { for (const d of [...app.docs]) { d.dirty = false; await app.closeDoc(d); } await settle(); },
    /**
     * What closing the desktop app's window does when there is unsaved work: open side windows cancelled, then each
     * picture with unsaved changes asked about (Save, Don't Save, Cancel); the page itself stays. Resolves true when
     * the app would close, once the questions are answered.
     */
    quit: (): Promise<boolean> => app.beforeQuit(),
    /**
     * The desktop app's window asked to close (its ×, Quit on macOS), through the same check its close request goes
     * through: with nothing to take care of it closes at once (true, nothing asked), else as `quit()`; the busy screen
     * up, it is held (false). The page itself stays.
     */
    closeWindow: (): Promise<boolean> => app.windowCloseRequested(() => {}),

    /* ---------------- files ---------------- */
    /** A file kept in memory (made by openFile, or by a save through the stubbed save window), or null. */
    file: (name: string): MemoryFile | null => memory.get(name) ?? null,
    fileNames: (): string[] => [...memory.keys()],
    /** Files the app handed to the browser as downloads (where it has no file to write to), when `savePicker('none')`. */
    downloads: (): { name: string; bytes: Uint8Array }[] => downloads,
    /**
     * What the system's "save as" window does: 'memory' gives the file of the suggested name in memory (see `file()`), one
     * there is already, emptied and with a handle of its own, as a browser does, or a new one; 'cancel' is the user closing it, 'none' is a browser without one (the app then downloads the file,
     * which is caught in `downloads()` instead of reaching the disk).
     */
    savePicker(mode: 'memory' | 'cancel' | 'none') {
      const w = window as any;
      if (mode === 'none') {
        w.showSaveFilePicker = undefined;
        if (!w.__ppDownloadsCaught) {
          w.__ppDownloadsCaught = true;
          const click = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
            if (!this.download || !this.href.startsWith('blob:')) return click.call(this);
            // (listed at once; its bytes follow as soon as they are read)
            const entry = { name: this.download, bytes: new Uint8Array(0) };
            downloads.push(entry);
            void fetch(this.href).then(r => r.arrayBuffer()).then(b => { entry.bytes = new Uint8Array(b); });
          };
        }
        return;
      }
      w.showSaveFilePicker = async (opts: { suggestedName?: string }) => {
        if (mode === 'cancel') throw new DOMException('The user aborted a request.', 'AbortError');
        const name = opts?.suggestedName || 'untitled', f = memory.get(name);
        if (!f) return memoryFile(name).handle;
        f.bytes = new Uint8Array(0);
        return { ...f.handle };
      };
    },
    /** The current document encoded as Export does, without any window. */
    async exportBytes(format: saverules.Fmt, o: { quality?: number; keepExif?: boolean; width?: number; height?: number; doc?: number } = {}): Promise<Uint8Array> {
      const d = docOf(o.doc);
      const size = o.width && o.height ? { w: o.width, h: o.height } : undefined;
      const blob = await files.encode(d, format, o.quality ?? 92, o.keepExif ?? false, size);
      return new Uint8Array(await blob.arrayBuffer());
    },

    /* ---------------- layers ---------------- */
    /** The layers of a document, bottom to top, groups before their contents. */
    layers: (doc?: number): LayerInfo[] => { const d = docOf(doc); return d.layers.map(l => layerInfo(d, l)); },
    layer: (id?: number, doc?: number): LayerInfo => { const d = docOf(doc); return layerInfo(d, layerOf(d, id)); },
    /**
     * A new pixel layer above the active one, as one History step. `fill`: a CSS colour for the whole layer;
     * `pixels`: RGBA of width × height.
     */
    async addLayer(o: { name?: string; x?: number; y?: number; width?: number; height?: number; fill?: string; pixels?: Uint8ClampedArray | number[] } & LayerProps = {}): Promise<LayerInfo> {
      const d = docOf();
      const w = o.width ?? d.width, h = o.height ?? d.height;
      const l = newRasterLayer(o.name ?? `Layer ${d.layers.length + 1}`, w, h, o.x ?? 0, o.y ?? 0);
      const g = l.content.ctx;
      if (o.fill) { g.fillStyle = o.fill; g.fillRect(0, 0, w, h); }
      if (o.pixels) g.putImageData(new ImageData(new Uint8ClampedArray(o.pixels), w, h), 0, 0);
      d.add(l);
      applyProps(l, o);
      app.layersPanel.clearMulti();
      app.commit('cmd.newLayer');
      await settle();
      return layerInfo(d, l);
    },
    /** Changes a layer's properties (and style), as one History step. */
    async setLayer(id: number | undefined, props: LayerProps): Promise<LayerInfo> {
      const d = docOf(), l = layerOf(d, id);
      applyProps(l, props);
      app.commit('h.layerProps');
      await settle();
      return layerInfo(d, l);
    },
    /** Makes a layer the active one, the only one selected, as a click on its row does (no History step). */
    async setActiveLayer(id: number) { const d = docOf(); d.setActive(layerOf(d, id)); app.layersPanel.clearMulti(); d.history.selectionChanged(); app.update('all'); await settle(); },
    /** Fills a rectangle of a layer (document coordinates) with a CSS colour, as one History step. */
    async fillRect(id: number | undefined, r: { x: number; y: number; w: number; h: number }, color: string) {
      const d = docOf(), l = layerOf(d, id);
      l.content.ensureCovers(r);
      const g = l.content.ctx;
      g.fillStyle = color;
      g.fillRect(r.x - l.x, r.y - l.y, r.w, r.h);
      l.content.markDirtyDoc(r); l.touch();
      app.commit('cmd.fill');
      await settle();
    },

    /* ---------------- pixels ---------------- */
    /** One pixel of the picture as shown (all layers), or of one layer's own pixels (`layer`). */
    pixel(x: number, y: number, o: { layer?: number; doc?: number } = {}): Rgba {
      return [...read(docOf(o.doc), o.layer, Math.floor(x), Math.floor(y), 1, 1).data] as Rgba;
    },
    /**
     * At most `n` cells in the mesh a distorted box is previewed with (none given: as usual), so that the parts it
     * cannot make fine enough are worked out exactly (see TransformTool.drawExact).
     */
    meshCells(n?: number) { meshLimits.most = n ?? MESH_MOST; },
    /** At most `n` pixels worked out exactly once a distorted box stands still (none given: as usual, see exactPlan). */
    exactPixels(n?: number) { meshLimits.exact = n ?? EXACT_MOST; },
    /**
     * What the screen shows now in the active pane: its canvas's own pixels (device pixels, the picture only, without the
     * handles and outlines drawn over it), and whether that is the quick preview drawn while the picture keeps changing
     * (`live`) or the full picture.
     */
    screenPixels(): { width: number; height: number; data: Uint8ClampedArray; live: boolean } {
      const c = app.viewport.main, img = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      return { width: c.width, height: c.height, data: img.data, live: app.viewport.previewing };
    },
    /** A rectangle of pixels (the whole picture by default), RGBA rows from the top. */
    pixels(o:{ x?: number; y?: number; w?: number; h?: number; layer?: number; doc?: number } = {}): { width: number; height: number; data: Uint8ClampedArray } {
      const d = docOf(o.doc);
      const x = o.x ?? 0, y = o.y ?? 0, w = o.w ?? d.width - x, h = o.h ?? d.height - y;
      const img = read(d, o.layer, x, y, w, h);
      return { width: w, height: h, data: img.data };
    },

    /**
     * A layer's mask over a rectangle (the whole picture by default): one value per pixel, rows from the top, 0 where
     * it hides the layer … 255 where it shows it (its value beyond its own area included); null without a mask.
     */
    maskValues(o: { x?: number; y?: number; w?: number; h?: number; layer?: number; doc?: number } = {}): { width: number; height: number; data: number[] } | null {
      const d = docOf(o.doc), m = layerOf(d, o.layer).mask;
      if (!m) return null;
      const x = o.x ?? 0, y = o.y ?? 0, w = o.w ?? d.width - x, h = o.h ?? d.height - y;
      return { width: w, height: h, data: Array.from(maskValues(m, { x, y, w, h })) };
    },
    /** A layer's mask at one point (see maskValues), or null without a mask. */
    maskValue(x: number, y: number, o: { layer?: number; doc?: number } = {}): number | null {
      return api.maskValues({ ...o, x: Math.floor(x), y: Math.floor(y), w: 1, h: 1 })?.data[0] ?? null;
    },

    /* ---------------- selection ---------------- */
    /** Replaces the selection (no History step): a rectangle, an ellipse within a rectangle, everything, or none. */
    async select(s: { rect: [number, number, number, number] } | { ellipse: [number, number, number, number] } | 'all' | null) {
      const d = docOf();
      if (s === null) d.selection = null;
      else if (s === 'all') d.selection = Selection.all(d.width, d.height);
      else d.selection = Selection.fromDraw(d.width, d.height, g => {
        if ('rect' in s) g.fillRect(...s.rect);
        else { const [x, y, w, h] = s.ellipse; g.beginPath(); g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); g.fill(); }
      });
      app.update('overlay');
      await settle();
    },

    /* ---------------- commands, tools ---------------- */
    /** Every command: its id (see src/commands.ts), keys, and whether it can run now. */
    commands: () => [...app.commands.values()].map(c => ({ id: c.id, keys: c.keys ?? [], enabled: !c.enabled || c.enabled() })),
    /**
     * Runs a command as the menu does. A command that opens a window returns with the window open; one that works in
     * the background is not waited for.
     */
    async run(id: string) {
      if (!app.commands.has(id)) throw new Error(`no command ${id}`);
      app.run(id);
      // (File → New waits a moment for the clipboard's answer before its window opens)
      await docdialogs.newDocWindowComing();
      await settle();
    },
    tool: () => ({ id: app.tool.id, options: { ...app.tool.o }, busy: app.tool.busy() }),
    /** Free Transform under way: its mode ('free', 'distort', 'perspective'), its box as scale and turn (null once distorted), its four corners; null when it is not the tool. */
    transform: () => (app.tool instanceof TransformTool ? app.tool.state() : null),
    /** How many pictures' pixels Free Transform keeps read for its preview and Enter: 0 once it has ended. */
    transformKeptPixels: () => transformTool.keptPixels(),
    /** The Crop tool's frame (null: none, or another tool is chosen). */
    cropFrame: (): { x: number; y: number; w: number; h: number } | null => (app.tool instanceof CropTool ? app.tool.frame() : null),
    /** The Perspective Crop tool's frame: its four corners, clockwise from the top left (null: none, or another tool is chosen). */
    perspCropCorners: (): { x: number; y: number }[] | null => (app.tool instanceof PerspCropTool ? app.tool.corners() : null),
    /** The arrow cursor with a badge (its CSS value), as a tool shows it: the badge is the name of an icon. */
    badgeCursor: (badge: string) => arrowBadgeCursor(badge),
    /** The lines shown across the picture while something dragged sticks to them: `x` of an upright one, `y` of a level one. */
    snapLines: (): { x?: number; y?: number; from?: number; to?: number }[] => smartLines.map(l => ({ ...l })),
    /**
     * The equal gaps marked while something dragged sticks to them: each runs along `axis` between `from` and `to`, at
     * `at` across (document coordinates); `size` is the width its label shows.
     */
    snapGaps: (): { axis: 'x' | 'y'; from: number; to: number; at: number; size: number }[] => smartGaps.map(g => ({ ...g, size: g.to - g.from })),
    /** How many times what things stick to (View → Snap) has been found so far: each time every layer is asked for its box. */
    snapScenes: () => snapCounts.scenes,
    tools: () => app.tools.map(t => ({ id: t.id, options: { ...t.o } })),
    /** Chooses a toolbar tool, and sets some of its options. */
    async setTool(id: string, options?: Record<string, unknown>) {
      const t = app.tools.find(x => x.id === id);
      if (!t) throw new Error(`no tool ${id}`);
      if (options) Object.assign(t.o, options);
      app.setTool(id);
      app.update('options', 'overlay');
      await settle();
    },
    /** The foreground and background colours (the toolbar's squares). */
    colors(): { fg: [number, number, number]; bg: [number, number, number] } {
      return { fg: [app.fg.r, app.fg.g, app.fg.b], bg: [app.bg.r, app.bg.g, app.bg.b] };
    },
    async setColors(c: { fg?: [number, number, number]; bg?: [number, number, number] }) {
      if (c.fg) app.setColor('fg', { r: c.fg[0], g: c.fg[1], b: c.fg[2] });
      if (c.bg) app.setColor('bg', { r: c.bg[0], g: c.bg[1], b: c.bg[2] });
      await settle();
    },
    /**
     * A press at the first point, a drag through the others and a release at the last, given to the current tool as
     * the canvas gives it pointer input (one point: a click).
     */
    async stroke(points: (StrokePoint | [number, number])[], o: StrokeOptions = {}) {
      const pts = points.map(p => (Array.isArray(p) ? { x: p[0], y: p[1] } : p));
      if (!pts.length) return;
      const t = app.tool;
      t.down(pe(pts[0], o));
      for (const p of pts.slice(1)) t.move(pe(p, o));
      t.up(pe(pts[pts.length - 1], o));
      await settle();
    },
    /** Where a document point is in the window (CSS pixels), for real mouse input. */
    toScreen(x: number, y: number): { x: number; y: number } {
      const r = app.viewport.el.getBoundingClientRect(), p = app.viewport.toScreen(x, y);
      return { x: r.left + p.x, y: r.top + p.y };
    },

    /**
     * The frames View → Show Layer Edges draws now: the box each goes around (document coordinates), and whether it is
     * the one of the layer whose row in the Layers panel the pointer is over.
     */
    layerEdges: (): { x: number; y: number; w: number; h: number; hover: boolean }[] =>
      shownEdges().map(f => ({ ...f.r, hover: f.hover })),
    /**
     * A pixel of what is drawn over the picture (the selection's outline, frames, guides): where document point (x, y)
     * lies on the screen, `dx`, `dy` of the screen's own pixels (the device's) away from it. `other`: in Compare, of the
     * pane that is not the active one (a point of the picture shown there).
     */
    overlayPixel(x: number, y: number, dx = 0, dy = 0, other = false): Rgba {
      const v = other && app.split ? (app.viewport === app.viewportA ? app.viewportB : app.viewportA) : app.viewport;
      const p = toDevice(v, v.doc ?? docOf(), x, y);
      return [...v.overlay.getContext('2d')!.getImageData(p.x + dx, p.y + dy, 1, 1).data] as Rgba;
    },
    /** How many of the screen's own pixels (the device's) make one CSS pixel. */
    dpr: () => app.viewport.dpr,

    /* ---------------- history ---------------- */
    history(doc?: number) {
      const h = docOf(doc).history;
      return { index: h.index, steps: h.entries.map(e => e.label), canUndo: h.canUndo, canRedo: h.canRedo };
    },
    async undo() { app.run('undo'); await settle(); },
    async redo() { app.run('redo'); await settle(); },
    /** Jumps to a History step by its index. */
    async historyGoto(index: number) { app.historyGo(d => d.history.goto(index)); await settle(); },

    /* ---------------- interface ---------------- */
    /** The windows open now, the top one last: their titles. */
    dialogs: (): string[] => [...document.querySelectorAll('.dlg-overlay .dlg-title')].map(e => e.textContent || ''),
    /** The messages shown at the bottom of the window now. */
    toasts: (): { text: string; error: boolean }[] => [...document.querySelectorAll('.toast')].map(e => ({ text: e.textContent || '', error: e.classList.contains('error') })),
  };

  function applyProps(l: Layer, p: LayerProps) {
    if (p.name !== undefined) l.name = p.name;
    if (p.visible !== undefined) l.visible = p.visible;
    if (p.opacity !== undefined) l.opacity = p.opacity;
    if (p.fillOpacity !== undefined) l.fillOpacity = p.fillOpacity;
    if (p.blend !== undefined) l.blend = p.blend;
    if (p.clipped !== undefined) l.clipped = p.clipped;
    if (p.lockAlpha !== undefined) l.lockAlpha = p.lockAlpha;
    if (p.color !== undefined) l.color = p.color;
    if (p.x !== undefined) l.x = p.x;
    if (p.y !== undefined) l.y = p.y;
    if (p.effects) {
      const fx = l.effects as any;
      for (const [k, v] of Object.entries(p.effects) as [keyof LayerEffects, any][]) {
        // (`disabled`: the effects all turned off together, or on again with false)
        if (k === 'disabled') { if (v) fx.disabled = true; else delete fx.disabled; } else if (Array.isArray(v)) fx[k] = v.map((x, i) => ({ ...(fx[k][i] ?? defaultEffect(k as FxKind)), ...x }));
        else fx[k] = { ...fx[k], ...v };
      }
    }
    l.touch();
  }

  (window as any).__photopane = api;
  return api;
}

export type TestApi = ReturnType<typeof installTestHooks>;
