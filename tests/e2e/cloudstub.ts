/**
 * The cloud AI services stood in for in the page (nothing reaches the network): Recraft, Bria and Topaz Labs answer in
 * their own ways (addresses, fields, refusals, prices), and every paid request is kept with what was on its picture.
 *
 * The answers: an upscaler gives a green picture, a background remover keeps the left half, what is drawn anew is green
 * too; the rest of a picture extended comes back a shade lighter, as services redraw it, and that of one filled as it was sent, as
 * their documentation says of it (but 'shade'). Recraft refuses a mask that is not a grey picture, as it does (#13715).
 */
import type { Locator, Page } from '@playwright/test';

export type Cloud = 'recraft' | 'bria' | 'topaz';
/**
 * How a paid request ends. 'shade': a picture filled comes back 20 levels lighter all over, the new part too; 'blank': a background remover finds nothing; 'whole': it takes all of it for the subject; 'broken': charged for, but no picture can be read
 * from it; 'cut': charged for, the connection lost while the answer comes; 'wait': answered once `go` is called, as it says; 'key',
 * 'credits', 'moderated', 'busy', 'server', 'offline': refused, as the service says it; 'lost': made, but not to be fetched.
 */
export type Outcome = 'ok' | 'shade' | 'blank' | 'whole' | 'broken' | 'cut' | 'wait' | 'key' | 'credits' | 'moderated' | 'busy' | 'server' | 'offline' | 'lost';
export interface Request {
  service: Cloud; op: 'removeBg' | 'outpaint' | 'inpaint' | 'upscale';
  url: string; method: string; headers: Record<string, string>;
  /** the fields besides the pictures */
  fields: Record<string, unknown>;
  /** the picture sent: its size, and the colour a quarter down its middle */
  w: number; h: number; color: number[];
  /** of a part to be filled: the size of the mask, the box around its white pixels, and how many it has that are neither black nor white */
  mask?: { w: number; h: number; box: { x: number; y: number; w: number; h: number }; gray: number };
}
interface Stub { requests: Request[]; pictures: HTMLCanvasElement[]; masks: HTMLCanvasElement[]; others: { url: string; headers: Record<string, string> }[]; plan: Outcome[]; left: Record<string, number>; go: (how?: Outcome) => void }

export const KEYS = { recraftKey: 'rc-test-key', briaKey: 'br-test-key', topazKey: 'tz-test-key' };
export const GREEN = [20, 180, 90, 255];

/**
 * Stands in for the services from now on, with an account that has 1000 units (100 credits) and the keys saved. `plan`: how the paid
 * requests end, in their order (those after it are answered). `desktop`: as in the desktop app, whose requests go through
 * the system (the page asks for them with its bridge).
 */
export function standIn(page: Page, plan: Outcome[] = [], o: { desktop?: boolean } = {}) {
  return page.evaluate(([plan, KEYS, desktop]) => {
    const w = window as unknown as { cloud: Stub; realFetch?: typeof fetch; __TAURI_INTERNALS__?: unknown };
    const real = w.realFetch ??= window.fetch.bind(window);
    const c: Stub = w.cloud = { requests: [], pictures: [], masks: [], others: [], plan: [...plan], left: { recraft: 1000, topaz: 100 }, go: () => {} };
    const settings = window.__photopane.app.settings as { ai?: Record<string, unknown> };
    settings.ai = { ...settings.ai, ...KEYS };
    const canvas = (cw: number, ch: number) => { const k = document.createElement('canvas'); k.width = cw; k.height = ch; return k; };
    const blobOf = (k: HTMLCanvasElement) => new Promise<Blob>(res => k.toBlob(b => res(b!), 'image/png'));
    const base64 = async (b: Blob) => window.__photopane.base64(new Uint8Array(await b.arrayBuffer()));
    const pictureOf = async (b: Blob) => { const bmp = await createImageBitmap(b), k = canvas(bmp.width, bmp.height); k.getContext('2d', { willReadFrequently: true })!.drawImage(bmp, 0, 0); return k; };
    /** results behind an address, by it */
    const results = new Map<string, Blob>();
    const OPS: Record<string, Request['op']> = {
      '/images/removeBackground': 'removeBg', '/images/outpaint': 'outpaint', '/images/inpaint': 'inpaint', '/images/crispUpscale': 'upscale',
      '/image/edit/remove_background': 'removeBg', '/image/edit/expand': 'outpaint', '/image/edit/gen_fill': 'inpaint', '/image/upscale/exact': 'upscale',
      '/image/v1/enhance': 'upscale',
    };
    const UNITS = { removeBg: 10, outpaint: 40, inpaint: 40, upscale: 4 };

    const answer = async (url: string, method: string, headers: Record<string, string>, body: FormData | string | null): Promise<Response> => {
      if (results.has(url)) { c.others.push({ url, headers }); return new Response(results.get(url)!); }
      const service = url.includes('recraft') ? 'recraft' : url.includes('bria') ? 'bria' : 'topaz';
      const path = new URL(url).pathname.replace(/^\/v[12](?=\/(images?|users|status)\/)/, ''), op = OPS[path];
      if (!op) {
        c.others.push({ url, headers });
        if (path === '/users/me') return Response.json({ id: 'x', email: 'x@example.com', name: 'x', credits: c.left.recraft });
        if (path === '/account/v1/credits/balance') return Response.json({ available_credits: c.left.topaz, reserved_credits: 0 });
        if (path === '/image/v1/estimate') return Response.json({ credits: 3 });
        if (path.startsWith('/status/')) return Response.json({ status: 'COMPLETED', request_id: 'r', result: { image_url: 'https://temp.bria.ai/' + path.slice(8) } });
        throw new TypeError('no such address: ' + url);
      }
      let fields: Record<string, any>, file: Blob, maskFile: Blob | null = null;
      if (typeof body === 'string') {
        const { image, mask, ...rest } = JSON.parse(body);
        fields = rest; file = new Blob([window.__photopane.bytes(image) as BlobPart]);
        if (mask) maskFile = new Blob([window.__photopane.bytes(mask) as BlobPart]);
      } else {
        const all = [...body!.entries()];
        fields = Object.fromEntries(all.filter(([, v]) => typeof v === 'string'));
        file = all.find(([k, v]) => typeof v !== 'string' && k !== 'mask')![1] as Blob;
        maskFile = body!.get('mask') as Blob | null;
      }
      // (all of it read before the request is counted: one that waits can be answered at once then)
      const mask = maskFile && await pictureOf(maskFile), k = await pictureOf(file), g = k.getContext('2d', { willReadFrequently: true })!;
      c.requests.push({ service, op, url, method, headers, fields, w: k.width, h: k.height, color: [...g.getImageData(k.width >> 1, k.height >> 2, 1, 1).data] });
      const copy = canvas(k.width, k.height);
      copy.getContext('2d', { willReadFrequently: true })!.drawImage(k, 0, 0);
      c.pictures.push(copy);
      if (mask) {
        const px = mask.getContext('2d')!.getImageData(0, 0, mask.width, mask.height).data;
        let x0 = mask.width, y0 = mask.height, x1 = -1, y1 = -1, gray = 0;
        for (let i = 0, p = 0; i < px.length; i += 4, p++) {
          const v = px[i], x = p % mask.width, y = (p - x) / mask.width;
          if (px[i + 1] !== v || px[i + 2] !== v || px[i + 3] !== 255 || (v && v !== 255)) gray++;
          if (v) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        }
        c.masks.push(mask);
        c.requests.at(-1)!.mask = { w: mask.width, h: mask.height, box: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, gray };
      }
      // (a PNG says in its header how deep it is and whether it has colour)
      const head = maskFile && new Uint8Array(await maskFile.slice(0, 26).arrayBuffer());
      if (service === 'recraft' && head && (head[24] !== 8 || head[25] !== 0)) return Response.json({ code: 'invalid_image', message: 'Mask must be a grayscale image.' }, { status: 400 });
      let what = c.plan.shift() ?? 'ok';
      if (what === 'wait') what = await new Promise<Outcome>(res => { c.go = (how = 'ok') => res(how); });
      if (what === 'offline') throw new TypeError('Failed to fetch');
      const recraft = service === 'recraft';
      const refuse = (status: number, code: string, message: string, h?: HeadersInit) => (recraft
        ? Response.json({ code, message }, { status, headers: h }) : Response.json(service === 'bria' ? { request_id: 'r', error: { code: status, message, details: message } } : { errors: [message] }, { status, headers: h }));
      if (what === 'key') return recraft ? new Response('request unauthorized', { status: 401 }) : refuse(401, '', 'Unauthorized');
      if (what === 'credits') return recraft ? refuse(400, 'not_enough_credits', '') : refuse(402, '', 'Payment required');
      if (what === 'moderated') return recraft ? refuse(400, 'prompt_is_improper', '') : refuse(service === 'bria' ? 422 : 403, '', 'Failed content moderation');
      if (what === 'busy') return refuse(429, 'rate_limit_exceeded', 'too many requests', { 'retry-after': '3600' });
      if (what === 'server') return refuse(500, 'internal', 'stand-in');
      // the work
      let out: HTMLCanvasElement;
      const green = (cw: number, ch: number) => { const x = canvas(cw, ch), xg = x.getContext('2d')!; xg.fillStyle = 'rgb(20,180,90)'; xg.fillRect(0, 0, cw, ch); return x; };
      if (op === 'removeBg') { out = k; if (what !== 'whole') g.clearRect(what === 'blank' ? 0 : k.width / 2, 0, k.width, k.height); }
      else if (op === 'upscale') {
        const s = recraft ? Math.min(4, 4096 / Math.max(k.width, k.height)) : fields.upscale_factor;
        out = service === 'topaz' ? green(+fields.output_width, +fields.output_height) : green(Math.round(k.width * s), Math.round(k.height * s));
      } else if (op === 'inpaint') {
        // the picture as it was, green where the mask is white
        out = k;
        const img = g.getImageData(0, 0, k.width, k.height), d = img.data, m = mask!.getContext('2d')!.getImageData(0, 0, k.width, k.height).data, more = what === 'shade' ? 20 : 0;
        for (let i = 0; i < d.length; i += 4) for (let q = 0; q < 3; q++) d[i + q] = (m[i] ? [20, 180, 90][q] : d[i + q]) + more;
        g.putImageData(img, 0, 0);
      } else {
        const [x, y] = recraft ? [+(fields.expand_left ?? 0), +(fields.expand_top ?? 0)] : fields.original_image_location ?? [0, 0];
        const [cw, ch] = recraft ? [x + k.width + +(fields.expand_right ?? 0), y + k.height + +(fields.expand_bottom ?? 0)] : fields.canvas_size ?? [k.width, k.height];
        out = green(cw, ch);
        const og = out.getContext('2d')!;
        og.drawImage(k, x, y);
        og.fillStyle = 'rgba(255,255,255,0.1)'; og.fillRect(x, y, k.width, k.height);
      }
      if (service === 'topaz') c.left.topaz -= 3; else if (recraft) c.left.recraft -= UNITS[op];
      const picture = what === 'broken' ? new Blob(['not a picture']) : await blobOf(out);
      if (what === 'cut') {
        const cut = new ReadableStream({ start(ctl) { ctl.enqueue(new TextEncoder().encode('{"credits":')); }, pull(ctl) { ctl.error(new TypeError('network error')); } });
        return new Response(cut, { headers: { 'content-type': service === 'topaz' ? 'image/png' : 'application/json' } });
      }
      if (service === 'topaz') return new Response(picture, { headers: { 'content-type': 'image/png' } });
      if (recraft) {
        const image = { image_id: 'x', b64_json: await base64(picture) };
        return Response.json(op === 'removeBg' || op === 'upscale' ? { created: 1, credits: UNITS[op], image } : { created: 1, credits: UNITS[op], data: [image] });
      }
      const id = 'r' + c.requests.length;
      if (what !== 'lost') results.set('https://temp.bria.ai/' + id, picture);
      return op === 'upscale'
        ? Response.json({ request_id: id, status_url: 'https://elsewhere.example/' + id }, { status: 202 })
        : Response.json({ request_id: id, result: { image_url: 'https://temp.bria.ai/' + id } });
    };
    const ours = (url: string) => /^https:\/\/([a-z.-]+\.)?(recraft\.ai|bria-api\.com|bria\.ai|topazlabs\.com)\//.test(url);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!ours(url)) return real(input, init);
      // (the desktop app's requests to the services do not go through the page, but for a result it may read)
      if (desktop && !url.startsWith('https://temp.bria.ai/')) throw new TypeError('a page may not read this');
      return answer(url, init?.method ?? 'GET', { ...(init?.headers as Record<string, string>) }, (init?.body ?? null) as FormData | string | null);
    };
    if (!desktop) { delete w.__TAURI_INTERNALS__; return; }
    // the system's side of a request (Tauri's http plugin): made with its address and body, sent, its body read in parts
    const pending = new Map<number, () => Promise<Response>>(), bodies = new Map<number, Uint8Array | null>();
    let ids = 0;
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => ++ids,
      invoke: async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
        if (cmd === 'plugin:http|fetch') {
          const q = JSON.parse(decodeURIComponent(options!.headers!['client-config'])), type = new Headers(q.headers).get('content-type') ?? '';
          const all = new Response(args as Uint8Array<ArrayBuffer>, { headers: { 'content-type': type } });
          pending.set(++ids, async () => answer(q.url, q.method, Object.fromEntries((q.headers as [string, string][]).filter(([n]) => !/^content-type$|^accept/i.test(n))),
            /multipart/.test(type) ? await all.formData() : q.method === 'POST' ? await all.text() : null));
          return ids;
        }
        if (cmd === 'plugin:http|fetch_send') {
          const r = await pending.get(args.rid)!();
          // (its own number, taken once: other answers come meanwhile)
          const rid = ++ids;
          bodies.set(rid, new Uint8Array(await r.arrayBuffer()));
          return { status: r.status, statusText: r.statusText, url: '', headers: [...r.headers], rid };
        }
        if (cmd === 'plugin:http|fetch_read_body') {
          const b = bodies.get(args.rid);
          if (!b) return new Uint8Array([1]).buffer;
          bodies.set(args.rid, null);
          const part = new Uint8Array(b.length + 1);
          part.set(b);
          return part.buffer;
        }
        return undefined;
      },
    };
  }, [plan, KEYS, !!o.desktop] as const);
}
type W = { cloud: Stub };
/** The paid requests sent so far. */
export const requests = (page: Page) => page.evaluate(() => (window as unknown as W).cloud.requests);
/** The other requests: the balances, the results fetched, what became of the work. */
export const others = (page: Page) => page.evaluate(() => (window as unknown as W).cloud.others);
/** The picture of a paid request, as it came to the service. */
export const pictureSent = (page: Page, i = 0) => page.evaluate(i => {
  const k = (window as unknown as W).cloud.pictures[i];
  return { w: k.width, h: k.height, data: k.getContext('2d')!.getImageData(0, 0, k.width, k.height).data };
}, i);
/** The mask of a paid request that fills a part: how white it is, pixel by pixel. */
export const maskSent = (page: Page, i = 0) => page.evaluate(i => {
  const k = (window as unknown as W).cloud.masks[i], px = k.getContext('2d')!.getImageData(0, 0, k.width, k.height).data, data = new Uint8Array(k.width * k.height);
  for (let p = 0; p < data.length; p++) data[p] = px[p * 4];
  return { w: k.width, h: k.height, data };
}, i);
/**
 * OK of the window clicked, and Cancel of the progress (its middle at `cancel`) while the page is still busy with the pictures,
 * which take it `ms` each as on a slow computer: with the mouse itself, as the clicks of a locator wait for the page.
 */
export async function cancelWhileBusy(page: Page, okButton: Locator, cancel: { x: number; y: number }, ms = 700) {
  await page.evaluate(ms => {
    const p = HTMLCanvasElement.prototype, real = p.toBlob;
    p.toBlob = function (...a) { for (const end = performance.now() + ms; performance.now() < end;); real.apply(this, a); };
  }, ms);
  const ok = await middle(okButton), first = page.mouse.click(ok.x, ok.y);
  await page.waitForTimeout(ms / 2);
  await Promise.all([first, page.mouse.click(cancel.x, cancel.y)]);
}
export const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
/** The request that waits is answered, or ends as `how` says. */
export const go = (page: Page, how?: Outcome) => page.evaluate(how => (window as unknown as W).cloud.go(how), how);
/** What PhotoPane has recorded as spent at a service: [amount, requests]. */
export const spent = (page: Page, service: string) => page.evaluate(s => JSON.parse(localStorage.getItem('pp.aiUsage') || '{}').total?.[s] ?? [0, 0], service);

const dollars = (n: number) => '$' + (n / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
/** An amount as the windows say it. */
export const money = (service: Cloud, n: number) => (service === 'topaz' ? `${n} credit${n === 1 ? '' : 's'}` : service === 'bria' ? dollars(n) : `${n} unit${n === 1 ? '' : 's'} (${dollars(n)})`);
