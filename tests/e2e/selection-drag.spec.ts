import { test, expect, clickAt, drag, difference, pixel, pixels, quartersFile } from './helpers';

test('dragging inside a marquee moves the outline live and records one step without moving pixels', async ({ app }) => {
  await app.evaluate(async b => {
    const pp = window.__photopane;
    await pp.openFile(b, 'q.png');
    pp.app.settings.snap = false;
    pp.app.viewport.setZoom(2);
    await pp.settle();
  }, await quartersFile(app, 220, 140));
  await app.keyboard.press('m');
  await drag(app, [24, 22], [72, 54]);
  const before = { x: 24, y: 22, w: 48, h: 32 };
  const after = { ...before, x: 112, y: 66 };
  const bounds = () => app.evaluate(() => window.__photopane.document().selection);
  const history = () => app.evaluate(() => window.__photopane.history());
  const cursor = app.locator('.vp-overlay').first();
  const picture = await pixels(app);
  const initialHistory = await history();
  expect(await bounds()).toEqual(before);

  const [start, end] = await app.evaluate(() => [window.__photopane.toScreen(44, 36), window.__photopane.toScreen(132, 80)]);
  await app.mouse.move(start.x, start.y);
  await expect(cursor).toHaveCSS('cursor', 'move');
  await app.mouse.down();
  await app.mouse.move(end.x, end.y, { steps: 5 });
  await expect(cursor).toHaveCSS('cursor', 'move');
  expect(await app.evaluate(() => window.__photopane.app.selOffset)).toEqual({ x: 88, y: 44 });
  expect(await history()).toEqual(initialHistory);
  await app.mouse.up();

  await expect.poll(bounds).toEqual(after);
  expect((await history()).steps).toEqual([...initialHistory.steps, 'h.moveSel']);
  expect(difference(picture, await pixels(app)).max).toBe(0);
  await app.keyboard.press('Control+z');
  await expect.poll(bounds).toEqual(before);
  await app.keyboard.press('Control+Shift+z');
  await expect.poll(bounds).toEqual(after);

  await app.mouse.move(start.x, start.y);
  await expect(cursor).toHaveCSS('cursor', 'crosshair');
  await drag(app, [44, 36], [96, 72]);
  expect(await bounds()).toEqual({ x: 44, y: 36, w: 52, h: 36 });
});

test('the ellipse only moves from its interior and Shift still adds from inside it', async ({ app }) => {
  await app.evaluate(async b => {
    const pp = window.__photopane;
    await pp.openFile(b, 'q.png');
    pp.app.settings.snap = false;
    await pp.select({ ellipse: [24, 22, 48, 40] });
    await pp.setTool('marquee', { shape: 'ellipse' });
  }, await quartersFile(app, 220, 140));
  const bounds = () => app.evaluate(() => window.__photopane.document().selection);
  const before = await bounds();
  const cursor = app.locator('.vp-overlay').first();
  const [corner, centre, end] = await app.evaluate(() => [[25, 23], [48, 42], [100, 92]].map(([x, y]) => window.__photopane.toScreen(x, y)));
  await app.mouse.move(corner.x, corner.y);
  await expect(cursor).toHaveCSS('cursor', 'crosshair');
  await app.mouse.move(centre.x, centre.y);
  await expect(cursor).toHaveCSS('cursor', 'move');

  await clickAt(app, 48, 42);
  expect(await bounds()).toEqual(before);
  await app.mouse.down();
  await app.mouse.move(end.x, end.y);
  await app.keyboard.press('Escape');
  await app.mouse.up();
  expect(await bounds()).toEqual(before);

  await app.mouse.move(centre.x, centre.y);
  await app.keyboard.down('Shift');
  await expect(cursor).toHaveCSS('cursor', 'crosshair');
  await drag(app, [48, 42], [100, 92]);
  await app.keyboard.up('Shift');
  const added = await bounds();
  expect(added).toMatchObject({ x: before!.x, y: before!.y });
  expect(added!.w).toBeGreaterThanOrEqual(74);
  expect(added!.h).toBeGreaterThanOrEqual(68);
});

test('while dragging in Compare, the other picture keeps its own outline', async ({ app }) => {
  await app.evaluate(async b => {
    const pp = window.__photopane;
    await pp.openFile(b, 'q.png');
    // (the outline sticks to the picture's edges and middle as it is dragged: not what is looked at here)
    pp.app.settings.snap = false;
    await pp.select({ rect: [24, 22, 48, 40] });
    pp.app.commit('h.select');
    await pp.run('compare');
    await pp.setTool('marquee');
  }, await quartersFile(app, 220, 140));
  const otherEdge = () => app.evaluate(() => {
    const v = window.__photopane.app.viewportB;
    const p = v.toScreen(44, 22);
    v.renderOverlay();
    return v.overlay.getContext('2d')!.getImageData(Math.round(p.x * v.dpr), Math.round(p.y * v.dpr), 1, 1).data[3];
  });
  expect(await otherEdge()).toBeGreaterThan(120);
  const [start, end] = await app.evaluate(() => [[44, 36], [132, 80]].map(([x, y]) => window.__photopane.toScreen(x, y)));
  await app.mouse.move(start.x, start.y);
  await app.mouse.down();
  await app.mouse.move(end.x, end.y);
  expect(await app.evaluate(() => window.__photopane.app.selOffset)).toEqual({ x: 88, y: 44 });
  expect(await otherEdge()).toBeGreaterThan(120);
  await app.mouse.up();
});

for (const tool of ['lasso', 'wand'] as const) {
  test(`${tool} can move a finished selection from inside`, async ({ app }) => {
    await app.evaluate(async ({ b, tool }) => {
      const pp = window.__photopane;
      await pp.openFile(b, 'q.png');
      // (the outline sticks to the picture's edges and middle as it is dragged: not what is looked at here)
      pp.app.settings.snap = false;
      await pp.select({ rect: [24, 22, 48, 40] });
      await pp.setTool(tool, { ...(tool === 'lasso' ? { type: 'poly' } : {}) });
    }, { b: await quartersFile(app, 220, 140), tool });
    const cursor = app.locator('.vp-overlay').first();
    const inside = await app.evaluate(() => window.__photopane.toScreen(48, 42));
    await app.mouse.move(inside.x, inside.y);
    await expect(cursor).toHaveCSS('cursor', 'move');
    await drag(app, [48, 42], [78, 72]);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 54, y: 52, w: 48, h: 40 });
  });
}

test('the Magic Wand can select the clicked island or all pixels of its colour', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 80, height: 56, background: '#204080' });
    await pp.fillRect(undefined, { x: 8, y: 14, w: 14, h: 20 }, '#e04030');
    await pp.fillRect(undefined, { x: 50, y: 14, w: 14, h: 20 }, '#e04030');
    await pp.setTool('wand', { tolerance: 0, contiguous: true, antialias: false });
  });
  const coverage = () => app.evaluate(() => {
    const d = window.__photopane.app.doc!;
    const alpha = d.selection?.alpha();
    return [15, 35, 56].map(x => alpha?.[24 * d.width + x] ?? 0);
  });
  await clickAt(app, 15, 24);
  await expect.poll(coverage).toEqual([255, 0, 0]);
  expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 8, y: 14, w: 14, h: 20 });

  await app.locator('.optionsbar').getByText('Contiguous', { exact: true }).click();
  // The other island is outside the first selection, so this click makes a new selection.
  await clickAt(app, 56, 24);
  await expect.poll(coverage).toEqual([255, 0, 255]);
  await app.keyboard.press('Delete');
  await expect.poll(async () => (await pixel(app, 15, 24))[3]).toBe(0);
  expect((await pixel(app, 56, 24))[3]).toBe(0);
  expect(await pixel(app, 35, 24)).toEqual([32, 64, 128, 255]);
});
