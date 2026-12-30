import { test, expect, expectColor, pixels, difference, drag, clickAt, dialog, memoryFile, b64 } from './helpers';
import type { Page } from '@playwright/test';

// What is edited (a layer's pixels or its mask) when another layer is taken in the Layers panel, and what the tools and
// commands do with the mask when its thumbnail is chosen: they work on the mask, and the layer's pixels stay as they were.

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
/** The active layer, whether its mask is edited, and which of its row's thumbnails is marked as the one edited. */
const target = (app: Page) => app.evaluate(() => {
  const d = window.__photopane.app.doc!, r = document.querySelector('.lrow.on');
  return { active: d.active!.name, mask: d.editMask, marked: r?.querySelector('.lthumb.target')?.classList.contains('mask') ? 'mask' : r?.querySelector('.lthumb.target') ? 'pixels' : '' };
});

test('a right click on another layer\'s row while a mask is edited leaves the mask, as a click on that row does', async ({ app }) => {
  // A and B, each with a mask
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    for (const name of ['A', 'B']) {
      const l = await pp.addLayer({ name, fill: '#c00' });
      await pp.setActiveLayer(l.id);
      await pp.run('maskReveal');
    }
  });
  // A's mask edited (a click on its thumbnail)
  const editA = async () => {
    await row(app, 'A').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'A', mask: true, marked: 'mask' });
  };
  await editA();
  // a click on B's row: B's pixels
  await row(app, 'B').locator('.lrow-name').click();
  await expect.poll(() => target(app)).toEqual({ active: 'B', mask: false, marked: 'pixels' });

  // a right click there: the same (the click on A's thumbnail also closes the menu)
  await editA();
  await row(app, 'B').click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
  await expect.poll(() => target(app)).toEqual({ active: 'B', mask: false, marked: 'pixels' });
  // and on the row of the layer whose mask is edited, the mask stays, as after a click on it
  await editA();
  await row(app, 'A').click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
  await expect.poll(() => target(app)).toEqual({ active: 'A', mask: true, marked: 'mask' });
});

/* ---------------- tools and commands on the mask chosen ---------------- */

const history = (app: Page) => app.evaluate(() => window.__photopane.history());
/** The mask of the active layer (or of `layer`) at these points, one value each (0 hides … 255 shows). */
const maskAt = (app: Page, pts: [number, number][], layer?: number) =>
  app.evaluate(([pts, layer]) => pts.map(([x, y]) => window.__photopane.maskValue(x, y, { layer })), [pts, layer] as const);
/** The whole mask of the active layer (or of `layer`). */
const wholeMask = (app: Page, layer?: number) => app.evaluate(layer => window.__photopane.maskValues({ layer })!.data, layer);
/** The mask at points [x, y, value] is within 2 of those values (waited for: a key press reaches the page a moment later). */
async function expectMask(app: Page, pts: [number, number, number][], what: string, layer?: number) {
  await expect.poll(async () => {
    const got = await maskAt(app, pts.map(([x, y]) => [x, y] as [number, number]), layer);
    return got.every((v, i) => v !== null && Math.abs(v - pts[i][2]) <= 2) ? 'as expected' : `got ${JSON.stringify(got)}`;
  }, { message: what }).toBe('as expected');
}
const selectionBounds = (app: Page) => app.evaluate(() => window.__photopane.document().selection);
const enabled = (app: Page, ids: string[]) => app.evaluate(ids => window.__photopane.commands().filter(c => ids.includes(c.id)).map(c => [c.id, c.enabled]), ids);

/**
 * A picture of 120 × 80 on white: layer L, red on its left half and blue on its right one, with a mask at `base` (255:
 * shows it) but for the square `sq` [x, y, w, h] at `grey`; `group`: L in a group, Group 1, the mask on the group. The
 * mask is chosen with a click on its thumbnail in the Layers panel. Ids of L and of what has the mask.
 */
async function masked(app: Page, o: { sq?: [number, number, number, number]; grey?: number; base?: number; group?: boolean } = {}) {
  const ids = await app.evaluate(async ([sq, grey, base, group]) => {
    const pp = window.__photopane, a = pp.app;
    await pp.newDocument({ width: 120, height: 80 });
    const l = await pp.addLayer({ name: 'L', fill: '#ff0000' });
    await pp.fillRect(l.id, { x: 60, y: 0, w: 60, h: 80 }, '#0000ff');
    if (group) await pp.run('groupLayers');
    await pp.run('maskReveal');
    const d = a.doc!, owner = d.active!, m = owner.mask!, g = m.ctx;
    g.globalCompositeOperation = 'copy';
    g.fillStyle = `rgba(255,255,255,${base / 255})`; g.fillRect(0, 0, m.w, m.h);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(sq[0] - m.x, sq[1] - m.y, sq[2], sq[3]);
    g.fillStyle = `rgba(255,255,255,${grey / 255})`; g.fillRect(sq[0] - m.x, sq[1] - m.y, sq[2], sq[3]);
    m.markDirty(); owner.touch();
    a.commit('h.layerProps');
    await pp.settle();
    return { layer: l.id, owner: owner.id, name: owner.name };
  }, [o.sq ?? [40, 20, 40, 40], o.grey ?? 128, o.base ?? 255, !!o.group] as const);
  await row(app, ids.name).locator('.lthumb.mask').click();
  await expect.poll(() => target(app)).toEqual({ active: ids.name, mask: true, marked: 'mask' });
  return ids;
}
/** L's own pixels are as they were. */
async function layerKept(app: Page, layer: number, before: Awaited<ReturnType<typeof pixels>>, what: string) {
  expect(difference(await pixels(app, layer), before).max, what).toBe(0);
}

test.describe('Delete with the mask chosen', () => {
  test('with no selection, Delete, Backspace, Edit → Delete Mask and the bin delete only the mask, of the only layer too; Undo brings it back', async ({ app }) => {
    const id = await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.newDocument({ width: 120, height: 80, background: '#ff0000' });
      await pp.run('maskReveal');
      // (the mask hides the right half)
      const l = a.doc!.active!, m = l.mask!;
      m.ctx.clearRect(60 - m.x, -m.y, 60, 80);
      m.markDirty(); l.touch(); a.commit('h.layerProps');
      await pp.settle();
      return l.id;
    });
    await row(app, 'Background').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'Background', mask: true, marked: 'mask' });
    const before = await pixels(app, id), mask = await wholeMask(app), steps = (await history(app)).index;
    const state = () => app.evaluate(() => { const pp = window.__photopane; return { layers: pp.layers().length, mask: !!pp.layer().mask, right: pp.pixel(90, 40) }; });
    expect(await state()).toEqual({ layers: 1, mask: true, right: [0, 0, 0, 0] });
    // the bin names what it deletes
    const bin = app.locator('.layers-bottom [data-tip="Delete mask"]');
    await expect(bin).toBeEnabled();

    for (const how of ['Delete', 'Backspace', 'menu', 'bin']) {
      if (how === 'menu') {
        await app.locator('.menu-btn', { hasText: 'Edit' }).click();
        const item = app.locator('.menu.open .menu-item', { hasText: 'Delete Mask' });
        await expect(item).not.toHaveClass(/disabled/);
        await item.click();
      } else if (how === 'bin') await bin.click();
      else await app.keyboard.press(how);
      await expect.poll(state, { message: how }).toEqual({ layers: 1, mask: false, right: [255, 0, 0, 255] });
      expect(await history(app), how).toMatchObject({ index: steps + 1 });
      expect((await history(app)).steps.at(-1)).toBe('cmd.maskDelete');
      await layerKept(app, id, before, how);
      // the bin is back to deleting the layer, which it cannot: the only one
      await expect(app.locator('.layers-bottom [data-tip="Delete layer"]')).toBeDisabled();

      await app.keyboard.press('Control+z');
      await expect.poll(state, { message: `${how}, undone` }).toEqual({ layers: 1, mask: true, right: [0, 0, 0, 0] });
      expect(await wholeMask(app)).toEqual(mask);
      await expect.poll(() => target(app)).toEqual({ active: 'Background', mask: true, marked: 'mask' });
      await layerKept(app, id, before, `${how}, undone`);
      if (how !== 'Delete') continue;
      // (and Redo takes it away again)
      await app.keyboard.press('Control+Shift+z');
      await expect.poll(state, { message: `${how}, redone` }).toEqual({ layers: 1, mask: false, right: [255, 0, 0, 255] });
      await app.keyboard.press('Control+z');
      await expect.poll(state).toEqual({ layers: 1, mask: true, right: [0, 0, 0, 0] });
    }
  });

  test('a layer\'s right-click menu shows the Delete key beside Delete Mask while the mask is chosen', async ({ app }) => {
    await masked(app);
    await row(app, 'L').click({ button: 'right' });
    const menu = app.locator('.ctx-menu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.menu-item', { hasText: 'Delete Mask' }).locator('.mi-key')).toHaveText(/^(Del|⌫)$/);
    await expect(menu.locator('.menu-item', { hasText: 'Delete Layer' }).locator('.mi-key')).toHaveText('');
  });

  test('with several layers selected in the panel, Delete deletes them, even with a mask chosen', async ({ app }) => {
    await masked(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'B', fill: '#00ff00' }));
    // L's mask chosen, B added to the selection
    await row(app, 'L').locator('.lthumb.mask').click();
    await row(app, 'B').locator('.lrow-name').click({ modifiers: ['Control'] });
    await app.keyboard.press('Delete');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'L', 'B']);
    // and so with L's mask still being edited while both are selected
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, [, l, b] = d.layers;
      d.setActive(l); d.editMask = true;
      pp.app.layersPanel.setSelected(d, [l, b]);
      pp.app.update('layers');
      await pp.settle();
    });
    await app.keyboard.press('Delete');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background']);
  });

  test('the mask\'s thumbnail or its layer\'s row dropped on the bin while it deletes the mask takes the mask only; another layer goes', async ({ app }) => {
    const ids = await masked(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'B', fill: '#00ff00' }));
    const before = await pixels(app, ids.layer);
    const state = () => app.evaluate(() => window.__photopane.layers().map(l => l.name + (l.mask ? ' (mask)' : '')));
    for (const from of ['.lthumb.mask', '.lrow-name']) {
      await row(app, 'L').locator('.lthumb.mask').click();
      await expect.poll(() => target(app)).toEqual({ active: 'L', mask: true, marked: 'mask' });
      const steps = (await history(app)).index;
      const bin = app.locator('.layers-bottom [data-tip="Delete mask"]');
      await expect(bin).toBeEnabled();
      await row(app, 'L').locator(from).dragTo(bin);
      await expect.poll(state, { message: from }).toEqual(['Background', 'L', 'B']);
      expect(await history(app), from).toMatchObject({ index: steps + 1 });
      expect(await lastStep(app)).toBe('cmd.maskDelete');
      await layerKept(app, ids.layer, before, from);
      await app.keyboard.press('Control+z');
      await expect.poll(state).toEqual(['Background', 'L (mask)', 'B']);
    }
    // another layer's row dropped there: that layer goes, the mask stays
    await row(app, 'L').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'L', mask: true, marked: 'mask' });
    await row(app, 'B').locator('.lrow-name').dragTo(app.locator('.layers-bottom [data-tip="Delete mask"]'));
    await expect.poll(state).toEqual(['Background', 'L (mask)']);
    expect(await lastStep(app)).toBe('cmd.deleteLayer');
  });

  test('with a selection, Delete clears its area in a group\'s mask, and the layers in the group stay', async ({ app }) => {
    const ids = await masked(app, { group: true });
    const before = await pixels(app, ids.layer);
    await app.evaluate(() => window.__photopane.select({ rect: [10, 10, 20, 20] }));
    expect(await enabled(app, ['clear'])).toEqual([['clear', true]]);
    await app.keyboard.press('Delete');
    await expectMask(app, [[15, 15, 0], [35, 15, 255], [50, 40, 128]], 'the selected area hidden');
    expect((await history(app)).steps.at(-1)).toBe('cmd.clear');
    expectColor(await app.evaluate(() => window.__photopane.pixel(15, 15)), [255, 255, 255, 255], 0, 'the white under it shows');
    await layerKept(app, ids.layer, before, 'cleared');
    await app.keyboard.press('Control+z');
    await expectMask(app, [[15, 15, 255], [50, 40, 128]], 'undone');
    await layerKept(app, ids.layer, before, 'undone');
    await app.keyboard.press('Control+Shift+z');
    await expectMask(app, [[15, 15, 0], [35, 15, 255], [50, 40, 128]], 'redone');
    await layerKept(app, ids.layer, before, 'redone');
  });
});

test.describe('tools and commands with the mask chosen', () => {
  test('the Paint Bucket fills the mask\'s own area, not the outlines of the picture (All Layers off), on a layer and on a group', async ({ app }) => {
    for (const group of [false, true]) {
      const ids = await masked(app, { group });
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.setColors({ fg: [255, 255, 255] });
        await pp.setTool('bucket', { allLayers: false, contiguous: true, antialias: false, tolerance: 32, opacity: 100 });
      });
      const before = await pixels(app, ids.layer), steps = (await history(app)).index;
      // the grey square spans the red and the blue half: filled whole
      await clickAt(app, 50, 40);
      await expectMask(app, [[50, 40, 255], [70, 40, 255], [45, 25, 255]], `filled, ${group ? 'group' : 'layer'}`);
      expect(await history(app)).toMatchObject({ index: steps + 1 });
      await layerKept(app, ids.layer, before, 'filled');
      await app.keyboard.press('Control+z');
      await expectMask(app, [[50, 40, 128], [70, 40, 128], [20, 10, 255]], 'undone');
      await layerKept(app, ids.layer, before, 'undone');
      await app.keyboard.press('Control+Shift+z');
      await expectMask(app, [[50, 40, 255], [70, 40, 255]], 'redone');
      await layerKept(app, ids.layer, before, 'redone');
    }
  });

  test('the Magic Wand selects by the mask (All Layers off), on a layer and on a group', async ({ app }) => {
    for (const group of [false, true]) {
      const ids = await masked(app, { group });
      const before = await pixels(app, ids.layer), mask = await wholeMask(app);
      await app.evaluate(() => window.__photopane.setTool('wand', { allLayers: false, contiguous: true, antialias: false, tolerance: 32, mode: 'new' }));
      await clickAt(app, 50, 40);
      await expect.poll(() => selectionBounds(app), { message: group ? 'group' : 'layer' }).toEqual({ x: 40, y: 20, w: 40, h: 40 });
      expect(await wholeMask(app)).toEqual(mask);
      await layerKept(app, ids.layer, before, 'selected');
      // the mask changed (its square made smaller): a click reads it anew
      await app.evaluate(async () => {
        const pp = window.__photopane, l = pp.app.doc!.active!, m = l.mask!;
        m.ctx.fillStyle = '#fff'; m.ctx.fillRect(60 - m.x, 20 - m.y, 20, 40); m.markDirty(); l.touch(); pp.app.commit('h.layerProps');
        // (a click in the selection would take hold of it)
        await pp.select(null);
      });
      await clickAt(app, 50, 40);
      await expect.poll(() => selectionBounds(app), { message: `${group ? 'group' : 'layer'}: the mask changed` }).toEqual({ x: 40, y: 20, w: 20, h: 40 });
    }
  });

  test('the Eyedropper on Current Layer takes the mask\'s grey, on a layer and on a group', async ({ app }) => {
    for (const group of [false, true]) {
      await masked(app, { group });
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.setColors({ fg: [0, 200, 0] });
        await pp.setTool('eyedropper', { allLayers: false, sample: 1 });
      });
      await clickAt(app, 50, 40);
      await expect.poll(() => app.evaluate(() => { const c = window.__photopane.app.fg; return [c.r, c.g, c.b]; }), { message: group ? 'group' : 'layer' }).toEqual([128, 128, 128]);
      await clickAt(app, 10, 10);
      await expect.poll(() => app.evaluate(() => { const c = window.__photopane.app.fg; return [c.r, c.g, c.b]; })).toEqual([255, 255, 255]);
    }
  });

  test('Ctrl+click on a mask\'s or a layer\'s thumbnail loads it as the selection; the active layer and what is edited stay', async ({ app }) => {
    // L's mask shows it only in the square; B above it, a green part of it, its mask chosen
    const ids = await masked(app, { base: 0, grey: 255 });
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'B', x: 0, y: 0, width: 60, height: 30, fill: '#00ff00' });
      await pp.run('maskReveal');
    });
    await row(app, 'B').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'B', mask: true, marked: 'mask' });
    const before = await pixels(app, ids.layer), mask = await wholeMask(app, ids.layer), steps = (await history(app)).index;
    await row(app, 'L').locator('.lthumb.mask').click({ modifiers: ['Control'] });
    await expect.poll(() => selectionBounds(app)).toEqual({ x: 40, y: 20, w: 40, h: 40 });
    expect(await target(app)).toEqual({ active: 'B', mask: true, marked: 'mask' });
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['B']);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.select');
    expect(await wholeMask(app, ids.layer)).toEqual(mask);
    await layerKept(app, ids.layer, before, 'loaded');
    await app.keyboard.press('Control+z');
    await expect.poll(() => selectionBounds(app)).toBeNull();
    // a layer's thumbnail: its pixels; B and its mask still chosen
    await row(app, 'L').locator('.lthumb:not(.mask)').click({ modifiers: ['Control'] });
    await expect.poll(() => selectionBounds(app)).toEqual({ x: 0, y: 0, w: 120, h: 80 });
    expect(await target(app)).toEqual({ active: 'B', mask: true, marked: 'mask' });
  });

  test('Ctrl+click on a mask that hides everything, or on an empty layer, keeps the selection there is and makes no step', async ({ app }) => {
    await masked(app, { base: 0, grey: 0 });
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Empty' });
      await pp.select({ rect: [10, 10, 20, 20] });
      pp.app.commit('h.select');
    });
    const steps = (await history(app)).index;
    await row(app, 'L').locator('.lthumb.mask').click({ modifiers: ['Control'] });
    await expect.poll(() => toasts(app)).toContain('Nothing to select');
    await row(app, 'Empty').locator('.lthumb').click({ modifiers: ['Control'] });
    // (the same from the menu: Load Layer Pixels of the empty layer, the active one)
    await app.evaluate(() => window.__photopane.run('selectLayerPixels'));
    expect(await selectionBounds(app)).toEqual({ x: 10, y: 10, w: 20, h: 20 });
    expect(await history(app)).toMatchObject({ index: steps });
  });

  test('the Move tool with a selection moves the selected part of the mask, not the layer; a second move gives back what the first covered; Esc puts it back', async ({ app }) => {
    const ids = await masked(app, { sq: [20, 20, 20, 20], grey: 100 });
    const before = await pixels(app, ids.layer), mask = await wholeMask(app), steps = (await history(app)).index;
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [20, 20, 20, 20] });
      await pp.setTool('move', { autoSelect: false });
    });
    await drag(app, [30, 30], [70, 30]);
    // the piece at its new place, what it left hidden, as Delete leaves it
    await expectMask(app, [[70, 30, 100], [30, 30, 0], [10, 10, 255], [90, 30, 255]], 'moved');
    expect(await app.evaluate(() => window.__photopane.layer().x)).toBe(0);
    expect(await selectionBounds(app)).toEqual({ x: 60, y: 20, w: 20, h: 20 });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.move');
    await layerKept(app, ids.layer, before, 'moved');

    // moved back: where it lay shows again what it covered
    await drag(app, [70, 30], [30, 30]);
    await expectMask(app, [[30, 30, 100], [70, 30, 255]], 'moved back');
    expect(await wholeMask(app)).toEqual(mask);

    await app.keyboard.press('Control+z');
    await expectMask(app, [[70, 30, 100], [30, 30, 0]], 'the second move undone');
    await app.keyboard.press('Control+z');
    await expect.poll(() => wholeMask(app)).toEqual(mask);
    await layerKept(app, ids.layer, before, 'both undone');
    await app.keyboard.press('Control+Shift+z');
    await expectMask(app, [[70, 30, 100], [30, 30, 0]], 'redone');
    await app.keyboard.press('Control+z');
    await expect.poll(() => wholeMask(app)).toEqual(mask);

    // Esc during the drag: the mask as it was, no step
    await app.evaluate(() => window.__photopane.select({ rect: [20, 20, 20, 20] }));
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(30, 30);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(70, 30);
    await app.mouse.move(p.x, p.y, { steps: 6 });
    await expectMask(app, [[70, 30, 100]], 'shown while dragged');
    await app.keyboard.press('Escape');
    await app.mouse.up();
    await expect.poll(() => wholeMask(app)).toEqual(mask);
    expect(await history(app)).toMatchObject({ index: steps });
    await layerKept(app, ids.layer, before, 'Esc');
  });

  test('the Move tool on the mask: Alt+drag copies the selected part, the arrows nudge it; each Undo gives the mask back', async ({ app }) => {
    const ids = await masked(app, { sq: [20, 20, 20, 20], grey: 100 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [20, 20, 20, 20] });
      pp.app.commit('h.select');
      await pp.setTool('move', { autoSelect: false });
    });
    // Alt+drag: a copy at the new place, the square stays where it was
    await app.keyboard.down('Alt');
    await drag(app, [30, 30], [70, 30]);
    await app.keyboard.up('Alt');
    await expectMask(app, [[70, 30, 100], [30, 30, 100], [50, 30, 255]], 'copied');
    expect(await lastStep(app)).toBe('h.move');
    await layerKept(app, ids.layer, before, 'copied');
    const copied = await wholeMask(app);
    await undoRedo(app, was, copied, ids.layer, before, 'Alt+drag');
    // the arrows: one step each, 10 px with Shift (the copy floats on: where it lay shows what it covered)
    await app.keyboard.press('Shift+ArrowDown');
    await app.keyboard.press('ArrowDown');
    await expectMask(app, [[70, 45, 100], [70, 22, 255], [30, 30, 100]], 'nudged');
    expect((await history(app)).steps.slice(-2)).toEqual(['h.move', 'h.move']);
    await layerKept(app, ids.layer, before, 'nudged');
    await app.keyboard.press('Control+z');
    await app.keyboard.press('Control+z');
    await expect.poll(() => wholeMask(app)).toEqual(copied);
  });

  test('a mask\'s piece dragged over another picture\'s tab is not taken there: no tab is offered, that picture stays as it was', async ({ app }) => {
    const [, b] = await app.evaluate(async () => {
      const pp = window.__photopane;
      const t = await pp.newDocument({ width: 120, height: 80, name: 'Target' });
      return [0, t.id];
    });
    const ids = await masked(app, { sq: [20, 20, 20, 20], grey: 100 });
    const before = await pixels(app, ids.layer), src = (await app.evaluate(() => window.__photopane.document().id));
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [20, 20, 20, 20] });
      await pp.setTool('move', { autoSelect: false });
    });
    const from = await app.evaluate(() => window.__photopane.toScreen(30, 30));
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
    const tab = app.locator('.tab', { has: app.locator('.tab-name', { hasText: /^Target/ }) });
    const box = (await tab.boundingBox())!;
    await app.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
    await app.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
    // not marked as a place to drop it (read at once: a layer's drag marks it until its picture is shown), nor shown
    // after a rest there
    await app.evaluate(() => window.__photopane.settle());
    expect(await tab.getAttribute('class')).not.toMatch(/drop-target/);
    await app.waitForTimeout(800);
    expect(await tab.getAttribute('class')).not.toMatch(/drop-target/);
    expect(await app.evaluate(() => window.__photopane.document().id)).toBe(src);
    // let go back over its own picture: an ordinary move there
    const to = await app.evaluate(() => window.__photopane.toScreen(70, 30));
    await app.mouse.move(to.x, to.y, { steps: 5 });
    await app.mouse.up();
    await expectMask(app, [[70, 30, 100], [30, 30, 0]], 'moved in its own picture');
    expect(await app.evaluate(id => window.__photopane.layers(id).length, b)).toBe(1);
    await layerKept(app, ids.layer, before, 'moved');
  });

  test('Layer via Cut, which takes the layer\'s pixels, is unavailable with the mask chosen: Ctrl+Shift+J changes nothing', async ({ app }) => {
    const ids = await masked(app);
    await app.evaluate(() => window.__photopane.select({ rect: [10, 10, 40, 40] }));
    const before = await pixels(app, ids.layer), was = await wholeMask(app), steps = (await history(app)).index;
    expect(await enabled(app, ['cut', 'layerViaCut'])).toEqual([['cut', true], ['layerViaCut', false]]);
    await app.keyboard.press('Control+Shift+j');
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'L']);
    expect((await history(app)).index).toBe(steps);
    expect(await wholeMask(app)).toEqual(was);
    await layerKept(app, ids.layer, before, 'Ctrl+Shift+J');
    // the layer's pixels chosen: available, and it cuts them into a new layer
    await row(app, 'L').locator('.lthumb:not(.mask)').click();
    await expect.poll(() => target(app)).toEqual({ active: 'L', mask: false, marked: 'pixels' });
    expect(await enabled(app, ['layerViaCut'])).toEqual([['layerViaCut', true]]);
    await app.keyboard.press('Control+Shift+j');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().length)).toBe(3);
    expect(await lastStep(app)).toBe('cmd.layerViaCut');
    expect(await app.evaluate(id => window.__photopane.pixel(20, 20, { layer: id })[3], ids.layer)).toBe(0);
  });

  test('Copy and Cut take the mask as a grey picture; Cut leaves the area hidden, as Delete does; on a group too', async ({ app }) => {
    for (const group of [false, true]) {
      const what = group ? 'group' : 'layer';
      const ids = await masked(app, { sq: [20, 20, 20, 20], grey: 100, group });
      const before = await pixels(app, ids.layer), mask = await wholeMask(app), steps = (await history(app)).index;
      await app.evaluate(() => window.__photopane.select({ rect: [10, 10, 40, 40] }));
      expect(await enabled(app, ['copy', 'cut'])).toEqual([['copy', true], ['cut', true]]);
      /** What was copied: its place and size, and its colours at points of the document. */
      const copied = () => app.evaluate(() => {
        const c = window.__photopane.app.clipboard!, g = c.canvas.getContext('2d')!;
        const at = (x: number, y: number) => [...g.getImageData(x - c.x, y - c.y, 1, 1).data];
        return { box: [c.x, c.y, c.canvas.width, c.canvas.height], square: at(30, 30), around: at(12, 12) };
      });
      await app.keyboard.press('Control+c');
      await expect.poll(async () => (await copied()).box, { message: what }).toEqual([10, 10, 40, 40]);
      let c = await copied();
      expectColor(c.square, [100, 100, 100, 255], 2, `${what}: copied square`);
      expectColor(c.around, [255, 255, 255, 255], 2, `${what}: copied around it`);
      expect(await history(app)).toMatchObject({ index: steps });

      await app.evaluate(() => { window.__photopane.app.clipboard = null; });
      await app.keyboard.press('Control+x');
      await expectMask(app, [[30, 30, 0], [12, 12, 0], [60, 60, 255], [5, 5, 255]], `${what}: cut`);
      c = await copied();
      expect(c.box).toEqual([10, 10, 40, 40]);
      expectColor(c.square, [100, 100, 100, 255], 2, `${what}: cut square`);
      expect((await history(app)).steps.at(-1)).toBe('cmd.cut');
      await layerKept(app, ids.layer, before, `${what}: cut`);
      expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);

      await app.keyboard.press('Control+z');
      await expect.poll(() => wholeMask(app)).toEqual(mask);
      await layerKept(app, ids.layer, before, `${what}: undone`);
      await app.keyboard.press('Control+Shift+z');
      await expectMask(app, [[30, 30, 0], [12, 12, 0], [60, 60, 255]], `${what}: redone`);
      await layerKept(app, ids.layer, before, `${what}: redone`);
    }
  });

  test('Cut on a type layer\'s mask asks nothing about rasterizing, and the layer stays type', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    await app.evaluate(() => window.__photopane.setTool('text'));
    await clickAt(app, 30, 80);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Type');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setTool('move');
      await pp.run('maskReveal');
      await pp.select({ rect: [0, 0, 100, 120] });
    });
    await app.keyboard.press('Control+x');
    await expectMask(app, [[50, 60, 0], [150, 60, 255]], 'cut from the mask');
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    expect(await app.evaluate(() => window.__photopane.layer().kind)).toBe('text');
  });

  test('Fill and Stroke work on a group\'s mask: Alt+Backspace, Ctrl+Backspace, Edit → Fill (Shift+F5) and Stroke', async ({ app }) => {
    const ids = await masked(app, { group: true, sq: [20, 20, 40, 40], grey: 255, base: 255 });
    const before = await pixels(app, ids.layer), mask = await wholeMask(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setColors({ fg: [64, 64, 64], bg: [200, 200, 200] });
      // (a step of its own, which each Undo below comes back to)
      await pp.select({ rect: [20, 20, 40, 40] });
      pp.app.commit('h.select');
      await pp.setTool('marquee');
    });
    expect(await enabled(app, ['fill', 'fillBg', 'fillDialog', 'strokeSel'])).toEqual([['fill', true], ['fillBg', true], ['fillDialog', true], ['strokeSel', true]]);
    const undo = async (what: string) => {
      await app.keyboard.press('Control+z');
      await expect.poll(() => wholeMask(app), { message: `${what} undone` }).toEqual(mask);
      await layerKept(app, ids.layer, before, `${what} undone`);
    };

    await app.keyboard.press('Alt+Backspace');
    await expectMask(app, [[40, 40, 64], [10, 10, 255]], 'Alt+Backspace: the foreground\'s grey');
    expect((await history(app)).steps.at(-1)).toBe('cmd.fill');
    await layerKept(app, ids.layer, before, 'filled');
    await undo('Alt+Backspace');
    await app.keyboard.press('Control+Shift+z');
    await expectMask(app, [[40, 40, 64], [10, 10, 255]], 'Alt+Backspace redone');
    await undo('Alt+Backspace again');

    await app.keyboard.press('Control+Backspace');
    await expectMask(app, [[40, 40, 200], [10, 10, 255]], 'Ctrl+Backspace: the background\'s grey');
    await undo('Ctrl+Backspace');

    await app.keyboard.press('Shift+F5');
    const fill = dialog(app, 'Fill');
    await expect(fill).toBeVisible();
    await fill.locator('.btn.primary').click();
    await expectMask(app, [[40, 40, 64], [10, 10, 255]], 'Fill: the foreground\'s grey');
    expect((await history(app)).steps.at(-1)).toBe('cmd.fillDialog');
    await undo('Fill');

    // Stroke, from the canvas's right-click menu: a ring of the foreground's grey along the selection's edge
    const p = await app.evaluate(() => window.__photopane.toScreen(40, 40));
    await app.mouse.click(p.x, p.y, { button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: /^Stroke/ }).click();
    const stroke = dialog(app, 'Stroke');
    await expect(stroke).toBeVisible();
    await stroke.locator('.btn.primary').click();
    await expect.poll(async () => (await maskAt(app, [[20, 40]]))[0]!).toBeLessThan(160);
    await expectMask(app, [[40, 40, 255], [5, 5, 255]], 'Stroke: only along the edge');
    expect((await history(app)).steps.at(-1)).toBe('cmd.strokeSel');
    await layerKept(app, ids.layer, before, 'stroked');
    await undo('Stroke');
  });
});

/* ---------------- corrections, filters, retouching, the Clone Stamp, Free Transform, Apply Image ---------------- */

/** Undo gives back `was` and Redo `now` (the whole mask), and the layer's own pixels stay as `before` either way. */
async function undoRedo(app: Page, was: number[], now: number[], layer: number, before: Awaited<ReturnType<typeof pixels>>, what: string) {
  await app.keyboard.press('Control+z');
  await expect.poll(() => wholeMask(app), { message: `${what}: undone` }).toEqual(was);
  await layerKept(app, layer, before, `${what}: undone`);
  await app.keyboard.press('Control+Shift+z');
  await expect.poll(() => wholeMask(app), { message: `${what}: redone` }).toEqual(now);
  await layerKept(app, layer, before, `${what}: redone`);
}
const lastStep = (app: Page) => app.evaluate(() => window.__photopane.history().steps.at(-1));
const toasts = (app: Page) => app.evaluate(() => window.__photopane.toasts().map(x => x.text));

test.describe('corrections, filters and retouching on the mask chosen', () => {
  test('Ctrl+I inverts the mask, of a group too; Gaussian Blur and Field Blur show on the mask while set and apply to it; Cancel puts it back', async ({ app }) => {
    for (const group of [false, true]) {
      const what = group ? 'group' : 'layer';
      const ids = await masked(app, { group, grey: 100 });
      const before = await pixels(app, ids.layer), was = await wholeMask(app);
      await app.keyboard.press('Control+i');
      await expectMask(app, [[60, 40, 155], [10, 10, 0]], `${what}: inverted`);
      expect(await lastStep(app)).toBe('cmd.invert');
      await layerKept(app, ids.layer, before, `${what}: inverted`);
      await undoRedo(app, was, await wholeMask(app), ids.layer, before, `${what}: Ctrl+I`);
      await app.keyboard.press('Control+z');
      await expect.poll(() => wholeMask(app)).toEqual(was);
    }
    const ids = await masked(app, { grey: 100 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    for (const [cmd, title, label] of [['gaussian', 'Gaussian Blur', 'cmd.gaussian'], ['fieldBlur', 'Field Blur', 'cmd.fieldBlur']]) {
      // shown on the mask as soon as the window is open: the square's edge softened
      await app.evaluate(id => window.__photopane.run(id), cmd);
      const win = dialog(app, title);
      await expect(win).toBeVisible();
      await expect.poll(async () => (await maskAt(app, [[40, 40]]))[0]!, { message: `${title}: shown` }).toBeGreaterThan(110);
      await layerKept(app, ids.layer, before, `${title}: shown`);
      // Cancel: the mask as it was
      await win.locator('.btn', { hasText: 'Cancel' }).click();
      await expect.poll(() => wholeMask(app), { message: `${title}: cancelled` }).toEqual(was);
      // OK: a step of its own
      await app.evaluate(id => window.__photopane.run(id), cmd);
      await expect.poll(async () => (await maskAt(app, [[40, 40]]))[0]!).toBeGreaterThan(110);
      await dialog(app, title).locator('.btn.primary').click();
      await expect.poll(() => lastStep(app)).toBe(label);
      await expect(dialog(app, title)).toHaveCount(0);
      const now = await wholeMask(app);
      expect((await maskAt(app, [[40, 40]]))[0]).toBeGreaterThan(110);
      await layerKept(app, ids.layer, before, `${title}: applied`);
      await undoRedo(app, was, now, ids.layer, before, title);
      await app.keyboard.press('Control+z');
      await expect.poll(() => wholeMask(app)).toEqual(was);
    }
  });

  test('the corrections that only change colours say so on the mask, and change nothing', async ({ app }) => {
    const ids = await masked(app, { grey: 100 });
    const was = await wholeMask(app), steps = (await history(app)).index;
    for (const [cmd, name] of [['hslMixer', 'HSL Mixer'], ['toning', 'Toning'], ['sepia', 'Sepia'], ['desaturateNow', 'Desaturate']]) {
      await app.evaluate(id => window.__photopane.run(id), cmd);
      await expect.poll(() => toasts(app)).toContain(`${name} changes colors, but a mask has only shades of gray`);
      expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    }
    expect(await wholeMask(app)).toEqual(was);
    expect(await history(app)).toMatchObject({ index: steps });
    void ids;
  });

  test('Blur, Smudge, Sharpen, Dodge and Burn retouch the mask; Color Replacement and Spot Healing say why they do not', async ({ app }) => {
    // each stroke, and where it changes the mask which way
    const strokes: { tool: string; from: [number, number]; to: [number, number]; at: [number, number]; check: (v: number) => boolean; o?: Record<string, unknown> }[] = [
      // across the square's left edge: the edge softened
      { tool: 'blur', from: [30, 40], to: [50, 40], at: [40, 40], check: v => v > 105 },
      // from the grey square down onto white: grey dragged out
      { tool: 'smudge', from: [60, 50], to: [60, 72], at: [60, 64], check: v => v < 250 },
      // along the edge: the darker side a little darker
      { tool: 'sharpen', from: [40, 30], to: [40, 50], at: [40, 40], check: v => v < 99 },
      { tool: 'dodge', from: [55, 40], to: [65, 40], at: [60, 40], check: v => v > 115, o: { range: 'midtones' } },
      { tool: 'burn', from: [55, 40], to: [65, 40], at: [60, 40], check: v => v < 85, o: { range: 'midtones' } },
    ];
    for (const s of strokes) {
      const ids = await masked(app, { grey: 100 });
      const before = await pixels(app, ids.layer), was = await wholeMask(app);
      await app.evaluate(([tool, o]) => window.__photopane.setTool(tool as string, { size: 20, hardness: 100, strength: 100, ...(o as object) }), [s.tool, s.o ?? {}] as const);
      await drag(app, s.from, s.to, 10);
      await expect.poll(() => lastStep(app), { message: s.tool }).toBe('tool.' + s.tool);
      const v = (await maskAt(app, [s.at]))[0]!;
      expect(s.check(v), `${s.tool}: the mask at ${s.at} is ${v}`).toBe(true);
      await layerKept(app, ids.layer, before, s.tool);
      await undoRedo(app, was, await wholeMask(app), ids.layer, before, s.tool);
    }
    const ids = await masked(app, { grey: 100 });
    const was = await wholeMask(app), steps = (await history(app)).index;
    for (const [tool, text] of [['replace', 'Color Replacement changes colors, but a mask has only shades of gray'], ['heal', 'Spot Healing Brush does not work on a mask: choose the layer thumbnail']]) {
      await app.evaluate(tool => window.__photopane.setTool(tool), tool);
      // (the message comes as the button goes down and leaves a moment later, however long the drag: it is looked for
      // with the button held, before the drag goes on; on a busy machine the drag alone outlasts it)
      const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(55, 40), window.__photopane.toScreen(65, 40)]);
      await app.mouse.move(a.x, a.y);
      await app.mouse.down();
      await expect.poll(() => toasts(app)).toContain(text);
      await app.mouse.move(b.x, b.y, { steps: 8 });
      await app.mouse.up();
    }
    expect(await wholeMask(app)).toEqual(was);
    expect(await history(app)).toMatchObject({ index: steps });
    void ids;
  });

  test('Ctrl+Z in the middle of a retouch stroke on the mask puts the mask back as it was before the stroke, with no step', async ({ app }) => {
    const ids = await masked(app, { grey: 100 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app), steps = (await history(app)).index;
    await app.evaluate(() => window.__photopane.setTool('blur', { size: 20, hardness: 100, strength: 100 }));
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(30, 40);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(50, 40);
    await app.mouse.move(p.x, p.y, { steps: 10 });
    await expect.poll(async () => (await maskAt(app, [[40, 40]]))[0]!).toBeGreaterThan(105);
    await app.keyboard.press('Control+z');
    await expect.poll(() => wholeMask(app)).toEqual(was);
    await app.mouse.up();
    await app.evaluate(() => window.__photopane.settle());
    expect(await wholeMask(app)).toEqual(was);
    expect(await history(app)).toMatchObject({ index: steps });
    await layerKept(app, ids.layer, before, 'cancelled');
  });

  test('without a video card, a large mask shows a reduced draft while a slider is held, then the full result', async ({ app }) => {
    // (Settings → hardware acceleration off: the filters run on the CPU, and a large picture shows a draft meanwhile)
    await app.evaluate(() => localStorage.setItem('pp.settings', JSON.stringify({ gpu: false })));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    const id = await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.newDocument({ width: 1300, height: 900 });
      const l = await pp.addLayer({ name: 'L', fill: '#ff0000' });
      await pp.run('maskReveal');
      const m = a.doc!.active!.mask!;
      m.ctx.clearRect(300 - m.x, 300 - m.y, 400, 300); m.markDirty(); a.doc!.active!.touch(); a.commit('h.layerProps');
      await pp.settle();
      return l.id;
    });
    await row(app, 'L').locator('.lthumb.mask').click();
    // (sums made in the page: the whole of a picture this large is slow to hand over)
    const sums = () => app.evaluate(id => {
      const pp = window.__photopane, add = (a: ArrayLike<number>) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * ((i % 97) + 1); return s; };
      return { mask: add(pp.maskValues()!.data), layer: add(pp.pixels({ layer: id }).data) };
    }, id);
    const was = await sums();
    await app.evaluate(() => window.__photopane.run('gaussian'));
    const win = dialog(app, 'Gaussian Blur');
    await expect(win).toBeVisible();
    const r = (await win.locator('input.range').first().boundingBox())!;
    await app.mouse.move(r.x + 2, r.y + r.height / 2);
    await app.mouse.down();
    await app.mouse.move(r.x + r.width * 0.1, r.y + r.height / 2, { steps: 5 });
    // held: the draft on the mask (its hidden part's edge softened)
    await expect.poll(async () => (await maskAt(app, [[300, 450]]))[0]!, { message: 'the draft' }).toBeGreaterThan(40);
    await app.mouse.up();
    await win.locator('.btn.primary').click();
    await expect.poll(() => lastStep(app)).toBe('cmd.gaussian');
    // (the edge softened; the middle of the hidden part still nearly hidden, far from it still shown)
    const v = (await maskAt(app, [[300, 450], [500, 450], [100, 100]])) as number[];
    expect(v[0]).toBeGreaterThan(40);
    expect(v[1]).toBeLessThan(40);
    expect(v[2]).toBeGreaterThan(250);
    expect((await sums()).layer).toBe(was.layer);
    await app.keyboard.press('Control+z');
    await expect.poll(() => sums()).toEqual(was);
  });

  test('the Clone Stamp clones the mask\'s greys, or with All Layers the picture\'s brightness', async ({ app }) => {
    const ids = await masked(app, { sq: [20, 20, 20, 20], grey: 100 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    await app.evaluate(() => window.__photopane.setTool('stamp', { size: 10, hardness: 100, opacity: 100, flow: 100, aligned: true, allLayers: false }));
    // the source in the square, a click on white 60 px to the right of it
    await app.keyboard.down('Alt');
    await clickAt(app, 30, 30);
    await app.keyboard.up('Alt');
    await clickAt(app, 90, 30);
    await expectMask(app, [[90, 30, 100], [90, 15, 255], [30, 30, 100]], 'cloned grey');
    expect(await lastStep(app)).toBe('tool.stamp');
    await layerKept(app, ids.layer, before, 'cloned');
    const now = await wholeMask(app);
    await undoRedo(app, was, now, ids.layer, before, 'Clone Stamp');
    // All Layers: the brightness of the picture 60 px to the left, red (0.299 × 255)
    await app.evaluate(() => window.__photopane.setTool('stamp', { allLayers: true }));
    await clickAt(app, 90, 60);
    await expectMask(app, [[90, 60, 76], [90, 30, 100]], 'the picture\'s brightness');
    await layerKept(app, ids.layer, before, 'cloned from all layers');
    await undoRedo(app, now, await wholeMask(app), ids.layer, before, 'Clone Stamp, All Layers');
  });
});

test.describe('Free Transform and Apply Image on the mask chosen', () => {
  /** Ctrl+T, waited for; the box's corners. */
  const startTransform = async (app: Page) => {
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    return app.evaluate(() => ((window.__photopane.app.tool as any).quad as { x: number; y: number }[]).map(p => [Math.round(p.x), Math.round(p.y)]));
  };

  test('transforms what the mask holds, shown in the mask as the box is dragged; Enter applies, Esc puts it back', async ({ app }) => {
    // a black square on a mask that shows the layer, the picture shown at two device pixels to one (at one, a Mac's
    // screen shows this small picture at half its size, and the square's middle is within reach of the box's handles)
    const ids = await masked(app, { sq: [20, 20, 30, 30], grey: 0 });
    await app.evaluate(async () => { window.__photopane.app.viewport.setDeviceZoom(2); await window.__photopane.settle(); });
    const before = await pixels(app, ids.layer), was = await wholeMask(app), steps = (await history(app)).index;
    // the box around the square, not around the layer
    expect(await startTransform(app)).toEqual([[20, 20], [50, 20], [50, 50], [20, 50]]);
    // dragged right: shown in the mask on the way (the mask stays on)
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(35, 35);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(75, 35);
    await app.mouse.move(p.x, p.y, { steps: 8 });
    await expectMask(app, [[75, 35, 0], [35, 35, 255]], 'shown while dragged');
    expect(await app.evaluate(() => window.__photopane.layer().mask!.enabled)).toBe(true);
    await app.mouse.up();
    await layerKept(app, ids.layer, before, 'dragged');
    // its corner pulled out (in proportion): about 41 px a side
    p = await at(90, 50);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(100, 62);
    await app.mouse.move(p.x, p.y, { steps: 8 });
    await app.mouse.up();
    await expectMask(app, [[95, 55, 0], [65, 25, 0], [110, 30, 255]], 'scaled while dragged');
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    await expectMask(app, [[95, 55, 0], [65, 25, 0], [35, 35, 255], [110, 30, 255]], 'applied');
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect(await lastStep(app)).toBe('cmd.freeTransform');
    await layerKept(app, ids.layer, before, 'applied');
    await undoRedo(app, was, await wholeMask(app), ids.layer, before, 'Free Transform');
    await app.keyboard.press('Control+z');
    await expect.poll(() => wholeMask(app)).toEqual(was);

    // moved with the arrows, then Esc: the mask exactly as it was, no step
    await startTransform(app);
    for (let i = 0; i < 3; i++) await app.keyboard.press('Shift+ArrowRight');
    await expectMask(app, [[65, 35, 0], [25, 35, 255]], 'moved with the arrows');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    await expect.poll(() => wholeMask(app)).toEqual(was);
    expect(await history(app)).toMatchObject({ index: steps });
    await layerKept(app, ids.layer, before, 'Esc');
  });

  test('a distorted box (Ctrl on a corner) shows the mask evenly while dragged, without lines where the preview\'s pieces meet', async ({ app }) => {
    const ids = await masked(app, { sq: [20, 20, 40, 40], grey: 128 });
    await app.evaluate(async () => { window.__photopane.app.viewport.setDeviceZoom(2); await window.__photopane.settle(); });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    expect(await startTransform(app)).toEqual([[20, 20], [60, 20], [60, 60], [20, 60]]);
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(60, 60);
    await app.keyboard.down('Control');
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    p = await at(72, 68);
    await app.mouse.move(p.x, p.y, { steps: 6 });
    await app.mouse.up();
    await app.keyboard.up('Control');
    await expect.poll(() => app.evaluate(() => (window.__photopane.app.tool as any).aff)).toBeNull();
    // inside the square, all of it the same grey (the triangles of the preview overlap: added twice, they drew lines)
    const inside = await app.evaluate(() => window.__photopane.maskValues({ x: 24, y: 24, w: 30, h: 30 })!.data);
    expect(Math.max(...inside) - 128, `the lightest ${Math.max(...inside)}`).toBeLessThanOrEqual(3);
    expect(128 - Math.min(...inside), `the darkest ${Math.min(...inside)}`).toBeLessThanOrEqual(3);
    await layerKept(app, ids.layer, before, 'distorted');
    await app.keyboard.press('Escape');
    await expect.poll(() => wholeMask(app)).toEqual(was);
  });

  test('with a selection, transforms the selected part of the mask (what it leaves is hidden), the selection with it', async ({ app }) => {
    const ids = await masked(app, { sq: [20, 20, 20, 20], grey: 100 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [20, 20, 20, 20] }); pp.app.commit('h.select'); });
    expect(await startTransform(app)).toEqual([[20, 20], [40, 20], [40, 40], [20, 40]]);
    for (let i = 0; i < 4; i++) await app.keyboard.press('Shift+ArrowRight');
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    await expectMask(app, [[70, 30, 100], [30, 30, 0], [10, 10, 255]], 'moved');
    expect(await selectionBounds(app)).toEqual({ x: 60, y: 20, w: 20, h: 20 });
    await layerKept(app, ids.layer, before, 'moved');
    await undoRedo(app, was, await wholeMask(app), ids.layer, before, 'Free Transform of a selection');
  });

  test('a selected piece moved half past the picture\'s edge with the Move tool, then moved back by Free Transform, comes back whole: on the mask and on the layer\'s pixels', async ({ app }) => {
    for (const on of ['mask', 'pixels']) {
      // 100 × 40: on the mask chosen, a white 20 × 20 square at x 60 on black; on the layer's pixels, a red one on
      // nothing; the square selected
      await app.evaluate(async on => {
        const pp = window.__photopane, a = pp.app;
        await pp.closeAll();
        await pp.newDocument({ width: 100, height: 40 });
        const l = await pp.addLayer({ name: 'L', fill: on === 'mask' ? '#ff0000' : undefined });
        if (on === 'mask') {
          await pp.run('maskReveal');
          const ll = a.doc!.active!, m = ll.mask!, g = m.ctx;
          g.clearRect(0, 0, m.w, m.h);
          g.fillStyle = '#fff'; g.fillRect(60 - m.x, 10 - m.y, 20, 20);
          m.markDirty(); ll.touch(); a.commit('h.layerProps');
        } else await pp.fillRect(l.id, { x: 60, y: 10, w: 20, h: 20 }, '#ff0000');
        await pp.select({ rect: [60, 10, 20, 20] });
        a.commit('h.select');
        await pp.setTool('move');
      }, on);
      if (on === 'mask') {
        await row(app, 'L').locator('.lthumb.mask').click();
        await expect.poll(() => target(app)).toEqual({ active: 'L', mask: true, marked: 'mask' });
      }
      /** Whether the square is shown at these columns (the mask's values, or the layer's red). */
      const shown = (xs: number[]) => app.evaluate(([on, xs]) => (xs as number[]).map(x => on === 'mask'
        ? window.__photopane.maskValue(x, 20) === 255
        : window.__photopane.pixel(x, 20, { layer: window.__photopane.layer().id })[3] === 255), [on, xs] as const);
      // half past the right edge with the Move tool
      for (let i = 0; i < 3; i++) await app.keyboard.press('Shift+ArrowRight');
      await expect.poll(() => shown([65, 85, 95]), { message: on }).toEqual([false, false, true]);
      expect(await selectionBounds(app), on).toEqual({ x: 90, y: 10, w: 10, h: 20 });
      // back where it was with Free Transform: the whole square, the selection with it
      expect(await startTransform(app), on).toEqual([[90, 10], [110, 10], [110, 30], [90, 30]]);
      for (let i = 0; i < 3; i++) await app.keyboard.press('Shift+ArrowLeft');
      await app.keyboard.press('Enter');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
      await expect.poll(() => shown([59, 60, 65, 75, 79, 80, 95]), { message: on }).toEqual([false, true, true, true, true, false, false]);
      expect(await selectionBounds(app), on).toEqual({ x: 60, y: 10, w: 20, h: 20 });
    }
  });

  test('flipped or turned in place with a feathered selection, a mask that shows the layer stays as it was, with no fainter rim along the feather', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80 });
      await pp.addLayer({ name: 'L', fill: '#ff0000' });
      await pp.run('maskReveal');
    });
    await row(app, 'L').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'L', mask: true, marked: 'mask' });
    await app.evaluate(() => window.__photopane.select({ rect: [30, 20, 60, 40] }));
    await app.keyboard.press('Shift+F6');
    const feather = dialog(app, 'Feather');
    await expect(feather).toBeVisible();
    await feather.locator('input').first().fill('10');
    await feather.locator('.btn.primary').click();
    await expect.poll(() => lastStep(app)).toBe('h.select');
    const was = await wholeMask(app), steps = (await history(app)).index;
    for (const how of ['flip', 'turn']) {
      await startTransform(app);
      if (how === 'flip') await app.locator('.optionsbar').getByRole('button', { name: 'Flip Horizontal', exact: true }).click();
      else {
        const angle = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'Angle' }) }).locator('input.num-input');
        await angle.fill('180');
        await angle.press('Enter');
      }
      await app.keyboard.press('Enter');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
      expect((await history(app)).index, how).toBe(steps + 1);
      const now = await wholeMask(app);
      expect(Math.min(...now), `${how}: the faintest value`).toBeGreaterThanOrEqual(252);
      expect(Math.max(...now.map((v, i) => Math.abs(v - was[i]))), how).toBeLessThanOrEqual(3);
      await app.keyboard.press('Control+z');
      await expect.poll(() => wholeMask(app)).toEqual(was);
    }
  });

  test('the Move tool with Auto-Select taking another layer moves that layer\'s pixels, not its mask, though a mask was chosen', async ({ app }) => {
    // A on the left and B on the right, each with a mask that shows it; A's mask chosen
    const ids = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 60 });
      const a = await pp.addLayer({ name: 'A', width: 50, fill: '#ff0000' });
      await pp.run('maskReveal');
      const b = await pp.addLayer({ name: 'B', x: 50, width: 50, fill: '#0000ff' });
      await pp.run('maskReveal');
      return { a: a.id, b: b.id };
    });
    await row(app, 'A').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'A', mask: true, marked: 'mask' });
    const masks = async () => [await wholeMask(app, ids.a), await wholeMask(app, ids.b)];
    const before = await masks();
    // a marquee over B, and the Move tool with Auto-Select dragged inside it, on B
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [60, 10, 20, 20] });
      await pp.setTool('move', { autoSelect: true });
    });
    await drag(app, [70, 20], [70, 40]);
    await expect.poll(() => target(app)).toEqual({ active: 'B', mask: false, marked: 'pixels' });
    await expect.poll(() => lastStep(app)).toBe('h.move');
    expect(await masks()).toEqual(before);
    // B's pixels moved down: where they were taken from is empty, where they went is B's blue
    expect(await app.evaluate(id => [window.__photopane.pixel(70, 15, { layer: id })[3], window.__photopane.pixel(70, 45, { layer: id })], ids.b)).toEqual([0, [0, 0, 255, 255]]);
  });

  test('Enter at once with a feathered selection changes nothing and makes no step, on the mask and on the layer\'s pixels', async ({ app }) => {
    // (lifted and laid down again, the selected part came out fainter along the selection's soft edge)
    const ids = await masked(app, { sq: [0, 0, 1, 1], grey: 255 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    for (const on of ['mask', 'pixels']) {
      if (on === 'pixels') {
        await row(app, 'L').locator('.lthumb:not(.mask)').click();
        await expect.poll(() => target(app)).toEqual({ active: 'L', mask: false, marked: 'pixels' });
      }
      await app.evaluate(() => window.__photopane.select({ rect: [30, 20, 60, 40] }));
      // Select → Feather (Shift+F6), 10 px
      await app.keyboard.press('Shift+F6');
      const feather = dialog(app, 'Feather');
      await expect(feather).toBeVisible();
      await feather.locator('input').first().fill('10');
      await feather.locator('.btn.primary').click();
      await expect.poll(() => lastStep(app)).toBe('h.select');
      const steps = (await history(app)).index, feathered = await selectionBounds(app);
      await startTransform(app);
      await app.keyboard.press('Enter');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
      // moved and moved back with the arrows: the same
      await startTransform(app);
      await app.keyboard.press('Shift+ArrowRight');
      await app.keyboard.press('Shift+ArrowLeft');
      await app.keyboard.press('Enter');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
      expect((await history(app)).index, on).toBe(steps);
      expect(await wholeMask(app), on).toEqual(was);
      await layerKept(app, ids.layer, before, on);
      expect(await selectionBounds(app), on).toEqual(feathered);
    }
  });

  test('closing the desktop app while Apply Image shows on the mask: the window is cancelled first, the file saved has the mask as it was', async ({ app }) => {
    const ids = await masked(app, { grey: 100 });
    const was = await wholeMask(app);
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    await app.evaluate(() => window.__photopane.run('applyImage'));
    const win = dialog(app, 'Apply Image');
    await expect(win).toBeVisible();
    await expectMask(app, [[10, 10, 76], [110, 10, 29]], 'shown');
    // Ctrl+S waits while the window is open
    await app.keyboard.press('Control+s');
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual(['Apply Image']);
    // the app's window closed: Apply Image cancelled, then the picture asked about and saved as PSD
    await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
    const question = dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "Untitled" before closing?' });
    await expect(question).toBeVisible();
    await expect(app.locator('.dlg', { hasText: 'Apply Image' })).toHaveCount(0);
    expect(await wholeMask(app)).toEqual(was);
    await question.getByRole('button', { name: 'Save', exact: true }).click();
    const save = dialog(app, 'Save As');
    await expect(save).toBeVisible();
    await save.getByRole('button', { name: 'PSD', exact: true }).click();
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
    const file = (await memoryFile(app, 'Untitled.psd'))!;
    expect(file.writes).toBe(1);
    // opened again: the mask as it was before Apply Image, not as it showed
    const again = await app.evaluate(async b => {
      const pp = window.__photopane;
      await pp.openFile(b, 'again.psd', { file: false });
      const l = pp.layers().find(x => x.name === 'L')!;
      return [pp.maskValue(10, 10, { layer: l.id }), pp.maskValue(50, 30, { layer: l.id })];
    }, b64(file.bytes));
    expect(again).toEqual([255, 100]);
    void ids;
  });

  test('Image → Apply Image blends into the mask\'s greys, shown on the mask while it is open; Cancel puts it back', async ({ app }) => {
    const ids = await masked(app, { grey: 100 });
    const before = await pixels(app, ids.layer), was = await wholeMask(app);
    expect(await enabled(app, ['applyImage'])).toEqual([['applyImage', true]]);
    // the merged picture, Normal, 100 %: the mask takes its brightness (red 0.299, blue 0.114 of 255)
    await app.evaluate(() => window.__photopane.run('applyImage'));
    const win = dialog(app, 'Apply Image');
    await expect(win).toBeVisible();
    await expectMask(app, [[10, 10, 76], [110, 10, 29]], 'shown');
    await layerKept(app, ids.layer, before, 'shown');
    await win.locator('.btn', { hasText: 'Cancel' }).click();
    await expect.poll(() => wholeMask(app), { message: 'cancelled' }).toEqual(was);
    await app.evaluate(() => window.__photopane.run('applyImage'));
    await expectMask(app, [[10, 10, 76], [110, 10, 29]], 'shown again');
    await dialog(app, 'Apply Image').locator('.btn.primary').click();
    await expect.poll(() => lastStep(app)).toBe('cmd.applyImage');
    await expectMask(app, [[10, 10, 76], [110, 10, 29]], 'applied');
    await layerKept(app, ids.layer, before, 'applied');
    await undoRedo(app, was, await wholeMask(app), ids.layer, before, 'Apply Image');
  });
});
