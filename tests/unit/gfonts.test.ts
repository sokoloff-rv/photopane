import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Google Fonts (core/gfonts.ts): the stylesheet of the font service in both of its forms, and what is kept in the
 * cache storage. The font service answers each browser in its own way: a browser it recognises gets the files split
 * by script, each after a comment naming it; the WebViews of the macOS and Linux apps get whole fonts, one per style,
 * with no comments (woff2 on macOS, TrueType on Linux). The stylesheets below have the shapes of those answers.
 */

const face = (o: { comment?: string; style?: string; weight: string; url: string; range?: string; format?: string }) =>
  `${o.comment ? `/* ${o.comment} */\n` : ''}@font-face {
  font-family: 'Roboto';
  font-style: ${o.style ?? 'normal'};
  font-weight: ${o.weight};
  font-stretch: 100%;
  font-display: block;
  src: url(${o.url}) format('${o.format ?? 'woff2'}');${o.range ? `\n  unicode-range: ${o.range};` : ''}
}
`;
const G = 'https://fonts.gstatic.com/s/roboto/v51/';

/**
 * As a browser gets it: split by script. A large family (CJK, emoji) comes in numbered slices first, each with a
 * range of characters and no comment; the scripts follow, each after its comment.
 */
const SPLIT = [
  face({ weight: '100 900', url: G + 'slice.1.woff2', range: 'U+1F235-1F23B, U+2000B, U+20089-2008A' }),
  face({ weight: '100 900', url: G + 'slice.2.woff2', range: 'U+4E00-4E80' }),
  face({ comment: 'cyrillic-ext', style: 'italic', weight: '100 900', url: G + 'i-cyrext.woff2', range: 'U+0460-052F, U+1C80-1C8A' }),
  face({ comment: 'cyrillic', style: 'italic', weight: '100 900', url: G + 'i-cyr.woff2', range: 'U+0301, U+0400-045F' }),
  face({ comment: 'greek', style: 'italic', weight: '100 900', url: G + 'i-greek.woff2', range: 'U+0370-0377' }),
  face({ comment: 'latin-ext', style: 'italic', weight: '100 900', url: G + 'i-latext.woff2', range: 'U+0100-02BA' }),
  face({ comment: 'latin', style: 'italic', weight: '100 900', url: G + 'i-lat.woff2', range: 'U+0000-00FF, U+0131' }),
  face({ comment: '[12]', weight: '100 900', url: G + 'n-12.woff2', range: 'U+4E00-4E80' }),
  face({ comment: 'vietnamese', weight: '100 900', url: G + 'n-viet.woff2', range: 'U+0102-0103' }),
  face({ comment: 'cyrillic', weight: '100 900', url: G + 'n-cyr.woff2', range: 'U+0301, U+0400-045F' }),
  face({ comment: 'latin', weight: '100 900', url: G + 'n-lat.woff2', range: 'U+0000-00FF, U+0131' }),
].join('');
/** As the macOS app's WebView gets it: a whole variable font per style. */
const WHOLE = face({ style: 'italic', weight: '100 900', url: G + 'italic.woff2' }) + face({ weight: '100 900', url: G + 'normal.woff2' });
/** As the Linux app's WebView gets it: a whole TrueType font per weight and style. */
const WHOLE_TTF = [100, 400, 900].map(w => face({ weight: String(w), url: `${G}n${w}.ttf`, format: 'truetype' })).join('');

describe('the stylesheet of the font service', () => {
  it('split by script: only the Latin and Cyrillic files, each with its range of characters, no numbered slices', async () => {
    const { neededFaces } = await import('../../src/core/gfonts');
    expect(neededFaces(SPLIT)).toEqual([
      { subset: 'cyrillic-ext', style: 'italic', weight: '100 900', url: G + 'i-cyrext.woff2', range: 'U+0460-052F, U+1C80-1C8A' },
      { subset: 'cyrillic', style: 'italic', weight: '100 900', url: G + 'i-cyr.woff2', range: 'U+0301, U+0400-045F' },
      { subset: 'latin-ext', style: 'italic', weight: '100 900', url: G + 'i-latext.woff2', range: 'U+0100-02BA' },
      { subset: 'latin', style: 'italic', weight: '100 900', url: G + 'i-lat.woff2', range: 'U+0000-00FF, U+0131' },
      { subset: 'cyrillic', style: 'normal', weight: '100 900', url: G + 'n-cyr.woff2', range: 'U+0301, U+0400-045F' },
      { subset: 'latin', style: 'normal', weight: '100 900', url: G + 'n-lat.woff2', range: 'U+0000-00FF, U+0131' },
    ]);
  });

  it('whole fonts with no comments (the macOS app): every style, no range of characters', async () => {
    const { neededFaces } = await import('../../src/core/gfonts');
    expect(neededFaces(WHOLE)).toEqual([
      { subset: null, style: 'italic', weight: '100 900', url: G + 'italic.woff2', range: '' },
      { subset: null, style: 'normal', weight: '100 900', url: G + 'normal.woff2', range: '' },
    ]);
  });

  it('whole TrueType fonts, one per weight (the Linux app)', async () => {
    const { neededFaces } = await import('../../src/core/gfonts');
    expect(neededFaces(WHOLE_TTF).map(f => [f.weight, f.style, f.url])).toEqual([
      ['100', 'normal', G + 'n100.ttf'], ['400', 'normal', G + 'n400.ttf'], ['900', 'normal', G + 'n900.ttf'],
    ]);
  });

  it('quoted addresses, a last declaration without a semicolon; nothing from a page that is not a stylesheet', async () => {
    const { parseCss, neededFaces } = await import('../../src/core/gfonts');
    expect(parseCss(`@font-face{font-weight:700;src:url("${G}b.ttf") format('truetype')}`))
      .toEqual([{ subset: null, style: 'normal', weight: '700', url: G + 'b.ttf', range: '' }]);
    expect(neededFaces('<!doctype html><html><body>Sign in to the network</body></html>')).toEqual([]);
    expect(neededFaces('')).toEqual([]);
  });
});

/* ---------------- downloading, with the network, the cache storage and the fonts of the page stood in for ---------------- */

/** What the network answers: address → [status, body]. Every request is listed in `requests`. */
let net: Map<string, [number, string]>;
let requests: string[];
/** The cache storage: address → body. */
let store: Map<string, string>;
let added: { family: string; style: string; weight: string; range?: string; data: string }[];

/** A font file the page cannot read starts with this (as a captive portal's page would). */
const BAD = '<html>';
const css = (url: string) => url.startsWith('https://fonts.googleapis.com/css2?');

beforeEach(() => {
  vi.resetModules();
  net = new Map(); requests = []; store = new Map(); added = [];
  const cache = {
    match: async (u: string) => (store.has(u) ? new Response(store.get(u)) : undefined),
    put: async (u: string, r: Response) => { store.set(u, await r.text()); },
    delete: async (u: string) => store.delete(u),
  };
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('caches', { open: async () => cache });
  vi.stubGlobal('fetch', async (u: string) => {
    requests.push(u);
    const hit = css(u) ? net.get('css') : net.get(u);
    return hit ? new Response(hit[1], { status: hit[0] }) : new Response('not found', { status: 404 });
  });
  vi.stubGlobal('FontFace', class {
    constructor(readonly family: string, private data: ArrayBuffer, readonly d: FontFaceDescriptors) {}
    async load() {
      const text = new TextDecoder().decode(this.data);
      if (text.startsWith(BAD)) throw new SyntaxError('Invalid font data in ArrayBuffer.');
      return this;
    }
  });
  vi.stubGlobal('document', { fonts: { add: (f: any) => added.push({ family: f.family, style: f.d.style, weight: f.d.weight, range: f.d.unicodeRange, data: new TextDecoder().decode(f.data) }) } });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const serve = (stylesheet: string, files: Record<string, string>) => {
  net.set('css', [200, stylesheet]);
  for (const [u, body] of Object.entries(files)) net.set(u, [200, body]);
};
const cssKey = () => [...store.keys()].find(css);

describe('picking a Google font', () => {
  it('whole fonts with no comments are downloaded, registered under the family name and kept (the macOS app)', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: 'normal font' });
    const gf = await import('../../src/core/gfonts');
    const done = vi.fn();
    gf.onGoogleFontLoaded(done);
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    expect(added).toEqual([
      { family: 'Roboto', style: 'italic', weight: '100 900', range: undefined, data: 'italic font' },
      { family: 'Roboto', style: 'normal', weight: '100 900', range: undefined, data: 'normal font' },
    ]);
    expect(done).toHaveBeenCalledWith('Roboto');
    expect(gf.isGoogleLoaded('Roboto')).toBe(true);
    expect(store.get(G + 'normal.woff2')).toBe('normal font');
    expect(store.get(cssKey()!)).toBe(WHOLE);
  });

  it('split by script: only the Latin and Cyrillic files are fetched, with their ranges', async () => {
    const files = Object.fromEntries(['i-cyrext', 'i-cyr', 'i-latext', 'i-lat', 'n-cyr', 'n-lat'].map(n => [`${G}${n}.woff2`, n]));
    serve(SPLIT, files);
    const gf = await import('../../src/core/gfonts');
    expect(await gf.ensureGoogleFont('roboto')).toBe(true);
    expect(requests.filter(u => !css(u)).sort()).toEqual(Object.keys(files).sort());
    expect(added.find(f => f.data === 'n-cyr')).toMatchObject({ family: 'Roboto', range: 'U+0301, U+0400-045F' });
  });

  it('a stylesheet kept by the cache that names no font is dropped and fetched again', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await import('../../src/core/gfonts');
    // (the address the app asks for, from a first download)
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    const key = cssKey()!;

    // started again with a captive portal's page kept in place of the stylesheet
    vi.resetModules();
    store.clear(); requests = []; added = [];
    store.set(key, '<!doctype html><title>Sign in to the network</title>');
    const again = await import('../../src/core/gfonts');
    expect(await again.isGoogleCached('Roboto')).toBe(false);
    expect(await again.ensureGoogleFont('Roboto')).toBe(true);
    expect(requests.filter(css)).toHaveLength(1);
    expect(store.get(key)).toBe(WHOLE);
    expect(added).toHaveLength(2);
  });

  it('a stylesheet that names no font is not kept, and the font is not loaded', async () => {
    serve('<!doctype html><title>Sign in to the network</title>', {});
    const gf = await import('../../src/core/gfonts');
    expect(await gf.ensureGoogleFont('Roboto')).toBe(false);
    expect(store.size).toBe(0);
    expect(added).toEqual([]);
    // the next try asks the network again
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
  });

  it('a kept font file that does not read as a font is dropped and fetched again', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: 'normal font' });
    store.set(G + 'normal.woff2', BAD + 'portal');
    const gf = await import('../../src/core/gfonts');
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    expect(requests).toContain(G + 'normal.woff2');
    expect(store.get(G + 'normal.woff2')).toBe('normal font');
    expect(added.map(f => f.data)).toEqual(['italic font', 'normal font']);
  });

  it('a downloaded file that does not read as a font is not kept', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: BAD + 'portal' });
    const gf = await import('../../src/core/gfonts');
    expect(await gf.ensureGoogleFont('Roboto')).toBe(false);
    expect(store.has(G + 'normal.woff2')).toBe(false);
    expect(gf.isGoogleLoaded('Roboto')).toBe(false);
  });

  it('works without the cache storage (nothing is kept)', async () => {
    vi.stubGlobal('caches', { open: async () => { throw new DOMException('denied', 'SecurityError'); } });
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await import('../../src/core/gfonts');
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    expect(added).toHaveLength(2);
  });
});

describe('downloaded for offline use', () => {
  it('a kept stylesheet without its font files (as 0.9.0 left it on macOS and Linux) is not counted as downloaded', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const first = await import('../../src/core/gfonts');
    await first.ensureGoogleFont('Roboto');
    const key = cssKey()!;

    /** The app started again: a session of its own, the same cache. */
    const session = async () => { vi.resetModules(); return import('../../src/core/gfonts'); };
    expect(await (await session()).isGoogleCached('Roboto')).toBe(true);
    store.delete(G + 'normal.woff2');
    expect(await (await session()).isGoogleCached('Roboto')).toBe(false);
    store.clear();
    store.set(key, WHOLE);
    const gf = await session();
    expect(await gf.isGoogleCached('Roboto')).toBe(false);

    // "Download all" then fetches the files the kept stylesheet names
    requests = [];
    const r = await gf.downloadGoogleFonts(['Roboto'], () => {}, () => false);
    expect(r).toEqual({ failed: [], bytes: 2 });
    expect(requests.sort()).toEqual([G + 'italic.woff2', G + 'normal.woff2']);
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
  });

  it('a family downloaded split by script (0.9.0 kept only its Latin and Cyrillic files) still counts as downloaded', async () => {
    serve(SPLIT, {});
    const kept = ['i-cyrext', 'i-cyr', 'i-latext', 'i-lat', 'n-cyr', 'n-lat'];
    const first = await import('../../src/core/gfonts');
    // (the address the app asks for, from a try with no files served)
    expect(await first.ensureGoogleFont('Roboto')).toBe(false);
    const url = requests.find(css)!;
    // what 0.9.0 kept: the stylesheet, and the files of the scripts it took
    store.clear();
    store.set(url, SPLIT);
    for (const n of kept) store.set(`${G}${n}.woff2`, n);
    vi.resetModules();
    const gf = await import('../../src/core/gfonts');
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
  });

  it('the cache is looked into once a session per family; a download since then counts', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await import('../../src/core/gfonts');
    const families = gf.GOOGLE_FONTS.map(g => g.family);
    const cache = await caches.open('any');
    const match = vi.spyOn(cache, 'match');
    expect((await Promise.all(families.map(f => gf.isGoogleCached(f)))).some(Boolean)).toBe(false);
    const looked = match.mock.calls.length;
    expect(looked).toBe(families.length);
    // the font menu asks again on the next key press: no more looking into the cache
    expect((await Promise.all(families.map(f => gf.isGoogleCached(f)))).some(Boolean)).toBe(false);
    expect(match.mock.calls.length).toBe(looked);
    // "Download all" for one family, a pick for another: both count at once
    expect(await gf.downloadGoogleFonts(['Lobster'], () => {}, () => false)).toMatchObject({ failed: [] });
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    expect(await gf.isGoogleCached('Lobster')).toBe(true);
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
  });

  it('a family picked while the cache cannot keep its files (full) is used, but not counted as downloaded', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await import('../../src/core/gfonts');
    const cache = await caches.open('any');
    const put = cache.put.bind(cache);
    let full = true;
    vi.spyOn(cache, 'put').mockImplementation(async (u, r) => {
      if (full && !css(String(u))) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      return put(u, r);
    });
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    expect(added).toHaveLength(2);
    expect(gf.isGoogleLoaded('Roboto')).toBe(true);
    expect(await gf.isGoogleCached('Roboto')).toBe(false);
    // "Download all" then keeps it, once the cache has room
    full = false;
    requests = [];
    expect(await gf.downloadGoogleFonts(['Roboto'], () => {}, () => false)).toEqual({ failed: [], bytes: 2 });
    expect(requests.sort()).toEqual([G + 'italic.woff2', G + 'normal.woff2']);
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
  });

  it('a family picked whose files the cache keeps counts as downloaded, without looking into the cache again', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await import('../../src/core/gfonts');
    expect(await gf.isGoogleCached('Roboto')).toBe(false);
    expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
    const match = vi.spyOn(await caches.open('any'), 'match');
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
    expect(match).not.toHaveBeenCalled();
  });

  it('"Download all" keeps only files that read as fonts', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: BAD + 'portal' });
    const gf = await import('../../src/core/gfonts');
    const r = await gf.downloadGoogleFonts(['Roboto'], () => {}, () => false);
    expect(r.failed).toEqual(['Roboto']);
    expect(store.has(G + 'normal.woff2')).toBe(false);
    expect(await gf.isGoogleCached('Roboto')).toBe(false);
  });

  it('"Download all" counts a family whose stylesheet names no font as failed, and keeps nothing of it', async () => {
    serve('/* nothing here */', {});
    const gf = await import('../../src/core/gfonts');
    const r = await gf.downloadGoogleFonts(['Roboto', 'Lobster'], () => {}, () => false);
    expect(r.failed.sort()).toEqual(['Lobster', 'Roboto']);
    expect(store.size).toBe(0);
  });
});
