// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { calling, network, picture, settled, sizeOf64, type Answer } from '../helpers/cloud';

vi.mock('../../src/i18n', () => ({ t: (k: string, ...a: unknown[]) => [k, ...a].filter(x => x !== '').join('|') }));
const native = vi.hoisted(() => ({ fetch: (..._: any[]): Promise<any> => Promise.reject(new Error('not the desktop app')) }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: (...a: any[]) => native.fetch(...a) }));
import { bria } from '../../src/ai/bria';
import { eachLayer } from '../../src/ai/layerrun';

/** Bria's requests as its documentation describes them (ai/bria.ts), with the network stood in for. */
beforeAll(() => { installFakeCanvas(); });
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  delete (window as any).__TAURI_INTERNALS__;
});

const RESULT = 'https://temp.bria.ai/1/2/a.png';
const ready: Answer = { json: { request_id: 'r1', result: { image_url: RESULT } } };
const file: Answer = { blob: new Blob(['a picture'], { type: 'image/png' }) };
const accepted: Answer = { status: 202, json: { request_id: 'r1', status_url: 'https://elsewhere.example/r1' } };
const status = (s: string, more: object = {}): Answer => ({ json: { status: s, request_id: 'r1', ...more } });
const done = status('COMPLETED', { result: { image_url: RESULT, seed: 1 } });
const NONE = { left: 0, up: 0, right: 0, down: 0 };
const API = 'https://engine.prod.bria-api.com/v2';

describe('Bria: requests', () => {
  it('removes a background in one request, then fetches the result without the key', async () => {
    const sent = network(ready, file), call = calling();
    const { ok } = await settled(bria.removeBg(call, picture(300, 260)));
    expect(sent.map(s => [s.method, s.url])).toEqual([['POST', `${API}/image/edit/remove_background`], ['GET', RESULT]]);
    expect(sent[0].headers).toEqual({ api_token: 'a-test-key', 'Content-Type': 'application/json' });
    const { image, ...rest } = JSON.parse(sent[0].body);
    expect(rest).toEqual({ model: 'RMBG3', sync: true });
    // (the bytes alone, without «data:…;base64,»)
    expect(sizeOf64(image)).toEqual([300, 260]);
    expect(sent[1].headers).toEqual({});
    expect(sent[1].init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(await ok!.text()).toBe('a picture');
    expect(call.spent).toEqual([18]);
  });

  it('extends a picture: the whole size, and the picture\'s own size and place in it', async () => {
    const sent = network(ready, file, ready, file), call = calling();
    await settled(bria.outpaint(call, picture(400, 300), { left: 10, up: 20, right: 30, down: 0 }, 'a sandy beach'));
    expect(sent[0].url).toBe(`${API}/image/edit/expand`);
    expect(JSON.parse(sent[0].body)).toMatchObject({ canvas_size: [440, 320], original_image_size: [400, 300], original_image_location: [10, 20], prompt: 'a sandy beach', sync: true });
    // nothing written: Bria describes the picture itself
    await settled(bria.outpaint(call, picture(400, 300), { ...NONE, down: 5 }, ''));
    expect(JSON.parse(sent[2].body)).not.toHaveProperty('prompt');
    expect(call.spent).toEqual([32, 32]);
  });

  it('fills a part: the picture, a mask of its size, and a description, which it requires', async () => {
    const sent = network(ready, file, ready, file), call = calling();
    await settled(bria.inpaint(call, picture(400, 300), picture(400, 300), 'a boat'));
    await settled(bria.inpaint(call, picture(400, 300), picture(400, 300), ''));
    expect(sent[0].url).toBe(`${API}/image/edit/gen_fill`);
    const body = JSON.parse(sent[0].body);
    expect([sizeOf64(body.image), sizeOf64(body.mask), body.prompt, body.sync]).toEqual([[400, 300], [400, 300], 'a boat', true]);
    expect(JSON.parse(sent[2].body).prompt).toMatch(/^the same scene continues/);
    expect(call.spent).toEqual([32, 32]);
  });

  it('enlarges: asked for the result every 7 s, at its own address, not the one in the answer', async () => {
    const sent = network(accepted, status('IN_PROGRESS'), done, file), call = calling(), t0 = Date.now(), at: number[] = [];
    const real = fetch;
    vi.stubGlobal('fetch', (...a: Parameters<typeof fetch>) => { at.push(Date.now() - t0); return real(...a); });
    await settled(bria.upscale(call, picture(300, 260), 4));
    expect(sent.map(s => s.url)).toEqual([`${API}/image/upscale/exact`, `${API}/status/r1`, `${API}/status/r1`, RESULT]);
    expect(JSON.parse(sent[0].body)).toMatchObject({ upscale_factor: 4 });
    expect(JSON.parse(sent[0].body)).not.toHaveProperty('sync');
    expect([at[1] - at[0], at[2] - at[1]].every(ms => ms >= 7000)).toBe(true);
    expect(call.spent).toEqual([64]);
  });

  it('the desktop app is allowed to reach it, and the host of its results', () => {
    const allowed = readFileSync('src-tauri/capabilities/default.json', 'utf8');
    expect(allowed).toContain('"https://engine.prod.bria-api.com/*"');
    expect(allowed).toContain('"https://temp.bria.ai/*"');
  });
});

describe('Bria: prices', () => {
  it('are those of its price list, in thousandths of a dollar; an enlarged picture by its size', () => {
    expect((['removeBg', 'outpaint', 'inpaint'] as const).map(op => bria.price(op, 4000, 3000))).toEqual([18, 32, 32]);
    // 24 MP is one, a pixel more two, 70 MP three
    expect([[1500, 1000, 4], [1501, 1000, 4], [4000, 4000, 2], [2000, 1000, 2]].map(([w, h, k]) => bria.price('upscale', w, h, k))).toEqual([64, 128, 192, 64]);
    expect(bria.money).toBe('dollars');
    // no way to ask what is left
    expect(bria.balance).toBeUndefined();
  });
});

describe('Bria: refusals', () => {
  const refused = async (...a: Answer[]) => {
    const call = calling(), sent = network(...a), { error } = await settled(bria.removeBg(call, picture(300, 300)));
    return { kind: error.kind, everyFile: error.everyFile, message: error.message, requests: sent.length, spent: call.spent };
  };
  const error = (status: number, message: string, details: string, headers?: Record<string, string>): Answer => ({ status, headers, json: { request_id: 'r', error: { code: status, message, details } } });

  it('are said by their cause', async () => {
    expect(await refused(error(401, 'Unauthorized', ''))).toMatchObject({ kind: 'key', everyFile: true, spent: [], requests: 1 });
    expect(await refused(error(403, 'Forbidden', 'Not included in your plan'))).toMatchObject({ kind: 'access', everyFile: true, message: 'Bria: ai.err.access|Not included in your plan' });
    expect(await refused(error(403, 'Forbidden', 'This option is limited to Enterprise plans'))).toMatchObject({ kind: 'access' });
    for (const s of ['Monthly spend limit reached', 'Free limit exceeded']) expect(await refused(error(403, 'Forbidden', s))).toMatchObject({ kind: 'credits', everyFile: true });
    expect(await refused(error(406, 'Not Acceptable', 'too many pixels'))).toMatchObject({ kind: 'large', everyFile: false });
    expect(await refused(error(413, 'Payload Too Large', ''))).toMatchObject({ kind: 'large' });
    expect(await refused(error(422, 'Unprocessable Entity', 'Prompt failed content moderation.'))).toMatchObject({ kind: 'moderated', everyFile: false });
    expect(await refused(error(422, 'Unprocessable Entity', 'No object'))).toMatchObject({ kind: 'rejected', message: 'Bria: ai.err.rejected|No object' });
    expect(await refused(error(500, 'Internal', ''))).toMatchObject({ kind: 'server', requests: 1, spent: [] });
    // (whether the request came there before the connection was lost is not known)
    expect(await refused('offline')).toMatchObject({ kind: 'networkPaid', everyFile: true, requests: 1, message: 'Bria: ai.err.networkPaid' });
    expect(await refused({ json: { hello: 1 } })).toMatchObject({ kind: 'answer', spent: [] });
  });

  it('no answer in time, as what stands in front of it says: it may have been charged for, and a run over several pictures stops', async () => {
    for (const status of [408, 504, 522, 524, 598]) {
      expect(await refused({ status, text: '<html>timeout</html>' }), String(status)).toMatchObject({ kind: 'networkPaid', everyFile: true, requests: 1, message: 'Bria: ai.err.networkPaid' });
      const sent = network(...Array<Answer>(4).fill({ status }));
      const { ok: run } = await settled(eachLayer(['a', 'b', 'c', 'd'], () => bria.removeBg(calling(), picture(300, 300)), () => false));
      expect([sent.length, run!.left]).toEqual([1, ['a', 'b', 'c', 'd']]);
    }
    // asked how the work goes, it costs nothing: asked again
    const call = calling();
    network(accepted, { status: 504 }, { status: 524 }, done, file);
    expect((await settled(bria.upscale(call, picture(300, 300), 2))).error).toBeUndefined();
    expect(call.spent).toEqual([64]);
  });

  it('too many requests: waits as long as asked, a minute at most', async () => {
    const t0 = Date.now(), call = calling(), sent = network(error(429, 'Too Many Requests', '', { 'retry-after': '42' }), ready, file);
    await settled(bria.removeBg(call, picture(300, 300)));
    expect(sent).toHaveLength(3);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(42_000);
    expect(call.spent).toEqual([18]);
    expect(await refused(error(429, 'Too Many Requests', '', { 'retry-after': '3600' }))).toMatchObject({ kind: 'busy', everyFile: true, requests: 1 });
  });

  it('work that failed there costs nothing', async () => {
    const call = calling();
    network(accepted, status('ERROR', { error: { code: 422, message: 'x', details: 'Image failed content moderation' } }));
    expect((await settled(bria.upscale(call, picture(300, 300), 2))).error).toMatchObject({ kind: 'moderated' });
    // a failure of its own is told from a refusal of the picture
    network(accepted, status('ERROR', { error: { code: 500, message: 'Internal Server Error', details: '' } }));
    expect((await settled(bria.upscale(call, picture(300, 300), 2))).error).toMatchObject({ kind: 'server' });
    expect(call.spent).toEqual([]);
  });

  it('a connection lost for minutes while the result is waited for does not lose it', async () => {
    const call = calling();
    network(accepted, ...Array<Answer>(30).fill('offline'), { status: 502 }, { cut: true }, { text: '<html>' }, done, file);
    expect((await settled(bria.upscale(call, picture(300, 300), 2))).error).toBeUndefined();
    expect(call.spent).toEqual([64]);
  });

  it('work taken on whose end is never learned is counted as paid for', async () => {
    const lost = calling(), late = calling();
    network(accepted, ...Array<Answer>(60).fill('offline'));
    expect((await settled(bria.upscale(lost, picture(300, 300), 2))).error).toMatchObject({ kind: 'networkPaid', everyFile: true });
    network(accepted, ...Array<Answer>(60).fill(status('IN_PROGRESS')));
    expect((await settled(bria.upscale(late, picture(300, 300), 2))).error).toMatchObject({ kind: 'late', everyFile: true });
    expect([lost.spent, late.spent]).toEqual([[64], [64]]);
    // the service there, but failing to say how the work goes
    network(accepted, ...Array<Answer>(60).fill({ status: 502 }));
    expect((await settled(bria.upscale(calling(), picture(300, 300), 2))).error).toMatchObject({ kind: 'late' });
  });

  it('a service that takes the work on and gives nothing back stops a run over several pictures: the others are not sent, nor paid for', async () => {
    const call = calling(), sent = network(accepted, ...Array<Answer>(60).fill(status('IN_PROGRESS')));
    const { ok: run } = await settled(eachLayer(['a', 'b', 'c', 'd'], () => bria.upscale(call, picture(300, 300), 2), () => false));
    expect(sent.filter(s => s.method === 'POST')).toHaveLength(1);
    expect(call.spent).toEqual([64]);
    expect([run!.done, run!.left, run!.errors.map(e => (e as { kind: string }).kind)]).toEqual([[], ['a', 'b', 'c', 'd'], ['late']]);
  });

  it('cancelled while the result is waited for: the charge is still counted, the result not fetched', async () => {
    const ac = new AbortController(), call = calling(ac.signal);
    const sent = network(accepted, status('IN_PROGRESS'), done);
    const p = settled(bria.upscale(call, picture(300, 300), 2));
    // (cancelled once the result has been asked for)
    const watch = setInterval(() => { if (sent.length === 2) ac.abort(); }, 500);
    await p;
    clearInterval(watch);
    expect(ac.signal.aborted).toBe(true);
    expect([call.spent, sent.length]).toEqual([[64], 3]);
  });
});

describe('Bria: the result, made and paid for, that cannot be fetched', () => {
  it('in the browser: tried three times, then said to be a matter for the desktop app', async () => {
    const call = calling(), sent = network(ready, 'offline', 'offline', 'offline');
    expect((await settled(bria.removeBg(call, picture(300, 300)))).error).toMatchObject({ kind: 'download', everyFile: true, message: 'Bria: ai.err.download' });
    expect([sent.length, call.spent]).toEqual([4, [18]]);
  });

  it('in the desktop app: past the browser\'s rules when a page may not read it', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    const asked: string[] = [];
    let allowed = true;
    native.fetch = async (url: string) => {
      asked.push(url);
      if (!url.startsWith(API) && !allowed) throw new Error('url not allowed on the configured scope');
      return url.startsWith(API) ? new Response(JSON.stringify(ready.json)) : new Response('a picture');
    };
    const page = network(...Array<Answer>(4).fill('offline'));
    const { ok } = await settled(bria.removeBg(calling(), picture(300, 300)));
    expect(await ok!.text()).toBe('a picture');
    expect([page.map(s => s.url), asked]).toEqual([[RESULT], [`${API}/image/edit/remove_background`, RESULT]]);
    allowed = false;
    expect((await settled(bria.removeBg(calling(), picture(300, 300)))).error).toMatchObject({ kind: 'downloadApp', everyFile: true });
  });

  it('the connection lost while the answer was coming: said so, and counted, as the work was done and paid for', async () => {
    const call = calling();
    network({ cut: true });
    expect((await settled(bria.outpaint(call, picture(300, 300), { ...NONE, up: 9 }, ''))).error).toMatchObject({ kind: 'paidUnread', everyFile: false });
    expect(call.spent).toEqual([32]);
  });

  it('an address that is not a secure one is no answer', async () => {
    network({ json: { result: { image_url: 'http://temp.bria.ai/a.png' } } });
    expect((await settled(bria.removeBg(calling(), picture(300, 300)))).error).toMatchObject({ kind: 'answer' });
  });
});
