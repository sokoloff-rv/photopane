import type { Page } from '@playwright/test';
import { test, expect, clickAt, dialog, drag, everything, expectColor } from './helpers';
import { GREEN, KEYS, cancelWhileBusy, go, maskSent, middle, money, others, requests, spent, standIn } from './cloudstub';

/**
 * Generative Fill (#12036): what is written appears in the selected area, drawn by a cloud service, on a layer of its own.
 * The services are stood in for in the page (cloudstub.ts): what they draw is green, and the rest of the picture they
 * give back as it was.
 */
type Box = { x: number; y: number; w: number; h: number };
const SERVICES = [
  { id: 'recraft', name: 'Recraft', price: 40, url: 'https://external.api.recraft.ai/v1/images/inpaint', key: { Authorization: `Bearer ${KEYS.recraftKey}` }, left: ' · 1,000 units ($1.00) remaining' },
  { id: 'bria', name: 'Bria', price: 32, url: 'https://engine.prod.bria-api.com/v2/image/edit/gen_fill', key: { api_token: KEYS.briaKey }, left: ' · a new account gets its first 100 operations free' },
] as const;
const TITLE = 'Generative Fill (AI)', STEP = 'cmd.genFill';

const steps = async (page: Page) => (await page.evaluate(() => window.__photopane.history())).steps;
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => Array.from(window.__photopane.pixel(x, y)), [x, y] as const);
const toasts = (page: Page, text: string) => page.locator('.toast', { hasText: text });
const idle = async (page: Page) => { await expect(page.locator('.busy')).toHaveCount(0); await page.evaluate(() => window.__photopane.settle()); };
const field = (page: Page) => dialog(page, TITLE).locator('textarea');
const okButton = (page: Page) => dialog(page, TITLE).locator('.dlg-foot .btn.primary');
const layers = (page: Page) => page.evaluate(() => window.__photopane.layers().map(l => ({ name: l.name, x: l.x, y: l.y, w: l.width, h: l.height, active: l.active })));

/** A picture whose every part is told from the others, a layer over it, and a hidden one over them all. */
async function picture(page: Page, w = 900, h = 700, background = '#c08040') {
  await page.evaluate(async ([w, h, background]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: w as number, height: h as number, background: background as string });
    const l = pp.app.doc!.layers[0], g = l.content.ctx;
    for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${i * 47},60%,${30 + i % 40}%)`; g.fillRect((i * 137) % l.canvas.width, (i * 71) % l.canvas.height, 60, 40); }
    l.content.markDirty({ x: 0, y: 0, w: l.canvas.width, h: l.canvas.height }); l.touch(); pp.app.commit('h.layerProps');
    await pp.addLayer({ name: 'Over', x: 380, y: 300, width: 60, height: 60, fill: 'rgba(255,255,255,0.5)' });
    await pp.addLayer({ name: 'Hidden', x: 0, y: 0, width: w as number, height: h as number, fill: '#ff00ff' });
    const d = pp.app.doc!, hidden = d.layers.find(l => l.name === 'Hidden')!;
    hidden.visible = false; hidden.touch(); d.setActive(d.layers[0]); pp.app.commit('h.layerProps');
    d.zoom = 1; pp.app.update('all');
    await pp.settle();
  }, [w, h, background] as const);
}
/** The selection made of these parts, each this strong. */
const select = (page: Page, ...parts: (Box & { strength?: number })[]) => page.evaluate(async parts => {
  const pp = window.__photopane, d = pp.app.doc!, { Selection } = pp.internals;
  d.selection = Selection.fromDraw(d.width, d.height, g => { for (const p of parts) { g.globalAlpha = p.strength ?? 1; g.fillRect(p.x, p.y, p.w, p.h); } });
  pp.app.commit('h.select'); pp.app.update('overlay');
  await pp.settle();
}, parts);
/** The picture as it is now, kept in the page to compare with. */
const keep = (page: Page) => page.evaluate(() => { (window as unknown as { was: unknown }).was = window.__photopane.pixels(); });
/** Against the picture kept: how many pixels outside `box` are not the same, and whether all of them are. */
const against = (page: Page, box: Box) => page.evaluate(box => {
  const now = window.__photopane.pixels(), { was } = window as unknown as { was: typeof now };
  let outside = 0, all = 0;
  for (let y = 0, i = 0; y < now.height; y++) for (let x = 0; x < now.width; x++, i += 4) {
    if (now.data[i] === was.data[i] && now.data[i + 1] === was.data[i + 1] && now.data[i + 2] === was.data[i + 2] && now.data[i + 3] === was.data[i + 3]) continue;
    all++;
    if (x < box.x || y < box.y || x >= box.x + box.w || y >= box.y + box.h) outside++;
  }
  return { outside, all };
}, box);
/** How many pixels of the picture a service was sent differ from this part of the picture kept. */
const sentDiffers = (page: Page, box: Box, i = 0) => page.evaluate(([box, i]) => {
  const { was, cloud } = window as unknown as { was: { width: number; data: Uint8ClampedArray }; cloud: { pictures: HTMLCanvasElement[] } }, k = cloud.pictures[i];
  if (k.width !== box.w || k.height !== box.h) return `${k.width} × ${k.height}`;
  const d = k.getContext('2d')!.getImageData(0, 0, k.width, k.height).data;
  let n = 0;
  for (let y = 0, q = 0; y < box.h; y++) for (let x = 0; x < box.w; x++, q += 4) {
    const o = ((box.y + y) * was.width + box.x + x) * 4;
    if (d[q] !== was.data[o] || d[q + 1] !== was.data[o + 1] || d[q + 2] !== was.data[o + 2] || d[q + 3] !== 255) n++;
  }
  return n;
}, [box, i] as const);
/** The window opened, a description written in it, and this service chosen. */
async function fill(page: Page, text: string, service = 'recraft') {
  await page.evaluate(() => window.__photopane.run('genFill'));
  await expect(field(page)).toBeFocused();
  await field(page).fill(text);
  await dialog(page, TITLE).locator('select').selectOption(service);
}
const done = async (page: Page) => { await expect.poll(async () => (await steps(page)).at(-1), { timeout: 30_000 }).toBe(STEP); await idle(page); };
const BOX = { x: 300, y: 250, w: 200, h: 150 };
/** Around BOX: the layer with its soft edge, 4 px more each way, and what a service is shown of the picture, 128 px around the 5 px kept for that edge. */
const EDGE = { x: 296, y: 246, w: 208, h: 158 }, SHOWN = { x: 167, y: 117, w: 466, h: 416 };

for (const s of SERVICES) test(`${s.name}: from the menu of the selection to the new layer, by the mouse`, async ({ app }) => {
  await picture(app);
  await standIn(app);
  await app.evaluate(() => window.__photopane.setTool('marquee'));
  await drag(app, [BOX.x, BOX.y], [BOX.x + BOX.w, BOX.y + BOX.h]);
  expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual(BOX);
  await keep(app);
  const before = await steps(app), were = await layers(app);
  const spot = await app.evaluate(() => { const v = window.__photopane.app.viewport, p = v.toScreen(400, 330), r = document.querySelector('.viewport')!.getBoundingClientRect(); return { x: r.x + p.x, y: r.y + p.y }; });
  await app.mouse.click(spot.x, spot.y, { button: 'right' });
  // (next to the other fill; in no menu at the top)
  const items = await app.locator('.ctx-menu .mi-label').allTextContents();
  expect(items.slice(items.indexOf('Fill'))).toEqual(['Fill', TITLE, 'Stroke']);
  await app.locator('.ctx-menu .menu-item', { hasText: TITLE }).click();

  const win = dialog(app, TITLE);
  await expect(field(app)).toBeFocused();
  await win.locator('select').selectOption(s.id);
  await expect(win).toContainText(`Cost: ${money(s.id, s.price)}${s.left}`);
  await expect(win).toContainText(`The selected area and the part of the image around it will be sent to ${s.name}, and the cost will be charged to your account there. The result goes on a layer of its own.`);
  await expect(win).toContainText('To remove an object, you don\'t need a description: use Fill → Content-Aware instead.');
  await expect(win).not.toContainText('smaller size');
  await field(app).fill('a wooden bench');
  expect([await requests(app), await steps(app)]).toEqual([[], before]);
  await okButton(app).click();
  await done(app);

  // sent: the picture as it is seen around the selection, exactly; not the hidden layer, nor the rest of the picture
  const [r, ...more] = await requests(app);
  expect(more).toEqual([]);
  expect([r.op, r.url, r.fields.prompt]).toEqual(['inpaint', s.url, 'a wooden bench']);
  expect(r.headers).toMatchObject(s.key);
  expect(await sentDiffers(app, SHOWN)).toBe(0);
  // the mask: as large, white where anything is replaced, black elsewhere, nothing between
  expect(r.mask).toEqual({ w: SHOWN.w, h: SHOWN.h, box: { x: EDGE.x - SHOWN.x, y: EDGE.y - SHOWN.y, w: EDGE.w, h: EDGE.h }, gray: 0 });
  const key = KEYS[`${s.id}Key`];
  for (const o of await others(app)) expect(o.url).not.toContain(key);
  expect(await spent(app, s.id)).toEqual([s.price, 1]);

  // one layer more, above the others, as large as what it holds, chosen; the others as they were
  const now = await layers(app);
  expect(now.slice(0, -1)).toEqual(were.map(l => ({ ...l, active: false })));
  expect(now.at(-1)).toEqual({ name: 'Generative Fill', ...EDGE, active: true });
  expect(await steps(app)).toEqual([...before, STEP]);
  expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual(BOX);
  // green in all of the selection; nothing changed past the soft edge
  for (const [x, y] of [[BOX.x, BOX.y], [400, 330], [BOX.x + BOX.w - 1, BOX.y + BOX.h - 1]]) expectColor(await at(app, x, y), GREEN, 1);
  expect((await against(app, EDGE)).outside).toBe(0);
  await app.evaluate(() => window.__photopane.undo());
  expect([(await against(app, EDGE)).all, await layers(app)]).toEqual([0, were]);
  expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual(BOX);
});

test('a text clicked with the Type tool after a fill is the only layer selected: Move and Delete leave what was drawn', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await app.evaluate(() => window.__photopane.setTool('text', { size: 60, font: 'Arial' }));
  await clickAt(app, 60, 120);
  await expect(app.locator('.text-input-proxy')).toBeFocused();
  await app.keyboard.type('Words');
  await app.keyboard.press('ControlOrMeta+Enter');
  await select(app, BOX);
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  await app.evaluate(() => window.__photopane.run('deselect'));
  const chosen = () => app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name));
  expect(await chosen()).toEqual(['Generative Fill']);

  await app.evaluate(() => window.__photopane.setTool('text'));
  await clickAt(app, 90, 100);
  await expect(app.locator('.text-input-proxy')).toBeFocused();
  await app.keyboard.press('ControlOrMeta+Enter');
  expect(await chosen()).toEqual(['Words']);
  const were = await layers(app), text = were.find(l => l.name === 'Words')!, green = were.find(l => l.name === 'Generative Fill')!;
  await app.evaluate(() => window.__photopane.setTool('move'));
  await drag(app, [90, 100], [90, 180]);
  await expect.poll(async () => (await layers(app)).find(l => l.name === 'Words')!.y).toBeGreaterThan(text.y + 60);
  expect((await layers(app)).find(l => l.name === 'Generative Fill')).toEqual(green);
  await app.keyboard.press('Delete');
  await expect.poll(async () => (await layers(app)).map(l => l.name)).toEqual(were.map(l => l.name).filter(n => n !== 'Words'));
});

test('by the keyboard: Enter begins a line, Ctrl+Enter sends; an empty description is not sent, and the window says what is needed', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await select(app, BOX);
  await app.evaluate(() => window.__photopane.run('genFill'));
  await expect(field(app)).toBeFocused();
  const why = dialog(app, TITLE).locator('.warn-text', { hasText: 'Write what should appear in the selected area.' });
  await expect(why).toHaveCount(0);
  for (const text of ['', '  \n ']) {
    await field(app).fill(text);
    await app.keyboard.press('ControlOrMeta+Enter');
    await expect(why).toBeVisible();
    await expect(field(app)).toBeFocused();
  }
  await app.keyboard.press('ControlOrMeta+a');
  await app.keyboard.type('a wooden bench');
  await expect(why).toHaveCount(0);
  await app.keyboard.press('Enter');
  await app.keyboard.type('in the shade');
  await expect(field(app)).toHaveValue('a wooden bench\nin the shade');
  expect(await requests(app)).toEqual([]);
  await app.keyboard.press('ControlOrMeta+Enter');
  await done(app);
  expect((await requests(app)).map(r => r.fields.prompt)).toEqual(['a wooden bench in the shade']);
});

test('a Russian description: Bria is not sent it, said in the window; Recraft takes it', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await select(app, BOX);
  await fill(app, 'деревянная скамейка', 'bria');
  const why = dialog(app, TITLE).locator('.warn-text', { hasText: 'Bria understands English only: write the description in English.' });
  await expect(why).toBeVisible();
  await expect(okButton(app)).toBeDisabled();
  await app.keyboard.press('ControlOrMeta+Enter');
  await expect(why).toBeVisible();
  // (the text can be put right at once)
  await expect(field(app)).toBeFocused();
  expect(await requests(app)).toEqual([]);
  await dialog(app, TITLE).locator('select').selectOption('recraft');
  await expect(why).toHaveCount(0);
  await okButton(app).click();
  await done(app);
  expect((await requests(app)).map(r => [r.service, r.fields.prompt])).toEqual([['recraft', 'деревянная скамейка']]);
});

test('a description longer than the service takes: said in the window, with how long it is, and not sent; one that fits goes whole', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await select(app, BOX);
  const long = 'a wooden bench '.repeat(60).trim(), why = dialog(app, TITLE).locator('.warn-text', { hasText: 'The description is too long' });
  await fill(app, long);
  await expect(why).toHaveCount(0);
  await dialog(app, TITLE).locator('select').selectOption('bria');
  await expect(why).toHaveText('The description is too long: Bria takes up to 600 characters, and this one has 899.');
  await expect(okButton(app)).toBeDisabled();
  await field(app).press('ControlOrMeta+Enter');
  await expect(field(app)).toBeFocused();
  expect(await requests(app)).toEqual([]);
  await dialog(app, TITLE).locator('select').selectOption('recraft');
  await expect(why).toHaveCount(0);
  await field(app).fill(long + long);
  await expect(why).toHaveText('The description is too long: Recraft takes up to 1000 characters, and this one has 1798.');
  await field(app).fill(long);
  await okButton(app).click();
  await done(app);
  expect((await requests(app)).map(r => r.fields.prompt)).toEqual([long]);
});

test('a selection too faint for anything to be replaced by half: refused in the window, nothing is sent', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await app.evaluate(() => {
    const pp = window.__photopane, d = pp.app.doc!;
    d.selection = pp.internals.Selection.fromDraw(d.width, d.height, g => g.fillRect(400, 300, 40, 40))!.feather(60);
    pp.app.commit('h.select');
  });
  await fill(app, 'a wooden bench');
  await expect(dialog(app, TITLE).locator('.warn-text', { hasText: 'The selection is too faint: no pixel is at least half selected, so the result would hardly show.' })).toBeVisible();
  await expect(okButton(app)).toBeDisabled();
  expect(await requests(app)).toEqual([]);
});

test('Cancel clicked while the mask and the picture of a large photo are made ready is heard: nothing is sent, nor paid for', async ({ app }) => {
  await picture(app, 2400, 1800);
  await standIn(app, ['wait']);
  await select(app, { x: 240, y: 180, w: 1900, h: 1400 });
  const before = await steps(app), cancel = app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true });
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await expect.poll(async () => (await requests(app)).length, { timeout: 30_000 }).toBe(1);
  // (where the button is; the first request is cancelled too late, and counted)
  const at = await middle(cancel);
  await cancel.click();
  await go(app);
  await expect.poll(() => spent(app, 'recraft')).toEqual([40, 1]);
  await idle(app);
  await app.evaluate(() => window.__photopane.run('genFill'));
  await expect(field(app)).toHaveValue('a wooden bench');
  await cancelWhileBusy(app, okButton(app), at);
  await idle(app);
  await expect(toasts(app, 'Canceled').first()).toBeVisible();
  await app.waitForTimeout(500);
  expect([(await requests(app)).length, await spent(app, 'recraft'), await steps(app)]).toEqual([1, [40, 1], before]);
});

test('cancelled in the window, nothing is sent; while the service draws, nothing is laid down and the charge is counted; what was written is there again', async ({ app }) => {
  await picture(app);
  await standIn(app, ['wait']);
  await select(app, BOX);
  await keep(app);
  const before = await steps(app);
  await fill(app, 'a wooden bench');
  await dialog(app, TITLE).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(app.locator('.dlg')).toHaveCount(0);
  expect(await requests(app)).toEqual([]);
  await app.evaluate(() => window.__photopane.run('genFill'));
  await expect(field(app)).toHaveValue('a wooden bench');
  await okButton(app).click();
  await expect.poll(async () => (await requests(app)).length).toBe(1);
  await expect(app.locator('.busy')).toContainText(`Cost: ${money('recraft', 40)}`);
  await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(app.locator('.busy')).toHaveCount(0);
  await expect(toasts(app, 'Canceled')).toBeVisible();
  await go(app);
  await expect.poll(() => spent(app, 'recraft')).toEqual([40, 1]);
  await idle(app);
  expect([await steps(app), (await against(app, EDGE)).all]).toEqual([before, 0]);
  // another place of the picture is described anew
  await select(app, { ...BOX, x: 100 });
  await app.evaluate(() => window.__photopane.run('genFill'));
  await expect(field(app)).toHaveValue('');
});

test('a failure: the window is there again with the reason and the description, and a second try goes through; tried once more, it begins with what was written', async ({ app }) => {
  await picture(app);
  await standIn(app, ['moderated', 'offline', 'ok']);
  await select(app, BOX);
  const before = await steps(app);
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await expect(dialog(app, TITLE)).toContainText('Recraft: the service declined the request due to content moderation.');
  await idle(app);
  await expect(field(app)).toHaveValue('a wooden bench');
  expect([await steps(app), await spent(app, 'recraft')]).toEqual([before, [0, 0]]);
  await field(app).fill('a bench');
  await expect(okButton(app)).toHaveText('Try Again');
  await okButton(app).click();
  await expect(dialog(app, TITLE)).toContainText('Recraft: no answer came from the service — check your internet connection. If the request got through, you may have been charged.');
  await expect(field(app)).toHaveValue('a bench');
  await okButton(app).click();
  await done(app);
  expect((await requests(app)).map(r => r.fields.prompt)).toEqual(['a wooden bench', 'a bench', 'a bench']);
  expect(await spent(app, 'recraft')).toEqual([40, 1]);
  // not to one's liking: undone, and another description at the same place
  await app.evaluate(() => window.__photopane.undo());
  await app.evaluate(() => window.__photopane.run('genFill'));
  await expect(field(app)).toHaveValue('a bench');
});

test('without the key the settings open at its field, and the window waits', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await app.evaluate(() => { delete window.__photopane.app.settings.ai.recraftKey; });
  await select(app, BOX);
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await expect(dialog(app, 'Settings').locator('[data-service=recraft] .ai-key input')).toBeFocused();
  await app.keyboard.press('Escape');
  await expect(field(app)).toHaveValue('a wooden bench');
  expect(await requests(app)).toEqual([]);
});

test('a feathered selection is not softened any further: the layer is exactly as opaque as each pixel is selected', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await app.evaluate(b => {
    const pp = window.__photopane, d = pp.app.doc!;
    d.selection = pp.internals.Selection.fromDraw(d.width, d.height, g => g.fillRect(b.x, b.y, b.w, b.h))!.feather(24);
    pp.app.commit('h.select');
  }, BOX);
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  const { differs, box, layer } = await app.evaluate(() => {
    const d = window.__photopane.app.doc!, l = d.layers.at(-1)!, a = d.selection!.alpha(), px = l.canvas.getContext('2d')!.getImageData(0, 0, l.canvas.width, l.canvas.height).data;
    let differs = 0;
    for (let y = 0, i = 3; y < l.canvas.height; y++) for (let x = 0; x < l.canvas.width; x++, i += 4) if (px[i] !== a[(l.y + y) * d.width + l.x + x]) differs++;
    return { differs, box: { ...d.selection!.bounds }, layer: { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height } };
  });
  expect(layer).toEqual(box);
  expect(differs).toBe(0);
});

/** An object of two colours on a large photo as green as what the services draw there: what is not green afterwards is left of it. */
for (const how of ['the Magic Wand, its two halves one after the other', 'the Magic Wand, then expanded by 3 px', 'a model, its mask of 1024 px scaled up'] as const) test(`an object chosen by ${how}: nothing of it is left at the edge, and the layer ends right past it`, async ({ app }) => {
  await app.evaluate(async green => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 3600, height: 2700, background: `rgb(${green})` });
    const l = pp.app.doc!.layers[0], g = l.content.ctx;
    g.beginPath(); for (const [x, y] of [[1320, 960], [2240, 888], [2360, 1840], [1272, 1900]]) g.lineTo(x, y);
    g.closePath(); g.fillStyle = 'rgb(200,20,30)'; g.fill();
    g.save(); g.clip(); g.fillStyle = 'rgb(30,20,200)'; g.fillRect(1800, 0, 900, 2700); g.restore();
    l.content.markDirty({ x: 0, y: 0, w: 3600, h: 2700 }); l.touch(); pp.app.commit('h.layerProps');
    pp.setTool('wand');
    await pp.settle();
  }, GREEN.slice(0, 3).join());
  await standIn(app);
  if (how.startsWith('a model')) {
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, k = 1024 / 3600, small = document.createElement('canvas'), full = document.createElement('canvas');
      small.width = 1024; small.height = 768; full.width = 3600; full.height = 2700;
      const g = small.getContext('2d')!, f = full.getContext('2d')!;
      g.beginPath(); for (const [x, y] of [[1320, 960], [2240, 888], [2360, 1840], [1272, 1900]]) g.lineTo(x * k, y * k);
      g.closePath(); g.fillStyle = '#fff'; g.fill();
      f.imageSmoothingQuality = 'high'; f.drawImage(small, 0, 0, 3600, 2700);
      d.selection = pp.internals.Selection.fromMask(full); pp.app.commit('h.select'); pp.app.update('overlay');
      await pp.settle();
    });
  } else {
    await clickAt(app, 1500, 1400);
    await expect.poll(() => app.evaluate(() => !!window.__photopane.document().selection)).toBe(true);
    await app.keyboard.down('Shift');
    await clickAt(app, 2100, 1400);
    await app.keyboard.up('Shift');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection?.w ?? 0)).toBeGreaterThan(1000);
    if (how.includes('expanded')) await app.evaluate(async () => { const pp = window.__photopane, d = pp.app.doc!; d.selection = d.selection!.grow(3); pp.app.commit('h.select'); await pp.settle(); });
  }
  const chosen = await app.evaluate(() => { const b = window.__photopane.app.doc!.selection!.outlineBox(); return { ...b }; });
  await fill(app, 'plain grass');
  await okButton(app).click();
  await done(app);
  const { left, most, layer } = await app.evaluate(green => {
    const d = window.__photopane.app.doc!, p = window.__photopane.pixels().data, l = d.layers.at(-1)!;
    let left = 0, most = 0;
    for (let i = 0; i < p.length; i += 4) { const v = Math.max(Math.abs(p[i] - green[0]), Math.abs(p[i + 1] - green[1]), Math.abs(p[i + 2] - green[2])); if (v > 20) left++; if (v > most) most = v; }
    return { left, most, layer: { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height } };
  }, GREEN);
  expect([left, most <= 20], `${left} pixels, up to ${most} levels`).toEqual([0, true]);
  // (a mask scaled up fades out by itself beyond that)
  const more = how.startsWith('a model') ? 12 : 8;
  expect([chosen.x - layer.x <= more, chosen.y - layer.y <= more, layer.x + layer.w - chosen.x - chosen.w <= more, layer.y + layer.h - chosen.y - chosen.h <= more], JSON.stringify({ chosen, layer })).toEqual([true, true, true, true]);
});

test('something fails here before the request or after the answer: the window says so and is there again, the charge is named, and a second try goes through', async ({ app }) => {
  await picture(app);
  await standIn(app, ['wait']);
  await select(app, BOX);
  await keep(app);
  const before = await steps(app);
  await fill(app, 'a wooden bench');
  // no memory for the mask: nothing is sent
  await app.evaluate(() => { const s = window.__photopane.app.doc!.selection!; s.alpha = () => { delete (s as { alpha?: unknown }).alpha; throw new RangeError('Array buffer allocation failed'); }; });
  await okButton(app).click();
  await expect(dialog(app, TITLE)).toContainText('Couldn\'t fill the area: Array buffer allocation failed.');
  await idle(app);
  expect([await requests(app), await spent(app, 'recraft')]).toEqual([[], [0, 0]]);
  await expect(field(app)).toHaveValue('a wooden bench');
  // none for the layer (the second canvas made once the answer is there and paid for)
  await okButton(app).click();
  await expect.poll(async () => (await requests(app)).length).toBe(1);
  await app.evaluate(() => {
    const make = document.createElement;
    let canvases = 0;
    document.createElement = function (this: Document, tag: string, o?: ElementCreationOptions) {
      if (tag === 'canvas' && ++canvases === 2) { document.createElement = make; throw new RangeError('Array buffer allocation failed'); }
      return make.call(this, tag, o);
    } as typeof make;
  });
  await go(app);
  await expect(dialog(app, TITLE)).toContainText('Recraft: the operation was charged, but the result couldn\'t be added to the document. If you try again, you\'ll be charged again.');
  await idle(app);
  expect([await steps(app), (await against(app, EDGE)).all, await spent(app, 'recraft')]).toEqual([before, 0, [40, 1]]);
  await expect(field(app)).toHaveValue('a wooden bench');
  await okButton(app).click();
  await done(app);
  expectColor(await at(app, 400, 330), GREEN, 1);
  expect(await spent(app, 'recraft')).toEqual([80, 2]);
});

test('the memory runs out as the History step is made: the window says that it was charged for, and the new layer is not left in the document', async ({ app }) => {
  await picture(app);
  await standIn(app, ['wait']);
  await select(app, BOX);
  await app.evaluate(() => { window.__photopane.app.doc!.dirty = false; });
  const before = await everything(app);
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await expect.poll(async () => (await requests(app)).length).toBe(1);
  await app.evaluate(() => { const h = window.__photopane.app.doc!.history; h.push = () => { delete (h as { push?: unknown }).push; throw new RangeError('Array buffer allocation failed'); }; });
  await go(app);
  await expect(dialog(app, TITLE)).toContainText('Recraft: the operation was charged, but the result couldn\'t be added to the document. If you try again, you\'ll be charged again.');
  await idle(app);
  expect(await everything(app)).toEqual(before);
  await okButton(app).click();
  await done(app);
  expect((await layers(app)).filter(l => l.name === 'Generative Fill')).toHaveLength(1);
});

test('two pieces, one at the corner of the picture, the other with a hole, chosen while a mask is edited: each is filled, the mask is not touched', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc!, l = d.layers[0];
    l.addMask(d.width, d.height, 255); d.editMask = true; pp.app.commit('h.layerProps');
    d.selection = pp.internals.Selection.fromDraw(d.width, d.height, g => { g.fillRect(0, 0, 90, 60); g.fillRect(200, 100, 160, 140); g.clearRect(250, 140, 60, 60); });
    pp.app.commit('h.select');
    await pp.settle();
  });
  await keep(app);
  const mask = () => app.evaluate(() => { const m = window.__photopane.app.doc!.layers[0].mask!; return [m.x, m.y, m.canvas.width, m.canvas.height, ...new Set(m.canvas.getContext('2d')!.getImageData(0, 0, m.canvas.width, m.canvas.height).data)]; });
  const before = await mask();
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  for (const [x, y] of [[0, 0], [89, 59], [200, 100], [359, 239], [240, 170]]) expectColor(await at(app, x, y), GREEN, 1);
  // (the middle of the hole and what is between the pieces, as they were)
  const same = await app.evaluate(() => { const now = window.__photopane.pixels(), { was } = window as unknown as { was: typeof now }; return [[280, 170], [150, 80], [100, 5]].map(([x, y]) => [0, 1, 2, 3].every(c => now.data[(y * now.width + x) * 4 + c] === was.data[(y * now.width + x) * 4 + c])); });
  expect(same).toEqual([true, true, true]);
  expect(await mask()).toEqual(before);
  const { box, data, w } = { box: (await requests(app))[0].mask!.box, ...(await maskSent(app)) };
  expect([box.x, box.y, data[0], data[170 * w + 280], data[80 * w + 150]]).toEqual([0, 0, 255, 0, 0]);
  expect(await app.evaluate(() => !!window.__photopane.app.doc!.maskEdited)).toBe(false);
  expect((await layers(app)).at(-1)).toMatchObject({ name: 'Generative Fill', x: 0, y: 0, active: true });
});

test('all of a large picture: it goes reduced, which is said before, and all of it is filled', async ({ app }) => {
  await picture(app, 5600, 1000);
  await standIn(app);
  await app.evaluate(() => window.__photopane.run('selectAll'));
  await fill(app, 'a wooden bench');
  const said = dialog(app, TITLE).getByText('The area is large: it will be sent at a smaller size, 4096 × 731 px, so the result will look less sharp than the photo itself.');
  await expect(said).toBeVisible();
  // (Bria takes it as it is)
  await dialog(app, TITLE).locator('select').selectOption('bria');
  await expect(said).toHaveCount(0);
  await dialog(app, TITLE).locator('select').selectOption('recraft');
  await okButton(app).click();
  await done(app);
  expect((await requests(app)).map(r => [r.w, r.h, r.mask])).toEqual([[4096, 731, { w: 4096, h: 731, box: { x: 0, y: 0, w: 4096, h: 731 }, gray: 0 }]]);
  expect((await layers(app)).at(-1)).toMatchObject({ x: 0, y: 0, w: 5600, h: 1000 });
  for (const [x, y] of [[0, 0], [5599, 0], [2800, 500], [0, 999], [5599, 999]]) expectColor(await at(app, x, y), GREEN, 1);
});

test('over nothing visible there is nothing to send, said in the window; next to something visible the empty place is filled', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 900, height: 700, background: 'transparent' });
    await pp.addLayer({ name: 'Left', x: 0, y: 0, width: 200, height: 700, fill: 'rgb(224,32,32)' });
  });
  await standIn(app);
  await select(app, { x: 600, y: 300, w: 80, h: 80 });
  await fill(app, 'a wooden bench');
  await expect(dialog(app, TITLE).locator('.warn-text', { hasText: 'Nothing is visible in the selected area or around it, so there\'s nothing to send.' })).toBeVisible();
  await expect(okButton(app)).toBeDisabled();
  await dialog(app, TITLE).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(app.locator('.dlg')).toHaveCount(0);
  await select(app, { x: 180, y: 300, w: 80, h: 80 });
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  expect((await requests(app)).length).toBe(1);
  for (const [x, y] of [[181, 301], [258, 378]]) expectColor(await at(app, x, y), GREEN, 1);
  expect((await at(app, 400, 340))[3]).toBe(0);
});

test('a service that gives the picture back a shade lighter: the new part is brought to the shade around it', async ({ app }) => {
  await picture(app);
  await standIn(app, ['shade']);
  await select(app, BOX);
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  for (const [x, y] of [[BOX.x, BOX.y], [400, 330], [BOX.x + BOX.w - 1, 300]]) expectColor(await at(app, x, y), GREEN, 3);
});

test('a document in another colour profile: the service is sent sRGB, and the layer comes back in the profile', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 600, height: 500, background: 'rgb(224,32,32)' });
    pp.app.doc!.setIccProfile(pp.internals.colorspace.makeIcc('p3')); pp.app.commit('cmd.colorProfile');
    await pp.settle();
  });
  /** A colour of one of the two spaces in the other. */
  const convert = (c: number[], toDoc: boolean) => app.evaluate(([c, toDoc]) => {
    const pp = window.__photopane, px = new Uint8ClampedArray(c), p = pp.app.doc!.colorProfile;
    pp.internals.colorspace.convertPixels(px, toDoc ? null : p, toDoc ? p : null);
    return Array.from(px);
  }, [c, toDoc] as const);
  await standIn(app);
  await select(app, { x: 200, y: 200, w: 100, h: 100 });
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  expectColor((await requests(app))[0].color, await convert([224, 32, 32, 255], false), 2);
  expectColor(await at(app, 250, 250), await convert(GREEN, true), 3);
});

test('the document changed meanwhile: a layer placed there stays above the result; of another size, or closed, the result is not used, and that is said', async ({ app }) => {
  const start = async () => {
    await picture(app);
    await standIn(app, ['wait']);
    await select(app, BOX);
    await fill(app, 'a wooden bench');
    await okButton(app).click();
    await expect.poll(async () => (await requests(app)).length).toBe(1);
  };
  await start();
  await app.evaluate(() => { const d = window.__photopane.app.doc!; d.setActive(d.layers.at(-1)!); return window.__photopane.addLayer({ name: 'Placed', x: 300, y: 250, width: 40, height: 40, fill: '#ffffff' }); });
  await go(app);
  await done(app);
  expect((await layers(app)).map(l => l.name).slice(-2)).toEqual(['Generative Fill', 'Placed']);
  expect(await at(app, 310, 260)).toEqual([255, 255, 255, 255]);
  expectColor(await at(app, 400, 330), GREEN, 1);

  await start();
  await app.evaluate(() => { const pp = window.__photopane; pp.app.doc!.width = 920; pp.app.commit('cmd.canvasSize'); });
  await go(app);
  await expect(toasts(app, 'The document changed while the request was running, so the result wasn\'t applied').getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await idle(app);
  expect((await steps(app)).at(-1)).toBe('cmd.canvasSize');

  await start();
  await app.evaluate(() => { const a = window.__photopane.app; a.docs.splice(a.docs.indexOf(a.doc!), 1); });
  await go(app);
  await expect(toasts(app, 'The document was closed while the request was running, so the result wasn\'t applied').getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await expect.poll(() => spent(app, 'recraft')).toEqual([120, 3]);
});

test('in Compare the area is filled in the copy in front, the other stays as it was', async ({ app }) => {
  await picture(app);
  await standIn(app);
  await select(app, BOX);
  await app.evaluate(async () => { window.__photopane.run('compare'); await window.__photopane.settle(); });
  await fill(app, 'a wooden bench');
  await okButton(app).click();
  await done(app);
  expect(await app.evaluate(() => { const a = window.__photopane.app; return [a.split!.a, a.split!.b].map(d => [d === a.doc, d.layers.some(l => l.name === 'Generative Fill')]); })).toEqual(expect.arrayContaining([[true, true], [false, false]]));
});

test('with no service to offer, the menu of the selection has no such item', async ({ app }) => {
  await picture(app);
  await select(app, BOX);
  await app.evaluate(() => { const { CLOUD } = window.__photopane.internals.cloudlist; for (const s of Object.values(CLOUD)) (s as { web: boolean }).web = false; window.__photopane.setTool('marquee'); });
  const spot = await app.evaluate(() => { const v = window.__photopane.app.viewport, p = v.toScreen(400, 330), r = document.querySelector('.viewport')!.getBoundingClientRect(); return { x: r.x + p.x, y: r.y + p.y }; });
  await app.mouse.click(spot.x, spot.y, { button: 'right' });
  await expect(app.locator('.ctx-menu .menu-item', { hasText: 'Stroke' })).toBeVisible();
  await expect(app.locator('.ctx-menu .menu-item', { hasText: 'Generative' })).toHaveCount(0);
});
