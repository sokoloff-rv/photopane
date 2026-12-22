import { test, expect, expectColor, clickAt, drag, pixel } from './helpers';
import type { Page } from '@playwright/test';

// Free Transform shows a layer with its mask while the box is changed, as Enter leaves it. (The masks were turned off
// for the preview: the whole layer showed in the box, and a cut-out object could not be put in its place.)

type Box = [x: number, y: number, w: number, h: number];
const BLUE = [33, 128, 214, 255], EMPTY = [0, 0, 0, 0];

const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const mode = (app: Page, m: 'perspective' | 'distort') => app.locator(`.optionsbar button[data-mode="${m}"]`).click();

/** A 600 × 400 picture with nothing below its layers; Snap off, the Move tool. */
async function picture(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 600, height: 400, background: null });
    await pp.setTool('move');
    await pp.run('snap');
  });
}

/** A solid layer over all of the picture (or `box`), with a mask made of a selection: it reveals (or hides) `hole`. */
const layer = (app: Page, o: { name?: string; fill?: string; box?: Box; hole?: Box; hide?: boolean; soft?: boolean } = {}) => app.evaluate(async o => {
  const pp = window.__photopane, [x, y, width, height] = o.box ?? [0, 0, 600, 400];
  const l = await pp.addLayer({ name: o.name ?? 'Photo', x, y, width, height, fill: o.fill ?? '#2180d6' });
  if (o.hole) {
    await pp.select(o.soft ? { ellipse: o.hole } : { rect: o.hole });
    await pp.run(o.hide ? 'maskHideSel' : 'maskFromSel');
    await pp.select(null);
    // (the layer's own thumbnail chosen)
    pp.app.doc!.editMask = false;
    pp.app.update('all');
    await pp.settle();
  }
  return l.id;
}, o);

const start = async (app: Page) => {
  await app.keyboard.press('Control+t');
  await expect.poll(() => toolId(app)).toBe('transform');
  await settle(app);
};
const enter = async (app: Page) => {
  await app.keyboard.press('Enter');
  await expect.poll(() => toolId(app)).not.toBe('transform');
  await settle(app);
  expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
};

/** The picture as it shows now, kept in the page under a name. */
const keep = (app: Page, name: string) => app.evaluate(async name => {
  await window.__photopane.settle();
  ((window as any).kept ??= {})[name] = window.__photopane.pixels().data;
}, name);
/**
 * How many pixels of two pictures kept differ, by more than `by` levels in some channel (as laid over black, so that the
 * colour of a hardly visible pixel does not count), and how many pixels of the second are not empty.
 */
const differ = (app: Page, a: string, b: string, by = 96) => app.evaluate(([a, b, by]) => {
  const k = (window as any).kept as Record<string, Uint8ClampedArray>, x = k[a as string], y = k[b as string];
  let n = 0, shown = 0;
  for (let i = 0; i < x.length; i += 4) {
    if (y[i + 3] > 8) shown++;
    let d = Math.abs(x[i + 3] - y[i + 3]);
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(x[i + c] * x[i + 3] - y[i + c] * y[i + 3]) / 255);
    if (d > (by as number)) n++;
  }
  return { n, shown };
}, [a, b, by] as const);

/**
 * The preview now against the picture after Enter: the same. (Along an edge a pixel may differ by up to a third or so: a
 * distorted box is drawn to a quarter of a pixel of the screen.)
 */
async function sameAfterEnter(app: Page, what = '', most = 10) {
  await keep(app, 'preview');
  await enter(app);
  await keep(app, 'made');
  const d = await differ(app, 'preview', 'made');
  expect(d.shown, `${what}: something shows`).toBeGreaterThan(1000);
  expect(d.n, `${what}: pixels that change on Enter`).toBeLessThanOrEqual(most);
}

test.describe('Free Transform shows a layer with its mask', () => {
  test('Perspective: only what the mask reveals shows while a corner is dragged, once it is let go and after Enter', async ({ app }) => {
    await picture(app);
    const id = await layer(app, { hole: [220, 100, 140, 200] });
    await start(app);
    // already as the box opens
    expectColor(await pixel(app, 290, 200), BLUE);
    expectColor(await pixel(app, 100, 200), EMPTY);
    await mode(app, 'perspective');
    const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(0, 0), window.__photopane.toScreen(120, 0)]);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 6 });
    await settle(app);
    /** The colour of the screen at a point of the picture. */
    const seen = (x: number, y: number) => app.evaluate(([x, y]) => {
      const pp = window.__photopane, s = pp.screenPixels(), p = pp.app.viewport.toScreen(x, y), k = pp.dpr();
      const i = (Math.round(p.y * k) * s.width + Math.round(p.x * k)) * 4;
      return { live: s.live, color: [...s.data.slice(i, i + 4)] };
    }, [x, y] as const);
    const inside = await seen(290, 250), outside = await seen(480, 300);
    expect(inside.live, 'the quick preview while the corner is held').toBe(true);
    expectColor(inside.color, BLUE, 3, 'on the object, held');
    expect(Math.max(...outside.color.slice(0, 3)) - Math.min(...outside.color.slice(0, 3)), 'the transparency grid beside it, held').toBeLessThanOrEqual(3);
    await app.mouse.up();
    await settle(app);
    expect((await app.evaluate(() => window.__photopane.transform()!.quad))[0]).toEqual([120, 0]);
    expectColor(await pixel(app, 290, 250), BLUE);
    for (const [x, y] of [[480, 300], [140, 300], [300, 380], [300, 20]]) expectColor(await pixel(app, x, y), EMPTY);
    await sameAfterEnter(app);
    expect((await app.evaluate(id => window.__photopane.layer(id).mask, id))!.enabled).toBe(true);
  });

  for (const hide of [false, true]) for (const soft of [false, true]) {
    test(`a mask that ${hide ? 'hides' : 'reveals'} ${soft ? 'an ellipse' : 'a rectangle'}: moved, scaled, turned, flipped, distorted and crossed, as after Enter`, async ({ app }) => {
      const quad = () => app.evaluate(() => window.__photopane.transform()!.quad);
      const cases: [string, () => Promise<void>][] = [
        ['moved', async () => { await app.keyboard.press('Shift+ArrowRight'); await app.keyboard.press('Shift+ArrowDown'); }],
        ['scaled', async () => { await drag(app, [500, 340], [380, 250]); }],
        ['turned', async () => { await drag(app, [560, 200], [540, 330]); }],
        ['flipped', async () => { await app.locator('.optionsbar').getByRole('button', { name: 'Flip Horizontal', exact: true }).click(); }],
        ['distorted', async () => { await mode(app, 'distort'); await drag(app, [100, 60], [190, 130]); expect((await quad())[0]).toEqual([190, 130]); }],
        ['crossed', async () => { await mode(app, 'distort'); await drag(app, [100, 60], [560, 100]); expect((await quad())[0]).toEqual([560, 100]); }],
      ];
      for (const [what, change] of cases) {
        await picture(app);
        await layer(app, { box: [100, 60, 400, 280], hole: [180, 170, 190, 130], hide, soft });
        await start(app);
        await change();
        await settle(app);
        await sameAfterEnter(app, what);
      }
    });
  }

  test('a mask turned off stays off: all of the layer shows in the box, and after Enter and Escape', async ({ app }) => {
    await picture(app);
    const id = await layer(app, { box: [100, 60, 400, 280], hole: [200, 120, 130, 90] });
    await app.evaluate(async () => { await window.__photopane.run('maskToggle'); });
    const on = () => app.evaluate(id => window.__photopane.layer(id).mask!.enabled, id);
    for (const key of ['Escape', 'Enter']) {
      await start(app);
      await app.keyboard.press('Shift+ArrowDown');
      await settle(app);
      for (const [x, y] of [[110, 80], [260, 170], [490, 340]]) expectColor(await pixel(app, x, y), BLUE, 2, key);
      expect(await on()).toBe(false);
      await app.keyboard.press(key);
      await expect.poll(() => toolId(app)).not.toBe('transform');
      expect(await on(), key).toBe(false);
      expectColor(await pixel(app, 110, 80), BLUE);
    }
  });

  test('Escape leaves the picture and the mask as they were, and nothing of the preview: the layer moved and edited after it', async ({ app }) => {
    await picture(app);
    const id = await layer(app, { box: [100, 60, 400, 280], hole: [200, 120, 130, 90] });
    const mask = () => app.evaluate(id => { const m = window.__photopane.maskValues({ layer: id })!; return m.data.reduce((n, v) => n + v, 0); }, id);
    const was = await mask(), steps = await app.evaluate(() => window.__photopane.history().index);
    await keep(app, 'before');
    await start(app);
    await mode(app, 'distort');
    await drag(app, [100, 60], [190, 130]);
    await settle(app);
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await keep(app, 'after');
    expect((await differ(app, 'before', 'after', 0)).n).toBe(0);
    expect(await mask()).toBe(was);
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
    // moved with the Move tool's keys, the layer shows through its own mask, where that now is
    await app.keyboard.press('Shift+ArrowRight');
    await settle(app);
    expectColor(await pixel(app, 205, 165), EMPTY);
    expectColor(await pixel(app, 335, 165), BLUE);
    expectColor(await pixel(app, 345, 165), EMPTY);
  });

  test('Enter refused as too large, then Escape: the mask shows as it is again, a change to it too', async ({ app }) => {
    for (const plain of [false, true]) {
      await picture(app);
      // (the mask with a hole on the layer; a plain white one on a group around it, which Enter leaves out)
      let id = await layer(app, { box: [100, 60, 400, 280], ...(plain ? {} : { hole: [200, 120, 130, 90] as Box, hide: true }) });
      if (plain) id = await app.evaluate(async () => {
        const pp = window.__photopane, d = pp.app.doc!;
        await pp.run('groupLayers');
        await pp.run('maskReveal');
        d.editMask = false;
        pp.app.update('all');
        return d.activeId;
      });
      await start(app);
      const w = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: /^W$/ }) }).locator('input.num-input');
      await w.fill('10000');
      await w.press('Enter');
      await app.keyboard.press('Enter');
      await expect.poll(() => app.evaluate(() => window.__photopane.toasts().some(t => t.error))).toBe(true);
      expect(await toolId(app)).toBe('transform');
      await app.keyboard.press('Escape');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      expectColor(await pixel(app, 260, 160), plain ? BLUE : EMPTY);
      // the mask painted black at the left
      await app.evaluate(async id => {
        const pp = window.__photopane, l = pp.app.doc!.find(id)!, m = l.mask!;
        m.ctx.clearRect(0, 0, 150 - m.x, 400); m.markDirty(); l.touch(); pp.app.commit('cmd.fill');
        await pp.settle();
      }, id);
      expectColor(await pixel(app, 120, 200), EMPTY, 0, plain ? 'plain' : 'with a hole');
      expectColor(await pixel(app, 170, 200), BLUE);
    }
  });

  test('several layers with masks, a clipped one among them, and a group with one: as after Enter', async ({ app }) => {
    for (const m of ['free', 'perspective'] as const) {
      await picture(app);
      const a = await layer(app, { name: 'A', box: [60, 60, 300, 250], hole: [100, 90, 180, 160] });
      const b = await layer(app, { name: 'B', fill: '#e08020', box: [200, 120, 300, 220], hole: [260, 180, 90, 90], hide: true });
      const c = await layer(app, { name: 'C', fill: '#20a040', box: [240, 100, 300, 200], hole: [300, 80, 150, 300], soft: true });
      // C clipped to B, all three in a group whose mask reveals a wide ellipse
      await app.evaluate(async ([a, b, c]) => {
        const pp = window.__photopane, d = pp.app.doc!;
        await pp.setLayer(c, { clipped: true });
        pp.app.layersPanel.setSelected(d, [a, b, c].map(id => d.find(id)!));
        await pp.run('groupLayers');
        await pp.select({ ellipse: [80, 70, 420, 240] });
        await pp.run('maskFromSel');
        await pp.select(null);
        d.editMask = false;
        pp.app.update('all');
      }, [a, b, c]);
      await start(app);
      if (m === 'free') await drag(app, [540, 340], [430, 270]);
      else { await mode(app, m); await drag(app, [60, 60], [130, 60]); }
      await settle(app);
      await sameAfterEnter(app, `the group, ${m}`);
      await app.keyboard.press('Control+z');
      await settle(app);
      // the layers themselves chosen, the group staying: its mask stays where it is
      await app.evaluate(([a, b, c]) => { const pp = window.__photopane, d = pp.app.doc!; pp.app.layersPanel.setSelected(d, [a, b, c].map(id => d.find(id)!)); }, [a, b, c]);
      await start(app);
      if (m === 'free') await drag(app, [540, 340], [430, 270]);
      else { await mode(app, m); await drag(app, [60, 60], [130, 60]); }
      await settle(app);
      await sameAfterEnter(app, `the layers, ${m}`);
    }
  });

  test('a shadow and a stroke go around what the mask reveals; a group\'s mask cuts the shadows of its layers', async ({ app }) => {
    for (const group of [false, true]) {
      await picture(app);
      const id = await layer(app, { box: [100, 60, 400, 280], ...(group ? {} : { hole: [200, 120, 130, 90] as Box }) });
      await app.evaluate(async ([id, group]) => {
        const pp = window.__photopane;
        await pp.setLayer(id as number, { effects: { dropShadow: [{ enabled: true, color: { r: 0, g: 0, b: 0 }, angle: 180, distance: 40, size: 0, spread: 0, opacity: 1 }], stroke: [{ enabled: true, color: { r: 220, g: 0, b: 0 }, size: 6, position: 'outside', opacity: 1 }] } });
        if (!group) return;
        // (the group's mask reveals the layer's right half and half of its shadow beyond it)
        await pp.run('groupLayers');
        await pp.select({ rect: [300, 0, 220, 400] });
        await pp.run('maskFromSel');
        await pp.select(null);
        pp.app.doc!.editMask = false;
      }, [id, group]);
      await start(app);
      await mode(app, 'distort');
      await drag(app, [100, 60], [130, 90]);
      await settle(app);
      if (group) {
        expectColor(await pixel(app, 512, 200), [0, 0, 0, 255], 3, 'the shadow the mask reveals, past the box');
        expectColor(await pixel(app, 530, 200), EMPTY, 3, 'the shadow the mask hides');
      } else {
        const right = await app.evaluate(() => { const p = window.__photopane.pixels({ y: 170, h: 1 }).data; let x = 599; while (x && !p[x * 4 + 3]) x--; return x; });
        expectColor(await pixel(app, right - 10, 170), [0, 0, 0, 255], 3, 'the shadow of the masked part');
        expect(right, 'the end of the shadow').toBeLessThan(400);
      }
      // (an edge a third of a pixel fainter or stronger moves the shadow's own hard edge by a pixel, along part of its side)
      await sameAfterEnter(app, group ? 'group' : 'layer', 150);
    }
  });

  test('a piece of a layer cut out with a selection: the mask stays where it is, and the piece shows through it', async ({ app }) => {
    await picture(app);
    await layer(app, { box: [100, 60, 400, 280], hole: [200, 120, 130, 90] });
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [180, 100, 60, 60] }); });
    await start(app);
    for (let i = 0; i < 5; i++) await app.keyboard.press('Shift+ArrowRight');
    await settle(app);
    // (cut out and moved on by 50: a hole where it was within what the mask reveals, the piece over the rest)
    expectColor(await pixel(app, 205, 140), EMPTY);
    expectColor(await pixel(app, 260, 140), BLUE);
    expectColor(await pixel(app, 260, 110), EMPTY);
    await sameAfterEnter(app, 'a piece');
  });

  test('a type layer with a mask, turned and scaled', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 120 }));
    await clickAt(app, 100, 200);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('HHHHH');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    const box = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setTool('move');
      const r = pp.app.doc!.active!.content.bounds();
      // (the mask reveals the left half of the text)
      await pp.select({ rect: [0, 0, r.x + r.w / 2, 400] });
      await pp.run('maskFromSel');
      await pp.select(null);
      pp.app.doc!.editMask = false;
      return r;
    });
    await start(app);
    await drag(app, [box.x + box.w + 30, box.y + box.h / 2], [box.x + box.w + 20, box.y + box.h / 2 + 60]);
    await settle(app);
    await keep(app, 'preview');
    await enter(app);
    await keep(app, 'made');
    // (type is drawn anew from its text on Enter, so its edges change a little; the half the mask hides stays hidden)
    const d = await differ(app, 'preview', 'made', 200);
    expect(d.shown).toBeGreaterThan(1000);
    expect(d.n).toBeLessThan(d.shown / 50);
  });

  test('View → Show Layer Edges goes around what the masks leave, where the box takes it, for a layer and for a group', async ({ app }) => {
    const edges = () => app.evaluate(() => window.__photopane.layerEdges().map(({ x, y, w, h }) => [x, y, w, h].map(Math.round)));
    for (const group of [false, true]) {
      await picture(app);
      await layer(app, { box: [100, 60, 400, 280], ...(group ? {} : { hole: [200, 120, 130, 90] as Box }) });
      await app.evaluate(async group => {
        const pp = window.__photopane;
        if (group) { await pp.run('groupLayers'); await pp.select({ rect: [200, 120, 130, 90] }); await pp.run('maskFromSel'); await pp.select(null); pp.app.doc!.editMask = false; }
        if (!pp.app.settings.layerEdges) await pp.run('layerEdges');
      }, group);
      await expect.poll(edges).toEqual([[200, 120, 130, 90]]);
      await start(app);
      for (let i = 0; i < 8; i++) await app.keyboard.press('Shift+ArrowRight');
      await expect.poll(edges, { message: group ? 'group' : 'layer' }).toEqual([[280, 120, 130, 90]]);
      await enter(app);
      await expect.poll(edges).toEqual([[280, 120, 130, 90]]);
    }
  });
});
