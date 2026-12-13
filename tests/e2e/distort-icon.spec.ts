import { test, expect, decode } from './helpers';

// Free Transform's Distort button: its icon is a frame pulled by its corners into a free shape, a handle on each
// corner, drawn next to Perspective's.

test('the Distort button shows the frame with a handle on each corner, next to Perspective', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: null });
    const l = await pp.addLayer({ name: 'Shape', x: 150, y: 120, width: 100, height: 60 });
    await pp.fillRect(l.id, { x: 150, y: 120, w: 100, h: 60 }, 'rgb(220,40,40)');
    await pp.setTool('move');
    await pp.settle();
  });
  await app.keyboard.press('Control+t');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
  const distort = app.locator('.optionsbar button[data-mode="distort"]');
  const perspective = app.locator('.optionsbar button[data-mode="perspective"]');
  await expect(distort).toBeVisible();
  await expect(perspective).toBeVisible();
  await expect(distort).toHaveAccessibleName('Distort (Ctrl+corner)');

  // one outline and the four handles, 16 px on the screen
  const svg = distort.locator('svg');
  await expect(svg.locator('path')).toHaveCount(1);
  await expect(svg.locator('rect')).toHaveCount(4);
  const box = (await svg.boundingBox())!;
  expect([Math.round(box.width), Math.round(box.height)]).toEqual([16, 16]);
  expect(await distort.innerHTML()).not.toBe(await perspective.innerHTML());

  // drawn: each handle (at its corner of the 24-unit picture shown at 16 px) is in the icon's colour, the middle of
  // the frame is the button's background
  await app.mouse.move(5, 5);
  const shot = await app.screenshot({ clip: { x: box.x, y: box.y, width: 16, height: 16 }, scale: 'css' });
  const handles: [number, number][] = [[2, 3], [12, 2], [13, 13], [2, 11]];
  const { width, colors } = await decode(app, shot, [...handles, [8, 7]]);
  expect(width).toBe(16);
  const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  const back = lum(colors[4]);
  colors.slice(0, 4).forEach((c, i) => expect(Math.abs(lum(c) - back), `handle ${handles[i]}`).toBeGreaterThan(60));
});
