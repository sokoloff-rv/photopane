/**
 * Bria (docs.bria.ai), charged in dollars for each picture. The answer holds a temporary address of the result, on another
 * host: it is fetched at once, without the key. One request a picture, held open until the result is ready (`sync`);
 * the upscaler has no such mode and is asked for its result from time to time.
 */
import { CloudError, SCENE, ask, inTauri, jsonOf, pause, pictureFile, refused, serviceFetch, toBase64, type CloudCall, type CloudService, type Limits, type Refusals } from './cloudservice';

const BASE = 'https://engine.prod.bria-api.com/v2';
/** 12 MB: said of its product pictures, nothing is said of the others */
const MAX_BYTES = 12_000_000;
/** ten requests a minute on the free plan: a minute at most, and it is clear again */
const WAITS = [10, 20, 35];
/** The upscaler: asked every 7 s, so that ten requests a minute are enough, for 5 minutes; a large picture takes about a minute. */
const POLL = 7, POLLS = 43;

const errors: Refusals = {
  name: 'Bria',
  means: (status, _code, detail) => (status < 500 && /moderat/i.test(detail) ? 'moderated'
    : status === 403 && /credit|quota|billing|balance|spend|limit (reached|exceeded)/i.test(detail) ? 'credits' : null),
};

const auth = (key: string) => ({ api_token: key });

/**
 * The answer about work taken on (`id`), once it is ready. Asked for after a Cancel too: the work is paid for, which is to
 * be counted. A connection lost meanwhile does not lose the work: it is asked about until the time is out (counted in
 * questions, not by the clock: a computer asleep for a while asks on).
 */
async function finished(key: string, id: string): Promise<any> {
  let lost = false;
  for (let i = 0; i < POLLS; i++) {
    await pause(POLL);
    lost = false;
    try {
      // (by its number, not by the address in the answer: the key goes only where it is meant to)
      const j = await jsonOf(errors, await ask(errors, {}, `${BASE}/status/${encodeURIComponent(id)}`, { headers: auth(key) }, WAITS.slice(0, 1)));
      if (j && j.status !== 'IN_PROGRESS') return j;
    } catch (e) {
      if (!(e instanceof CloudError) || !['network', 'server', 'busy'].includes(e.kind)) throw e;
      lost = e.kind === 'network';
    }
  }
  throw new CloudError(errors.name, lost ? 'networkPaid' : 'late');
}

/** The result from its temporary address, tried three times: it is made and paid for by now. */
async function download(address: string): Promise<Blob> {
  const init: RequestInit = { credentials: 'omit', referrerPolicy: 'no-referrer' };
  // (the desktop app too tries as a page does, which works from any host that lets pages read it; then past the browser's
  // rules, which it is allowed for the host the documentation's examples of results are on, temp.bria.ai)
  const ways = inTauri() ? [fetch, serviceFetch] : [fetch];
  for (const wait of [2, 5, 0]) {
    for (const get of ways) {
      try {
        const r = await get(address, { ...init });
        if (r.ok) return await r.blob();
        console.error(`PhotoPane: Bria's result answered ${r.status}`);
      } catch (e) { console.error(e); }
    }
    if (wait) await pause(wait);
  }
  throw new CloudError(errors.name, inTauri() ? 'downloadApp' : 'download');
}

async function make(call: CloudCall, path: string, price: number, files: Record<string, HTMLCanvasElement>, fields: Record<string, unknown>): Promise<Blob> {
  const body: Record<string, unknown> = { ...fields };
  for (const [name, c] of Object.entries(files)) body[name] = await toBase64(await pictureFile(errors.name, c, MAX_BYTES));
  const r = await ask(errors, call, BASE + path, { method: 'POST', headers: { ...auth(call.key), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, WAITS);
  let j: any;
  try {
    j = await jsonOf(errors, r).catch(() => { throw new CloudError(errors.name, 'paidUnread'); });
    if (!j?.result?.image_url && !j?.error && j?.request_id) j = await finished(call.key, String(j.request_id));
  } catch (e) {
    // (taken on, and not known to have failed: counted as paid for)
    call.charged(price);
    throw e;
  }
  if (j?.error) throw refused(errors, Number(j.error.code), '', String(j.error.details || j.error.message || ''));
  const address = j?.result?.image_url;
  if (typeof address !== 'string' || !address.startsWith('https://')) throw new CloudError(errors.name, 'answer');
  call.charged(price);
  // (cancelled meanwhile: nobody waits for the result)
  call.signal?.throwIfAborted();
  return download(address);
}

/** Only the upscaler's sizes and the largest extended picture are documented; the other limits here are cautious guesses. */
const INPUT: Limits = { minSide: 64, maxSide: Infinity, maxPx: 16_777_216, outSide: Infinity, outPx: 25_000_000 };

export const bria: CloudService = {
  name: errors.name,
  keyPage: 'https://platform.bria.ai/organization-management/api-keys',
  // (whether a page may read the results is decided by their host: false leaves Bria to the desktop app)
  web: true,
  money: 'dollars',
  free: 100,
  prompt: { max: 600, englishOnly: true },
  limits: { removeBg: INPUT, outpaint: INPUT, inpaint: INPUT, upscale: { ...INPUT, minSide: 256, outPx: 70_000_000 } },
  // (the price list, bria.ai/pricing; the background by RMBG 3.0, bria.ai/rmbg; the upscaler, for every started 24 MP of
  // the result)
  price: (op, w, h, scale = 1) => (op === 'removeBg' ? 18 : op === 'upscale' ? 64 * Math.ceil(w * h * scale * scale / 24_000_000) : 32),
  removeBg: (call, image) => make(call, '/image/edit/remove_background', bria.price('removeBg', 0, 0), { image }, { model: 'RMBG3', sync: true }),
  // (without a description Bria writes one by the picture itself)
  outpaint: (call, image, by, prompt) => make(call, '/image/edit/expand', bria.price('outpaint', 0, 0), { image }, {
    canvas_size: [by.left + image.width + by.right, by.up + image.height + by.down],
    original_image_size: [image.width, image.height], original_image_location: [by.left, by.up], ...(prompt && { prompt }), sync: true,
  }),
  inpaint: (call, image, mask, prompt) => make(call, '/image/edit/gen_fill', bria.price('inpaint', 0, 0), { image, mask }, { prompt: prompt || SCENE, sync: true }),
  upscale: (call, image, scale) => make(call, '/image/upscale/exact', bria.price('upscale', image.width, image.height, scale), { image }, { upscale_factor: scale }),
};
