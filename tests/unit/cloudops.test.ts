// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { calling, picture } from '../helpers/cloud';

vi.mock('../../src/i18n', () => ({ t: (k: string, ...a: unknown[]) => [k, ...a].join('|') }));
import { cloudInpaint, cloudOutpaint, cloudPrice, cloudProblem, cloudRemoveBg, cloudUpscale, fit, outpaintPlan, outpaintReduced, promptProblem, upscaleMost } from '../../src/ai/cloudops';
import { CLOUD, cloudOffered, desktopOnly, offered, subjectEngines, upscaleEngines, type CloudId } from '../../src/ai/cloudlist';
import type { CloudService, Limits, Sides } from '../../src/ai/cloudservice';

/**
 * What is done to a picture around a cloud service's work (ai/cloudops.ts), with a service of its own that answers with
 * the picture `answer` makes of the one it was given. Canvases are the in-memory ones: no smoothing, whole pixels.
 */
let files: Map<Blob, HTMLCanvasElement>;
beforeAll(() => { installFakeCanvas(); });
beforeEach(() => {
  files = new Map();
  vi.stubGlobal('createImageBitmap', async (b: Blob) => {
    const c = files.get(b);
    if (!c) throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
    return Object.assign(c, { close() {} });
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const LIM: Limits = { minSide: 16, maxSide: 200, maxPx: 20_000, outSide: 200, outPx: 30_000 };
const NONE: Sides = { left: 0, up: 0, right: 0, down: 0 };
interface Given { picture: HTMLCanvasElement; mask?: HTMLCanvasElement; by?: Sides; prompt?: string }
/** A service that takes what LIM says. `given`: what it was sent. */
function service(answer: (g: Given) => HTMLCanvasElement | null) {
  const given: Given[] = [];
  const work = async (g: Given) => {
    given.push(g);
    const b = new Blob(['x']), c = answer(g);
    if (c) files.set(b, c);
    return b;
  };
  const s: CloudService = {
    name: 'Service', keyPage: '', web: true, money: 'dollars', prompt: { max: 20, englishOnly: false },
    limits: { removeBg: LIM, outpaint: LIM, inpaint: LIM, upscale: LIM },
    price: (_op, w, h) => w * h,
    removeBg: (_c, picture) => work({ picture }),
    outpaint: (_c, picture, by, prompt) => work({ picture, by, prompt }),
    inpaint: (_c, picture, mask, prompt) => work({ picture, mask, prompt }),
    upscale: (_c, picture) => work({ picture }),
  };
  return { s, given };
}
const all = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
const size = (c: HTMLCanvasElement) => [c.width, c.height];
/** a colour of its own for each pixel */
const own = (x: number, y: number) => [x * 5 % 256, y * 7 % 256, (x + y) * 3 % 256, 255];
/** the picture `by` larger on each side, the new area in one colour, and the picture redrawn `off` lighter */
const extended = (color: number[], off = 0) => ({ picture: p, by }: Given) => {
  const b = by!;
  return picture(b.left + p.width + b.right, b.up + p.height + b.down, (x, y) => {
    const u = x - b.left, v = y - b.up;
    return u >= 0 && v >= 0 && u < p.width && v < p.height ? pixelOf(p, u, v).map((n, i) => (i < 3 ? n + off : n)) : color;
  });
};

describe('how a picture is made to fit what a service takes', () => {
  it('as it is when it fits; reduced when too large; enlarged when too small', () => {
    expect(fit(100, 80, LIM)).toEqual({ w: 100, h: 80, pw: 100, ph: 80 });
    expect(fit(400, 100, LIM)).toEqual({ w: 200, h: 50, pw: 200, ph: 50 });
    expect(fit(20, 8, LIM)).toEqual({ w: 40, h: 16, pw: 40, ph: 16 });
  });

  it('a very narrow picture gets a margin: enlarged until its short side is long enough, it would be too large', () => {
    expect(fit(150, 1, LIM)).toEqual({ w: 150, h: 16, pw: 150, ph: 1 });
    expect(fit(2048, 1, LIM)).toEqual({ w: 200, h: 16, pw: 200, ph: 1 });
    // an upscaler is given the picture's own pixels
    expect(fit(20, 8, LIM, false)).toEqual({ w: 20, h: 16, pw: 20, ph: 8 });
  });

  it.each(Object.entries(CLOUD))('%s: whatever the size, what is sent is within its limits', (_id, s) => {
    const sides = [1, 2, 7, 63, 64, 255, 256, 257, 1000, 2365, 4095, 4096, 4097, 6000, 9999, 16384];
    for (const op of ['removeBg', 'inpaint'] as const) for (const w of sides) for (const h of sides) {
      const l = s.limits[op], f = fit(w, h, l);
      expect(Math.min(f.w, f.h), `${w} × ${h}`).toBeGreaterThanOrEqual(l.minSide);
      expect(Math.max(f.w, f.h), `${w} × ${h}`).toBeLessThanOrEqual(l.maxSide);
      expect(f.w * f.h, `${w} × ${h}`).toBeLessThanOrEqual(l.maxPx);
    }
    for (const w of sides) for (const h of sides) for (const d of [1, 100, 3000]) {
      const l = s.limits.outpaint, p = outpaintPlan(w, h, { left: d, up: 0, right: d + 1, down: 7 }, l);
      if (!p) { expect(cloudProblem(s, 'outpaint', w, h, { by: { left: d, up: 0, right: d + 1, down: 7 } })).toContain(Math.min(w, h) < l.minSide ? 'ai.cloudPartSmall' : 'ai.cloudWholeLarge'); continue; }
      const W = p.by.left + p.pw + p.by.right, H = p.by.up + p.ph + p.by.down;
      expect(Math.min(p.pw, p.ph)).toBeGreaterThanOrEqual(l.minSide);
      expect(Math.max(p.pw, p.ph)).toBeLessThanOrEqual(l.maxSide);
      expect(p.pw * p.ph).toBeLessThanOrEqual(l.maxPx);
      expect(Math.max(W, H)).toBeLessThanOrEqual(l.outSide);
      expect(W * H).toBeLessThanOrEqual(l.outPx);
      // what was not asked for is not extended, what was is, by no less than asked
      expect([p.by.up, p.by.left >= d * p.pw / w - 1e-5, p.by.right >= (d + 1) * p.pw / w - 1e-5]).toEqual([0, true, true]);
    }
  });

  it('what cannot be done is said before anything is sent, with the size that could be', async () => {
    const { s, given } = service(() => null);
    expect(cloudProblem(s, 'upscale', 100, 50, { scale: 2 })).toBeNull();
    expect(cloudProblem(s, 'upscale', 120, 60, { scale: 2 })).toBe('ai.cloudTooBig|Service|2|100 × 50|120 × 60');
    expect(cloudProblem(s, 'outpaint', 100, 100, { by: { ...NONE, left: 20 } })).toBeNull();
    // too small by itself; and large enough, but the whole so long that, reduced, its part would be too small
    expect(cloudProblem(s, 'outpaint', 100, 3, { by: { ...NONE, left: 20 } })).toBe('ai.cloudPartSmall|Service|16');
    expect(cloudProblem(s, 'outpaint', 100, 100, { by: { ...NONE, left: 5000 } })).toBe('ai.cloudWholeLarge|Service|ai.most.side|200|16');
    expect([cloudProblem(s, 'removeBg', 5000, 1), cloudProblem(s, 'inpaint', 5000, 5000)]).toEqual([null, null]);
    await expect(cloudUpscale(s, calling(), picture(120, 60), 2)).rejects.toThrow('ai.cloudTooBig');
    await expect(cloudOutpaint(s, calling(), picture(100, 100), { ...NONE, left: 5000 })).rejects.toThrow('ai.cloudWholeLarge');
    expect(given).toHaveLength(0);
  });

  it('a long panorama is refused by the service it is too long for, and for that reason; one that takes it whole does', () => {
    const by = { ...NONE, up: 100, down: 100 };
    expect(cloudProblem(CLOUD.recraft, 'outpaint', 8000, 450, { by })).toBe('ai.cloudWholeLarge|Recraft|ai.most.side|4096|256');
    expect(cloudProblem(CLOUD.bria, 'outpaint', 8000, 450, { by })).toBeNull();
  });

  it('that a picture to be extended is sent reduced is known before, with the size; one sent as it is or enlarged is not', () => {
    const by = { ...NONE, right: 1000 };
    expect(outpaintReduced(CLOUD.recraft, 6000, 4000, by)).toMatch(/^3\d\d\d × 2\d\d\d$/);
    expect([outpaintReduced(CLOUD.recraft, 3000, 2000, by), outpaintReduced(CLOUD.recraft, 200, 200, by)]).toEqual([null, null]);
  });

  it('the largest picture a service enlarges is said by its side or by its area', () => {
    expect([2, 4].map(k => upscaleMost(CLOUD.recraft, k))).toEqual(['ai.most.side|2048', 'ai.most.side|1024']);
    expect([2, 4].map(k => upscaleMost(CLOUD.bria, k))).toEqual(['ai.most.px|16', 'ai.most.px|4']);
  });

  it('the price is that of the picture as it is sent', () => {
    const { s } = service(() => null);
    expect(cloudPrice(s, 'upscale', 20, 8, 2)).toBe(20 * 16);
    expect(cloudPrice(s, 'removeBg', 400, 100)).toBe(200 * 50);
    // Bria's upscaler, by the size of the result: 24 MP are one operation, a little more is two
    const bria = (w: number, h: number, k: number) => cloudPrice(CLOUD.bria, 'upscale', w, h, k);
    expect([bria(1500, 1000, 4), bria(1501, 1000, 4), bria(2449, 2449, 2), bria(2449, 2450, 2), bria(4000, 4000, 2)]).toEqual([64, 128, 64, 128, 192]);
  });
});

describe('a picture extended', () => {
  it('the new area only: nothing is laid over the picture, which stays exactly as it was', async () => {
    const { s, given } = service(extended([10, 200, 30, 255])), by = { left: 4, up: 3, right: 0, down: 6 };
    const src = picture(40, 30, own), before = all(src).slice();
    const out = (await cloudOutpaint(s, calling(), src, by, '  a\n sandy   beach '))!;
    expect(size(out)).toEqual([44, 39]);
    for (let y = 0; y < 39; y++) for (let x = 0; x < 44; x++) {
      const inside = x >= 4 && y >= 3 && y < 33;
      expect(pixelOf(out, x, y), `${x}, ${y}`).toEqual(inside ? [0, 0, 0, 0] : [10, 200, 30, 255]);
    }
    expect([...all(src)]).toEqual([...before]);
    expect([given[0].by, given[0].prompt, size(given[0].picture)]).toEqual([by, 'a sandy beach', [40, 30]]);
  });

  it('a picture redrawn a shade off is evened out at the join, less and less away from it', async () => {
    // the service made everything 20 lighter, the new area too
    const { s } = service(extended([120, 120, 120, 255], 20));
    const out = (await cloudOutpaint(s, calling(), picture(40, 30, () => [100, 100, 100, 255]), { ...NONE, left: 60 }))!;
    const row = Array.from({ length: 60 }, (_, i) => pixelOf(out, 59 - i, 15)[0]);
    expect(row[0]).toBeLessThanOrEqual(102);
    for (let i = 1; i < 60; i++) expect(row[i]).toBeGreaterThanOrEqual(row[i - 1]);
    // (beyond the join, as the service drew it)
    expect(row.slice(24)).toEqual(Array(36).fill(120));
  });

  it('the join is as wide as the picture is large: on a photo it reaches further, but no further than there is new area', async () => {
    const wide: Limits = { ...LIM, maxSide: 9999, maxPx: Infinity, outSide: 9999, outPx: Infinity };
    /** how far left of a grey picture 20 levels of difference are still being evened out, and that it never turns back */
    const reach = async (w: number, h: number, left: number) => {
      const { s } = service(extended([120, 120, 120, 255], 20));
      s.limits.outpaint = wide;
      const out = (await cloudOutpaint(s, calling(), picture(w, h, () => [100, 100, 100, 255]), { ...NONE, left }))!;
      const row = Array.from({ length: left }, (_, i) => pixelOf(out, left - 1 - i, h >> 1)[0]);
      for (let i = 1; i < left; i++) expect(row[i]).toBeGreaterThanOrEqual(row[i - 1]);
      return row.filter(v => v < 120).length;
    };
    // (the last few pixels of the way change nothing any more)
    const small = await reach(60, 60, 60), photo = await reach(520, 500, 60);
    expect([small > 17, small <= 24, photo > 30, photo <= 40]).toEqual([true, true, true, true]);
    // (0.08 of 500 px is 40, and there are 28)
    expect(await reach(520, 500, 28)).toBeLessThan(28);
  });

  it('at a corner the edges pass into each other: no line across the new area there', async () => {
    // the service is off by 30 along the top edge, and by much less along the left one
    const { s } = service(({ picture: p, by }) => picture(by!.left + p.width, by!.up + p.height, (x, y) => (x >= by!.left && y >= by!.up && y < by!.up + 3 ? [130, 130, 130, 255] : [100, 100, 100, 255])));
    const out = (await cloudOutpaint(s, calling(), picture(100, 60, () => [100, 100, 100, 255]), { ...NONE, left: 40, up: 40 }))!;
    expect(pixelOf(out, 90, 30)[0]).toBeLessThan(95);
    for (const y of [5, 20, 25, 30]) for (let x = 1; x < 140; x++) expect(Math.abs(pixelOf(out, x, y)[0] - pixelOf(out, x - 1, y)[0]), `${x}, ${y}`).toBeLessThanOrEqual(3);
  });

  it('a large one is sent reduced, and the answer is laid where the picture is', async () => {
    // left of the picture red, right of it blue: the border between them and the picture must not move
    const { s, given } = service(({ picture: p, by }) => picture(by!.left + p.width + by!.right, p.height, x => (x < by!.left ? [255, 0, 0, 255] : x >= by!.left + p.width ? [0, 0, 255, 255] : pixelOf(p, 5, 5))));
    const out = (await cloudOutpaint(s, calling(), picture(300, 100, () => [128, 0, 128, 255]), { ...NONE, left: 101, right: 53 }))!;
    expect(size(out)).toEqual([454, 100]);
    expect(given[0].by!.left + size(given[0].picture)[0] + given[0].by!.right).toBeLessThanOrEqual(200);
    expect([0, 100, 101, 400, 401, 453].map(x => pixelOf(out, x, 50))).toEqual([[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 255, 255], [0, 0, 255, 255]]);
  });

  it('a transparent edge is sent opaque, in the colours next to it', async () => {
    const { s, given } = service(extended([9, 9, 9, 255]));
    await cloudOutpaint(s, calling(), picture(40, 30, x => (x < 5 ? [0, 0, 0, 0] : [50, 60, 70, 255])), { ...NONE, left: 8 });
    expect([pixelOf(given[0].picture, 0, 0), pixelOf(given[0].picture, 20, 20)]).toEqual([[50, 60, 70, 255], [50, 60, 70, 255]]);
  });
});

describe('a part of a picture filled', () => {
  const green = ({ picture: p }: Given) => picture(p.width, p.height, () => [0, 200, 0, 255]);

  it('the part only, as strongly as it is selected; the mask sent is black and white', async () => {
    const { s, given } = service(green), mask = picture(40, 30, x => (x < 10 ? [0, 0, 0, 0] : x < 20 ? [0, 0, 0, 128] : [0, 0, 0, 255]));
    const out = (await cloudInpaint(s, calling(), picture(40, 30, own), mask, 'grass'))!;
    expect([pixelOf(out, 5, 5), pixelOf(out, 30, 5)]).toEqual([[0, 0, 0, 0], [0, 200, 0, 255]]);
    expect(pixelOf(out, 15, 5)[3]).toBe(128);
    expect(size(given[0].mask!)).toEqual([40, 30]);
    const colors = new Set<string>(), m = all(given[0].mask!);
    for (let i = 0; i < m.length; i += 4) colors.add([...m.subarray(i, i + 4)].join());
    expect([...colors].sort()).toEqual(['0,0,0,255', '255,255,255,255']);
    expect([5, 15, 30].map(x => pixelOf(given[0].mask!, x, 5)[0])).toEqual([0, 255, 255]);
  });

  it('a service that gives all of it back a shade off: the part is brought to the shade around it, up to its middle; one that does not, nothing is changed', async () => {
    const mask = picture(120, 90, (x, y) => (x >= 30 && x < 90 && y >= 25 && y < 65 ? [0, 0, 0, 255] : [0, 0, 0, 0]));
    // 24 lighter on the left, 8 on the right; what is drawn is [100, 140, 60]
    const shade = (x: number) => Math.round(24 - 16 * x / 119);
    const fill = (off: (x: number) => number) => ({ picture: p, mask: m }: Given) => picture(p.width, p.height, (x, y) => (pixelOf(m!, x, y)[0] ? [100, 140, 60, 255] : pixelOf(p, x, y)).map((v, i) => (i < 3 ? v + off(x) : v)));
    const src = picture(120, 90, () => [90, 90, 90, 255]);
    const out = (await cloudInpaint(service(fill(shade)).s, calling(), src, mask, 'grass'))!, same = (await cloudInpaint(service(fill(() => 0)).s, calling(), src, mask, 'grass'))!;
    for (const [x, y] of [[30, 25], [30, 45], [60, 45], [89, 64], [75, 30]]) {
      for (let c = 0; c < 3; c++) expect(Math.abs(pixelOf(out, x, y)[c] - [100, 140, 60][c]), `${x}, ${y}: ${pixelOf(out, x, y)}`).toBeLessThanOrEqual(4);
      expect(pixelOf(same, x, y)).toEqual([100, 140, 60, 255]);
    }
    expect(pixelOf(out, 10, 45)[3]).toBe(0);
  });

  it('a motley picture given back a little blurred: a few pixels at the edge of the part are not taken for a shade, no pale spots there', async () => {
    let seed = 7;
    const grain = Array.from({ length: 160 * 120 }, () => (seed = (seed * 16807) % 2147483647) % 256), at = (x: number, y: number) => grain[Math.max(0, Math.min(119, y)) * 160 + Math.max(0, Math.min(159, x))];
    const src = picture(160, 120, (x, y) => [at(x, y), at(x, y), at(x, y), 255]), soft = (x: number, y: number) => { const v = Math.round(at(x, y) * 0.8 + (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1)) * 0.05); return [v, v, v, 255]; };
    // (a pixel's row or two of the squares around are known, no more)
    const inside = (x: number, y: number) => x >= 41 && x < 111 && y >= 33 && y < 87, mask = picture(160, 120, (x, y) => (inside(x, y) ? [0, 0, 0, 255] : [0, 0, 0, 0]));
    const out = (await cloudInpaint(service(({ mask: m }) => picture(160, 120, (x, y) => (pixelOf(m!, x, y)[0] ? [100, 140, 60, 255] : soft(x, y)))).s, calling(), src, mask, 'grass'))!;
    let most = 0;
    for (let y = 33; y < 87; y++) for (let x = 41; x < 111; x++) most = Math.max(most, ...pixelOf(out, x, y).map((v, c) => Math.abs(v - [100, 140, 60, 255][c])));
    expect(most).toBeLessThanOrEqual(4);
  });

  it('something put a little elsewhere around the part is not taken for a shade', async () => {
    const mask = picture(120, 90, (x, y) => (x >= 30 && x < 90 && y >= 25 && y < 65 ? [0, 0, 0, 255] : [0, 0, 0, 0]));
    // a white post left of the part comes back 8 px to the side
    const post = (at: number) => (x: number) => (x >= at && x < at + 8 ? [255, 255, 255, 255] : [90, 90, 90, 255]);
    const { s } = service(({ mask: m }) => picture(120, 90, (x, y) => (pixelOf(m!, x, y)[0] ? [100, 140, 60, 255] : post(18)(x))));
    const out = (await cloudInpaint(s, calling(), picture(120, 90, post(10)), mask, 'grass'))!;
    expect(pixelOf(out, 31, 45)).toEqual([100, 140, 60, 255]);
  });

  it('in a narrow picture the margin is not to be filled', async () => {
    const { s, given } = service(green);
    const out = (await cloudInpaint(s, calling(), picture(150, 2, own), picture(150, 2), 'grass'))!;
    expect([size(given[0].picture), size(given[0].mask!), size(out)]).toEqual([[150, 16], [150, 16], [150, 2]]);
    expect([pixelOf(given[0].mask!, 9, 1)[0], pixelOf(given[0].mask!, 9, 2)[0]]).toEqual([255, 0]);
  });
});

describe('a background removed, a picture enlarged', () => {
  it('the subject at the picture\'s own size, whatever it was sent and answered at; the margin is left out', async () => {
    // the right half is the subject
    const half = ({ picture: p }: Given) => picture(p.width * 2, p.height * 2, x => (x < p.width ? [0, 0, 0, 0] : [1, 2, 3, 255]));
    for (const [w, h] of [[40, 30], [400, 100], [20, 8], [600, 1]]) {
      const { s } = service(half), out = (await cloudRemoveBg(s, calling(), picture(w, h, own)))!;
      expect(size(out)).toEqual([w, h]);
      expect([pixelOf(out, w / 2 - 2, 0)[3], pixelOf(out, w / 2 + 2, h - 1)[3]], `${w} × ${h}`).toEqual([0, 255]);
    }
  });

  it('how transparent the picture is does not count in the subject, a mask over it; enlarged, it is as transparent as it was', async () => {
    const whole = (k: number) => ({ picture: p }: Given) => picture(p.width * k, p.height * k, () => [1, 2, 3, 255]);
    const src = picture(40, 30, x => (x < 10 ? [0, 0, 0, 0] : x < 20 ? [9, 9, 9, 100] : [9, 9, 9, 255]));
    const bg = (await cloudRemoveBg(service(whole(1)).s, calling(), src))!, up = (await cloudUpscale(service(whole(4)).s, calling(), src, 2))!;
    expect([15, 30].map(x => pixelOf(bg, x, 5)[3])).toEqual([255, 255]);
    expect(size(up)).toEqual([80, 60]);
    expect([10, 30, 60].map(x => pixelOf(up, x, 5)[3])).toEqual([0, 100, 255]);
  });

  it('enlarged exactly as many times as asked, whatever the service gives; or as it gives it', async () => {
    const { s } = service(({ picture: p }) => picture(p.width * 3, p.height * 3));
    expect(size((await cloudUpscale(s, calling(), picture(40, 9), 2, true))!)).toEqual([120, 27]);
    expect([size((await cloudUpscale(s, calling(), picture(40, 25), 2))!), size((await cloudUpscale(s, calling(), picture(30, 9), 4))!)]).toEqual([[80, 50], [120, 36]]);
  });
});

describe('descriptions', () => {
  it('in other letters than Latin are refused for a service that understands English only, before anything is sent', async () => {
    const { s, given } = service(extended([1, 2, 3, 255])), by = { ...NONE, left: 8 };
    expect([promptProblem(s, 'пляж'), promptProblem({ ...s, prompt: { max: 40, englishOnly: true } }, 'a café, 2 boats – “calm”!')]).toEqual([null, null]);
    s.prompt = { max: 20, englishOnly: true };
    for (const bad of ['песчаный пляж', 'a beach и море', '海']) {
      expect(promptProblem(s, bad)).toBe('ai.needEnglish|Service');
      await expect(cloudOutpaint(s, calling(), picture(40, 30), by, bad)).rejects.toThrow('ai.needEnglish');
      await expect(cloudInpaint(s, calling(), picture(40, 30), picture(40, 30), bad)).rejects.toThrow('ai.needEnglishText');
    }
    expect(given).toHaveLength(0);
  });

  it('longer than the service takes are refused, never cut; spaces and line ends count as they are sent', async () => {
    const { s, given } = service(({ picture: p, by }) => picture(p.width + (by?.left ?? 0), p.height)), by = { ...NONE, left: 8 };
    for (const long of ['a boat on a calm lake', 'a boat\non a calm lake  ']) {
      expect(promptProblem(s, long)).toBe('ai.promptLong|Service|20|21');
      await expect(cloudOutpaint(s, calling(), picture(40, 30), by, long)).rejects.toThrow('ai.promptLong');
      await expect(cloudInpaint(s, calling(), picture(40, 30), picture(40, 30), long)).rejects.toThrow('ai.promptLong');
    }
    expect(given).toHaveLength(0);
    await cloudInpaint(s, calling(), picture(40, 30), picture(40, 30), ' a boat \n on a calm sea ');
    expect(given[0].prompt).toBe('a boat on a calm sea');
  });
});

describe('answers and cancelling', () => {
  it('a file that is no picture is said to be paid for; one of other proportions is no answer, and paid for too', async () => {
    await expect(cloudRemoveBg(service(() => null).s, calling(), picture(40, 30))).rejects.toMatchObject({ kind: 'paidUnread', everyFile: false });
    await expect(cloudRemoveBg(service(() => picture(30, 30)).s, calling(), picture(40, 30))).rejects.toMatchObject({ kind: 'paidAnswer', everyFile: true, message: 'Service: ai.err.paidUnread|' });
  });

  it('what fails here after the service has charged is said to be paid for; before that, it is said as it is', async () => {
    const failing = (paid: boolean) => { const { s } = service(({ picture: p }) => p); s.outpaint = async c => { if (paid) c.charged(40); throw new RangeError('Array buffer allocation failed'); }; return s; };
    await expect(cloudOutpaint(failing(true), calling(), picture(40, 30), { ...NONE, left: 8 })).rejects.toMatchObject({ kind: 'paidFailed', everyFile: false, message: 'Service: ai.err.paidFailed|' });
    await expect(cloudOutpaint(failing(false), calling(), picture(40, 30), { ...NONE, left: 8 })).rejects.toThrow('Array buffer allocation failed');
  });

  it('cancelled: null at once, whatever the service is doing; its end is still told, its error is not', async () => {
    for (const end of ['done', 'failed']) {
      const ac = new AbortController(), call = calling(ac.signal), { s } = service(({ picture: p }) => p);
      let finish = () => {};
      s.removeBg = async (c, p) => {
        await new Promise<void>(res => { finish = res; });
        c.charged(18);
        if (end === 'failed') throw new Error('too late to be said');
        return s.outpaint(c, p, NONE, '');
      };
      const work = cloudRemoveBg(s, call, picture(40, 30));
      await Promise.resolve();
      ac.abort();
      expect(await work).toBeNull();
      expect(call.spent).toEqual([]);
      finish();
      await new Promise(r => setTimeout(r, 0));
      expect(call.spent).toEqual([18]);
    }
  });

  it('cancelled before it began: the service is not asked', async () => {
    const { s, given } = service(({ picture: p }) => p);
    expect(await cloudUpscale(s, calling(AbortSignal.abort()), picture(40, 30), 2)).toBeNull();
    expect(given).toHaveLength(0);
  });
});

describe('the list of services', () => {
  it('they are offered in the order they are listed in', () => {
    const listed = /CLOUD = \{ (.*) \}/.exec(readFileSync('src/ai/cloudlist.ts', 'utf8'))![1].split(', ');
    expect(cloudOffered()).toEqual(listed.filter(id => CLOUD[id as CloudId].web));
  });

  it('those that do not work in a browser are offered in the desktop app only', () => {
    const ids = Object.keys(CLOUD) as CloudId[], one = CLOUD[ids[0]] as { web: boolean }, was = one.web;
    try {
      one.web = false;
      for (const list of [cloudOffered(), offered(), upscaleEngines(), subjectEngines()]) for (const id of [ids[0], 'topaz']) expect(list).not.toContain(id);
      expect(desktopOnly()).toEqual([ids[0], 'topaz']);
      (window as any).__TAURI_INTERNALS__ = {};
      expect(cloudOffered()).toEqual(ids);
      expect([offered(), desktopOnly()]).toEqual([[...ids, 'topaz'], []]);
      expect([upscaleEngines(), subjectEngines()]).toEqual([['local', 'localPhoto', ...ids, 'topaz'], ['local', 'localFast', ...ids]]);
    } finally { one.web = was; delete (window as any).__TAURI_INTERNALS__; }
  });

  it.each(Object.entries(CLOUD))('%s has a name, a page to make a key on and a whole price for everything', (_id, s) => {
    expect(s.name).toBeTruthy();
    expect(s.keyPage).toMatch(/^https:\/\//);
    for (const op of ['removeBg', 'outpaint', 'inpaint', 'upscale'] as const) {
      const p = cloudPrice(s, op, 1000, 700, 2);
      expect(Number.isInteger(p) && p > 0, op).toBe(true);
    }
  });
});
