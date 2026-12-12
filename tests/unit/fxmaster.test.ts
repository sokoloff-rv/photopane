// @vitest-environment happy-dom
/**
 * All of a layer's effects turned off together (the eye of the «Effects» row in the Layers panel,
 * LayerEffects.disabled): the layer is drawn, measured and merged as one without effects, each effect keeps its own
 * state and settings, the switch goes with the style (History, copies, Copy Layer Style) and through a PSD (the
 * file's switch for all of a layer's effects), both ways.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { writePsd, readPsd, type Psd } from 'ag-psd';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc, cloneDoc } from '../../src/core/document';
import { Layer, LayerEffects, newRasterLayer, defaultEffect, hasEffects, listedEffects } from '../../src/core/layer';
import { hooks } from '../../src/core/render';
import { duplicateLayers, mergeDown } from '../../src/core/ops';
import { reachOfLayers } from '../../src/core/layerdoc';
import { effectsReach } from '../../src/core/effects';
import { hasStyle, styleOf, applyStyle } from '../../src/core/stylecopy';
import { psdToDoc, docToPsd } from '../../src/io/psd';

// (the file's thumbnail is a scaled drawing the canvas of these tests does not make: written without it)
vi.mock('ag-psd/dist/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('ag-psd')>();
  return { ...real, writePsd: (psd: any, o: any) => real.writePsd(psd, { ...o, generateThumbnail: false }) };
});
vi.mock('../../src/core/text', async importOriginal => ({ ...await importOriginal<typeof import('../../src/core/text')>(), fontAvailable: () => true }));

beforeAll(() => installFakeCanvas());

const GREY = [200, 200, 200, 255], BLUE = [30, 60, 200, 255], GREEN = [0, 255, 0, 255];

/** A stroke and a drop shadow drawn, a color overlay hidden with its own eye. */
function styled(fx: LayerEffects) {
  fx.stroke = [{ ...defaultEffect('stroke'), enabled: true, size: 6, color: { r: 255, g: 0, b: 0 } }];
  fx.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, distance: 9, size: 4 }];
  fx.colorOverlay = [{ ...defaultEffect('colorOverlay'), enabled: false, _hidden: true, color: { r: 0, g: 200, b: 0 } }];
}
/** A 40 × 30 document: a grey background, a blue 20 × 15 layer at (5, 5) with the style above. */
function doc() {
  const d = new Doc('Test', 40, 30);
  const bg = newRasterLayer('Background', 40, 30);
  bg.content.ctx.fillStyle = '#c8c8c8'; bg.content.ctx.fillRect(0, 0, 40, 30);
  d.add(bg);
  const l = newRasterLayer('Blue', 20, 15, 5, 5);
  l.content.ctx.fillStyle = '#1e3cc8'; l.content.ctx.fillRect(0, 0, 20, 15);
  d.add(l, bg);
  styled(l.effects);
  d.history.push('open');
  return { d, l };
}

describe('effects all turned off together', () => {
  // effects drawn as a green frame round the picture (the real ones need a browser's canvas): whether they are drawn
  const drawn = vi.fn();
  beforeAll(() => {
    hooks.compose = (l, t, g, W, H) => {
      drawn(l.name);
      g.fillStyle = '#0f0'; g.fillRect(0, 0, W, H);
      g.drawImage(t.canvas, 0, 0);
    };
    hooks.reach = () => 25;
  });
  afterEach(() => drawn.mockClear());

  it('are listed and make a style, but are not drawn; each keeps its own state', () => {
    const { l } = doc();
    expect([hasEffects(l.effects), listedEffects(l.effects), hasStyle(l)]).toEqual([true, true, true]);
    l.effects.disabled = true;
    expect([hasEffects(l.effects), listedEffects(l.effects), hasStyle(l)]).toEqual([false, true, true]);
    expect(l.effects.stroke[0].enabled).toBe(true);
    expect(l.effects.colorOverlay[0]).toMatchObject({ enabled: false, _hidden: true });
  });

  it('the picture is as with no effects, the layer reaches no further than its pixels; on again, the effects are drawn', () => {
    const { d, l } = doc();
    expect(pixelOf(d.composite(), 1, 1)).toEqual(GREEN);
    expect(drawn).toHaveBeenCalledWith('Blue');
    expect(reachOfLayers([l])).toBe(effectsReach(l.effects));
    expect(reachOfLayers([l])).toBeGreaterThan(10);
    l.effects.disabled = true; l.touch(); d.invalidate(); drawn.mockClear();
    expect(pixelOf(d.composite(), 1, 1)).toEqual(GREY);
    expect(pixelOf(d.composite(), 10, 10)).toEqual(BLUE);
    expect(drawn).not.toHaveBeenCalled();
    expect(reachOfLayers([l])).toBe(0);
    delete l.effects.disabled; l.touch(); d.invalidate();
    expect(pixelOf(d.composite(), 1, 1)).toEqual(GREEN);
  });

  it('a layer merged down is merged without its effects', () => {
    const { d, l } = doc();
    l.effects.disabled = true;
    const res = mergeDown(d, l)!;
    expect(drawn).not.toHaveBeenCalled();
    expect(pixelOf(res.canvas, 1, 1)).toEqual(GREY);
    expect(pixelOf(res.canvas, 10, 10)).toEqual(BLUE);
    expect(listedEffects(res.effects)).toBe(false);
    expect(res.effects.disabled).toBeUndefined();
  });

  it('go with History, a duplicated layer, a copy of the document and Copy Layer Style', () => {
    const { d, l } = doc();
    l.effects.disabled = true; l.touch(); d.history.push('off');
    const own = JSON.parse(JSON.stringify(l.effects));
    delete l.effects.disabled; l.touch(); d.history.push('on');
    d.history.undo();
    expect(d.layers[1].effects).toEqual(own);
    d.history.undo();
    expect(d.layers[1].effects.disabled).toBeUndefined();
    d.history.redo();
    const back = d.layers[1];
    expect(back.effects.disabled).toBe(true);

    const [[, copy]] = duplicateLayers(d, [back]);
    expect(copy.effects).toEqual(own);
    expect(cloneDoc(d, 'Copy').layers[1].effects).toEqual(own);

    const style = styleOf(back);
    expect(style.effects.disabled).toBe(true);
    const other = newRasterLayer('Other', 10, 10);
    expect(applyStyle(other, style)).toBe(true);
    expect(other.effects).toEqual(own);
    expect(hasEffects(other.effects)).toBe(false);
    // (the same effects turned on are another style)
    const on = newRasterLayer('On', 10, 10);
    styled(on.effects);
    expect(applyStyle(on, style)).toBe(true);
    expect(on.effects.disabled).toBe(true);
  });
});

describe('effects all turned off together in a PSD', () => {
  const buf = (b: Uint8Array) => b.slice().buffer as ArrayBuffer;
  const read = (b: Uint8Array) => readPsd(b, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  const px = (value: number) => ({ units: 'Pixels' as const, value });
  /** A PSD as another program writes it: a layer with a stroke on and a drop shadow hidden, `extra` in its effects. */
  function file(extra: Record<string, unknown>, layers = 1) {
    const flat = (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(200) });
    const psd: Psd = {
      width: 40, height: 30, imageData: flat(40, 30),
      children: [
        { name: 'Background', left: 0, top: 0, right: 40, bottom: 30, imageData: flat(40, 30) },
        ...Array.from({ length: layers }, (_, i) => ({
          name: 'L' + i, left: 5, top: 5, right: 25, bottom: 20, imageData: flat(20, 15),
          effects: {
            scale: 1,
            stroke: [{ enabled: true, present: true, size: px(4), position: 'outside' as const, fillType: 'color' as const, blendMode: 'normal' as const, opacity: 1, color: { r: 250, g: 10, b: 10 } }],
            dropShadow: [{
              enabled: false, present: true, size: px(7), distance: px(11), choke: px(0), angle: 45, color: { r: 0, g: 0, b: 0 },
              blendMode: 'multiply' as const, opacity: 0.6, useGlobalLight: false, antialiased: false, layerConceals: true,
            }],
            ...extra,
          },
        })),
      ],
    };
    return new Uint8Array(writePsd(psd, { generateThumbnail: false }));
  }

  it('read from a file are kept turned off, with no loss noted; each effect has its state and settings from the file', () => {
    const f = file({ disabled: true });
    expect(read(f).children![1].effects!.disabled).toBe(true);
    const d = psdToDoc(buf(f), 'x');
    expect(d.psdLosses).toEqual([]);
    const fx = d.layers[1].effects;
    expect(fx.disabled).toBe(true);
    expect(hasEffects(fx)).toBe(false);
    expect(fx.stroke[0]).toMatchObject({ enabled: true, size: 4, color: { r: 250, g: 10, b: 10 } });
    expect(fx.dropShadow[0]).toMatchObject({ enabled: false, _hidden: true, size: 7, distance: 11, angle: 45, opacity: 0.6 });
    // (turned on, they are drawn as the file has them)
    delete fx.disabled;
    expect(hasEffects(fx)).toBe(true);
  });

  it('what is not kept for another reason is still noted as lost', () => {
    const d = psdToDoc(buf(file({ disabled: true, patternOverlay: { enabled: true, present: true, opacity: 1, blendMode: 'normal', scale: 1, pattern: { name: 'P', id: 'x' } } })), 'x');
    expect(d.psdLosses).toEqual(['fx']);
    expect(d.layers[1].effects.disabled).toBe(true);
  });

  it('a scale of all of a layer\'s effects other than 100 % is noted as lost, with the switch on or off', () => {
    for (const disabled of [true, false]) {
      const d = psdToDoc(buf(file({ disabled, scale: 2 })), 'x');
      expect(d.psdLosses).toEqual(['fx']);
      expect(!!d.layers[1].effects.disabled).toBe(disabled);
      expect(psdToDoc(buf(file({ disabled, scale: 1 })), 'x').psdLosses).toEqual([]);
    }
    // (a style with no effect in use loses nothing by its scale)
    expect(psdToDoc(buf(file({ disabled: true, scale: 2, stroke: [], dropShadow: [] })), 'x').psdLosses).toEqual([]);
  });

  it('a file with all of a layer\'s effects on, or with the switch off and no effect in use, reads none turned off', () => {
    expect(psdToDoc(buf(file({})), 'x').layers[1].effects.disabled).toBeUndefined();
    const none = psdToDoc(buf(file({ disabled: true, stroke: [], dropShadow: [] })), 'x');
    expect(none.layers[1].effects.disabled).toBeUndefined();
    expect(listedEffects(none.layers[1].effects)).toBe(false);
  });

  it('are written turned off and read back so, each effect with its own state and settings; turned on, the file has them on', () => {
    const { d, l } = doc();
    l.effects.disabled = true;
    // (several of a kind are written in another block of the file: both are kept)
    l.effects.stroke.push({ ...defaultEffect('stroke'), enabled: true, size: 2, color: { r: 0, g: 0, b: 255 } });
    const own = JSON.parse(JSON.stringify(l.effects));
    const bytes = new Uint8Array(docToPsd(d));
    expect(read(bytes).children![1].effects!.disabled).toBe(true);
    const back = psdToDoc(buf(bytes), 'x');
    expect(back.psdLosses).toEqual([]);
    const fx = back.layers[1].effects;
    expect(fx.disabled).toBe(true);
    expect(fx.stroke.map(s => [s.enabled, s.size, s.color])).toEqual(own.stroke.map((s: any) => [s.enabled, s.size, s.color]));
    expect(fx.dropShadow[0]).toMatchObject({ enabled: true, distance: 9, size: 4 });
    expect(fx.colorOverlay[0]).toMatchObject({ enabled: false, _hidden: true, color: { r: 0, g: 200, b: 0 } });
    // one kind alone is written in the block for one of each kind
    const one = doc();
    one.l.effects.disabled = true;
    const single = psdToDoc(buf(new Uint8Array(docToPsd(one.d))), 'x').layers[1].effects;
    expect(single.disabled).toBe(true);
    expect(single.stroke[0]).toMatchObject({ enabled: true, size: 6 });

    delete l.effects.disabled;
    const on = new Uint8Array(docToPsd(d));
    expect(read(on).children![1].effects!.disabled).toBeUndefined();
    expect(psdToDoc(buf(on), 'x').layers[1].effects.disabled).toBeUndefined();
  });

  it('a group\'s effects turned off are written and read back so too', () => {
    const { d } = doc();
    const g = new Layer('group', 'G');
    d.add(g);
    g.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true, size: 3 }];
    g.effects.disabled = true;
    const back = psdToDoc(buf(new Uint8Array(docToPsd(d))), 'x').layers.find(x => x.name === 'G')!;
    expect(back.effects.disabled).toBe(true);
    expect(back.effects.stroke[0]).toMatchObject({ enabled: true, size: 3 });
  });
});
