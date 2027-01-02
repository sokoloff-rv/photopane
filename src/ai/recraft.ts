/**
 * Recraft (www.recraft.ai/docs/api-reference), paid for in advance in units, 1000 to the dollar. The answer holds the
 * picture itself and what it cost. Every request asks for zero data retention: neither the picture nor the description
 * is stored there.
 */
import { CloudError, SCENE, ask, fromBase64, jsonOf, maskFile, pictureFile, type CloudCall, type CloudOp, type CloudService, type Limits, type Refusals } from './cloudservice';

const BASE = 'https://external.api.recraft.ai/v1';
const PRICE: Record<CloudOp, number> = { removeBg: 10, outpaint: 40, inpaint: 40, upscale: 4 };
/** «under 20 MB», with room for the mask and the rest of the request */
const MAX_BYTES = 19_000_000;
/** five requests a second and a hundred pictures a minute; its refusal does not say how long to wait */
const WAITS = [1, 2, 4, 15, 30];

const errors: Refusals = {
  name: 'Recraft',
  // (an empty account and an unwelcome description are both «400»)
  means: (status, code, detail) => (code === 'not_enough_credits' ? 'credits'
    : status < 500 && /improper|moderat|nsfw/i.test(`${code} ${detail}`) ? 'moderated' : null),
};

const auth = (key: string) => ({ Authorization: `Bearer ${key}` });

async function make(call: CloudCall, op: CloudOp, path: string, files: Record<string, HTMLCanvasElement>, fields: Record<string, string | number> = {}): Promise<Blob> {
  const body = new FormData();
  for (const [name, c] of Object.entries(files)) {
    const f = await (name === 'mask' ? maskFile(c) : pictureFile(errors.name, c, MAX_BYTES));
    body.append(name, f, name + (f.type === 'image/jpeg' ? '.jpg' : '.png'));
  }
  for (const [k, v] of Object.entries({ ...fields, response_format: 'b64_json', image_format: 'png', zdr: 'true' })) body.append(k, String(v));
  const r = await ask(errors, call, BASE + path, { method: 'POST', headers: auth(call.key), body }, WAITS);
  // (the connection lost while the picture was coming: the work is done and charged by then)
  const j = await jsonOf(errors, r).catch(() => { call.charged(PRICE[op]); throw new CloudError(errors.name, 'paidUnread'); });
  const picture = (j?.data?.[0] ?? j?.image)?.b64_json;
  // charged as the answer says, a result in it or not; by the price list where it does not say
  const cost = Number.isFinite(j?.credits) ? j.credits : picture ? PRICE[op] : null;
  if (cost != null) call.charged(cost);
  if (!picture) throw new CloudError(errors.name, cost ? 'paidAnswer' : 'answer');
  try { return fromBase64(picture, 'image/png'); } catch { throw new CloudError(errors.name, 'paidUnread'); }
}

const INPUT: Limits = { minSide: 256, maxSide: 4096, maxPx: 16_000_000, outSide: 4096, outPx: Infinity };

export const recraft: CloudService = {
  name: errors.name,
  keyPage: 'https://www.recraft.ai/app/api/api-keys',
  web: true,
  money: 'units',
  prompt: { max: 1000, englishOnly: false },
  // (its upscaler makes a picture four times larger, but no longer than 4096 px: so its guide to the web editor says of
  // it, the API's pages do not say)
  limits: { removeBg: INPUT, outpaint: INPUT, inpaint: INPUT, upscale: { ...INPUT, minSide: 32 } },
  price: op => PRICE[op],
  async balance(key) {
    const j = await jsonOf(errors, await ask(errors, {}, BASE + '/users/me', { headers: auth(key) }, WAITS.slice(0, 3)));
    if (!Number.isFinite(j?.credits)) throw new CloudError(errors.name, 'answer');
    return j.credits;
  },
  // (`file` as its pages name the field here and in `upscale`; its OpenAPI file says `image`)
  removeBg: (call, file) => make(call, 'removeBg', '/images/removeBackground', { file }),
  outpaint: (call, image, by, prompt) => make(call, 'outpaint', '/images/outpaint', { image }, {
    prompt: prompt || SCENE, model: 'recraftv3', expand_left: by.left, expand_right: by.right, expand_top: by.up, expand_bottom: by.down,
  }),
  inpaint: (call, image, mask, prompt) => make(call, 'inpaint', '/images/inpaint', { image, mask }, { prompt: prompt || SCENE, model: 'recraftv3' }),
  upscale: (call, file) => make(call, 'upscale', '/images/crispUpscale', { file }),
};
