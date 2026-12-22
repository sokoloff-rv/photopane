import { test, expect, expectColor, clickAt, drag, difference, pixel, pixels, quartersFile } from './helpers';
import { cursorCss } from '../../src/ui/cursors';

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
  await expect(cursor).toHaveCSS('cursor', cursorCss('move'));
  await app.mouse.down();
  await app.mouse.move(end.x, end.y, { steps: 5 });
  await expect(cursor).toHaveCSS('cursor', cursorCss('move'));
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
  await expect(cursor).toHaveCSS('cursor', cursorCss('crosshair'));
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
  await expect(cursor).toHaveCSS('cursor', cursorCss('crosshair'));
  await app.mouse.move(centre.x, centre.y);
  await expect(cursor).toHaveCSS('cursor', cursorCss('move'));

  await clickAt(app, 48, 42);
  expect(await bounds()).toEqual(before);
  await app.mouse.down();
  await app.mouse.move(end.x, end.y);
  await app.keyboard.press('Escape');
  await app.mouse.up();
  expect(await bounds()).toEqual(before);

  await app.mouse.move(centre.x, centre.y);
  await app.keyboard.down('Shift');
  await expect(cursor).toHaveCSS('cursor', cursorCss('crosshair'));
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
    await expect(cursor).toHaveCSS('cursor', cursorCss('move'));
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

// (only where the piece was and is now was drawn again: the group's stroke and shadow, which reach past it, left a trail)
for (const nested of [false, true]) {
  test(`a piece dragged out of a layer in a group with a stroke and a shadow${nested ? ', a group within it' : ''}: they follow it at once, with no trail`, async ({ app }) => {
    await app.evaluate(async nested => {
      const pp = window.__photopane, a = pp.app;
      await pp.newDocument({ width: 400, height: 260, background: '#ffffff' });
      await pp.addLayer({ name: 'Box', x: 40, y: 60, width: 80, height: 80, fill: '#e02020' });
      const box = a.doc!.activeId;
      if (nested) await pp.run('groupLayers');
      await pp.run('groupLayers');
      await pp.setLayer(undefined, { effects: {
        stroke: [{ enabled: true, size: 8, color: { r: 0, g: 0, b: 255 }, opacity: 1 }],
        dropShadow: [{ enabled: true, distance: 24, size: 4, angle: 90, color: { r: 0, g: 160, b: 0 }, opacity: 1 }],
      } });
      await pp.setActiveLayer(box);
      a.settings.snap = false;
      a.viewport.setZoom(1);
      await pp.select({ rect: [40, 60, 40, 80] });
      a.commit('h.select');
      await pp.setTool('move', { autoSelect: false });
      await pp.settle();
    }, nested);
    /** The colour on the screen in the middle of each of these pixels of the picture; the screen is kept, for `changed`. */
    const screen = (points: [number, number][]) => app.evaluate(async points => {
      const pp = window.__photopane, v = pp.app.viewport, d = pp.app.doc!, k = v.dpr;
      await pp.settle();
      const s = (window as any).shown = v.main.getContext('2d')!.getImageData(Math.round(d.panX * k), Math.round(d.panY * k), d.width * k, d.height * k);
      return points.map(([x, y]) => { const i = (Math.floor((y + 0.5) * k) * s.width + Math.floor((x + 0.5) * k)) * 4; return [...s.data.slice(i, i + 4)]; });
    }, points);
    /** The largest difference, over all channels, between the screen now and the one kept by `screen`. */
    const changed = () => app.evaluate(async () => {
      const pp = window.__photopane, v = pp.app.viewport, d = pp.app.doc!, k = v.dpr, was = (window as any).shown as ImageData;
      await pp.settle();
      const now = v.main.getContext('2d')!.getImageData(Math.round(d.panX * k), Math.round(d.panY * k), was.width, was.height).data;
      return now.reduce((m, c, i) => Math.max(m, Math.abs(c - was.data[i])), 0);
    });
    // (the whole picture put together first, a moment after the last change: only then is a part of it drawn again)
    await expect.poll(() => app.evaluate(() => { const a = window.__photopane.app; return a.doc!.compositeStale || a.viewport.previewing; })).toBe(false);
    const [from, to] = await app.evaluate(() => [window.__photopane.toScreen(60, 100), window.__photopane.toScreen(260, 130)]);
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    // (each step drawn before the next one)
    for (let i = 1; i <= 5; i++) {
      await app.mouse.move(from.x + (to.x - from.x) * i / 5, from.y + (to.y - from.y) * i / 5);
      await app.evaluate(() => window.__photopane.settle());
    }
    // the piece lies at 240…280 × 90…170 now, its stroke and shadow around it, and nothing is left where it was
    const [piece, stroke, shadow, oldStroke, oldShadow] = await screen([[260, 130], [236, 130], [260, 188], [36, 100], [60, 160]]);
    expectColor(piece, [224, 32, 32, 255], 3, 'the piece');
    expectColor(stroke, [0, 0, 255, 255], 3, 'its stroke');
    expectColor(shadow, [0, 160, 0, 255], 12, 'its shadow');
    expectColor(oldStroke, [255, 255, 255, 255], 3, 'the stroke where the piece was');
    expectColor(oldShadow, [255, 255, 255, 255], 3, 'the shadow where the piece was');
    await app.evaluate(() => window.__photopane.app.update('canvas'));
    expect(await changed(), 'drawn again whole').toBeLessThanOrEqual(2);
    // let go, it stays as it was shown
    await app.mouse.up();
    await app.waitForTimeout(400);
    expect(await changed(), 'let go').toBeLessThanOrEqual(3);
  });
}

// (with Snap on, a click inside a selection near the picture's edge moved it onto the edge, a step in History)
test('a click inside a selection with Snap on leaves it where it is; dragged, it sticks', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300 });
    pp.app.viewport.setZoom(1);
    await pp.select({ rect: [4, 60, 80, 60] });
    pp.app.commit('h.select');
    pp.app.settings.snap = true;
    await pp.setTool('marquee');
    await pp.settle();
  });
  const bounds = () => app.evaluate(() => window.__photopane.document().selection);
  const history = () => app.evaluate(() => window.__photopane.history());
  const before = await history();
  await clickAt(app, 40, 90);
  await app.evaluate(() => window.__photopane.settle());
  expect(await bounds()).toEqual({ x: 4, y: 60, w: 80, h: 60 });
  expect(await history()).toEqual(before);
  // pressed and held without moving: nothing either
  const p = await app.evaluate(() => window.__photopane.toScreen(40, 90));
  await app.mouse.move(p.x, p.y);
  await app.mouse.down();
  expect(await app.evaluate(() => window.__photopane.app.selOffset)).toEqual({ x: 0, y: 0 });
  await app.mouse.up();
  expect(await bounds()).toEqual({ x: 4, y: 60, w: 80, h: 60 });
  expect(await history()).toEqual(before);
  // (a click whose pointer wobbled moved it onto the picture's edge, a step in History)
  // pressed, wobbled 2 screen pixels each way and let go a pixel to the right: still a click, nothing moves
  await app.mouse.down();
  await app.mouse.move(p.x + 2, p.y + 2);
  await app.mouse.move(p.x + 1, p.y);
  expect(await app.evaluate(() => window.__photopane.app.selOffset)).toEqual({ x: 0, y: 0 });
  expect(await app.evaluate(() => window.__photopane.snapLines())).toEqual([]);
  await app.mouse.up();
  await app.evaluate(() => window.__photopane.settle());
  expect(await bounds()).toEqual({ x: 4, y: 60, w: 80, h: 60 });
  expect(await history()).toEqual(before);
  // dragged past those few pixels and back to a pixel off the press, it sticks to the picture's left edge
  await app.mouse.move(p.x, p.y);
  await app.mouse.down();
  await app.mouse.move(p.x + 6, p.y, { steps: 3 });
  await app.mouse.move(p.x + 1, p.y, { steps: 3 });
  expect(await app.evaluate(() => window.__photopane.app.selOffset)).toEqual({ x: -4, y: 0 });
  await app.mouse.up();
  await expect.poll(bounds).toEqual({ x: 0, y: 60, w: 80, h: 60 });
  expect((await history()).steps).toEqual([...before.steps, 'h.moveSel']);
});

// (a feathered selection stuck by its faint outer edge, which is not seen: its marching ants stopped short of the line)
test('a feathered selection\'s outline sticks by its marching ants', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 700, height: 300 });
    pp.app.viewport.setZoom(1);
    await pp.select({ rect: [50, 100, 100, 100] });
    const d = pp.app.doc!;
    d.selection = d.selection!.feather(20);
    d.guides.v.push(300);
    pp.app.commit('h.select');
    pp.app.settings.snap = true;
    await pp.setTool('marquee');
    await pp.settle();
  });
  /** The columns the ants run between: the first and the last with a strength of 128 or more on the middle row. */
  const ants = () => app.evaluate(() => {
    const s = window.__photopane.app.doc!.selection!, a = s.alpha(), row = 150 * s.width;
    let x0 = -1, x1 = -1;
    for (let x = 0; x < s.width; x++) if (a[row + x] >= 128) { if (x0 < 0) x0 = x; x1 = x; }
    return [x0, x1 + 1];
  });
  const [left, right] = await ants();
  expect(Math.abs(left - 50)).toBeLessThanOrEqual(1);
  expect(Math.abs(right - 150)).toBeLessThanOrEqual(1);
  // its faint edge reaches well past the ants
  expect((await app.evaluate(() => window.__photopane.document().selection!)).w).toBeGreaterThan(130);
  // dragged 147 px right: the ants' right edge comes 3 px short of the guide (the faint edge is 20 px past it)
  const [a, b] = await app.evaluate(r => [window.__photopane.toScreen(100, 150), window.__photopane.toScreen(100 + 297 - r, 150)], right);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 8 });
  expect(await app.evaluate(() => window.__photopane.snapLines())).toContainEqual(expect.objectContaining({ x: 300 }));
  await app.mouse.up();
  await expect.poll(ants).toEqual([left + 300 - right, 300]);
});

// (a selection reaching past the picture's edge stuck by its part inside the picture, though the whole of it moves:
// the line through its "middle" crossed it elsewhere, and its real middle and edges never stuck)
test('a selection reaching past the picture\'s edge sticks by the whole of it', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 800, height: 400 });
    pp.app.viewport.setZoom(1);
    await pp.select({ rect: [20, 150, 200, 100] });
    // moved 80 px left: 60 px of it lie past the left edge (the whole selection runs from -60 to 140)
    const d = pp.app.doc!;
    d.selection = d.selection!.translate(-80, 0);
    pp.app.commit('h.select');
    pp.app.settings.snap = true;
    await pp.setTool('marquee');
    await pp.settle();
  });
  const bounds = () => app.evaluate(() => window.__photopane.document().selection);
  expect(await bounds()).toEqual({ x: 0, y: 150, w: 140, h: 100 });
  // dragged 357 px right: the whole selection's middle (40) comes 3 px short of the canvas middle (400), while the part
  // that was inside (0…140) would lie at 357…497, with nothing near to stick to
  const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(70, 200), window.__photopane.toScreen(70 + 357, 200)]);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 8 });
  expect(await app.evaluate(() => window.__photopane.app.selOffset)).toEqual({ x: 360, y: 0 });
  expect(await app.evaluate(() => window.__photopane.snapLines())).toContainEqual(expect.objectContaining({ x: 400 }));
  await app.mouse.up();
  await expect.poll(bounds).toEqual({ x: 300, y: 150, w: 200, h: 100 });
});

// (Free Transform left a turned selection the box around its turned square, larger than itself: past the edge it
// stuck by that box, and moved back in it was cropped to it)
test('a round selection turned near the picture\'s edge sticks and is cropped by itself, not by the box it was turned in', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 800, height: 400, background: '#ffffff' });
    await pp.addLayer({ name: 'Grey', fill: '#888888' });
    pp.app.viewport.setZoom(1);
    pp.app.settings.snap = true;
    // a circle 200 across, 40 px from the right edge
    await pp.select({ ellipse: [560, 100, 200, 200] });
    pp.app.commit('h.select');
    await pp.setTool('move');
  });
  await app.keyboard.press('Control+t');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
  await app.evaluate(() => window.__photopane.settle());
  const angle = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'Angle' }) }).locator('input.num-input');
  await angle.fill('45');
  await angle.press('Enter');
  await app.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  const bounds = () => app.evaluate(() => window.__photopane.document().selection!);
  const turned = await bounds();
  expect(Math.abs(turned.w - 204)).toBeLessThanOrEqual(2);
  // a guide at 200; the outline dragged 316 px left: its own left edge (about 242) is far from it, it does not stick
  // (the box it was turned in, 284 px across, has its left edge 2 px from the guide there)
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.guides.v.push(200); await pp.setTool('marquee'); });
  const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(660, 200), window.__photopane.toScreen(660 - 316, 200)]);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 8 });
  expect((await app.evaluate(() => window.__photopane.app.selOffset)).x).toBe(-316);
  expect(await app.evaluate(() => window.__photopane.snapLines())).not.toContainEqual(expect.objectContaining({ x: 200 }));
  await app.mouse.up();
  const moved = await bounds();
  expect(moved.x).toBe(turned.x - 316);
  expect([moved.w, moved.h]).toEqual([turned.w, turned.h]);
  // all inside the picture now: Crop to Selection crops to the circle
  await app.evaluate(() => window.__photopane.run('cropToSel'));
  expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; })).toEqual([turned.w, turned.h]);
});
