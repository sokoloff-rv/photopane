import type { Page } from '@playwright/test';
import { test, expect, dialog, expectColor, clickAt } from './helpers';

/**
 * Enhance Quality, Remove Background and Select Subject over several layers through a cloud service: what is sent, what
 * the window says of it, what is paid, and what happens when a request fails. The services are stood in for in the page:
 * every paid request is kept with what was on its picture, and answered as the test's plan says.
 *
 * The answers: an upscaler gives a green picture of the size asked for, a background remover keeps the left half
 * («blank»: nothing); «broken»: charged for, but no picture can be read from it.
 */
type Outcome = 'ok' | 'blank' | 'broken' | 'offline' | 'wait' | number;
interface Cloud { sent: { layer: string; w: number; h: number; alpha: number; url: string }[]; plan: Outcome[]; credits: number; go: () => void }
const COLORS = { One: [224, 32, 32], Two: [32, 64, 224], Three: [224, 208, 32], Private: [160, 32, 200] } as const;
type Name = keyof typeof COLORS;
const GREEN = [20, 180, 90, 255];
const rgb = (n: Name) => `rgb(${COLORS[n].join()})`;
const STABILITY = { label: 'Stability AI (external API)' };

/** The services stood in for: `plan`, how the paid requests end, in their order (the ones after it are answered). */
const cloud = (page: Page, ...plan: Outcome[]) => page.evaluate(([plan, colors]) => {
  const w = window as unknown as { cloud: Cloud }, real = window.fetch.bind(window);
  const c: Cloud = w.cloud = { sent: [], plan: [...plan], credits: 100, go: () => {} };
  (window.__photopane.app.settings as { ai?: Record<string, unknown> }).ai = { stabilityKey: 'sk-test-key', topazKey: 'tz-test-key' };
  const canvas = (cw: number, ch: number) => { const k = document.createElement('canvas'); k.width = cw; k.height = ch; return k; };
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/^https:\/\/api\.(stability\.ai|topazlabs\.com)\//.test(url)) return real(input, init);
    if (url.endsWith('/balance')) return Response.json({ credits: c.credits, available_credits: c.credits, reserved_credits: 0 });
    if (url.endsWith('/estimate')) return Response.json({ credits: 3 });
    const form = init!.body as FormData, bmp = await createImageBitmap(form.get('image') as Blob);
    const k = canvas(bmp.width, bmp.height), g = k.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    const [r, gr, b, a] = g.getImageData(k.width >> 1, k.height >> 2, 1, 1).data;
    const near = (Object.entries(colors) as [string, readonly number[]][]).find(([, v]) => Math.abs(v[0] - r) + Math.abs(v[1] - gr) + Math.abs(v[2] - b) < 24);
    c.sent.push({ layer: near?.[0] ?? `${r},${gr},${b}`, w: k.width, h: k.height, alpha: a, url });
    let what = c.plan.shift() ?? 'ok';
    if (what === 'wait') { await new Promise<void>(res => { c.go = res; }); what = 'ok'; }
    if (what === 'offline') throw new TypeError('Failed to fetch');
    if (typeof what === 'number') return Response.json({ errors: [what === 403 ? 'Flagged by the content moderation' : 'stand-in'] }, { status: what });
    let out = k;
    if (url.endsWith('/remove-background')) { g.clearRect(what === 'blank' ? 0 : k.width / 2, 0, k.width, k.height); c.credits -= 5; } else {
      const topaz = url.includes('topazlabs');
      out = topaz ? canvas(+form.get('output_width')!, +form.get('output_height')!) : canvas(k.width * 4, k.height * 4);
      const og = out.getContext('2d')!;
      og.fillStyle = 'rgb(20,180,90)'; og.fillRect(0, 0, out.width, out.height);
      c.credits -= topaz ? 3 : 2;
    }
    const blob = what === 'broken' ? 'not a picture' : await new Promise<Blob>(res => out.toBlob(x => res(x!), 'image/png'));
    return new Response(blob, { headers: { 'content-type': 'image/png' } });
  };
}, [plan, COLORS] as const);
const sent = (page: Page) => page.evaluate(() => (window as unknown as { cloud: Cloud }).cloud.sent.map(s => s.layer));
const requests = (page: Page) => page.evaluate(() => (window as unknown as { cloud: Cloud }).cloud.sent);
/** What PhotoPane has recorded as spent: [credits, requests]. */
const spent = (page: Page, service = 'stability') => page.evaluate(s => JSON.parse(localStorage.getItem('pp.aiUsage') || '{}').total?.[s] ?? [0, 0], service);
const steps = async (page: Page) => (await page.evaluate(() => window.__photopane.history())).steps;
const toasts = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const idle = async (page: Page) => { await expect(page.locator('.busy')).toHaveCount(0); await page.evaluate(() => window.__photopane.settle()); };

/** A white 300 × 100 picture with these 60 × 60 layers side by side, each in its own colour. */
const picture = (page: Page, ...names: Name[]) => page.evaluate(async layers => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 300, height: 100, background: '#ffffff' });
  for (const [i, l] of layers.entries()) await pp.addLayer({ name: l.name, x: 10 + i * 70, y: 20, width: 60, height: 60, fill: l.fill });
}, names.map(name => ({ name, fill: rgb(name) })));
const X: Record<number, number> = { 0: 10, 1: 80, 2: 150, 3: 220 };

/** These layers selected in the Layers panel, the last of them active. */
const pick = (page: Page, ...names: string[]) => page.evaluate(async names => {
  const pp = window.__photopane, d = pp.app.doc!, ls = names.map(n => d.layers.find(l => l.name === n)!);
  d.setActive(ls[ls.length - 1]);
  pp.app.layersPanel.setSelected(d, ls);
  d.history.selectionChanged();
  pp.app.update('all');
  await pp.settle();
}, names);
const picked = (page: Page) => page.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name));
/** These layers in a group of this name. */
async function group(page: Page, name: string, ...names: string[]) {
  await pick(page, ...names);
  await page.evaluate(async name => { const pp = window.__photopane; await pp.run('groupLayers'); await pp.setLayer(undefined, { name }); }, name);
}
const setLayer = (page: Page, name: string, props: Record<string, unknown>) => page.evaluate(async ([name, props]) => {
  const pp = window.__photopane;
  await pp.setLayer(pp.layers().find(l => l.name === name)!.id, props);
}, [name, props] as const);
/** The colour in the middle of a layer's own pixels, and whether it has a mask. */
const look = (page: Page, name: string) => page.evaluate(name => {
  const l = window.__photopane.app.doc!.layers.find(x => x.name === name)!;
  return { color: [...l.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(l.canvas.width >> 1, l.canvas.height >> 1, 1, 1).data], mask: !!l.mask };
}, name);
/** How much is selected at these points; null without a selection. */
const selected = (page: Page, ...pts: [number, number][]) => page.evaluate(pts => {
  const s = window.__photopane.app.doc!.selection;
  return s && pts.map(([x, y]) => s.mask.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, 1, 1).data[3]);
}, pts);

/** A command started, its window with Stability AI chosen. */
async function open(page: Page, cmd: 'enhanceQuality' | 'removeBg' | 'selectSubject', title: string, engine: { label: string } = STABILITY) {
  await page.evaluate(c => window.__photopane.run(c), cmd);
  const win = dialog(page, title);
  await expect(win).toBeVisible();
  await win.locator('select').selectOption(engine);
  return win;
}
const ok = (win: ReturnType<typeof dialog>) => win.locator('.dlg-foot .btn.primary').click();

test.describe('Select Subject sends only what is seen of a layer (#12692)', () => {
  /** «Two» clipped to «Base», opaque, over the same place; and «One» by itself. */
  const clipped = async (page: Page, base: Record<string, unknown>) => {
    await picture(page, 'One');
    await page.evaluate(async fill => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Base', x: 150, y: 20, width: 60, height: 60, fill: 'rgb(90,90,90)' });
      await pp.addLayer({ name: 'Two', x: 140, y: 10, width: 80, height: 80, fill, clipped: true });
    }, rgb('Two'));
    await setLayer(page, 'Base', base);
  };

  test('a layer clipped to a base with a transparent fill is not seen: nothing is sent, and it is not in the price', async ({ app }) => {
    await clipped(app, { fillOpacity: 0 });
    await cloud(app);
    await pick(app, 'One', 'Two');
    const win = await open(app, 'selectSubject', 'Select Subject');
    await expect(win).toContainText('Cost: 5 credits');
    await ok(win);
    await expect.poll(async () => (await selected(app, [20, 50]))?.[0]).toBe(255);
    await idle(app);
    expect(await sent(app)).toEqual(['One']);
    expect(await spent(app)).toEqual([5, 1]);

    // by itself: nothing to look at, said at once, without a window
    await app.evaluate(() => window.__photopane.run('deselect'));
    await pick(app, 'Two');
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    await expect(toasts(app, 'The selected layer isn\'t visible on the canvas.')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await sent(app)).toEqual(['One']);
  });

  // (two photos clipped to a frame, the frame deleted: the upper one is drawn within the lower one from then on)
  test('a layer whose clipping base was deleted is seen within the layer left at the bottom: that one hidden, it is not sent', async ({ app }) => {
    await picture(app, 'One');
    await app.evaluate(async fill => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Frame', x: 140, y: 10, width: 80, height: 80, fill: 'rgb(90,90,90)' });
      await pp.addLayer({ name: 'Lower', x: 150, y: 20, width: 60, height: 60, fill: 'rgb(120,120,40)', clipped: true });
      await pp.addLayer({ name: 'Two', x: 140, y: 10, width: 80, height: 80, fill, clipped: true });
    }, rgb('Two'));
    await group(app, 'Photos', 'Frame', 'Lower', 'Two');
    await pick(app, 'Frame');
    await app.evaluate(() => window.__photopane.run('deleteLayer'));
    await setLayer(app, 'Lower', { visible: false });
    expect(await app.evaluate(() => Array.from(window.__photopane.pixel(180, 50)))).toEqual([255, 255, 255, 255]);
    await cloud(app);
    await pick(app, 'Two');
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    await expect(toasts(app, 'The selected layer isn\'t visible on the canvas.')).toBeVisible();
    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('isn\'t visible on the canvas');
    await ok(win);
    await idle(app);
    expect(await sent(app)).toEqual([]);
  });

  test('a base half transparent, by its opacity and its fill: what is clipped to it is sent as faint as it is seen', async ({ app }) => {
    await clipped(app, { opacity: 0.5, fillOpacity: 0.5 });
    await cloud(app);
    await pick(app, 'Two');
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await idle(app);
    const [r] = await requests(app);
    expect(Math.abs(r.alpha - 64), `sent at ${r.alpha} of 255`).toBeLessThanOrEqual(2);
  });
});

test.describe('what the window says is sent to a cloud service (#12693)', () => {
  test('Enhance Quality: layers hidden in a selected group are not sent, and the window names how many are', async ({ app }) => {
    await picture(app, 'One', 'Private', 'Two');
    await setLayer(app, 'Private', { visible: false });
    await group(app, 'Folder', 'One', 'Private');
    await cloud(app);
    await pick(app, 'Two', 'Folder');
    const win = await open(app, 'enhanceQuality', 'Enhance Quality');
    await expect(win).toContainText('Cost: 4 credits · 100 credits remaining');
    await expect(win).toContainText('2 layers will be sent to Stability AI and use credits from your account. Not visible on the canvas, so not processed: 1 layer.');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.enhanceQuality');
    await idle(app);
    expect((await sent(app)).sort()).toEqual(['One', 'Two']);
    expect(await spent(app)).toEqual([4, 2]);
    expectColor((await look(app, 'One')).color, GREEN, 3);
    expectColor((await look(app, 'Two')).color, GREEN, 3);
    expect((await look(app, 'Private')).color).toEqual([...COLORS.Private, 255]);

    // Topaz: priced and charged for the same two
    await app.evaluate(() => window.__photopane.undo());
    await pick(app, 'Two', 'Folder');
    const topaz = await open(app, 'enhanceQuality', 'Enhance Quality', { label: 'Topaz Labs (external API)' });
    await expect(topaz).toContainText('Cost: 6 credits');
    await expect(topaz).toContainText('2 layers will be sent to Topaz Labs');
    await ok(topaz);
    await expect.poll(async () => (await requests(app)).length).toBe(4);
    await idle(app);
    expect((await sent(app)).slice(2).sort()).toEqual(['One', 'Two']);
    await expect.poll(() => spent(app, 'topaz')).toEqual([6, 2]);
  });

  test('Remove Background: the same; a local model still takes the hidden layers of a group too', async ({ app }) => {
    await picture(app, 'One', 'Private', 'Two');
    await setLayer(app, 'Private', { visible: false });
    await group(app, 'Folder', 'One', 'Private');
    await app.evaluate(() => { window.__photopane.stubModels(); });
    await cloud(app);
    await pick(app, 'Two', 'Folder');
    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('Cost: 10 credits · 100 credits remaining');
    await expect(win).toContainText('2 layers will be sent to Stability AI and use credits from your account. Not visible on the canvas, so not processed: 1 layer.');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.removeBg');
    await idle(app);
    expect((await sent(app)).sort()).toEqual(['One', 'Two']);
    expect(await spent(app)).toEqual([10, 2]);
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Private')).mask]).toEqual([true, true, false]);

    await app.evaluate(() => window.__photopane.undo());
    await pick(app, 'Two', 'Folder');
    const local = await open(app, 'removeBg', 'Remove Background', { label: 'IS-Net' });
    await expect(local).not.toContainText('sent');
    await ok(local);
    await dialog(app, 'Model download').locator('.btn.primary').click();
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.removeBg');
    await idle(app);
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Private')).mask]).toEqual([true, true, true]);
    expect((await requests(app)).length).toBe(2);
  });

  test('a layer is not sent whatever hides it on the canvas, not only its own eye', async ({ app }) => {
    test.setTimeout(120_000);
    // «One» is seen; «Private» lies on «Base» in the same group
    const start = async () => {
      await picture(app, 'One');
      await app.evaluate(async fill => {
        const pp = window.__photopane;
        await pp.addLayer({ name: 'Base', x: 150, y: 20, width: 60, height: 60, fill: 'rgb(90,90,90)' });
        await pp.addLayer({ name: 'Private', x: 150, y: 20, width: 60, height: 60, fill });
      }, rgb('Private'));
      await group(app, 'Folder', 'Base', 'Private');
    };
    const change = (name: string, props: Record<string, unknown>) => () => setLayer(app, name, props);
    const mask = (name: string) => () => app.evaluate(name => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === name)!;
      l.addMask(d.width, d.height, 0);
      pp.app.commit('h.layerProps');
    }, name);
    // (how many of One, Base and Private are left to send)
    const ways: [string, (() => Promise<unknown>)[], number][] = [
      ['nothing hidden', [], 3],
      ['clipped to a base and seen', [change('Private', { clipped: true })], 3],
      ['half transparent', [change('Private', { opacity: 0.5 }), change('Folder', { opacity: 0.5 })], 3],
      ['clipped to a hidden base', [change('Private', { clipped: true }), change('Base', { visible: false })], 1],
      ['clipped to a base of no opacity', [change('Private', { clipped: true }), change('Base', { opacity: 0 })], 1],
      ['clipped to a base with a transparent fill', [change('Private', { clipped: true }), change('Base', { fillOpacity: 0 })], 1],
      ['no opacity', [change('Private', { opacity: 0 })], 2],
      ['a transparent fill', [change('Private', { fillOpacity: 0 })], 2],
      ['a mask that hides it all', [mask('Private')], 2],
      ['a group of no opacity', [change('Folder', { opacity: 0 })], 1],
      ['a group whose mask hides it all', [mask('Folder')], 1],
      ['beyond the canvas', [change('Private', { x: 400 })], 2],
      // (a style of its own is seen, the picture on the layer is not)
      ['a transparent fill with a stroke', [change('Private', { fillOpacity: 0, effects: { stroke: [{ enabled: true, size: 6, position: 'outside' }] } })], 2],
      ['beyond the canvas, its stroke reaching in', [change('Private', { x: 303, effects: { stroke: [{ enabled: true, size: 10, position: 'outside' }] } })], 2],
      ['seen, with a stroke', [change('Private', { effects: { stroke: [{ enabled: true, size: 6, position: 'outside' }] } })], 3],
    ];
    for (const [what, steps, left] of ways) {
      await start();
      for (const s of steps) await s();
      await cloud(app);
      await pick(app, 'One', 'Folder');
      for (const [cmd, title, price] of [['removeBg', 'Remove Background', 5], ['enhanceQuality', 'Enhance Quality', 2]] as const) {
        const win = await open(app, cmd, title);
        await expect(win, what).toContainText(`${left} layer${left > 1 ? 's' : ''} will be sent to Stability AI`);
        await expect(win, what).toContainText(`Cost: ${left * price} credits`);
        if (left < 3) await expect(win, what).toContainText(`Not visible on the canvas, so not processed: ${3 - left} layer${left < 2 ? 's' : ''}.`);
        else await expect(win, what).not.toContainText('Not visible');
        await win.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(app.locator('.dlg')).toHaveCount(0);
      }
    }

    // and what is sent is what the window says
    await start();
    await change('Private', { clipped: true })();
    await change('Base', { visible: false })();
    await cloud(app);
    for (const [cmd, title, times] of [['removeBg', 'Remove Background', 1], ['enhanceQuality', 'Enhance Quality', 2]] as const) {
      await pick(app, 'One', 'Folder');
      await ok(await open(app, cmd, title));
      await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.' + cmd);
      await idle(app);
      expect(await sent(app)).toEqual(Array(times).fill('One'));
    }
    expect(await spent(app)).toEqual([7, 2]);
    expect(await look(app, 'Private')).toEqual({ color: [...COLORS.Private, 255], mask: false });
  });

  test('hidden layers selected themselves: alone, no command sends them and each asks to show them; with others, only the others go', async ({ app }) => {
    await picture(app, 'One', 'Private');
    await setLayer(app, 'Private', { visible: false });
    await app.evaluate(() => { window.__photopane.stubModels(); });
    await cloud(app);
    const why = 'This layer\'s image isn\'t visible on the canvas. Make it visible to send it to Stability AI.';
    for (const [cmd, title, local, price] of [['removeBg', 'Remove Background', 'IS-Net', 5], ['enhanceQuality', 'Enhance Quality', 'Real-ESRGAN', 2]] as const) {
      const before = await steps(app);
      await pick(app, 'Private');
      const win = await open(app, cmd, title);
      await expect(win.locator('.warn-text', { hasText: why })).toBeVisible();
      await expect(win).not.toContainText('Cost');
      await expect(win).not.toContainText('will be sent');
      await app.keyboard.press('Enter');
      await expect(toasts(app, why).last()).toBeVisible();
      // the engine changed in the open window: a local model may have it (nothing leaves the computer), the cloud not
      await win.locator('select').selectOption({ label: local });
      await expect(win.locator('.warn-text', { hasText: why })).toBeHidden();
      await win.locator('select').selectOption(STABILITY);
      await expect(win.locator('.warn-text', { hasText: why })).toBeVisible();
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);

      await pick(app, 'One', 'Private');
      const both = await open(app, cmd, title);
      await expect(both).toContainText('1 layer will be sent to Stability AI and use credits from your account. Not visible on the canvas, so not processed: 1 layer.');
      await expect(both).toContainText(`Cost: ${price} credits`);
      await both.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await steps(app)).toEqual(before);
    }
    await pick(app, 'Private');
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    await expect(toasts(app, 'The selected layer isn\'t visible on the canvas. Make it visible first to select its subject.')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    // (two of them; and one beside a layer with nothing on it)
    await setLayer(app, 'One', { visible: false });
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Empty' }));
    for (const names of [['One', 'Private'], ['Private', 'Empty']]) {
      await pick(app, ...names);
      await expect(toasts(app, 'None of the selected layers is visible')).toHaveCount(0);
      await app.evaluate(() => window.__photopane.run('selectSubject'));
      await expect(toasts(app, 'None of the selected layers is visible on the canvas. Make the one you need visible first to select its subject.')).toBeVisible();
      await expect(toasts(app, 'None of the selected layers is visible')).toHaveCount(0, { timeout: 10_000 });
    }
    await setLayer(app, 'One', { visible: true });
    await pick(app, 'One', 'Private');
    const win = await open(app, 'selectSubject', 'Select Subject');
    await expect(win).toContainText('1 layer will be sent to Stability AI and use credits from your account. Not visible on the canvas, so not processed: 1 layer.');
    expect(await requests(app)).toEqual([]);
    await ok(win);
    await expect.poll(() => sent(app)).toEqual(['One']);
    await idle(app);
    expect(await spent(app)).toEqual([5, 1]);
  });

  test('a layer hidden with its group, or beside a type layer: not seen either; what is seen is not «this layer» when more is chosen', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await group(app, 'Folder', 'One');
    await setLayer(app, 'Folder', { visible: false });
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 30 }));
    await clickAt(app, 200, 60);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.insertText('Text');
    await app.keyboard.press('Escape');
    const text = await app.evaluate(() => window.__photopane.layer().name);
    await cloud(app);
    // (the layer itself chosen, in a hidden group)
    await pick(app, 'One');
    let win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('This layer\'s image isn\'t visible on the canvas.');
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await pick(app, 'One', text);
    win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('None of the selected image layers is visible on the canvas. Make visible the ones you want to send to Stability AI.');
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await pick(app, 'Two', text);
    win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('1 layer will be sent to Stability AI');
    expect(await requests(app)).toEqual([]);
  });

  test('nothing but hidden layers in the selected groups: said, and OK sends nothing', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await group(app, 'Folder', 'One');
    await setLayer(app, 'One', { visible: false });
    await group(app, 'Other', 'Two');
    await setLayer(app, 'Other', { visible: false });
    await cloud(app);
    const why = 'None of the selected image layers is visible on the canvas.';
    for (const [cmd, title] of [['enhanceQuality', 'Enhance Quality'], ['removeBg', 'Remove Background']] as const) {
      await pick(app, 'Folder', 'Other');
      const win = await open(app, cmd, title), before = (await steps(app)).length;
      await expect(win.locator('.warn-text', { hasText: why })).toBeVisible();
      await expect(win).not.toContainText('Cost');
      await app.keyboard.press('Enter');
      await expect(toasts(app, why).last()).toBeVisible();
      await expect(win).toBeVisible();
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect((await steps(app)).length).toBe(before);
    }
    expect(await requests(app)).toEqual([]);
  });

  test('parts not seen on the canvas that go with a layer are said, only when there are any', async ({ app }) => {
    test.setTimeout(120_000);
    const says = 'This includes parts not visible on the canvas: hidden by a mask or beyond its edges.';
    /** «One» at 10…70 × 20…80, changed so; the parts of a mask of its own or its group's that hide. */
    const change = (props: Record<string, unknown>) => () => setLayer(app, 'One', props);
    const mask = (name: string, hide: [number, number, number, number], enabled = true) => () => app.evaluate(([name, hide, enabled]) => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === name)!, m = l.addMask(d.width, d.height, 255);
      m.ctx.clearRect(...hide);
      m.markDirty(); m.enabled = enabled; l.touch();
      pp.app.commit('h.layerProps');
    }, [name, hide, enabled] as const);
    const inFolder = () => group(app, 'Folder', 'One');
    // (a layer larger than what is on it: nothing but transparent pixels around)
    const padded = () => app.evaluate(async fill => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'One')!, g = l.content.ctx;
      g.clearRect(0, 0, 60, 60); g.fillStyle = fill; g.fillRect(20, 20, 40, 40);
      l.content.markDirty({ x: 0, y: 0, w: 60, h: 60 }); l.x = -15; l.y = -15; l.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    }, rgb('One'));
    const clip = () => app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Base', x: 10, y: 20, width: 30, height: 60, fill: 'rgb(90,90,90)' });
      const d = pp.app.doc!, one = d.layers.find(l => l.name === 'One')!;
      d.move(one, d.root, d.root.children.length);
      one.clipped = true;
      pp.app.commit('h.layerProps');
    });
    type Case = [string, (() => Promise<unknown>)[], [number, number, number, number] | null, { removeBg: boolean; enhanceQuality: boolean }];
    const both = { removeBg: true, enhanceQuality: true }, none = { removeBg: false, enhanceQuality: false };
    const cases: Case[] = [
      ['all of it seen', [], null, none],
      ['half transparent', [change({ opacity: 0.3 })], null, none],
      ['its mask hides a part', [mask('One', [0, 0, 30, 100])], null, both],
      ['its mask hides only what is beside it', [mask('One', [80, 0, 50, 100])], null, none],
      ['its mask is turned off', [mask('One', [0, 0, 30, 100], false)], null, none],
      ['the mask of its group hides a part', [inFolder, mask('Folder', [0, 0, 30, 100])], null, both],
      ['clipped to a smaller base', [clip], null, both],
      ['partly beyond the canvas', [change({ x: -20 })], null, both],
      ['only transparent pixels beyond the canvas', [padded], null, none],
      // with a selection Enhance Quality sends only the selected part; Remove Background does not go by it
      ['the hidden part selected', [mask('One', [0, 0, 40, 100])], [15, 25, 40, 40], both],
      ['the hidden part not selected', [mask('One', [0, 0, 30, 100])], [35, 25, 32, 32], { removeBg: true, enhanceQuality: false }],
      ['a selection, and a part beyond the canvas', [change({ x: -20 })], [2, 25, 35, 35], { removeBg: true, enhanceQuality: false }],
    ];
    for (const [what, make, rect, want] of cases) {
      await picture(app, 'One', 'Two');
      for (const f of make) await f();
      if (rect) await app.evaluate(rect => window.__photopane.select({ rect }), rect);
      await cloud(app);
      for (const [cmd, title, local] of [['removeBg', 'Remove Background', 'IS-Net'], ['enhanceQuality', 'Enhance Quality', 'Real-ESRGAN']] as const) {
        for (const names of [['One'], ['One', 'Two']]) {
          await pick(app, ...names);
          const win = await open(app, cmd, title);
          await expect(win, what).toContainText(names.length > 1 ? (rect && cmd === 'enhanceQuality' ? '1 layer' : '2 layers') : 'This layer');
          await (want[cmd] ? expect(win, `${what}, ${cmd}, ${names}`) : expect(win, `${what}, ${cmd}, ${names}`).not).toContainText(says);
          await win.locator('select').selectOption({ label: local });
          await expect(win).not.toContainText('not visible on the canvas');
          await win.getByRole('button', { name: 'Cancel', exact: true }).click();
          await expect(app.locator('.dlg')).toHaveCount(0);
        }
      }
    }

    // a layer that is not sent has no say in it; and Select Subject sends a layer as it is seen
    await picture(app, 'One', 'Two', 'Private');
    await mask('Private', [0, 0, 170, 100])();
    await setLayer(app, 'Private', { visible: false });
    await cloud(app);
    await pick(app, 'One', 'Two', 'Private');
    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('Not visible on the canvas, so not processed: 1 layer.');
    await expect(win).not.toContainText(says);
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await mask('One', [0, 0, 30, 100])();
    await pick(app, 'One');
    const subject = await open(app, 'selectSubject', 'Select Subject');
    await expect(subject).toContainText('This layer will be sent');
    await expect(subject).not.toContainText(says);
    expect(await requests(app)).toEqual([]);
  });

  test('Select Subject says what goes: this layer, its selected part, or pictures of several layers together', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app);
    const says = async (...texts: string[]) => {
      const win = await open(app, 'selectSubject', 'Select Subject');
      for (const text of texts) await expect(win).toContainText(text);
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    };
    await pick(app, 'One');
    await says('This layer will be sent to Stability AI', 'Cost: 5 credits');
    await pick(app, 'One', 'Two');
    await says('2 layers will be sent to Stability AI', 'Cost: 10 credits');
    await app.evaluate(() => window.__photopane.select({ rect: [20, 30, 100, 20] }));
    await says('2 layers (only the selected part of each) will be sent to Stability AI', 'Cost: 10 credits');
    await pick(app, 'One');
    await says('This layer (only its selected part) will be sent to Stability AI', 'Cost: 5 credits');
    await app.evaluate(() => window.__photopane.run('deselect'));
    await group(app, 'Folder', 'One', 'Two');
    await pick(app, 'Folder', 'Three');
    await says('2 images of the selected layers will be sent to Stability AI', 'Cost: 10 credits');
    expect(await requests(app)).toEqual([]);
  });

  test('the picture changed behind the window: OK says what is sent and the price anew before anything goes', async ({ app }) => {
    for (const [cmd, title, was, now] of [['enhanceQuality', 'Enhance Quality', 4, 2], ['removeBg', 'Remove Background', 10, 5], ['selectSubject', 'Select Subject', 10, 5]] as const) {
      await picture(app, 'One', 'Two');
      await cloud(app);
      await pick(app, 'One', 'Two');
      const win = await open(app, cmd, title);
      await expect(win).toContainText(`Cost: ${was} credits`);
      await app.evaluate(() => {
        const pp = window.__photopane, l = pp.app.doc!.layers.find(x => x.name === 'Two')!;
        l.content.ctx.clearRect(0, 0, 60, 60);
        l.content.markDirty({ x: 0, y: 0, w: 60, h: 60 }); l.touch();
        pp.app.commit('cmd.clear');
      });
      await ok(win);
      await expect(win).toContainText(`Cost: ${now} credits`);
      await expect(win).toContainText('1 layer will be sent');
      expect(await sent(app)).toEqual([]);
      await ok(win);
      await expect.poll(() => sent(app)).toEqual(['One']);
      await idle(app);
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('Enhance Quality: a layer with nothing to enhance in the selection is neither sent nor in the price', async ({ app }) => {
    await app.evaluate(async fill => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: '#ffffff' });
      // in the selection only pixels too faint to have a colour of their own, opaque ones just outside it
      const w = 200, h = 120, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set([224, 32, 32, x >= 40 && x < 104 && y >= 30 && y < 94 ? 20 : 255], (y * w + x) * 4);
      await pp.addLayer({ name: 'One', pixels: px });
      await pp.addLayer({ name: 'Two', fill });
      await pp.select({ rect: [40, 30, 64, 64] });
    }, rgb('Two'));
    await cloud(app);
    await pick(app, 'One', 'Two');
    const win = await open(app, 'enhanceQuality', 'Enhance Quality');
    await expect(win).toContainText('Cost: 2 credits · 100 credits remaining');
    await expect(win).toContainText('1 layer (only its selected part) will be sent');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.enhanceQuality');
    await idle(app);
    expect(await sent(app)).toEqual(['Two']);
    expect(await spent(app)).toEqual([2, 1]);
  });
});

test.describe('a cloud request fails among others (#12694)', () => {
  test('Enhance Quality: what is ready is applied as one step, and the repeat sends only the layer that failed', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'ok', 503, 'ok');
    await pick(app, 'One', 'Two', 'Three');
    const before = await steps(app);
    await ok(await open(app, 'enhanceQuality', 'Enhance Quality'));
    // the same window, for the rest alone: what was done, what was not and why, and the price of the one left
    const again = dialog(app, 'Enhance Quality');
    await expect(again).toContainText('Done: 2 of 3. Failed: Two. Stability AI: the service isn\'t responding right now — please try again later.');
    await expect(again).toContainText('Cost: 2 credits · 96 credits remaining');
    await expect(again).toContainText('This layer will be sent to Stability AI');
    expect(await steps(app)).toEqual([...before, 'cmd.enhanceQuality']);
    expectColor((await look(app, 'One')).color, GREEN, 3);
    expect((await look(app, 'Two')).color).toEqual([...COLORS.Two, 255]);
    expectColor((await look(app, 'Three')).color, GREEN, 3);
    expect(await spent(app)).toEqual([4, 2]);

    await again.getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(async () => (await steps(app)).length).toBe(before.length + 2);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expectColor((await look(app, 'Two')).color, GREEN, 3);
    expect(await sent(app)).toEqual(['One', 'Two', 'Three', 'Two']);
    expect(await spent(app)).toEqual([6, 3]);
  });

  test('Remove Background: the offer declined, the command run again by hand takes only the layers that failed', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'ok', 429, 403);
    await pick(app, 'One', 'Two', 'Three');
    await ok(await open(app, 'removeBg', 'Remove Background'));
    const again = dialog(app, 'Remove Background');
    await expect(again).toContainText('Done: 1 of 3. Failed: Two, Three. Stability AI: too many requests — wait a minute and try again. Stability AI: the service declined this image due to content moderation.');
    await expect(again).toContainText('Cost: 10 credits');
    await again.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect((await steps(app)).at(-1)).toBe('cmd.removeBg');
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Three')).mask]).toEqual([true, false, false]);
    expect(await picked(app)).toEqual(['Two', 'Three']);

    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('Cost: 10 credits');
    await ok(win);
    await expect.poll(async () => (await look(app, 'Two')).mask && (await look(app, 'Three')).mask).toBe(true);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'Three', 'Two', 'Three']);
    expect(await spent(app)).toEqual([15, 3]);
  });

  test('a repeat that fails too offers the rest once more', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'ok', 503, 500, 'ok');
    await pick(app, 'One', 'Two');
    await ok(await open(app, 'removeBg', 'Remove Background'));
    await expect(dialog(app, 'Remove Background')).toContainText('Done: 1 of 2.');
    await dialog(app, 'Remove Background').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect(dialog(app, 'Remove Background')).toContainText('Done: 0 of 1. Failed: Two.');
    await dialog(app, 'Remove Background').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(async () => (await look(app, 'Two')).mask).toBe(true);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await sent(app)).toEqual(['One', 'Two', 'Two', 'Two']);
    expect(await spent(app)).toEqual([10, 2]);
  });

  test('Select Subject: selected by the layers that are ready, and the repeat adds the rest to that', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'ok', 503);
    await pick(app, 'One', 'Two');
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    const again = dialog(app, 'Select Subject');
    await expect(again).toContainText('Selected on 1 of 2 layers. Failed: Two. Stability AI: the service isn\'t responding right now');
    await expect(again).toContainText('Cost: 5 credits');
    // the left half of each is its subject
    expect(await selected(app, [X[0] + 10, 50], [X[0] + 50, 50], [X[1] + 10, 50])).toEqual([255, 0, 0]);
    await again.getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(() => selected(app, [X[0] + 10, 50], [X[0] + 50, 50], [X[1] + 10, 50], [X[1] + 50, 50])).toEqual([255, 0, 255, 0]);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'Two']);
    expect(await spent(app)).toEqual([10, 2]);
  });

  test('a hidden layer a local model failed on is not sent from the window that offers it again', async ({ app }) => {
    await picture(app, 'One', 'Private');
    await setLayer(app, 'Private', { visible: false });
    await app.evaluate(() => { window.__photopane.stubModels({ failRuns: [2] }); });
    await cloud(app);
    await pick(app, 'One', 'Private');
    await ok(await open(app, 'removeBg', 'Remove Background', { label: 'IS-Net' }));
    await dialog(app, 'Model download').locator('.btn.primary').click();
    const again = dialog(app, 'Remove Background');
    await expect(again).toContainText('Done: 1 of 2. Failed: Private.');
    await again.locator('select').selectOption(STABILITY);
    await expect(again).toContainText('This layer\'s image isn\'t visible on the canvas. Make it visible to send it to Stability AI.');
    await expect(again).not.toContainText('Cost');
    await ok(again);
    await expect(toasts(app, 'This layer\'s image isn\'t visible on the canvas.')).toBeVisible();
    await expect(again).toBeVisible();
    await again.locator('select').selectOption({ label: 'IS-Net' });
    await ok(again);
    await expect.poll(async () => (await look(app, 'Private')).mask).toBe(true);
    await idle(app);
    expect(await requests(app)).toEqual([]);
  });

  test('Select Subject: nothing found on the layers that are ready, or none ready again, is said as it is', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'blank', 503, 503, 'ok');
    await pick(app, 'One', 'Two');
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    await expect(dialog(app, 'Select Subject')).toContainText('No subject found on 1 of 2 layers. Failed: Two. Stability AI:');
    // (not said a second time, of the whole picture)
    await expect(toasts(app, 'No subject could be detected')).toHaveCount(0);
    expect(await selected(app, [20, 50])).toBeNull();
    await dialog(app, 'Select Subject').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect(dialog(app, 'Select Subject')).toContainText('Done: 0 of 1. Failed: Two. Stability AI:');
    await dialog(app, 'Select Subject').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(() => selected(app, [X[0] + 10, 50], [X[1] + 10, 50])).toEqual([0, 255]);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'Two', 'Two']);
  });

  test('another picture opened while the requests run: what is ready goes into its own, and the rest is only said', async ({ app }) => {
    for (const [cmd, title, says] of [['removeBg', 'Remove Background', 'Done: 1 of 2. Failed: Two.'], ['selectSubject', 'Select Subject', 'Selected on 1 of 2 layers. Failed: Two.']] as const) {
      await picture(app, 'One', 'Two');
      const own = (await app.evaluate(() => window.__photopane.document())).id;
      await cloud(app, 'wait', 503);
      await pick(app, 'One', 'Two');
      await ok(await open(app, cmd, title));
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      const other = await app.evaluate(async () => (await window.__photopane.newDocument({ width: 50, height: 50 })).id);
      await app.evaluate(() => (window as unknown as { cloud: Cloud }).cloud.go());
      await expect(toasts(app, says)).toBeVisible();
      await idle(app);
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.id, d.selection]; })).toEqual([other, null]);
      expect(await steps(app)).toEqual(['h.new']);
      await app.evaluate(id => window.__photopane.activate(id), own);
      if (cmd === 'removeBg') expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask]).toEqual([true, false]);
      else expect(await selected(app, [X[0] + 10, 50], [X[1] + 10, 50])).toEqual([255, 0]);
    }
  });

  test('Select Subject inside a selection: the repeat looks in the area first selected, not in what was found there', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 503, 'ok');
    await pick(app, 'One', 'Two');
    // the upper part of both layers
    await app.evaluate(() => window.__photopane.select({ rect: [0, 0, 300, 50] }));
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    const again = dialog(app, 'Select Subject');
    await expect(again).toContainText('Selected on 1 of 2 layers. Failed: One.');
    await expect(again).toContainText('This layer (only its selected part) will be sent');
    expect(await selected(app, [X[0] + 10, 30], [X[1] + 10, 30], [X[1] + 10, 70])).toEqual([0, 255, 0]);
    await again.getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(() => selected(app, [X[0] + 10, 30], [X[0] + 10, 70], [X[1] + 10, 30], [X[1] + 10, 70])).toEqual([255, 0, 255, 0]);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'One']);
  });

  test('an error of the account stops the rest at once, and what is ready is applied all the same', async ({ app }) => {
    for (const [outcome, why] of [[402, 'your account is out of credits'], [401, 'the API key was rejected'], ['offline', 'couldn\'t reach the service']] as const) {
      await picture(app, 'One', 'Two', 'Three');
      await cloud(app, 'ok', outcome);
      await pick(app, 'One', 'Two', 'Three');
      await ok(await open(app, 'enhanceQuality', 'Enhance Quality'));
      const again = dialog(app, 'Enhance Quality');
      await expect(again).toContainText('Done: 1 of 3. Failed: Two, Three. Stability AI: ' + why);
      await expect(again).toContainText('Cost: 4 credits');
      expect(await sent(app)).toEqual(['One', 'Two']);
      expectColor((await look(app, 'One')).color, GREEN, 3);
      expect((await steps(app)).at(-1)).toBe('cmd.enhanceQuality');
      await again.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('every request refused: an error, nothing changed, nothing charged, no window', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 503, 503);
    await pick(app, 'One', 'Two');
    const before = await steps(app);
    await ok(await open(app, 'removeBg', 'Remove Background'));
    await expect(toasts(app, 'Error: Stability AI: the service isn\'t responding right now')).toHaveCount(1);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await steps(app)).toEqual(before);
    expect(await picked(app)).toEqual(['One', 'Two']);
    expect(await spent(app)).toEqual([0, 0]);
  });

  test('an answer charged for that cannot be read is said to be paid, so that trying again is a choice', async ({ app }) => {
    const why = 'credits were charged, but the returned image couldn\'t be read — trying again will charge them once more';
    for (const [cmd, title, engine, service, name, price] of [
      ['removeBg', 'Remove Background', STABILITY, 'stability', 'Stability AI', 5],
      ['enhanceQuality', 'Enhance Quality', { label: 'Topaz Labs (external API)' }, 'topaz', 'Topaz Labs', 3],
    ] as const) {
      await picture(app, 'One', 'Two');
      await cloud(app, 'ok', 'broken');
      await pick(app, 'One', 'Two');
      await ok(await open(app, cmd, title, engine));
      const again = dialog(app, title);
      await expect(again).toContainText(`Done: 1 of 2. Failed: Two. ${name}: ${why}.`);
      await expect(again).toContainText(`Cost: ${price} credits`);
      await expect.poll(() => spent(app, service)).toEqual([2 * price, 2]);
      await again.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('every layer failed, each for its own reason: all the reasons are said', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 403, 503, 402);
    await pick(app, 'One', 'Two', 'Three');
    await ok(await open(app, 'removeBg', 'Remove Background'));
    await expect(toasts(app, 'Error: Stability AI: the service declined this image due to content moderation. Stability AI: the service isn\'t responding right now — please try again later. Stability AI: your account is out of credits')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
  });

  test('a long name without spaces is shown whole in the window', async ({ app }) => {
    await picture(app, 'One', 'Two');
    const name = 'IMG_20261216_' + 'holiday_'.repeat(12) + 'final2.jpg';
    await setLayer(app, 'Two', { name });
    await cloud(app, 'ok', 503);
    await pick(app, 'One', name);
    await ok(await open(app, 'removeBg', 'Remove Background'));
    const text = dialog(app, 'Remove Background').locator('.dlg-text');
    await expect(text).toContainText(name);
    expect(await text.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('Cancel applies nothing, as before, though a layer was ready', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'ok', 'wait');
    await pick(app, 'One', 'Two', 'Three');
    const before = await steps(app);
    await ok(await open(app, 'enhanceQuality', 'Enhance Quality'));
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
    await app.evaluate(() => (window as unknown as { cloud: Cloud }).cloud.go());
    await expect(toasts(app, 'Canceled')).toBeVisible();
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await steps(app)).toEqual(before);
    expect((await look(app, 'One')).color).toEqual([...COLORS.One, 255]);
    expect((await requests(app)).length).toBe(2);
  });

  test('a local model that fails on one layer keeps the others too, and the rest can be tried with another engine', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await app.evaluate(() => { window.__photopane.stubModels({ failRuns: [2] }); });
    await cloud(app);
    await pick(app, 'One', 'Two', 'Three');
    await ok(await open(app, 'removeBg', 'Remove Background', { label: 'IS-Net' }));
    await dialog(app, 'Model download').locator('.btn.primary').click();
    const again = dialog(app, 'Remove Background');
    await expect(again).toContainText('Done: 2 of 3. Failed: Two.');
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Three')).mask]).toEqual([true, false, true]);
    await again.locator('select').selectOption(STABILITY);
    await expect(again).toContainText('Cost: 5 credits');
    await ok(again);
    await expect.poll(async () => (await look(app, 'Two')).mask).toBe(true);
    await idle(app);
    expect(await sent(app)).toEqual(['Two']);
  });
});
