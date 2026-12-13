import type { Page } from '@playwright/test';
import { test, expect, drag } from './helpers';

const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());

async function square(page: Page) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 500, height: 500, background: null });
    const layer = await pp.addLayer({ name: 'Square', x: 50, y: 50, width: 400, height: 400, fill: '#245bb9' });
    await pp.fillRect(layer.id, { x: 50, y: 50, w: 400, h: 200 }, '#e33c31');
    await pp.setTool('move');
    await pp.run('snap');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  });
  await page.keyboard.press('Control+t');
  await settle(page);
}

test('the picture follows a single corner smoothly through its neighbour', async ({ app }) => {
  await square(app);
  // The handle moved only 2 px, but the red/blue boundary used to jump 35 px.
  const boundary = () => app.evaluate(() => {
    const data = window.__photopane.pixels({ x: 400, y: 0, w: 1, h: 500 }).data;
    let last = -1;
    for (let i = 0; i < data.length; i += 4) if (data[i] > data[i + 2] && data[i + 3] > 100) last = i / 4;
    return last;
  });
  const points = await app.evaluate(() => [450, 449, 450, 451].map((x, i) => window.__photopane.toScreen(x, i ? 50 : 450)));
  await app.keyboard.down('Control');
  await app.mouse.move(points[0].x, points[0].y);
  await app.mouse.down();
  const rows = [];
  for (const p of points.slice(1)) {
    await app.mouse.move(p.x, p.y);
    await settle(app);
    rows.push(await boundary());
  }
  await app.mouse.up();
  await app.keyboard.up('Control');
  await settle(app);
  rows.push(await boundary());
  expect(await app.evaluate(() => window.__photopane.transform()!.quad[2])).toEqual([451, 50]);
  await app.keyboard.press('Enter');
  await settle(app);
  expect(await app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  rows.push(await boundary());
  expect(Math.min(...rows)).toBeGreaterThan(60);
  expect(Math.max(...rows) - Math.min(...rows), rows.join(', ')).toBeLessThanOrEqual(4);
});

test('the pivot shown on a trapezoid stays at the rotation centre', async ({ app }) => {
  await square(app);
  await app.locator('.optionsbar button[data-mode="perspective"]').click();
  await drag(app, [50, 50], [50, 150]);
  await settle(app);
  // Inspect the actual overlay separately from the handles' positions.
  const pivot = () => app.evaluate(() => {
    const pp = window.__photopane, v = pp.app.viewport, p = v.toScreen(250, 250);
    const ctx = document.querySelector<HTMLCanvasElement>('.vp-overlay')!.getContext('2d')!;
    const r = Math.ceil(6 * v.dpr);
    const data = ctx.getImageData(Math.round(p.x * v.dpr) - r, Math.round(p.y * v.dpr) - r, r * 2, r * 2).data;
    let ink = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 45) ink++;
    return ink;
  });
  expect(await pivot()).toBeGreaterThan(10);
  await drag(app, [480, 250], [250, 480]);
  await settle(app);
  const q = await app.evaluate(() => window.__photopane.transform()!.quad);
  for (const axis of [0, 1]) expect(q.reduce((sum, p) => sum + p[axis] / 4, 0)).toBeCloseTo(250);
  expect(q[0][0]).toBeCloseTo(350, 0);
  expect(await pivot()).toBeGreaterThan(10);
});

test('a colour patch in the narrow end of a concave box survives Enter', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 1000, height: 1000, background: null });
    const l = await pp.addLayer({ name: 'Blue', fill: '#0000ff' });
    await pp.fillRect(l.id, { x: 820, y: 400, w: 120, h: 230 }, '#ff0000');
    await pp.setTool('move');
    await pp.run('snap');
    pp.app.viewport.setZoom(0.6);
    await pp.settle();
  });
  const red = () => app.evaluate(() => {
    const p = window.__photopane.pixels({ x: 900, y: 0, w: 100, h: 50 });
    let count = 0;
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i] > 100 && p.data[i + 3] > 100) count++;
    return count;
  });
  await app.keyboard.press('Control+t');
  await app.keyboard.down('Control');
  await drag(app, [1000, 1000], [935, 10]);
  await app.keyboard.up('Control');
  await settle(app);
  const shown = await red();
  await app.keyboard.press('Enter');
  await settle(app);
  expect(await app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  expect(await red()).toBeGreaterThan(0);
  expect(shown).toBeGreaterThan(0);
});
