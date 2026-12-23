// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { defaultEffect, Layer, newRasterLayer, type StrokeFx } from '../../src/core/layer';
import { emptyPool } from '../../src/core/render';

/** Pixels cleared so far: what a drawing takes temporary canvases for. */
let cleared = 0;
beforeAll(() => {
  installFakeCanvas();
  const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d')!), clear = proto.clearRect;
  proto.clearRect = function (this: unknown, x: number, y: number, w: number, h: number) { cleared += w * h; return clear.call(this, x, y, w, h); };
});
afterEach(() => emptyPool());

const W = 700, H = 560, STEP = 256;
/** A picture of two clipping masks, a green layer clipped to a white one each, and an empty layer to paint on. */
function picture(change: (base: Layer, top: Layer) => void = () => {}) {
  const d = new Doc('Test', W, H), put = (l: Layer) => { d.root.children.push(l); l.parent = d.root; return l; };
  const box = (x: number, y: number, w: number, h: number, color: string) => { const l = newRasterLayer('Box', w, h, x, y), g = l.content.ctx; g.fillStyle = color; g.fillRect(0, 0, w, h); return l; };
  for (const x of [20, 360]) {
    const base = put(box(x, 20, 300, 400, '#ffffff')), top = put(box(x - 10, 120, 320, 200, '#00c000'));
    top.clipped = true;
    change(base, top);
  }
  const paint = put(newRasterLayer('Paint', W, H));
  d.composite();
  return { d, paint, dab: (x: number, y: number) => {
    paint.content.ctx.fillStyle = '#ff0000'; paint.content.ctx.fillRect(x, y, 20, 20); paint.touch();
    d.invalidateRect({ x, y, w: 20, h: 20 });
    cleared = 0; d.composite();
    return cleared;
  } };
}

describe('a brush in a picture with clipping masks', () => {
  // (each took some canvases of the picture's size, cleared whole: 392 000 pixels one)
  it('puts them together on canvases of the changed part, not of the picture', () => {
    const { d, dab } = picture();
    expect(dab(110, 200)).toBeLessThanOrEqual(2 * 2 * STEP * STEP + 400);
    const at = (x: number, y: number) => pixelOf(d.composite(), x, y);
    expect([at(115, 205), at(105, 205), at(25, 25), at(12, 205)]).toEqual([[255, 0, 0, 255], [0, 192, 0, 255], [255, 255, 255, 255], [0, 0, 0, 0]]);
  }, 30_000);

  it('shows a layer clipped changed within the part as it is', () => {
    const { d } = picture(), top = d.root.children[1];
    top.content.ctx.fillStyle = '#0000ff'; top.content.ctx.fillRect(0, 0, 60, 60); top.touch();
    d.invalidateRect({ x: 10, y: 120, w: 60, h: 60 });
    const at = (x: number, y: number) => pixelOf(d.composite(), x, y);
    // (x from 10 on: the base begins at 20)
    expect([at(12, 125), at(25, 125), at(69, 179), at(75, 125), at(25, 115)]).toEqual([[0, 0, 0, 0], [0, 0, 255, 255], [0, 0, 255, 255], [0, 192, 0, 255], [255, 255, 255, 255]]);
  }, 30_000);

  it('puts one with a style in it together whole, as the style is made from all of its layer', () => {
    const { dab } = picture((base) => { base.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true } as StrokeFx]; });
    expect(dab(110, 200)).toBeGreaterThan(2 * W * H);
  }, 30_000);

  it('takes no more for one with masks', () => {
    const { dab } = picture((base, top) => { top.addMask(W, H, 255); base.addMask(W, H, 255); });
    expect(dab(110, 200)).toBeLessThanOrEqual(2 * 5 * STEP * STEP + 400);
  }, 30_000);
});
