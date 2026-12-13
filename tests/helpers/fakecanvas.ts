/**
 * A canvas in memory for the unit tests, where the DOM (happy-dom) has canvas elements but no 2D context: plain
 * RGBA pixels, enough for code that copies and reads them (History's tiles, the batch): fills of one colour,
 * drawImage without smoothing, getImageData and putImageData, the composite operations that code uses, and a
 * transform that only moves. Curves, text, clipping, filters and smoothing are not drawn.
 *
 * toBlob gives a stand-in file of the asked type, with the canvas size in it, not an encoded picture.
 */

type Op = 'source-over' | 'copy' | 'destination-in' | 'destination-out' | 'destination-over' | 'source-atop' | 'lighter' | 'xor';

function parseColor(s: string): [number, number, number, number] {
  s = s.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return [...m[1]].map(c => parseInt(c + c, 16)).concat(255) as [number, number, number, number];
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) return [0, 2, 4].map(i => parseInt(m![1].slice(i, i + 2), 16)).concat(255) as [number, number, number, number];
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) { const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], Math.round((p[3] ?? 1) * 255)]; }
  throw new Error(`fake canvas: colour ${s}`);
}

class FakeContext {
  fillStyle = '#000';
  strokeStyle = '#000';
  globalAlpha = 1;
  globalCompositeOperation: Op = 'source-over';
  imageSmoothingEnabled = true;
  imageSmoothingQuality = 'low';
  private tx = 0;
  private ty = 0;
  private stack: { fillStyle: string; globalAlpha: number; op: Op; tx: number; ty: number }[] = [];
  private buf = new Uint8ClampedArray(0);
  private bw = 0;
  private bh = 0;

  constructor(readonly canvas: HTMLCanvasElement) {}

  /** The pixels, made anew (transparent) when the canvas has another size. */
  get px(): Uint8ClampedArray {
    const w = this.canvas.width, h = this.canvas.height;
    if (w !== this.bw || h !== this.bh) { this.buf = new Uint8ClampedArray(w * h * 4); this.bw = w; this.bh = h; }
    return this.buf;
  }

  save() { this.stack.push({ fillStyle: this.fillStyle, globalAlpha: this.globalAlpha, op: this.globalCompositeOperation, tx: this.tx, ty: this.ty }); }
  restore() {
    const s = this.stack.pop();
    if (s) { this.fillStyle = s.fillStyle; this.globalAlpha = s.globalAlpha; this.globalCompositeOperation = s.op; this.tx = s.tx; this.ty = s.ty; }
  }
  setTransform(a: number | { e: number; f: number } = 1, _b = 0, _c = 0, _d = 1, e = 0, f = 0) {
    if (typeof a === 'object') { this.tx = a.e; this.ty = a.f; } else { this.tx = e; this.ty = f; }
  }
  translate(x: number, y: number) { this.tx += x; this.ty += y; }
  beginPath() {}
  rect() {}
  clip() {}

  /** One source pixel put onto pixel i by the current operation. */
  private put(i: number, r: number, g: number, b: number, a: number) {
    const p = this.px, sa = (a / 255) * this.globalAlpha, da = p[i + 3] / 255;
    const mix = (s: number, d: number, fs: number, fd: number, oa: number) => (oa ? (s * sa * fs + d * da * fd) / oa : 0);
    let fs: number, fd: number;
    switch (this.globalCompositeOperation) {
      case 'copy': fs = 1; fd = 0; break;
      case 'destination-in': fs = 0; fd = sa; break;
      case 'destination-out': fs = 0; fd = 1 - sa; break;
      case 'xor': fs = 1 - da; fd = 1 - sa; break;
      case 'destination-over': fs = 1 - da; fd = 1; break;
      case 'source-atop': fs = da; fd = 1 - sa; break;
      case 'lighter': fs = 1; fd = 1; break;
      default: fs = 1; fd = 1 - sa;
    }
    const oa = Math.min(1, sa * fs + da * fd);
    p[i] = mix(r, p[i], fs, fd, oa); p[i + 1] = mix(g, p[i + 1], fs, fd, oa); p[i + 2] = mix(b, p[i + 2], fs, fd, oa); p[i + 3] = oa * 255;
  }

  /** Draws w × h source pixels at (x, y); what the source leaves untouched is cleared by `copy` and `destination-in`. */
  private blit(x: number, y: number, w: number, h: number, at: (u: number, v: number) => [number, number, number, number]) {
    const W = this.canvas.width, H = this.canvas.height, p = this.px;
    x = Math.round(x + this.tx); y = Math.round(y + this.ty); w = Math.round(w); h = Math.round(h);
    const op = this.globalCompositeOperation;
    if (op === 'copy' || op === 'destination-in') {
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (i < x || j < y || i >= x + w || j >= y + h) p.fill(0, (j * W + i) * 4, (j * W + i) * 4 + 4);
    }
    for (let v = 0; v < h; v++) {
      const j = y + v;
      if (j < 0 || j >= H) continue;
      for (let u = 0; u < w; u++) {
        const i = x + u;
        if (i < 0 || i >= W) continue;
        const s = at(u, v);
        this.put((j * W + i) * 4, s[0], s[1], s[2], s[3]);
      }
    }
  }

  fillRect(x: number, y: number, w: number, h: number) {
    const c = parseColor(this.fillStyle);
    this.blit(x, y, w, h, () => c);
  }
  clearRect(x: number, y: number, w: number, h: number) {
    const W = this.canvas.width, H = this.canvas.height, p = this.px;
    x = Math.round(x + this.tx); y = Math.round(y + this.ty);
    for (let j = Math.max(0, y); j < Math.min(H, y + Math.round(h)); j++) p.fill(0, (j * W + Math.max(0, x)) * 4, (j * W + Math.max(0, Math.min(W, x + Math.round(w)))) * 4);
  }

  drawImage(src: any, ...a: number[]) {
    const sw0 = src.width, sh0 = src.height;
    const [sx, sy, sw, sh, dx, dy, dw, dh] = a.length === 2 ? [0, 0, sw0, sh0, a[0], a[1], sw0, sh0]
      : a.length === 4 ? [0, 0, sw0, sh0, a[0], a[1], a[2], a[3]] : a;
    // (a decoded picture stands for itself: one grey, see the tests that stub createImageBitmap)
    const sp: Uint8ClampedArray | null = typeof src.getContext === 'function' ? (src.getContext('2d') as FakeContext).px : null;
    const none: [number, number, number, number] = [0, 0, 0, 0], flat: [number, number, number, number] = [128, 128, 128, 255];
    this.blit(dx, dy, dw, dh, (u, v) => {
      if (!sp) return flat;
      const x = Math.floor(sx + (u + 0.5) * sw / dw), y = Math.floor(sy + (v + 0.5) * sh / dh);
      if (x < 0 || y < 0 || x >= sw0 || y >= sh0) return none;
      const i = (y * sw0 + x) * 4;
      return [sp[i], sp[i + 1], sp[i + 2], sp[i + 3]];
    });
  }

  createImageData(w: number, h: number) { return new ImageData(w, h); }
  getImageData(x: number, y: number, w: number, h: number) {
    const W = this.canvas.width, H = this.canvas.height, p = this.px, out = new ImageData(w, h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const sx = x + i, sy = y + j;
      if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
      const s = (sy * W + sx) * 4;
      out.data.set(p.subarray(s, s + 4), (j * w + i) * 4);
    }
    return out;
  }
  putImageData(img: ImageData, x: number, y: number) {
    const W = this.canvas.width, H = this.canvas.height, p = this.px;
    for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) {
      const dx = x + i, dy = y + j;
      if (dx < 0 || dy < 0 || dx >= W || dy >= H) continue;
      const s = (j * img.width + i) * 4;
      p.set(img.data.subarray(s, s + 4), (dy * W + dx) * 4);
    }
  }
}

const STAND_IN: Record<string, (w: number, h: number) => number[]> = {
  // start marker, a comment segment with the size, start of scan, end marker
  'image/jpeg': (w, h) => [0xff, 0xd8, 0xff, 0xfe, 0, 6, w >> 8, w & 255, h >> 8, h & 255, 0xff, 0xda, 0, 2, 0xff, 0xd9],
  // signature, IHDR with the size, IEND (no checksums)
  'image/png': (w, h) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, w >> 8, w & 255, 0, 0, h >> 8, h & 255, 8, 6, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0],
  'image/webp': (w, h) => [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, w >> 8, w & 255, h >> 8, h & 255],
};

/** The size a stand-in file made by toBlob states. */
export function standInSize(b: Uint8Array): { w: number; h: number } {
  const at = b[0] === 0xff ? 6 : b[0] === 0x89 ? 18 : 12, step = b[0] === 0x89 ? 4 : 2;
  return { w: (b[at] << 8) | b[at + 1], h: (b[at + step] << 8) | b[at + step + 1] };
}

/** Gives the DOM's canvas elements the in-memory context (call once, before the code under test makes a canvas). */
export function installFakeCanvas() {
  const g = globalThis as any;
  if (!g.ImageData) {
    g.ImageData = class {
      data: Uint8ClampedArray; width: number; height: number;
      constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
        if (typeof a === 'number') { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4); }
        else { this.data = a; this.width = b; this.height = c ?? a.length / 4 / b; }
      }
    };
  }
  const contexts = new WeakMap<HTMLCanvasElement, FakeContext>();
  const proto = g.HTMLCanvasElement.prototype;
  proto.getContext = function (this: HTMLCanvasElement, kind: string) {
    if (kind !== '2d') return null;
    let c = contexts.get(this);
    if (!c) { c = new FakeContext(this); contexts.set(this, c); }
    return c;
  };
  proto.toBlob = function (this: HTMLCanvasElement, cb: (b: Blob | null) => void, type = 'image/png') {
    const make = STAND_IN[type];
    cb(make ? new Blob([new Uint8Array(make(this.width, this.height))], { type }) : null);
  };
}

/** One pixel of a canvas as [r, g, b, a]. */
export function pixelOf(c: HTMLCanvasElement, x: number, y: number): number[] {
  return [...(c.getContext('2d') as unknown as FakeContext).getImageData(x, y, 1, 1).data];
}
