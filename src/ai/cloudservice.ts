/**
 * What the cloud AI services have in common: the contract each keeps in a file of its own (ai/recraft.ts, ai/bria.ts;
 * listed in ai/cloudlist.ts), the requests with their refusals in words, and pictures as files. What is done to a
 * picture before it is sent and to the answer after is in ai/cloudops.ts.
 *
 * Nothing here knows the program's settings: the key is given with each call. It goes to the service's own address in a
 * header, never into an address or the console.
 */
import { t } from '../i18n';
import { canvasToBlob, ctx2d } from '../core/util';
import { grayPng } from '../io/graypng';

export type CloudOp = 'removeBg' | 'outpaint' | 'inpaint' | 'upscale';

/** How far a picture is extended on each side, in pixels. */
export interface Sides { left: number; up: number; right: number; down: number }

/** The pictures a service takes for an operation, in pixels, and how large a result it makes of them. */
export interface Limits { minSide: number; maxSide: number; maxPx: number; outSide: number; outPx: number }

export interface CloudCall {
  key: string;
  /** told once the service has done the work and charged for it, whatever becomes of the result here; see CloudService.price */
  charged(amount: number): void;
  /** cancelled before the picture is sent: nothing is; after that the service does the work and charges for it anyway, which is still told */
  signal?: AbortSignal;
}

export interface CloudService {
  name: string;
  /** the page its keys are made on */
  keyPage: string;
  /** offered in the web version too; false: in the desktop app only */
  web: boolean;
  /** its prices and balance are shown in units of its own (1000 to the dollar) or in dollars; see `price` */
  money: 'units' | 'dollars';
  /** how many operations a new account has for nothing */
  free?: number;
  /** the longest description it takes, in characters, and whether it understands English only */
  prompt: { max: number; englishOnly: boolean };
  limits: Record<CloudOp, Limits>;
  /**
   * What it charges for a w × h picture (`scale`: how many times an upscaling enlarges it), a whole number of
   * thousandths of a dollar for every service: added up without rounding, and exactly Recraft's units.
   */
  price(op: CloudOp, w: number, h: number, scale?: number): number;
  /** what is left on the account of a key, in the same thousandths; absent where the service does not tell */
  balance?(key: string): Promise<number>;

  // The requests. The pictures are opaque and within `limits` already (ai/cloudops.ts); the answer is a picture file.
  removeBg(call: CloudCall, picture: HTMLCanvasElement): Promise<Blob>;
  /** `prompt`: empty when nothing was written */
  outpaint(call: CloudCall, picture: HTMLCanvasElement, by: Sides, prompt: string): Promise<Blob>;
  /** `mask`: as large as the picture, white where it is to be drawn anew, black elsewhere */
  inpaint(call: CloudCall, picture: HTMLCanvasElement, mask: HTMLCanvasElement, prompt: string): Promise<Blob>;
  upscale(call: CloudCall, picture: HTMLCanvasElement, scale: 2 | 4): Promise<Blob>;
}

/** The description where one is required and nothing was written: the picture simply goes on. */
export const SCENE = 'the same scene continues naturally, with matching background, lighting, colors, textures and perspective, seamless, without borders or text';

/* ---------------- errors ---------------- */
export type ErrorKind =
  | 'key' | 'access' | 'credits' | 'moderated' | 'large' | 'busy' | 'server' | 'rejected' | 'network' | 'answer'
  /** a paid request was on its way and no answer came, the connection lost or the wait given up (see unanswered): whether it was charged for is not known */
  | 'networkPaid'
  /** the work was taken on, and no result came in time */
  | 'late'
  /** charged for by now, and the picture in the answer cannot be read: cut short, damaged */
  | 'paidUnread'
  /** charged for by now, and the answer holds no picture, or one of other proportions: said in the same words, but every other answer would be such */
  | 'paidAnswer'
  /** charged for by now, and the program could not do its own part with the result, as when memory runs out */
  | 'paidFailed'
  /** the result is made and paid for, but could not be fetched: by the web version, by the desktop app */
  | 'download' | 'downloadApp';

/** about the account, the connection or the service, not the picture: every other picture would fail the same way (and some of them be paid for) */
const EVERY: ErrorKind[] = ['key', 'access', 'credits', 'busy', 'network', 'networkPaid', 'answer', 'late', 'paidAnswer', 'download', 'downloadApp'];

/** A service's refusal or failure in words. `everyFile`: a run over several pictures stops at it (ai/layerrun.ts, io/batch.ts). */
export class CloudError extends Error {
  readonly everyFile: boolean;
  constructor(service: string, readonly kind: ErrorKind, detail = '') {
    super(`${service}: ${t('ai.err.' + (kind === 'paidAnswer' ? 'paidUnread' : kind), detail)}`);
    this.everyFile = EVERY.includes(kind);
  }
}

/* ---------------- requests ---------------- */
export const inTauri = () => !!(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;

/** In the desktop app through the system, past the browser's rules (to the hosts src-tauri/capabilities/default.json allows); in the browser directly. */
export async function serviceFetch(url: string, init: RequestInit): Promise<Response> {
  if (!inTauri()) return fetch(url, init);
  const { fetch: native } = await import('@tauri-apps/plugin-http');
  return native(url, init);
}

export function pause(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const stop = () => { clearTimeout(timer); rej(signal!.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); res(); }, seconds * 1000);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  });
}

/**
 * Waited right before a paid request leaves, its picture made ready, and Cancel looked at after it, in seconds: a click made
 * while the page was busy with that is waiting, and WebKit takes it up only some time after the page is free, up to about
 * 0.2 s on a busy computer. Little beside the seconds the request takes.
 */
export const LAST_CHANCE = 0.3;

/** What a request's errors are said by: the service's name, and what its refusals mean where the status alone does not tell. */
export interface Refusals { name: string; means?(status: number, code: string, detail: string): ErrorKind | null }

const BY_STATUS: Record<number, ErrorKind> = { 401: 'key', 402: 'credits', 403: 'access', 406: 'large', 413: 'large', 429: 'busy' };

/** A refusal in words: the service's own explanation, `detail`, is said only where the cause alone would not help. */
export const refused = (s: Refusals, status: number, code: string, detail: string) =>
  new CloudError(s.name, s.means?.(status, code, detail) ?? BY_STATUS[status] ?? (status >= 500 && status < 600 ? 'server' : 'rejected'), detail);

async function refusal(s: Refusals, r: Response): Promise<CloudError> {
  const body = (await r.text().catch(() => '')).trim();
  let j: any = null;
  try { j = JSON.parse(body); } catch {}
  const e = j?.error ?? j;
  // (a page instead of an answer, from a firewall or a proxy in front of the service: its HTML is no message)
  const plain = j == null && !/^</.test(body) ? body.slice(0, 200) : '';
  return refused(s, r.status, String(e?.code ?? ''), String(e?.details || e?.message || e?.code || plain || r.statusText || `HTTP ${r.status}`));
}

/** What an answer says: its JSON, or null when it is none. The connection lost before it was read to the end is a failure of its own. */
export async function jsonOf(s: Refusals, r: Response): Promise<any> {
  let body: string;
  try { body = await r.text(); } catch (e) { console.error(e); throw new CloudError(s.name, 'network'); }
  try { return JSON.parse(body); } catch { return null; }
}

/**
 * No answer in time, as what stands in front of a service says it (a gateway or Cloudflare; 598 by some proxies): the
 * service itself may have been at work on the request, and charge for it.
 */
export const unanswered = (status: number) => [408, 504, 522, 524, 598].includes(status);

/** The longest wait a service may ask for before it is said to be busy instead, in seconds. */
const LONGEST_WAIT = 60;

/**
 * A request, its refusal or failure thrown as a CloudError. One refused for coming too soon after the others (429) was
 * not carried out, nor paid for: it is sent again after the wait the service asks for, or else each of `waits`
 * (seconds) in turn. Nothing else is repeated here: a paid request might be done and charged twice.
 */
export async function ask(s: Refusals, call: Pick<CloudCall, 'signal'>, url: string, init: RequestInit & { headers: Record<string, string> }, waits: number[]): Promise<Response> {
  // (a key with letters no header can hold, another text pasted for it: the request would fail as if there were no connection)
  if (Object.values(init.headers).some(v => /[^\x20-\x7e]/.test(v))) throw new CloudError(s.name, 'key');
  // (only the paid requests send anything)
  const paid = init.method === 'POST';
  if (paid) await pause(LAST_CHANCE, call.signal);
  for (let i = 0; ; i++) {
    call.signal?.throwIfAborted();
    let r: Response;
    try { r = await serviceFetch(url, init); } catch (e) {
      // (the cause kept for the console: the message says only that the service was out of reach)
      console.error(e);
      throw new CloudError(s.name, paid ? 'networkPaid' : 'network');
    }
    if (r.ok) return r;
    const asked = Number(r.headers.get('retry-after') || NaN), wait = Number.isFinite(asked) ? Math.max(1, asked) : waits[i];
    if (paid && unanswered(r.status)) throw new CloudError(s.name, 'networkPaid');
    if (r.status !== 429 || i >= waits.length || wait > LONGEST_WAIT) throw await refusal(s, r);
    await pause(wait, call.signal);
  }
}

/* ---------------- pictures as files ---------------- */
/** An opaque picture as a file of fewer than `maxBytes`: PNG, exact; when that is too large (a big photo), JPEG at a quality that fits. */
export async function pictureFile(service: string, c: HTMLCanvasElement, maxBytes: number): Promise<Blob> {
  const png = await canvasToBlob(c, 'image/png');
  if (png.size < maxBytes) return png;
  for (const q of [0.95, 0.9, 0.8, 0.65]) {
    const b = await canvasToBlob(c, 'image/jpeg', q);
    if (b.size < maxBytes) return b;
  }
  throw new CloudError(service, 'large');
}

/** A mask, black and white, as a PNG of one grey channel. (A canvas writes red, green and blue, and Recraft refuses such a mask: «must be a grayscale image».) */
export async function maskFile(c: HTMLCanvasElement): Promise<Blob> {
  const { width: w, height: h } = c, d = ctx2d(c).getImageData(0, 0, w, h).data, gray = new Uint8Array(w * h);
  // (black or white and nothing near them, as Recraft asks: some browsers, Brave among them, shift what a page reads from a canvas a little)
  for (let i = 0; i < gray.length; i++) gray[i] = d[i * 4] > 127 ? 255 : 0;
  return new Blob([await grayPng(gray, w, h)], { type: 'image/png' });
}

export async function toBase64(b: Blob): Promise<string> {
  const url = await new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(b);
  });
  return url.slice(url.indexOf(',') + 1);
}

export function fromBase64(s: string, type: string): Blob {
  const bin = atob(s), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
