// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ENHANCE_DEFAULTS, ENHANCE_RANGES } from '../../src/core/adjust';
import { readSettingsFile, type ImportContext, type SettingsFile } from '../../src/io/settingsfile';

/**
 * An Adjust preset from a settings file is checked against what the Adjust sliders take (ENHANCE_RANGES, which the
 * window makes its sliders with): exposure −1000 was taken as a number, and Batch Processing, which shows no preview,
 * turned every picture black, over the originals with "Replace originals".
 */

const ctx: ImportContext = {
  toolDefaults: {}, batchDefaults: {},
  enhanceDefaults: ENHANCE_DEFAULTS as unknown as Record<string, unknown>,
  enhanceRanges: ENHANCE_RANGES,
  themes: ['dark'], textSizes: ['normal'], languages: ['ru', 'en'],
};
const read = (adjustPresets: unknown[]) => {
  const file: SettingsFile = {
    app: 'PhotoPane', kind: 'settings', version: 1, exported: '2026-12-12T10:00:00.000Z', appVersion: '0.9.2',
    settings: { adjustPresets }, interface: {}, recentColors: [],
  };
  return readSettingsFile(file, ctx).settings.adjustPresets as { name: string; p: Record<string, number> }[];
};

describe('Adjust presets in a settings file', () => {
  it('every parameter has its slider\'s range, and its default is within it', () => {
    expect(Object.keys(ENHANCE_RANGES).sort()).toEqual(Object.keys(ENHANCE_DEFAULTS).sort());
    for (const [k, [min, max]] of Object.entries(ENHANCE_RANGES)) {
      const d = ENHANCE_DEFAULTS[k as keyof typeof ENHANCE_DEFAULTS];
      expect(min, k).toBeLessThan(max);
      expect(d, k).toBeGreaterThanOrEqual(min);
      expect(d, k).toBeLessThanOrEqual(max);
    }
  });

  it('a value beyond its slider is left out: the preset has the default there, its other values are kept', () => {
    const got = read([
      { name: 'Black', p: { exposure: -1000, contrast: 20 } },
      { name: 'Wild', p: { exposure: 5.01, saturation: 1e9, hue: -181, sharpness: -1, grain: 101, vigMidpoint: -0.5, vigFeather: 100 } },
    ]);
    expect(got.map(x => x.name)).toEqual(['Black', 'Wild']);
    expect(got[0].p).toEqual({ ...ENHANCE_DEFAULTS, contrast: 20 });
    expect(got[1].p).toEqual({ ...ENHANCE_DEFAULTS, vigFeather: 100 });
  });

  it('the ends of every range are taken', () => {
    const low = Object.fromEntries(Object.entries(ENHANCE_RANGES).map(([k, [min]]) => [k, min]));
    const high = Object.fromEntries(Object.entries(ENHANCE_RANGES).map(([k, [, max]]) => [k, max]));
    expect(read([{ name: 'Low', p: low }, { name: 'High', p: high }]).map(x => x.p)).toEqual([low, high]);
  });
});
