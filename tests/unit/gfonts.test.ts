import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Google Fonts (core/gfonts.ts): the stylesheet of the font service in both of its forms, what is kept in the cache
 * storage, and the user's consent to downloading from Google, without which nothing is asked of the network. The font service answers each browser in its own way: a browser it recognises gets the files split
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
/** What each request was made with. */
let options: (RequestInit | undefined)[];
/** The cache storage: address → body. */
let store: Map<string, string>;
let added: { family: string; style: string; weight: string; range?: string; data: string }[];

/** A font file the page cannot read starts with this (as a captive portal's page would). */
const BAD = '<html>';
const css = (url: string) => url.startsWith('https://fonts.googleapis.com/css2?');

beforeEach(() => {
  vi.resetModules();
  net = new Map(); requests = []; options = []; store = new Map(); added = [];
  const cache = {
    match: async (u: string) => (store.has(u) ? new Response(store.get(u)) : undefined),
    put: async (u: string, r: Response) => { store.set(u, await r.text()); },
    delete: async (u: string) => store.delete(u),
  };
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('caches', { open: async () => cache });
  vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => {
    requests.push(u);
    options.push(init);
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

type GFonts = typeof import('../../src/core/gfonts');
/** The module as a session of the app starts with it (the answer about downloading from Google not given yet). */
const fresh = (): Promise<GFonts> => import('../../src/core/gfonts');
/** The module with the user's consent to downloading from Google given: what the tests of downloading start from. */
const allowed = async (): Promise<GFonts> => { const gf = await fresh(); gf.setGoogleConsent(true); return gf; };

describe('picking a Google font', () => {
  it('whole fonts with no comments are downloaded, registered under the family name and kept (the macOS app)', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: 'normal font' });
    const gf = await allowed();
    const done = vi.fn();
    gf.onGoogleFontLoaded(done);
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    expect(added).toEqual([
      { family: 'Roboto', style: 'italic', weight: '100 900', range: undefined, data: 'italic font' },
      { family: 'Roboto', style: 'normal', weight: '100 900', range: undefined, data: 'normal font' },
    ]);
    expect(done).toHaveBeenCalledWith('Roboto');
    expect(gf.isGoogleLoaded('Roboto')).toBe(true);
    expect(store.get(G + 'normal.woff2')).toBe('normal font');
    expect(store.get(cssKey()!)).toBe(WHOLE);
    // (the font service is not told which page asks: the address of the app is not sent along)
    expect(requests).toHaveLength(3);
    expect(options).toEqual([{ referrerPolicy: 'no-referrer' }, { referrerPolicy: 'no-referrer' }, { referrerPolicy: 'no-referrer' }]);
  });

  it('split by script: only the Latin and Cyrillic files are fetched, with their ranges', async () => {
    const files = Object.fromEntries(['i-cyrext', 'i-cyr', 'i-latext', 'i-lat', 'n-cyr', 'n-lat'].map(n => [`${G}${n}.woff2`, n]));
    serve(SPLIT, files);
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('roboto', true)).toBe(true);
    expect(requests.filter(u => !css(u)).sort()).toEqual(Object.keys(files).sort());
    expect(added.find(f => f.data === 'n-cyr')).toMatchObject({ family: 'Roboto', range: 'U+0301, U+0400-045F' });
  });

  it('a stylesheet kept by the cache that names no font is dropped and fetched again', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await allowed();
    // (the address the app asks for, from a first download)
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    const key = cssKey()!;

    // started again with a captive portal's page kept in place of the stylesheet
    vi.resetModules();
    store.clear(); requests = []; added = [];
    store.set(key, '<!doctype html><title>Sign in to the network</title>');
    const again = await allowed();
    expect(await again.isGoogleCached('Roboto')).toBe(false);
    expect(await again.ensureGoogleFont('Roboto', true)).toBe(true);
    expect(requests.filter(css)).toHaveLength(1);
    expect(store.get(key)).toBe(WHOLE);
    expect(added).toHaveLength(2);
  });

  it('a stylesheet that names no font is not kept, and the font is not loaded', async () => {
    serve('<!doctype html><title>Sign in to the network</title>', {});
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(false);
    expect(store.size).toBe(0);
    expect(added).toEqual([]);
    // the next try asks the network again
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
  });

  it('a kept font file that does not read as a font is dropped and fetched again', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: 'normal font' });
    store.set(G + 'normal.woff2', BAD + 'portal');
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    expect(requests).toContain(G + 'normal.woff2');
    expect(store.get(G + 'normal.woff2')).toBe('normal font');
    expect(added.map(f => f.data)).toEqual(['italic font', 'normal font']);
  });

  it('a downloaded file that does not read as a font is not kept', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: BAD + 'portal' });
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(false);
    expect(store.has(G + 'normal.woff2')).toBe(false);
    expect(gf.isGoogleLoaded('Roboto')).toBe(false);
  });

  it('works without the cache storage (nothing is kept)', async () => {
    vi.stubGlobal('caches', { open: async () => { throw new DOMException('denied', 'SecurityError'); } });
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    expect(added).toHaveLength(2);
  });
});

describe('downloaded for offline use', () => {
  it('a kept stylesheet without its font files (as 0.9.0 left it on macOS and Linux) is not counted as downloaded', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const first = await allowed();
    await first.ensureGoogleFont('Roboto', true);
    const key = cssKey()!;

    /** The app started again: a session of its own, the same cache. */
    const session = async () => { vi.resetModules(); return allowed(); };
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
    const first = await allowed();
    // (the address the app asks for, from a try with no files served)
    expect(await first.ensureGoogleFont('Roboto', true)).toBe(false);
    const url = requests.find(css)!;
    // what 0.9.0 kept: the stylesheet, and the files of the scripts it took
    store.clear();
    store.set(url, SPLIT);
    for (const n of kept) store.set(`${G}${n}.woff2`, n);
    vi.resetModules();
    const gf = await allowed();
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
  });

  it('the cache is looked into once a session per family; a download since then counts', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await allowed();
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
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    expect(await gf.isGoogleCached('Lobster')).toBe(true);
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
  });

  it('a family picked while the cache cannot keep its files (full) is used, but not counted as downloaded', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await allowed();
    const cache = await caches.open('any');
    const put = cache.put.bind(cache);
    let full = true;
    vi.spyOn(cache, 'put').mockImplementation(async (u, r) => {
      if (full && !css(String(u))) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      return put(u, r);
    });
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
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
    const gf = await allowed();
    expect(await gf.isGoogleCached('Roboto')).toBe(false);
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    const match = vi.spyOn(await caches.open('any'), 'match');
    expect(await gf.isGoogleCached('Roboto')).toBe(true);
    expect(match).not.toHaveBeenCalled();
  });

  it('"Download all" keeps only files that read as fonts', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: BAD + 'portal' });
    const gf = await allowed();
    const r = await gf.downloadGoogleFonts(['Roboto'], () => {}, () => false);
    expect(r.failed).toEqual(['Roboto']);
    expect(store.has(G + 'normal.woff2')).toBe(false);
    expect(await gf.isGoogleCached('Roboto')).toBe(false);
  });

  it('"Download all" counts a family whose stylesheet names no font as failed, and keeps nothing of it', async () => {
    serve('/* nothing here */', {});
    const gf = await allowed();
    const r = await gf.downloadGoogleFonts(['Roboto', 'Lobster'], () => {}, () => false);
    expect(r.failed.sort()).toEqual(['Lobster', 'Roboto']);
    expect(store.size).toBe(0);
  });
});

describe('the consent to downloading from Google', () => {
  /** The settings the answer is kept in, as the app binds them. */
  const bound = (gf: GFonts, settings: { googleFonts?: boolean } = {}) => {
    gf.bindGoogleConsent({ get: () => settings.googleFonts, set: v => { settings.googleFonts = v; } });
    return settings;
  };

  it('is asked for once: the answer "download" is kept and covers the later downloads', async () => {
    const gf = await fresh();
    const settings = bound(gf);
    expect(gf.googleConsent()).toBe('ask');
    const ask = vi.fn(async () => true);
    expect(await gf.googleDownloadAllowed(ask)).toBe(true);
    expect(settings.googleFonts).toBe(true);
    expect(gf.googleConsent()).toBe('yes');
    expect(await gf.googleDownloadAllowed(ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a refusal is kept too, and nothing asks again', async () => {
    const gf = await fresh();
    const settings = bound(gf);
    const ask = vi.fn(async () => false);
    expect(await gf.googleDownloadAllowed(ask)).toBe(false);
    expect(settings.googleFonts).toBe(false);
    expect(gf.googleConsent()).toBe('no');
    expect(await gf.googleDownloadAllowed(ask)).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a question closed without an answer keeps nothing and is asked again', async () => {
    const gf = await fresh();
    const settings = bound(gf);
    const ask = vi.fn<() => Promise<boolean | null>>(async () => null);
    expect(await gf.googleDownloadAllowed(ask)).toBe(false);
    expect('googleFonts' in settings).toBe(false);
    expect(gf.googleConsent()).toBe('ask');
    ask.mockResolvedValueOnce(true);
    expect(await gf.googleDownloadAllowed(ask)).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(settings.googleFonts).toBe(true);
  });

  it('several downloads asked for at once put one question, and all take its answer', async () => {
    const gf = await fresh();
    bound(gf);
    let answer!: (v: boolean) => void;
    const ask = vi.fn(() => new Promise<boolean>(res => { answer = res; }));
    const both = Promise.all([gf.googleDownloadAllowed(ask), gf.googleDownloadAllowed(ask)]);
    expect(ask).toHaveBeenCalledTimes(1);
    answer(true);
    expect(await both).toEqual([true, true]);
  });

  it('the switch in Settings is the same answer: on is the consent (no question follows), off the refusal', async () => {
    const gf = await fresh();
    const settings = bound(gf, { googleFonts: false });
    expect(gf.googleConsent()).toBe('no');
    gf.setGoogleConsent(true);
    expect(settings.googleFonts).toBe(true);
    const ask = vi.fn(async () => false);
    expect(await gf.googleDownloadAllowed(ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    gf.setGoogleConsent(false);
    expect(gf.googleConsent()).toBe('no');
    // settings as after installation (Reset All Settings): not answered again
    delete settings.googleFonts;
    expect(gf.googleConsent()).toBe('ask');
  });

  it('without the consent nothing is asked of the network: not by a pick, not by "Download all"', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    for (const answer of [undefined, false]) {
      vi.resetModules();
      const gf = await fresh();
      bound(gf, answer === undefined ? {} : { googleFonts: answer });
      expect(await gf.ensureGoogleFont('Roboto', true)).toBe(false);
      expect(await gf.downloadGoogleFonts(['Roboto', 'Lobster'], () => {}, () => false)).toEqual({ failed: ['Roboto', 'Lobster'], bytes: 0 });
      expect(await gf.googleNotCached(['Roboto', 'Lobster'])).toEqual(['Roboto', 'Lobster']);
    }
    expect(requests).toEqual([]);
    expect(store.size).toBe(0);
    expect(added).toEqual([]);
  });
});

describe('a font that was not asked for by the user (a text layer drawn, a document opened)', () => {
  it('is never downloaded, even with the consent given', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('Roboto')).toBe(false);
    expect(await gf.ensureGoogleFont('Roboto')).toBe(false);
    expect(requests).toEqual([]);
    expect(gf.isGoogleLoaded('Roboto')).toBe(false);
  });

  it('is taken from the cache with no request once it has been downloaded, also with no answer about downloading kept', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: 'normal font' });
    expect(await (await allowed()).ensureGoogleFont('Roboto', true)).toBe(true);

    // the app started again by a user of an earlier version: the fonts in the cache, no answer in the settings
    for (const answer of [undefined, false]) {
      vi.resetModules();
      requests = []; added = [];
      const gf = await fresh();
      if (answer !== undefined) gf.setGoogleConsent(answer);
      expect(await gf.ensureGoogleFont('Roboto')).toBe(true);
      expect(added.map(f => f.data)).toEqual(['italic font', 'normal font']);
      // (picked in the font menu: the same, the cache has all of it)
      expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
      expect(requests).toEqual([]);
    }
  });

  it('is not taken from the cache when only a part of it is there, and the download the user then asks for fetches the rest', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'italic font', [G + 'normal.woff2']: 'normal font' });
    expect(await (await allowed()).ensureGoogleFont('Roboto', true)).toBe(true);
    store.delete(G + 'normal.woff2');
    vi.resetModules();
    requests = []; added = [];
    const gf = await allowed();
    expect(await gf.ensureGoogleFont('Roboto')).toBe(false);
    expect(requests).toEqual([]);
    expect(added).toEqual([]);
    // (a regression: the download after a look into the cache that found nothing went round in circles)
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(true);
    expect(requests).toEqual([G + 'normal.woff2']);
    expect(added).toHaveLength(2);
  });

  it('a download asked for while the cache is being looked into waits for it and then goes to the network', async () => {
    serve(WHOLE, { [G + 'italic.woff2']: 'i', [G + 'normal.woff2']: 'n' });
    const gf = await allowed();
    const [fromCache, downloaded] = await Promise.all([gf.ensureGoogleFont('Roboto'), gf.ensureGoogleFont('Roboto', true)]);
    expect([fromCache, downloaded]).toEqual([false, true]);
    expect(added).toHaveLength(2);
  });
});

describe('"Download all" taken up again after it was interrupted', () => {
  const sheet = (family: string) => [1, 2].map(n => face({ weight: '400', url: `${G}${family}-${n}.woff2` })).join('');
  const FAMILIES = ['Roboto', 'Lobster', 'Inter', 'Caveat'];
  /** The font service: a stylesheet of two files for each family; the files in `down` are not to be had. */
  const service = (down: string[]) => {
    vi.stubGlobal('fetch', async (u: string) => {
      requests.push(u);
      if (css(u)) return new Response(sheet(decodeURIComponent(/family=([^:&]+)/.exec(u)![1])));
      if (down.includes(u)) throw new TypeError('Failed to fetch');
      return new Response('font');
    });
  };

  it('offers the families that are not whole, and fetches only what is not there yet', async () => {
    // the network drops: Lobster gets one of its two files, Inter and Caveat none
    service([`${G}Lobster-2.woff2`, `${G}Inter-1.woff2`, `${G}Inter-2.woff2`, `${G}Caveat-1.woff2`, `${G}Caveat-2.woff2`]);
    const first = await allowed();
    const progress = vi.fn();
    const r = await first.downloadGoogleFonts(FAMILIES, progress, () => false);
    expect(r.failed.sort()).toEqual(['Caveat', 'Inter', 'Lobster']);
    expect(progress).toHaveBeenLastCalledWith(4, 4);
    // a family left half downloaded is not shown as downloaded: in this session, and after the app starts again
    expect(await first.googleNotCached(FAMILIES)).toEqual(['Lobster', 'Inter', 'Caveat']);
    expect(store.has(`${G}Lobster-1.woff2`)).toBe(true);
    vi.resetModules();
    const gf = await allowed();
    expect(await gf.googleNotCached(FAMILIES)).toEqual(['Lobster', 'Inter', 'Caveat']);
    expect(await gf.ensureGoogleFont('Lobster')).toBe(false);

    // the network is back: the rest is fetched, and nothing that is already whole or kept
    service([]);
    requests = [];
    const missing = await gf.googleNotCached(FAMILIES);
    expect(await gf.downloadGoogleFonts(missing, () => {}, () => false)).toMatchObject({ failed: [] });
    expect(requests.sort()).toEqual([`${G}Caveat-1.woff2`, `${G}Caveat-2.woff2`, `${G}Inter-1.woff2`, `${G}Inter-2.woff2`, `${G}Lobster-2.woff2`]);
    expect(await gf.googleNotCached(FAMILIES)).toEqual([]);
  });

  it('the consent withdrawn part-way (the switch in Settings, another tab): nothing more is requested, and what is not whole stays to be downloaded', async () => {
    const gf = await allowed();
    const many = [...FAMILIES, 'Oswald', 'Rubik', 'Nunito', 'Arimo'];
    // the answer changes to "no" as the first font file is asked for
    let files = 0;
    vi.stubGlobal('fetch', async (u: string) => {
      requests.push(u);
      if (css(u)) return new Response(sheet(decodeURIComponent(/family=([^:&]+)/.exec(u)![1])));
      if (++files === 1) gf.setGoogleConsent(false);
      return new Response('font');
    });
    const r = await gf.downloadGoogleFonts(many, () => {}, () => false);
    const after = requests.length;
    // (the four families under way had asked for their stylesheets; one of them for its first file)
    expect(requests.filter(u => !css(u))).toHaveLength(1);
    expect(requests.filter(css).length).toBeLessThanOrEqual(4);
    expect(r.failed.length).toBeLessThanOrEqual(4);
    // nothing is whole, nothing is shown as downloaded; nothing more is asked for, by a pick either
    expect(await gf.googleNotCached(many)).toEqual(many);
    expect(await gf.ensureGoogleFont('Roboto', true)).toBe(false);
    expect(await gf.downloadGoogleFonts(many, () => {}, () => false)).toMatchObject({ failed: many });
    expect(requests).toHaveLength(after);
    expect(added).toEqual([]);

    // turned on again: the rest is fetched, the file that arrived is not asked for twice
    gf.setGoogleConsent(true);
    const got = requests.filter(u => !css(u))[0];
    requests = [];
    expect(await gf.downloadGoogleFonts(many, () => {}, () => false)).toMatchObject({ failed: [] });
    expect(requests).not.toContain(got);
    expect(await gf.googleNotCached(many)).toEqual([]);
  });

  it('stopped by the user: the families not reached stay to be downloaded', async () => {
    service([]);
    const gf = await allowed();
    // (more families than are downloaded at the same time)
    const many = [...FAMILIES, 'Oswald', 'Rubik', 'Nunito', 'Arimo'];
    let done = 0;
    const r = await gf.downloadGoogleFonts(many, d => { done = d; }, () => done >= 1);
    expect(r.failed).toEqual([]);
    const missing = await gf.googleNotCached(many);
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.length).toBeLessThan(many.length);
    requests = [];
    expect(await gf.downloadGoogleFonts(missing, () => {}, () => false)).toMatchObject({ failed: [] });
    // (only the families that were missing are asked for)
    expect(requests.filter(u => !css(u)).sort()).toEqual(missing.flatMap(f => [`${G}${f}-1.woff2`, `${G}${f}-2.woff2`]).sort());
    expect(await gf.googleNotCached(many)).toEqual([]);
  });
});
