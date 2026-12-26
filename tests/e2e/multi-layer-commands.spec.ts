import { test, expect, pixel, pixels, difference, expectColor, clickAt } from './helpers';
import type { Page } from '@playwright/test';

// The commands of a layer's right-click menu with several layers selected in the Layers panel: Duplicate Layer, Merge
// Layers (Merge Down with one), Create / Release Clipping Mask, Clear Layer Style and Rasterize act on all of them, each
// as one History step; Layer Style, one layer's, is unavailable then. Their keys do the same. Group Layers and Merge
// Visible: what becomes of the clipping masks.
// (A click or a key reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

/** A layer's name in the Layers panel (a click there selects the layer, with Ctrl adds it to the selected ones). */
const row = (app: Page, name: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${name}$`) });
/** The layers, bottom to top, groups before what they hold: [name, depth in groups]. */
const tree = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.depth] as [string, number]));
const names = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => l.name));
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
/** The layers selected in the panel, by name in stack order, and the active one. */
const chosen = (app: Page) => app.evaluate(() => ({
  names: window.__photopane.app.layersPanel.selected().map(l => l.name),
  active: window.__photopane.app.doc!.active!.name,
}));
/** A layer by its name (the first one of that name, from the bottom). */
const layer = (app: Page, name: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!, name);
/** Everything Undo has to give back: the layers with all their properties, and the picture. */
const state = (app: Page) => app.evaluate(async () => {
  const pp = window.__photopane;
  await pp.settle();
  const p = pp.pixels();
  return { layers: pp.layers(), picture: { width: p.width, height: p.height, data: p.data } };
});
async function expectState(app: Page, before: Awaited<ReturnType<typeof state>>) {
  await expect.poll(async () => (await state(app)).layers).toEqual(before.layers);
  // (drawn anew in the next frame)
  await expect.poll(async () => difference((await state(app)).picture, before.picture).max).toBe(0);
}
/**
 * The state `before`, with this layer the active one: what Undo gives back of a step made from that layer's
 * right-click menu (the layers chosen for a step are selected again when it is undone, the one whose menu it came from
 * the active one).
 */
const withActive = (before: Awaited<ReturnType<typeof state>>, name: string) =>
  ({ ...before, layers: before.layers.map(l => ({ ...l, active: l.name === name })) });

/**
 * These layers selected with clicks on their names, as the user selects them: the first one, the others with Ctrl.
 * (A row clicked twice within a moment is a double click, which renames the layer: a test does not click a row it
 * clicked a moment ago, see `only`.)
 */
async function choose(app: Page, ...list: string[]) {
  await row(app, list[0]).click();
  for (const n of list.slice(1)) await row(app, n).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(async () => (await chosen(app)).names.sort()).toEqual([...list].sort());
}
/** This layer alone selected, without a click (as a click on its row selects it). */
async function only(app: Page, name: string) {
  await app.evaluate(n => window.__photopane.setActiveLayer(window.__photopane.layers().find(l => l.name === n)!.id), name);
  await expect.poll(async () => (await chosen(app)).names).toEqual([name]);
}
/** The right-click menu of a layer's row, open. */
async function openMenu(app: Page, name: string) {
  await row(app, name).click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
}
/** An item of the open right-click menu, by its label. */
const menuItem = (app: Page, label: string) => app.locator('.ctx-menu > .menu-item', { has: app.locator('.mi-label', { hasText: new RegExp(`^${label.replace(/[/()]/g, '\\$&')}$`) }) });
/** A command from the right-click menu of a layer's row. */
async function fromMenu(app: Page, name: string, label: string) {
  await openMenu(app, name);
  await expect(menuItem(app, label)).not.toHaveClass(/disabled/);
  await menuItem(app, label).click();
  await expect(app.locator('.ctx-menu')).toHaveCount(0);
}
/** Whether an item of a layer's right-click menu is available; the menu is closed again. */
async function available(app: Page, name: string, label: string) {
  await openMenu(app, name);
  await expect(menuItem(app, label)).toHaveCount(1);
  const on = !(await menuItem(app, label).getAttribute('class'))!.includes('disabled');
  await app.keyboard.press('Escape');
  await expect(app.locator('.ctx-menu')).toHaveCount(0);
  return on;
}

/** A white 120 × 40 picture with three 40 × 40 squares side by side: A red, B green, C blue. */
async function squares(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 120, height: 40 });
    await pp.addLayer({ name: 'A', x: 0, width: 40, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'B', x: 40, width: 40, fill: 'rgb(40,180,40)' });
    await pp.addLayer({ name: 'C', x: 80, width: 40, fill: 'rgb(40,40,220)' });
  });
}

/** A type layer made as the Type tool makes one: a click on the picture, the text typed, Esc. */
async function typeLayer(app: Page, x: number, y: number, text: string) {
  await app.evaluate(() => window.__photopane.setTool('text'));
  await clickAt(app, x, y);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await app.keyboard.type(text);
  await app.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  await app.evaluate(() => window.__photopane.setTool('move'));
}

test.describe('Duplicate Layer with several layers selected', () => {
  test('copies each of them, a group too, right above its original, as one step; the copies are selected after, linked as their originals were among themselves', async ({ app }) => {
    await squares(app);
    // B in a group; A and C linked with each other
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'B')!.id);
      await pp.run('groupLayers');
      for (const l of d.layers) if (l.name === 'A' || l.name === 'C') l.link = 777;
      pp.app.commit('cmd.linkLayers');
      await pp.settle();
    });
    expect(await tree(app)).toEqual([['Background', 0], ['A', 0], ['Group 1', 0], ['B', 1], ['C', 0]]);
    const before = await state(app);
    const steps = (await history(app)).index;

    await choose(app, 'A', 'Group 1', 'C');
    // (on a selected layer that is not the active one: it becomes the active one, all stay selected)
    await fromMenu(app, 'A', 'Duplicate Layer');
    await expect.poll(() => tree(app)).toEqual([
      ['Background', 0], ['A', 0], ['A copy', 0], ['Group 1', 0], ['B', 1], ['Group 1 copy', 0], ['B', 1], ['C', 0], ['C copy', 0],
    ]);
    expect(await chosen(app)).toEqual({ names: ['A copy', 'Group 1 copy', 'C copy'], active: 'A copy' });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.duplicate');
    // the copies hold the same pixels, and the picture is as it was
    const ls = await app.evaluate(() => window.__photopane.layers());
    const id = (n: string, k = 0) => ls.filter(l => l.name === n)[k].id;
    expect(await pixel(app, 20, 20, id('A copy'))).toEqual([220, 40, 40, 255]);
    expect(await pixel(app, 60, 20, id('B', 1))).toEqual([40, 180, 40, 255]);
    expect(await pixel(app, 100, 20, id('C copy'))).toEqual([40, 40, 220, 255]);
    expect(difference((await state(app)).picture, before.picture).max).toBe(0);
    // the copies of A and C linked with each other, not with A and C, which stay linked
    const link = (n: string) => ls.find(l => l.name === n)!;
    expect([link('A').link, link('C').link, link('A').linked]).toEqual([777, 777, true]);
    expect(link('A copy').linked && link('C copy').linked).toBe(true);
    expect(link('A copy').link).toBe(link('C copy').link);
    expect(link('A copy').link).not.toBe(777);
    expect(link('Group 1 copy').linked).toBe(false);

    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'A'));
    expect(await history(app)).toMatchObject({ index: steps });
  });

  test('Ctrl+J with no selection on the picture duplicates each of them too', async ({ app }) => {
    await squares(app);
    await choose(app, 'A', 'C');
    const steps = (await history(app)).index;
    await app.keyboard.press('Control+j');
    await expect.poll(() => names(app)).toEqual(['Background', 'A', 'A copy', 'B', 'C', 'C copy']);
    expect(await chosen(app)).toEqual({ names: ['A copy', 'C copy'], active: 'C copy' });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.duplicate');
  });

  test('one layer: its copy goes right above it, and a group\'s copy beside the group, not into it', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'B')!.id);
      await pp.run('groupLayers');
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'A')!.id);
    });
    const duplicate = app.locator('.layers-bottom [data-tip="Duplicate layer"]');
    await duplicate.click();
    await expect.poll(() => tree(app)).toEqual([['Background', 0], ['A', 0], ['A copy', 0], ['Group 1', 0], ['B', 1], ['C', 0]]);
    expect(await chosen(app)).toEqual({ names: ['A copy'], active: 'A copy' });

    await row(app, 'Group 1').click();
    await expect.poll(async () => (await chosen(app)).names).toEqual(['Group 1']);
    await duplicate.click();
    await expect.poll(() => tree(app)).toEqual([
      ['Background', 0], ['A', 0], ['A copy', 0], ['Group 1', 0], ['B', 1], ['Group 1 copy', 0], ['B', 1], ['C', 0],
    ]);
    expect(await chosen(app)).toEqual({ names: ['Group 1 copy'], active: 'Group 1 copy' });
  });
});

test.describe('Merge Layers', () => {
  test('the menu reads Merge Layers with several layers selected and Merge Down with one; Layer Style is unavailable then', async ({ app }) => {
    await squares(app);
    expect((await chosen(app)).names).toEqual(['C']);
    await openMenu(app, 'C');
    await expect(menuItem(app, 'Merge Down')).toHaveCount(1);
    await expect(menuItem(app, 'Merge Layers')).toHaveCount(0);
    await app.keyboard.press('Escape');

    await choose(app, 'A', 'C');
    await openMenu(app, 'A');
    await expect(menuItem(app, 'Merge Layers')).toHaveCount(1);
    await expect(menuItem(app, 'Merge Down')).toHaveCount(0);
    await expect(menuItem(app, 'Merge Layers').locator('.mi-key')).not.toBeEmpty();
    // (a style is one layer's: grey, and a click on it opens nothing)
    await expect(menuItem(app, 'Layer Style')).toHaveClass(/disabled/);
    await menuItem(app, 'Layer Style').click();
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    expect(await chosen(app)).toEqual({ names: ['A', 'C'], active: 'A' });
  });

  test('in Russian the item reads «Объединить слои» with several layers selected, «Объединить с предыдущим» with one', async ({ app }) => {
    await app.addInitScript(() => localStorage.setItem('pp.lang', 'ru'));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await squares(app);
    expect((await chosen(app)).names).toEqual(['C']);
    await openMenu(app, 'C');
    await expect(menuItem(app, 'Объединить с предыдущим')).toHaveCount(1);
    await app.keyboard.press('Escape');
    await choose(app, 'A', 'C');
    await openMenu(app, 'C');
    await expect(menuItem(app, 'Объединить слои')).toHaveCount(1);
    await expect(menuItem(app, 'Объединить с предыдущим')).toHaveCount(0);
  });

  test('merges the selected layers into the bottom one with their blend modes, opacity, masks and style, in place of the top one, as one step; Undo gives back exactly what there was', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      // A: all over, labelled red, linked with the background; X (not merged): black at the left, over A;
      // B: multiplied at half opacity; C: green with a blue colour overlay, hidden by its mask from 60 to 80
      await pp.addLayer({ name: 'A', fill: 'rgb(200,100,50)', color: 'red' });
      await pp.addLayer({ name: 'X', width: 20, fill: '#000' });
      await pp.addLayer({ name: 'B', x: 20, width: 60, fill: 'rgb(128,128,255)', blend: 'multiply', opacity: 0.5 });
      await pp.addLayer({ name: 'C', x: 40, width: 80, fill: 'rgb(0,200,0)', effects: { colorOverlay: [{ enabled: true, color: { r: 0, g: 0, b: 255 }, opacity: 1, blend: 'normal' }] } });
      const d = pp.app.doc!, c = d.active!;
      c.addMask(d.width, d.height, 255).ctx.clearRect(60, 0, 20, 40);
      for (const l of d.layers) if (l.name === 'A' || l.name === 'Background') l.link = 555;
      c.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    });
    expectColor(await pixel(app, 10, 20), [0, 0, 0, 255]);
    const before = await state(app);
    const steps = (await history(app)).index;

    await choose(app, 'A', 'B', 'C');
    await app.keyboard.press('Control+e');
    await expect.poll(() => names(app)).toEqual(['Background', 'X', 'A']);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.mergeLayers');
    expect(await chosen(app)).toEqual({ names: ['A'], active: 'A' });
    const a = await layer(app, 'A');
    expect(a).toMatchObject({ kind: 'raster', color: 'red', link: 555, linked: true, opacity: 1, blend: 'normal', fillOpacity: 1, mask: null, clipped: false });
    expect(a.effects.colorOverlay.some(f => f.enabled)).toBe(false);
    // (in A's place before, above X now: X is covered)
    expectColor(await pixel(app, 10, 20), [200, 100, 50, 255]);
    expectColor(await pixel(app, 30, 20), [150, 75, 50, 255], 3, 'B multiplied at 50 %');
    expectColor(await pixel(app, 50, 20), [0, 0, 255, 255], 2, 'C with its overlay');
    expectColor(await pixel(app, 70, 20), [150, 75, 50, 255], 3, 'C hidden by its mask');
    expectColor(await pixel(app, 100, 20), [0, 0, 255, 255]);
    // the merged pixels are the layer's own
    expectColor(await pixel(app, 30, 20, a.id), [150, 75, 50, 255], 3);
    expectColor(await pixel(app, 50, 20, a.id), [0, 0, 255, 255]);

    await app.keyboard.press('Control+z');
    await expectState(app, before);
    expect(await history(app)).toMatchObject({ index: steps });
  });

  // Merge Down's own rules (the result is the lower layer, keeping its opacity and blend mode; a layer clipped to it
  // stays within it; two layers clipped to a third are drawn as they are and the result stays clipped) hold for two
  // layers merged with Merge Layers as well
  for (const how of ['plain', 'upper clipped to the lower', 'both clipped to a layer below'] as const) {
    test(`two layers next to each other merged with Merge Layers give exactly what Merge Down gives: ${how}`, async ({ app }) => {
      await app.evaluate(async how => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 120, height: 40 });
        if (how === 'both clipped to a layer below') await pp.addLayer({ name: 'Z', x: 10, width: 70, fill: 'rgb(90,90,90)' });
        await pp.addLayer({ name: 'Lower', x: 20, width: 60, fill: 'rgb(200,120,40)', opacity: 0.6, blend: 'screen', clipped: how === 'both clipped to a layer below', effects: { stroke: [{ enabled: true, size: 3, color: { r: 0, g: 0, b: 160 } }] } });
        await pp.addLayer({ name: 'Upper', x: 50, width: 70, fill: 'rgb(30,160,200)', opacity: 0.7, blend: 'multiply', clipped: how !== 'plain' });
        const d = pp.app.doc!;
        d.layers.find(l => l.name === 'Lower')!.addMask(d.width, d.height, 255).ctx.clearRect(20, 0, 10, 20);
        pp.app.commit('h.layerProps');
        await pp.settle();
      }, how);
      const merged = () => app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.settle();
        const p = pp.pixels(), own = pp.pixels({ layer: pp.layer().id });
        return { layers: pp.layers(), picture: { width: p.width, height: p.height, data: p.data }, own: { width: own.width, height: own.height, data: own.data } };
      });
      // Merge Down with Upper alone selected (as it is, the last one added)
      expect((await chosen(app)).names).toEqual(['Upper']);
      await app.keyboard.press('Control+e');
      await expect.poll(async () => (await names(app)).includes('Upper')).toBe(false);
      const down = await merged();
      expect((await history(app)).steps.at(-1)).toBe('cmd.mergeDown');
      await app.keyboard.press('Control+z');
      await expect.poll(async () => (await names(app)).includes('Upper')).toBe(true);
      // Merge Layers with both selected
      await choose(app, 'Lower', 'Upper');
      await fromMenu(app, 'Upper', 'Merge Layers');
      await expect.poll(async () => (await names(app)).includes('Upper')).toBe(false);
      const layers = await merged();
      expect((await history(app)).steps.at(-1)).toBe('cmd.mergeLayers');
      expect(layers.layers).toEqual(down.layers);
      expect(difference(layers.picture, down.picture).max).toBe(0);
      expect(difference(layers.own, down.own).max).toBe(0);
    });
  }

  test('three layers clipped to a layer left out are drawn as they are, none within another, and the merged one stays clipped to it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      await pp.addLayer({ name: 'Z', width: 60, fill: 'rgb(90,90,90)' });
      await pp.addLayer({ name: 'L1', x: 10, width: 20, fill: 'rgb(220,40,40)', clipped: true });
      await pp.addLayer({ name: 'L2', x: 20, width: 30, fill: 'rgb(40,180,40)', clipped: true });
      await pp.addLayer({ name: 'L3', x: 40, width: 50, fill: 'rgb(40,40,220)', clipped: true });
    });
    await choose(app, 'L1', 'L2', 'L3');
    await app.keyboard.press('Control+e');
    await expect.poll(() => names(app)).toEqual(['Background', 'Z', 'L1']);
    const l1 = await layer(app, 'L1');
    expect(l1.clipped).toBe(true);
    expectColor(await pixel(app, 15, 20, l1.id), [220, 40, 40, 255]);
    expectColor(await pixel(app, 25, 20, l1.id), [40, 180, 40, 255]);
    expectColor(await pixel(app, 45, 20, l1.id), [40, 40, 220, 255]);
    expectColor(await pixel(app, 80, 20, l1.id), [40, 40, 220, 255]);
    // (shown only where Z is)
    expectColor(await pixel(app, 45, 20), [40, 40, 220, 255]);
    expect(await pixel(app, 80, 20)).toEqual([255, 255, 255, 255]);
  });

  test('a group among them is merged as it shows, with what it holds; a group at the bottom becomes a pixel layer under its name', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      await pp.addLayer({ name: 'A', fill: 'rgb(200,200,200)' });
      await pp.addLayer({ name: 'P', width: 60, fill: 'rgb(255,0,0)' });
      await pp.addLayer({ name: 'T', x: 60, width: 60, fill: 'rgb(0,255,0)' });
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'P')!.id);
      await pp.run('groupLayers');
      await pp.setLayer(undefined, { opacity: 0.5, color: 'green' });
    });
    expect(await tree(app)).toEqual([['Background', 0], ['A', 0], ['Group 1', 0], ['P', 1], ['T', 0]]);
    const before = await state(app);

    // in the middle: drawn at its opacity over A
    await choose(app, 'A', 'Group 1', 'T');
    await fromMenu(app, 'T', 'Merge Layers');
    await expect.poll(() => tree(app)).toEqual([['Background', 0], ['A', 0]]);
    const a = await layer(app, 'A');
    expect(a).toMatchObject({ kind: 'raster', opacity: 1 });
    expectColor(await pixel(app, 30, 20, a.id), [228, 100, 100, 255], 2, 'red at 50 % over the grey');
    expectColor(await pixel(app, 90, 20, a.id), [0, 255, 0, 255]);
    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'T'));

    // at the bottom: a pixel layer named after the group, with its label and its opacity (as the lower layer's opacity
    // is kept by Merge Down), holding the group as it is drawn and T over it
    await choose(app, 'Group 1', 'T');
    await fromMenu(app, 'T', 'Merge Layers');
    await expect.poll(() => tree(app)).toEqual([['Background', 0], ['A', 0], ['Group 1', 0]]);
    const g = await layer(app, 'Group 1');
    expect(g).toMatchObject({ kind: 'raster', opacity: 0.5, blend: 'normal', color: 'green', active: true });
    expectColor(await pixel(app, 30, 20, g.id), [255, 0, 0, 255]);
    expectColor(await pixel(app, 90, 20, g.id), [0, 255, 0, 255]);
    expectColor(await pixel(app, 30, 20), [228, 100, 100, 255], 2);
    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'T'));
  });

  test('a layer clipped to one merged with it stays within it; a type layer at the bottom is rasterized', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 40 }));
    await typeLayer(app, 4, 30, 'Hi');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'A', x: 40, width: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', fill: 'rgb(40,40,220)', clipped: true });
    });
    const text = await pixels(app, (await layer(app, 'Hi')).id);
    await choose(app, 'Hi', 'A', 'B');
    await app.keyboard.press('Control+e');
    await expect.poll(() => names(app)).toEqual(['Background', 'Hi']);
    const hi = await layer(app, 'Hi');
    expect(hi).toMatchObject({ kind: 'raster', text: null });
    // B only where A is: the left of the picture keeps the type's pixels alone, the middle is blue, the right empty
    expectColor(await pixel(app, 60, 20, hi.id), [40, 40, 220, 255]);
    expect((await pixel(app, 100, 20, hi.id))[3]).toBe(0);
    const own = await pixels(app, hi.id), w = own.width;
    let same = true, inked = 0;
    for (let y = 0; y < own.height; y++) for (let x = 0; x < 40; x++) {
      const i = (y * w + x) * 4;
      if (text.data[i + 3]) inked++;
      for (let k = 0; k < 4; k++) if (Math.abs(own.data[i + k] - text.data[i + k]) > 1) same = false;
    }
    expect(inked, 'the type has pixels there').toBeGreaterThan(20);
    expect(same, 'the type\'s pixels kept').toBe(true);
  });

  test('with a hidden layer among them nothing is merged, and the reason is shown', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'B')!.id, { visible: false }); });
    const steps = (await history(app)).index;
    await choose(app, 'A', 'B', 'C');
    await fromMenu(app, 'C', 'Merge Layers');
    await expect.poll(() => app.evaluate(() => window.__photopane.toasts().map(t => t.text))).toContain('Only visible layers can be merged');
    expect(await names(app)).toEqual(['Background', 'A', 'B', 'C']);
    expect(await history(app)).toMatchObject({ index: steps });
  });

  test('with a layer of a hidden group among them nothing is merged either, and its pixels stay out of sight', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'B')!.id);
      await pp.run('groupLayers');
      await pp.setLayer(undefined, { visible: false });
    });
    await expect.poll(() => pixel(app, 60, 20)).toEqual([255, 255, 255, 255]);
    const before = await state(app);
    const steps = (await history(app)).index;
    await choose(app, 'B', 'C');
    await app.keyboard.press('Control+e');
    await expect.poll(() => app.evaluate(() => window.__photopane.toasts().map(t => t.text))).toContain('Only visible layers can be merged');
    expect(await tree(app)).toEqual([['Background', 0], ['A', 0], ['Group 1', 0], ['B', 1], ['C', 0]]);
    expect(await history(app)).toMatchObject({ index: steps });
    expect(difference((await state(app)).picture, before.picture).max).toBe(0);
  });

  test('layers clipped to the bottom one and left out move along with it and stay clipped to it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      await pp.addLayer({ name: 'B', x: 20, width: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'X', width: 40, fill: 'rgb(40,40,220)', clipped: true });
      await pp.addLayer({ name: 'C', x: 40, width: 80, fill: 'rgb(40,180,40)', clipped: true });
    });
    const before = await state(app);
    await choose(app, 'B', 'C');
    await app.keyboard.press('Control+e');
    await expect.poll(() => names(app)).toEqual(['Background', 'B', 'X']);
    expect((await layer(app, 'X')).clipped).toBe(true);
    // the picture as it was: X on B only, C (merged into B) only where B was
    await expect.poll(async () => difference((await state(app)).picture, before.picture).max).toBe(0);
    expect(await pixel(app, 10, 20)).toEqual([255, 255, 255, 255]);
    expectColor(await pixel(app, 30, 20), [40, 40, 220, 255]);
    expectColor(await pixel(app, 50, 20), [40, 180, 40, 255]);
    await app.keyboard.press('Control+z');
    await expectState(app, before);
  });
});

test.describe('Create / Release Clipping Mask with several layers selected', () => {
  test('clips each of them that can be clipped, then releases them all, each as one step; a layer at the bottom of its group is left as it is', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      await pp.addLayer({ name: 'A', x: 20, width: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', fill: 'rgb(40,40,220)' });
      await pp.addLayer({ name: 'C', width: 40, fill: 'rgb(40,180,40)' });
    });
    const clipped = () => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.clipped]));
    const before = await state(app);
    const steps = (await history(app)).index;

    // the background alone has nothing to clip to
    await only(app, 'Background');
    expect(await available(app, 'Background', 'Create / Release Clipping Mask')).toBe(false);

    await choose(app, 'Background', 'B', 'C');
    await fromMenu(app, 'B', 'Create / Release Clipping Mask');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', true], ['C', true]]);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.clipMask');
    // B and C show only where A is: C over B from 20 to 40, B from 40 to 60, nothing else
    await expect.poll(() => pixel(app, 10, 20)).toEqual([255, 255, 255, 255]);
    expectColor(await pixel(app, 30, 20), [40, 180, 40, 255]);
    expectColor(await pixel(app, 50, 20), [40, 40, 220, 255]);
    expect(await pixel(app, 80, 20)).toEqual([255, 255, 255, 255]);
    const afterClip = await state(app);

    // all of those that can be are clipped: the key releases them all
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', false], ['C', false]]);
    expect(await history(app)).toMatchObject({ index: steps + 2 });
    expectColor(await pixel(app, 10, 20), [40, 180, 40, 255]);
    expectColor(await pixel(app, 80, 20), [40, 40, 220, 255]);

    await app.keyboard.press('Control+z');
    await expectState(app, afterClip);
    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'B'));
  });

  test('the lowest of them stays the base: the others are clipped to it, then released, and it is left as it is', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      await pp.addLayer({ name: 'P', x: 80, width: 40, fill: 'rgb(90,90,90)' });
      await pp.addLayer({ name: 'S', x: 20, width: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'T', fill: 'rgb(40,40,220)' });
    });
    const clipped = () => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.clipped]));
    await choose(app, 'T', 'S');
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['P', false], ['S', false], ['T', true]]);
    // T only where S is
    expect(await pixel(app, 10, 20)).toEqual([255, 255, 255, 255]);
    expectColor(await pixel(app, 30, 20), [40, 40, 220, 255]);
    expectColor(await pixel(app, 100, 20), [90, 90, 90, 255]);
    await fromMenu(app, 'T', 'Create / Release Clipping Mask');
    await expect.poll(clipped).toEqual([['Background', false], ['P', false], ['S', false], ['T', false]]);
  });

  test('with only some of the others clipped, all of them are clipped; one layer is clipped and released as before', async ({ app }) => {
    await squares(app);
    const clipped = () => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.clipped]));
    await only(app, 'B');
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', true], ['C', false]]);
    await choose(app, 'C', 'A', 'B');
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', true], ['C', true]]);
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', false], ['C', false]]);
    await only(app, 'C');
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', false], ['C', true]]);
    await app.keyboard.press('Control+Alt+g');
    await expect.poll(clipped).toEqual([['Background', false], ['A', false], ['B', false], ['C', false]]);
  });
});

test.describe('Group Layers and clipping masks', () => {
  /** Bottom to top: Small (the left end), Base (the middle), P1 and P2 (all over) clipped to Base, Top (the right end). */
  const stack = (app: Page) => app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 120, height: 40 });
    await pp.addLayer({ name: 'Small', x: 0, width: 20, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'Base', x: 40, width: 40, fill: 'rgb(40,180,40)' });
    await pp.addLayer({ name: 'P1', width: 120, height: 20, fill: 'rgb(40,40,220)', clipped: true });
    await pp.addLayer({ name: 'P2', y: 20, width: 120, height: 20, fill: 'rgb(220,200,40)', clipped: true });
    await pp.addLayer({ name: 'Top', x: 100, width: 20, fill: 'rgb(90,90,90)' });
  });
  const marks = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => '  '.repeat(l.depth) + l.name + (l.clipped ? '*' : '')));

  test('the base grouped with a layer above the mask releases the layers left behind: they are seen whole, not cut to the layer under them; one step, Undo gives it back', async ({ app }) => {
    await stack(app);
    const before = await state(app), steps = (await history(app)).index;
    await choose(app, 'Top', 'Base');
    await app.keyboard.press('Control+g');
    await expect.poll(() => marks(app)).toEqual(['Background', 'Small', 'P1', 'P2', 'Group 1', '  Base', '  Top']);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.groupLayers');
    await expect.poll(() => pixel(app, 30, 10)).toEqual([40, 40, 220, 255]);
    expect(await pixel(app, 30, 30)).toEqual([220, 200, 40, 255]);
    expect(await pixel(app, 60, 10)).toEqual([40, 180, 40, 255]);
    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'Base'));
  });

  test('the base grouped with the upper one of the layers clipped to it: that one stays clipped to it in the group, the one left under the group is released', async ({ app }) => {
    await stack(app);
    await choose(app, 'P2', 'Base');
    await app.keyboard.press('Control+g');
    await expect.poll(() => marks(app)).toEqual(['Background', 'Small', 'P1', 'Group 1', '  Base', '  P2*', 'Top']);
    await expect.poll(() => pixel(app, 30, 10)).toEqual([40, 40, 220, 255]);
    expect(await pixel(app, 30, 30)).toEqual([255, 255, 255, 255]);
    expect(await pixel(app, 60, 30)).toEqual([220, 200, 40, 255]);
  });

  for (const [what, take, result] of [
    ['alone', ['Base'], ['Background', 'Small', 'Group 1', '  Base', 'P1*', 'P2*', 'Top']],
    ['with the lower one of the layers clipped to it', ['Base', 'P1'], ['Background', 'Small', 'Group 1', '  Base', '  P1*', 'P2*', 'Top']],
    ['with all the layers clipped to it', ['Base', 'P1', 'P2'], ['Background', 'Small', 'Group 1', '  Base', '  P1*', '  P2*', 'Top']],
  ] as const) {
    test(`the base grouped ${what}: every layer stays clipped, those left to the group, and the picture is as it was`, async ({ app }) => {
      await stack(app);
      const before = await state(app);
      await choose(app, ...take);
      await app.keyboard.press('Control+g');
      await expect.poll(() => marks(app)).toEqual(result);
      expect(difference((await state(app)).picture, before.picture).max).toBe(0);
    });
  }
});

test.describe('Merge Visible and clipping masks', () => {
  const marks = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => l.name + (l.clipped ? '*' : '') + (l.visible ? '' : ' hidden')));

  test('layers clipped to a hidden one stay with it, clipped, and are seen again with it; one step, Undo gives everything back', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40 });
      await pp.addLayer({ name: 'Shape', x: 40, width: 40, fill: 'rgb(40,180,40)', visible: false });
      await pp.addLayer({ name: 'P1', width: 60, fill: 'rgb(40,40,220)', clipped: true });
      await pp.addLayer({ name: 'P2', x: 60, width: 60, fill: 'rgb(220,200,40)', clipped: true });
      await pp.addLayer({ name: 'Top', x: 100, width: 20, fill: 'rgb(90,90,90)' });
    });
    const before = await state(app), steps = (await history(app)).index;
    await app.keyboard.press('Control+Shift+e');
    await expect.poll(() => marks(app)).toEqual(['Layer 1', 'Shape hidden', 'P1*', 'P2*']);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.mergeVisible');
    expect(difference((await state(app)).picture, before.picture).max).toBe(0);
    await app.evaluate(() => window.__photopane.setLayer(window.__photopane.layers().find(l => l.name === 'Shape')!.id, { visible: true }));
    expect(await pixel(app, 50, 20)).toEqual([40, 40, 220, 255]);
    expect(await pixel(app, 70, 20)).toEqual([220, 200, 40, 255]);
    expect(await pixel(app, 20, 20)).toEqual([255, 255, 255, 255]);
    await app.keyboard.press('Control+z');
    await app.keyboard.press('Control+z');
    await expectState(app, before);
  });

  test('random pictures of groups, clipping masks and hidden layers look the same after it, and no layer that was not seen is gone', async ({ app }) => {
    test.setTimeout(120_000);
    const r = await app.evaluate(async () => {
      const pp = window.__photopane, { Layer, newRasterLayer } = pp.internals;
      type L = InstanceType<typeof Layer>;
      let seed = 7;
      const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
      const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), pick = <T,>(l: readonly T[]) => l[int(0, l.length - 1)], chance = (p: number) => rnd() < p;
      const W = 60, H = 40;
      const put = (l: L, into: L) => {
        into.children.push(l); l.parent = into;
        l.clipped = chance(0.5); l.visible = chance(0.65); l.opacity = pick([1, 1, 0.6]);
        l.blend = pick(['normal', 'normal', 'multiply', 'screen', 'difference'] as const);
        if (l.isGroup && chance(0.5)) l.blend = 'pass-through';
        if (chance(0.15)) Object.assign(l.effects.stroke[0], { enabled: true, size: 3 });
        if (chance(0.2)) l.addMask(W, H, 255).ctx.clearRect(int(0, 40), int(0, 20), 20, 20);
      };
      const fill = (into: L, depth: number, n: number) => {
        for (; n > 0; n--) {
          if (depth && chance(0.3)) { const g = new Layer('group', 'G'); fill(g, depth - 1, int(1, 3)); put(g, into); continue; }
          const l = newRasterLayer('L', int(15, 60), int(15, 40), int(-10, 40), int(-10, 25)), g = l.content.ctx;
          g.fillStyle = `rgba(${int(0, 255)},${int(0, 255)},${int(0, 255)},${pick([1, 1, 0.5])})`;
          g.beginPath(); g.ellipse(l.canvas.width / 2, l.canvas.height / 2, l.canvas.width / 2, l.canvas.height / 2, 0, 0, 7); g.fill();
          put(l, into);
        }
      };
      const out = { worst: 0, gone: 0, kept: 0, moved: 0 };
      for (let i = 0; i < 60; i++) {
        await pp.newDocument({ width: W, height: H, background: chance(0.5) ? '#ffffff' : null });
        const d = pp.app.doc!;
        fill(d.root, 2, int(3, 8));
        d.setActive(d.root.children[0]); d.invalidate();
        // (not seen: hidden, or clipped to a hidden one)
        const kids = [...d.root.children], base = (l: L) => { let k = kids.indexOf(l); while (k > 0 && kids[k].clipped) k--; return kids[k]; };
        const unseen = kids.filter(l => !l.visible || !base(l).visible), on = unseen.filter(l => l.clipped && !base(l).visible).map(l => [l, base(l)] as const);
        const before = pp.pixels().data;
        await pp.run('mergeVisible');
        const after = pp.pixels().data, now = d.root.children;
        for (let k = 0; k < after.length; k += 4) for (let c = 0; c < 4; c++) out.worst = Math.max(out.worst, c === 3 ? Math.abs(after[k + 3] - before[k + 3]) : Math.abs(after[k + c] * after[k + 3] - before[k + c] * before[k + 3]) / 255);
        out.kept += unseen.length;
        out.gone += unseen.filter(l => !now.includes(l)).length;
        for (const [l, b] of on) { let k = now.indexOf(l); while (k > 0 && now[k].clipped) k--; if (now[k] !== b) out.moved++; }
      }
      return out;
    });
    expect(r).toMatchObject({ gone: 0, moved: 0 });
    expect(r.kept).toBeGreaterThan(100);
    expect(r.worst).toBeLessThanOrEqual(1.5);
  });
});

test.describe('Clear Layer Style and Rasterize with several layers selected', () => {
  test('Clear Layer Style clears the style of each of them that has one, as one step; it is available when one of them has one', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => {
      const pp = window.__photopane, id = (n: string) => pp.layers().find(l => l.name === n)!.id;
      await pp.setLayer(id('A'), { fillOpacity: 0.5 });
      await pp.setLayer(id('C'), { effects: { stroke: [{ enabled: true, size: 6, position: 'outside', color: { r: 0, g: 0, b: 0 } }] } });
    });
    // (C's stroke goes out over B)
    expectColor(await pixel(app, 77, 20), [0, 0, 0, 255]);
    expectColor(await pixel(app, 20, 20), [238, 148, 148, 255], 2, 'A at half its fill');
    const before = await state(app);
    const steps = (await history(app)).index;
    await only(app, 'B');
    expect(await available(app, 'B', 'Clear Layer Style')).toBe(false);

    await choose(app, 'A', 'B', 'C');
    await fromMenu(app, 'B', 'Clear Layer Style');
    await expect.poll(() => layer(app, 'A')).toMatchObject({ fillOpacity: 1 });
    expect((await layer(app, 'C')).effects.stroke.some(f => f.enabled)).toBe(false);
    expect((await layer(app, 'B')).effects).toEqual(before.layers.find(l => l.name === 'B')!.effects);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.clearStyle');
    await expect.poll(() => pixel(app, 77, 20)).toEqual([40, 180, 40, 255]);
    expect(await pixel(app, 20, 20)).toEqual([220, 40, 40, 255]);

    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'B'));
  });

  test('Rasterize rasterizes each of them that is a type layer, as one step; it is available when one of them is one', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 320, height: 120 });
      await pp.addLayer({ name: 'P', x: 280, width: 40, fill: 'rgb(220,40,40)' });
    });
    await typeLayer(app, 4, 50, 'One');
    await typeLayer(app, 150, 110, 'Two');
    const kinds = () => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.kind, l.text]));
    expect(await kinds()).toEqual([['Background', 'raster', null], ['P', 'raster', null], ['One', 'text', 'One'], ['Two', 'text', 'Two']]);
    const before = await state(app);
    const steps = (await history(app)).index;
    await only(app, 'P');
    expect(await available(app, 'P', 'Rasterize')).toBe(false);

    await choose(app, 'One', 'P', 'Two');
    await fromMenu(app, 'P', 'Rasterize');
    await expect.poll(kinds).toEqual([['Background', 'raster', null], ['P', 'raster', null], ['One', 'raster', null], ['Two', 'raster', null]]);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.rasterize');
    expect(difference((await state(app)).picture, before.picture).max).toBe(0);

    await app.keyboard.press('Control+z');
    await expectState(app, withActive(before, 'P'));
  });
});
