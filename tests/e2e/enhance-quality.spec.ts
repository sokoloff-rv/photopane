import type { Page } from '@playwright/test';
import { test, expect, dialog, expectColor, clickAt, quartersFile, unb64, decode } from './helpers';

/**
 * Image → Enhance Quality (AI), the local AI models' files and the batch's Enhance quality step, with the models and
 * the cloud services stood in for (TestApi.stubModels; the services' answers come from this file): no runtime is
 * started, no model is downloaded and nothing leaves the page.
 *
 * The stand-in upscaler repeats pixels and moves every colour halfway to mid-grey, so a pixel that went through
 * Enhance Quality is told from one that did not: 224 becomes 176, 32 becomes 80.
 */
const half = (v: number) => Math.round(v / 2 + 63.75);
const RED = [224, 32, 32], ENHANCED_RED = RED.map(half);

type Stats = { downloads: Record<string, number>; loads: string[]; runs: number; workers: number; terminated: number };
const NOTICE = 'The model couldn\'t be saved on this computer: it stays in memory while the app is open. After a restart (or if other models need the memory), it will have to be downloaded again.';
/** The models stood in for; from now on the notices that a model could not be saved are counted as they appear. */
const stub = (page: Page, o: { cacheRefuses?: boolean } = {}) =>
  page.evaluate(([o, notice]) => {
    const w = window as unknown as { aiStats: unknown; notices: number };
    w.aiStats = window.__photopane.stubModels(o as { cacheRefuses?: boolean });
    w.notices = 0;
    new MutationObserver(list => {
      for (const m of list) for (const n of m.addedNodes) if ((n as HTMLElement).classList?.contains('toast') && n.textContent === notice) w.notices++;
    }).observe(document.body, { childList: true, subtree: true });
  }, [o, NOTICE] as const);
/** How many times the user has been told that a model could not be saved (the message itself goes after a while). */
const notices = (page: Page) => page.evaluate(() => (window as unknown as { notices: number }).notices);
const stats = (page: Page) => page.evaluate(() => (window as unknown as { aiStats: Stats }).aiStats);
const history = (page: Page) => page.evaluate(() => window.__photopane.history());
const enabled = (page: Page, id: string) => page.evaluate(id => window.__photopane.commands().find(c => c.id === id)!.enabled, id);
const toasts = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

/** A layer's own pixels, all of them (also those beyond the canvas), with its place. */
const layerPixels = (page: Page, name: string) => page.evaluate(name => {
  const d = window.__photopane.app.doc!, l = d.layers.find(x => x.name === name)!;
  const data = l.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, l.canvas.width, l.canvas.height).data;
  return { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height, data: Array.from(data) };
}, name);
const at = (p: { w: number; data: number[] }, x: number, y: number) => p.data.slice((y * p.w + x) * 4, (y * p.w + x) * 4 + 4);

/** A white 120 × 80 picture with a red layer «Photo» over all of it. */
async function picture(page: Page) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 120, height: 80 });
    await pp.addLayer({ name: 'Photo', fill: 'rgb(224,32,32)' });
  });
}

/** Image → Enhance Quality (AI) chosen in the menu; the window. */
async function openWindow(page: Page) {
  await page.getByRole('button', { name: 'Image', exact: true }).click();
  await page.locator('.menu.open .mi-label', { hasText: /^Enhance Quality \(AI\)$/ }).click();
  const win = dialog(page, 'Enhance Quality (AI)');
  await expect(win).toBeVisible();
  return win;
}
/** OK in the window, the model's download agreed to when it is asked about, and the work waited for. */
async function runLocal(page: Page, win: ReturnType<typeof dialog>, o: { download: boolean }) {
  const steps = (await history(page)).steps.length;
  await win.locator('.btn.primary').click();
  if (o.download) {
    const ask = dialog(page, 'Model download');
    await expect(ask).toContainText('Real-ESRGAN');
    await ask.getByRole('button', { name: 'Download', exact: true }).click();
  }
  await expect.poll(async () => (await history(page)).steps.length).toBe(steps + 1);
  await expect(page.locator('.busy')).toHaveCount(0);
}

test.describe('Enhance Quality (AI)', () => {
  test('from the menu: the result is in the same layer, the picture keeps its size and layers, one History step, Undo is exact', async ({ app }) => {
    await picture(app);
    await stub(app);
    const before = { doc: await app.evaluate(() => window.__photopane.document()), layers: await app.evaluate(() => window.__photopane.layers()), h: await history(app), px: await layerPixels(app, 'Photo') };

    const win = await openWindow(app);
    // what it does, the same engines as Upscale, and no choice of scale
    await expect(win).toContainText('the layer is upscaled with the chosen engine and scaled back. The image size doesn\'t change.');
    await expect(win.locator('select option')).toHaveText(['Real-ESRGAN', 'RealPLKSR', 'Topaz Labs (external API)', 'Stability AI (external API)']);
    await expect(win.locator('select')).toHaveCount(1);
    await expect(win).toContainText('Runs offline after a one-time');
    await runLocal(app, win, { download: true });
    await expect(toasts(app, 'Done')).toBeVisible();

    const doc = await app.evaluate(() => window.__photopane.document());
    expect([doc.width, doc.height, doc.layerCount]).toEqual([before.doc.width, before.doc.height, before.doc.layerCount]);
    const layers = await app.evaluate(() => window.__photopane.layers());
    expect(layers.map(l => [l.id, l.name, l.x, l.y, l.width, l.height])).toEqual(before.layers.map(l => [l.id, l.name, l.x, l.y, l.width, l.height]));
    const h = await history(app);
    expect(h.steps).toEqual([...before.h.steps, 'cmd.enhanceQuality']);
    // the layer's pixels went through the upscaler; the background under it did not
    const after = await layerPixels(app, 'Photo');
    for (const [x, y] of [[0, 0], [60, 40], [119, 79]]) expectColor(at(after, x, y), [...ENHANCED_RED, 255], 3, `the layer at ${x},${y}`);
    expect(await app.evaluate(() => window.__photopane.pixel(5, 5, { layer: window.__photopane.layers()[0].id }))).toEqual([255, 255, 255, 255]);
    // the step is named in the History panel as the command is in the menu
    await expect(app.locator('.hist-row.on', { hasText: 'Enhance Quality (AI)' })).toBeVisible();

    await app.evaluate(() => window.__photopane.undo());
    expect((await layerPixels(app, 'Photo')).data).toEqual(before.px.data);
    await app.evaluate(() => window.__photopane.redo());
    expect((await layerPixels(app, 'Photo')).data).toEqual(after.data);

    // the model was downloaded once and is in the cache storage, whole; the second time nothing is asked or downloaded
    const cached = await app.evaluate(async () => {
      const pp = window.__photopane, m = pp.internals.models;
      const hit = await (await caches.open(m.MODEL_CACHE)).match(m.LOCAL_MODELS.esrgan.url);
      return { length: hit?.headers.get('content-length'), bytes: (await hit?.arrayBuffer())?.byteLength, size: m.LOCAL_MODELS.esrgan.bytes };
    });
    expect([cached.length, cached.bytes]).toEqual([String(cached.size), cached.size]);
    const again = await openWindow(app);
    await expect(again).toContainText('Runs offline (model already downloaded).');
    await runLocal(app, again, { download: false });
    expect((await stats(app)).downloads).toEqual({ esrgan: 1 });
    expect((await history(app)).steps.slice(-2)).toEqual(['cmd.enhanceQuality', 'cmd.enhanceQuality']);
  });

  test('with a selection only the selected area changes; the rest of the layer stays exactly as it was', async ({ app }) => {
    await picture(app);
    await stub(app);
    const before = await layerPixels(app, 'Photo');
    await app.evaluate(() => window.__photopane.select({ rect: [30, 20, 50, 40] }));
    const win = await openWindow(app);
    await expect(win).toContainText('Only the selected area will change.');
    await runLocal(app, win, { download: true });
    const after = await layerPixels(app, 'Photo');
    for (let y = 0; y < 80; y++) for (let x = 0; x < 120; x++) {
      const inside = x >= 30 && x < 80 && y >= 20 && y < 60, p = at(after, x, y);
      if (inside) { if (Math.abs(p[0] - ENHANCED_RED[0]) > 3 || Math.abs(p[1] - ENHANCED_RED[1]) > 3 || p[3] !== 255) throw new Error(`inside the selection at ${x},${y}: ${p}`); }
      else if (p.join() !== at(before, x, y).join()) throw new Error(`outside the selection at ${x},${y}: ${p}`);
    }
    // the selection itself stays
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 30, y: 20, w: 50, h: 40 });
  });

  test('a layer smaller than the canvas and partly beyond it keeps its place, size and transparency; no dark edges', async ({ app }) => {
    // 60 × 50 at (-20, 50) on a 120 × 80 canvas: it hangs out on the left and at the bottom. A solid block with a half
    // transparent band, a hole in it and a corner cut away, and transparent margins
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80 });
      const w = 60, h = 50, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const out = x < 8 || x >= 52 || y < 6 || y >= 44, hole = x >= 12 && x < 20 && y >= 12 && y < 20, corner = x >= 40 && y >= 30;
        const a = out || hole || corner ? 0 : x >= 28 && x < 36 ? 128 : 255;
        if (a) px.set([224, 32, 32, a], (y * w + x) * 4);
      }
      await pp.addLayer({ name: 'Sticker', x: -20, y: 50, width: w, height: h, pixels: px });
      // the mask and the lock are not what is enhanced: they stay
      const l = pp.app.doc!.active!;
      l.addMask(120, 80, 255);
      l.lockAlpha = true;
      pp.app.doc!.editMask = false;
      pp.app.commit('h.layerProps');
    });
    await stub(app);
    const before = await layerPixels(app, 'Sticker');
    const mask = await app.evaluate(() => window.__photopane.maskValues());
    await runLocal(app, await openWindow(app), { download: true });
    const after = await layerPixels(app, 'Sticker');
    expect([after.x, after.y, after.w, after.h]).toEqual([-20, 50, 60, 50]);
    for (let y = 0; y < 50; y++) for (let x = 0; x < 60; x++) {
      const a = at(before, x, y)[3], p = at(after, x, y);
      if (p[3] !== a) throw new Error(`alpha at ${x},${y}: ${p[3]} instead of ${a}`);
      if (!a) { if (p.join() !== '0,0,0,0') throw new Error(`transparent at ${x},${y}: ${p}`); continue; }
      // every pixel of the block, its very edge too, has the enhanced colour: nothing darker blended in from the
      // transparent part around it (half transparent pixels keep their colour less exactly)
      const tol = a === 255 ? 3 : 6;
      if (Math.abs(p[0] - ENHANCED_RED[0]) > tol || Math.abs(p[1] - ENHANCED_RED[1]) > tol || Math.abs(p[2] - ENHANCED_RED[2]) > tol) throw new Error(`colour at ${x},${y} (alpha ${a}): ${p}`);
    }
    expect(await app.evaluate(() => window.__photopane.maskValues())).toEqual(mask);
    expect((await app.evaluate(() => window.__photopane.layer())).lockAlpha).toBe(true);
    await app.evaluate(() => window.__photopane.undo());
    expect((await layerPixels(app, 'Sticker')).data).toEqual(before.data);
  });

  test('faint pixels keep their colour: a haze on a layer of its own is not greyed, a glow around a solid dot does not take the dot\'s colour', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80 });
      const fill = (at: (x: number, y: number) => number[]) => {
        const px = new Uint8ClampedArray(120 * 80 * 4);
        for (let y = 0; y < 80; y++) for (let x = 0; x < 120; x++) px.set(at(x, y), (y * 120 + x) * 4);
        return px;
      };
      // rgba(255, 0, 0, 0.08) everywhere; and rgba(255, 120, 0, 0.08) everywhere with a white 12 px dot in the middle
      await pp.addLayer({ name: 'Haze', pixels: fill(() => [255, 0, 0, 20]) });
      await pp.addLayer({ name: 'Glow', pixels: fill((x, y) => (x >= 54 && x < 66 && y >= 34 && y < 46 ? [255, 255, 255, 255] : [255, 120, 0, 20])) });
    });
    await stub(app);
    const glow = await layerPixels(app, 'Glow');
    await runLocal(app, await openWindow(app), { download: true });
    const after = await layerPixels(app, 'Glow');
    for (let y = 0; y < 80; y++) for (let x = 0; x < 120; x++) {
      const dot = x >= 54 && x < 66 && y >= 34 && y < 46, p = at(after, x, y);
      // the dot went through the upscaler (white halfway to grey); the glow, next to it and far from it, is as it was
      if (dot) { if (Math.abs(p[0] - half(255)) > 3 || Math.abs(p[1] - half(255)) > 3 || Math.abs(p[2] - half(255)) > 3 || p[3] !== 255) throw new Error(`the dot at ${x},${y}: ${p}`); }
      else if (p.join() !== at(glow, x, y).join()) throw new Error(`the glow at ${x},${y}: ${p} instead of ${at(glow, x, y)}`);
    }

    await app.evaluate(() => window.__photopane.setActiveLayer(window.__photopane.layers().find(l => l.name === 'Haze')!.id));
    await runLocal(app, await openWindow(app), { download: false });
    const haze = await layerPixels(app, 'Haze');
    for (let y = 0; y < 80; y++) for (let x = 0; x < 120; x++) {
      const p = at(haze, x, y);
      // still as faint, and still red: enhanced from its own colour (255 → 191, 0 → 64, as exactly as 8 % opacity
      // keeps a colour), not replaced by a grey
      if (p[3] !== 20 || Math.abs(p[0] - half(255)) > 14 || Math.abs(p[1] - half(0)) > 14 || Math.abs(p[2] - half(0)) > 14) throw new Error(`the haze at ${x},${y}: ${p}`);
    }
  });

  test('available for several layers (enhances each selected raster layer in one step), unavailable for a group; on a mask it says why; a type layer asks to be rasterized first', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100 });
      await pp.addLayer({ name: 'A', fill: 'rgb(224,32,32)' });
      await pp.addLayer({ name: 'B', width: 40, fill: 'rgb(40,180,40)' });
    });
    await stub(app);
    expect(await enabled(app, 'enhanceQuality')).toBe(true);
    // several layers selected: available in the menu and enhances both selected layers in one History step
    await app.evaluate(() => { const pp = window.__photopane, d = pp.app.doc!; pp.app.layersPanel.setSelected(d, d.layers.filter(l => l.name === 'A' || l.name === 'B')); pp.app.update('all'); });
    expect(await enabled(app, 'enhanceQuality')).toBe(true);
    await app.getByRole('button', { name: 'Image', exact: true }).click();
    await expect(app.locator('.menu.open .menu-item', { hasText: 'Enhance Quality (AI)' })).not.toHaveClass(/disabled/);
    await app.keyboard.press('Escape');
    const beforeA = await layerPixels(app, 'A'), beforeB = await layerPixels(app, 'B');
    const win = await openWindow(app);
    await runLocal(app, win, { download: true });
    expectColor(at(await layerPixels(app, 'A'), 10, 10), [...ENHANCED_RED, 255], 3, 'A enhanced');
    expect(at(await layerPixels(app, 'B'), 10, 10)).not.toEqual([40, 180, 40, 255]);
    // unselected background stays untouched
    expect(await app.evaluate(() => window.__photopane.pixel(5, 5, { layer: window.__photopane.layers()[0].id }))).toEqual([255, 255, 255, 255]);
    // one Undo restores both layers
    await app.evaluate(() => window.__photopane.undo());
    expect((await layerPixels(app, 'A')).data).toEqual(beforeA.data);
    expect((await layerPixels(app, 'B')).data).toEqual(beforeB.data);
    // a group
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setActiveLayer(pp.layers().find(l => l.name === 'B')!.id); await pp.run('newGroup'); });
    expect((await app.evaluate(() => window.__photopane.layer())).kind).toBe('group');
    expect(await enabled(app, 'enhanceQuality')).toBe(false);
    // the layer's mask chosen: nothing to enhance in its greys
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'A')!.id);
      await pp.run('maskReveal');
    });
    expect((await app.evaluate(() => window.__photopane.document())).editMask).toBe(true);
    await app.evaluate(() => window.__photopane.run('enhanceQuality'));
    await expect(toasts(app, 'Enhance Quality (AI) changes colors, but a mask has only shades of gray')).toBeVisible();
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    // a layer with nothing on it
    await app.evaluate(async () => { const pp = window.__photopane; await pp.addLayer({ name: 'Empty' }); await pp.run('enhanceQuality'); });
    await expect(toasts(app, 'This layer has no pixels to enhance')).toBeVisible();
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);

    // a type layer: the question the brush asks; agreed to, the layer is rasterized and the window opens
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 40 }));
    await clickAt(app, 30, 60);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.insertText('Noise');
    await app.keyboard.press('Escape');
    expect((await app.evaluate(() => window.__photopane.layer())).kind).toBe('text');
    await app.evaluate(() => window.__photopane.run('enhanceQuality'));
    const ask = dialog(app, 'PhotoPane');
    await expect(ask).toContainText('rasterized');
    await ask.locator('.btn.primary').click();
    await expect(dialog(app, 'Enhance Quality (AI)')).toBeVisible();
    expect((await app.evaluate(() => window.__photopane.layer())).kind).toBe('raster');
    expect((await history(app)).steps.at(-1)).toBe('cmd.rasterize');
    // only the earlier two-layer run ran the model; rasterizing the type layer has not started a new run
    expect((await stats(app)).runs).toBe(2);
  });

  test('a cloud service: its price and the balance are said first, the layer is sent once, and the result is put into the layer', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80 });
      // 64 × 48 with a transparent corner, at (20, 10)
      const w = 64, h = 48, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x >= 16 || y >= 16) px.set([224, 32, 32, 255], (y * w + x) * 4);
      await pp.addLayer({ name: 'Photo', x: 20, y: 10, width: w, height: h, pixels: px });
      (pp.app.settings as { ai?: Record<string, unknown> }).ai = { stabilityKey: 'sk-test-key' };
    });
    await stub(app);
    // Stability AI stood in for: 100 credits on the account; the upscaler answers with a green picture 4× the size sent
    const answer = unb64(await app.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 256; c.height = 192;
      const g = c.getContext('2d')!;
      g.fillStyle = 'rgb(20,180,90)'; g.fillRect(0, 0, 256, 192);
      const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
      return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
    }));
    let credits = 100;
    const sent: { url: string; size: number }[] = [];
    await app.route('https://api.stability.ai/**', async route => {
      const url = route.request().url();
      if (url.endsWith('/v1/user/balance')) return route.fulfill({ json: { credits }, headers: { 'access-control-allow-origin': '*' } });
      sent.push({ url, size: route.request().postDataBuffer()?.length ?? 0 });
      credits -= 2;
      return route.fulfill({ body: Buffer.from(answer), contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } });
    });
    await app.route('https://api.stability.ai/**', route => (route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
      : route.fallback()));

    const before = await layerPixels(app, 'Photo');
    const win = await openWindow(app);
    await win.locator('select').selectOption({ label: 'Stability AI (external API)' });
    await expect(win).toContainText('This layer (with a selection, only its selected part) will be sent to Stability AI and use credits from your account.');
    await expect(win).toContainText('Cost: 2 credits · 100 credits remaining');
    expect(sent).toEqual([]);
    await win.locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.at(-1)).toBe('cmd.enhanceQuality');
    await expect(toasts(app, /Stability AI: spent 2 credits, 98 credits remaining/)).toBeVisible();
    expect(sent.length).toBe(1);
    expect(sent[0].url).toContain('/v2beta/stable-image/upscale/fast');
    expect(sent[0].size).toBeGreaterThan(100);

    const after = await layerPixels(app, 'Photo');
    expect([after.x, after.y, after.w, after.h]).toEqual([20, 10, 64, 48]);
    for (const [x, y] of [[40, 5], [5, 30], [63, 47], [16, 16]]) expectColor(at(after, x, y), [20, 180, 90, 255], 3, `the layer at ${x},${y}`);
    // the corner that was transparent stays transparent
    for (const [x, y] of [[0, 0], [15, 15], [8, 3]]) expect(at(after, x, y)).toEqual([0, 0, 0, 0]);
    // the engine is remembered for this command, apart from Upscale's
    expect(await app.evaluate(() => { const ai = (window.__photopane.app.settings as { ai: Record<string, unknown> }).ai; return [ai.enhanceEngine, ai.upscaleEngine]; })).toEqual(['stability', undefined]);
    expect((await stats(app)).workers).toBe(0);
    await app.evaluate(() => window.__photopane.undo());
    expect((await layerPixels(app, 'Photo')).data).toEqual(before.data);
  });

  test('a cloud service with an irregular selection is sent nothing of the picture outside the selection', async ({ app }) => {
    // a red layer with blue squares just outside an ellipse: in the corner of the box around it and in the margin
    // around that box (both within what the upscaler is given)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80 });
      const w = 120, h = 80, px = new Uint8ClampedArray(w * h * 4);
      const blue = (x: number, y: number) => (x >= 30 && x < 34 && y >= 20 && y < 24) || (x >= 18 && x < 28 && y >= 8 && y < 18) || (x >= 82 && x < 92 && y >= 62 && y < 72);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set(blue(x, y) ? [20, 40, 230, 255] : [224, 32, 32, 255], (y * w + x) * 4);
      await pp.addLayer({ name: 'Photo', width: w, height: h, pixels: px });
      (pp.app.settings as { ai?: Record<string, unknown> }).ai = { stabilityKey: 'sk-test-key' };
      await pp.select({ ellipse: [30, 20, 50, 40] });
    });
    await stub(app);
    // the box around the ellipse with a margin of 16 px: 82 × 72 is sent; the answer, 4× that, is green
    const answer = unb64(await app.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 328; c.height = 288;
      const g = c.getContext('2d')!;
      g.fillStyle = 'rgb(20,180,90)'; g.fillRect(0, 0, 328, 288);
      const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
      return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
    }));
    let requests = 0;
    await app.route('https://api.stability.ai/**', async route => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (r.url().endsWith('/v1/user/balance')) return route.fulfill({ json: { credits: 100 }, headers: { 'access-control-allow-origin': '*' } });
      requests++;
      return route.fulfill({ body: Buffer.from(answer), contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } });
    });
    // the picture in the request, taken from the form as the page sends it (WebKit does not give a form's files to
    // the route)
    await app.evaluate(() => {
      const w = window as unknown as { uploads: Blob[] }, real = window.fetch.bind(window);
      w.uploads = [];
      window.fetch = (input, init) => {
        const image = init?.body instanceof FormData ? init.body.get('image') : null;
        if (image instanceof Blob) w.uploads.push(image);
        return real(input, init);
      };
    });
    const before = await layerPixels(app, 'Photo');
    const win = await openWindow(app);
    await win.locator('select').selectOption({ label: 'Stability AI (external API)' });
    await expect(win).toContainText('only its selected part');
    await win.locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.at(-1)).toBe('cmd.enhanceQuality');
    expect(requests).toBe(1);
    const shown = await app.evaluate(async () => {
      const uploads = (window as unknown as { uploads: Blob[] }).uploads;
      if (uploads.length !== 1) throw new Error(`${uploads.length} pictures sent`);
      const bmp = await createImageBitmap(uploads[0]);
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(bmp, 0, 0);
      return { w: c.width, h: c.height, data: Array.from(g.getImageData(0, 0, c.width, c.height).data) };
    });
    expect([shown.w, shown.h]).toEqual([82, 72]);
    // nothing blue in it: no pixel outside the selection is sent as it is
    for (let p = 0; p < shown.w * shown.h; p++) {
      const [r, g, b] = shown.data.slice(p * 4, p * 4 + 3);
      if (b > 80) throw new Error(`a blue pixel sent at ${p % shown.w},${Math.floor(p / shown.w)}: ${r},${g},${b}`);
    }
    // what is selected is sent as it is, and takes the result; the blue squares stay
    expectColor(at(shown, 41, 36), [224, 32, 32, 255], 2, 'the middle of the ellipse as sent');
    const after = await layerPixels(app, 'Photo');
    expectColor(at(after, 55, 40), [20, 180, 90, 255], 3, 'the middle of the ellipse');
    for (const [x, y] of [[31, 21], [20, 10], [90, 70], [5, 5]]) expect(at(after, x, y)).toEqual(at(before, x, y));
  });

  test('a cloud service with a feathered selection: every pixel selected at all takes the result as much as it is selected, its faintest edge too', async ({ app }) => {
    // a red layer; the selection fades in from left to right: nothing up to x = 20, then 4, 8, … 252 a pixel, then all
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80 });
      await pp.addLayer({ name: 'Photo', fill: 'rgb(224,32,32)' });
      (pp.app.settings as { ai?: Record<string, unknown> }).ai = { stabilityKey: 'sk-test-key' };
      const a = new Uint8Array(120 * 80);
      for (let y = 0; y < 80; y++) for (let x = 0; x < 120; x++) a[y * 120 + x] = x <= 20 ? 0 : x < 84 ? (x - 20) * 4 : 255;
      pp.app.doc!.selection = pp.internals.Selection.fromAlphaArray(a, 120, 80);
      pp.app.update('overlay');
    });
    await stub(app);
    // the box around what is selected (x 21…119) with the margin: 115 × 80 is sent; the answer, 4× that, is green
    const answer = unb64(await app.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 460; c.height = 320;
      const g = c.getContext('2d')!;
      g.fillStyle = 'rgb(20,180,90)'; g.fillRect(0, 0, 460, 320);
      const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
      return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
    }));
    await app.route('https://api.stability.ai/**', async route => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (r.url().endsWith('/v1/user/balance')) return route.fulfill({ json: { credits: 100 }, headers: { 'access-control-allow-origin': '*' } });
      return route.fulfill({ body: Buffer.from(answer), contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } });
    });
    const before = await layerPixels(app, 'Photo');
    const win = await openWindow(app);
    await win.locator('select').selectOption({ label: 'Stability AI (external API)' });
    await win.locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.at(-1)).toBe('cmd.enhanceQuality');
    const after = await layerPixels(app, 'Photo');
    for (let y = 0; y < 80; y += 7) for (let x = 0; x < 120; x++) {
      const k = x <= 20 ? 0 : x < 84 ? (x - 20) * 4 : 255, f = k / 255;
      if (!k) { expect(at(after, x, y), `outside the selection at ${x},${y}`).toEqual(at(before, x, y)); continue; }
      expectColor(at(after, x, y), [224 + (20 - 224) * f, 32 + (180 - 32) * f, 32 + (90 - 32) * f, 255].map(Math.round), 2, `selected ${k} at ${x},${y}`);
    }
  });

  test('a cloud service with a selection the service can take: the margin around it is made narrower, not the selection refused', async ({ app }) => {
    // Stability AI takes 1536 px a side at most: a selection 1530 px wide on a wider layer fits, 16 px of margin on
    // each side would not; one 1540 px wide does not fit at all (and is refused as before, with its margin)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1600, height: 120 });
      await pp.addLayer({ name: 'Photo', fill: 'rgb(224,32,32)' });
      (pp.app.settings as { ai?: Record<string, unknown> }).ai = { stabilityKey: 'sk-test-key' };
      await pp.select({ rect: [30, 10, 1540, 100] });
    });
    await stub(app);
    // (a margin of 3 px: 1536 × 106 is sent, the answer 4× that)
    const answer = unb64(await app.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 6144; c.height = 424;
      const g = c.getContext('2d')!;
      g.fillStyle = 'rgb(20,180,90)'; g.fillRect(0, 0, 6144, 424);
      const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
      return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
    }));
    let requests = 0;
    await app.route('https://api.stability.ai/**', async route => {
      const r = route.request();
      if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
      if (r.url().endsWith('/v1/user/balance')) return route.fulfill({ json: { credits: 100 }, headers: { 'access-control-allow-origin': '*' } });
      requests++;
      return route.fulfill({ body: Buffer.from(answer), contentType: 'image/png', headers: { 'access-control-allow-origin': '*' } });
    });
    await app.evaluate(() => {
      const w = window as unknown as { uploads: Blob[] }, real = window.fetch.bind(window);
      w.uploads = [];
      window.fetch = (input, init) => {
        const image = init?.body instanceof FormData ? init.body.get('image') : null;
        if (image instanceof Blob) w.uploads.push(image);
        return real(input, init);
      };
    });
    const tooBig = 'Stability AI accepts images up to 1536 px per side and 1 MP, and this image is 1572 × 120.';
    let win = await openWindow(app);
    await win.locator('select').selectOption({ label: 'Stability AI (external API)' });
    await expect(win).toContainText(tooBig);
    await expect(win.locator('.btn.primary')).toBeDisabled();
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();

    await app.evaluate(() => window.__photopane.select({ rect: [30, 10, 1530, 100] }));
    const before = await layerPixels(app, 'Photo');
    win = await openWindow(app);
    await win.locator('select').selectOption({ label: 'Stability AI (external API)' });
    await expect(win).toContainText('Cost: 2 credits · 100 credits remaining');
    await expect(win.locator('.warn-text')).toHaveText(['', '']);
    await win.locator('.btn.primary').click();
    await expect.poll(async () => (await history(app)).steps.at(-1)).toBe('cmd.enhanceQuality');
    expect(requests).toBe(1);
    expect(await app.evaluate(async () => {
      const uploads = (window as unknown as { uploads: Blob[] }).uploads, bmp = await createImageBitmap(uploads[0]);
      return [uploads.length, bmp.width, bmp.height];
    })).toEqual([1, 1536, 106]);
    const after = await layerPixels(app, 'Photo');
    for (const [x, y] of [[30, 10], [800, 60], [1559, 109]]) expectColor(at(after, x, y), [20, 180, 90, 255], 3, `the selection at ${x},${y}`);
    for (const [x, y] of [[29, 60], [1560, 60], [800, 9], [800, 110]]) expect(at(after, x, y)).toEqual(at(before, x, y));
  });

  test('Topaz with a layer too large for it: the window says so without preparing the picture to send, and OK sends nothing', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 100 });
      // 8200 × 10, transparent, with marks at both ends: twice as wide it would be past the services' 16,384 px
      const w = 8200, h = 10, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) { px.set([224, 32, 32, 255], y * w * 4); px.set([224, 32, 32, 255], (y * w + w - 1) * 4); }
      await pp.addLayer({ name: 'Wide', width: w, height: h, pixels: px });
      (pp.app.settings as { ai?: Record<string, unknown> }).ai = { topazKey: 'tz-test-key' };
      // the pictures made ready to send are counted: each is a new ImageData of the layer's whole size (see modelInput)
      const win = window as unknown as { prepared: number }, Real = window.ImageData;
      win.prepared = 0;
      window.ImageData = class extends Real {
        constructor(a: any, b: any, c?: any) { super(a, b, c); if (this.width * this.height >= w * h) win.prepared++; }
      } as typeof ImageData;
    });
    let requests = 0;
    await app.route('https://api.topazlabs.com/**', route => { requests++; return route.abort(); });
    const prepared = () => app.evaluate(() => (window as unknown as { prepared: number }).prepared);
    const win = await openWindow(app);
    await win.locator('select').selectOption({ label: 'Topaz Labs (external API)' });
    await expect(win.locator('.warn-text').first()).toHaveText('The image is too large for this engine: upscaled 2x, it must stay within 16,384 px per side and 120 MP. The local models have no such limit.');
    await expect(win.locator('.btn.primary')).toBeDisabled();
    expect(await prepared()).toBe(0);
    // (Enter reaches OK while it is off: it says why, and still prepares nothing)
    await app.keyboard.press('Enter');
    await expect(toasts(app, 'The image is too large for this engine')).toBeVisible();
    await expect(win).toBeVisible();
    expect(await prepared()).toBe(0);
    expect(requests).toBe(0);
  });

  test('Upscale (AI) still enlarges the picture through the window the two commands share', async ({ app }) => {
    await picture(app);
    await stub(app);
    await app.evaluate(() => window.__photopane.run('upscale'));
    const win = dialog(app, 'Upscale (AI)');
    await expect(win).toContainText('120 × 80 → 240 × 160 px');
    await expect(win.locator('select')).toHaveCount(2);
    await win.locator('.btn.primary').click();
    await dialog(app, 'Model download').getByRole('button', { name: 'Download', exact: true }).click();
    await expect.poll(async () => (await history(app)).steps.at(-1)).toBe('cmd.upscale');
    const doc = await app.evaluate(() => window.__photopane.document());
    expect([doc.width, doc.height]).toEqual([240, 160]);
    expectColor(await app.evaluate(() => window.__photopane.pixel(100, 100)), [...ENHANCED_RED, 255], 3);
  });
});

test.describe('a model the browser will not keep', () => {
  test('is said once; the model stays in memory, is not downloaded again, and the settings show it as it is', async ({ app }) => {
    await picture(app);
    await stub(app, { cacheRefuses: true });
    await runLocal(app, await openWindow(app), { download: true });
    await expect(toasts(app, NOTICE)).toHaveCount(1);
    expect(await notices(app)).toBe(1);
    // again: no question about a download, no download, no second notice
    const again = await openWindow(app);
    await expect(again).toContainText('Runs offline (model already downloaded).');
    await runLocal(app, again, { download: false });
    expect((await stats(app)).downloads).toEqual({ esrgan: 1 });
    // another model the browser refuses too: downloaded, and nothing said a second time
    await app.evaluate(async () => { const m = window.__photopane.internals.models; m.allowDownload('isnet'); await m.downloadModel('isnet'); });
    expect((await stats(app)).downloads).toEqual({ esrgan: 1, isnet: 1 });
    expect(await notices(app)).toBe(1);

    // Edit → Settings: not "cached", not offered for download either; it can be let go
    await app.evaluate(() => window.__photopane.run('settings'));
    const row = app.locator('.ai-model-row[data-model="esrgan"]');
    await expect(row).toContainText('In memory');
    await expect(row).not.toHaveClass(/cached/);
    await expect(row.locator('.ai-model-ok')).toHaveCount(0);
    await expect(app.locator('.ai-cache-foot')).not.toContainText('cached');
    await expect(app.locator('.ai-model-row[data-model="lama"]')).not.toContainText('In memory');
    await row.locator('button').click();
    await expect(row).not.toContainText('In memory');
    expect(await app.evaluate(() => window.__photopane.internals.models.heldModels().map(m => m.id))).toEqual(['isnet']);
    // (the worker went with its model)
    const s = await stats(app);
    expect(s.workers - s.terminated).toBe(0);
  });
});

test.describe('batch processing: Enhance quality', () => {
  /** A folder of pictures kept in the page, in place of the system's folder window; what the batch writes is kept there too. */
  async function folder(page: Page, files: Record<string, string>) {
    await page.evaluate(files => {
      const pp = window.__photopane, written: Record<string, string> = {};
      (window as unknown as { batchWritten: Record<string, string> }).batchWritten = written;
      const file = (name: string, out: boolean) => ({
        kind: 'file', name,
        async getFile() { return new File([pp.bytes(out ? written[name] : files[name]) as BlobPart], name); },
        async createWritable() {
          let data: Uint8Array;
          return { async write(d: Uint8Array) { data = d; }, async close() { written[name] = pp.base64(data); } };
        },
      });
      const dir = {
        name: 'Photos',
        async *entries() { for (const name of Object.keys(files)) yield [name, file(name, false)]; },
        async getDirectoryHandle() {
          return {
            async getFileHandle(name: string, o?: { create: boolean }) {
              if (!o?.create && !(name in written)) throw new DOMException(name, 'NotFoundError');
              return file(name, true);
            },
          };
        },
      };
      Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => dir });
    }, files);
  }
  const written = (page: Page) => page.evaluate(() => (window as unknown as { batchWritten: Record<string, string> }).batchWritten);

  test('enhances every picture at its own size; with background removal and no cache, each model is downloaded once for the whole batch', async ({ app }) => {
    await stub(app, { cacheRefuses: true });
    await folder(app, { 'a.png': await quartersFile(app, 64, 48), 'b.png': await quartersFile(app, 48, 64), 'c.png': await quartersFile(app, 80, 40) });
    await app.evaluate(() => window.__photopane.run('batch'));
    const batch = dialog(app, 'Batch Processing');
    await batch.getByRole('button', { name: 'Choose folder' }).click();
    await expect(batch.getByText('Folder "Photos": 3 images')).toBeVisible();

    // Enhance quality or Upscale, one of the two: turning one on turns the other off
    const box = (label: string) => batch.locator('.batch-row', { hasText: label }).locator('input[type=checkbox]');
    const row = (label: string) => batch.locator('.batch-row', { hasText: label });
    await row('Upscale').locator('.check').click();
    await expect(box('Upscale')).toBeChecked();
    await row('Enhance quality').locator('.check').click();
    await expect(box('Enhance quality')).toBeChecked();
    await expect(box('Upscale')).not.toBeChecked();
    await expect(row('Enhance quality').locator('select option')).toHaveText(['Real-ESRGAN', 'RealPLKSR', 'Topaz Labs (external API)', 'Stability AI (external API)']);
    await row('Upscale').locator('.check').click();
    await expect(box('Enhance quality')).not.toBeChecked();
    await row('Enhance quality').locator('.check').click();
    await row('Remove background').locator('.check').click();
    await row('Remove background').locator('select').selectOption({ label: 'IS-Net' });
    await row('Reduce by the long side').locator('.check').click();
    await expect(box('Reduce by the long side')).not.toBeChecked();

    await batch.getByRole('button', { name: 'Process', exact: true }).click();
    const ask = dialog(app, 'Model download');
    // (both models in one question; their names are written with hyphens that do not break)
    await expect(ask).toContainText(/Real.ESRGAN \(\d+ MB\), IS.Net \(\d+ MB\)/);
    await ask.getByRole('button', { name: 'Download', exact: true }).click();
    await expect(toasts(app, 'Done — 3 images processed')).toBeVisible({ timeout: 30_000 });

    // each model downloaded once, though the browser kept neither and the batch went from one to the other for every
    // picture; said once
    const s = await stats(app);
    expect(s.downloads).toEqual({ esrgan: 1, isnet: 1 });
    expect(s.loads).toEqual(['esrgan', 'isnet', 'esrgan', 'isnet', 'esrgan', 'isnet']);
    expect(await notices(app)).toBe(1);

    const out = await written(app);
    expect(Object.keys(out).sort()).toEqual(['a.png', 'b.png', 'c.png']);
    const a = await decode(app, unb64(out['a.png']), [[8, 8], [8, 40], [56, 8]]);
    expect([a.width, a.height]).toEqual([64, 48]);
    // the left half is the "subject": enhanced, opaque; the right half was removed
    expectColor(a.colors[0], [half(224), half(32), half(32), 255], 4, 'the red quarter');
    expectColor(a.colors[1], [half(32), half(64), half(224), 255], 4, 'the blue quarter');
    expect(a.colors[2][3]).toBe(0);
    const b = await decode(app, unb64(out['b.png']));
    const c = await decode(app, unb64(out['c.png']));
    expect([b.width, b.height, c.width, c.height]).toEqual([48, 64, 80, 40]);
    // the choice is remembered
    expect(await app.evaluate(() => { const b = window.__photopane.app.settings.batch as Record<string, unknown>; return [b.enhance, b.enhanceEngine, b.upscale]; })).toEqual([true, 'local', false]);
  });
});
