/**
 * Google Fonts with Cyrillic, usable without installing anything: a family is downloaded when the user picks it
 * (only its Latin and Cyrillic files where the font service splits a family by script), kept in the browser
 * cache storage for offline use and registered as FontFace objects under its family name, so text layers simply
 * name it like any other font.
 *
 * Nothing here asks the network for anything on its own. A download is what the user asked for (a font picked in the
 * font menu, "Download all", the fonts of an opened document agreed to) and needs the user's consent to downloading
 * from Google, asked for once and kept in the settings: Google sees the IP address and the name of the font. Every
 * request goes through `download`, which refuses without that consent. A family already in the cache is loaded from
 * there with no request at all. The font menu draws the names from pictures kept in the app (data/gfontpreviews.ts).
 */
import { GFONT_ROWS } from '../data/gfonts';

export interface GFamily {
  family: string;
  cat: 's' | 'r' | 'd' | 'h' | 'm';
  weights: number[];
  italics: number[];
  /** variable weight axis */
  range: [number, number] | null;
}

const bits = (m: number) => [100, 200, 300, 400, 500, 600, 700, 800, 900].filter((_, i) => m & (1 << i));
export const GOOGLE_FONTS: GFamily[] = GFONT_ROWS.map(([family, cat, w, it, range]) => ({ family, cat, weights: bits(w), italics: bits(it), range: range || null }));
const byName = new Map(GOOGLE_FONTS.map(g => [g.family.toLowerCase(), g]));

export const googleFamily = (name: string) => byName.get(name.toLowerCase());
export const isGoogleFamily = (name: string) => byName.has(name.toLowerCase());

const CACHE = 'photopane-fonts-v1';
/** Scripts we need; the rest (Greek, Vietnamese …) is not downloaded. */
const SUBSETS = new Set(['latin', 'latin-ext', 'cyrillic', 'cyrillic-ext']);

const loaded = new Set<string>();
const loading = new Map<string, { p: Promise<boolean>; net: boolean }>();
/** Families put into the cache whole in this session (by "Download all", or picked with every file kept). */
const kept = new Set<string>();
/** What isGoogleCached found in the cache, per family, once a session (a download since then is in `kept`). */
const checks = new Map<string, Promise<boolean>>();
const listeners = new Set<(family: string) => void>();

/* ---------- the user's consent to downloading from Google ---------- */
/**
 * 'yes': downloading is allowed (by the question or the switch in Settings), kept in the settings; 'ask': it is not
 * (never allowed, or the switch turned off: a kept `false` means the same), and the question is put before each
 * download. There is no refusal to keep.
 */
export type GoogleConsent = 'ask' | 'yes';
export interface ConsentStore { get: () => unknown; set: (allow: boolean) => void }
let memory: boolean | undefined;
let consentStore: ConsentStore = { get: () => memory, set: v => { memory = v; } };
/** Where the answer is kept (the app's settings; until bound, only in memory). */
export function bindGoogleConsent(store: ConsentStore) { consentStore = store; }
export function googleConsent(): GoogleConsent {
  const v = consentStore.get();
  return v === true ? 'yes' : 'ask';
}
export function setGoogleConsent(allow: boolean) { consentStore.set(allow); }

let asking: Promise<boolean> | null = null;
/**
 * May fonts be downloaded from Google? Yes when allowed before; else `ask` puts the question (once, also when several
 * things ask at the same time): true allows it, and that is kept; false keeps nothing, and the next download asks
 * again.
 */
export function googleDownloadAllowed(ask: () => Promise<boolean>): Promise<boolean> {
  if (googleConsent() === 'yes') return Promise.resolve(true);
  asking ??= ask().then(answer => {
    if (answer) setGoogleConsent(true);
    return answer;
  }).finally(() => { asking = null; });
  return asking;
}

/** The question about downloading from Google while it is up (its answer to come), else null. */
export const googleConsentPending = (): Promise<boolean> | null => asking;

/**
 * The only way to the network: a request to the font service, refused without the user's consent (looked up at each
 * request: a download under way stops when the consent is withdrawn). The address of the app's page is not sent along.
 */
function download(url: string): Promise<Response> {
  if (googleConsent() !== 'yes') return Promise.reject(new Error('downloading from Google Fonts is not allowed'));
  return fetch(url, { referrerPolicy: 'no-referrer' });
}

/** Called after a family has finished loading (text layers using it are redrawn). */
export function onGoogleFontLoaded(f: (family: string) => void) { listeners.add(f); }
export const isGoogleLoaded = (family: string) => loaded.has(family.toLowerCase());

function cssUrl(g: GFamily): string {
  const name = encodeURIComponent(g.family).replace(/%20/g, '+');
  let tuples: string[];
  if (g.range) {
    const r = `${g.range[0]}..${g.range[1]}`;
    tuples = ['0,' + r, ...(g.italics.length ? ['1,' + r] : [])];
  } else {
    tuples = [...g.weights.map(w => '0,' + w), ...g.italics.map(w => '1,' + w)];
    if (!tuples.length) tuples = ['0,400'];
  }
  return `https://fonts.googleapis.com/css2?family=${name}:ital,wght@${tuples.join(';')}&display=block`;
}

async function openCache(): Promise<Cache | null> {
  try { return 'caches' in window ? await caches.open(CACHE) : null; } catch { return null; }
}
const fromCache = (cache: Cache | null, url: string) => cache?.match(url).catch(() => undefined);

export interface Face {
  /**
   * The script named in the comment before the face ("latin", "cyrillic"…), or null without one. Without one, a face
   * with a range of characters is a numbered slice of a large family (CJK, emoji); one without a range is a whole
   * font, every script in it: the stylesheet the font service gives a browser it does not recognise (the WebViews
   * of the macOS and Linux apps) has one per style.
   */
  subset: string | null;
  style: string; weight: string; url: string; range: string;
}

/** The @font-face rules of a Google Fonts stylesheet, in either of its forms (split by script, or whole fonts). */
export function parseCss(css: string): Face[] {
  const out: Face[] = [];
  const re = /(?:\/\*\s*([^*]*?)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    const body = m[2];
    const get = (k: string) => (new RegExp('(?:^|[;{\\s])' + k + '\\s*:\\s*([^;]+)').exec(body)?.[1] ?? '').trim();
    const url = /url\(([^)]+)\)/.exec(get('src'))?.[1]?.replace(/['"]/g, '').trim();
    if (!url) continue;
    out.push({ subset: m[1] ?? null, style: get('font-style') || 'normal', weight: get('font-weight') || '400', url, range: get('unicode-range') });
  }
  return out;
}

/** The faces of a stylesheet to download: of a family split by script the scripts we need, of whole fonts all. */
export const neededFaces = (css: string) => parseCss(css).filter(f => (f.subset !== null ? SUBSETS.has(f.subset) : !f.range));

/**
 * The faces of a family, from its stylesheet in the cache, else (`net`) from the network (then kept, unless it names
 * no face). A kept stylesheet that names none (a page a captive portal served in its place, a form of the answer this
 * version cannot read) is dropped and fetched again, so it does not keep the family broken. `kept`: whether the
 * stylesheet is in the cache (failing to keep it is an error when `strict`).
 */
async function familyFaces(g: GFamily, net: boolean, strict = false): Promise<{ faces: Face[]; kept: boolean }> {
  const url = cssUrl(g);
  const cache = await openCache();
  const hit = await fromCache(cache, url);
  if (hit) {
    const faces = neededFaces(await hit.text());
    if (faces.length) return { faces, kept: true };
    await cache!.delete(url).catch(() => false);
  }
  if (!net) throw new Error(`not downloaded: ${url}`);
  const r = await download(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const faces = neededFaces(await r.clone().text());
  if (!faces.length) throw new Error(`no font faces in ${url}`);
  return { faces, kept: await keep(cache, url, r, strict) };
}

/** A response put into the cache: whether it is kept (`strict`: failing to keep it is an error). */
async function keep(cache: Cache | null, url: string, r: Response, strict: boolean): Promise<boolean> {
  if (!cache) { if (strict) throw new Error('no font cache'); return false; }
  try { await cache.put(url, r); return true; } catch (e) { if (strict) throw e; return false; }
}

/**
 * Has this family been downloaded before (usable offline)? Its stylesheet and every file it names are kept. The
 * cache is looked into once a session per family (the font menu asks for the whole list on every key press);
 * `fresh`: looked into anew (the family picked: another tab of the app may have downloaded it since).
 */
export function isGoogleCached(family: string, fresh = false): Promise<boolean> {
  const g = googleFamily(family);
  if (!g) return Promise.resolve(false);
  const key = g.family.toLowerCase();
  // (a family registered in this session is not kept by that alone: the cache may have refused its files, full)
  if (kept.has(key)) return Promise.resolve(true);
  let p = fresh ? undefined : checks.get(key);
  if (!p) {
    p = (async () => {
      const cache = await openCache();
      const css = await fromCache(cache, cssUrl(g));
      if (!cache || !css) return false;
      const faces = neededFaces(await css.text());
      // (one at a time: a stylesheet kept without its files, as 0.9.0 left it on macOS and Linux, stops at the first)
      for (const f of faces) if (!(await fromCache(cache, f.url))) return false;
      return faces.length > 0;
    })().catch(() => false);
    checks.set(key, p);
  }
  return p;
}

/**
 * A face of a family, loaded, the size of its file and whether the file is in the cache: the file from the cache,
 * else (`net`) from the network (kept once it reads as a font; `strict`: failing to keep it is an error). A kept file
 * that does not read as a font is dropped and fetched again.
 */
async function loadFace(family: string, f: Face, net: boolean, strict = false): Promise<{ face: FontFace; bytes: number; kept: boolean }> {
  const load = async (r: Response) => {
    const buf = await r.arrayBuffer();
    const face = new FontFace(family, buf, { style: f.style, weight: f.weight, unicodeRange: f.range || undefined });
    await face.load();
    return { face, bytes: buf.byteLength, kept: true };
  };
  const cache = await openCache();
  const hit = await fromCache(cache, f.url);
  if (hit) {
    try { return await load(hit); } catch { await cache!.delete(f.url).catch(() => false); }
  }
  if (!net) throw new Error(`not downloaded: ${f.url}`);
  const r = await download(f.url);
  if (!r.ok) throw new Error(`${r.status} ${f.url}`);
  const copy = r.clone();
  const loadedFace = await load(r);
  return { ...loadedFace, kept: await keep(cache, f.url, copy, strict) };
}

/**
 * Register a Google family for use. By default only from the cache, with no request to the network (a text layer
 * being drawn, a document being opened): false when the family is not downloaded, or not whole. `net`: the user asked
 * for this family, so what the cache lacks is downloaded (with the user's consent, see `download`). Resolves false
 * when it cannot be loaded. `fresh`: the cache is looked into anew, not as found earlier in the session (see
 * isGoogleCached).
 */
export function ensureGoogleFont(family: string, net = false, fresh = false): Promise<boolean> {
  const g = googleFamily(family);
  if (!g) return Promise.resolve(false);
  const key = g.family.toLowerCase();
  if (loaded.has(key)) return Promise.resolve(true);
  const running = loading.get(key);
  // (a download waits for a load from the cache under way, and goes on from what that found)
  if (running) return running.net || !net ? running.p : running.p.then(ok => ok || ensureGoogleFont(family, true));
  const p = (async () => {
    try {
      // (what the cache holds is looked into once a session: a family that is not there costs a layer drawn many
      // times nothing more)
      if (!net && !(await isGoogleCached(g.family, fresh))) return false;
      const css = await familyFaces(g, net);
      const loadedFaces = await Promise.all(css.faces.map(f => loadFace(g.family, f, net)));
      for (const { face } of loadedFaces) document.fonts.add(face);
      loaded.add(key);
      // (usable offline only when the cache took the stylesheet and every file)
      if (css.kept && loadedFaces.every(f => f.kept)) kept.add(key);
      listeners.forEach(l => l(g.family));
      return true;
    } catch (e) {
      console.warn('PhotoPane: could not load Google font', g.family, e);
      // (whatever the cache was found to hold is looked into again)
      kept.delete(key);
      checks.delete(key);
      return false;
    } finally {
      loading.delete(key);
    }
  })();
  loading.set(key, { p, net });
  return p;
}

/**
 * Download a family into the cache (all its styles), each file checked to read as a font, without registering it:
 * picking it later is instant and works offline.
 */
async function cacheGoogleFont(g: GFamily): Promise<number> {
  const { faces } = await familyFaces(g, true, true);
  let bytes = 0;
  for (const f of faces) bytes += (await loadFace(g.family, f, true, true)).bytes;
  kept.add(g.family.toLowerCase());
  return bytes;
}

/** Of these families, the ones not downloaded yet, or not whole: what "Download all" still has to fetch. */
export async function googleNotCached(families: string[]): Promise<string[]> {
  const cached = await Promise.all(families.map(f => isGoogleCached(f)));
  return families.filter((_, i) => !cached[i]);
}

/**
 * Download many families at once (the font picker's "Download all"), a few at a time. `progress(done, total)`
 * after each family; `cancelled()` stops between families. Returns the families that failed and how much was
 * fetched. A family is kept only whole: one that failed or was not reached is still not downloaded the next time
 * (googleNotCached), and the files of it that did arrive are not fetched again. Without the user's consent nothing is
 * asked of the network and every family fails; with the consent withdrawn part-way (the switch in Settings, in
 * another tab of the app), it stops as when cancelled: the family under way fails, the rest are not tried.
 */
export async function downloadGoogleFonts(families: string[], progress: (done: number, total: number) => void, cancelled: () => boolean): Promise<{ failed: string[]; bytes: number }> {
  const list = families.map(googleFamily).filter((g): g is GFamily => !!g);
  // without Cache Storage nothing would be kept: report every family as failed
  if (googleConsent() !== 'yes' || !(await openCache())) return { failed: list.map(g => g.family), bytes: 0 };
  const failed: string[] = [];
  let next = 0, done = 0, bytes = 0;
  const worker = async () => {
    while (next < list.length && !cancelled() && googleConsent() === 'yes') {
      const g = list[next++];
      try { bytes += await cacheGoogleFont(g); } catch { failed.push(g.family); }
      progress(++done, list.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { failed, bytes };
}

/* ---------- the names in the font menu: pictures kept in the app, nothing from the network ---------- */
/** The name of a family drawn in it: an SVG path at `em` units per em, `width` units wide, the baseline at y = 0. */
export interface NamePreview { em: number; width: number; path: string }
let previews: Promise<Map<string, NamePreview>> | null = null;

/** The drawn names of the catalogue, by family (their data is loaded the first time the font menu opens). */
export function googleNamePreviews(): Promise<Map<string, NamePreview>> {
  previews ??= import('../data/gfontpreviews')
    .then(m => new Map(m.GFONT_PREVIEWS.map(([family, em, width, path]) => [family, { em, width, path }])))
    // (not arrived: asked for again the next time the menu opens)
    .catch(e => { previews = null; throw e; });
  return previews;
}
