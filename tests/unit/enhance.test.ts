// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { canEnhance, contentBounds, enhanceCanvas, knownAlpha, opaqueCopy, piecesOf, KNOWN, PIECE_MARGIN, type Enlarge } from '../../src/ai/enhance';

/**
 * Enhance Quality (ai/enhance.ts) with the upscaler stood in for: the picture is enlarged 2× by repeating its pixels,
 * and every colour is moved halfway to mid-grey, so a pixel that went through the upscaler is told from one that did
 * not. Canvases are the in-memory ones (no smoothing: scaling back takes one pixel of each 2 × 2).
 */
beforeAll(() => { installFakeCanvas(); });

const canvas = (w: number, h: number, at: (x: number, y: number) => number[]) => {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const img = new ImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img.data.set(at(x, y), (y * w + x) * 4);
  c.getContext('2d')!.putImageData(img, 0, 0);
  return c;
};
const read = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
const px = (d: Uint8ClampedArray, w: number, x: number, y: number) => [...d.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
const half = (v: number) => Math.round(v * 0.5 + 64);

/** The stand-in upscaler, and what it was given. */
function upscaler() {
  const seen: { w: number; h: number; data: Uint8ClampedArray }[] = [];
  const enlarge: Enlarge = async (c, progress) => {
    const w = c.width, h = c.height, src = read(c);
    seen.push({ w, h, data: src.slice() });
    progress(0.5);
    return canvas(w * 2, h * 2, (x, y) => {
      const p = px(src, w, x >> 1, y >> 1);
      return [half(p[0]), half(p[1]), half(p[2]), 255];
    });
  };
  return { enlarge, seen };
}

describe('Enhance Quality: the picture enlarged and scaled back', () => {
  it('keeps the size and changes every pixel of an opaque picture', async () => {
    const src = canvas(20, 12, (x, y) => [x * 10, y * 20, 200, 255]);
    const before = read(src).slice();
    const u = upscaler();
    const out = (await enhanceCanvas(src, u.enlarge))!;
    expect([out.width, out.height]).toEqual([20, 12]);
    const d = read(out);
    for (const [x, y] of [[0, 0], [7, 5], [19, 11]]) expect(px(d, 20, x, y)).toEqual([half(x * 10), half(y * 20), half(200), 255]);
    // (the picture given is not touched: the result is a new one)
    expect([...read(src)]).toEqual([...before]);
    // the upscaler got the whole picture once, as it was
    expect(u.seen.map(s => [s.w, s.h])).toEqual([[20, 12]]);
  });

  it('keeps the transparency exactly: what is transparent stays so, what is half transparent stays half transparent', async () => {
    // a red disc-like block with a half transparent rim on a transparent layer
    const alpha = (x: number, y: number) => (x >= 4 && x < 12 && y >= 4 && y < 12 ? 255 : x >= 3 && x < 13 && y >= 3 && y < 13 ? 120 : 0);
    const src = canvas(16, 16, (x, y) => { const a = alpha(x, y); return a ? [220, 40, 40, a] : [0, 0, 0, 0]; });
    const u = upscaler();
    const d = read((await enhanceCanvas(src, u.enlarge))!);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const p = px(d, 16, x, y), a = alpha(x, y);
      expect(p[3], `alpha at ${x},${y}`).toBe(a);
      if (!a) expect(p).toEqual([0, 0, 0, 0]);
      else expect(p.slice(0, 3), `colour at ${x},${y}`).toEqual([half(220), half(40), half(40)]);
    }
  });

  it('gives the upscaler an opaque picture with the edge colours carried into the transparent part, never black', async () => {
    const src = canvas(40, 8, x => (x < 6 ? [200, 100, 50, 255] : [0, 0, 0, 0]));
    const u = upscaler();
    await enhanceCanvas(src, u.enlarge);
    const g = u.seen[0];
    for (let x = 0; x < 40; x++) {
      const p = px(g.data, 40, x, 4);
      expect(p[3]).toBe(255);
      // (next to the edge its colour; far from it, the picture's mean colour, which is the same here)
      expect(p.slice(0, 3), `x ${x}`).toEqual([200, 100, 50]);
    }
  });

  it('a faint pixel next to solid ones is shown to the upscaler in their colour, and keeps its own in the result', async () => {
    // alpha 3 keeps almost nothing of a colour: the bright green there is not what the upscaler is to see
    const w = 5, h = 1, d = new Uint8ClampedArray(w * h * 4);
    d.set([10, 20, 30, 255, 10, 20, 30, 255, 0, 255, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
    const o = opaqueCopy(d, w, h)!;
    expect([...o]).toEqual([10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255]);
    expect(opaqueCopy(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]), 2, 1)).toBeNull();
    // ...and in the picture it stays the faint green it was: the colour it was shown in is not its own
    const src = canvas(w, h, x => [...d.subarray(x * 4, x * 4 + 4)]);
    const out = read((await enhanceCanvas(src, upscaler().enlarge))!);
    expect([...out]).toEqual([half(10), half(20), half(30), 255, half(10), half(20), half(30), 255, 0, 255, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  /** Two pictures alike in every pixel (said by the first that differs, not by a list of all of them). */
  const same = (a: Uint8ClampedArray, b: Uint8ClampedArray, w: number) => {
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { const p = i >> 2; throw new Error(`pixel ${p % w},${Math.floor(p / w)}: ${px(a, w, p % w, Math.floor(p / w))} instead of ${px(b, w, p % w, Math.floor(p / w))}`); }
  };
  /** An upscaler that changes nothing (pixels repeated): whatever differs after it was changed by the code around it. */
  const identity: Enlarge = async c => { const s = read(c), w = c.width; return canvas(w * 2, c.height * 2, (x, y) => px(s, w, x >> 1, y >> 1)); };

  it('a faint haze on a layer of its own keeps its colour (it is not greyed), and is enhanced', async () => {
    // rgba(255, 0, 0, 0.08) over the whole layer: no pixel is opaque enough to go by, so every pixel counts
    const src = canvas(40, 30, () => [255, 0, 0, 20]);
    expect(knownAlpha(src)).toBe(1);
    same(read((await enhanceCanvas(src, identity))!), read(src), 40);
    // (it does go through the upscaler, in its own colour)
    const u = upscaler();
    const d = read((await enhanceCanvas(src, u.enlarge))!);
    expect(px(u.seen[0].data, 40, 5, 5)).toEqual([255, 0, 0, 255]);
    for (const [x, y] of [[0, 0], [20, 15], [39, 29]]) expect(px(d, 40, x, y)).toEqual([half(255), half(0), half(0), 20]);
  });

  it('a faint glow around a solid dot keeps its colour everywhere, next to the dot and far from it', async () => {
    // rgba(255, 120, 0, 0.08) over 400 × 300 with a white 12 px dot in the middle
    const W = 400, H = 300, dot = (x: number, y: number) => x >= 194 && x < 206 && y >= 144 && y < 156;
    const src = canvas(W, H, (x, y) => (dot(x, y) ? [255, 255, 255, 255] : [255, 120, 0, 20]));
    expect(knownAlpha(src)).toBe(KNOWN);
    const before = read(src).slice();
    // with an upscaler that changes nothing, nothing changes
    same(read((await enhanceCanvas(src, identity))!), before, W);
    // with one that does: the dot is enhanced, the glow is exactly as it was (in pieces too)
    for (const piece of [0, 128]) {
      const d = read((await enhanceCanvas(src, upscaler().enlarge, { piece }))!);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const want = dot(x, y) ? [half(255), half(255), half(255), 255] : [255, 120, 0, 20];
        if (px(d, W, x, y).join() !== want.join()) throw new Error(`piece ${piece}, pixel ${x},${y}: ${px(d, W, x, y)} instead of ${want}`);
      }
    }
  }, 30_000);   // (each pixel compared one by one: over the usual 5 s on a busy machine)

  it('with an upscaler that changes nothing, every pixel that is there keeps its colour, whatever its opacity', async () => {
    const src = canvas(64, 8, (x, y) => (x ? [x * 4, 255 - x * 4, y * 30, x * 4] : [0, 0, 0, 0]));
    same(read((await enhanceCanvas(src, identity))!), read(src), 64);
  });

  it('a result four times the size is reduced to the picture\'s size as well', async () => {
    const src = canvas(10, 6, x => [x * 20, 50, 60, 255]);
    const four: Enlarge = async c => { const s = read(c), w = c.width; return canvas(w * 4, c.height * 4, (x, y) => { const p = px(s, w, x >> 2, y >> 2); return [half(p[0]), half(p[1]), half(p[2]), 255]; }); };
    const out = (await enhanceCanvas(src, four))!;
    expect([out.width, out.height]).toEqual([10, 6]);
    for (const x of [0, 4, 9]) expect(px(read(out), 10, x, 3)).toEqual([half(x * 20), half(50), half(60), 255]);
  });

  it('changes only what the selection covers, and blends a feathered selection in', async () => {
    const src = canvas(12, 6, () => [200, 100, 0, 255]);
    const sel = new Uint8Array(12 * 6);
    for (let y = 0; y < 6; y++) for (let x = 0; x < 12; x++) sel[y * 12 + x] = x < 4 ? 255 : x < 8 ? 128 : 0;
    const d = read((await enhanceCanvas(src, upscaler().enlarge, { sel }))!);
    for (let y = 0; y < 6; y++) {
      expect(px(d, 12, 1, y)).toEqual([half(200), half(100), half(0), 255]);
      const mid = px(d, 12, 5, y), f = 128 / 255;
      expect(mid).toEqual([Math.round(200 + (half(200) - 200) * f), Math.round(100 + (half(100) - 100) * f), Math.round(0 + (half(0) - 0) * f), 255]);
      expect(px(d, 12, 10, y)).toEqual([200, 100, 0, 255]);
    }
  });

  it('with selectedOnly, shows the upscaler nothing of the picture outside the selection, and still changes what is selected', async () => {
    // a picture of scattered colours (a pixel shown as it is can be told from colours carried on from its
    // neighbours), an irregular selection: a ring with a hole and a faint edge
    const W = 40, H = 30, secret = (x: number, y: number) => [(x * 37 + y * 11) % 251, (x * 13 + y * 71) % 241, (x * y * 7 + 5) % 239, 255];
    const src = canvas(W, H, secret);
    const sel = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const r = Math.hypot(x - 20, y - 15);
      sel[y * W + x] = r < 4 ? 0 : r < 10 ? 255 : r < 12 ? 100 : 0;
    }
    const u = upscaler();
    const d = read((await enhanceCanvas(src, u.enlarge, { sel, selectedOnly: true }))!);
    expect(u.seen.length).toBe(1);
    const shown = u.seen[0].data;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (sel[y * W + x]) continue;
      const p = px(shown, W, x, y);
      if (p.slice(0, 3).join() === secret(x, y).slice(0, 3).join()) throw new Error(`pixel ${x},${y} outside the selection was shown as it is`);
    }
    // (a pixel fully selected is shown in its own colour and takes the result; one outside stays as it was)
    expect(px(shown, W, 27, 15)).toEqual(secret(27, 15));
    expect(px(d, W, 27, 15)).toEqual([half(secret(27, 15)[0]), half(secret(27, 15)[1]), half(secret(27, 15)[2]), 255]);
    expect(px(d, W, 20, 15)).toEqual(secret(20, 15));
    expect(px(d, W, 2, 2)).toEqual(secret(2, 2));
    // without it, the picture around the selection is shown as it is (a local model: nothing leaves the computer)
    const v = upscaler();
    await enhanceCanvas(src, v.enlarge, { sel });
    expect(px(v.seen[0].data, W, 2, 2)).toEqual(secret(2, 2));
  });

  it('with selectedOnly, a feathered selection is blended in by its coverage all the way out, its faintest edge too', async () => {
    // an opaque picture, the selection fading from 255 to 0 across it: what the upscaler is shown is cut out by the
    // selection (its faint edge too faint to be shown in its own colour), but every pixel selected at all, however
    // faintly, takes the result as much as it is selected
    const W = 256, H = 4, src = canvas(W, H, () => [255, 0, 255, 255]);
    const sel = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) sel[y * W + x] = 255 - x;
    const u = upscaler();
    const d = read((await enhanceCanvas(src, u.enlarge, { sel, selectedOnly: true }))!);
    expect(u.seen.length).toBe(1);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const f = sel[y * W + x] / 255, want = [255 + (half(255) - 255) * f, half(0) * f, 255 + (half(255) - 255) * f];
      const p = px(d, W, x, y);
      if (p[3] !== 255 || p.slice(0, 3).some((v, i) => Math.abs(v - want[i]) > 1)) throw new Error(`pixel ${x},${y} (selected ${sel[y * W + x]}): ${p} instead of ${want.map(Math.round)}`);
    }
  });

  it('works a large picture in pieces that join without a seam, and skips the pieces with nothing to change', async () => {
    // 150 px wide in pieces of 64: the upscaler never gets more than 64 px a side
    const W = 150, H = 70;
    const src = canvas(W, H, (x, y) => (x < 100 ? [x, y * 3, 90, 255] : [0, 0, 0, 0]));
    const u = upscaler();
    const steps: number[] = [];
    const d = read((await enhanceCanvas(src, u.enlarge, { piece: 64, onProgress: p => steps.push(p) }))!);
    expect(u.seen.every(s => s.w <= 64 && s.h <= 64)).toBe(true);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const want = x < 100 ? [half(x), half(y * 3), half(90), 255] : [0, 0, 0, 0];
      if (px(d, W, x, y).join() !== want.join()) throw new Error(`pixel ${x},${y}: ${px(d, W, x, y)} instead of ${want}`);
    }
    const all = piecesOf(W, H, 64);
    // (the pieces right of x = 100 + margin are transparent throughout: not sent)
    const empty = all.filter(p => p.ix >= 100).length;
    expect(empty).toBeGreaterThan(0);
    expect(u.seen.length).toBe(all.length - empty);
    expect(steps[steps.length - 1]).toBe(1);
    expect(steps.every((p, i) => !i || p >= steps[i - 1])).toBe(true);
  });

  it('stops when cancelled, with no result', async () => {
    const src = canvas(150, 20, () => [9, 9, 9, 255]);
    let calls = 0;
    const u = upscaler();
    const out = await enhanceCanvas(src, async (c, p) => { calls++; return u.enlarge(c, p); }, { piece: 64, cancelled: () => calls >= 1 });
    expect(out).toBeNull();
    expect(calls).toBe(1);
    expect(await enhanceCanvas(src, async () => null)).toBeNull();
  });
});

describe('Enhance Quality: the pieces and the part worked on', () => {
  it('the parts taken from the pieces cover the picture once, each with its margin inside the picture', () => {
    for (const [w, h, piece] of [[150, 70, 64], [64, 64, 64], [65, 10, 64], [4096, 2500, 2048], [5000, 1920, 1920]]) {
      const ps = piecesOf(w, h, piece);
      let area = 0;
      for (const p of ps) {
        area += p.iw * p.ih;
        expect(p.ow <= piece && p.oh <= piece && p.iw > 0 && p.ih > 0).toBe(true);
        expect(p.ox >= 0 && p.oy >= 0 && p.ox + p.ow <= w && p.oy + p.oh <= h).toBe(true);
        // the margin: all of it, except at the picture's own edges
        expect(p.ix - p.ox).toBe(p.ix ? PIECE_MARGIN : 0);
        expect(p.ox + p.ow - p.ix - p.iw).toBe(p.ix + p.iw === w ? 0 : PIECE_MARGIN);
      }
      expect(area).toBe(w * h);
      // (side by side: every column and row belongs to one piece's part)
      const xs = [...new Set(ps.map(p => `${p.ix}+${p.iw}`))].map(s => s.split('+').map(Number)).sort((a, b) => a[0] - b[0]);
      let at = 0;
      for (const [x, n] of xs) { expect(x).toBe(at); at += n; }
      expect(at).toBe(w);
    }
    expect(piecesOf(300, 200, 0)).toEqual([{ ox: 0, oy: 0, ow: 300, oh: 200, ix: 0, iy: 0, iw: 300, ih: 200 }]);
  });

  it('says beforehand whether the upscaler will be asked: by the rule the work goes by', async () => {
    // opaque on the right, too faint to have a colour of its own in the middle, nothing on the left
    const W = 60, H = 20, src = canvas(W, H, x => (x < 20 ? [0, 0, 0, 0] : x < 40 ? [200, 100, 50, KNOWN - 1] : [200, 100, 50, 255]));
    const haze = canvas(W, H, () => [200, 100, 50, KNOWN - 1]);
    const cols = (x0: number, x1: number) => { const s = new Uint8Array(W * H); for (let y = 0; y < H; y++) s.fill(1, y * W + x0, y * W + x1); return s; };
    for (const [c, sel, want] of [
      [src, null, true], [src, cols(0, 20), false], [src, cols(20, 40), false], [src, cols(20, 41), true], [haze, cols(20, 40), true], [src, cols(0, 0), false],
    ] as const) for (const selectedOnly of [true, false]) {
      const u = upscaler();
      await enhanceCanvas(c, u.enlarge, { sel, selectedOnly });
      expect([canEnhance(c, sel), u.seen.length]).toEqual([want, want ? 1 : 0]);
    }
  });

  it('finds the box around the pixels that are there, and around those of them the selection covers', () => {
    const w = 10, h = 8, d = new Uint8ClampedArray(w * h * 4);
    for (let y = 2; y < 6; y++) for (let x = 3; x < 9; x++) d[(y * w + x) * 4 + 3] = 200;
    expect(contentBounds(d, w, h)).toEqual({ x: 3, y: 2, w: 6, h: 4 });
    const sel = new Uint8Array(w * h);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) sel[y * w + x] = 255;
    expect(contentBounds(d, w, h, sel)).toEqual({ x: 3, y: 2, w: 2, h: 2 });
    expect(contentBounds(d, w, h, new Uint8Array(w * h))).toBeNull();
    expect(contentBounds(new Uint8ClampedArray(w * h * 4), w, h)).toBeNull();
  });
});
