import { test, expect, expectColor, pixels, difference, drag, clickAt, dialog } from './helpers';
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
      expect(await target(app)).toEqual({ active: 'Background', mask: true, marked: 'mask' });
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

  test('Ctrl+click on a mask\'s thumbnail loads the mask as the selection, and adds no layer to the ones selected', async ({ app }) => {
    // L's mask shows it only in the square; B, above it, active
    const ids = await masked(app, { base: 0, grey: 255 });
    await app.evaluate(() => window.__photopane.addLayer({ name: 'B', fill: '#00ff00' }));
    const before = await pixels(app, ids.layer), mask = await wholeMask(app, ids.layer), steps = (await history(app)).index;
    await row(app, 'L').locator('.lthumb.mask').click({ modifiers: ['Control'] });
    await expect.poll(() => selectionBounds(app)).toEqual({ x: 40, y: 20, w: 40, h: 40 });
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['L']);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.select');
    expect(await wholeMask(app, ids.layer)).toEqual(mask);
    await layerKept(app, ids.layer, before, 'loaded');
    await app.keyboard.press('Control+z');
    await expect.poll(() => selectionBounds(app)).toBeNull();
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
