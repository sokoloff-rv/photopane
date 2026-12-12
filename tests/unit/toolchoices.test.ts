// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createTools } from '../../src/tools/index';
import { readSettingsFile, TOOL_CHOICES, type ImportContext, type SettingsFile } from '../../src/io/settingsfile';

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
