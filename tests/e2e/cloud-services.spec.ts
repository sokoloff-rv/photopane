import type { Locator, Page } from '@playwright/test';
import { test, expect, batchFolder, batchWritten, clickAt, decode, dialog, drag, everything, expectColor, failNextRead, quartersFile, unb64 } from './helpers';
import { GREEN, KEYS, cancelWhileBusy, go, middle, money, others, pictureSent, requests, spent, standIn, type Cloud, type Request } from './cloudstub';

/**
 * Every window that sends pictures to a cloud service, with each of the services, stood in for in the page
 * (cloudstub.ts): what is sent and where, that the price said before is the one counted, what is refused before anything
 * is sent, errors, Cancel, and Crop's «Extend with AI» from the frame to the new layer.
 */
const RED = [224, 32, 32, 255], BLUE = [32, 64, 224, 255], WHITE = [255, 255, 255, 255];
const SERVICES = [
  { id: 'recraft', name: 'Recraft', bg: 10, extend: 40, up: 4, host: 'https://external.api.recraft.ai/v1', headers: { Authorization: `Bearer ${KEYS.recraftKey}` } },
  { id: 'bria', name: 'Bria', bg: 18, extend: 32, up: 64, host: 'https://engine.prod.bria-api.com/v2', headers: { api_token: KEYS.briaKey } },
] as const;
type Service = (typeof SERVICES)[number];

const steps = async (page: Page) => (await page.evaluate(() => window.__photopane.history())).steps;
const toasts = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const idle = async (page: Page) => { await expect(page.locator('.busy')).toHaveCount(0); await page.evaluate(() => window.__photopane.settle()); };
const ok = (win: ReturnType<typeof dialog>) => win.locator('.dlg-foot .btn.primary').click();
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => Array.from(window.__photopane.pixel(x, y)), [x, y] as const);
/** The headers of a request but for what every one of its kind has. */
const keyOf = (r: Request) => Object.fromEntries(Object.entries(r.headers).filter(([k]) => !/^content-type$/i.test(k)));
/** The key is where it belongs: in the header of the requests to the service, in no address, no field and no request elsewhere. */
async function expectKeySafe(page: Page, s: Service) {
  const key = KEYS[`${s.id}Key`], paid = await requests(page), rest = await others(page);
  for (const r of paid) {
    expect(r.url.startsWith(s.host), r.url).toBe(true);
    expect(keyOf(r)).toEqual(s.headers);
    expect(r.url + JSON.stringify(r.fields)).not.toContain(key);
  }
  for (const r of rest) {
    expect(r.url).not.toContain(key);
    if (!r.url.startsWith(s.host)) expect(JSON.stringify(r.headers)).not.toContain(key);
  }
}

/** A 400 × 300 picture, its left half red and its right half blue. */
const picture = (page: Page, w = 400, h = 300) => page.evaluate(async ([w, h]) => {
  const pp = window.__photopane;
  await pp.newDocument({ width: w, height: h, background: 'rgb(224,32,32)' });
  await pp.fillRect(undefined, { x: w / 2, y: 0, w: w / 2, h }, 'rgb(32,64,224)');
}, [w, h] as const);

/** A command started, its window with this engine chosen. */
async function open(page: Page, cmd: string, title: string, engine: string) {
  await page.evaluate(c => window.__photopane.run(c), cmd);
  const win = dialog(page, title);
  await expect(win).toBeVisible();
  await win.locator('select').first().selectOption(engine);
  return win;
}
const left = (s: Service) => (s.id === 'recraft' ? ' · 1,000 units ($1.00) remaining' : ' · a new account gets its first 100 operations free');
/** What is said once it is charged for: where some operations may be free, only what the price list says. */
const chargeSaid = (s: Service, n: number) => `${s.name}: ${s.id === 'recraft' ? 'spent' : 'list price'} ${money(s.id, n)}`;

for (const s of SERVICES) test.describe(s.name, () => {
  const price = (n: number) => `Cost: ${money(s.id as Cloud, n)}${left(s)}`;

  test('Upscale: the picture goes to its upscaler, comes back exactly twice or four times as large, at the price said', async ({ app }) => {
    for (const scale of [2, 4]) {
      await picture(app);
      await app.evaluate(() => localStorage.removeItem('pp.aiUsage'));
      await standIn(app);
      const win = await open(app, 'upscale', 'Upscale (AI)', s.id);
      await win.locator('select').nth(1).selectOption(String(scale));
      await expect(win).toContainText(price(s.up));
      await expect(win).toContainText(`Your image will be sent to ${s.name}, and the cost will be charged to your account there.`);
      expect(await requests(app)).toEqual([]);
      await ok(win);
      await expect.poll(async () => (await steps(app)).at(-1), { timeout: 20_000 }).toBe('cmd.upscale');
      await idle(app);
      const [r, ...more] = await requests(app);
      expect(more).toEqual([]);
      expect([r.url, r.method, r.w, r.h]).toEqual([s.host + (s.id === 'recraft' ? '/images/crispUpscale' : '/image/upscale/exact'), 'POST', 400, 300]);
      expect(r.fields).toEqual(s.id === 'recraft' ? { response_format: 'b64_json', image_format: 'png', zdr: 'true' } : { upscale_factor: scale });
      const doc = await app.evaluate(() => window.__photopane.document());
      expect([doc.width, doc.height, doc.layerCount]).toEqual([400 * scale, 300 * scale, 1]);
      expectColor(await at(app, 400 * scale - 1, 300 * scale - 1), GREEN, 3);
      expect(await spent(app, s.id)).toEqual([s.up, 1]);
      await expectKeySafe(app, s);
    }
  });

  test('Enhance Quality, Remove Background and Select Subject: what is sent, and the result in its place', async ({ app }) => {
    const path = { enhanceQuality: { recraft: '/images/crispUpscale', bria: '/image/upscale/exact' }, removeBg: { recraft: '/images/removeBackground', bria: '/image/edit/remove_background' } };
    for (const [cmd, title, op] of [['enhanceQuality', 'Enhance Quality', 'enhanceQuality'], ['removeBg', 'Remove Background', 'removeBg'], ['selectSubject', 'Select Subject', 'removeBg']] as const) {
      const cost = op === 'removeBg' ? s.bg : s.up;
      await picture(app);
      await app.evaluate(() => localStorage.removeItem('pp.aiUsage'));
      await standIn(app);
      const win = await open(app, cmd, title, s.id);
      await expect(win).toContainText(price(cost));
      await expect(win).toContainText(`This layer will be sent to ${s.name}, and the cost will be charged to your account there.`);
      const before = (await steps(app)).length;
      await ok(win);
      await expect.poll(async () => (await steps(app)).length, { timeout: 20_000 }).toBe(before + 1);
      await idle(app);
      const [r, ...more] = await requests(app);
      expect(more).toEqual([]);
      expect([r.url, r.w, r.h]).toEqual([s.host + path[op][s.id], 400, 300]);
      if (op === 'removeBg') expect(r.fields).toEqual(s.id === 'recraft' ? { response_format: 'b64_json', image_format: 'png', zdr: 'true' } : { model: 'RMBG3', sync: true });
      expect(await spent(app, s.id)).toEqual([cost, 1]);
      await expect(toasts(app, chargeSaid(s, cost)).last()).toBeVisible();
      await expectKeySafe(app, s);
      // the engine is the one offered next time
      await app.evaluate(c => window.__photopane.run(c), cmd);
      await expect(dialog(app, title).locator('select').first()).toHaveValue(s.id);
      await app.keyboard.press('Escape');
      await expect(app.locator('.dlg')).toHaveCount(0);
      if (cmd === 'enhanceQuality') expectColor(await at(app, 200, 150), GREEN, 3);
      if (cmd === 'removeBg') { expectColor(await at(app, 100, 150), RED); expect((await at(app, 300, 150))[3]).toBe(0); }
      if (cmd === 'selectSubject') expect(await app.evaluate(() => [100, 300].map(x => window.__photopane.app.doc!.selection!.mask.getContext('2d')!.getImageData(x, 150, 1, 1).data[3]))).toEqual([255, 0]);
    }
  });

  test('refused before anything is sent: a picture larger than it can enlarge, with the size it could', async ({ app }) => {
    await picture(app, ...(s.id === 'recraft' ? [3000, 1000] as const : [5000, 4000] as const));
    await standIn(app);
    const [size, now] = s.id === 'recraft' ? ['2048 × 682', '3000 × 1000'] : ['4579 × 3663', '5000 × 4000'];
    for (const [cmd, title] of [['upscale', 'Upscale (AI)'], ['enhanceQuality', 'Enhance Quality']] as const) {
      const win = await open(app, cmd, title, s.id);
      await expect(win.locator('.warn-text', { hasText: `${s.name} can upscale images up to ${size} px by 2x, and this one is ${now}. Choose another engine.` })).toBeVisible();
      await expect(win).not.toContainText('Cost');
      await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
      // (and looks it)
      expect(await win.locator('.dlg-foot .btn').evaluateAll(bs => bs.map(b => +getComputedStyle(b).opacity < 0.6))).toEqual([false, true]);
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
    expect(await requests(app)).toEqual([]);
  });

  if (s.id === 'bria') test('a picture whose result counts as two operations: the price said is the one counted', async ({ app }) => {
    await picture(app, 1501, 1000);
    // (the answer unreadable, so that 24 MP need not be drawn: it is charged for all the same)
    await standIn(app, ['broken']);
    const win = await open(app, 'upscale', 'Upscale (AI)', s.id);
    await expect(win).toContainText(price(64));
    await win.locator('select').nth(1).selectOption('4');
    await expect(win).toContainText(price(128));
    await ok(win);
    await expect(toasts(app, 'Error: Bria: the operation was charged, but the returned image couldn\'t be read')).toBeVisible({ timeout: 30_000 });
    expect((await requests(app)).map(r => [r.w, r.h, r.fields.upscale_factor])).toEqual([[1501, 1000, 4]]);
    expect(await spent(app, s.id)).toEqual([128, 1]);
    await expect(toasts(app, 'Bria: list price $0.128')).toBeVisible();
  });

  test('Cancel ends the wait at once in every window, nothing is applied, and the charge is still counted', async ({ app }) => {
    for (const [cmd, title, cost] of [['upscale', 'Upscale (AI)', s.up], ['enhanceQuality', 'Enhance Quality', s.up], ['removeBg', 'Remove Background', s.bg], ['selectSubject', 'Select Subject', s.bg]] as const) {
      await picture(app);
      await app.evaluate(() => localStorage.removeItem('pp.aiUsage'));
      await standIn(app, ['wait']);
      const before = await steps(app);
      await ok(await open(app, cmd, title, s.id));
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
      // (the service has not answered yet)
      await expect(app.locator('.busy')).toHaveCount(0);
      await expect(toasts(app, 'Canceled').last()).toBeVisible();
      expect(await spent(app, s.id)).toEqual([0, 0]);
      await go(app);
      await expect.poll(() => spent(app, s.id), { timeout: 20_000 }).toEqual([cost, 1]);
      await idle(app);
      expect(await steps(app)).toEqual(before);
      await expect(toasts(app, 'Error')).toHaveCount(0);
      expect((await others(app)).filter(r => r.url.startsWith('https://temp.bria.ai/'))).toEqual([]);
    }
  });

  test('refusals are said in words, and nothing is counted', async ({ app }) => {
    test.setTimeout(120_000);
    for (const [how, why] of [
      ['key', 'the API key was rejected — check it in Settings'], ['credits', 'your account balance there is too low'], ['moderated', 'the service declined the request due to content moderation'],
      ['busy', 'too many requests — wait a minute and try again'], ['server', 'the service isn\'t responding right now — please try again later'], ['offline', 'no answer came from the service — check your internet connection. If the request got through, you may have been charged'],
    ] as const) {
      await picture(app);
      await standIn(app, [how]);
      const before = await steps(app);
      await ok(await open(app, 'removeBg', 'Remove Background', s.id));
      await expect(toasts(app, `Error: ${s.name}: ${why}`)).toBeVisible();
      await idle(app);
      expect(await steps(app)).toEqual(before);
      expect((await requests(app)).length).toBe(1);
    }
    expect(await spent(app, s.id)).toEqual([0, 0]);
  });

  test('Remove Background and Select Subject on something half transparent: its own transparency counts once', async ({ app }) => {
    for (const [cmd, title] of [['removeBg', 'Remove Background'], ['selectSubject', 'Select Subject']] as const) {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 400, height: 300, background: 'transparent' });
        await pp.addLayer({ name: 'Glass', x: 0, y: 0, width: 400, height: 300, fill: 'rgba(224,32,32,0.5)' });
      });
      await standIn(app);
      const before = (await steps(app)).length;
      await ok(await open(app, cmd, title, s.id));
      await expect.poll(async () => (await steps(app)).length, { timeout: 20_000 }).toBe(before + 1);
      await idle(app);
      // (the left half is the subject)
      const seen = await app.evaluate(cmd => {
        const pp = window.__photopane, sel = pp.app.doc!.selection?.mask.getContext('2d', { willReadFrequently: true });
        return [100, 300].map(x => (cmd === 'removeBg' ? pp.pixel(x, 150)[3] : sel!.getImageData(x, 150, 1, 1).data[3]));
      }, cmd);
      expect(Math.abs(seen[0] - 128), `${cmd}: ${seen[0]}`).toBeLessThanOrEqual(1);
      expect(seen[1]).toBe(0);
    }
  });

  test('without its key: the settings open at its field, and the window waits', async ({ app }) => {
    await picture(app);
    await standIn(app);
    await app.evaluate(id => { delete window.__photopane.app.settings.ai[id + 'Key']; }, s.id);
    const win = await open(app, 'removeBg', 'Remove Background', s.id);
    await ok(win);
    await expect(toasts(app, `A ${s.name} API key is required — add it in Settings`)).toBeVisible();
    const field = dialog(app, 'Settings').locator(`[data-service=${s.id}] .ai-key input`);
    await expect(field).toBeFocused();
    await field.fill('a-new-key');
    await app.keyboard.press('Escape');
    await expect(win).toBeVisible();
    await ok(win);
    await expect.poll(async () => (await requests(app)).map(r => Object.values(keyOf(r)))).toEqual([[s.id === 'recraft' ? 'Bearer a-new-key' : 'a-new-key']]);
    await idle(app);
  });
});

test.describe('Crop beyond the canvas with «Extend with AI» (#12800)', () => {
  /** The crop frame up over the picture, then pulled past its edges by the mouse; the list set by hand. */
  async function frame(page: Page, by: { left?: number; right?: number; down?: number }) {
    await page.evaluate(() => window.__photopane.setTool('crop'));
    await page.evaluate(() => { const d = window.__photopane.app.doc!; d.zoom = 1; window.__photopane.app.update('all'); });
    await page.locator('.optionsbar select').filter({ hasText: 'Extend with AI' }).selectOption({ label: 'Extend with AI' });
    // a frame drawn over the whole picture, then its sides dragged out
    await page.evaluate(() => { const t = window.__photopane.app.tool as unknown as { rect: unknown }, d = window.__photopane.app.doc!; t.rect ??= { x: 0, y: 0, w: d.width, h: d.height }; window.__photopane.app.update('overlay', 'options'); });
    const doc = await page.evaluate(() => { const d = window.__photopane.document(); return { w: d.width, h: d.height }; });
    // (its lower left corner, or its right side)
    if (by.left) await drag(page, [0, doc.h], [-by.left, doc.h + (by.down ?? 0)]);
    if (by.right) await drag(page, [doc.w, doc.h / 2], [doc.w + by.right, doc.h / 2]);
    return page.evaluate(() => { const r = (window.__photopane.app.tool as unknown as { rect: { x: number; y: number; w: number; h: number } }).rect; return { left: -Math.round(r.x), up: -Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }; });
  }
  const apply = (page: Page) => page.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
  const whole = (page: Page) => page.evaluate(() => { const p = window.__photopane.pixels(); return { w: p.width, h: p.height, data: Array.from(p.data) }; });

  for (const s of SERVICES) test(`${s.name}: the frame dragged out, what to add written, the new area on a layer of its own, the picture's own part exactly as it was`, async ({ app }) => {
    await picture(app);
    // (a part of the picture half transparent: that too is to stay)
    await app.evaluate(() => {
      const pp = window.__photopane, l = pp.app.doc!.layers[0], g = l.content.ctx;
      g.clearRect(150, 100, 60, 60); g.fillStyle = 'rgba(10,200,30,0.5)'; g.fillRect(150, 100, 60, 60);
      l.content.markDirty({ x: 150, y: 100, w: 60, h: 60 }); l.touch(); pp.app.commit('h.layerProps');
    });
    const before = await whole(app);
    await standIn(app);
    const f = await frame(app, { left: 60, down: 40 });
    expect(f.left).toBeGreaterThan(30);
    expect(f.h).toBeGreaterThan(320);
    const was = await steps(app);
    await apply(app);
    const win = dialog(app, 'Extend with AI');
    await win.locator('select').selectOption(s.id);
    await expect(win).toContainText(`Cost: ${money(s.id, s.extend)}${left(s)}`);
    await expect(win).toContainText(`The part of the image inside the frame will be sent to ${s.name}, and the cost will be charged to your account there.`);
    await win.locator('input[type=text]').fill('a sandy beach');
    expect(await steps(app)).toEqual(was);
    expect(await requests(app)).toEqual([]);
    await ok(win);
    await expect.poll(async () => (await steps(app)).slice(-2)).toEqual(['tool.crop', 'cmd.outpaint']);
    await idle(app);

    const [r, ...more] = await requests(app);
    expect(more).toEqual([]);
    expect([r.op, r.w, r.h, r.fields.prompt]).toEqual(['outpaint', 400, 300, 'a sandy beach']);
    if (s.id === 'recraft') expect(r.fields).toMatchObject({ model: 'recraftv3', expand_left: String(f.left), expand_top: '0', expand_right: '0', expand_bottom: String(f.h - 300), zdr: 'true' });
    else expect(r.fields).toMatchObject({ canvas_size: [f.w, f.h], original_image_size: [400, 300], original_image_location: [f.left, 0], sync: true });
    expect(await spent(app, s.id)).toEqual([s.extend, 1]);
    await expectKeySafe(app, s);

    const after = await whole(app);
    expect([after.w, after.h]).toEqual([f.w, f.h]);
    // not one byte of the picture changed, though the service has redrawn it lighter
    let changed = 0;
    for (let y = 0; y < 300; y++) for (let i = 0; i < 400 * 4; i++) if (after.data[(y * after.w + f.left) * 4 + i] !== before.data[y * 400 * 4 + i]) changed++;
    expect(changed).toBe(0);
    // the new area is there, all of it, up to the picture's edges
    for (const [x, y] of [[0, 0], [f.left - 1, 150], [f.left - 1, 299], [f.left, 300], [f.w - 1, 300], [f.w - 1, f.h - 1], [0, f.h - 1]]) expect(after.data[(y * after.w + x) * 4 + 3], `${x}, ${y}`).toBe(255);
    expectColor(after.data.slice(0, 4), GREEN, 3);
    const layers = await app.evaluate(() => window.__photopane.layers().map(l => l.name));
    expect(layers).toEqual(['Background', 'AI extension']);
    // undone in two steps: the area, then the crop
    await app.evaluate(() => window.__photopane.undo());
    expect(await app.evaluate(() => window.__photopane.layers().length)).toBe(1);
    await app.evaluate(() => window.__photopane.undo());
    expect((await whole(app)).data).toEqual(before.data);
  });

  test('nothing written: Recraft, which requires a description, is given a neutral one; Bria none', async ({ app }) => {
    for (const s of SERVICES) {
      await picture(app);
      await standIn(app);
      await frame(app, { right: 50 });
      await apply(app);
      const win = dialog(app, 'Extend with AI');
      await win.locator('select').selectOption(s.id);
      await app.keyboard.press('Enter');
      await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
      await idle(app);
      const { prompt } = (await requests(app))[0].fields;
      if (s.id === 'recraft') expect(prompt).toMatch(/^the same scene continues naturally/); else expect(prompt).toBeUndefined();
      // the service chosen is offered first the next time
      expect(await app.evaluate(() => window.__photopane.app.settings.ai.outpaintService)).toBe(s.id);
    }
  });

  // (the word's Enter was the window's OK, and the request was sent and charged)
  test('Enter and Escape that end a word being composed, as Chinese is typed, neither send the description nor close the window', async ({ app }) => {
    await picture(app);
    await standIn(app);
    await frame(app, { right: 50 });
    await apply(app);
    const win = dialog(app, 'Extend with AI'), input = win.locator('input[type=text]');
    await win.locator('select').selectOption('recraft');
    await input.fill('沙滩');
    await input.focus();
    // (while the word is composed; and as WebKit tells of it, once it has ended the word)
    for (const key of ['Enter', 'Escape']) for (const as of [{ isComposing: true }, { keyCode: 229 }]) await input.evaluate((e, [key, as]) => {
      const ev = new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true });
      for (const [k, v] of Object.entries(as)) Object.defineProperty(ev, k, { value: v });
      e.dispatchEvent(ev);
    }, [key, as] as const);
    await app.evaluate(() => window.__photopane.settle());
    await expect(win).toBeVisible();
    await expect(input).toBeFocused();
    expect(await requests(app)).toEqual([]);
    await app.keyboard.press('Enter');
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    expect((await requests(app))[0].fields.prompt).toBe('沙滩');
  });

  test('a Russian description: Recraft takes it, Bria is not sent it, said in the window', async ({ app }) => {
    await picture(app);
    await standIn(app);
    await frame(app, { right: 50 });
    const before = await steps(app);
    await apply(app);
    const win = dialog(app, 'Extend with AI'), why = win.locator('.warn-text', { hasText: 'Bria understands English only: write the description in English or leave the field empty.' });
    await win.locator('select').selectOption('bria');
    await win.locator('input[type=text]').fill('песчаный пляж');
    await expect(why).toBeVisible();
    await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
    await app.keyboard.press('Enter');
    await expect(win).toBeVisible();
    await expect(win.locator('input[type=text]')).toBeFocused();
    expect([await requests(app), await steps(app)]).toEqual([[], before]);
    // one longer than it takes: said too, and not cut
    await win.locator('input[type=text]').fill('sand '.repeat(140).trim());
    await expect(win.locator('.warn-text', { hasText: 'The description is too long: Bria takes up to 600 characters, and this one has 699.' })).toBeVisible();
    await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
    await win.locator('input[type=text]').fill('песчаный пляж');
    await win.locator('select').selectOption('recraft');
    await expect(why).toBeHidden();
    await ok(win);
    await expect.poll(async () => (await requests(app)).map(r => r.fields.prompt)).toEqual(['песчаный пляж']);
    await idle(app);
  });

  test('cancelled in the window, the frame stays and nothing is cropped; a part too small for the service is refused there', async ({ app }) => {
    await picture(app, 200, 100);
    await standIn(app);
    await frame(app, { right: 60 });
    const before = await steps(app);
    await apply(app);
    await dialog(app, 'Extend with AI').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await steps(app)).toEqual(before);
    // (the frame moved almost off the picture: 20 px of it left inside)
    await app.evaluate(() => { const t = window.__photopane.app.tool as unknown as { rect: unknown }; t.rect = { x: 180, y: 0, w: 200, h: 100 }; window.__photopane.app.update('overlay', 'options'); });
    await apply(app);
    const win = dialog(app, 'Extend with AI');
    await expect(win.locator('.warn-text', { hasText: 'The part of the image inside the frame is too small for this much extension: Recraft needs at least 256 px on each side.' })).toBeVisible();
    await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
    expect(await requests(app)).toEqual([]);
  });

  /** The frame set by its place, in the picture's pixels, and the options of the Crop tool. */
  const setFrame = async (page: Page, rect: { x: number; y: number; w: number; h: number }, o: Record<string, unknown> = {}) => {
    await page.evaluate(() => window.__photopane.setTool('crop'));
    await page.evaluate(([rect, o]) => {
      const pp = window.__photopane, t = pp.app.tool as unknown as { rect: unknown; o: Record<string, unknown> };
      Object.assign(t.o, { ratio: 'free', portrait: false, deletePixels: true, fill: 'ai' }, o);
      t.rect = rect;
      pp.app.update('overlay', 'options');
    }, [rect, o] as const);
  };
  /** The same crop without AI, its picture kept in the page, undone again. How many pixels of it are not opaque. */
  const plainCrop = async (page: Page, rect: Parameters<typeof setFrame>[1], o: Record<string, unknown> = {}) => {
    await setFrame(page, rect, { ...o, fill: 'transparent' });
    await apply(page);
    return page.evaluate(async () => {
      const pp = window.__photopane, w = window as unknown as { plain: ReturnType<typeof pp.pixels> };
      await pp.settle();
      w.plain = pp.pixels();
      pp.undo();
      await pp.settle();
      let clear = 0;
      for (let i = 3; i < w.plain.data.length; i += 4) if (w.plain.data[i] < 255) clear++;
      return { w: w.plain.width, h: w.plain.height, clear };
    });
  };
  /**
   * The crop with AI against the one without it: what is opaque in that is exactly the same in this, as is all of `old`,
   * where the canvas was (`changed`: the pixels that are not); everything else is drawn, up to the last pixel, and opaque
   * (`gaps`: not); of that, `soft` is how much was half transparent.
   */
  const againstPlain = (page: Page, old: { x: number; y: number; w: number; h: number }) => page.evaluate(old => {
    const now = window.__photopane.pixels(), { plain } = window as unknown as { plain: typeof now }, a = plain.data, b = now.data;
    let changed = 0, gaps = 0, drawn = 0, soft = 0;
    for (let y = 0; y < now.height; y++) for (let x = 0; x < now.width; x++) {
      const i = (y * now.width + x) * 4, inside = x >= old.x && y >= old.y && x < old.x + old.w && y < old.y + old.h;
      if (inside || a[i + 3] === 255) { if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) changed++; }
      else if (b[i + 3] === 255) { drawn++; if (a[i + 3]) soft++; } else gaps++;
    }
    return { size: [now.width - plain.width, now.height - plain.height], changed, gaps, drawn, soft };
  }, old);
  /** A 400 × 300 canvas with a photo on it, larger or moved: red and blue halves, with a white line down its middle. */
  const photoBeyond = (page: Page, x: number, y: number, w: number, h: number) => page.evaluate(async ([x, y, w, h]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: 'transparent' });
    await pp.addLayer({ name: 'Photo', x, y, width: w, height: h, fill: 'rgb(224,32,32)' });
    const l = pp.app.doc!.layers.find(l => l.name === 'Photo')!, g = l.content.ctx;
    g.fillStyle = 'rgb(32,64,224)'; g.fillRect(w / 2, 0, w / 2, h); g.fillStyle = '#fff'; g.fillRect(w / 2 - 2, 0, 4, h);
    l.content.markDirty({ x: 0, y: 0, w, h }); l.touch(); pp.app.commit('h.layerProps');
  }, [x, y, w, h] as const);

  test('a photo larger than the canvas that fills the new area by itself: a crop like any other, no window, nothing sent', async ({ app }) => {
    await photoBeyond(app, -200, -150, 800, 600);
    await standIn(app);
    const rect = { x: -100, y: 0, w: 500, h: 400 }, before = await steps(app);
    expect(await plainCrop(app, rect)).toEqual({ w: 500, h: 400, clear: 0 });
    await setFrame(app, rect);
    await apply(app);
    await expect.poll(() => steps(app)).toEqual([...before, 'tool.crop']);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await requests(app)).toEqual([]);
    expect(await againstPlain(app, { x: 0, y: 0, w: 500, h: 400 })).toEqual({ size: [0, 0], changed: 0, gaps: 0, drawn: 0, soft: 0 });
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).not.toContain('AI extension');
  });

  test('a photo that comes back for a part of the new area: that part is sent with the rest of it, and only what is past it is drawn', async ({ app }) => {
    await photoBeyond(app, -50, 0, 450, 330);
    await standIn(app);
    const rect = { x: -120, y: 0, w: 520, h: 380 };
    await plainCrop(app, rect);
    for (const s of SERVICES) {
      await setFrame(app, rect);
      await apply(app);
      const win = dialog(app, 'Extend with AI');
      await win.locator('select').selectOption(s.id);
      await ok(win);
      await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
      await idle(app);
      const r = (await requests(app)).at(-1)!;
      expect([r.service, r.w, r.h]).toEqual([s.id, 450, 330]);
      expect(await againstPlain(app, { x: 120, y: 0, w: 400, h: 300 })).toEqual({ size: [0, 0], changed: 0, gaps: 0, drawn: 520 * 380 - 450 * 330, soft: 0 });
      await app.evaluate(() => { window.__photopane.undo(); window.__photopane.undo(); });
    }
  });

  /** The window's sentence for what is sent though the canvas does not show it. */
  const BEYOND = 'This includes the part of the photo that is now beyond the edge of the canvas, where you can\'t see it: the crop brings it back.';
  for (const how of ['moved past the edge', 'cropped before with the cropped pixels kept'] as const) test(`a photo ${how}: the window says that what is not seen of it is sent too`, async ({ app }) => {
    await app.evaluate(async how => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 900, height: 600, background: '#6a9' });
      const l = pp.app.doc!.layers[0], g = l.content.ctx;
      // (someone at the right, whom the canvas does not show any more)
      g.fillStyle = 'rgb(250,20,250)'; g.fillRect(700, 200, 150, 250);
      l.content.markDirty({ x: 700, y: 200, w: 150, h: 250 }); l.touch(); pp.app.commit('h.layerProps');
      if (how === 'moved past the edge') { l.content.x += 260; l.touch(); pp.app.commit('tool.move'); }
    }, how);
    if (how !== 'moved past the edge') { await setFrame(app, { x: 0, y: 0, w: 640, h: 600 }, { deletePixels: false }); await apply(app); await idle(app); }
    await standIn(app);
    await setFrame(app, { x: how === 'moved past the edge' ? 260 : 0, y: 0, w: 1000, h: 600 });
    await apply(app);
    const win = dialog(app, 'Extend with AI');
    for (const s of SERVICES) {
      await win.locator('select').selectOption(s.id);
      await expect(win.getByText(BEYOND, { exact: true })).toBeVisible();
    }
    await ok(win);
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await idle(app);
    const sent = await pictureSent(app);
    expect([sent.w, sent.h]).toEqual([900, 600]);
    expect(Array.from(sent.data.slice((300 * 900 + 750) * 4, (300 * 900 + 750) * 4 + 4))).toEqual([250, 20, 250, 255]);
  });

  test('nothing but the canvas is sent: the window says nothing of what is past it, though something small is there', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Badge', x: 420, y: 100, width: 40, height: 40, fill: '#fe0' }));
    await standIn(app);
    await setFrame(app, { x: 0, y: 0, w: 500, h: 300 });
    await apply(app);
    const win = dialog(app, 'Extend with AI');
    await expect(win).toContainText('The part of the image inside the frame will be sent to Recraft');
    await expect(win).not.toContainText('beyond the edge of the canvas');
    await ok(win);
    await expect.poll(async () => (await requests(app)).map(r => [r.w, r.h])).toEqual([[400, 300]]);
    await idle(app);
  });

  test('something small past the canvas that comes back, with soft edges: the new area is drawn around it, not over it', async ({ app }) => {
    await picture(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Badge', x: -80, y: 100, width: 60, height: 60, fill: 'rgba(0,0,0,0)' });
      const l = pp.app.doc!.layers.find(l => l.name === 'Badge')!, g = l.content.ctx;
      g.fillStyle = 'rgb(250,220,40)'; g.beginPath(); g.arc(30, 30, 25, 0, 7); g.fill();
      l.content.markDirty({ x: 0, y: 0, w: 60, h: 60 }); l.touch(); pp.app.commit('h.layerProps');
    });
    await standIn(app);
    const rect = { x: -100, y: 0, w: 500, h: 300 };
    await plainCrop(app, rect);
    await setFrame(app, rect);
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    expect((await requests(app)).map(r => [r.w, r.h])).toEqual([[400, 300]]);
    const { drawn, soft, ...rest } = await againstPlain(app, { x: 100, y: 0, w: 400, h: 300 });
    expect(rest).toEqual({ size: [0, 0], changed: 0, gaps: 0 });
    expect(drawn).toBeGreaterThan(100 * 300 - 60 * 60);
    expect(soft, 'the circle\'s edge').toBeGreaterThan(50);
    expect(await at(app, 50, 130)).toEqual([250, 220, 40, 255]);
  });

  test('a shadow that falls on the new area: it lies on what is drawn, and no half-transparent band stays', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: 'transparent' });
      await pp.addLayer({ name: 'Photo', x: 0, y: 0, width: 400, height: 300, fill: 'rgb(224,32,32)', effects: { dropShadow: [{ enabled: true, distance: 8, size: 12 }] } });
    });
    await standIn(app);
    const rect = { x: 0, y: 0, w: 480, h: 360 };
    await plainCrop(app, rect);
    await setFrame(app, rect);
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    // (the photo's own part is what is sent)
    expect((await requests(app)).map(r => [r.w, r.h])).toEqual([[400, 300]]);
    const { soft, ...rest } = await againstPlain(app, { x: 0, y: 0, w: 400, h: 300 });
    expect(rest).toEqual({ size: [0, 0], changed: 0, gaps: 0, drawn: 480 * 360 - 400 * 300 });
    expect(soft).toBeGreaterThan(2000);
    // the black shadow darkens the new green as much as it is opaque (next to the photo the green is evened out by up to 25)
    const rows = await app.evaluate(() => {
      const { plain } = window as unknown as { plain: { width: number; data: Uint8ClampedArray } }, now = window.__photopane.pixels();
      return Array.from({ length: 20 }, (_, k) => { const i = (150 * now.width + 400 + k) * 4 + 1; return { green: now.data[i], open: 1 - plain.data[i + 2] / 255 }; });
    });
    expect(rows[0].open).toBeLessThan(0.7);
    for (const [k, { green, open }] of rows.entries()) {
      expect(green, `${k} px from the photo`).toBeGreaterThanOrEqual(155 * open - 2);
      expect(green, `${k} px from the photo`).toBeLessThanOrEqual(182 * open + 2);
    }
  });

  test('a new area all under something half transparent is still to be drawn: what is drawn shows through it', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Glass', x: 400, y: 0, width: 100, height: 300, fill: 'rgba(0,0,255,0.5)' }));
    await standIn(app);
    const rect = { x: 0, y: 0, w: 500, h: 300 };
    await plainCrop(app, rect);
    await setFrame(app, rect);
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    expect(await againstPlain(app, { x: 0, y: 0, w: 400, h: 300 })).toEqual({ size: [0, 0], changed: 0, gaps: 0, drawn: 100 * 300, soft: 100 * 300 });
    expectColor(await at(app, 480, 150), [GREEN[0] / 2, GREEN[1] / 2, (GREEN[2] + 255) / 2, 255], 4);
  });

  test('a frame over an empty part of the canvas: nothing seen, nothing sent; it is said, and the frame stays', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: 'transparent' });
      await pp.addLayer({ name: 'Photo', x: 0, y: 0, width: 150, height: 300, fill: 'rgb(224,32,32)' });
      // (hidden, a layer there is not seen either)
      await pp.addLayer({ name: 'Hidden', x: 200, y: 0, width: 200, height: 300, fill: 'rgb(32,64,224)' });
      pp.app.doc!.layers.find(l => l.name === 'Hidden')!.visible = false;
      pp.app.commit('h.layerProps');
    });
    await standIn(app);
    const before = await steps(app), frameNow = () => app.evaluate(() => (window.__photopane.app.tool as unknown as { rect: unknown }).rect), rect = { x: 160, y: 0, w: 400, h: 300 };
    for (const ratio of ['free', 'px:1200x630']) {
      await setFrame(app, rect, { ratio });
      await apply(app);
      await expect(toasts(app, 'Can\'t extend with AI: there\'s no image inside the crop frame to continue from').last()).toBeVisible();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect([await steps(app), await requests(app), await frameNow()]).toEqual([before, [], rect]);
    }
    // with an edge of the photo in the frame there is something to go on from
    await setFrame(app, { ...rect, x: 140 });
    await apply(app);
    await expect(dialog(app, 'Extend with AI')).toBeVisible();
    expect(await requests(app)).toEqual([]);
  });

  test('a preset in pixels: the same window, the area drawn at the preset\'s size, the photo\'s own part as the crop alone makes it', async ({ app }) => {
    await picture(app);
    // (detail, so that a pixel of the photo made otherwise is noticed)
    await app.evaluate(() => {
      const pp = window.__photopane, l = pp.app.doc!.layers[0], g = l.content.ctx;
      for (let i = 0; i < 60; i++) { g.fillStyle = `hsl(${i * 47},80%,50%)`; g.fillRect((i * 67) % 380, (i * 41) % 280, 17, 13); }
      l.content.markDirty({ x: 0, y: 0, w: 400, h: 300 }); l.touch(); pp.app.commit('h.layerProps');
    });
    await standIn(app);
    // Stories / Reels 1080 × 1920 out of a landscape picture; then a smaller size than the frame's
    for (const [ratio, rect, W, H, old] of [
      ['px:1080x1920', { x: 0, y: -205, w: 400, h: 711 }, 1080, 1920, { x: 0, y: 554, w: 1080, h: 810 }],
      ['px:1200x630', { x: -271, y: 0, w: 571, h: 300 }, 1200, 630, { x: 570, y: 0, w: 630, h: 630 }],
    ] as const) {
      const sent = (await requests(app)).length;
      expect(await plainCrop(app, rect, { ratio })).toEqual({ w: W, h: H, clear: W * H - old.w * old.h });
      await setFrame(app, rect, { ratio });
      await apply(app);
      const win = dialog(app, 'Extend with AI');
      await expect(win).toContainText(`Cost: ${money('recraft', 40)}`);
      expect((await requests(app)).length).toBe(sent);
      await ok(win);
      await expect.poll(async () => (await steps(app)).slice(-2)).toEqual(['tool.crop', 'cmd.outpaint']);
      await idle(app);
      const r = (await requests(app)).at(-1)!;
      expect([r.w, r.h]).toEqual([old.w, old.h]);
      expect(await againstPlain(app, old)).toEqual({ size: [0, 0], changed: 0, gaps: 0, drawn: W * H - old.w * old.h, soft: 0 });
      expectColor(await at(app, 5, 5), GREEN, 3);
      await app.evaluate(() => { window.__photopane.undo(); window.__photopane.undo(); });
    }
  });

  test('the description typed is offered again after a refusal and after Cancel, but not once the area is drawn, nor for another document', async ({ app }) => {
    await picture(app);
    await standIn(app, ['moderated']);
    await frame(app, { right: 50 });
    await apply(app);
    const win = dialog(app, 'Extend with AI'), field = win.locator('input[type=text]');
    await expect(field).toHaveValue('');
    await field.fill('a sandy beach with a pier');
    await ok(win);
    await expect(toasts(app, 'the service declined the request')).toBeVisible();
    await idle(app);
    await app.evaluate(() => window.__photopane.undo());
    await frame(app, { right: 50 });
    await apply(app);
    await expect(field).toHaveValue('a sandy beach with a pier');
    await expect(field).toBeFocused();
    // (all of it selected: another one is simply typed over it)
    await app.keyboard.type('sea');
    await expect(field).toHaveValue('sea');
    await ok(win);
    await expect.poll(async () => (await requests(app)).map(r => r.fields.prompt)).toEqual(['a sandy beach with a pier', 'sea']);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    const cancel = async () => { await win.getByRole('button', { name: 'Cancel', exact: true }).click(); await expect(app.locator('.dlg')).toHaveCount(0); };
    /** The window for the frame pulled out again in the document in front, and what its field holds. */
    const again = async (text: string) => {
      const { width, height } = await app.evaluate(() => window.__photopane.document());
      await setFrame(app, { x: 0, y: 0, w: width + 60, h: height });
      await apply(app);
      await expect(win).toBeVisible();
      await expect(field).toHaveValue(text);
    };
    // drawn: the next area starts with an empty field; typed and cancelled, it is there again
    await again('');
    await field.fill('a lighthouse');
    await cancel();
    await again('a lighthouse');
    await cancel();
    const first = await app.evaluate(() => window.__photopane.app.doc!.id);
    await picture(app);
    await again('');
    await cancel();
    await app.evaluate(id => { const a = window.__photopane.app; a.setDoc(a.docs.find(d => d.id === id)!); }, first);
    await again('a lighthouse');
    await cancel();
    expect(await app.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(/sandy beach|lighthouse/);
  });

  test('a long panorama: refused for its length, with the service that takes it; a large picture sent reduced: said, and only then', async ({ app }) => {
    await picture(app, 5000, 300);
    await standIn(app);
    await setFrame(app, { x: 0, y: -60, w: 5000, h: 420 });
    await apply(app);
    const win = dialog(app, 'Extend with AI');
    const why = win.locator('.warn-text', { hasText: 'With the new area, the image is larger than Recraft accepts (up to 4096 px on the long side). Reduced to fit, the original part would be under 256 px on its short side, which is too small. Bria can take it.' });
    await expect(why).toBeVisible();
    await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
    await win.locator('select').selectOption('bria');
    await expect(why).toBeHidden();
    await expect(win).not.toContainText('smaller size');
    await expect(win.locator('.dlg-foot .btn.primary')).toBeEnabled();
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await setFrame(app, { x: 0, y: -60, w: 4400, h: 420 });
    await apply(app);
    await expect(win).toContainText('The photo will be sent at a smaller size, 4096 × 279 px, so the new area may look less sharp than the photo itself.');
    await win.locator('select').selectOption('bria');
    await expect(win).not.toContainText('smaller size');
    expect(await requests(app)).toEqual([]);
  });

  test('Cancel while the service draws: the crop stays, the area transparent, and the charge is counted', async ({ app }) => {
    await picture(app);
    await standIn(app, ['wait']);
    const f = await frame(app, { right: 60 });
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.busy')).toHaveCount(0);
    await expect(toasts(app, 'Canceled')).toBeVisible();
    await go(app);
    await expect.poll(() => spent(app, 'recraft')).toEqual([40, 1]);
    await idle(app);
    expect((await steps(app)).at(-1)).toBe('tool.crop');
    expect((await at(app, f.w - 1, 10))[3]).toBe(0);
    expect(await at(app, 10, 10)).toEqual(RED);
  });

  test('a document in another colour profile and a frame between pixels: the service is sent sRGB, the area comes back in the profile and covers all that was added', async ({ app }) => {
    await picture(app, 300, 200);
    /** A colour of one of the two spaces in the other. */
    const convert = (c: number[], toDoc: boolean) => app.evaluate(([c, toDoc]) => {
      const pp = window.__photopane, px = new Uint8ClampedArray(c), p = pp.app.doc!.colorProfile;
      pp.internals.colorspace.convertPixels(px, toDoc ? null : p, toDoc ? p : null);
      return Array.from(px);
    }, [c, toDoc] as const);
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.setIccProfile(pp.internals.colorspace.makeIcc('p3')); pp.app.commit('cmd.colorProfile'); await pp.settle(); });
    await standIn(app);
    await frame(app, { right: 40 });
    await app.evaluate(() => { const t = window.__photopane.app.tool as unknown as { rect: unknown }; t.rect = { x: -10.4, y: 0, w: 350.7, h: 230.5 }; window.__photopane.app.update('overlay', 'options'); });
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    const { data } = await pictureSent(app), srgb = await convert(RED, false);
    expect(Math.abs(srgb[0] - RED[0]), 'the two spaces differ').toBeGreaterThan(5);
    expectColor([...data.slice(0, 4)], srgb, 2);
    const after = await whole(app);
    expect([after.w, after.h]).toEqual([351, 231]);
    for (const [x, y] of [[0, 0], [9, 100], [310, 100], [350, 0], [350, 230], [0, 230], [150, 200]]) expect(after.data[(y * after.w + x) * 4 + 3], `${x}, ${y}`).toBe(255);
    expectColor(after.data.slice((100 * 351 + 350) * 4, (100 * 351 + 350) * 4 + 4), await convert(GREEN, true), 3);
    expect(await at(app, 10, 0)).toEqual(RED);
    expect(await at(app, 309, 199)).toEqual(BLUE);
  });

  test('the new layer alone is chosen afterwards, not with the layers chosen before: Delete takes only it', async ({ app }) => {
    await picture(app);
    await standIn(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      for (const [i, name] of ['One', 'Two'].entries()) await pp.addLayer({ name, x: 20 + i * 60, y: 20, width: 40, height: 40, fill: '#ffffff' });
      const d = pp.app.doc!;
      pp.app.layersPanel.setSelected(d, d.layers.filter(l => /One|Two/.test(l.name)));
      pp.app.update('all');
    });
    await setFrame(app, { x: 0, y: 0, w: 460, h: 300 });
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['AI extension']);
    await app.evaluate(() => window.__photopane.run('deleteLayer'));
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'One', 'Two']);
  });

  test('a file placed while the service draws stays above the new area, which is not lost', async ({ app }) => {
    await picture(app);
    await standIn(app, ['wait']);
    const f = await frame(app, { right: 60 });
    await apply(app);
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await app.evaluate(x => window.__photopane.addLayer({ name: 'Placed', x, y: 0, width: 20, height: 20, fill: '#ffffff' }), f.w - 20);
    await go(app);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.outpaint');
    await idle(app);
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'AI extension', 'Placed']);
    expect([await at(app, f.w - 5, 5), await at(app, 399, 5)]).toEqual([WHITE, BLUE]);
    expectColor(await at(app, f.w - 5, 200), GREEN, 3);
  });
});

test.describe('the picture changed while the services worked', () => {
  /** Two layers, «One» and «Two», both chosen. */
  const two = (page: Page) => page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 100, background: '#ffffff' });
    for (const [i, name] of ['One', 'Two'].entries()) await pp.addLayer({ name, x: 10 + i * 100, y: 20, width: 80, height: 60, fill: i ? 'rgb(32,64,224)' : 'rgb(224,32,32)' });
    const d = pp.app.doc!, ls = d.layers.filter(l => l.name !== 'Background');
    d.setActive(ls[1]);
    pp.app.layersPanel.setSelected(d, ls);
    pp.app.update('all');
    await pp.settle();
  });
  /** What a layer has come to: a mask, or the green of the upscaler; and what is selected in its left part. */
  const look = (page: Page) => page.evaluate(() => {
    const d = window.__photopane.app.doc!, sel = d.selection?.mask.getContext('2d', { willReadFrequently: true });
    return d.layers.filter(l => /One|Two/.test(l.name)).map(l => !!l.mask || l.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(5, 5, 1, 1).data[1] > 150 || (sel?.getImageData(l.x + 5, 50, 1, 1).data[3] ?? 0) > 200);
  });
  const COMMANDS = [['enhanceQuality', 'Enhance Quality'], ['removeBg', 'Remove Background'], ['selectSubject', 'Select Subject']] as const;

  test('a layer placed elsewhere: the results are applied', async ({ app }) => {
    for (const [cmd, title] of COMMANDS) {
      await two(app);
      await standIn(app, ['ok', 'wait']);
      await ok(await open(app, cmd, title, 'recraft'));
      await expect.poll(async () => (await requests(app)).length).toBe(2);
      await app.evaluate(() => window.__photopane.addLayer({ name: 'Placed', x: 250, y: 0, width: 20, height: 20, fill: '#00ff00' }));
      await go(app);
      await expect.poll(() => look(app), cmd).toEqual([true, true]);
      await idle(app);
      await expect(toasts(app, 'The document changed')).toHaveCount(0);
      expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toContain('Placed');
    }
  });

  test('one of the layers changed itself: its result is not put on it, the other\'s is, and it is offered again', async ({ app }) => {
    for (const [cmd, title] of COMMANDS) {
      await two(app);
      await standIn(app, ['ok', 'wait']);
      await ok(await open(app, cmd, title, 'recraft'));
      await expect.poll(async () => (await requests(app)).length).toBe(2);
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.fillRect(pp.layers().find(l => l.name === 'Two')!.id, { x: 110, y: 20, w: 80, h: 60 }, '#222222');
      });
      await go(app);
      const again = dialog(app, title);
      await expect(again).toContainText('Failed: Two. The document changed while the request was running, so the result wasn\'t applied.');
      await idle(app);
      expect(await look(app), cmd).toEqual([true, false]);
      await again.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('the canvas resized: nothing is put on it', async ({ app }) => {
    await two(app);
    await standIn(app, ['ok', 'wait']);
    await ok(await open(app, 'removeBg', 'Remove Background', 'recraft'));
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await app.evaluate(() => { const pp = window.__photopane; pp.app.doc!.width = 320; pp.app.commit('cmd.canvasSize'); });
    await go(app);
    await expect(toasts(app, 'Error: The document changed while the request was running').getByRole('button', { name: 'Close', exact: true })).toBeVisible();
    await idle(app);
    expect(await look(app)).toEqual([false, false]);
  });
});

test.describe('paid for, and the memory runs out for the result', () => {
  for (const cmd of ['Extend with AI', 'Upscale (AI)'] as const) for (const where of ['as it is made ready', 'as its History step is made'] as const) {
    test(`${cmd}, ${where}: it is said that it was charged for, the picture is as it was, and another try goes through`, async ({ app }) => {
      const price = cmd === 'Upscale (AI)' ? 4 : 40;
      await picture(app);
      await app.evaluate(() => window.__photopane.addLayer({ name: 'Glass', x: 100, y: 100, width: 100, height: 100, fill: 'rgba(0,255,0,0.5)' }));
      await standIn(app, ['wait']);
      const now = () => everything(app);
      const begin = async () => {
        if (cmd === 'Upscale (AI)') { await ok(await open(app, 'upscale', cmd, 'recraft')); return; }
        await app.evaluate(async () => {
          const pp = window.__photopane;
          await pp.setTool('crop', { ratio: 'free', portrait: false, deletePixels: true, fill: 'ai' });
          (pp.app.tool as unknown as { rect: unknown }).rect = { x: -100, y: 0, w: 500, h: 300 };
          pp.app.update('overlay', 'options');
        });
        await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
        await ok(dialog(app, cmd));
      };
      await begin();
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      const before = await now();
      await app.evaluate(where => {
        const fail = () => { throw new RangeError('Array buffer allocation failed'); };
        const h = window.__photopane.app.doc!.history, make = document.createElement;
        if (where === 'as its History step is made') { h.push = () => { delete (h as { push?: unknown }).push; fail(); }; return; }
        // (the second canvas made once the answer is there: the first has the answer itself)
        let canvases = 0;
        document.createElement = function (this: Document, tag: string, o?: ElementCreationOptions) {
          if (tag === 'canvas' && ++canvases === 2) { document.createElement = make; fail(); }
          return make.call(this, tag, o);
        } as typeof make;
      }, where);
      await go(app);
      await expect(toasts(app, 'Error: Recraft: the operation was charged, but the result couldn\'t be added to the document. If you try again, you\'ll be charged again').getByRole('button', { name: 'Close', exact: true })).toBeVisible();
      await idle(app);
      expect(await now()).toEqual(before);
      expect(await spent(app, 'recraft')).toEqual([price, 1]);
      if (cmd !== 'Upscale (AI)') await app.evaluate(() => window.__photopane.undo());
      await begin();
      await expect.poll(async () => (await steps(app)).at(-1), { timeout: 20_000 }).toBe(cmd === 'Upscale (AI)' ? 'cmd.upscale' : 'cmd.outpaint');
      await idle(app);
      expect((await now()).size.slice(0, 2)).toEqual(cmd === 'Upscale (AI)' ? [800, 600] : [500, 300]);
      expect(await spent(app, 'recraft')).toEqual([2 * price, 2]);
    });
  }
});

test.describe('Upscale with a local model, and the memory runs out for the result (#13425)', () => {
  // (the document is resized layer by layer, from the lowest; the selection, the guides and the size come last)
  for (const [where, last] of [['at the first layer', null], ['at a mask, its layer resized already', 'Glass'], ['at the selection, all the layers resized', 'Top'], ['as the History step is made', 'step']] as const) {
    test(`${where}: it is said, the document is as it was, unsaved mark and all, and another try goes through`, async ({ app }) => {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        pp.stubModels();
        await pp.newDocument({ width: 200, height: 120, background: 'rgb(224,32,32)' });
        const l = await pp.addLayer({ name: 'Glass', x: 30, y: 20, width: 90, height: 70, fill: 'rgba(0,120,255,0.5)' });
        await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true, size: 6 }] } });
        const glass = pp.app.doc!.find(l.id)!, m = glass.addMask(200, 120, 255);
        m.ctx.clearRect(30, 20, 40, 30); m.markDirty(); glass.touch();
        pp.app.commit('cmd.layerMask');
        await pp.setTool('text', { font: 'Arial', size: 30 });
      });
      await clickAt(app, 20, 100);
      await expect(app.locator('.text-input-proxy')).toBeFocused();
      await app.keyboard.insertText('Sea');
      await app.keyboard.press('Escape');
      await app.evaluate(async () => {
        const pp = window.__photopane, d = pp.app.doc!, glass = d.layers.find(l => l.name === 'Glass')!;
        await pp.addLayer({ name: 'Top', x: 150, y: 10, width: 30, height: 30, fill: '#ffffff' });
        await pp.addLayer({ name: 'Undone', x: 0, y: 0, width: 10, height: 10, fill: '#000000' });
        await pp.undo();
        await pp.select({ ellipse: [40, 30, 100, 60] });
        d.guides = { h: [15.5], v: [60, 130] };
        d.setActive(glass);
        d.history.amend();
        pp.app.update('all');
        await pp.settle();
        // (as if just saved)
        d.dirty = false;
      });
      const now = () => everything(app);
      const before = await now(), win = await open(app, 'upscale', 'Upscale (AI)', 'local');
      expect(before).toMatchObject({ unsaved: false, size: [200, 120, 1, 1, before.size[4]], guides: { h: [15.5], v: [60, 130] }, history: { canRedo: true } });
      expect(before.layers.map(l => [l.name, !!l.mask, l.text?.text ?? ''])).toEqual([['Background', false, ''], ['Glass', true, ''], ['Sea', false, 'Sea'], ['Top', false, '']]);
      expect(before.selection![0]).toEqual({ x: 40, y: 30, w: 100, h: 60 });
      await app.evaluate(last => {
        const d = window.__photopane.app.doc!, h = d.history, make = document.createElement;
        const fail = () => { throw new RangeError('Array buffer allocation failed'); };
        if (last === 'step') { h.push = () => { delete (h as { push?: unknown }).push; fail(); }; return; }
        const l = d.layers.find(l => l.name === last), w = l?.canvas.width;
        // (`scaleX` changes as the resize begins)
        document.createElement = function (this: Document, tag: string, o?: ElementCreationOptions) {
          if (tag === 'canvas' && d.scaleX !== 1 && (!l || l.canvas.width !== w)) { document.createElement = make; fail(); }
          return make.call(this, tag, o);
        } as typeof make;
      }, last);
      await ok(win);
      await dialog(app, 'Model download').locator('.btn.primary').click();
      await expect(toasts(app, 'Error: the result couldn\'t be added to the document, which is unchanged. There may not be enough memory')).toBeVisible();
      await idle(app);
      await expect(toasts(app, 'Done')).toHaveCount(0);
      expect(await now()).toEqual(before);

      await ok(await open(app, 'upscale', 'Upscale (AI)', 'local'));
      await expect(toasts(app, 'Done')).toBeVisible();
      await idle(app);
      const after = await now();
      expect(after).toMatchObject({ size: [400, 240, 2, 2, before.size[4]], unsaved: true, guides: { h: [31], v: [120, 260] } });
      expect(after.history.steps).toEqual([...before.history.steps.slice(0, before.history.index + 1), 'cmd.upscale']);
    });
  }
});

test.describe('what is said when a paid request fails, or its result is not used, stays until it is closed (#13424)', () => {
  const FAILED = 'Error: Recraft: the service isn\'t responding right now — please try again later';
  const CHANGED = 'The document changed while the request was running, so the result wasn\'t applied';

  test('it is there after any other message has gone, holds nothing up, is there once when said again, and its × closes it', async ({ app }) => {
    await picture(app);
    await standIn(app, ['server', 'server']);
    const said = toasts(app, FAILED), fail = async (n: number) => {
      await ok(await open(app, 'upscale', 'Upscale (AI)', 'recraft'));
      await expect.poll(async () => (await requests(app)).length).toBe(n);
      await expect(said).toBeVisible();
      await idle(app);
    };
    await fail(1);
    await expect(app.getByRole('alert')).toContainText(FAILED);
    await app.waitForTimeout(6500);
    await expect(said).toBeVisible();
    // the keys are the editor's, and a click goes through it to the picture
    await app.keyboard.press('b');
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
    const over = await middle(said);
    expect(await app.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.toast'), over)).toBe(false);
    // no window: the next command opens over it
    await fail(2);
    await expect(app.locator('.toast.error')).toHaveCount(1);
    // the × leaves the keyboard where it is
    const field = app.locator('.nav-pct');
    await field.focus();
    await said.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(said).toHaveCount(0);
    await expect(field).toBeFocused();
  });

  test('the result of Upscale and of a crop with «Extend with AI» for a document changed meanwhile', async ({ app }) => {
    const close = async () => {
      await toasts(app, CHANGED).getByRole('button', { name: 'Close', exact: true }).click();
      await expect(toasts(app, CHANGED)).toHaveCount(0);
      await idle(app);
    };
    await picture(app);
    await standIn(app, ['wait', 'wait']);
    await ok(await open(app, 'upscale', 'Upscale (AI)', 'recraft'));
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Placed', x: 0, y: 0, width: 20, height: 20, fill: '#00ff00' }));
    await go(app);
    await close();
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setTool('crop', { ratio: 'free', portrait: false, deletePixels: true, fill: 'ai' });
      (pp.app.tool as unknown as { rect: unknown }).rect = { x: -100, y: 0, w: 500, h: 300 };
      pp.app.update('overlay', 'options');
    });
    await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
    await ok(dialog(app, 'Extend with AI'));
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await app.evaluate(() => window.__photopane.undo());
    await go(app);
    await close();
  });

  test('in Russian, with the largest text in a narrow window: the whole of it is seen, its × named', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); localStorage.setItem('pp.textSize', 'xlarge'); });
    await app.setViewportSize({ width: 700, height: 600 });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app);
    await standIn(app, ['broken']);
    await ok(await open(app, 'removeBg', 'Удалить фон', 'recraft'));
    const said = toasts(app, 'операция оплачена, но прочитать полученное изображение не удалось. Если повторить, деньги спишутся ещё раз'), x = said.getByRole('button', { name: 'Закрыть', exact: true });
    await expect(said).toBeVisible();
    await idle(app);
    const [box, cross] = [(await said.boundingBox())!, (await x.boundingBox())!];
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(700);
    expect(box.y).toBeGreaterThan(300);
    expect(cross.x + cross.width).toBeLessThanOrEqual(box.x + box.width);
    expect(await said.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    await x.click();
    await expect(said).toHaveCount(0);
  });

  test('the language switched while it is there: its × is named in the new one, and a message that is one phrase is said in it', async ({ app }) => {
    await picture(app);
    await standIn(app, ['server', 'wait']);
    await ok(await open(app, 'upscale', 'Upscale (AI)', 'recraft'));
    await expect(toasts(app, FAILED)).toBeVisible();
    await idle(app);
    await ok(await open(app, 'upscale', 'Upscale (AI)', 'recraft'));
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Placed', x: 0, y: 0, width: 20, height: 20, fill: '#00ff00' }));
    await go(app);
    await expect(toasts(app, CHANGED)).toBeVisible();
    await idle(app);
    await app.evaluate(() => window.__photopane.run('settings'));
    await dialog(app, 'Settings').locator('select').first().selectOption('ru');
    await expect(toasts(app, 'Пока шёл запрос, документ изменился, поэтому результат не применён')).toBeVisible();
    await expect(toasts(app, CHANGED)).toHaveCount(0);
    // (with the window open: they are over it)
    const close = app.getByRole('alert').getByRole('button', { name: 'Закрыть', exact: true });
    await expect(close).toHaveCount(2);
    await close.first().click();
    await expect(close).toHaveCount(1);
    await close.click();
    await expect(app.getByRole('alert')).toHaveCount(0);
  });

  test('an error of a local model goes by itself, as it did', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => { window.__photopane.stubModels({ failRuns: [1] }); });
    await ok(await open(app, 'upscale', 'Upscale (AI)', 'local'));
    await dialog(app, 'Model download').locator('.btn.primary').click();
    const said = toasts(app, 'Error: stand-in: the run failed');
    await expect(said).toBeVisible();
    await expect(said.getByRole('button')).toHaveCount(0);
    await expect(said).toHaveCount(0, { timeout: 15_000 });
  });
});

test('a Stability AI chosen before: every window opens with the local model, without an error, and its key is not asked for', async ({ app }) => {
  await app.evaluate(() => {
    const a = window.__photopane.app;
    a.settings.ai = { upscaleEngine: 'stability', enhanceEngine: 'stability', subjectEngine: 'stability' };
    a.settings.batch = { enhance: true, enhanceEngine: 'stability', removeBg: true, bgEngine: 'stability' };
    a.saveSettings();
  });
  await app.reload();
  await app.waitForFunction(() => !!window.__photopane);
  await picture(app);
  for (const [cmd, title] of [['upscale', 'Upscale (AI)'], ['enhanceQuality', 'Enhance Quality'], ['removeBg', 'Remove Background'], ['selectSubject', 'Select Subject'], ['batch', 'Batch Processing']] as const) {
    await app.evaluate(c => window.__photopane.run(c), cmd);
    const win = dialog(app, title);
    if (cmd === 'batch') {
      for (const row of ['Enhance quality', 'Remove background']) await expect(win.locator('.batch-row', { hasText: row }).locator('select')).toHaveValue(/^local/);
      await expect(win).not.toContainText('API key');
    } else await expect(win.locator('select').first()).toHaveValue(/^local/);
    await expect(win).not.toContainText('Stability');
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);
  }
  await expect(app.locator('.toast')).toHaveCount(0);
});

test('Enter pressed while OK is off agrees to nothing chosen in the same moment', async ({ app }) => {
  await standIn(app);
  await app.evaluate(() => window.__photopane.newDocument({ width: 400, height: 300, background: 'transparent' }));
  const win = await open(app, 'upscale', 'Upscale (AI)', 'recraft');
  await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
  // (both before the page has its next turn, as on a busy machine)
  await win.locator('select').first().evaluate(e => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    (e as HTMLSelectElement).value = 'local';
    e.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(win.locator('.dlg-foot .btn.primary')).toBeEnabled();
  await app.evaluate(() => window.__photopane.settle());
  // the window alone is there: no question about the model, nothing begun
  await expect(app.locator('.dlg')).toHaveCount(1);
  await expect(app.locator('.busy')).toHaveCount(0);
  await expect(win).toBeVisible();
});

test('Upscale of a picture on which nothing is seen: nothing is sent to a service, and the window says why', async ({ app }) => {
  await standIn(app);
  for (const hidden of [false, true]) {
    // (an empty canvas; one whose only layer is hidden)
    await app.evaluate(async hidden => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: hidden ? '#c08040' : 'transparent' });
      if (hidden) { pp.app.doc!.layers[0].visible = false; pp.app.doc!.invalidate(); pp.app.commit('h.layerProps'); }
    }, hidden);
    for (const s of SERVICES) {
      const win = await open(app, 'upscale', 'Upscale (AI)', s.id), why = win.locator('.warn-text', { hasText: `Nothing is visible in the image, so there's nothing to send to ${s.name}.` });
      await expect(why).toBeVisible();
      await expect(win).not.toContainText('Cost');
      await expect(win.locator('.dlg-foot .btn.primary')).toBeDisabled();
      await app.keyboard.press('Enter');
      await expect(win).toBeVisible();
      // (a local model costs nothing: nothing is refused)
      await win.locator('select').first().selectOption('local');
      await expect(win.locator('.warn-text:visible')).toHaveCount(0);
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  }
  expect([await requests(app), await spent(app, 'recraft'), await spent(app, 'bria')]).toEqual([[], [0, 0], [0, 0]]);
});

test.describe('batch processing through the services', () => {
  const files = async (page: Page) => batchFolder(page, { 'a.png': await quartersFile(page, 300, 260), 'b.png': await quartersFile(page, 320, 300), 'c.png': await quartersFile(page, 280, 280) });
  const row = (page: Page, label: string) => dialog(page, 'Batch Processing').locator('.batch-row', { hasText: label });
  /** The window with a folder of three pictures and these steps on, each by its engine. */
  async function batch(page: Page, on: Record<string, string>) {
    await files(page);
    await page.evaluate(() => window.__photopane.run('batch'));
    const win = dialog(page, 'Batch Processing');
    await win.getByRole('button', { name: 'Choose folder' }).click();
    await expect(win.getByText('Images in "Photos": 3')).toBeVisible();
    await row(page, 'Reduce by the long side').locator('.check').click();
    for (const [label, engine] of Object.entries(on)) {
      await row(page, label).locator('.check').click();
      await row(page, label).locator('select').last().selectOption(engine);
    }
    return win;
  }

  test('the price of a file and of all of them, or from how much it is; what is charged is said once, at the end', async ({ app }) => {
    await standIn(app);
    const win = await batch(app, { 'Remove background': 'recraft', 'Enhance quality': 'bria' });
    const cloud = win.locator('.batch-cloud');
    await expect(cloud).toContainText('Recraft: 10 units ($0.01) per file, 30 units ($0.03) in all · 1,000 units ($1.00) remaining');
    await expect(cloud).toContainText('Bria: from $0.064 per file, depending on its size · only images up to 16 MP · a new account gets its first 100 operations free');
    await win.getByRole('button', { name: 'Process', exact: true }).click();
    // (Bria's upscaler is asked about each picture 7 s later)
    await expect(toasts(app, 'Done. Images processed: 3')).toBeVisible({ timeout: 50_000 });
    const sent = await requests(app);
    expect(sent.map(r => [r.service, r.op, r.w, r.h])).toEqual([[300, 260], [320, 300], [280, 280]].flatMap(([w, h]) => [['bria', 'upscale', w, h], ['recraft', 'removeBg', w, h]]));
    expect([await spent(app, 'bria'), await spent(app, 'recraft')]).toEqual([[3 * 64, 3], [30, 3]]);
    await expect(toasts(app, 'Bria: list price $0.192')).toHaveCount(1);
    await expect(toasts(app, 'Recraft: spent 30 units ($0.03), 970 units ($0.97) remaining')).toHaveCount(1);
    const out = await batchWritten(app), a = await decode(app, unb64(out['a.png']), [[10, 10], [290, 10]]);
    expect([Object.keys(out).sort(), a.width, a.height]).toEqual([['a.png', 'b.png', 'c.png'], 300, 260]);
    expectColor(a.colors[0], GREEN, 3);
    expect(a.colors[1][3]).toBe(0);
  });

  test('the memory runs out as an enhanced file is scaled back: the file is listed as charged for, the others are done', async ({ app }) => {
    await standIn(app, ['wait']);
    const win = await batch(app, { 'Enhance quality': 'recraft' });
    await win.getByRole('button', { name: 'Process', exact: true }).click();
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await failNextRead(app);
    await go(app);
    const result = dialog(app, 'Batch Processing').filter({ hasText: 'a.png' });
    await expect(result).toContainText('a.png: Recraft: the operation was charged, but the result couldn\'t be added to the document. If you try again, you\'ll be charged again');
    await expect(result).toContainText('Recraft: spent 12 units ($0.012)');
    expect(Object.keys(await batchWritten(app)).sort()).toEqual(['b.png', 'c.png']);
  });

  test('before it starts, the window says which services the images go to, whole, and that the cost is charged there; nothing of it for a local model', async ({ app }) => {
    await standIn(app);
    const win = await batch(app, { 'Remove background': 'local' }), cloud = win.locator('.batch-cloud'), bg = row(app, 'Remove background').locator('select');
    await expect(cloud).toBeHidden();
    await bg.selectOption('recraft');
    await expect(cloud).toContainText('Recraft: 10 units ($0.01) per file');
    await expect(cloud).toContainText('Your images will be sent to Recraft whole, and the cost will be charged to your account there.');
    await row(app, 'Upscale').locator('.check').click();
    await row(app, 'Upscale').locator('select').last().selectOption('bria');
    await expect(cloud).toContainText('Your images will be sent to Bria and Recraft whole, and the cost will be charged to your accounts there.');
    // (one service for both steps is named once)
    await bg.selectOption('bria');
    await expect(cloud).toContainText('Your images will be sent to Bria whole, and the cost will be charged to your account there.');
    await row(app, 'Upscale').locator('.check').click();
    await bg.selectOption('localFast');
    await expect(cloud).toBeHidden();
    expect(await requests(app)).toEqual([]);
  });

  test('Topaz Labs in the desktop app: the price is not known beforehand, which is said, and where the images go', async ({ app }) => {
    await standIn(app, [], { desktop: true });
    await app.evaluate(() => window.__photopane.run('batch'));
    const cloud = dialog(app, 'Batch Processing').locator('.batch-cloud');
    await row(app, 'Enhance quality').locator('.check').click();
    await row(app, 'Enhance quality').locator('select').selectOption('topaz');
    await expect(cloud).toContainText('Topaz Labs: the price of each file depends on its size and isn\'t known beforehand');
    await expect(cloud).toContainText('Your images will be sent to Topaz Labs whole, and the cost will be charged to your account there.');
  });

  test('an empty account stops it at once; a picture refused for itself does not', async ({ app }) => {
    test.setTimeout(90_000);
    await standIn(app, ['moderated', 'ok', 'credits']);
    const win = await batch(app, { 'Remove background': 'recraft' });
    await win.getByRole('button', { name: 'Process', exact: true }).click();
    const result = dialog(app, 'Batch Processing').filter({ hasText: 'a.png' });
    await expect(result).toContainText('a.png: Recraft: the service declined the request due to content moderation');
    await expect(result).toContainText('c.png: Recraft: your account balance there is too low');
    await expect(result).toContainText('Recraft: spent 10 units ($0.01)');
    expect((await requests(app)).length).toBe(3);
    expect(Object.keys(await batchWritten(app))).toEqual(['b.png']);
  });

  test('a half-transparent file without its background is as transparent as it was', async ({ app }) => {
    await standIn(app);
    const win = await batch(app, { 'Remove background': 'recraft' });
    await batchFolder(app, { 'glass.png': await app.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 300; c.height = 260;
      const g = c.getContext('2d')!; g.fillStyle = 'rgba(224,32,32,0.5)'; g.fillRect(0, 0, 300, 260);
      return window.__photopane.base64(new Uint8Array(await (await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'))).arrayBuffer()));
    }) });
    await win.getByRole('button', { name: 'Choose folder' }).click();
    await expect(win.getByText('Images in "Photos": 1')).toBeVisible();
    await win.getByRole('button', { name: 'Process', exact: true }).click();
    await expect(toasts(app, /^Done/).first()).toBeVisible({ timeout: 20_000 });
    const { colors } = await decode(app, unb64((await batchWritten(app))['glass.png']), [[60, 130], [240, 130]]);
    expect(Math.abs(colors[0][3] - 128)).toBeLessThanOrEqual(1);
    expect(colors[1][3]).toBe(0);
  });

  test('a file on which nothing is seen is not sent, but listed; the others are done', async ({ app }) => {
    await standIn(app);
    const empty = await app.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 300; c.height = 200;
      return window.__photopane.base64(new Uint8Array(await (await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'))).arrayBuffer()));
    });
    for (const [step, op] of [['Upscale', 'upscale'], ['Remove background', 'removeBg']] as const) {
      const win = await batch(app, { [step]: 'recraft' }), before = (await requests(app)).length;
      await batchFolder(app, { 'empty.png': empty, 'full.png': await quartersFile(app, 300, 260) });
      await win.getByRole('button', { name: 'Choose folder' }).click();
      await expect(win.getByText('Images in "Photos": 2')).toBeVisible();
      await win.getByRole('button', { name: 'Process', exact: true }).click();
      const result = dialog(app, 'Batch Processing').filter({ hasText: 'empty.png' });
      await expect(result).toContainText('empty.png: Nothing is visible in the image, so there\'s nothing to send to Recraft.');
      expect((await requests(app)).slice(before).map(r => [r.op, r.w, r.h])).toEqual([[op, 300, 260]]);
      expect(Object.keys(await batchWritten(app))).toEqual(['full.png']);
      await app.keyboard.press('Escape');
      await expect(app.locator('.dlg')).toHaveCount(0);
      await app.evaluate(() => { delete (window.__photopane.app.settings as { batch?: unknown }).batch; });
    }
  });

  test('a picture larger than the service enlarges is not sent: it is listed, with the size it could take', async ({ app }) => {
    await standIn(app);
    const win = await batch(app, { Upscale: 'recraft' });
    await batchFolder(app, { 'big.png': await quartersFile(app, 1100, 600), 'small.png': await quartersFile(app, 300, 200) });
    await win.getByRole('button', { name: 'Choose folder' }).click();
    await expect(win.getByText('Images in "Photos": 2')).toBeVisible();
    // (the limit is said next to the price)
    await expect(win.locator('.batch-cloud')).toContainText('Recraft: 4 units ($0.004) per file, 8 units ($0.008) in all · only images up to 2048 px on the long side · 1,000 units ($1.00) remaining');
    await row(app, 'Upscale').locator('select').first().selectOption('4');
    await expect(win.locator('.batch-cloud')).toContainText('images up to 1024 px on the long side');
    await win.getByRole('button', { name: 'Process', exact: true }).click();
    await expect(dialog(app, 'Batch Processing').filter({ hasText: 'big.png' })).toContainText('big.png: Recraft can upscale images up to 1024 × 558 px by 4x, and this one is 1100 × 600. Choose another engine.');
    expect((await requests(app)).map(r => [r.w, r.h])).toEqual([[300, 200]]);
    expect(await decode(app, unb64((await batchWritten(app))['small.png']))).toMatchObject({ width: 1200, height: 800 });
  });
});

test.describe('Settings: the cloud services', () => {
  const service = (page: Page, id: string) => dialog(page, 'Settings').locator(`[data-service=${id}]`);

  test('each with its key, where one is made and what is left, or that it is not told; and what PhotoPane has spent, in the service\'s own money', async ({ app }) => {
    await picture(app);
    await standIn(app);
    for (const s of SERVICES) {
      const before = (await steps(app)).length;
      await ok(await open(app, 'removeBg', 'Remove Background', s.id));
      await expect.poll(async () => (await steps(app)).length).toBe(before + 1);
      await idle(app);
    }
    await app.evaluate(() => window.__photopane.run('settings'));
    await service(app, 'recraft').scrollIntoViewIfNeeded();
    await expect(service(app, 'recraft')).toContainText('Balance: 990 units ($0.99)');
    await expect(service(app, 'recraft').getByRole('link')).toHaveAttribute('href', 'https://www.recraft.ai/app/api/api-keys');
    await expect(service(app, 'bria').getByRole('link')).toHaveAttribute('href', 'https://platform.bria.ai/organization-management/api-keys');
    await expect(service(app, 'bria')).toContainText('Bria shows the account balance only on its own website. A new account gets its first 100 operations free. PhotoPane can\'t tell which of yours were free, so it counts them all at list prices.');
    await expect(service(app, 'bria').locator('.ai-balance')).toHaveCount(0);
    const usage = dialog(app, 'Settings').locator('.ai-usage');
    await expect(usage).toContainText('Recraft: 10 units ($0.01), 1 request');
    await expect(usage).toContainText('Bria: $0.018 at list prices, 1 request');
    await expect(dialog(app, 'Settings')).not.toContainText('Stability');
    // in the other language at once
    await dialog(app, 'Settings').locator('select').first().selectOption('ru');
    const ru = dialog(app, 'Настройки');
    await expect(ru.locator('[data-service=bria]')).toContainText('Создать ключ можно здесь: platform.bria.ai/organization-management/api-keys');
    await expect(ru.locator('[data-service=bria]')).toContainText('Bria показывает остаток на счёте только на своём сайте. На новом счёте первые 100 операций бесплатны. PhotoPane не знает, какие из ваших операций были бесплатными, поэтому считает расход по прайсу.');
    await expect(ru.locator('[data-service=recraft]')).toContainText('Остаток: 990 единиц ($0,99)');
    await expect(ru.locator('.ai-usage')).toContainText('Bria: $0,018 по прайсу, 1 запрос');
  });

  test('a key refused is said under it; the keys stay when all the settings are reset', async ({ app }) => {
    await standIn(app);
    await app.evaluate(() => {
      const real = window.fetch;
      window.fetch = async (...a: Parameters<typeof fetch>) => (String(a[0]).endsWith('/users/me') ? new Response('request unauthorized', { status: 401 }) : real(...a));
      window.__photopane.run('settings');
    });
    await service(app, 'recraft').scrollIntoViewIfNeeded();
    await expect(service(app, 'recraft').locator('.ai-balance')).toContainText('API key rejected');
    await dialog(app, 'Settings').getByRole('button', { name: 'Reset All Settings' }).click();
    await dialog(app).getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(toasts(app, /reset|defaults/i)).toBeVisible();
    expect(await app.evaluate(() => { const { recraftKey, briaKey, topazKey } = window.__photopane.app.settings.ai; return { recraftKey, briaKey, topazKey }; })).toEqual(KEYS);
  });
});

test('the desktop app opens no pages: the address where a key is made can be selected and copied', async ({ app }) => {
  await standIn(app, [], { desktop: true });
  await app.evaluate(() => {
    window.__photopane.run('settings');
    document.addEventListener('copy', () => { (window as unknown as { copied: string }).copied = getSelection()!.toString(); });
  });
  const address = dialog(app, 'Settings').locator('[data-service=bria] .ai-key-page span');
  await expect(dialog(app, 'Settings').getByRole('link', { name: 'bria' })).toHaveCount(0);
  await address.scrollIntoViewIfNeeded();
  await address.click({ clickCount: 3 });
  await app.keyboard.press('ControlOrMeta+c');
  expect((await app.evaluate(() => (window as unknown as { copied?: string }).copied))?.trim()).toBe('platform.bria.ai/organization-management/api-keys');
});

test('the desktop app sends the same requests through the system, to every service', async ({ app }) => {
  await picture(app);
  for (const s of SERVICES) {
    await standIn(app, [], { desktop: true });
    const before = (await steps(app)).length;
    await ok(await open(app, 'removeBg', 'Remove Background', s.id));
    await expect.poll(async () => (await steps(app)).length).toBe(before + 1);
    await idle(app);
    const [r] = await requests(app);
    expect([r.url, r.w, r.h]).toEqual([s.host + (s.id === 'recraft' ? '/images/removeBackground' : '/image/edit/remove_background'), 400, 300]);
    const key = Object.entries(s.headers)[0];
    expect(r.headers).toMatchObject({ [key[0].toLowerCase()]: key[1] });
  }
});

for (const [cmd, title, engine, op] of [['removeBg', 'Remove Background', 'recraft', 'removeBg'], ['upscale', 'Upscale (AI)', 'bria', 'upscale'], ['upscale', 'Upscale (AI)', 'topaz', 'upscale']] as const) {
  test(`${title} through ${engine}: Cancel clicked while the picture is made ready is heard, nothing is sent`, async ({ app }) => {
    await picture(app);
    await standIn(app, ['wait'], { desktop: engine === 'topaz' });
    const before = await steps(app), cancel = app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }), button = (win: Locator) => win.locator('.dlg-foot .btn.primary');
    await button(await open(app, cmd, title, engine)).click();
    await expect.poll(async () => (await requests(app)).map(r => r.op)).toEqual([op]);
    const at = await middle(cancel);
    await cancel.click();
    await go(app);
    await idle(app);
    const win = await open(app, cmd, title, engine);
    await cancelWhileBusy(app, button(win), at);
    await idle(app);
    await app.waitForTimeout(500);
    expect([(await requests(app)).length, await steps(app)]).toEqual([1, before]);
  });

  // (WebKit hands over a click made while the page was busy up to 0.2 s after it is free: here every browser does)
  test(`${title} through ${engine}: a click on Cancel that comes 0.2 s after the picture is ready is in time, nothing is sent`, async ({ app }) => {
    await picture(app);
    await standIn(app, [], { desktop: engine === 'topaz' });
    const before = await steps(app), win = await open(app, cmd, title, engine);
    await app.evaluate(() => {
      const p = HTMLCanvasElement.prototype, real = p.toBlob;
      p.toBlob = function (done, ...a) { real.call(this, b => { done(b); setTimeout(() => document.querySelector<HTMLElement>('.busy button')?.click(), 200); }, ...a); };
    });
    await ok(win);
    await expect(toasts(app, 'Canceled')).toBeVisible();
    await idle(app);
    await app.waitForTimeout(500);
    expect([await requests(app), await steps(app)]).toEqual([[], before]);
  });
}

test('Bria\'s result that the browser may not fetch: said to be paid for, with what to do', async ({ app }) => {
  await picture(app);
  await standIn(app, ['lost']);
  const before = await steps(app);
  await ok(await open(app, 'removeBg', 'Remove Background', 'bria'));
  await expect(toasts(app, 'Error: Bria: the image is ready and paid for, but the browser couldn\'t download it — try the PhotoPane desktop app. If you try again, you\'ll be charged again')).toBeVisible({ timeout: 20_000 });
  expect(await spent(app, 'bria')).toEqual([18, 1]);
  expect(await steps(app)).toEqual(before);
});

test.describe('Topaz Labs works in the desktop app only (#12926)', () => {
  const NOTE = 'Topaz Labs works only in the PhotoPane desktop app.';

  test('in the browser it is not offered, which is said next to the choice; chosen before, the local model takes its place without an error', async ({ app }) => {
    await app.evaluate(() => {
      const a = window.__photopane.app;
      a.settings.ai = { topazKey: 'tz-mine', upscaleEngine: 'topaz', enhanceEngine: 'topaz' };
      a.settings.batch = { enhance: true, enhanceEngine: 'topaz' };
      a.saveSettings();
    });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app);
    for (const [cmd, title] of [['upscale', 'Upscale (AI)'], ['enhanceQuality', 'Enhance Quality']] as const) {
      await app.evaluate(c => window.__photopane.run(c), cmd);
      const win = dialog(app, title);
      await expect(win.locator('select').first()).toHaveValue('local');
      await expect(win.locator('select').first().locator('option')).toHaveText(['Real-ESRGAN', 'RealPLKSR', 'Recraft (external API)', 'Bria (external API)']);
      await expect(win.getByText(NOTE)).toBeVisible();
      await app.keyboard.press('Escape');
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
    // (it never removed backgrounds: nothing is said of it there)
    await app.evaluate(() => window.__photopane.run('removeBg'));
    await expect(dialog(app, 'Remove Background')).not.toContainText('Topaz');
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);

    await app.evaluate(() => window.__photopane.run('batch'));
    const batch = dialog(app, 'Batch Processing'), enhance = batch.locator('.batch-row', { hasText: 'Enhance quality' });
    await expect(enhance.locator('select')).toHaveValue('local');
    await expect(batch.getByText(NOTE)).toBeVisible();
    await expect(batch).not.toContainText('API key');
    await enhance.locator('.check').click();
    await expect(batch.getByText(NOTE)).toBeHidden();
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);

    await app.evaluate(() => window.__photopane.run('settings'));
    const topaz = dialog(app, 'Settings').locator('[data-service=topaz]');
    await topaz.scrollIntoViewIfNeeded();
    await expect(topaz).toContainText(NOTE);
    await expect(topaz.locator('input')).toHaveCount(0);
    await expect(app.locator('.toast')).toHaveCount(0);
    // (its key is kept, for a settings file taken to the desktop app, until it is deleted there)
    expect(await app.evaluate(() => window.__photopane.app.settings.ai.topazKey)).toBe('tz-mine');
    await topaz.getByRole('button', { name: 'Delete saved key' }).click();
    await expect(topaz.getByRole('button')).toHaveCount(0);
    await expect(topaz).toContainText(NOTE);
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    expect(await app.evaluate(() => JSON.stringify(window.__photopane.app.settings))).not.toContain('tz-mine');
    await app.evaluate(() => window.__photopane.run('settings'));
    await topaz.scrollIntoViewIfNeeded();
    await expect(topaz.getByRole('button')).toHaveCount(0);
  });

  test('a service of the list that works in the desktop app only: said in the batch when only the background is removed, too', async ({ app }) => {
    // (as with `web: false` in its file)
    await app.evaluate(() => { (window.__photopane.internals.cloudlist.CLOUD.bria as { web: boolean }).web = false; window.__photopane.run('batch'); });
    const batch = dialog(app, 'Batch Processing'), step = (label: string) => batch.locator('.batch-row', { hasText: label }).locator('.check'), said = batch.getByText('Bria works only in the PhotoPane desktop app.');
    await expect(said.locator('visible=true')).toHaveCount(0);
    await step('Remove background').click();
    await expect(said.locator('visible=true')).toHaveText('Bria works only in the PhotoPane desktop app.');
    await expect(batch.locator('.batch-row', { hasText: 'Remove background' }).locator('option')).toHaveText(['BiRefNet Lite', 'IS-Net', 'Recraft (external API)']);
    // (once, with Topaz Labs, when something is enlarged as well)
    await step('Upscale').click();
    await expect(said.locator('visible=true')).toHaveText(`Bria works only in the PhotoPane desktop app. ${NOTE}`);
  });

  for (const [cmd, title] of [['upscale', 'Upscale (AI)'], ['enhanceQuality', 'Enhance Quality']] as const) {
    test(`${title}: Cancel ends the wait at once, nothing is applied, and the charge is still counted and said (#13426)`, async ({ app }) => {
      await picture(app);
      await standIn(app, ['wait'], { desktop: true });
      const before = await steps(app);
      await ok(await open(app, cmd, title, 'topaz'));
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
      // (the service has not answered yet)
      await expect(app.locator('.busy')).toHaveCount(0);
      await expect(toasts(app, 'Canceled')).toBeVisible();
      expect(await spent(app, 'topaz')).toEqual([0, 0]);
      // the picture can be worked on meanwhile, and what comes then does not change it
      await app.evaluate(() => window.__photopane.addLayer({ name: 'Placed', x: 0, y: 0, width: 20, height: 20, fill: '#00ff00' }));
      const seen = await at(app, 200, 150);
      await go(app);
      await expect(toasts(app, 'Topaz Labs: spent 3 credits, 97 credits remaining')).toBeVisible();
      expect(await spent(app, 'topaz')).toEqual([3, 1]);
      await idle(app);
      expect([(await steps(app)).length, await at(app, 200, 150)]).toEqual([before.length + 1, seen]);
      await expect(app.locator('.toast.error')).toHaveCount(0);
    });
  }

  test('an error that comes after Cancel is not said as one of what is done by then (#13426)', async ({ app }) => {
    await picture(app);
    await standIn(app, ['wait', 'ok'], { desktop: true });
    await ok(await open(app, 'upscale', 'Upscale (AI)', 'topaz'));
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.busy')).toHaveCount(0);
    await go(app, 'server');
    await ok(await open(app, 'removeBg', 'Remove Background', 'recraft'));
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.removeBg');
    await idle(app);
    await expect(toasts(app, 'Recraft: spent 10 units')).toBeVisible();
    await expect(app.locator('.toast.error')).toHaveCount(0);
    expect([await spent(app, 'topaz'), await spent(app, 'recraft')]).toEqual([[0, 0], [10, 1]]);
  });

  test('Batch Processing: Cancel ends it at once, the file being made is left, and both charges are said (#13426)', async ({ app }) => {
    await standIn(app, ['ok', 'wait'], { desktop: true });
    await batchFolder(app, { 'a.png': await quartersFile(app, 300, 260), 'b.png': await quartersFile(app, 320, 300), 'c.png': await quartersFile(app, 280, 280) });
    await app.evaluate(() => window.__photopane.run('batch'));
    const win = dialog(app, 'Batch Processing'), row = win.locator('.batch-row', { hasText: 'Upscale' });
    // (the folder is the browser's stand-in, not one of the system's window)
    const w = await app.evaluateHandle(() => { const w = window as { __TAURI_INTERNALS__?: unknown }, it = w.__TAURI_INTERNALS__; delete w.__TAURI_INTERNALS__; return { it }; });
    await win.getByRole('button', { name: 'Choose folder' }).click();
    await expect(win.getByText('Images in "Photos": 3')).toBeVisible();
    await app.evaluate(({ it }) => { (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = it; }, w);
    await win.locator('.batch-row', { hasText: 'Reduce by the long side' }).locator('.check').click();
    await row.locator('.check').click();
    await row.locator('select').last().selectOption('topaz');
    await win.getByRole('button', { name: 'Process', exact: true }).click();
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.busy')).toHaveCount(0);
    await expect(toasts(app, 'Topaz Labs: spent 3 credits, 97 credits remaining')).toBeVisible();
    await go(app);
    await expect(toasts(app, 'Topaz Labs: spent 3 credits, 94 credits remaining')).toBeVisible();
    await idle(app);
    expect([await spent(app, 'topaz'), (await requests(app)).length, Object.keys(await batchWritten(app))]).toEqual([[6, 2], 2, ['a.png']]);
    await expect(app.locator('.toast.error')).toHaveCount(0);
  });

  test('in the desktop app it is as it was: offered, remembered, its key and balance in the settings', async ({ app }) => {
    await picture(app);
    await standIn(app, [], { desktop: true });
    const win = await open(app, 'upscale', 'Upscale (AI)', 'topaz');
    await expect(win.locator('select').first().locator('option').last()).toHaveText('Topaz Labs (external API)');
    await expect(win).not.toContainText(NOTE);
    await expect(win).toContainText('PhotoPane picked Topaz\'s Low Resolution model');
    await expect(win).toContainText('Cost: 3 credits · 100 credits remaining');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.upscale');
    await idle(app);
    const [r, ...more] = await requests(app);
    expect(more).toEqual([]);
    expect([r.service, r.url, r.w, r.h]).toEqual(['topaz', 'https://api.topazlabs.com/image/v1/enhance', 400, 300]);
    expect(r.headers).toMatchObject({ 'x-api-key': KEYS.topazKey });
    expect(r.fields).toMatchObject({ output_width: '800', output_height: '600' });
    await expect.poll(() => spent(app, 'topaz')).toEqual([3, 1]);
    await app.evaluate(() => window.__photopane.run('settings'));
    const topaz = dialog(app, 'Settings').locator('[data-service=topaz]');
    await topaz.scrollIntoViewIfNeeded();
    await expect(topaz).toContainText('Balance: 97 credits');
    await expect(topaz.locator('.ai-key input')).toHaveValue(KEYS.topazKey);
    await expect(dialog(app, 'Settings').locator('.ai-usage')).toContainText('Topaz Labs: 3 credits, 1 request');
  });
});
