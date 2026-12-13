import type { Page } from '@playwright/test';
import { test, expect, expectColor, QUARTERS, drag, pixel } from './helpers';

// Four different corners make it possible to tell which side was reversed, even when both wings are the same size.
const points = [[40, 48], [200, 48], [40, 112], [200, 112], [120, 48], [120, 112]];
const { red, green, blue, yellow } = QUARTERS, clear = [0, 0, 0, 0];
const folded = [blue, green, red, yellow, clear, clear];
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());

for (const [w, h, to, zoom] of [[1800, 1200, 1200, 0.5], [900, 601, 451, 1]]) {
  test(`a solid fold at ${w} × ${h} has no missing tiles or transparent line after Enter`, async ({ app }) => {
    await app.evaluate(async ([width, height, zoom]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width, height, background: null });
      await pp.addLayer({ name: 'Solid', fill: '#fa2222' });
      await pp.setTool('move');
      pp.app.viewport.setZoom(zoom);
      await pp.settle();
    }, [w, h, zoom]);
    await perspective(app);
    await drag(app, [0, 0], [0, to], 9);
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.transform()!.quad)).toEqual([[0, to], [w, 0], [w, h], [0, h - to]]);
    // Stay a few pixels away from the two sloping edges and their intersection.
    const holes = () => app.evaluate(([w, h, to]) => {
      const data = window.__photopane.pixels().data;
      let missing = 0;
      for (let x = 0; x < w; x++) {
        const half = Math.abs(to - h / 2 - to * (x + 0.5) / w);
        for (let y = Math.ceil(h / 2 - half + 5); y < h / 2 + half - 5; y++) {
          if (data[4 * (y * w + x) + 3] < 128) missing++;
        }
      }
      return missing;
    }, [w, h, to]);
    const shown = await holes();
    await apply(app);
    expect(await holes(), 'applied pixels').toBe(0);
    expect(shown, 'settled preview').toBe(0);
  });
}

async function quarters(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 240, height: 160, background: null });
    const l = await pp.addLayer({ name: 'Quarters' });
    for (const [i, color] of ['#e02020', '#20c040', '#2040e0', '#e0d020'].entries()) {
      await pp.fillRect(l.id, { x: 24 + i % 2 * 96, y: i < 2 ? 20 : 80, w: 96, h: 60 }, color);
    }
    await pp.run('snap');
    await pp.setTool('move');
    pp.app.viewport.setZoom(2);
    await pp.settle();
  });
}

async function perspective(app: Page) {
  await app.keyboard.press('Control+t');
  await app.locator('.optionsbar button[data-mode="perspective"]').click();
  await settle(app);
}

async function apply(app: Page) {
  await app.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  await settle(app);
  expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error))).toEqual([]);
}

const colors = (app: Page, at = points) => app.evaluate(points => points.map(([x, y]) => window.__photopane.pixel(x, y)), at);
const mask = (app: Page) => app.evaluate(points => points.map(([x, y]) => window.__photopane.maskValue(x, y)), points);

/** A reveal mask with a hole in its top half, or in both halves when the mask itself will be folded. */
const masked = (app: Page, edit: boolean) => app.evaluate(async edit => {
  const pp = window.__photopane, d = pp.app.doc!;
  await pp.run('maskReveal');
  const l = d.active!, m = l.mask!;
  m.ensureCovers({ x: 24, y: 20, w: 192, h: 120 });
  m.ctx.clearRect(24 - m.x, 20 - m.y, 192, edit ? 120 : 60);
  m.markDirty(); l.touch(); d.editMask = edit;
  pp.app.commit('h.layerProps');
  pp.app.update('all');
  await pp.settle();
}, edit);

test('Perspective crosses the left corners in one drag: both wings are drawn, applied and undone', async ({ app }) => {
  await quarters(app);
  const before = await colors(app);
  const index = await app.evaluate(() => window.__photopane.history().index);
  await perspective(app);
  const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(24, 20), window.__photopane.toScreen(24, 140)]);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 12 });
  await settle(app);
  // Inspect the actual canvas while the button is still down, before the final resampling.
  const held = await app.evaluate(points => {
    const pp = window.__photopane, v = pp.app.viewport, p = pp.screenPixels();
    return points.slice(0, 4).map(([x, y]) => {
      const s = v.toScreen(x, y);
      const i = 4 * (Math.floor(s.y * v.dpr) * p.width + Math.floor(s.x * v.dpr));
      return Array.from(p.data.slice(i, i + 4));
    });
  }, points);
  await app.mouse.up();
  await settle(app);
  held.forEach((c, i) => expectColor(c, folded[i], 5, 'drag at ' + points[i]));
  (await colors(app)).forEach((c, i) => expectColor(c, folded[i], 3, 'preview at ' + points[i]));
  await apply(app);
  (await colors(app)).forEach((c, i) => expectColor(c, folded[i], 3, 'applied at ' + points[i]));
  expect(await app.evaluate(() => window.__photopane.history().index)).toBe(index + 1);
  await app.keyboard.press('Control+z');
  await settle(app);
  expect(await colors(app)).toEqual(before);
});

// The left side is just 6 pixels high, three pixels of travel either side of its collapse.
// The small wing should turn over, but the right end should stay upright throughout.
for (const y of [77, 83]) {
  test(`Perspective just ${y < 80 ? 'before' : 'after'} the left corners cross still shows all four colours`, async ({ app }) => {
    await quarters(app);
    await perspective(app);
    await drag(app, [24, 20], [24, y]);
    await settle(app);
    const at = [[27, 79], [27, 80], [152, 56], [152, 102], [80, 34], [80, 126]];
    const expected = [y < 80 ? red : blue, y < 80 ? blue : red, green, yellow, clear, clear];
    (await colors(app, at)).forEach((c, i) => expectColor(c, expected[i], 8, 'preview at ' + at[i]));
    await apply(app);
    (await colors(app, at)).forEach((c, i) => expectColor(c, expected[i], 8, 'applied at ' + at[i]));
  });
}

test('selected pixels fold with their selection, leaving other pixels untouched', async ({ app }) => {
  await quarters(app);
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.fillRect(pp.layer().id, { x: 6, y: 6, w: 8, h: 8 }, '#ffffff');
    await pp.select({ rect: [24, 20, 192, 120] });
    pp.app.commit('h.select');
  });
  await perspective(app);
  await drag(app, [24, 20], [24, 140]);
  await apply(app);
  (await colors(app)).forEach((c, i) => expectColor(c, folded[i], 3, 'applied at ' + points[i]));
  const selected = await app.evaluate(points => {
    const m = window.__photopane.app.doc!.selection!.mask.getContext('2d')!;
    return points.map(([x, y]) => m.getImageData(x, y, 1, 1).data[3]);
  }, points);
  expect(selected).toEqual([255, 255, 255, 255, 0, 0]);
  expect(await pixel(app, 10, 10)).toEqual(QUARTERS.white);
});

test('a mask following a layer reverses its hole on one wing and keeps its white background in the gaps', async ({ app }) => {
  await quarters(app);
  await masked(app, false);
  expect(await mask(app)).toEqual([0, 0, 255, 255, 0, 255]);
  await perspective(app);
  await drag(app, [24, 20], [24, 140]);
  await apply(app);
  expect(await mask(app)).toEqual([255, 0, 0, 255, 255, 255]);
  const visible = [blue, clear, clear, yellow, clear, clear];
  (await colors(app)).forEach((c, i) => expectColor(c, visible[i], 3, 'masked at ' + points[i]));
});

test('a mask being edited hides both wings and reveals the two gaps, before and after Enter', async ({ app }) => {
  await quarters(app);
  await masked(app, true);
  expect(await mask(app)).toEqual([0, 0, 0, 0, 0, 0]);
  await perspective(app);
  await drag(app, [24, 20], [24, 140]);
  await settle(app);
  expect(await mask(app)).toEqual([0, 0, 0, 0, 255, 255]);
  await apply(app);
  expect(await mask(app)).toEqual([0, 0, 0, 0, 255, 255]);
  await app.keyboard.press('Control+z');
  await settle(app);
  expect(await mask(app)).toEqual([0, 0, 0, 0, 0, 0]);
});

// A band across the inner diagonal bends there. Its tip must be included both in the layer bounds and
// in tiles whose four corners all miss the band.
for (const [y, h, corner, sample] of [[80, 80, [120, 80], [40, 32]], [280, 50, [40, 200], [34, 177]]] as const) {
  test(`the bend in a short layer at y=${y} survives when a corner of the whole picture is pushed in`, async ({ app }) => {
    const band = await app.evaluate(async ([y, h]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 400 });
      const layer = await pp.addLayer({ name: 'Band', x: 0, y, width: 400, height: h, fill: '#e02020' });
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
      return layer.id;
    }, [y, h]);
    const row = (name: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: name });
    await row('Band').click();
    await row('Background').click({ modifiers: ['ControlOrMeta'] });
    await app.keyboard.press('Control+t');
    await settle(app);
    const start = await app.evaluate(() => window.__photopane.toScreen(400, 400));
    const end = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), corner);
    await app.keyboard.down('Control');
    await app.mouse.move(start.x, start.y);
    await app.mouse.down();
    await app.mouse.move(end.x, end.y, { steps: 5 });
    await settle(app);
    expectColor(await pixel(app, sample[0], sample[1]), red, 3, 'drag at the bend');
    await app.mouse.up();
    await app.keyboard.up('Control');
    await settle(app);
    expectColor(await pixel(app, sample[0], sample[1]), red, 3, 'preview at the bend');
    await apply(app);
    expectColor(await pixel(app, sample[0], sample[1], band), red, 3, 'applied at the bend');
  });
}
