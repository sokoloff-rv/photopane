// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createTools } from '../../src/tools/index';
import { readSettingsFile, type ImportContext, type SettingsFile } from '../../src/io/settingsfile';

/**
 * The Shape tool has no colours of its own any more (it fills with the foreground colour and strokes with the
 * background colour): the fill and stroke colours earlier versions kept with its options are dropped, from the
 * settings kept in the browser and from a settings file of an earlier version alike.
 */

const shapeOf = () => createTools().find(tl => tl.id === 'shape')!;
const OLD = { kind: 'ellipse', fill: false, fillColor: { r: 10, g: 132, b: 255 }, strokeWidth: 4, strokeColor: { r: 0, g: 0, b: 0 }, radius: 6, layer: 'new' };

describe('the Shape tool\'s colours of earlier versions', () => {
  it('a new Shape tool has no colours among its options', () => {
    const o = shapeOf().o;
    expect(o).not.toHaveProperty('fillColor');
    expect(o).not.toHaveProperty('strokeColor');
    expect(o).toEqual({ kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'current' });
  });

  it('options kept by an earlier version load without their colours, the rest as kept', () => {
    const tl = shapeOf();
    tl.loadOptions(OLD);
    expect(tl.o).toEqual({ kind: 'ellipse', fill: false, strokeWidth: 4, radius: 6, layer: 'new' });
    // (what was given is not changed)
    expect(OLD.fillColor).toEqual({ r: 10, g: 132, b: 255 });
    tl.loadOptions(undefined);
    expect(tl.o.kind).toBe('ellipse');
  });

  it('a settings file of an earlier version is read without them; the Fill and Stroke windows\' colours stay', () => {
    const ctx: ImportContext = {
      toolDefaults: Object.fromEntries(createTools().map(tl => [tl.id, tl.o as Record<string, unknown>])),
      enhanceDefaults: {}, batchDefaults: {},
      themes: ['dark'], textSizes: ['normal'], languages: ['ru', 'en'],
    };
    const file: SettingsFile = {
      app: 'PhotoPane', kind: 'settings', version: 1, exported: '2026-12-01T10:00:00.000Z', appVersion: '0.9.1',
      settings: {
        fg: { r: 1, g: 2, b: 3 }, fillColor: { r: 4, g: 5, b: 6 }, strokeColor: { r: 7, g: 8, b: 9 },
        tools: { shape: OLD },
      },
      interface: {}, recentColors: [],
    };
    const s = readSettingsFile(file, ctx).settings;
    expect(s.tools.shape).toEqual({ kind: 'ellipse', fill: false, strokeWidth: 4, radius: 6, layer: 'new' });
    expect(s).toMatchObject({ fg: { r: 1, g: 2, b: 3 }, fillColor: { r: 4, g: 5, b: 6 }, strokeColor: { r: 7, g: 8, b: 9 } });

    // (a hand-made file with plain values there: read, then dropped by the tool)
    const odd = readSettingsFile({ ...file, settings: { tools: { shape: { fillColor: 'red', strokeColor: '#000', kind: 'line' } } } }, ctx).settings;
    const tl = shapeOf();
    tl.loadOptions(odd.tools.shape);
    expect(tl.o).not.toHaveProperty('fillColor');
    expect(tl.o).not.toHaveProperty('strokeColor');
    expect(tl.o.kind).toBe('line');
  });
});
