// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createTools } from '../../src/tools/index';
import { readSettingsFile, TOOL_CHOICES, TOOL_RANGES, type ImportContext, type SettingsFile } from '../../src/io/settingsfile';
import { MAX_BRUSH_SIZE } from '../../src/ui/sizecurve';

/**
 * Settings import: a tool option that takes one of a few values (a shape's kind, where it is drawn, a selection's
 * mode…) is taken from a settings file only when it is one of them. A hand-edited `"kind": "star"` made the Shape tool
 * draw nothing.
 */

const tools = createTools();
const ctx: ImportContext = {
  toolDefaults: Object.fromEntries(tools.map(tl => [tl.id, tl.o as Record<string, unknown>])),
  enhanceDefaults: {}, batchDefaults: {},
  themes: ['dark'], textSizes: ['normal'], languages: ['ru', 'en'],
};
const read = (toolsSettings: Record<string, unknown>) => {
  const file: SettingsFile = {
    app: 'PhotoPane', kind: 'settings', version: 1, exported: '2026-12-12T10:00:00.000Z', appVersion: '0.9.2',
    settings: { tools: toolsSettings }, interface: {}, recentColors: [],
  };
  return readSettingsFile(file, ctx).settings.tools as Record<string, Record<string, unknown>>;
};

describe('tool options with a few values in a settings file', () => {
  it('an unknown shape kind or layer target is left out, the rest of the Shape options taken', () => {
    const got = read({ shape: { kind: 'star', layer: 'top', strokeWidth: 4, fill: false } });
    expect(got.shape).toEqual({ strokeWidth: 4, fill: false });
    // (the tool then keeps its default kind and draws)
    const shape = createTools().find(tl => tl.id === 'shape')!;
    shape.loadOptions(got.shape);
    expect(shape.o).toMatchObject({ kind: 'rect', layer: 'current', strokeWidth: 4, fill: false });
  });

  it('known values are taken', () => {
    expect(read({ shape: { kind: 'triangle', layer: 'new' } }).shape).toEqual({ kind: 'triangle', layer: 'new' });
    expect(read({ gradient: { type: 'radial', colors: 'fgtr' } }).gradient).toEqual({ type: 'radial', colors: 'fgtr' });
    expect(read({ lasso: { type: 'magnetic', mode: 'intersect' } }).lasso).toEqual({ type: 'magnetic', mode: 'intersect' });
  });

  it('other tools\' unknown values are left out too', () => {
    const got = read({
      marquee: { shape: 'hexagon', mode: 'xor', feather: 2 }, lasso: { type: 'magic' }, wand: { mode: 'or' },
      gradient: { type: 'conic', colors: 'rainbow' }, text: { align: 'justify', size: 30 },
      dodge: { range: 'all' }, burn: { range: 'deep' }, replace: { sampling: 'never' },
      crop: { fill: 'smart', customKind: 'inch', customW: 4 },
    });
    expect(got).toEqual({
      marquee: { feather: 2 }, lasso: {}, wand: {}, gradient: {}, text: { size: 30 },
      dodge: {}, burn: {}, replace: {}, crop: { customW: 4 },
    });
  });

  it('each list is of a tool\'s option, and the tool\'s default is one of its values', () => {
    for (const [id, opts] of Object.entries(TOOL_CHOICES)) {
      const tl = tools.find(x => x.id === id);
      expect(tl, id).toBeDefined();
      for (const [k, vs] of Object.entries(opts)) {
        expect(tl!.o, `${id}.${k}`).toHaveProperty(k);
        expect(vs, `${id}.${k}`).toContain(tl!.o[k]);
      }
    }
  });
});

/**
 * Settings import: a tool option that is a number is taken only within the range its options bar takes. A hand-made
 * crop of -3 : 2 cut the picture to a transparent strip 1 px high; a brush of 1000000 px filled the layer at one click.
 */
describe('tool options that are numbers in a settings file', () => {
  it('a crop size of nothing or less is left out, the tool keeping its default', () => {
    expect(read({ crop: { ratio: 'custom', customKind: 'ratio', customW: -3, customH: 2 } }).crop)
      .toEqual({ ratio: 'custom', customKind: 'ratio', customH: 2 });
    expect(read({ crop: { customW: 0, customH: 0 } }).crop).toEqual({});
    // (a size in pixels with one side out of range is left out whole, unit too: the tool keeps its 3 : 2)
    expect(read({ crop: { customKind: 'px', customW: 100000, customH: 30000 } }).crop).toEqual({});
    const crop = createTools().find(tl => tl.id === 'crop')!;
    crop.loadOptions(read({ crop: { ratio: 'custom', customW: -3, customH: 2 } }).crop);
    expect(crop.o).toMatchObject({ ratio: 'custom', customW: 3, customH: 2 });
  });

  it('a crop size in pixels that is not a whole number is left out with its unit, the tool keeping its 3 : 2', () => {
    // (640.5 × 0.5 px gave the picture a fractional size that could not be saved as PSD until Undo)
    expect(read({ crop: { ratio: 'custom', customKind: 'px', customW: 640.5, customH: 0.5 } }).crop).toEqual({ ratio: 'custom' });
    expect(read({ crop: { customKind: 'px', customW: 640, customH: 0.4 } }).crop).toEqual({});
    expect(read({ crop: { customKind: 'px', customW: 0.5 } }).crop).toEqual({});
    const crop = createTools().find(tl => tl.id === 'crop')!;
    crop.loadOptions(read({ crop: { ratio: 'custom', customKind: 'px', customW: 640.5, customH: 0.5 } }).crop);
    expect(crop.o).toMatchObject({ ratio: 'custom', customKind: 'ratio', customW: 3, customH: 2 });
    // whole sizes are taken, and a ratio's numbers may have decimals
    expect(read({ crop: { customKind: 'px', customW: 640, customH: 1 } }).crop).toEqual({ customKind: 'px', customW: 640, customH: 1 });
    expect(read({ crop: { customKind: 'ratio', customW: 2.39, customH: 1 } }).crop).toEqual({ customKind: 'ratio', customW: 2.39, customH: 1 });
  });

  it('sizes, percentages and the text\'s numbers out of range are left out', () => {
    const got = read({
      brush: { size: 1e6, hardness: 101, opacity: 0, flow: 50 }, eraser: { size: 0 }, stamp: { flow: -1 },
      heal: { size: MAX_BRUSH_SIZE + 1 }, blur: { strength: 1000 }, dodge: { strength: 0 },
      replace: { tolerance: 500 }, marquee: { feather: 1e6 }, lasso: { feather: -2 }, wand: { tolerance: 256 },
      bucket: { opacity: 200 }, gradient: { opacity: -5 }, eyedropper: { sample: 101 },
      text: { size: 1e7, leading: 100, tracking: -5000, weight: 1000 }, shape: { strokeWidth: 1e5, radius: -1 },
    });
    expect(got).toEqual({
      brush: { flow: 50 }, eraser: {}, stamp: {}, heal: {}, blur: {}, dodge: {}, replace: {}, marquee: {}, lasso: {},
      wand: {}, bucket: {}, gradient: {}, eyedropper: {}, text: {}, shape: {},
    });
  });

  it('numbers within range, the ends included, are taken', () => {
    const got = read({
      brush: { size: MAX_BRUSH_SIZE, hardness: 0, opacity: 1, flow: 100 }, marquee: { feather: 250 },
      text: { size: 1, leading: 0.5, tracking: 1000, weight: 900 }, shape: { strokeWidth: 0, radius: 2000 },
      crop: { customKind: 'px', customW: 30000, customH: 1 },
    });
    expect(got).toEqual({
      brush: { size: MAX_BRUSH_SIZE, hardness: 0, opacity: 1, flow: 100 }, marquee: { feather: 250 },
      text: { size: 1, leading: 0.5, tracking: 1000, weight: 900 }, shape: { strokeWidth: 0, radius: 2000 },
      crop: { customKind: 'px', customW: 30000, customH: 1 },
    });
  });

  it('each range is of a tool\'s number option, and the tool\'s default is within it', () => {
    for (const [id, opts] of Object.entries(TOOL_RANGES)) {
      const tl = tools.find(x => x.id === id);
      expect(tl, id).toBeDefined();
      for (const [k, [min, max]] of Object.entries(opts)) {
        expect(typeof tl!.o[k], `${id}.${k}`).toBe('number');
        expect(tl!.o[k], `${id}.${k}`).toBeGreaterThanOrEqual(min);
        expect(tl!.o[k], `${id}.${k}`).toBeLessThanOrEqual(max);
      }
    }
  });

  it('every number option of every tool has a range', () => {
    for (const tl of tools) {
      for (const [k, v] of Object.entries(tl.o as Record<string, unknown>)) {
        if (typeof v === 'number') expect(TOOL_RANGES[tl.id], `${tl.id}.${k}`).toHaveProperty(k);
      }
    }
  });
});
