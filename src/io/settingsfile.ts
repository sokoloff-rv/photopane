/**
 * Settings → Transfer Settings: PhotoPane's settings as a JSON file, to carry them to another computer or keep a copy
 * (ui/settingstransfer.ts writes and reads the file; this module only makes it and checks it, with nothing of the
 * page in it, so that it can be tested on its own).
 *
 * In the file: everything kept in app.settings (the options of the app and of every tool, the remembered values of the
 * windows, Adjust's and the crop's presets, the batch options, the AI engines chosen, the view's toggles; keys a later
 * version adds come along by themselves), the theme, the text size, the language and the recent colours.
 * Never in it: the answer about downloading fonts from Google (a choice made on each device), the tool in hand and the
 * section Learn was last open at (where work stopped, not settings), and, kept elsewhere, the recent files (paths of
 * this computer), where windows and panels were put (this screen's), the record of cloud spending (this computer's)
 * and the downloaded fonts and AI models.
 * The cloud API keys are never in the file as they are: only when asked for, encrypted with a password typed at export
 * (PBKDF2-SHA-256 from the password and a random salt, then AES-GCM), and nothing that would open them is stored.
 */

import { MAX_BRUSH_SIZE } from '../ui/sizecurve';
import { CLOUD, SERVICES, type Service } from '../ai/cloudlist';

export const SETTINGS_FILE_VERSION = 1;
export const SETTINGS_FILE_NAME = 'photopane-settings.json';

/** What of app.settings stays on this device (see above); the API keys go only encrypted, as `apiKeys`. */
const LOCAL_ONLY = ['googleFonts', 'tool', 'guideSection'];
/** The API keys, in app.settings.ai: one for each cloud service there is. */
export type SecretKey = `${Service}Key`;
export const SECRET_KEYS = Object.keys(SERVICES).map(s => `${s}Key` as SecretKey);
export type Secrets = Partial<Record<SecretKey, string>>;
/**
 * A field that holds an API key, by its name: of a service PhotoPane works with or not any more. None of them ever goes
 * into a file in clear text, or is taken from one.
 */
const isKeyField = (k: string) => /key$/i.test(k);

/** The settings as they are loaded: without the keys of services PhotoPane does not work with any more. Whether there were any. */
export function dropOldKeys(settings: Record<string, any>): boolean {
  const old = isObj(settings.ai) ? Object.keys(settings.ai).filter(k => isKeyField(k) && !(SECRET_KEYS as string[]).includes(k)) : [];
  for (const k of old) delete settings.ai[k];
  return old.length > 0;
}

/** The API keys as the file holds them: encrypted, with what is needed to open them given the password. */
export interface EncryptedKeys {
  cipher: 'AES-GCM';
  kdf: 'PBKDF2-SHA-256';
  iterations: number;
  /** base64 */
  salt: string;
  iv: string;
  data: string;
}

export interface SettingsFile {
  app: 'PhotoPane';
  kind: 'settings';
  version: number;
  /** when it was written (ISO 8601) */
  exported: string;
  appVersion: string;
  settings: Record<string, unknown>;
  interface: { theme?: string; textSize?: string; language?: string };
  recentColors: string[];
  apiKeys?: EncryptedKeys;
}

/** What is exported, as the app holds it now. */
export interface SettingsNow {
  settings: Record<string, any>;
  theme: string;
  textSize: string;
  language: string;
  recentColors: string[];
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** An object's own field (not one every object has, as `constructor`). */
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** An object's fields, without `__proto__` (a file's own field of that name would change what the copy is). */
const fields = (o: Record<string, unknown>) => Object.entries(o).filter(([k]) => k !== '__proto__');

/** The API keys there are (non-empty). */
export function secretsOf(settings: Record<string, any>): Secrets {
  const out: Secrets = {};
  const ai = isObj(settings.ai) ? settings.ai : {};
  for (const k of SECRET_KEYS) if (typeof ai[k] === 'string' && ai[k]) out[k] = ai[k];
  return out;
}

/**
 * The file's content. `password`: the API keys go into it encrypted with it (none without one, or when there are no
 * keys). `iterations`: of PBKDF2 (fewer only in tests).
 */
export async function makeSettingsFile(now: SettingsNow, o: { appVersion: string; date?: Date; password?: string; iterations?: number }): Promise<SettingsFile> {
  // (a deep copy: what is written cannot change with the app's settings meanwhile, nor they with it)
  const settings: Record<string, any> = JSON.parse(JSON.stringify(now.settings ?? {}));
  for (const k of LOCAL_ONLY) delete settings[k];
  if (isObj(settings.ai)) {
    for (const k of Object.keys(settings.ai)) if (isKeyField(k)) delete settings.ai[k];
    if (!Object.keys(settings.ai).length) delete settings.ai;
  }
  const file: SettingsFile = {
    app: 'PhotoPane', kind: 'settings', version: SETTINGS_FILE_VERSION,
    exported: (o.date ?? new Date()).toISOString(), appVersion: o.appVersion,
    settings,
    interface: { theme: now.theme, textSize: now.textSize, language: now.language },
    recentColors: [...now.recentColors],
  };
  const secrets = secretsOf(now.settings ?? {});
  // (no encryption here: the keys stay out; never in clear text)
  if (o.password && Object.keys(secrets).length && encryptionAvailable()) file.apiKeys = await encryptKeys(secrets, o.password, o.iterations);
  return file;
}

export const settingsFileText = (f: SettingsFile) => JSON.stringify(f, null, 2) + '\n';

/**
 * The largest settings file, in bytes, that is imported, and so that is exported: a few hundred presets make a few
 * hundred kilobytes; a much larger file is not one of settings, and would not fit the browser's storage of them (a few
 * megabytes).
 */
export const MAX_SETTINGS_FILE = 1024 * 1024;
/** Whether the file's text is small enough to be imported (MAX_SETTINGS_FILE). */
export const settingsFileFits = (text: string) => new TextEncoder().encode(text).length <= MAX_SETTINGS_FILE;

/* ---------------- the API keys, encrypted ---------------- */

/**
 * Whether the keys can be encrypted and decrypted here: WebCrypto's `subtle` is there only in a secure context, and an
 * old system's web view may have none.
 */
export const encryptionAvailable = () => typeof crypto !== 'undefined' && !!crypto?.subtle && typeof crypto.getRandomValues === 'function';

/** Iterations of PBKDF2-SHA-256 for a new file (the number OWASP recommends); a file says its own. */
export const KDF_ITERATIONS = 600_000;
/**
 * What a file may ask for: below, no real protection was meant; above, opening it would keep the app waiting too long
 * (2 000 000 take a few seconds on a slow machine).
 */
const ITERATIONS_RANGE = [10_000, 2_000_000] as const;

const toB64 = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const fromB64 = (s: string): Uint8Array | null => {
  try { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); } catch { return null; }
};

async function aesKey(password: string, salt: Uint8Array, iterations: number, use: KeyUsage): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    base, { name: 'AES-GCM', length: 256 }, false, [use]);
}

export async function encryptKeys(secrets: Secrets, password: string, iterations = KDF_ITERATIONS): Promise<EncryptedKeys> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await aesKey(password, salt, iterations, 'encrypt');
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(secrets))));
  return { cipher: 'AES-GCM', kdf: 'PBKDF2-SHA-256', iterations, salt: toB64(salt), iv: toB64(iv), data: toB64(data) };
}

/**
 * The API keys opened with the password; null when it is not the password they were encrypted with, or the encrypted
 * part was changed or damaged (AES-GCM tells neither apart from the other); 'unavailable' where there is no encryption
 * (encryptionAvailable).
 */
export async function decryptKeys(block: unknown, password: string): Promise<Secrets | null | 'unavailable'> {
  if (!encryptionAvailable()) return 'unavailable';
  if (!isObj(block) || block.cipher !== 'AES-GCM' || block.kdf !== 'PBKDF2-SHA-256') return null;
  const it = block.iterations;
  if (!Number.isInteger(it) || it < ITERATIONS_RANGE[0] || it > ITERATIONS_RANGE[1]) return null;
  const salt = typeof block.salt === 'string' ? fromB64(block.salt) : null;
  const iv = typeof block.iv === 'string' ? fromB64(block.iv) : null;
  const data = typeof block.data === 'string' ? fromB64(block.data) : null;
  if (!salt || salt.length < 8 || !iv || iv.length !== 12 || !data || data.length < 16) return null;
  try {
    const key = await aesKey(password, salt, it, 'decrypt');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, data as BufferSource);
    const parsed = JSON.parse(new TextDecoder().decode(plain));
    const out: Secrets = {};
    if (isObj(parsed)) for (const k of SECRET_KEYS) if (typeof parsed[k] === 'string' && parsed[k]) out[k] = parsed[k];
    return out;
  } catch { return null; }
}

/* ---------------- reading a file ---------------- */

/**
 * `json`: not a readable file of settings (not JSON, or its parts missing); `kind`: a JSON file of something else;
 * `newer`: settings of a later PhotoPane, in a form this one does not know.
 */
export type ReadError = 'json' | 'kind' | 'newer';

export function parseSettingsFile(text: string): { file: SettingsFile } | { error: ReadError } {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return { error: 'json' }; }
  if (!isObj(v) || v.app !== 'PhotoPane' || v.kind !== 'settings') return { error: 'kind' };
  if (!Number.isInteger(v.version) || v.version < 1) return { error: 'json' };
  if (v.version > SETTINGS_FILE_VERSION) return { error: 'newer' };
  if (!isObj(v.settings)) return { error: 'json' };
  return {
    file: {
      app: 'PhotoPane', kind: 'settings', version: v.version,
      exported: typeof v.exported === 'string' ? v.exported : '',
      appVersion: typeof v.appVersion === 'string' ? v.appVersion : '',
      settings: v.settings,
      interface: isObj(v.interface) ? v.interface : {},
      recentColors: Array.isArray(v.recentColors) ? v.recentColors : [],
      apiKeys: v.apiKeys === undefined ? undefined : v.apiKeys,
    },
  };
}

/** What the app knows of itself to check a file against. */
export interface ImportContext {
  /** each tool's options as a new tool has them (their types are the ones taken) */
  toolDefaults: Record<string, Record<string, unknown>>;
  /** an Adjust preset's parameters with their defaults */
  enhanceDefaults: Record<string, unknown>;
  /** what each of them may be, as the Adjust sliders take it (core/adjust.ts ENHANCE_RANGES) */
  enhanceRanges?: Record<string, readonly [number, number]>;
  /** the batch options with their defaults */
  batchDefaults: Record<string, unknown>;
  /** the batch's numbers that must be whole and within a range (io/batch.ts BATCH_RANGES) */
  batchRanges?: Record<string, readonly [number, number]>;
  themes: readonly string[];
  textSizes: readonly string[];
  languages: readonly string[];
}

/** What a file brings, checked: each value of a known setting is of its type or left out. */
export interface ImportedSettings {
  settings: Record<string, any>;
  theme?: string;
  textSize?: string;
  language?: string;
  recentColors?: string[];
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const prim = (v: unknown) => typeof v === 'string' || typeof v === 'boolean' || num(v);
const isRgb = (v: unknown): v is { r: number; g: number; b: number } => isObj(v) && ['r', 'g', 'b'].every(k => num(v[k]) && v[k] >= 0 && v[k] <= 255);

/** A value taken when it is of the default's kind (an RGB colour where the default is one); undefined if not. */
function like(def: unknown, v: unknown): unknown {
  if (num(def)) return num(v) ? v : undefined;
  if (typeof def === 'string' || typeof def === 'boolean') return typeof v === typeof def ? v : undefined;
  if (Array.isArray(def)) return Array.isArray(v) ? v : undefined;
  if (isObj(def)) {
    if (isRgb(def)) return isRgb(v) ? { r: v.r, g: v.g, b: v.b } : undefined;
    return isObj(v) ? v : undefined;
  }
  // (no default to go by: a plain value)
  return prim(v) ? v : undefined;
}

/** The fields of an object of options, each of its default's kind; fields with no default kept if plain values. */
function likeEach(defs: Record<string, unknown>, v: unknown): Record<string, unknown> | undefined {
  if (!isObj(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, x] of fields(v)) {
    const y = has(defs, k) ? like(defs[k], x) : prim(x) ? x : undefined;
    if (y !== undefined) out[k] = y;
  }
  return out;
}

/** A number within [min, max] (a whole one with `whole`), else undefined. */
const within = (min: number, max: number, whole = false) => (v: unknown) =>
  (num(v) && v >= min && v <= max && (!whole || Number.isInteger(v)) ? v : undefined);
const oneOf = (...vs: string[]) => (v: unknown) => (typeof v === 'string' && vs.includes(v) ? v : undefined);
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
const rgb = (v: unknown) => (isRgb(v) ? v : undefined);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : undefined);
const plainObject = (v: unknown) => {
  if (!isObj(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, x] of fields(v)) if (prim(x)) out[k] = x;
  return out;
};

const FMTS = ['psd', 'png', 'jpeg', 'webp', 'pdf'];
/** a quality in percent, as Save and Export take it (a whole number, io/files.ts qualityFor) */
const QUALITY = within(1, 100, true);
/** a picture's side in pixels, as New Document and Image Size take it */
const SIZE = within(1, 30000, true);
/** a crop ratio's number, as the options bar takes it (and a size in pixels, which must be whole besides) */
const CROP_NUM = [0.01, 30000] as const;
const CROP_RATIO = within(...CROP_NUM);
/** New Document's backgrounds (ui/docdialogs.ts): another leaves its list with nothing chosen */
const NEW_DOC_BG = oneOf('white', 'black', 'transparent', 'bgcolor');
/** the engines of the AI commands (one that does not work where the file is imported is passed over there) */
const UPSCALE = ['local', 'localPhoto', ...Object.keys(SERVICES)];
const SEL_MODES = ['new', 'add', 'subtract', 'intersect'];
const TONE_RANGES = ['shadows', 'midtones', 'highlights'];
/**
 * Tool options that take one of a few values (the options bar's buttons and lists); another value is left out, and the
 * tool keeps its default (a shape of an unknown kind drew nothing).
 */
export const TOOL_CHOICES: Record<string, Record<string, readonly string[]>> = {
  shape: { kind: ['rect', 'ellipse', 'triangle', 'line'], layer: ['current', 'new'] },
  marquee: { shape: ['rect', 'ellipse'], mode: SEL_MODES },
  lasso: { type: ['free', 'poly', 'magnetic'], mode: SEL_MODES },
  wand: { mode: SEL_MODES },
  gradient: { type: ['linear', 'radial'], colors: ['fgbg', 'fgtr'] },
  text: { align: ['left', 'center', 'right'] },
  dodge: { range: TONE_RANGES },
  burn: { range: TONE_RANGES },
  replace: { sampling: ['once', 'continuous'] },
  crop: { fill: ['transparent', 'bg', 'content', 'ai'], customKind: ['ratio', 'px'] },
};
/** a brush's size: 1 to the largest, as in the options bar */
const BRUSH = { size: [1, MAX_BRUSH_SIZE], hardness: [0, 100] } as const;
const PERCENT = [1, 100] as const;
/**
 * Tool options that are numbers, each with the range its options bar takes; a number outside is left out, and the tool
 * keeps its default (a crop of -3 : 2 cut the picture to a transparent strip 1 px high, a brush of 1000000 px filled
 * the layer at one click).
 */
export const TOOL_RANGES: Record<string, Record<string, readonly [number, number]>> = {
  marquee: { feather: [0, 250] },
  lasso: { feather: [0, 250] },
  wand: { tolerance: [0, 255] },
  bucket: { tolerance: [0, 255], opacity: PERCENT },
  gradient: { opacity: PERCENT },
  eyedropper: { sample: [1, 5] },
  brush: { ...BRUSH, opacity: PERCENT, flow: PERCENT },
  eraser: { ...BRUSH, opacity: PERCENT, flow: PERCENT },
  stamp: { ...BRUSH, opacity: PERCENT, flow: PERCENT },
  heal: BRUSH,
  replace: { ...BRUSH, strength: PERCENT, tolerance: PERCENT },
  blur: { ...BRUSH, strength: PERCENT },
  sharpen: { ...BRUSH, strength: PERCENT },
  smudge: { ...BRUSH, strength: PERCENT },
  dodge: { ...BRUSH, strength: PERCENT },
  burn: { ...BRUSH, strength: PERCENT },
  // (leading as a fraction: the field's 50–2000 %)
  text: { size: [1, MAX_BRUSH_SIZE], leading: [0.5, 20], tracking: [-200, 1000], weight: [100, 900] },
  shape: { strokeWidth: [0, 500], radius: [0, 2000] },
  // (a ratio to two decimals, or a size in pixels up to 30000, as Image Size takes)
  crop: { customW: CROP_NUM, customH: CROP_NUM },
};

/**
 * The settings this version reads, each with its check: the value as taken, or undefined (left out: the app then
 * uses its default). Settings not listed (a later version's) are taken as they are: nothing here reads them.
 */
const KNOWN: Record<string, (v: unknown, c: ImportContext) => unknown> = {
  tools: (v, c) => {
    if (!isObj(v)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [id, defs] of Object.entries(c.toolDefaults)) {
      const o = likeEach(defs, v[id]);
      if (!o) continue;
      for (const [k, vs] of Object.entries(TOOL_CHOICES[id] ?? {})) if (has(o, k) && !vs.includes(o[k] as string)) delete o[k];
      // (a crop size in pixels is whole, as the options bar rounds it: 640.5 × 0.5 px gave the picture a size it could
      // not be saved with as PSD; with one side wrong the size is left out, and the tool keeps its 3 : 2)
      if (id === 'crop' && o.customKind === 'px' && [o.customW, o.customH].some(x => x !== undefined && SIZE(x) === undefined)) {
        delete o.customKind; delete o.customW; delete o.customH;
      }
      for (const [k, [min, max]] of Object.entries(TOOL_RANGES[id] ?? {})) if (has(o, k) && within(min, max)(o[k]) === undefined) delete o[k];
      out[id] = o;
    }
    return out;
  },
  fg: rgb, bg: rgb, fillColor: rgb, strokeColor: rgb,
  overscroll: bool, wheelZoom: bool, gpu: bool, snap: bool, rulers: bool, showGuides: bool, layerEdges: bool,
  autoUpdate: bool, keepExif: bool, transformKeepRatio: bool, fltKeepAlpha: bool,
  // (each number within what its window takes: a value outside could not be typed there, and one way off, as a
  // size or a quality, would make the picture, or the file saved over the original, of another size or quality)
  historySteps: within(10, 200, true),
  gaussR: within(0.1, 250), rotAngle: within(0, 360), strokeW: within(1, 250), jpegQuality: QUALITY,
  checker: oneOf('light', 'medium', 'dark'),
  resample: oneOf('auto', 'bicubic', 'bilinear', 'nearest'),
  sizeUnit: oneOf('px', 'cm'),
  saveFmt: oneOf(...FMTS), exportFmt: oneOf(...FMTS),
  fillSrc: v => (typeof v === 'string' ? v : undefined),
  strokePos: oneOf('inside', 'center', 'outside'),
  quality: v => {
    if (!isObj(v)) return undefined;
    const out: Record<string, number> = {};
    for (const f of FMTS) if (QUALITY(v[f]) !== undefined) out[f] = v[f];
    return out;
  },
  newDoc: v => (isObj(v) && SIZE(v.w) !== undefined && SIZE(v.h) !== undefined && NEW_DOC_BG(v.bg) !== undefined ? { w: v.w, h: v.h, bg: v.bg } : undefined),
  // (a value its slider cannot give is left out, as one of the wrong type: the preset then has the default there.
  // Exposure −1000 turned the pictures of a batch, which shows no preview, black, over the originals perhaps)
  adjustPresets: (v, c) => Array.isArray(v)
    ? v.filter(p => isObj(p) && typeof p.name === 'string' && p.name && isObj(p.p))
      .map(p => ({ name: p.name, p: { ...c.enhanceDefaults, ...Object.fromEntries(fields(p.p).filter(([k, x]) => has(c.enhanceDefaults, k) && like(c.enhanceDefaults[k], x) !== undefined
        && (!c.enhanceRanges || !has(c.enhanceRanges, k) || within(...c.enhanceRanges[k])(x) !== undefined))) } }))
    : undefined,
  cropPresets: v => Array.isArray(v)
    // (a size in whole pixels up to 30000, a ratio's numbers as the options bar takes them: a preset of 0.4 × 0.4 px
    // or 0.0001 : 1000 cut the picture to a size it could not be saved with, or to a strip)
    ? v.filter(p => isObj(p) && (p.kind === 'ratio' || p.kind === 'px') && [p.w, p.h].every(x => (p.kind === 'px' ? SIZE(x) : CROP_RATIO(x)) !== undefined)
      && (p.name === undefined || typeof p.name === 'string'))
      .map(p => (p.name === undefined ? { kind: p.kind, w: p.w, h: p.h } : { kind: p.kind, w: p.w, h: p.h, name: p.name }))
    : undefined,
  batch: (v, c) => {
    const o = likeEach(c.batchDefaults, v);
    // (a long side or a quality the window cannot give is left out: the batch then uses its default)
    if (o) for (const [k, [min, max]] of Object.entries(c.batchRanges ?? {})) if (has(o, k) && within(min, max, true)(o[k]) === undefined) delete o[k];
    return o;
  },
  ai: v => {
    if (!isObj(v)) return undefined;
    const checks: Record<string, (x: unknown) => unknown> = {
      upscaleEngine: oneOf(...UPSCALE), enhanceEngine: oneOf(...UPSCALE),
      subjectEngine: oneOf('local', 'localFast', ...Object.keys(CLOUD)), outpaintService: oneOf(...Object.keys(CLOUD)),
      fillMethod: oneOf('patch', 'migan', 'lama'),
      usagePeriod: oneOf('7', '30', 'all'),
    };
    const out: Record<string, unknown> = {};
    for (const [k, x] of fields(v)) {
      // (the keys come only from the encrypted part, never from here)
      if (isKeyField(k)) continue;
      const y = has(checks, k) ? checks[k](x) : prim(x) ? x : undefined;
      if (y !== undefined) out[k] = y;
    }
    return out;
  },
  // (each filter's parameters as plain values; checked against the filter's defaults and ranges where the filter
  // reads them, see checkedParams)
  filters: v => {
    if (!isObj(v)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [k, x] of fields(v)) {
      if (!isObj(x)) continue;
      const o: Record<string, unknown> = {};
      for (const [f, y] of fields(x)) if (prim(y) || (Array.isArray(y) && y.length <= 4 && y.every(num))) o[f] = Array.isArray(y) ? [...y] : y;
      out[k] = o;
    }
    return out;
  },
  applyImageLast: plainObject,
  enhanceFolded: strings,
  hiddenTools: strings,
};

/** The settings of a file, checked (see KNOWN), and its theme, text size, language and recent colours if valid. */
export function readSettingsFile(file: SettingsFile, c: ImportContext): ImportedSettings {
  const settings: Record<string, any> = {};
  for (const [k, v] of fields(file.settings)) {
    if (LOCAL_ONLY.includes(k) || v === undefined || v === null) continue;
    // (a selection command's remembered radius: Feather, Expand, Contract, Smooth)
    const check = has(KNOWN, k) ? KNOWN[k] : (/^sel_\w+$/.test(k) ? within(1, 500) : null);
    const y = check ? check(v, c) : v;
    if (y !== undefined) settings[k] = y;
  }
  const ui = file.interface;
  const pick = (v: unknown, of: readonly string[]) => (typeof v === 'string' && of.includes(v) ? v : undefined);
  return {
    settings,
    theme: pick(ui.theme, c.themes),
    textSize: pick(ui.textSize, c.textSizes),
    language: pick(ui.language, c.languages),
    recentColors: Array.isArray(file.recentColors)
      ? file.recentColors.filter(x => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x)).slice(0, 14)
      : undefined,
  };
}

/* ---------------- reading a file of the desktop app ---------------- */

/** A file open for reading (the desktop app's FileHandle). */
export interface ReadableFile {
  /** reads into `buf`: how many bytes it got, or null (or 0) at the end of the file */
  read(buf: Uint8Array): Promise<number | null>;
  close(): Promise<void>;
}

/**
 * At most `max` bytes from the start of a file, never more read: a file larger than a limit is told by asking for one
 * byte more than the limit, without reading all of it into memory first. The file is closed.
 */
export async function readAtMost(file: ReadableFile, max: number): Promise<Uint8Array> {
  const buf = new Uint8Array(max);
  let n = 0;
  try {
    while (n < max) {
      const got = await file.read(buf.subarray(n));
      if (!got) break;
      n += got;
    }
  } finally { await file.close().catch(() => {}); }
  return buf.subarray(0, n);
}

/* ---------------- remembered parameters ---------------- */

/** What a remembered parameter may be: a number within [min, max] (each number of a list too), or one of some words. */
export type ParamRange = readonly [number, number] | readonly string[];

/**
 * Parameters remembered in the settings (a filter's), read so that a value of the wrong kind or out of range cannot
 * break what uses them: each field of the defaults is taken from `stored` only when it is of the default's kind (a
 * finite number, a string, a boolean, a list of as many finite numbers) and within its `ranges` entry if it has one;
 * otherwise the default. Fields the defaults do not have are left out. A new object; `stored` is not changed.
 */
export function checkedParams<T extends object>(def: T, stored: unknown, ranges: Record<string, ParamRange> = {}): T {
  const out: Record<string, unknown> = { ...(def as Record<string, unknown>) };
  if (!isObj(stored)) return out as T;
  const inRange = (k: string, x: unknown) => {
    const r = ranges[k];
    if (!r) return true;
    return typeof r[0] === 'number' ? num(x) && x >= (r[0] as number) && x <= (r[1] as number) : (r as readonly string[]).includes(x as string);
  };
  for (const [k, d] of Object.entries(def)) {
    if (!has(stored, k)) continue;
    const v = stored[k];
    let ok: boolean;
    if (num(d)) ok = num(v);
    else if (typeof d === 'string' || typeof d === 'boolean') ok = typeof v === typeof d;
    else if (Array.isArray(d)) ok = Array.isArray(v) && v.length === d.length && v.every(x => num(x) && inRange(k, x));
    else ok = false;
    if (ok && (Array.isArray(v) || inRange(k, v))) out[k] = Array.isArray(v) ? [...v] : v;
  }
  return out as T;
}

/* ---------------- applying ---------------- */

/**
 * The user's own lists merged, not replaced: the file's items are added, one with the same name (or, unnamed, the same
 * value) taking the place of this device's, and this device's other items kept (an import never deletes a preset).
 * `same`: what makes two items one and the same (by default their key): items of the file that differ by it are all
 * kept, though their keys match; each takes the place of one of this device's items with its key, or is added.
 */
export function mergeLists<T>(local: unknown, incoming: T[] | undefined, key: (x: T) => string, same: (x: T) => string = key): T[] | undefined {
  const mine = Array.isArray(local) ? (local as T[]) : [];
  if (!incoming) return mine.length ? [...mine] : undefined;
  const out = [...mine];
  // (looked up in maps: a hand-made file may hold tens of thousands of items)
  // where each item is in the list, by what makes it the same; this device's items by key, not taken yet
  const at = new Map<string, number>(), mineAt = new Map<string, number[]>();
  out.forEach((y, i) => {
    const s = same(y), k = key(y);
    if (!at.has(s)) at.set(s, i);
    const list = mineAt.get(k);
    if (list) list.push(i); else mineAt.set(k, [i]);
  });
  // (one of this device's items the file has as it is stays its own: not replaced by another of its key)
  const taken = new Set<number>();
  for (const x of incoming) { const i = at.get(same(x)); if (i !== undefined) taken.add(i); }
  const put = (x: T, i: number) => {
    const was = same(out[i]);
    if (at.get(was) === i) at.delete(was);
    out[i] = x;
    at.set(same(x), i);
    taken.add(i);
  };
  for (const x of incoming) {
    const s = same(x), i = at.get(s);
    if (i !== undefined) { put(x, i); continue; }
    const free = mineAt.get(key(x));
    while (free?.length && taken.has(free[0])) free.shift();
    const j = free?.shift();
    if (j !== undefined) put(x, j);
    else { at.set(s, out.length); out.push(x); }
  }
  return out;
}

/** The lists merged on import (mergeLists), with what tells their items apart. */
export const MERGED_LISTS: Record<string, (x: any) => string> = {
  adjustPresets: (p: { name: string }) => p?.name,
  cropPresets: (p: { kind: string; w: number; h: number; name?: string }) => (p?.name ? 'n:' + p.name : `v:${p?.kind}:${p?.w}:${p?.h}`),
};
/**
 * What makes two items of a merged list the same one, where it is more than the key: two crop presets of one name
 * and different sizes are two presets (as the Crop tool tells them apart).
 */
export const MERGED_SAME: Record<string, (x: any) => string> = {
  cropPresets: (p: { kind: string; w: number; h: number; name?: string }) => `${p?.kind}:${p?.w}:${p?.h}:${p?.name || ''}`,
};

/**
 * The settings written to the storage, true once they are there. False when they do not fit (the browser's storage
 * for the app is a few megabytes) or the storage refuses: the old ones are then still there, as they were.
 */
export function storeSettings(storage: Pick<Storage, 'setItem'>, key: string, settings: Record<string, unknown>): boolean {
  try { storage.setItem(key, JSON.stringify(settings)); return true; } catch { return false; }
}
