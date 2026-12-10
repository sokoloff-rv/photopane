// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { newRasterLayer } from '../../src/core/layer';
import { compositeDocument, emptyPool, scratchPixels } from '../../src/core/render';

beforeAll(() => installFakeCanvas());

/** A w × h picture: a base over all of it and a layer clipped to it in Multiply. */
function picture(w: number, h: number) {
  const d = Doc.blank('Test', w, h, '#ffffff');
  const base = newRasterLayer('Base', w, h, 0, 0);
  base.content.ctx.fillStyle = '#808080';
  base.content.ctx.fillRect(0, 0, w, h);
  d.add(base);
  const top = newRasterLayer('Colour', w, h, 0, 0);
  top.content.ctx.fillStyle = '#ff8000';
  top.content.ctx.fillRect(0, 0, w, h);
  top.clipped = true;
  top.blend = 'multiply';
  d.add(top);
  return { d };
}

/** The picture composited whole, as for the saved file; how many canvases were made for it. */
function draw(d: Doc): number {
  const out = document.createElement('canvas');
  out.width = d.width; out.height = d.height;
  const make = document.createElement.bind(document);
  let made = 0;
  document.createElement = ((tag: string, o?: ElementCreationOptions) => { if (tag === 'canvas') made++; return make(tag, o); }) as typeof document.createElement;
  try { compositeDocument(d, out.getContext('2d')!); } finally { document.createElement = make; }
  return made;
}

describe('the canvas a clipped layer in a blend mode is drawn on', () => {
  it('is kept between drawings of a small picture', () => {
    emptyPool();
    const { d } = picture(400, 300);
    draw(d);
    expect(scratchPixels()).toBeGreaterThanOrEqual(400 * 300);
    expect(draw(d), 'canvases made for the second drawing').toBe(0);
  });

  it('of a large picture is not kept after the drawing, and the next drawing of it makes no new canvas', () => {
    emptyPool();
    const { d } = picture(2100, 2000);
    draw(d);
    expect(scratchPixels(), 'pixels kept after the drawing').toBe(0);
    // (it went to the pool of temporary canvases, which the next drawing takes it from)
    expect(draw(d), 'canvases made for the second drawing').toBe(0);
  }, 30_000);
});
