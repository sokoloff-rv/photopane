// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  makeSettingsFile, settingsFileText, parseSettingsFile, readSettingsFile, encryptKeys, decryptKeys, secretsOf, dropOldKeys,
  encryptionAvailable, mergeLists, MERGED_LISTS, MERGED_SAME, storeSettings, checkedParams, readAtMost, type ReadableFile,
  MAX_SETTINGS_FILE, settingsFileFits,
  SETTINGS_FILE_VERSION, type ImportContext, type SettingsFile,
} from '../../src/io/settingsfile';
import { APPLY_DEFAULTS, APPLY_RANGES } from '../../src/core/applyimage';

/**
 * Settings → Transfer Settings (io/settingsfile.ts): what the settings file holds and what it never does, the API keys
 * encrypted with a password, and how a file read back is checked.
 */

const RECRAFT = 'rc-RECRAFT-secret-0123456789';
const TOPAZ = 'tpz-TOPAZ-secret-abcdef';
// (fewer PBKDF2 rounds than a real file: the same code, faster)
const FAST = 20_000;

const settingsNow = () => ({
  settings: {
    tool: 'crop', guideSection: 'tools', googleFonts: true,
    overscroll: true, historySteps: 50, checker: 'dark', snap: false,
    fg: { r: 10, g: 20, b: 30 }, bg: { r: 200, g: 210, b: 220 },
    tools: { brush: { size: 42, hardness: 0.5, opacity: 1, flow: 1, pressure: true } },
    adjustPresets: [{ name: 'Warm', p: { exposure: 0.3 } }],
    cropPresets: [{ kind: 'px', w: 1200, h: 800, name: 'Blog' }],
    batch: { format: 'jpeg', quality: 80, long: 1600 },
    ai: { recraftKey: RECRAFT, topazKey: TOPAZ, upscaleEngine: 'topaz', usagePeriod: '7' },
    hiddenTools: ['heal', 'stamp'],
    someLaterSetting: { a: 1 },
  },
  theme: 'light', textSize: 'large', language: 'ru', recentColors: ['#ff0000', '#00ff00'],
});

const ctx: ImportContext = {
  toolDefaults: {
    brush: { size: 20, hardness: 0.8, opacity: 1, flow: 1, pressure: false },
    shape: { kind: 'rect', fill: true, fillColor: { r: 0, g: 0, b: 0 }, strokeWidth: 2 },
  },
  enhanceDefaults: { exposure: 0, contrast: 0, auto: false },
  batchDefaults: { format: 'same', quality: 90, long: 2000, resize: true },
  themes: ['dark', 'grey', 'light'], textSizes: ['normal', 'large', 'xlarge'], languages: ['ru', 'en'],
};

const fileWith = (settings: Record<string, unknown>, extra: Partial<SettingsFile> = {}): SettingsFile => ({
  app: 'PhotoPane', kind: 'settings', version: 1, exported: '2026-12-11T10:00:00.000Z', appVersion: '0.9.2',
  settings, interface: {}, recentColors: [], ...extra,
});

describe('the settings file', () => {
  it('has its marker, version, date and app version, and the settings, theme, text size, language and recent colours', async () => {
    const f = await makeSettingsFile(settingsNow(), { appVersion: '0.9.2', date: new Date('2026-12-11T10:00:00Z') });
    expect(f).toMatchObject({ app: 'PhotoPane', kind: 'settings', version: SETTINGS_FILE_VERSION, exported: '2026-12-11T10:00:00.000Z', appVersion: '0.9.2' });
    expect(f.interface).toEqual({ theme: 'light', textSize: 'large', language: 'ru' });
    expect(f.recentColors).toEqual(['#ff0000', '#00ff00']);
    expect(f.settings).toMatchObject({
      overscroll: true, historySteps: 50, checker: 'dark', snap: false, fg: { r: 10, g: 20, b: 30 },
      tools: { brush: { size: 42 } }, adjustPresets: [{ name: 'Warm' }], cropPresets: [{ kind: 'px', w: 1200, h: 800, name: 'Blog' }],
      batch: { format: 'jpeg' }, ai: { upscaleEngine: 'topaz', usagePeriod: '7' },
      // (whatever else the settings hold comes along: the tools hidden from the toolbar, a later version's settings)
      hiddenTools: ['heal', 'stamp'], someLaterSetting: { a: 1 },
    });
  });

  it('leaves out what belongs to this device: the Google Fonts answer, the tool in hand, the Learn section', async () => {
    const f = await makeSettingsFile(settingsNow(), { appVersion: '0.9.2' });
    expect(f.settings).not.toHaveProperty('googleFonts');
    expect(f.settings).not.toHaveProperty('tool');
    expect(f.settings).not.toHaveProperty('guideSection');
  });

  it('never has an API key in clear text, with or without the password', async () => {
    const now = settingsNow();
    for (const password of [undefined, 'correct horse']) {
      const f = await makeSettingsFile(now, { appVersion: '0.9.2', password, iterations: FAST });
      const text = settingsFileText(f);
      expect(text).not.toContain(RECRAFT);
      expect(text).not.toContain(TOPAZ);
      expect(text).not.toContain('recraftKey');
      expect(text).not.toContain('topazKey');
      expect(!!f.apiKeys).toBe(!!password);
    }
    // (and the app's own settings are not changed by being written)
    expect(now.settings.ai.recraftKey).toBe(RECRAFT);
  });

  it('has no encrypted part when there are no keys, even with a password', async () => {
    const now = settingsNow();
    now.settings.ai = { upscaleEngine: 'local' } as any;
    const f = await makeSettingsFile(now, { appVersion: '0.9.2', password: 'whatever1', iterations: FAST });
    expect(f.apiKeys).toBeUndefined();
  });
});

describe('the size of a file', () => {
  it('what is exported is what is imported: up to 1 MiB, counted in bytes, not letters', () => {
    expect(MAX_SETTINGS_FILE).toBe(1024 * 1024);
    expect(settingsFileFits('x'.repeat(MAX_SETTINGS_FILE))).toBe(true);
    expect(settingsFileFits('x'.repeat(MAX_SETTINGS_FILE + 1))).toBe(false);
    // (a Russian preset name: two bytes a letter in UTF-8)
    expect(settingsFileFits('ж'.repeat(MAX_SETTINGS_FILE / 2))).toBe(true);
    expect(settingsFileFits('ж'.repeat(MAX_SETTINGS_FILE / 2 + 1))).toBe(false);
  });
});

describe('the API keys, encrypted', () => {
  it('open again with the right password', async () => {
    const f = await makeSettingsFile(settingsNow(), { appVersion: '0.9.2', password: 'correct horse', iterations: FAST });
    expect(f.apiKeys).toMatchObject({ cipher: 'AES-GCM', kdf: 'PBKDF2-SHA-256', iterations: FAST });
    // (through the file's text, as they travel)
    const read = parseSettingsFile(settingsFileText(f));
    if (!('file' in read)) throw new Error('not read');
    expect(await decryptKeys(read.file.apiKeys, 'correct horse')).toEqual({ recraftKey: RECRAFT, topazKey: TOPAZ });
  });

  it('a new file asks for 600 000 rounds of PBKDF2, and each encryption has its own salt and IV', async () => {
    const a = await encryptKeys({ recraftKey: RECRAFT }, 'pw-pw-pw-pw');
    const b = await encryptKeys({ recraftKey: RECRAFT }, 'pw-pw-pw-pw', FAST);
    expect(a.iterations).toBe(600_000);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.data).not.toBe(b.data);
  });

  it('a wrong password opens nothing', async () => {
    const block = await encryptKeys({ recraftKey: RECRAFT, topazKey: TOPAZ }, 'correct horse', FAST);
    expect(await decryptKeys(block, 'correct hors')).toBeNull();
    expect(await decryptKeys(block, '')).toBeNull();
  });

  it('a changed or damaged encrypted part opens nothing', async () => {
    const block = await encryptKeys({ recraftKey: RECRAFT }, 'correct horse', FAST);
    const data = Uint8Array.from(atob(block.data), c => c.charCodeAt(0));
    data[3] ^= 1;
    const flipped = btoa(String.fromCharCode(...data));
    expect(await decryptKeys({ ...block, data: flipped }, 'correct horse')).toBeNull();
    const salt = Uint8Array.from(atob(block.salt), c => c.charCodeAt(0)); salt[0] ^= 1;
    expect(await decryptKeys({ ...block, salt: btoa(String.fromCharCode(...salt)) }, 'correct horse')).toBeNull();
    expect(await decryptKeys({ ...block, iterations: block.iterations + 1 }, 'correct horse')).toBeNull();
    for (const bad of [null, 'text', { ...block, data: '%%%' }, { ...block, iv: 'AAAA' }, { ...block, cipher: 'none' }, { ...block, iterations: 1e12 }, { ...block, iterations: 2_000_001 }, { ...block, iterations: 10 }]) {
      expect(await decryptKeys(bad, 'correct horse')).toBeNull();
    }
  });

  it('only the API keys come out of the encrypted part', async () => {
    const block = await encryptKeys({ recraftKey: RECRAFT, other: 'x', topazKey: 5 } as any, 'correct horse', FAST);
    expect(await decryptKeys(block, 'correct horse')).toEqual({ recraftKey: RECRAFT });
  });

  it('a key of a service PhotoPane works with no more never leaves the device in clear text, nor comes from a file', async () => {
    const now = settingsNow();
    Object.assign(now.settings.ai, { stabilityKey: 'sk-of-a-closed-service', laterKey: 'k-of-a-later-one' });
    for (const password of [undefined, 'correct horse']) {
      const f = await makeSettingsFile(now, { appVersion: '0.9.3', password, iterations: FAST }), text = settingsFileText(f);
      for (const no of ['stabilityKey', 'laterKey', 'closed-service', 'later-one']) expect(text).not.toContain(no);
      if (password) expect(await decryptKeys(f.apiKeys, password)).toEqual({ recraftKey: RECRAFT, topazKey: TOPAZ });
    }
    const imp = readSettingsFile(fileWith({ ai: { stabilityKey: 'sk-planted', laterKey: 'x', usagePeriod: '7' } }), ctx);
    expect(imp.settings.ai).toEqual({ usagePeriod: '7' });
  });

  it('such a key is dropped as the settings are loaded; the others stay', () => {
    const s = { ai: { stabilityKey: 'sk-of-a-closed-service', recraftKey: RECRAFT, topazKey: TOPAZ, upscaleEngine: 'stability' } };
    expect(dropOldKeys(s)).toBe(true);
    expect(s.ai).toEqual({ recraftKey: RECRAFT, topazKey: TOPAZ, upscaleEngine: 'stability' });
    expect([dropOldKeys(s), dropOldKeys({}), dropOldKeys({ ai: null })]).toEqual([false, false, false]);
  });

  it('an engine of a service that is gone is not taken from a file', () => {
    const imp = readSettingsFile(fileWith({ ai: { upscaleEngine: 'stability', enhanceEngine: 'bria', subjectEngine: 'stability', outpaintService: 'recraft' } }), ctx);
    expect(imp.settings.ai).toEqual({ enhanceEngine: 'bria', outpaintService: 'recraft' });
  });

  it('secretsOf lists only the keys that are set', () => {
    expect(secretsOf({ ai: { recraftKey: '', topazKey: TOPAZ } })).toEqual({ topazKey: TOPAZ });
    expect(secretsOf({})).toEqual({});
  });
});

describe('reading a file', () => {
  it('broken JSON, another file, a newer version: each its own message', () => {
    expect(parseSettingsFile('{ "app": "PhotoPane", ')).toEqual({ error: 'json' });
    expect(parseSettingsFile('')).toEqual({ error: 'json' });
    expect(parseSettingsFile('[1, 2]')).toEqual({ error: 'kind' });
    expect(parseSettingsFile('{"name": "photopane", "version": "1.0.0"}')).toEqual({ error: 'kind' });
    expect(parseSettingsFile(JSON.stringify({ app: 'PhotoPane', kind: 'palette', version: 1, settings: {} }))).toEqual({ error: 'kind' });
    expect(parseSettingsFile(JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 2, settings: {} }))).toEqual({ error: 'newer' });
    expect(parseSettingsFile(JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 'one', settings: {} }))).toEqual({ error: 'json' });
    expect(parseSettingsFile(JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 1, settings: [] }))).toEqual({ error: 'json' });
    expect(parseSettingsFile(JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 1 }))).toEqual({ error: 'json' });
  });

  it('a file written is read back as it was', async () => {
    const f = await makeSettingsFile(settingsNow(), { appVersion: '0.9.2' });
    const read = parseSettingsFile(settingsFileText(f));
    if (!('file' in read)) throw new Error('not read');
    const imp = readSettingsFile(read.file, ctx);
    expect(imp.theme).toBe('light');
    expect(imp.textSize).toBe('large');
    expect(imp.language).toBe('ru');
    expect(imp.recentColors).toEqual(['#ff0000', '#00ff00']);
    expect(imp.settings).toMatchObject({
      overscroll: true, historySteps: 50, checker: 'dark', snap: false, fg: { r: 10, g: 20, b: 30 },
      tools: { brush: { size: 42, hardness: 0.5, pressure: true } },
      cropPresets: [{ kind: 'px', w: 1200, h: 800, name: 'Blog' }],
      batch: { format: 'jpeg', quality: 80, long: 1600 }, ai: { upscaleEngine: 'topaz', usagePeriod: '7' },
      hiddenTools: ['heal', 'stamp'], someLaterSetting: { a: 1 },
    });
    // (a preset's parameters with the defaults for what it does not say)
    expect(imp.settings.adjustPresets).toEqual([{ name: 'Warm', p: { exposure: 0.3, contrast: 0, auto: false } }]);
  });

  it('a value of the wrong type is left out, the rest of the file taken', () => {
    const imp = readSettingsFile(fileWith({
      overscroll: 'yes', gpu: false, historySteps: 'many', checker: 'purple', rulers: true,
      fg: { r: 300, g: 0, b: 0 }, bg: 'white', fillColor: { r: 1, g: 2, b: 3 },
      saveFmt: 'exe', exportFmt: 'png', resample: 7, strokePos: 'inside',
      quality: { jpeg: 80, png: 'max', exe: 3 }, newDoc: { w: -5, h: 10, bg: 'white' },
      tools: { brush: { size: 'big', hardness: 0.3, pressure: 1, extra: 5, nested: { x: 1 } }, shape: { fillColor: 'red', strokeWidth: 4 }, unknownTool: { a: 1 } },
      adjustPresets: [{ name: 'A', p: { exposure: '1', contrast: 0.2, junk: 1 } }, { name: '', p: {} }, 'B', { name: 'C' }],
      cropPresets: [{ kind: 'px', w: 100, h: 50 }, { kind: 'ratio', w: 0, h: 1 }, { kind: 'circle', w: 1, h: 1 }, { kind: 'ratio', w: 4, h: 3, name: 7 }],
      batch: { format: 3, quality: 70, long: '2000', custom: 'x' },
      ai: { upscaleEngine: 'magic', subjectEngine: 'localFast', fillMethod: 'lama' },
      hiddenTools: ['heal', 3, null], enhanceFolded: 'all', sel_feather: 4, sel_expand: -1, filters: { blur: { r: 3 }, bad: 5 },
      applyImageLast: { opacity: 50, nested: {} }, nothing: null,
    }), ctx);
    const s = imp.settings;
    expect(s).toEqual({
      gpu: false, rulers: true, fillColor: { r: 1, g: 2, b: 3 }, exportFmt: 'png', strokePos: 'inside',
      quality: { jpeg: 80 },
      tools: { brush: { hardness: 0.3, extra: 5 }, shape: { strokeWidth: 4 } },
      adjustPresets: [{ name: 'A', p: { exposure: 0, contrast: 0.2, auto: false } }],
      cropPresets: [{ kind: 'px', w: 100, h: 50 }],
      batch: { quality: 70, custom: 'x' },
      ai: { subjectEngine: 'localFast', fillMethod: 'lama' },
      hiddenTools: ['heal'], sel_feather: 4, filters: { blur: { r: 3 } }, applyImageLast: { opacity: 50 },
    });
  });

  it('a number outside what its window takes is left out: the batch never gets a long side its canvas cannot make', () => {
    // (4294967297 px wraps around to 1 px in a canvas: the batch would write 1 × 1 pictures over the originals)
    const withRanges: ImportContext = { ...ctx, batchRanges: { long: [16, 30000], quality: [10, 100] } };
    const read = (settings: Record<string, unknown>) => readSettingsFile(fileWith(settings), withRanges).settings;
    expect(read({ batch: { resize: true, long: 4294967297, quality: 1e9 } }).batch).toEqual({ resize: true });
    expect(read({ batch: { long: 15, quality: 9 } }).batch).toEqual({});
    expect(read({ batch: { long: 1600.5, quality: 85.5 } }).batch).toEqual({});
    expect(read({ batch: { long: 16, quality: 10 } }).batch).toEqual({ long: 16, quality: 10 });
    expect(read({ batch: { long: 30000, quality: 100 } }).batch).toEqual({ long: 30000, quality: 100 });
    expect(read({ batch: { long: 30001 } }).batch).toEqual({});
    // the quality a file is saved with, the size of a new document, the numbers of the windows
    expect(read({ quality: { jpeg: 0, webp: 101, png: 100, pdf: 1 }, jpegQuality: 1000 })).toEqual({ quality: { png: 100, pdf: 1 } });
    expect(read({ jpegQuality: 80 })).toEqual({ jpegQuality: 80 });
    // (whole numbers from 1, as the Save window's field gives them and the save takes them)
    expect(read({ quality: { jpeg: 5, webp: 80.5, pdf: '90' }, jpegQuality: 70.5 })).toEqual({ quality: { jpeg: 5 } });
    expect(read({ newDoc: { w: 4294967297, h: 100, bg: 'white' } })).toEqual({});
    expect(read({ newDoc: { w: 640.5, h: 100, bg: 'white' } })).toEqual({});
    expect(read({ newDoc: { w: 30000, h: 1, bg: 'white' } })).toEqual({ newDoc: { w: 30000, h: 1, bg: 'white' } });
    // (a background New Document does not offer is left out: its list showed nothing chosen, and the picture came out
    // transparent)
    expect(read({ newDoc: { w: 800, h: 600, bg: 'purple' } })).toEqual({});
    expect(read({ newDoc: { w: 800, h: 600, bg: 7 } })).toEqual({});
    for (const bg of ['white', 'black', 'transparent', 'bgcolor']) expect(read({ newDoc: { w: 800, h: 600, bg } }), bg).toEqual({ newDoc: { w: 800, h: 600, bg } });
    expect(read({ historySteps: 1e9, gaussR: 1e9, rotAngle: -5, strokeW: 0, sel_feather: 1e6 })).toEqual({});
    expect(read({ historySteps: 150, gaussR: 0.1, rotAngle: 90, strokeW: 250, sel_feather: 500 }))
      .toEqual({ historySteps: 150, gaussR: 0.1, rotAngle: 90, strokeW: 250, sel_feather: 500 });
  });

  it('the unit of the size windows is pixels or centimetres; another one is left out', () => {
    const read = (settings: Record<string, unknown>) => readSettingsFile(fileWith(settings), ctx).settings;
    for (const sizeUnit of ['px', 'cm']) expect(read({ sizeUnit })).toEqual({ sizeUnit });
    for (const sizeUnit of ['pct', 'in', 1, true, null]) expect(read({ sizeUnit }), String(sizeUnit)).toEqual({});
  });

  it('a crop preset in pixels is whole, from 1 to 30000, and a ratio preset\'s numbers are from 0.01 to 30000', () => {
    // (640.5 × 480.5 or 0.4 × 0.4 px gave the picture a size it could not be saved with as PSD; 0.0001 : 1000 cut it
    // to a strip 1 px wide as soon as Crop was taken)
    const read = (cropPresets: unknown[]) => readSettingsFile(fileWith({ cropPresets }), ctx).settings.cropPresets;
    expect(read([
      { kind: 'px', w: 640.5, h: 480.5, name: 'typo' }, { kind: 'px', w: 0.4, h: 0.4 }, { kind: 'px', w: 30001, h: 10 },
      { kind: 'px', w: 0, h: 10 }, { kind: 'ratio', w: 0.0001, h: 1000 }, { kind: 'ratio', w: 1, h: 30001 },
      { kind: 'ratio', w: 0.009, h: 1 }, { kind: 'px', w: '640', h: 480 },
    ])).toEqual([]);
    const fine = [
      { kind: 'px', w: 1, h: 30000 }, { kind: 'px', w: 640, h: 480, name: 'VGA' },
      { kind: 'ratio', w: 2.39, h: 1 }, { kind: 'ratio', w: 0.01, h: 30000 },
    ];
    expect(read(fine)).toEqual(fine);
  });

  it('API keys and this device\'s choices in the settings part of a file are never taken', () => {
    const imp = readSettingsFile(fileWith({
      googleFonts: true, tool: 'crop', guideSection: 'x', ai: { recraftKey: 'sk-planted', topazKey: 'planted', upscaleEngine: 'local' },
    }), ctx);
    expect(imp.settings).toEqual({ ai: { upscaleEngine: 'local' } });
  });

  it('a field named __proto__ or constructor changes nothing', () => {
    const text = '{"app":"PhotoPane","kind":"settings","version":1,"settings":{"__proto__":{"polluted":true},"constructor":5,'
      + '"tools":{"brush":{"__proto__":{"size":1},"constructor":2}},"batch":{"constructor":{"x":1},"__proto__":{"y":1}}}}';
    const read = parseSettingsFile(text);
    if (!('file' in read)) throw new Error('not read');
    const imp = readSettingsFile(read.file, ctx);
    expect(Object.getPrototypeOf(imp.settings)).toBe(Object.prototype);
    expect((imp.settings as any).polluted).toBeUndefined();
    expect(imp.settings.constructor).toBe(5);
    expect(Object.getPrototypeOf(imp.settings.tools.brush)).toBe(Object.prototype);
    expect(imp.settings.tools.brush).toEqual({ constructor: 2 });
    expect(imp.settings.batch).toEqual({});
    expect(({} as any).polluted).toBeUndefined();
  });

  it('an unknown theme, text size or language, and colours that are not colours, are left out', () => {
    const imp = readSettingsFile(fileWith({}, {
      interface: { theme: 'neon', textSize: 3 as any, language: 'de' },
      recentColors: ['#abcdef', 'red', 5 as any, '#12345', '#ABCDEF'],
    }), ctx);
    expect([imp.theme, imp.textSize, imp.language]).toEqual([undefined, undefined, undefined]);
    expect(imp.recentColors).toEqual(['#abcdef', '#ABCDEF']);
  });
});

describe('a file of the desktop app read up to a limit', () => {
  /** A file of `size` bytes (byte i is i % 251) that gives at most `chunk` bytes a read; what was asked of it. */
  const fakeFile = (size: number, chunk: number, fails = false) => {
    // (asked: the most asked for in one read)
    const log = { asked: 0, given: 0, closed: 0 };
    let pos = 0;
    const file: ReadableFile = {
      async read(buf) {
        if (fails) throw new Error('a directory');
        log.asked = Math.max(log.asked, buf.length);
        const n = Math.min(buf.length, chunk, size - pos);
        for (let i = 0; i < n; i++) buf[i] = (pos + i) % 251;
        pos += n; log.given += n;
        return n || null;
      },
      async close() { log.closed++; },
    };
    return { file, log };
  };

  it('a huge file: no more than the limit is read, and the file is closed', async () => {
    const { file, log } = fakeFile(3 * 1024 * 1024 * 1024, 300 * 1024);
    const b = await readAtMost(file, 1024 * 1024 + 1);
    expect(b.length).toBe(1024 * 1024 + 1);
    expect(log.asked).toBe(1024 * 1024 + 1);
    expect(log.given).toBe(1024 * 1024 + 1);
    expect(b[1000]).toBe(1000 % 251);
    expect(b[b.length - 1]).toBe((b.length - 1) % 251);
    expect(log.closed).toBe(1);
  });

  it('a small file whole, given in pieces; a file that cannot be read is closed and the error said', async () => {
    const { file, log } = fakeFile(5000, 1000);
    const b = await readAtMost(file, 1024 * 1024 + 1);
    expect(b.length).toBe(5000);
    expect([...b.subarray(4990)]).toEqual([...Array(10)].map((_, i) => (4990 + i) % 251));
    expect(log.closed).toBe(1);
    const bad = fakeFile(10, 10, true);
    await expect(readAtMost(bad.file, 100)).rejects.toThrow('a directory');
    expect(bad.log.closed).toBe(1);
    expect((await readAtMost(fakeFile(0, 10).file, 100)).length).toBe(0);
  });
});

describe('a filter\'s remembered parameters', () => {
  it('a file\'s filter parameters come as plain values only', () => {
    const imp = readSettingsFile(fileWith({
      filters: { pixelate: { cell: '16 px', deep: { x: 1 }, fn: [1, 'a'], dark: [1, 2, 3], long: [1, 2, 3, 4, 5], n: 5 }, junk: 'x', list: [1] },
    }), ctx);
    expect(imp.settings.filters).toEqual({ pixelate: { cell: '16 px', dark: [1, 2, 3], n: 5 } });
  });

  it('are read with each value of its default\'s kind and within its range, else the default', () => {
    const def = { cell: 16, mode: 'zoom', color: false, dark: [20, 30, 80] };
    const ranges = { cell: [2, 200], mode: ['zoom', 'spin'], dark: [0, 255] } as const;
    expect(checkedParams(def, { cell: '16 px', mode: 'spin', color: 'yes', dark: [1, 2] }, ranges)).toEqual({ cell: 16, mode: 'spin', color: false, dark: [20, 30, 80] });
    expect(checkedParams(def, { cell: NaN, mode: 'blur', color: true, dark: [1, 2, 300] }, ranges)).toEqual({ cell: 16, mode: 'zoom', color: true, dark: [20, 30, 80] });
    expect(checkedParams(def, { cell: 1, dark: [0, 128, 255], extra: 5 }, ranges)).toEqual({ cell: 16, mode: 'zoom', color: false, dark: [0, 128, 255] });
    expect(checkedParams(def, { cell: 40.5 }, ranges).cell).toBe(40.5);
    expect(checkedParams(def, { cell: Infinity })).toEqual(def);
    // (without a range a number of any size is taken; nothing stored, the defaults; neither object is changed)
    expect(checkedParams(def, { cell: 1e6 }).cell).toBe(1e6);
    expect(checkedParams(def, undefined)).toEqual(def);
    expect(checkedParams(def, 'x')).not.toBe(def);
    const stored = { dark: [1, 2, 3] }, out = checkedParams(def, stored, ranges);
    out.dark[0] = 9;
    expect(stored.dark[0]).toBe(1);
    expect(def.dark[0]).toBe(20);
  });

  it('Apply Image\'s are read the same way: a value of the wrong kind or out of range gives the default', () => {
    const read = (stored: unknown) => checkedParams(APPLY_DEFAULTS, stored, APPLY_RANGES);
    // (an opacity as a word made the window show "NaN%" and the result black)
    expect(read({ opacity: 'full', scale: 7, offset: '1', channel: 'x', mode: 'nope', invert: 'yes', preserveTransparency: 0 })).toEqual(APPLY_DEFAULTS);
    expect(read({ opacity: 1.5, scale: 0.5, offset: -256, mode: '-' })).toEqual(APPLY_DEFAULTS);
    expect(read({ opacity: NaN, scale: Infinity })).toEqual(APPLY_DEFAULTS);
    const ok = { channel: 'a', invert: true, mode: 'subtract', opacity: 0.25, scale: 2, offset: -255, preserveTransparency: false };
    expect(read({ ...ok, extra: 1 })).toEqual(ok);
    expect(read({ opacity: 0, offset: 255, channel: 'g', mode: 'linear-light' })).toEqual({ ...APPLY_DEFAULTS, opacity: 0, offset: 255, channel: 'g', mode: 'linear-light' });
    expect(read(undefined)).toEqual(APPLY_DEFAULTS);
  });
});

describe('without encryption in the system (no WebCrypto)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const noSubtle = () => vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a });

  it('is told, the keys stay out of the file even with a password, and a file\'s keys are "unavailable", not a wrong password', async () => {
    const block = await encryptKeys({ recraftKey: RECRAFT }, 'correct horse', FAST);
    expect(encryptionAvailable()).toBe(true);
    noSubtle();
    expect(encryptionAvailable()).toBe(false);
    const f = await makeSettingsFile(settingsNow(), { appVersion: '0.9.2', password: 'correct horse', iterations: FAST });
    expect(f.apiKeys).toBeUndefined();
    const text = settingsFileText(f);
    expect(text).not.toContain(RECRAFT);
    expect(text).not.toContain(TOPAZ);
    expect(await decryptKeys(block, 'correct horse')).toBe('unavailable');
  });
});

describe('applying a file', () => {
  it('presets are merged: the file\'s added, a same-named one replaced, this device\'s others kept', () => {
    const adj = MERGED_LISTS.adjustPresets;
    expect(mergeLists([{ name: 'Mine', p: 1 }, { name: 'Both', p: 2 }], [{ name: 'Both', p: 3 }, { name: 'Theirs', p: 4 }], adj))
      .toEqual([{ name: 'Mine', p: 1 }, { name: 'Both', p: 3 }, { name: 'Theirs', p: 4 }]);
    // (nothing in the file: this device's stay; nothing on either side: none)
    expect(mergeLists([{ name: 'Mine', p: 1 }], undefined, adj)).toEqual([{ name: 'Mine', p: 1 }]);
    expect(mergeLists(undefined, undefined, adj)).toBeUndefined();
    expect(mergeLists('broken', [{ name: 'A', p: 1 }], adj)).toEqual([{ name: 'A', p: 1 }]);
    // crop presets: by name, or by their numbers when they have none
    const crop = MERGED_LISTS.cropPresets;
    expect(mergeLists(
      [{ kind: 'px', w: 100, h: 50, name: 'Banner' }, { kind: 'ratio', w: 4, h: 3 }, { kind: 'ratio', w: 16, h: 9 }],
      [{ kind: 'px', w: 1200, h: 600, name: 'Banner' }, { kind: 'ratio', w: 4, h: 3 }, { kind: 'px', w: 10, h: 10 }], crop))
      .toEqual([{ kind: 'px', w: 1200, h: 600, name: 'Banner' }, { kind: 'ratio', w: 4, h: 3 }, { kind: 'ratio', w: 16, h: 9 }, { kind: 'px', w: 10, h: 10 }]);
    // (the same name twice in the file: the later one wins, in the first one's place)
    expect(mergeLists([{ name: 'A', p: 1 }], [{ name: 'B', p: 2 }, { name: 'A', p: 3 }, { name: 'B', p: 4 }], adj))
      .toEqual([{ name: 'A', p: 3 }, { name: 'B', p: 4 }]);
  });

  it('crop presets of one name and different sizes are all kept from a file, each replacing one of this device\'s of that name', () => {
    const merge = (mine: unknown, theirs: object[]) => mergeLists(mine, theirs, MERGED_LISTS.cropPresets, MERGED_SAME.cropPresets);
    const wide = { kind: 'px', w: 1200, h: 600, name: 'Banner' }, tall = { kind: 'px', w: 1080, h: 720, name: 'Banner' };
    // a fresh device: both
    expect(merge([], [wide, tall])).toEqual([wide, tall]);
    // imported again, or into a device that has one of them: nothing doubled
    expect(merge([wide, tall], [wide, tall])).toEqual([wide, tall]);
    expect(merge([tall], [wide, tall])).toEqual([tall, wide]);
    // this device's own Banner of another size is replaced by the first, the second added
    const mine = { kind: 'px', w: 10, h: 10, name: 'Banner' }, other = { kind: 'ratio', w: 4, h: 3 };
    expect(merge([mine, other], [wide, tall])).toEqual([wide, other, tall]);
    // (the same preset twice in the file is one)
    expect(merge([], [wide, wide, { ...tall }])).toEqual([wide, tall]);
  });

  it('tens of thousands of presets are merged at once', () => {
    // (each item looked up through the whole list took seconds for a hand-made file of 20 000 crop presets)
    const crop = MERGED_LISTS.cropPresets;
    const mine = Array.from({ length: 20_000 }, (_, i) => ({ kind: 'px', w: i + 1, h: 1 }));
    const theirs = Array.from({ length: 20_000 }, (_, i) => ({ kind: 'px', w: i + 10_001, h: 1 }));
    const t0 = performance.now();
    const out = mergeLists(mine, theirs, crop)!;
    expect(performance.now() - t0).toBeLessThan(500);
    expect(out.length).toBe(30_000);
    expect(out[0]).toEqual({ kind: 'px', w: 1, h: 1 });
    expect(out[10_000]).toBe(theirs[0]);
    expect(out.at(-1)).toEqual({ kind: 'px', w: 30_000, h: 1 });
  });

  it('settings the storage cannot hold are reported, not taken as saved', () => {
    const kept = new Map<string, string>();
    const ok = { setItem: (k: string, v: string) => { kept.set(k, v); } };
    expect(storeSettings(ok, 'pp.settings', { a: 1 })).toBe(true);
    expect(kept.get('pp.settings')).toBe('{"a":1}');
    const full = { setItem: () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } };
    expect(storeSettings(full, 'pp.settings', { a: 2 })).toBe(false);
  });
});
