import { test, expect, pixel, pixels, difference, layerContent } from './helpers';

// (a key press reaches the page a moment after it is sent: what it changes is waited for with expect.poll)

/** A layer whose every pixel has its own colour (so that any turn, flip or shift shows), as RGBA of w × h. */
const pattern = (w: number, h: number) => {
  const d: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.push((x * 8) % 256, (y * 12) % 256, (x * 7 + y * 13) % 256, 255);
  return d;
};

test.describe('undo and redo', () => {
  test('Ctrl+Z and Ctrl+Shift+Z step through brush strokes, and a new stroke drops the undone ones', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'Paint' });
      await pp.setColors({ fg: [255, 0, 0] });
      await pp.setTool('brush', { size: 20, hardness: 100, opacity: 100, flow: 100, pressure: false });
      await pp.stroke([[30, 30], [170, 30]]);
      await pp.stroke([[30, 80], [170, 80]]);
    });
    const steps = () => app.evaluate(() => window.__photopane.history());
    expect(await steps()).toMatchObject({ index: 3, steps: ['h.new', 'cmd.newLayer', 'h.brush', 'h.brush'] });
    expect(await pixel(app, 100, 80)).toEqual([255, 0, 0, 255]);

    await app.keyboard.press('Control+z');
    await expect.poll(() => pixel(app, 100, 80)).toEqual([255, 255, 255, 255]);
    await expect.poll(() => pixel(app, 100, 30)).toEqual([255, 0, 0, 255]);
    await app.keyboard.press('Control+z');
    await expect.poll(() => pixel(app, 100, 30)).toEqual([255, 255, 255, 255]);
    await expect.poll(steps).toMatchObject({ index: 1, canUndo: true, canRedo: true });

    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => pixel(app, 100, 30)).toEqual([255, 0, 0, 255]);
    await app.keyboard.press('Control+y');
    await expect.poll(() => pixel(app, 100, 80)).toEqual([255, 0, 0, 255]);
    await expect.poll(steps).toMatchObject({ index: 3, canRedo: false });

    await app.keyboard.press('Control+z');
    await app.evaluate(() => window.__photopane.stroke([[100, 10], [100, 110]]));
    await expect.poll(steps).toMatchObject({ index: 3, canRedo: false, steps: ['h.new', 'cmd.newLayer', 'h.brush', 'h.brush'] });
    await expect.poll(() => pixel(app, 30, 80)).toEqual([255, 255, 255, 255]);
    await expect.poll(() => pixel(app, 100, 100)).toEqual([255, 0, 0, 255]);
  });

  test('undo marks a saved picture unsaved, and layers come back with their properties', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 60, height: 40 });
      await pp.addLayer({ name: 'Top', fill: '#0000ff', opacity: 0.5, blend: 'multiply' });
      await pp.run('deleteLayer');
    });
    expect((await app.evaluate(() => window.__photopane.layers())).map(l => l.name)).toEqual(['Background']);
    await app.evaluate(() => window.__photopane.undo());
    const ls = await app.evaluate(() => window.__photopane.layers());
    expect(ls.map(l => [l.name, l.opacity, l.blend])).toEqual([['Background', 1, 'normal'], ['Top', 0.5, 'multiply']]);
    expect((await app.evaluate(() => window.__photopane.document())).dirty).toBe(true);
  });

  for (const cmd of ['flipLayerH', 'flipLayerV', 'rotateLayer180', 'flipCanvasH', 'rot180'] as const) {
    test(`undoing ${cmd} gives back exactly the pixels there were, with no mirrored ghost`, async ({ app }) => {
      // a layer of the picture's size, wider than one History tile (256 px) and drawn on in its left part only: a
      // flip moves the drawing into the other tile, and Undo has to clear that one and fill this one again; and a
      // smaller layer above it
      await app.evaluate(async px => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 300, height: 60, background: null });
        await pp.fillRect(undefined, { x: 8, y: 4, w: 100, h: 30 }, '#e02020');
        await pp.fillRect(undefined, { x: 20, y: 30, w: 40, h: 26 }, '#2040e0');
        await pp.addLayer({ name: 'Shape', x: 10, y: 6, width: 120, height: 40, pixels: px });
        await pp.setActiveLayer(pp.layers()[0].id);
      }, pattern(120, 40));
      const before = await pixels(app);
      await app.evaluate(c => window.__photopane.run(c), cmd);
      const changed = await pixels(app);
      expect(difference(changed, before).max, 'the command changed the picture').toBeGreaterThan(0);
      // (a step undone or redone is drawn in the next frame, which may come late on a busy machine)
      await app.evaluate(() => window.__photopane.undo());
      await expect.poll(async () => difference(await pixels(app), before).max, { message: 'after undo' }).toBe(0);
      await app.evaluate(() => window.__photopane.redo());
      await expect.poll(async () => difference(await pixels(app), changed).max, { message: 'after redo' }).toBe(0);
      await app.evaluate(() => window.__photopane.undo());
      await expect.poll(async () => difference(await pixels(app), before).max, { message: 'after the second undo' }).toBe(0);
    });
  }

  test('a flip mirrors the layer pixel for pixel, in place', async ({ app }) => {
    await app.evaluate(async px => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 60, background: null });
      await pp.addLayer({ name: 'Shape', x: 10, y: 6, width: 31, height: 20, pixels: px });
    }, pattern(31, 20));
    const a = await layerContent(app);
    await app.evaluate(() => window.__photopane.run('flipLayerH'));
    const b = await layerContent(app);
    expect([b.x, b.y, b.w, b.h]).toEqual([a.x, a.y, a.w, a.h]);
    expect(b.rows).toEqual(a.rows.map(r => [...r].reverse()));
  });

  test('a group closed or opened by its arrow stays so through Undo and Redo', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'Inside', fill: '#33aa55' });
      await pp.run('groupLayers');
      await pp.setActiveLayer(pp.layers()[0].id);
      await pp.fillRect(undefined, { x: 0, y: 0, w: 50, h: 50 }, '#000000');
    });
    const inside = app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Inside$/ }) });
    const index = () => app.evaluate(() => window.__photopane.history().index);
    const last = await index();
    await expect(inside).toHaveCount(1);
    await app.locator('.lrow-chev').click();
    await expect(inside).toHaveCount(0);
    await app.keyboard.press('Control+z');
    await expect.poll(index).toBe(last - 1);
    await app.evaluate(() => window.__photopane.settle());
    await expect(inside, 'closed, after undo').toHaveCount(0);
    await app.locator('.lrow-chev').click();
    await expect(inside).toHaveCount(1);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(index).toBe(last);
    await app.evaluate(() => window.__photopane.settle());
    await expect(inside, 'open, after redo').toHaveCount(1);
  });

  test('a closed group opens when Undo makes a layer in it the active one, so that its row is seen', async ({ app }) => {
    const inner = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      const back = pp.layers()[0].id;
      const l = await pp.addLayer({ name: 'Inside', fill: '#33aa55' });
      await pp.run('groupLayers');
      await pp.setActiveLayer(l.id);
      await pp.fillRect(undefined, { x: 0, y: 0, w: 50, h: 50 }, '#000000');
      await pp.setActiveLayer(back);
      await pp.fillRect(undefined, { x: 0, y: 0, w: 50, h: 50 }, '#ff0000');
      return l.id;
    });
    const inside = app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Inside$/ }) });
    await app.locator('.lrow-chev').click();
    await expect(inside).toHaveCount(0);
    await app.keyboard.press('Control+z');
    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().find(l => l.active)?.id)).toBe(inner);
    await expect(inside).toHaveClass(/\bon\b|\bsel\b/);
  });

  test('guides come back with Undo past a crop', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      const d = pp.app.doc!;
      d.guides = { h: [60], v: [30, 150] };
      pp.app.guidesEdited(d, 'h.newGuide');
      await pp.select({ rect: [40, 20, 120, 80] });
      await pp.run('cropToSel');
    });
    const doc = () => app.evaluate(() => window.__photopane.document());
    // (one is cut off, the others move with the picture)
    await expect.poll(doc).toMatchObject({ width: 120, height: 80, guides: { h: [40], v: [110] } });
    await app.keyboard.press('Control+z');
    await expect.poll(doc).toMatchObject({ width: 200, height: 120, guides: { h: [60], v: [30, 150] } });
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(doc).toMatchObject({ width: 120, height: 80, guides: { h: [40], v: [110] } });
    await app.keyboard.press('Control+z');
    await expect.poll(doc).toMatchObject({ guides: { h: [60], v: [30, 150] } });
  });

  test('a blur stroke that changes nothing (outside the selection) adds no History step', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: '#808080' });
      await pp.select({ rect: [10, 10, 20, 20] });
      await pp.setTool('blur', { size: 30, hardness: 50, strength: 100 });
      await pp.stroke([[100, 90], [180, 90]]);
    });
    expect(await app.evaluate(() => window.__photopane.history())).toMatchObject({ index: 0, steps: ['h.new'] });
    expect((await app.evaluate(() => window.__photopane.document())).dirty).toBe(false);
  });
});

// (the step made by leaving the field drew the list anew between the press and the release, and the click was lost)
test('one click on a step, right after an opacity typed and not entered, goes there; the opacity is a step of its own first', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    for (const name of ['One', 'Two', 'Three']) await pp.addLayer({ name, fill: '#cc3333' });
  });
  const now = () => app.evaluate(async () => { const pp = window.__photopane; await pp.settle(); return { index: pp.history().index, steps: pp.history().steps.length, layers: pp.layers().length }; });
  let typed = 50;
  const typeAndClick = async (row: number) => {
    await app.locator('.layers-top .num-input').fill(String(typed++));
    const b = (await app.locator('.hist-row').nth(row).boundingBox())!;
    await app.mouse.move(b.x + 40, b.y + b.height / 2);
    await app.mouse.down();
    await app.evaluate(() => window.__photopane.settle());
    await app.mouse.up();
  };
  const before = await now();
  await typeAndClick(before.index - 2);
  expect(await now()).toEqual({ index: before.index - 2, steps: before.steps + 1, layers: 2 });
  await expect(app.locator('.hist-row.on')).toHaveCount(1);
  // a step to do again, gone with the one the press makes: nothing to go to, and what was typed stays
  await typeAndClick(before.index);
  expect(await now()).toEqual({ index: before.index - 1, steps: before.index, layers: 2 });
  await expect(app.locator('.hist-row')).toHaveCount(before.index);
  // in a full History the new step takes the first one away and moves the others up: the one clicked is gone to
  await app.evaluate(async () => { const pp = window.__photopane; for (let i = 0; i < 100; i++) pp.app.commit(`step ${i}`); await pp.settle(); });
  const full = await now();
  await typeAndClick(full.index - 1);
  await app.evaluate(() => window.__photopane.settle());
  expect(await now()).toMatchObject({ index: full.index - 2, steps: full.steps });
  await expect(app.locator('.hist-row.on')).toHaveText('step 98');
});
