import { test, expect, expectColor, dialog, drag, pixel } from './helpers';
import type { Page } from '@playwright/test';

// Selected pixels cut out with a feathered selection and laid down over the soft edge of the hole they left (flipped in
// place, moved a little): the layer is as solid there as it was. (The two soft edges laid over each other let the
// transparency through: 191 for 255 along the feather, a pale outline, from Ctrl+T on and after Enter.)

const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());

/** A transparent 600 × 400 picture, a layer over all of it drawn by `fills`, a rectangle selected and feathered. */
async function open(app: Page, o: { fills: [string, number, number, number, number][]; select?: [number, number, number, number]; feather?: number }) {
  const id = await app.evaluate(async o => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 600, height: 400, background: null });
    const l = await pp.addLayer({ name: 'L', fill: 'rgba(0,0,0,0)' });
    for (const [color, x, y, w, h] of o.fills) await pp.fillRect(l.id, { x, y, w, h }, color);
    await pp.setTool('move');
    await pp.run('snap');
    await pp.select({ rect: o.select ?? [100, 100, 400, 200] });
    return l.id;
  }, o);
  if (o.feather !== 0) {
    await app.keyboard.press('Shift+F6');
    const feather = dialog(app, 'Feather');
    await expect(feather).toBeVisible();
    await feather.locator('input').first().fill(String(o.feather ?? 20));
    await feather.locator('.btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('h.select');
  }
  return id;
}
const start = async (app: Page) => {
  await app.keyboard.press('Control+t');
  await expect.poll(() => toolId(app)).toBe('transform');
  await settle(app);
};
const enter = async (app: Page) => {
  await app.keyboard.press('Enter');
  await expect.poll(() => toolId(app)).not.toBe('transform');
  await settle(app);
};
const flip = (app: Page) => app.locator('.optionsbar').getByRole('button', { name: 'Flip Horizontal', exact: true }).click();

/** How the picture shown differs from one colour all over: the lowest alpha, and the farthest of any channel. */
const evenness = (app: Page, color: number[]) => app.evaluate(async color => {
  await window.__photopane.settle();
  const d = window.__photopane.pixels().data;
  let alpha = 255, off = 0;
  for (let i = 0; i < d.length; i += 4) { alpha = Math.min(alpha, d[i + 3]); for (let c = 0; c < 4; c++) off = Math.max(off, Math.abs(d[i + c] - color[c])); }
  return { alpha, off };
}, color);
const BLUE = [33, 128, 214, 255], blue = 'rgb(33,128,214)', ALL = [0, 0, 600, 400] as const;

test.describe('Free Transform of pixels selected with a feather', () => {
  test('flipped in place, a solid fill stays even and opaque: as the box opens, flipped, after Enter; Ctrl+Z', async ({ app }) => {
    const id = await open(app, { fills: [[blue, ...ALL]] });
    /** The layer's own pixels against those kept in the page before: the largest difference. */
    const change = () => app.evaluate(id => {
      const w = window as unknown as { was?: Uint8ClampedArray }, now = window.__photopane.pixels({ layer: id }).data, was = (w.was ??= now);
      let most = 0;
      for (let i = 0; i < now.length; i++) most = Math.max(most, Math.abs(now[i] - was[i]));
      return most;
    }, id);
    await change();
    const solid = async (when: string) => {
      const e = await evenness(app, BLUE);
      expect(e.alpha, `${when}: the lowest alpha`).toBeGreaterThanOrEqual(253);
      expect(e.off, `${when}: the farthest from the fill`).toBeLessThanOrEqual(3);
    };
    await start(app);
    await solid('the box open');
    await flip(app);
    await solid('flipped');
    await enter(app);
    await app.evaluate(() => window.__photopane.select(null));
    await solid('after Enter');
    await app.keyboard.press('Control+z');
    await settle(app);
    expect(await change(), 'the layer as it was').toBe(0);
  });

  test('turned by a half, made larger and distorted outwards: solid, where the piece covers the hole it left', async ({ app }) => {
    const angle = async () => {
      const f = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'Angle' }) }).locator('input.num-input');
      await f.fill('180'); await f.press('Enter');
    };
    const larger = async () => {
      const f = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: /^W$/ }) }).locator('input.num-input');
      await app.evaluate(() => { window.__photopane.app.settings.transformKeepRatio = true; });
      await f.fill('125'); await f.press('Enter');
    };
    // (the box is larger than the rectangle by the feather: its corner is dragged by hand)
    const out = async () => {
      await app.locator('.optionsbar button[data-mode="distort"]').click();
      const [x, y] = (await app.evaluate(() => window.__photopane.transform()!.quad))[0];
      await drag(app, [x, y], [x - 20, y - 15]);
    };
    for (const [what, change] of [['turned', angle], ['larger', larger], ['distorted', out]] as const) {
      await open(app, { fills: [[blue, ...ALL]] });
      await start(app);
      await change();
      await settle(app);
      // (distorted, the preview is drawn to a quarter of a pixel)
      expect((await evenness(app, BLUE)).alpha, `${what}: the lowest alpha`).toBeGreaterThanOrEqual(245);
      await enter(app);
      const e = await evenness(app, BLUE);
      expect(e.alpha, `${what}, after Enter: the lowest alpha`).toBeGreaterThanOrEqual(250);
      expect(e.off, what).toBeLessThanOrEqual(6);
    }
  });

  test('moved a little, so that it overlaps the hole: solid ahead, and behind it only what it does not cover is empty', async ({ app }) => {
    await open(app, { fills: [[blue, ...ALL]] });
    // (the selection's strength across the middle, before)
    const s = await app.evaluate(() => Array.from(window.__photopane.app.doc!.selection!.alpha().slice(200 * 600, 201 * 600)));
    expect(s.filter(v => v > 0 && v < 255).length, 'a soft edge').toBeGreaterThan(40);
    await start(app);
    await app.keyboard.press('Shift+ArrowRight');
    const middle = async () => { await settle(app); return app.evaluate(() => { const p = window.__photopane.pixels({ y: 200, h: 1 }).data; return Array.from({ length: 600 }, (_, x) => [...p.slice(x * 4, x * 4 + 4)]); }); };
    for (const when of ['preview', 'made']) {
      if (when === 'made') await enter(app);
      const row = await middle();
      for (let x = 0; x < 600; x++) {
        const want = 255 - Math.max(0, s[x] - (s[x - 10] ?? 0));
        expect(Math.abs(row[x][3] - want), `${when}, x = ${x}: alpha ${row[x][3]}, for ${want}`).toBeLessThanOrEqual(3);
        if (want > 60) expectColor(row[x].slice(0, 3), BLUE.slice(0, 3), 4, `${when}, x = ${x}:`);
      }
    }
  });

  test('over other colours the piece covers as before: nothing brighter than either, a half transparent layer no more solid', async ({ app }) => {
    // red at the left, green at the right: flipped, each lies over the other along the feather
    await open(app, { fills: [['rgb(240,0,0)', 0, 0, 300, 400], ['rgb(0,240,0)', 300, 0, 300, 400]] });
    await start(app);
    await flip(app);
    for (const when of ['preview', 'made']) {
      if (when === 'made') await enter(app);
      await settle(app);
      const m = await app.evaluate(() => {
        const d = window.__photopane.pixels().data;
        let alpha = 255, least = 999, most = 0;
        for (let i = 0; i < d.length; i += 4) { alpha = Math.min(alpha, d[i + 3]); least = Math.min(least, d[i] + d[i + 1]); most = Math.max(most, d[i] + d[i + 1]); }
        return { alpha, least, most };
      });
      expect(m.alpha, when).toBeGreaterThanOrEqual(253);
      expect(m.least, `${when}: red and green together`).toBeGreaterThanOrEqual(236);
      expect(m.most, `${when}: red and green together`).toBeLessThanOrEqual(244);
    }
    // half transparent: as transparent as it was
    await open(app, { fills: [['rgba(0,0,255,0.5)', ...ALL]] });
    await start(app);
    await flip(app);
    for (const when of ['preview', 'made']) {
      if (when === 'made') await enter(app);
      const e = await evenness(app, [0, 0, 255, 128]);
      expect(e.off, when).toBeLessThanOrEqual(3);
    }
  });

  test('far from the hole, and with a selection with hard edges, the piece is laid over what is there as before', async ({ app }) => {
    // a half transparent piece moved onto a red one
    await open(app, { fills: [['rgba(0,0,255,0.5)', 0, 0, 300, 400], ['rgb(240,0,0)', 300, 0, 300, 400]], select: [60, 100, 100, 200], feather: 0 });
    await start(app);
    await drag(app, [110, 200], [410, 200]);
    for (const when of ['preview', 'made']) {
      if (when === 'made') await enter(app);
      await settle(app);
      expectColor(await pixel(app, 110, 200), [0, 0, 0, 0], 0, when);
      expectColor(await pixel(app, 410, 200), [120, 0, 128, 255], 2, when);
      expectColor(await pixel(app, 330, 200), [240, 0, 0, 255], 0, when);
    }
  });
});
