export interface Rect { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

/**
 * Pixels of a region of a canvas, read through a CPU copy. Calling getImageData on a layer's own canvas
 * makes the browser move that canvas out of GPU memory after a few reads (history snapshots read after
 * every step); from then on every redraw uploads the whole layer again (~15 ms per frame on 11 MP).
 */
let readScratch: CanvasRenderingContext2D | null = null;
export function readPixels(src: HTMLCanvasElement, x: number, y: number, w: number, h: number): ImageData {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  if (!readScratch) readScratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const c = readScratch.canvas;
  if (c.width < w || c.height < h) { c.width = Math.max(c.width, w); c.height = Math.max(c.height, h); }
  readScratch.globalCompositeOperation = 'copy';
  readScratch.drawImage(src, x, y, w, h, 0, 0, w, h);
  readScratch.globalCompositeOperation = 'source-over';
  const img = readScratch.getImageData(0, 0, w, h);
  // a large one-off read (a whole photo) does not keep its memory
  if (c.width * c.height > 4e6) { c.width = 1; c.height = 1; }
  return img;
}

export function createCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  return c.getContext('2d')!;
}

export function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = createCanvas(src.width, src.height);
  ctx2d(c).drawImage(src, 0, 0);
  return c;
}

/**
 * Edit → Settings → Hardware acceleration. Off: the WebGL and WebGPU paths (adjustments, filters, blurs, retouching,
 * the view's sharp scaling, the AI models) are passed over for the CPU ones the app has for them anyway.
 */
let gpuOn = true;
export const gpuAllowed = () => gpuOn;
export function setGpuAllowed(on: boolean) { gpuOn = on; }

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function rectUnion(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function rectIntersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w), btm = Math.min(a.y + a.h, b.y + b.h);
  if (r <= x || btm <= y) return null;
  return { x, y, w: r - x, h: btm - y };
}

export function rectInt(r: Rect): Rect {
  const x = Math.floor(r.x), y = Math.floor(r.y);
  return { x, y, w: Math.ceil(r.x + r.w) - x, h: Math.ceil(r.y + r.h) - y };
}

export function normRect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

/** Bounding box of pixels with alpha > threshold. */
export function alphaBounds(c: HTMLCanvasElement, threshold = 0): Rect | null {
  const w = c.width, h = c.height;
  const d = ctx2d(c).getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    let row = y * w * 4 + 3;
    for (let x = 0; x < w; x++, row += 4) {
      if (d[row] > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

let uidCounter = 1;
export const uid = () => uidCounter++;

/**
 * Picks a numbered name such as "Layer 3" that is not used yet. `word` is the word for the new name; `words` lists
 * the same word in every interface language. Among `names`, only those that are one of `words`, a space and a
 * number count; the result is `word` with the highest such number plus 1 (1 when there is none). Gaps are not
 * filled. Numbers longer than 9 digits are ignored.
 */
export function nextNumberedName(names: Iterable<string>, word: string, words: readonly string[]): string {
  let n = 0;
  for (const name of names) {
    for (const w of words) {
      const m = name.startsWith(w + ' ') ? /^\d{1,9}$/.exec(name.slice(w.length + 1)) : null;
      if (m) n = Math.max(n, +m[0]);
    }
  }
  return `${word} ${n + 1}`;
}

export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number): T {
  let t: any;
  return ((...a: any[]) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }) as T;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, any> = {}, ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') (e as any)[k.toLowerCase()] = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k in e && typeof v !== 'string') (e as any)[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const ch of children) if (ch != null && ch !== false) e.append(ch as any);
  return e;
}

export function canvasToBlob(c: HTMLCanvasElement, type = 'image/png', quality?: number): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('toBlob failed'))), type, quality));
}

export function nextFrame(): Promise<void> {
  return new Promise(r => requestAnimationFrame(() => r()));
}
