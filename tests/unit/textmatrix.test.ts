// @vitest-environment happy-dom
/**
 * Type turned, scaled and stretched: what of its matrix is the type size, and what is read of it from a PSD and written
 * to one, through the real bytes. The files are synthetic (written by ag-psd).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { psdToDoc, docToPsd } from '../../src/io/psd';
import { layoutText, sizeInMatrix, textQuad, transformText } from '../../src/core/text';
import { Layer, defaultText, type TextData } from '../../src/core/layer';
import { writePsd, type LayerTextData } from 'ag-psd';

// (the file's thumbnail is a scaled drawing the canvas of these tests does not make: written without it)
vi.mock('../../src/core/text', async importOriginal => ({ ...await importOriginal<typeof import('../../src/core/text')>(), fontAvailable: () => true }));
vi.mock('ag-psd/dist/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('ag-psd')>();
  return { ...real, writePsd: (psd: any, o: any) => real.writePsd(psd, { ...o, generateThumbnail: false }) };
});

/** The in-memory canvas with letters measured by their size alone (0.6 of it wide, 0.9 above the line, 0.2 below); nothing is drawn. */
beforeAll(() => {
  installFakeCanvas();
  const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d'));
  const size = (g: { font?: string }) => parseFloat(/([\d.]+)px/.exec(g.font ?? '')?.[1] ?? '10');
  proto.measureText = function (s: string) {
    const z = size(this);
    return { width: s.length * z * 0.6, fontBoundingBoxAscent: z * 0.9, fontBoundingBoxDescent: z * 0.2, actualBoundingBoxAscent: z * 0.7, actualBoundingBoxDescent: 0 };
  };
  for (const f of ['setTransform', 'fillText', 'beginPath', 'rect', 'clip']) proto[f] = () => {};
});

type M = [number, number, number, number];
/** Turned by `deg`, then made `x` times as wide and `y` times as high along its own axes. */
const turned = (deg: number, x: number, y: number): M => {
  const r = deg * Math.PI / 180;
  return [Math.cos(r) * x, Math.sin(r) * x, -Math.sin(r) * y, Math.cos(r) * y];
};
const near = (a: readonly number[], b: readonly number[], digits = 3) => { expect(a.length).toBe(b.length); a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits)); };

describe('how much of a text matrix is the type size', () => {
  it('is the height it gives the letters, whatever the turn and the stretch along the line', () => {
    expect(sizeInMatrix([0.5, 0, 0, 0.5], 100)).toBeCloseTo(0.5, 9);
    expect(sizeInMatrix(turned(-10, 0.278, 0.302), 540)).toBeCloseTo(0.302, 9);
    expect(sizeInMatrix(turned(35, 3, 2), 20)).toBeCloseTo(2, 9);
    // slanted: the height is measured across the baseline
    expect(sizeInMatrix([1, 0, 0.7, 1.5], 20)).toBeCloseTo(1.5, 9);
  });

  it('is nothing for type only turned, mirrored or stretched along the line', () => {
    for (const m of [[1, 0, 0, 1], turned(30, 1, 1), [-1, 0, 0, 1], [1, 0, 0, -1], [2.5, 0, 0, 1], turned(80, 0.4, 1)] as M[]) expect(sizeInMatrix(m, 40)).toBe(1);
  });

  it('is left in the matrix where the type would come out smaller than a pixel, or has no height at all', () => {
    expect(sizeInMatrix([1, 0, 0, 0.01], 40)).toBe(1);
    expect(sizeInMatrix([1, 0, 0, 0], 40)).toBe(1);
    expect(sizeInMatrix([0, 0, 0, 0], 40)).toBe(1);
  });
});

describe('a type layer transformed', () => {
  const type = (over: Partial<TextData> = {}) => {
    const l = new Layer('text', 'T');
    l.text = { ...defaultText(), text: 'WORDS', size: 540, ax: 300, ay: 200, ...over };
    return l;
  };
  /** The matrix that takes the letters, one pixel large, to where they are: the same however it is split between the size and the matrix. */
  const whole = (t: TextData) => (t.tf?.m ?? [1, 0, 0, 1]).map(v => v * t.size);
  const about = (m: M) => new DOMMatrix([...m, 0, 0]);

  it('turned and squeezed unevenly, has the size its letters have now, and only the turn and the stretch left', () => {
    const l = type(), m = turned(-10, 0.278, 0.302);
    transformText(l, about(m));
    expect(l.text!.size).toBeCloseTo(540 * 0.302, 2);
    near(l.text!.tf!.m, turned(-10, 0.278 / 0.302, 1));
    near(whole(l.text!), m.map(v => v * 540), 1);
  });

  it('that is stretched already, follows a scale after it with its size', () => {
    const l = type({ size: 100, tf: { m: [1.5, 0, 0, 1], dx: 0, dy: 0 } });
    transformText(l, about([0.5, 0, 0, 0.5]));
    expect(l.text!.size).toBeCloseTo(50, 3);
    near(l.text!.tf!.m, [1.5, 0, 0, 1]);
    transformText(l, about(turned(20, 1, 1)));
    expect(l.text!.size).toBeCloseTo(50, 3);
  });

  it('scaled evenly or only made wider, is as before: all of it in the size, or none', () => {
    const even = type({ size: 60 }), wide = type({ size: 60 });
    transformText(even, about([2, 0, 0, 2]));
    expect([even.text!.size, even.text!.tf]).toEqual([120, null]);
    transformText(wide, about([2, 0, 0, 1]));
    expect(wide.text!.size).toBe(60);
    near(wide.text!.tf!.m, [2, 0, 0, 1]);
  });

  it('takes each size in it and the paragraph box along', () => {
    const run = { font: 'Arial', bold: false, italic: false, underline: false, color: { r: 0, g: 0, b: 0 }, leading: 1.2, tracking: 0, vScale: 1, weight: 400 };
    const l = type({ size: 40, text: 'ab', box: { w: 200, h: 100 }, runs: [{ len: 1, s: { ...run, size: 40 } }, { len: 1, s: { ...run, size: 80 } }] });
    transformText(l, about([1.5, 0, 0, 0.5]));
    expect(l.text!.runs!.map(r => r.s.size)).toEqual([20, 40]);
    near([l.text!.box!.w, l.text!.box!.h], [100, 50]);
    // (the box is as wide and as high in the picture as it was made: 300 × 50)
    const q = textQuad(l.text!);
    near([q[1].x - q[0].x, q[3].y - q[0].y], [300, 50], 2);
  });
});

describe('type in a PSD', () => {
  const buf = (b: Uint8Array) => b.slice().buffer as ArrayBuffer;
  const px = (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }) as ImageData;
  const file = (text: Partial<LayerTextData>) => new Uint8Array(writePsd({
    width: 400, height: 300, imageData: px(400, 300),
    children: [
      { name: 'Back', left: 0, top: 0, right: 400, bottom: 300, imageData: px(400, 300) },
      // (the layer's pixels take more room than the text, as PhotoPane writes them)
      { name: 'Words', left: 40, top: 60, right: 340, bottom: 230, imageData: px(300, 170), text: { text: 'WORDS', style: { font: { name: 'ArialMT' }, fontSize: 200 }, ...text } },
    ],
  }, { generateThumbnail: false }));
  const words = (b: Uint8Array) => psdToDoc(buf(b), 'x').layers.find(l => l.kind === 'text')!;
  const m = turned(-10, 0.36, 0.4);

  it('without its own bounds has the frame it gets when it is edited, not the rectangle of its pixels turned once more', () => {
    const t = words(file({ transform: [...m, 100, 180] })).text!;
    expect(t.psdPixels).toBe(true);
    expect(textQuad(t)).toEqual(textQuad({ ...t, psdPixels: false }));
    expect(layoutText(t).frame).not.toMatchObject({ x: 40, y: 60 });
  });

  it('with its own bounds has the frame they give, turned with the text', () => {
    const at = (value: number) => ({ value, units: 'Points' as const });
    const t = words(file({ transform: [...m, 100, 180], bounds: { left: at(0), top: at(-150), right: at(600), bottom: at(30) } })).text!;
    const to = (x: number, y: number) => ({ x: 100 + m[0] * x + m[2] * y, y: 180 + m[1] * x + m[3] * y });
    const want = [to(0, -150), to(600, -150), to(600, 30), to(0, 30)];
    textQuad(t).forEach((p, i) => near([p.x, p.y], [want[i].x, want[i].y], 2));
  });

  it('turned and squeezed, is read with the size its letters have, and comes back the same from the file it is saved to', () => {
    const d = psdToDoc(buf(file({ transform: [...m, 100, 180] })), 'x'), t = d.layers.find(l => l.kind === 'text')!.text!;
    expect(t.size).toBeCloseTo(80, 6);
    near(t.tf!.m, turned(-10, 0.9, 1), 6);
    const again = words(new Uint8Array(docToPsd(d))).text!;
    expect(again.size).toBeCloseTo(t.size, 3);
    near(again.tf!.m, t.tf!.m, 4);
    textQuad(again).forEach((p, i) => near([p.x, p.y], [textQuad(t)[i].x, textQuad(t)[i].y], 1));
  });

  // (its two scales are the same, minus one: it was read as type not turned at all, larger or smaller, and was not found where it is)
  it('upside down, a line or a paragraph, is read as turned, by its own size, and its frame is where its letters are', () => {
    const h: M = [-0.5, 0, 0, -0.5], to = (x: number, y: number) => ({ x: 300 + h[0] * x, y: 100 + h[3] * y });
    const line = psdToDoc(buf(file({ transform: [...h, 300, 100] })), 'x'), t = line.layers.find(l => l.kind === 'text')!.text!;
    expect(t.size).toBeCloseTo(100, 6);
    near(t.tf!.m, [-1, 0, 0, -1], 6);
    // (the line begins at 300 and goes to the left, its letters hang down from 100)
    const f = textQuad(t), xs = f.map(p => p.x), ys = f.map(p => p.y);
    near([Math.max(...xs), Math.min(...xs)], [300, 300 - 5 * 100 * 0.6], 1);
    expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeGreaterThan(100);
    const again = words(new Uint8Array(docToPsd(line))).text!;
    near(again.tf!.m, [-1, 0, 0, -1], 4);
    textQuad(again).forEach((p, i) => near([p.x, p.y], [f[i].x, f[i].y], 1));
    const box = words(file({ transform: [...h, 300, 100], shapeType: 'box', boxBounds: [10, 20, 410, 220] })).text!;
    expect([box.box!.w, box.box!.h]).toEqual([200, 100]);
    textQuad(box).forEach((p, i) => { const w = [to(10, 20), to(410, 20), to(410, 220), to(10, 220)][i]; near([p.x, p.y], [w.x, w.y], 2); });
  });

  it('a paragraph turned and squeezed keeps its box in its place', () => {
    const t = words(file({ transform: [...m, 100, 180], shapeType: 'box', boxBounds: [10, 20, 510, 220] })).text!;
    const to = (x: number, y: number) => ({ x: 100 + m[0] * x + m[2] * y, y: 180 + m[1] * x + m[3] * y });
    const want = [to(10, 20), to(510, 20), to(510, 220), to(10, 220)];
    textQuad(t).forEach((p, i) => near([p.x, p.y], [want[i].x, want[i].y], 2));
  });
});
