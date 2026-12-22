/**
 * The cloud AI services stood in for in the page (nothing reaches the network): Recraft, Bria and Topaz Labs answer in
 * their own ways (addresses, fields, refusals, prices), and every paid request is kept with what was on its picture.
 *
 * The answers: an upscaler gives a green picture, a background remover keeps the left half, what is drawn anew is green
 * too, and the rest of a picture extended or filled comes back a shade lighter, as services redraw it.
 */
import type { Page } from '@playwright/test';

export type Cloud = 'recraft' | 'bria' | 'topaz';
/**
 * How a paid request ends. 'blank': a background remover finds nothing; 'whole': it takes all of it for the subject; 'broken': charged for, but no picture can be read
 * from it; 'cut': charged for, the connection lost while the answer comes; 'wait': answered once `go` is called; 'key',
 * 'credits', 'moderated', 'busy', 'server', 'offline': refused, as the service says it; 'lost': made, but not to be fetched.
 */
export type Outcome = 'ok' | 'blank' | 'whole' | 'broken' | 'cut' | 'wait' | 'key' | 'credits' | 'moderated' | 'busy' | 'server' | 'offline' | 'lost';
export interface Request {
  service: Cloud; op: 'removeBg' | 'outpaint' | 'inpaint' | 'upscale';
  url: string; method: string; headers: Record<string, string>;
  /** the fields besides the pictures */
  fields: Record<string, unknown>;
  /** the picture sent: its size, and the colour a quarter down its middle */
  w: number; h: number; color: number[];
}
interface Stub { requests: Request[]; pictures: HTMLCanvasElement[]; others: { url: string; headers: Record<string, string> }[]; plan: Outcome[]; left: Record<string, number>; go: () => void }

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
    const c: Stub = w.cloud = { requests: [], pictures: [], others: [], plan: [...plan], left: { recraft: 1000, topaz: 100 }, go: () => {} };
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
      let fields: Record<string, any>, file: Blob;
      if (typeof body === 'string') {
        const { image, mask: _mask, ...rest } = JSON.parse(body);
        fields = rest; file = new Blob([window.__photopane.bytes(image) as BlobPart]);
      } else {
        const all = [...body!.entries()];
        fields = Object.fromEntries(all.filter(([, v]) => typeof v === 'string'));
        file = all.find(([k, v]) => typeof v !== 'string' && k !== 'mask')![1] as Blob;
      }
      const k = await pictureOf(file), g = k.getContext('2d', { willReadFrequently: true })!;
      c.requests.push({ service, op, url, method, headers, fields, w: k.width, h: k.height, color: [...g.getImageData(k.width >> 1, k.height >> 2, 1, 1).data] });
      const copy = canvas(k.width, k.height);
      copy.getContext('2d', { willReadFrequently: true })!.drawImage(k, 0, 0);
      c.pictures.push(copy);
      let what = c.plan.shift() ?? 'ok';
      if (what === 'wait') { await new Promise<void>(res => { c.go = res; }); what = 'ok'; }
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
  return { w: k.width, h: k.height, data: Array.from(k.getContext('2d')!.getImageData(0, 0, k.width, k.height).data) };
}, i);
/** The request that waits is answered. */
export const go = (page: Page) => page.evaluate(() => (window as unknown as W).cloud.go());
/** What PhotoPane has recorded as spent at a service: [amount, requests]. */
export const spent = (page: Page, service: string) => page.evaluate(s => JSON.parse(localStorage.getItem('pp.aiUsage') || '{}').total?.[s] ?? [0, 0], service);

const dollars = (n: number) => '$' + (n / 1000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
/** An amount as the windows say it. */
export const money = (service: Cloud, n: number) => (service === 'topaz' ? `${n} credit${n === 1 ? '' : 's'}` : service === 'bria' ? dollars(n) : `${n} unit${n === 1 ? '' : 's'} (${dollars(n)})`);
