/**
 * Cloud AI services as the program uses them: the keys (stored only in the local settings), what an operation costs, what
 * is left on an account and what PhotoPane has spent; and the requests of Topaz Labs (the other services': ai/cloudlist.ts).
 * They are sent to the services directly: from the browser by the page itself, in the desktop app through the system.
 */
import { app } from '../app';
import { t, tn, fmtDollars } from '../i18n';
import { recordSpent, dayKey } from './usage';
import { hasWebGpu } from './models';
import { CLOUD, SERVICES, isCloud, subjectEngines, upscaleEngines, type CloudId, type Service, type SubjectEngine, type UpscaleEngine } from './cloudlist';
import { serviceFetch, unanswered, type CloudCall } from './cloudservice';

export type { CloudId, Service, SubjectEngine, UpscaleEngine } from './cloudlist';
export const NAME = Object.fromEntries(Object.entries(SERVICES).map(([id, s]) => [id, s.name])) as Record<Service, string>;

export class NeedKeyError extends Error {
  /** (see everyFile below) */
  readonly everyFile = true;
  constructor(public service: Service) { super('API key needed: ' + service); }
}

/** Content-aware fill (Edit → Fill and the crop's new area): pieces of the picture, or a local model. */
export type FillMethod = 'patch' | 'migan' | 'lama';

/** (each service's API key under its name: `recraftKey`, `topazKey`) */
export interface AiSettings extends Partial<Record<`${Service}Key`, string>> {
  upscaleEngine?: UpscaleEngine;
  /** Enhance Quality's engine, remembered apart from Upscale's */
  enhanceEngine?: UpscaleEngine;
  subjectEngine?: SubjectEngine;
  /** the service that draws: the area Crop adds, Generative Fill */
  outpaintService?: CloudId;
  /** one method for both places the content-aware fill is chosen in */
  fillMethod?: FillMethod;
  /** the period the settings show PhotoPane's spending for: days, or 'all' */
  usagePeriod?: '7' | '30' | 'all';
}
export const aiSettings = (): AiSettings => (app.settings.ai ||= {});
/** An engine remembered, if it is still there to choose (a service may have closed, or not work in the browser), else `otherwise`. */
const known = <T extends string>(e: T | undefined, engines: T[], otherwise: T) => (e && engines.includes(e) ? e : otherwise);
export const defaultUpscaleEngine = () => known(aiSettings().upscaleEngine, upscaleEngines(), 'local');
/** Enhance Quality remembers its engine apart from Upscale's: a local model until another is chosen there. */
export const defaultEnhanceEngine = () => known(aiSettings().enhanceEngine, upscaleEngines(), 'local');
/** Default to BiRefNet where WebGPU is available, otherwise lighter IS-Net for CPU. */
export const defaultSubjectEngine = () => known(aiSettings().subjectEngine, subjectEngines(), hasWebGpu() ? 'local' : 'localFast');
export const defaultFillMethod = (): FillMethod => {
  const m = aiSettings().fillMethod;
  return m === 'migan' || m === 'lama' ? m : 'patch';
};
export const keyOf = (s: Service) => aiSettings()[`${s}Key`];
export const hasKey = (s: Service) => !!keyOf(s);

async function errorText(r: Response): Promise<string> {
  try {
    const j = await r.clone().json();
    return (Array.isArray(j.errors) ? j.errors.join('; ') : '') || j.message || j.detail || j.error || j.name || r.statusText;
  } catch {
    // a page instead of an answer (a firewall or proxy in front of the service): its HTML is no message
    const text = (await r.text().catch(() => '')).trim();
    // (by its type, or by the markup it starts with: «Invalid value for <body>» is a message, not a page)
    const html = /html/i.test(r.headers.get('content-type') ?? '') || /^<(!doctype|html|head|body|title|div|p|pre|h1|center)\b/i.test(text);
    return (text && !html ? text.slice(0, 200) : '') || r.statusText || `HTTP ${r.status}`;
  }
}

/** A refused request in words: the usual causes by status; what the service said only where it adds something. */
async function failure(r: Response): Promise<Error> {
  const detail = await errorText(r);
  const s = r.status;
  const why = s === 401 ? t('ai.err.key')
    : s === 402 ? t('ai.err.credits')
    : s === 403 ? (/moderat|flag/i.test(detail) ? t('ai.err.moderated') : t('ai.err.access', detail))
    : s === 413 ? t('ai.err.large')
    : s === 429 ? t('ai.err.busy')
    : s >= 500 ? t('ai.err.server')
    : t('ai.err.rejected', detail);
  return everyFile(new Error(`${NAME.topaz}: ${why}`), why === t('ai.err.key') || why === t('ai.err.credits'));
}

/**
 * An error that is not about the picture sent (the key or the account refused, no connection): batch processing
 * stops at it, as every other file would fail the same way.
 */
const everyFile = (e: Error, yes = true) => Object.assign(e, { everyFile: yes });

/** The request, and a failure to reach the service (no connection) in words; `paid`: one that is charged for. */
async function send(path: string, init: RequestInit, paid = false): Promise<Response> {
  let r: Response;
  try { r = await serviceFetch('https://api.topazlabs.com' + path, init); } catch (e) {
    // (the cause kept for the console: the message says only that the service was out of reach)
    console.error(e);
    throw everyFile(new Error(`${NAME.topaz}: ${t(paid ? 'ai.err.networkPaid' : 'ai.err.network')}`));
  }
  if (paid && unanswered(r.status)) throw everyFile(new Error(`${NAME.topaz}: ${t('ai.err.networkPaid')}`));
  if (!r.ok) throw await failure(r);
  return r;
}

/**
 * A paid request's answer is a picture: anything else with a success status (a JSON, a page put in by a proxy) is
 * not taken for one, nor counted as spent.
 */
function expectImage(r: Response) {
  const type = r.headers.get('content-type') ?? '';
  if (/^image\//i.test(type)) return;
  console.error(`PhotoPane: ${NAME.topaz} answered with ${type || 'no type'} instead of a picture`);
  // (batch processing stops at it: the service would answer every other file the same way, and charge for it)
  throw everyFile(new Error(`${NAME.topaz}: ${t('ai.err.answer')}`));
}

async function blobCanvas(b: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(b);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  return c;
}

/* ---------------- money: what is left, what an operation costs, what PhotoPane spent ---------------- */
/**
 * An amount at a service, in what it counts in: Topaz Labs' credits; the others' thousandths of a dollar
 * (CloudService.price), said as its units with the dollars they are, or as dollars. `balance`: to a tenth of a credit.
 */
export function moneyText(s: Service, n: number, balance = false): string {
  if (!isCloud(s)) return tn('ai.credits', n, balance ? 1 : 0);
  const dollars = fmtDollars(n / 1000);
  return CLOUD[s].money === 'units' ? `${tn('ai.units', n)} (${dollars})` : dollars;
}

/** a request that may hang (no answer) given up after a while: for the figures around the work, not the work */
export function within<T>(p: Promise<T>, ms = 8000): Promise<T> {
  let timer = 0;
  const late = new Promise<never>((_, rej) => { timer = window.setTimeout(() => rej(new Error(`timeout ${ms} ms`)), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/**
 * Told of every charge as it is made, in that order, with the key it was made with; `credits` comes when the
 * price is known (`null`: it could not be found out), already recorded by then.
 */
type SpentListener = (s: Service, credits: Promise<number | null>, key: string) => void;
let spentListener: SpentListener | null = null;
export const onSpent = (fn: SpentListener) => { spentListener = fn; };
/** A charge made with `key`: the request counted at once, the credits when known (`price` may still be asked). */
function spent(s: Service, key: string, price: number | Promise<number>) {
  if (typeof price === 'number') { recordSpent(s, price); spentListener?.(s, Promise.resolve(price), key); return; }
  // (the request is counted now, a reload before the price comes keeps it at least; the credits go to its day)
  const day = dayKey();
  recordSpent(s, 0);
  spentListener?.(s, price.then(c => { recordSpent(s, c, false, day); return c; }, () => null), key);
}

/** A call of a listed service with its saved key, what it charges counted. */
export function cloudCall(s: CloudId, signal?: AbortSignal): CloudCall {
  const key = keyOf(s);
  if (!key) throw new NeedKeyError(s);
  return { key, signal, charged: n => spent(s, key, n) };
}

/** What is left on an account, counted as its prices are (moneyText). */
export interface Balance { left: number; reserved: number }
/** Whether the service tells what is left on an account. */
export const tellsBalance = (s: Service) => !isCloud(s) || !!CLOUD[s].balance;

/** What is left on the account of a key: the one saved, or one typed in the settings and not saved yet. */
export async function accountBalance(s: Service, key = keyOf(s)): Promise<Balance> {
  if (!key) throw new NeedKeyError(s);
  if (isCloud(s)) {
    if (!CLOUD[s].balance) throw new Error(`${NAME[s]} does not tell the balance`);
    return { left: await CLOUD[s].balance(key), reserved: 0 };
  }
  const r = await send('/account/v1/credits/balance', { headers: { 'X-API-Key': key, Accept: 'application/json' } });
  const j = await r.json().catch(() => null), left = Number(j?.available_credits);
  if (j == null || !Number.isFinite(left)) throw new Error(`${NAME[s]}: ${t('ai.err.answer')}`);
  return { left, reserved: Number(j.reserved_credits) || 0 };
}

/**
 * The picture of an answer that is charged for by now. One that cannot be read (cut short, damaged) is said to have been
 * paid: asked for again, it is paid for again.
 */
async function paidPicture(r: Response): Promise<HTMLCanvasElement> {
  try { return await blobCanvas(await r.blob()); } catch (e) {
    console.error(e);
    throw new Error(`${NAME.topaz}: ${t('ai.err.paidUnread')}`);
  }
}

/* ---------------- Topaz Labs ---------------- */
export type TopazModel = 'Low Resolution V2' | 'Standard V2' | 'High Fidelity V2';

/**
 * The Topaz model for a picture, as Topaz advises them: Low Resolution for small pictures (web images,
 * thumbnails), High Fidelity for pictures already of good size or sharp (Standard smoothed the fine detail of a
 * good photo), Standard for the soft ones between (an enlarged or blurred picture, where detail is to be made).
 *
 * Sharpness: the fine detail of a central crop (mean |Laplacian| of the luminance) against the same one octave
 * down. Sharp photos give about 0.55–0.65, the same picture enlarged 2× or 4× from a smaller one 0.43–0.45.
 */
export function topazModelFor(c: HTMLCanvasElement): { model: TopazModel; why: 'small' | 'sharp' | 'soft' } {
  const w = c.width, h = c.height;
  if (w * h < 500_000) return { model: 'Low Resolution V2', why: 'small' };
  if (w * h >= 4_000_000) return { model: 'High Fidelity V2', why: 'sharp' };
  const cw = Math.min(w, 1024) & ~1, ch = Math.min(h, 1024) & ~1;
  const t = document.createElement('canvas'); t.width = cw; t.height = ch;
  const g = t.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(c, -((w - cw) >> 1), -((h - ch) >> 1));
  const d = g.getImageData(0, 0, cw, ch).data;
  const L = new Float32Array(cw * ch);
  for (let i = 0; i < cw * ch; i++) L[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  const lap = (a: Float32Array, aw: number, ah: number) => {
    let s = 0, n = 0;
    for (let y = 1; y < ah - 1; y++) for (let x = 1; x < aw - 1; x++) {
      const i = y * aw + x;
      s += Math.abs(4 * a[i] - a[i - 1] - a[i + 1] - a[i - aw] - a[i + aw]); n++;
    }
    return n ? s / n : 0;
  };
  const hw = cw >> 1, hh = ch >> 1, half = new Float32Array(hw * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    const i = 2 * y * cw + 2 * x;
    half[y * hw + x] = (L[i] + L[i + 1] + L[i + cw] + L[i + cw + 1]) / 4;
  }
  const coarse = lap(half, hw, hh);
  const ratio = coarse > 0 ? lap(L, cw, ch) / coarse : 0;
  return ratio >= 0.5 ? { model: 'High Fidelity V2', why: 'sharp' } : { model: 'Standard V2', why: 'soft' };
}

const estimates = new Map<string, Promise<number>>();

/**
 * What Topaz will charge for enlarging an iw × ih picture to ow × oh with a model, in credits: its own estimate
 * (it charges by the size of the result, at a rate of the model). Asked once for each size, model and key.
 */
export function topazEstimate(iw: number, ih: number, ow: number, oh: number, model: TopazModel, key = aiSettings().topazKey): Promise<number> {
  if (!key) return Promise.reject(new NeedKeyError('topaz'));
  const id = [iw, ih, ow, oh, model, key].join('|');
  let p = estimates.get(id);
  if (!p) {
    // (given up after a while, so that one left without an answer is not waited for again and again)
    p = within((async () => {
      const r = await send('/image/v1/estimate', {
        method: 'POST',
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ input_width: iw, input_height: ih, output_width: ow, output_height: oh, model, output_format: 'png' }),
      });
      const j = await r.json().catch(() => null);
      const credits = Number(j?.credits);
      if (j == null || !Number.isFinite(credits)) throw new Error(`Topaz Labs: ${t('ai.err.answer')}`);
      return credits;
    })(), 20_000);
    // (a failed one is asked again next time)
    p.catch(() => estimates.delete(id));
    estimates.set(id, p);
  }
  return p;
}

export async function topazUpscale(image: Blob, iw: number, ih: number, ow: number, oh: number, model: TopazModel): Promise<HTMLCanvasElement> {
  const key = aiSettings().topazKey;
  if (!key) throw new NeedKeyError('topaz');
  // the price is asked meanwhile (the window has usually asked already), with the key the work is charged to; the
  // credits are recorded once it is known, asked once more if the first answer failed
  const price = topazEstimate(iw, ih, ow, oh, model, key);
  price.catch(() => {});
  const fd = new FormData();
  fd.append('image', image, 'image.png');
  fd.append('model', model);
  fd.append('output_width', String(ow));
  fd.append('output_height', String(oh));
  fd.append('output_format', 'png');
  const r = await send('/image/v1/enhance', { method: 'POST', headers: { 'X-API-Key': key, Accept: 'image/png' }, body: fd }, true);
  expectImage(r);
  spent('topaz', key, price.catch(() => topazEstimate(iw, ih, ow, oh, model, key)));
  return paidPicture(r);
}
