// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { newRasterLayer } from '../../src/core/layer';
import { compositeDocument, emptyPool, scratchPixels, poolPixels, setPoolLimits } from '../../src/core/render';

beforeAll(() => installFakeCanvas());
afterEach(() => setPoolLimits());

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

/** A w × h picture of one layer with a mask, as one is painted on. */
function masked(w: number, h: number): Doc {
  const d = Doc.blank('Test', w, h, '#ffffff');
  const l = newRasterLayer('Masked', w, h, 0, 0);
  l.content.ctx.fillStyle = '#ff8000';
  l.content.ctx.fillRect(0, 0, w, h);
  l.addMask(w, h, 255);
  d.add(l);
  return d;
}

/** Every canvas made for the drawings (see draw). */
const madeCanvases: HTMLCanvasElement[] = [];
/** How many pixels the canvases made for the drawings still hold (those let go hold none). */
const heldPixels = () => madeCanvases.reduce((n, c) => n + c.width * c.height, 0);

/** The picture composited whole, as for the saved file; how many canvases were made for it. */
function draw(d: Doc): number {
  const out = document.createElement('canvas');
  out.width = d.width; out.height = d.height;
  const make = document.createElement.bind(document);
  let made = 0;
  document.createElement = ((tag: string, o?: ElementCreationOptions) => {
    const e = make(tag, o);
    if (tag === 'canvas') { made++; madeCanvases.push(e as HTMLCanvasElement); }
    return e;
  }) as typeof document.createElement;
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
  }, 120_000);

  it('of a picture larger than the pool keeps at least is kept for its next drawing, the pool holding enough for one', () => {
    // (the least the pool keeps lowered to 0.1 megapixels, scratch canvases kept up to 0.1: a picture of 0.6 shows
    // what one of 6000 × 6000 does with the usual ones)
    emptyPool();
    setPoolLimits({ pool: 100_000, scratch: 100_000 });
    madeCanvases.length = 0;
    const { d } = picture(800, 750);
    draw(d);
    expect(poolPixels()).toBeGreaterThan(0);
    expect(poolPixels()).toBeLessThanOrEqual(3 * 800 * 750);
    // (the others made for the drawing let go, their memory given back)
    expect(heldPixels(), 'pixels the canvases made still hold').toBe(poolPixels() + scratchPixels());
    // a masked layer, as painted on: its temporary canvas is taken from the pool, none made
    const m = masked(800, 750);
    draw(m);
    expect(draw(m), 'canvases made for the second drawing').toBe(0);
  }, 120_000);

  it('of a large picture is let go once a smaller picture is drawn, its memory given back', () => {
    emptyPool();
    setPoolLimits({ pool: 100_000, scratch: 100_000 });
    madeCanvases.length = 0;
    draw(picture(800, 750).d);
    expect(poolPixels()).toBeGreaterThanOrEqual(800 * 750);
    draw(picture(200, 150).d);
    expect(poolPixels(), 'pool pixels').toBeLessThanOrEqual(100_000);
    expect(heldPixels(), 'pixels the canvases made still hold').toBe(poolPixels() + scratchPixels());
    expect(madeCanvases.filter(c => c.width === 800).length, 'canvases of the large picture left').toBe(0);
  }, 120_000);
});
