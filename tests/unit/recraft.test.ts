// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { calling, network, picture, settled, sizeOf, type Answer } from '../helpers/cloud';

vi.mock('../../src/i18n', () => ({ t: (k: string, ...a: unknown[]) => [k, ...a].filter(x => x !== '').join('|') }));
import { recraft } from '../../src/ai/recraft';

/** Recraft's requests as its documentation describes them (ai/recraft.ts), with the network stood in for. */
beforeAll(() => { installFakeCanvas(); });
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const PNG = btoa('a picture');
const tool = (credits: number): Answer => ({ json: { created: 1, credits, image: { image_id: 'x', b64_json: PNG } } });
const generated = (credits: number): Answer => ({ json: { created: 1, credits, data: [{ image_id: 'x', b64_json: PNG }] } });
const form = (b: FormData) => Object.fromEntries([...b.entries()].filter(([, v]) => typeof v === 'string'));
const NONE = { left: 0, up: 0, right: 0, down: 0 };

describe('Recraft: requests', () => {
  it('removes a background: the picture as `file`, the answer in it, nothing kept there', async () => {
    const sent = network(tool(10)), call = calling();
    const { ok } = await settled(recraft.removeBg(call, picture(300, 260)));
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://external.api.recraft.ai/v1/images/removeBackground');
    expect(sent[0].method).toBe('POST');
    expect(sent[0].headers).toEqual({ Authorization: 'Bearer a-test-key' });
    expect(form(sent[0].body)).toEqual({ response_format: 'b64_json', image_format: 'png', zdr: 'true' });
    expect(await sizeOf(sent[0].body.get('file'))).toEqual([300, 260]);
    expect(await ok!.text()).toBe('a picture');
    expect(call.spent).toEqual([10]);
  });

  it('extends a picture by pixels on each side, with the description written', async () => {
    const sent = network(generated(40)), call = calling();
    await settled(recraft.outpaint(call, picture(400, 300), { left: 10, up: 20, right: 30, down: 0 }, 'песчаный пляж'));
    expect(sent[0].url).toBe('https://external.api.recraft.ai/v1/images/outpaint');
    expect(form(sent[0].body)).toEqual({
      prompt: 'песчаный пляж', model: 'recraftv3', expand_left: '10', expand_top: '20', expand_right: '30', expand_bottom: '0',
      response_format: 'b64_json', image_format: 'png', zdr: 'true',
    });
    expect(await sizeOf(sent[0].body.get('image'))).toEqual([400, 300]);
    expect(call.spent).toEqual([40]);
  });

  it('always sends a description, which it requires: a neutral one when nothing was written', async () => {
    const sent = network(generated(40), generated(40));
    await settled(recraft.outpaint(calling(), picture(400, 300), { ...NONE, left: 5 }, ''));
    await settled(recraft.inpaint(calling(), picture(400, 300), picture(400, 300), ''));
    for (const s of sent) expect(s.body.get('prompt')).toMatch(/^the same scene continues naturally/);
  });

  it('fills a part: the picture and a mask of its size', async () => {
    const sent = network(generated(40));
    await settled(recraft.inpaint(calling(), picture(400, 300), picture(400, 300), 'a boat'));
    expect(sent[0].url).toBe('https://external.api.recraft.ai/v1/images/inpaint');
    expect(form(sent[0].body)).toMatchObject({ prompt: 'a boat', model: 'recraftv3', zdr: 'true' });
    expect(await sizeOf(sent[0].body.get('image'))).toEqual([400, 300]);
    expect(await sizeOf(sent[0].body.get('mask'))).toEqual([400, 300]);
  });

  it('enlarges with the upscaler that keeps the content', async () => {
    const sent = network(tool(4)), call = calling();
    await settled(recraft.upscale(call, picture(300, 200), 2));
    expect(sent[0].url).toBe('https://external.api.recraft.ai/v1/images/crispUpscale');
    expect(await sizeOf(sent[0].body.get('file'))).toEqual([300, 200]);
    expect(call.spent).toEqual([4]);
  });

  it('a picture whose PNG is over 20 MB goes as a JPEG', async () => {
    const real = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback, type = 'image/png') { cb(new Blob([new Uint8Array(type === 'image/png' ? 20_000_000 : 100)], { type })); };
    try {
      const sent = network(tool(10));
      await settled(recraft.removeBg(calling(), picture(300, 260)));
      expect((sent[0].body.get('file') as File).type).toBe('image/jpeg');
    } finally { HTMLCanvasElement.prototype.toBlob = real; }
  });

  it('asks the balance of the key given', async () => {
    const sent = network({ json: { credits: 1234, email: 'x@example.com', id: 'x', name: 'x' } });
    expect((await settled(recraft.balance!('another-key'))).ok).toBe(1234);
    expect(sent[0].url).toBe('https://external.api.recraft.ai/v1/users/me');
    expect(sent[0].headers).toEqual({ Authorization: 'Bearer another-key' });
  });

  it('the desktop app is allowed to reach it', () => {
    expect(readFileSync('src-tauri/capabilities/default.json', 'utf8')).toContain('"https://external.api.recraft.ai/*"');
  });
});

describe('Recraft: prices', () => {
  it('are those of its price list, in units', () => {
    expect((['removeBg', 'outpaint', 'inpaint', 'upscale'] as const).map(op => recraft.price(op, 4000, 3000, 4))).toEqual([10, 40, 40, 4]);
    expect(recraft.money).toBe('units');
  });

  it('what the answer says it cost is what is counted; the price list only where it does not say', async () => {
    const call = calling();
    network(tool(12), { json: { image: { b64_json: PNG } } });
    await settled(recraft.removeBg(call, picture(300, 300)));
    await settled(recraft.removeBg(call, picture(300, 300)));
    expect(call.spent).toEqual([12, 10]);
  });

  it('an answer without a picture is an error, its charge counted all the same', async () => {
    const call = calling();
    network({ json: { credits: 40, data: [] } }, { text: '<html>' });
    expect((await settled(recraft.outpaint(call, picture(300, 300), { ...NONE, up: 9 }, 'x'))).error).toMatchObject({ kind: 'paidAnswer', everyFile: true, message: 'Recraft: ai.err.paidUnread' });
    expect((await settled(recraft.outpaint(call, picture(300, 300), { ...NONE, up: 9 }, 'x'))).error).toMatchObject({ kind: 'answer' });
    expect(call.spent).toEqual([40]);
  });
});

describe('Recraft: the connection', () => {
  it('lost while the picture was coming: said so, and counted, as the work was done and paid for', async () => {
    const call = calling();
    network({ cut: true });
    expect((await settled(recraft.outpaint(call, picture(300, 300), { ...NONE, up: 9 }, 'x'))).error).toMatchObject({ kind: 'paidUnread', everyFile: false });
    expect(call.spent).toEqual([40]);
    network({ cut: true });
    expect((await settled(recraft.balance!('k'))).error).toMatchObject({ kind: 'network' });
  });

  it('is not blamed for a key that is another text pasted by mistake: nothing is sent', async () => {
    const sent = network(), call = { ...calling(), key: 'мой ключ' };
    expect((await settled(recraft.removeBg(call, picture(300, 300)))).error).toMatchObject({ kind: 'key', everyFile: true });
    expect((await settled(recraft.balance!('a\nb'))).error).toMatchObject({ kind: 'key' });
    expect(sent).toHaveLength(0);
  });
});

describe('Recraft: refusals', () => {
  const refused = async (...a: Answer[]) => {
    const call = calling(), sent = network(...a), { error } = await settled(recraft.removeBg(call, picture(300, 300)));
    expect(call.spent).toEqual([]);
    return { kind: error.kind, everyFile: error.everyFile, message: error.message, requests: sent.length };
  };

  it('are said by their cause, with an empty account told from a wrong request (both «400»)', async () => {
    expect(await refused({ status: 401, text: 'request unauthorized' })).toMatchObject({ kind: 'key', everyFile: true, message: expect.stringMatching(/^Recraft: ai\.err\.key/) });
    expect(await refused({ status: 400, json: { code: 'not_enough_credits', message: '' } })).toMatchObject({ kind: 'credits', everyFile: true });
    expect(await refused({ status: 400, json: { code: 'prompt_is_improper', message: '' } })).toMatchObject({ kind: 'moderated', everyFile: false });
    expect(await refused({ status: 400, json: { code: 'invalid_request_parameter', message: 'bad size' } })).toMatchObject({ kind: 'rejected', everyFile: false, message: 'Recraft: ai.err.rejected|bad size' });
    expect(await refused({ status: 413, text: '<html>too large</html>' })).toMatchObject({ kind: 'large', everyFile: false });
  });

  it('a paid request is never repeated after a failure that may have come once the work was done', async () => {
    expect(await refused({ status: 500, text: 'internal error, error_id: 1' })).toMatchObject({ kind: 'server', everyFile: false, requests: 1 });
    expect(await refused('offline')).toMatchObject({ kind: 'networkPaid', everyFile: true, requests: 1, message: 'Recraft: ai.err.networkPaid' });
    // (the balance costs nothing)
    network('offline');
    expect((await settled(recraft.balance!('k'))).error).toMatchObject({ kind: 'network' });
  });

  it('no answer in time, as what stands in front of it says: it may have been charged for; the balance costs nothing', async () => {
    for (const status of [408, 504, 522, 524, 598]) expect(await refused({ status, text: '<html>timeout</html>' }), String(status)).toMatchObject({ kind: 'networkPaid', everyFile: true, requests: 1 });
    network({ status: 504, text: '' });
    expect((await settled(recraft.balance!('k'))).error).toMatchObject({ kind: 'server' });
  });

  it('too many requests: sent again after a wait, and given up in the end', async () => {
    const busy: Answer = { status: 429, json: { code: 'rate_limit_exceeded', message: 'too many requests' } };
    const call = calling(), sent = network(busy, busy, tool(10));
    expect((await settled(recraft.removeBg(call, picture(300, 300)))).error).toBeUndefined();
    expect([sent.length, call.spent]).toEqual([3, [10]]);
    expect(await refused(...Array(6).fill(busy))).toMatchObject({ kind: 'busy', everyFile: true, requests: 6 });
  });

  it('the key is in no address, message or line of the console', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent = network('offline', { status: 401, text: 'request unauthorized' });
    const a = await settled(recraft.removeBg(calling(), picture(300, 300))), b = await settled(recraft.balance!('a-test-key'));
    expect(JSON.stringify([sent.map(s => s.url), String(a.error), String(b.error), said.mock.calls.map(c => c.map(String))])).not.toContain('a-test-key');
  });

  it('Cancel pressed while the pictures were made ready, and heard a moment after: nothing is sent, whatever was asked for', async () => {
    const real = HTMLCanvasElement.prototype.toBlob, p = picture(300, 300), sent = network();
    for (const work of [(c: ReturnType<typeof calling>) => recraft.removeBg(c, p), (c: ReturnType<typeof calling>) => recraft.outpaint(c, p, { ...NONE, left: 9 }, ''), (c: ReturnType<typeof calling>) => recraft.inpaint(c, p, p, 'a boat'), (c: ReturnType<typeof calling>) => recraft.upscale(c, p, 2)]) {
      const ac = new AbortController();
      let heard = 0;
      // (the page is free once the last file is made: the click waiting is taken up some milliseconds later)
      vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb, ...a) { clearTimeout(heard); heard = setTimeout(() => ac.abort(), 30) as unknown as number; real.call(this, cb, ...a); });
      expect((await settled(work(calling(ac.signal)))).error?.name).toBe('AbortError');
    }
    expect(sent).toHaveLength(0);
  });

  it('cancelled before it is sent, nothing is sent; cancelled during a wait, nothing more', async () => {
    const ac = new AbortController(), sent = network({ status: 429, text: '' });
    ac.abort();
    expect((await settled(recraft.removeBg(calling(ac.signal), picture(300, 300)))).error.name).toBe('AbortError');
    expect(sent).toHaveLength(0);
    const later = new AbortController(), p = settled(recraft.removeBg(calling(later.signal), picture(300, 300)));
    setTimeout(() => later.abort(), 500);
    expect((await p).error.name).toBe('AbortError');
    expect(sent).toHaveLength(1);
  });
});
