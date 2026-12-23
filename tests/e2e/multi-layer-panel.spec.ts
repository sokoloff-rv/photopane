import { test, expect, pixel } from './helpers';
import type { Page, Locator } from '@playwright/test';

// The Layers panel with several layers selected (Ctrl+click, Shift+click): its folder button groups them, a selected
// layer dragged onto its buttons or within its list takes the others along, a group's right-click menu can group them,
// and the blend mode, opacity and lock at its top set every one of them; each as one History step.
// (A click or a key reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

/** A layer's name in the Layers panel (a click there selects the layer, with Ctrl adds it to the selected ones). */
const name = (app: Page, n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
/** A layer's row in the Layers panel. */
const row = (app: Page, n: string) => app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${n}$`) }) });
/** A button at the bottom of the Layers panel, by its tooltip. */
const button = (app: Page, tip: string) => app.locator(`.layers-bottom button[data-tip="${tip}"]`);
/** The layers, bottom to top, groups before what they hold: names indented by depth. */
const tree = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => '  '.repeat(l.depth) + l.name));
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
/** The layers selected in the panel, by name in stack order, and the active one. */
const chosen = (app: Page) => app.evaluate(() => ({
  names: window.__photopane.app.layersPanel.chosen(window.__photopane.app.doc).map(l => l.name),
  active: window.__photopane.app.doc!.active!.name,
}));
const layer = (app: Page, n: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!, n);

/**
 * These layers selected with clicks on their names, as the user selects them: the first one, the others with Ctrl (the
 * last one clicked is the active one). (A row clicked twice within a moment is a double click, which renames the
 * layer: `only` selects one without a click.)
 */
async function choose(app: Page, ...list: string[]) {
  await name(app, list[0]).click();
  for (const n of list.slice(1)) await name(app, n).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(async () => (await chosen(app)).names.sort()).toEqual([...list].sort());
  await rest(app);
}
/** The panel drawn anew for what was done, a frame later: its fields are made again, and one typed into before that is gone. */
const rest = (app: Page) => app.evaluate(() => window.__photopane.settle());
async function only(app: Page, n: string) {
  await app.evaluate(n => window.__photopane.setActiveLayer(window.__photopane.layers().find(l => l.name === n)!.id), n);
  await expect.poll(async () => (await chosen(app)).names).toEqual([n]);
}

/** A white 200 × 40 picture with four 40 × 40 squares side by side, bottom to top: A red, B green, C blue, D yellow. */
async function squares(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 200, height: 40 });
    await pp.addLayer({ name: 'A', x: 0, width: 40, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'B', x: 50, width: 40, fill: 'rgb(40,180,40)' });
    await pp.addLayer({ name: 'C', x: 100, width: 40, fill: 'rgb(40,40,220)' });
    await pp.addLayer({ name: 'D', x: 150, width: 40, fill: 'rgb(220,220,40)' });
  });
}
/** This layer put into a new group of its own (Group 1, 2…), as Ctrl+G does, and nothing selected but the group. */
async function groupOf(app: Page, n: string) {
  await only(app, n);
  await app.evaluate(() => window.__photopane.run('groupLayers'));
}

/** The row's name dragged (HTML drag and drop, as the mouse does it) onto `to`: at its top or bottom edge, or its middle. */
async function dragTo(app: Page, from: string, to: Locator, at: 'top' | 'middle' | 'bottom' = 'middle') {
  // (the panel drawn anew after the clicks that selected the layers, so its rows stay put meanwhile)
  await app.evaluate(() => window.__photopane.settle());
  const box = (await to.boundingBox())!;
  await name(app, from).dragTo(to, { targetPosition: { x: box.width / 2, y: box.height * (at === 'top' ? 0.2 : at === 'bottom' ? 0.8 : 0.5) } });
}

/** One step more in History than `steps`, labelled so. */
async function oneStep(app: Page, steps: number, label: string) {
  await expect.poll(async () => (await history(app)).index).toBe(steps + 1);
  expect((await history(app)).steps.at(-1)).toBe(label);
}

test.describe('the folder button with several layers selected', () => {
  test('puts them into a new group, in their order, as one step; with one layer it makes an empty group', async ({ app }) => {
    await squares(app);
    const before = await tree(app), steps = (await history(app)).index;
    await choose(app, 'A', 'C');
    await expect(button(app, 'Group layers')).toHaveCount(1);
    await button(app, 'Group layers').click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'B', 'Group 1', '  A', '  C', 'D']);
    await oneStep(app, steps, 'cmd.groupLayers');
    expect(await chosen(app)).toEqual({ names: ['Group 1'], active: 'Group 1' });
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(before);

    // one layer selected: a new empty group above it (numbered after the groups there are now: the one undone gave
    // its number back)
    await only(app, 'B');
    await expect(button(app, 'Group layers')).toHaveCount(0);
    await button(app, 'New group').click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'Group 1', 'C', 'D']);
  });

  test('in Russian its tooltip reads «Сгруппировать слои» with several layers selected, «Новая группа» with one', async ({ app }) => {
    await app.addInitScript(() => localStorage.setItem('pp.lang', 'ru'));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await squares(app);
    await expect(button(app, 'Новая группа')).toHaveCount(1);
    await choose(app, 'A', 'B');
    await expect(button(app, 'Сгруппировать слои')).toHaveCount(1);
    await expect(button(app, 'Новая группа')).toHaveCount(0);
  });
});

test.describe('a selected layer dragged onto the buttons at the bottom of the panel', () => {
  // (A is dragged: one of the selected layers, not the active one, which is C, clicked last)
  const cases: [string, string, string[], string][] = [
    ['Group layers', 'into a new group', ['Background', 'B', 'Group 1', '  A', '  C', 'D'], 'cmd.groupLayers'],
    ['Duplicate layer', 'onto Duplicate', ['Background', 'A', 'A copy', 'B', 'C', 'C copy', 'D'], 'cmd.duplicate'],
    ['New layer', 'onto New Layer', ['Background', 'A', 'A copy', 'B', 'C', 'C copy', 'D'], 'cmd.duplicate'],
    ['Delete layer', 'onto the bin', ['Background', 'B', 'D'], 'cmd.deleteLayer'],
  ];
  for (const [tip, how, want, label] of cases) {
    test(`${how}: takes every selected layer along, as one step; Undo brings back what there was`, async ({ app }) => {
      await squares(app);
      const before = await tree(app), steps = (await history(app)).index;
      await choose(app, 'A', 'C');
      await dragTo(app, 'A', button(app, tip));
      await expect.poll(() => tree(app)).toEqual(want);
      await oneStep(app, steps, label);
      await app.keyboard.press('Control+z');
      await expect.poll(() => tree(app)).toEqual(before);
    });
  }

  test('copies dragged onto Duplicate are selected after, the copy of the layer dragged the active one', async ({ app }) => {
    await squares(app);
    await choose(app, 'A', 'C');
    await dragTo(app, 'A', button(app, 'Duplicate layer'));
    await expect.poll(() => chosen(app)).toEqual({ names: ['A copy', 'C copy'], active: 'A copy' });
  });

  test('a layer that is not selected goes alone, and the selection is that layer', async ({ app }) => {
    await squares(app);
    await choose(app, 'A', 'C');
    await dragTo(app, 'B', button(app, 'Group layers'));
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', 'C', 'D']);
  });
});

test.describe('several selected layers dragged in the list', () => {
  test('go above or below another layer together, in their order, as one step', async ({ app }) => {
    await squares(app);
    const before = await tree(app), steps = (await history(app)).index;
    await choose(app, 'A', 'B');
    // (dragged by the one that is not the active one)
    await dragTo(app, 'A', row(app, 'D'), 'top');
    await expect.poll(() => tree(app)).toEqual(['Background', 'C', 'D', 'A', 'B']);
    await oneStep(app, steps, 'h.reorder');
    // they stay selected
    expect((await chosen(app)).names).toEqual(['A', 'B']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(before);

    // layers apart, dragged above the bottom layer and then below it: together, A first
    await choose(app, 'A', 'C');
    await dragTo(app, 'C', row(app, 'Background'), 'top');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'C', 'B', 'D']);
    await dragTo(app, 'A', row(app, 'Background'), 'bottom');
    await expect.poll(() => tree(app)).toEqual(['A', 'C', 'Background', 'B', 'D']);
  });

  test('go into a group together, at its top, in their order; a group is not dropped into itself', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'D');
    await choose(app, 'A', 'B');
    const steps = (await history(app)).index;
    await dragTo(app, 'B', row(app, 'Group 1'), 'middle');
    await expect.poll(() => tree(app)).toEqual(['Background', 'C', 'Group 1', '  D', '  A', '  B']);
    await oneStep(app, steps, 'h.reorder');

    // the group and C dragged onto a layer inside the group: no place there, nothing moves, no step
    await choose(app, 'C', 'Group 1');
    await dragTo(app, 'C', row(app, 'A'), 'top');
    await dragTo(app, 'Group 1', row(app, 'D'), 'bottom');
    await app.evaluate(() => window.__photopane.settle());
    expect(await tree(app)).toEqual(['Background', 'C', 'Group 1', '  D', '  A', '  B']);
    expect((await history(app)).index).toBe(steps + 1);
  });

  test('a layer that is not selected is moved alone; the selection stays', async ({ app }) => {
    await squares(app);
    await choose(app, 'A', 'B');
    await dragTo(app, 'C', row(app, 'D'), 'top');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'D', 'C']);
    expect((await chosen(app)).names).toEqual(['A', 'B']);
  });
});

test.describe('the right-click menu of a group among several selected layers', () => {
  /** The labels of the open right-click menu's items. */
  const items = (app: Page) => app.locator('.ctx-menu > .menu-item .mi-label').allTextContents();

  test('has Group Layers, which groups them all, and Ungroup Layers, which takes every selected group apart; each one step', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'B');
    await groupOf(app, 'D');
    expect(await tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', 'C', 'Group 2', '  D']);
    // one group alone: Ungroup only, as before
    await name(app, 'Group 1').click({ button: 'right' });
    await expect(app.locator('.ctx-menu')).toBeVisible();
    expect(await items(app)).toContain('Ungroup Layers');
    expect(await items(app)).not.toContain('Group Layers');
    await app.keyboard.press('Escape');

    await choose(app, 'A', 'Group 2', 'Group 1');
    let steps = (await history(app)).index;
    await name(app, 'Group 1').click({ button: 'right' });
    await expect(app.locator('.ctx-menu')).toBeVisible();
    expect(await items(app)).toEqual(expect.arrayContaining(['Group Layers', 'Ungroup Layers']));
    await app.locator('.ctx-menu > .menu-item', { hasText: /^Group Layers/ }).click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'C', 'Group 3', '  A', '  Group 1', '    B', '  Group 2', '    D']);
    await oneStep(app, steps, 'cmd.groupLayers');
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', 'C', 'Group 2', '  D']);

    // Ungroup: both groups taken apart, what they held selected after
    await choose(app, 'A', 'Group 2', 'Group 1');
    steps = (await history(app)).index;
    await name(app, 'Group 1').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item', { hasText: /^Ungroup Layers/ }).click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    await oneStep(app, steps, 'cmd.ungroup');
    expect(await chosen(app)).toEqual({ names: ['A', 'B', 'D'], active: 'B' });
  });
});

test.describe('Ungroup with several layers selected', () => {
  test('a selected group inside another selected group is taken apart too, as one step', async ({ app }) => {
    await squares(app);
    // Group 2 (with B) inside Group 1 (with A)
    await groupOf(app, 'B');
    await choose(app, 'A', 'Group 1');
    await app.keyboard.press('Control+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Group 2', '  A', '  Group 1', '    B', 'C', 'D']);
    await app.evaluate(() => window.__photopane.settle());
    await choose(app, 'Group 2', 'Group 1', 'C');
    const steps = (await history(app)).index;
    await name(app, 'Group 1').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item', { hasText: /^Ungroup Layers/ }).click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    await oneStep(app, steps, 'cmd.ungroup');
    expect(await chosen(app)).toEqual({ names: ['A', 'B', 'C'], active: 'B' });
  });

  test('an empty group the active one: the last selected layer left becomes the active one; an empty group alone, the layer in its place', async ({ app }) => {
    await squares(app);
    // an empty group above A
    await only(app, 'A');
    await button(app, 'New group').click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', 'B', 'C', 'D']);
    await choose(app, 'C', 'Group 1');
    await app.keyboard.press('Control+Shift+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    expect(await chosen(app)).toEqual({ names: ['C'], active: 'C' });
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', 'B', 'C', 'D']);
    await only(app, 'Group 1');
    await app.keyboard.press('Control+Shift+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    expect((await chosen(app)).active).toBe('B');
  });

  test('Undo selects the groups again, not what they held, and Redo what they held; Ctrl+G then groups the groups', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'B');
    await groupOf(app, 'D');
    await choose(app, 'Group 1', 'Group 2');
    // a step with both groups selected (the opacity typed for both)
    const field = app.locator('.layers-top .num-field input.num-input');
    let steps = (await history(app)).index;
    await field.fill('50');
    await field.press('Enter');
    await oneStep(app, steps, 'h.layerProps');
    steps = (await history(app)).index;
    await app.keyboard.press('Control+Shift+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    await oneStep(app, steps, 'cmd.ungroup');
    expect(await chosen(app)).toEqual({ names: ['B', 'D'], active: 'D' });
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', 'C', 'Group 2', '  D']);
    await expect.poll(() => chosen(app)).toEqual({ names: ['Group 1', 'Group 2'], active: 'Group 2' });
    // the rows marked so (drawn in the next frame): the two groups, not the layers in them
    const marked = async () => (await app.evaluate(() => [...document.querySelectorAll('.layers-list .lrow.on, .layers-list .lrow.sel')].map(r => r.querySelector('.lrow-name')!.textContent))).sort();
    await expect.poll(marked).toEqual(['Group 1', 'Group 2']);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    await expect.poll(() => chosen(app)).toEqual({ names: ['B', 'D'], active: 'D' });
    // undone again, Ctrl+G puts the two groups into a new one (it took B out of Group 1 when B was left selected)
    await app.keyboard.press('Control+z');
    await expect.poll(() => chosen(app)).toEqual({ names: ['Group 1', 'Group 2'], active: 'Group 2' });
    await app.keyboard.press('Control+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'C', 'Group 3', '  Group 1', '    B', '  Group 2', '    D']);
  });

  test('a group clipped to the layer below: what it held stays clipped to that layer, one layer or several', async ({ app }) => {
    // a small blue base and, above it, a group clipped to it holding a large red layer (and a green strip)
    const setup = (several: boolean) => app.evaluate(async several => {
      const pp = window.__photopane;
      await pp.closeAll();
      await pp.newDocument({ width: 200, height: 40 });
      await pp.addLayer({ name: 'Base', x: 50, width: 40, fill: 'rgb(40,40,220)' });
      await pp.addLayer({ name: 'Big', fill: 'rgb(220,40,40)' });
      if (several) await pp.addLayer({ name: 'Strip', y: 30, height: 10, fill: 'rgb(40,180,40)' });
      const ids = pp.layers().filter(l => l.name === 'Big' || l.name === 'Strip').map(l => l.id);
      pp.app.layersPanel.setSelected(pp.app.doc!, ids.map(id => pp.app.doc!.find(id)!));
      await pp.run('groupLayers');
      await pp.setLayer(undefined, { clipped: true });
    }, several);
    const shown = () => app.evaluate(() => [[10, 10], [60, 10], [60, 35], [150, 35]].map(([x, y]) => window.__photopane.pixel(x, y)));
    // (the tree with the group's name left out: each new group in the page gets the next number)
    const shape = async () => (await tree(app)).map(s => s.replace(/Group \d+$/, 'Group'));
    const WHITE = [255, 255, 255, 255], RED = [220, 40, 40, 255], GREEN = [40, 180, 40, 255];
    for (const several of [false, true]) {
      await setup(several);
      // only over the base
      const before = [WHITE, RED, several ? GREEN : RED, WHITE];
      await expect.poll(shown).toEqual(before);
      await app.keyboard.press('Control+Shift+g');
      await expect.poll(() => tree(app)).toEqual(several ? ['Background', 'Base', 'Big', 'Strip'] : ['Background', 'Base', 'Big']);
      expect(await shown(), several ? 'two layers' : 'one layer').toEqual(before);
      expect((await app.evaluate(() => window.__photopane.layers().filter(l => l.name !== 'Background' && l.name !== 'Base').map(l => l.clipped)))).toEqual(several ? [true, true] : [true]);
      await app.keyboard.press('Control+z');
      await expect.poll(shape).toEqual(several ? ['Background', 'Base', 'Group', '  Big', '  Strip'] : ['Background', 'Base', 'Group', '  Big']);
      expect(await shown()).toEqual(before);
    }
    // a group that is not clipped, its bottom layer marked clipped (inside it, with nothing below it there, it is not):
    // taken apart, that layer is not clipped to the layer below the group either
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.closeAll();
      await pp.newDocument({ width: 200, height: 40 });
      await pp.addLayer({ name: 'Base', x: 50, width: 40, fill: 'rgb(40,40,220)' });
      await pp.addLayer({ name: 'Big', fill: 'rgb(220,40,40)' });
      await pp.run('groupLayers');
      await pp.setLayer(pp.layers().find(l => l.name === 'Big')!.id, { clipped: true });
    });
    await expect.poll(shown).toEqual([RED, RED, RED, RED]);
    await name(app, (await app.evaluate(() => window.__photopane.layers().find(l => l.kind === 'group')!.name))).click();
    await app.keyboard.press('Control+Shift+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Base', 'Big']);
    expect(await shown()).toEqual([RED, RED, RED, RED]);
  });

  test('a group clipped to the layer below, a layer inside it clipped to another: taken apart, that one stays clipped to the other and does not spread', async ({ app }) => {
    // on white, a group clipped to the background holding a small blue shape and, clipped to it, red over the whole
    // picture: a red square where the shape is (clipping is one level deep: both clippings cannot be kept)
    await app.evaluate(async () => {
      const pp = window.__photopane, d = () => pp.app.doc!;
      await pp.newDocument({ width: 200, height: 40 });
      await pp.addLayer({ name: 'Shape', x: 50, width: 40, fill: 'rgb(40,40,220)' });
      await pp.addLayer({ name: 'Red', fill: 'rgb(220,40,40)', clipped: true });
      pp.app.layersPanel.setSelected(d(), d().layers.filter(l => l.name === 'Shape' || l.name === 'Red'));
      await pp.run('groupLayers');
      await pp.setLayer(undefined, { clipped: true });
    });
    const shown = () => app.evaluate(() => [[10, 10], [60, 10], [150, 10]].map(([x, y]) => window.__photopane.pixel(x, y)));
    const clips = () => app.evaluate(() => window.__photopane.layers().filter(l => l.name === 'Shape' || l.name === 'Red').map(l => l.clipped));
    const WHITE = [255, 255, 255, 255], RED = [220, 40, 40, 255];
    await expect.poll(shown).toEqual([WHITE, RED, WHITE]);
    expect(await clips()).toEqual([false, true]);
    await app.keyboard.press('Control+Shift+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Shape', 'Red']);
    expect(await shown()).toEqual([WHITE, RED, WHITE]);
    expect(await clips()).toEqual([false, true]);
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await tree(app)).map(s => s.replace(/Group \d+$/, 'Group'))).toEqual(['Background', 'Group', '  Shape', '  Red']);
    expect(await shown()).toEqual([WHITE, RED, WHITE]);
  });
});

test.describe('Undo of a step made on several layers selected', () => {
  test('selects again the layers it was made on: Ungroup, Group, Merge, arrange, Delete; Ctrl+G then groups the same layers', async ({ app }) => {
    // Ungroup: the two groups selected again (with no other step made on them first)
    await squares(app);
    await groupOf(app, 'B');
    await groupOf(app, 'D');
    await choose(app, 'Group 1', 'Group 2');
    let steps = (await history(app)).index;
    await app.keyboard.press('Control+Shift+g');
    await oneStep(app, steps, 'cmd.ungroup');
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', 'C', 'Group 2', '  D']);
    await expect.poll(() => chosen(app)).toEqual({ names: ['Group 1', 'Group 2'], active: 'Group 2' });

    const ops: [string, string, () => Promise<unknown>][] = [
      ['Group', 'cmd.groupLayers', () => button(app, 'Group layers').click()],
      ['Merge', 'cmd.mergeLayers', () => app.keyboard.press('Control+e')],
      ['arrange', 'h.reorder', () => app.keyboard.press('Control+]')],
      ['Delete', 'cmd.deleteLayer', () => app.keyboard.press('Delete')],
    ];
    for (const [what, label, run] of ops) {
      await app.evaluate(() => window.__photopane.closeAll());
      await squares(app);
      await choose(app, 'A', 'C');
      steps = (await history(app)).index;
      await run();
      await oneStep(app, steps, label);
      await app.keyboard.press('Control+z');
      await expect.poll(() => tree(app), { message: what }).toEqual(['Background', 'A', 'B', 'C', 'D']);
      await expect.poll(() => chosen(app), { message: what }).toEqual({ names: ['A', 'C'], active: 'C' });
      if (what === 'Group') {
        // grouped again with Ctrl+G: the same two layers (in a group numbered after those of this document, none
        // now: the one undone gave its number back)
        await app.keyboard.press('Control+g');
        await expect.poll(() => tree(app)).toEqual(['Background', 'B', 'Group 1', '  A', '  C', 'D']);
      }
    }
  });

  test('an empty group taken apart with a layer selected beside it: Undo selects both again, and Ctrl+Shift+G takes it apart again', async ({ app }) => {
    await squares(app);
    await only(app, 'D');
    await button(app, 'New group').click();
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D', 'Group 1']);
    // the group selected, B added with Ctrl (B the active one)
    await name(app, 'B').click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => chosen(app)).toEqual({ names: ['B', 'Group 1'], active: 'B' });
    let steps = (await history(app)).index;
    await app.keyboard.press('Control+Shift+g');
    await oneStep(app, steps, 'cmd.ungroup');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D', 'Group 1']);
    await expect.poll(() => chosen(app)).toEqual({ names: ['B', 'Group 1'], active: 'B' });
    steps = (await history(app)).index;
    await app.keyboard.press('Control+Shift+g');
    await oneStep(app, steps, 'cmd.ungroup');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
  });

  test('a layer chosen by hand after a step is what the next step undone gives back', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'D')!.id, { opacity: 0.5 }); });
    // B chosen with a click, then a step on it
    await name(app, 'B').click();
    await expect.poll(async () => (await chosen(app)).names).toEqual(['B']);
    const steps = (await history(app)).index;
    await app.keyboard.press('Control+]');
    await oneStep(app, steps, 'h.reorder');
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'B', 'C', 'D']);
    await expect.poll(() => chosen(app)).toEqual({ names: ['B'], active: 'B' });
  });
});

test.describe('Delete with a group\'s mask chosen and a layer in the group selected too', () => {
  test('Delete and the bin delete the layers (the mask commands are not one layer\'s then); each one step', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'B');
    // the group's mask, chosen; the group and B linked with each other
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      await pp.run('maskReveal');
      for (const l of d.layers) if (l.name === 'Group 1' || l.name === 'B') l.link = 777;
      pp.app.commit('cmd.linkLayers');
      await pp.settle();
    });
    for (const how of ['Delete', 'bin']) {
      // Select Linked Layers from the group's menu: the group and B, the group's mask still chosen
      await name(app, 'Group 1').click({ button: 'right' });
      await app.locator('.ctx-menu > .menu-item', { hasText: /^Select Linked Layers/ }).click();
      await expect.poll(() => chosen(app)).toEqual({ names: ['Group 1', 'B'], active: 'Group 1' });
      expect(await app.evaluate(() => window.__photopane.document().editMask)).toBe(true);
      const steps = (await history(app)).index;
      if (how === 'bin') {
        await expect(button(app, 'Delete layer')).toBeEnabled();
        await button(app, 'Delete layer').click();
      } else await app.keyboard.press('Delete');
      await oneStep(app, steps, 'cmd.deleteLayer');
      await expect.poll(() => tree(app), { message: how }).toEqual(['Background', 'A', 'C', 'D']);
      await app.keyboard.press('Control+z');
      await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', 'C', 'D']);
    }
  });
});

test.describe('a text clicked with the Type tool while other layers are selected', () => {
  const words = (app: Page) => app.evaluate(() => window.__photopane.toScreen(20, 25));
  for (const [what, others] of [['the copy Ctrl+J has just made', ['A copy']], ['layers chosen with the text among them', ['A', 'Words']]] as const) {
    test(`${what}: the text alone is selected then, moved and deleted by itself`, async ({ app }) => {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 200, height: 80 });
        await pp.setTool('text', { size: 24, font: 'Arial' });
      });
      const p = await words(app);
      await app.mouse.click(p.x, p.y);
      await expect(app.locator('.text-input-proxy')).toBeFocused();
      await app.keyboard.type('Words');
      await app.keyboard.press('ControlOrMeta+Enter');
      await app.evaluate(() => window.__photopane.addLayer({ name: 'A', x: 120, y: 20, width: 40, height: 40, fill: 'rgb(220,40,40)' }));
      if (others[0] === 'A copy') await app.keyboard.press('ControlOrMeta+j'); else await choose(app, ...others);
      await expect.poll(async () => (await chosen(app)).names.sort()).toEqual([...others].sort());

      const at = await app.evaluate(() => window.__photopane.toScreen(30, 18));
      await app.mouse.click(at.x, at.y);
      await expect(app.locator('.text-input-proxy')).toBeFocused();
      expect(await chosen(app)).toEqual({ names: ['Words'], active: 'Words' });
      await app.keyboard.press('ControlOrMeta+Enter');
      expect(await chosen(app)).toEqual({ names: ['Words'], active: 'Words' });

      // Move, by an arrow key, and Delete take the text only
      const where = async () => Object.fromEntries(await app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.x])));
      const were = await where();
      await app.evaluate(() => window.__photopane.setTool('move'));
      await app.keyboard.press('Shift+ArrowRight');
      await expect.poll(where).toEqual({ ...were, Words: were.Words + 10 });
      await app.keyboard.press('Delete');
      delete were.Words;
      await expect.poll(where).toEqual(were);
    });
  }
});

test.describe('the top of the panel with several layers selected', () => {
  test('the opacity typed is set on every selected layer, as one step; where they differ it shows «—», and the active one\'s value typed applies too', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'A')!.id, { opacity: 0.8 }); });
    await choose(app, 'A', 'C');
    const field = app.locator('.layers-top .num-field input.num-input');
    // A at 80 %, C (the active one) at 100 %
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', '—');
    let steps = (await history(app)).index;
    await field.fill('100');
    await field.press('Enter');
    await expect.poll(async () => [(await layer(app, 'A')).opacity, (await layer(app, 'C')).opacity]).toEqual([1, 1]);
    await oneStep(app, steps, 'h.layerProps');
    // the same now: the value shows
    await expect(field).toHaveValue('100');
    steps = (await history(app)).index;
    await rest(app);
    await field.fill('50');
    await field.press('Enter');
    await expect.poll(async () => [(await layer(app, 'A')).opacity, (await layer(app, 'C')).opacity]).toEqual([0.5, 0.5]);
    expect((await layer(app, 'B')).opacity).toBe(1);
    await oneStep(app, steps, 'h.layerProps');
    await app.keyboard.press('Control+z');
    await expect.poll(async () => [(await layer(app, 'A')).opacity, (await layer(app, 'C')).opacity]).toEqual([1, 1]);
  });

  // (it made a step, which marked the picture as changed and took Redo away)
  test('the Opacity slider, or its label, moved away and back makes no step and keeps Redo; with layers of different opacity it sets them all, as one step', async ({ app }) => {
    await squares(app);
    await only(app, 'C');
    const field = app.locator('.layers-top .num-field');
    const opacities = async () => [(await layer(app, 'A')).opacity, (await layer(app, 'C')).opacity];
    /** The slider's thumb at its right end (100 %), or the label, moved to the left and back. */
    const awayAndBack = async (what: 'slider' | 'label') => {
      if (what === 'slider') await field.locator('.num-arrow').click();
      const b = (await field.locator(what === 'slider' ? 'input.range' : '.num-label').boundingBox())!;
      const x = what === 'slider' ? b.x + b.width - 7 : b.x + b.width / 2, y = b.y + b.height / 2;
      await app.mouse.move(x, y);
      await app.mouse.down();
      await app.mouse.move(x - 25, y, { steps: 4 });
      await expect.poll(async () => (await layer(app, 'C')).opacity).toBeLessThan(1);
      await app.mouse.move(x, y, { steps: 4 });
      await app.mouse.up();
      await app.evaluate(() => window.__photopane.settle());
    };
    // a step to do again, and a picture saved as it is now
    await field.locator('input.num-input').fill('50');
    await field.locator('input.num-input').press('Enter');
    await expect.poll(opacities).toEqual([1, 0.5]);
    await app.keyboard.press('Control+z');
    await expect.poll(opacities).toEqual([1, 1]);
    await app.evaluate(() => { window.__photopane.app.doc!.dirty = false; });
    const before = await history(app);
    for (const what of ['slider', 'label'] as const) {
      await awayAndBack(what);
      expect(await opacities(), what).toEqual([1, 1]);
      expect(await history(app), what).toEqual(before);
      expect(await app.evaluate(() => window.__photopane.document().dirty), what).toBe(false);
    }
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(opacities).toEqual([1, 0.5]);
    await app.keyboard.press('Control+z');
    await expect.poll(opacities).toEqual([1, 1]);

    // A at 80 %, C (the active one) at 100 %
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'A')!.id, { opacity: 0.8 }); });
    await choose(app, 'A', 'C');
    const steps = (await history(app)).index;
    await awayAndBack('slider');
    expect(await opacities()).toEqual([1, 1]);
    await oneStep(app, steps, 'h.layerProps');
    await app.keyboard.press('Control+z');
    await expect.poll(opacities).toEqual([0.8, 1]);
  });

  test('a click on the Opacity label, or a press moved only up or down, changes nothing; dragged sideways it sets them all, as one step', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'A')!.id, { opacity: 0.8 }); });
    await choose(app, 'A', 'C');
    const opacities = async () => [(await layer(app, 'A')).opacity, (await layer(app, 'C')).opacity];
    const label = app.locator('.layers-top .num-field .num-label');
    let steps = (await history(app)).index;
    await label.click();
    const r = (await label.boundingBox())!, cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    await app.mouse.move(cx, cy);
    await app.mouse.down();
    await app.mouse.move(cx, cy + 15, { steps: 3 });
    await app.mouse.move(cx, cy - 10, { steps: 3 });
    await app.mouse.up();
    await app.evaluate(() => window.__photopane.settle());
    expect(await opacities()).toEqual([0.8, 1]);
    expect((await history(app)).index).toBe(steps);
    // (C, the active one, from 100 % to 80 %: one per pixel)
    await app.mouse.move(cx, cy);
    await app.mouse.down();
    await app.mouse.move(cx - 20, cy, { steps: 5 });
    await app.mouse.up();
    await expect.poll(opacities).toEqual([0.8, 0.8]);
    await oneStep(app, steps, 'h.layerProps');
    steps = (await history(app)).index;
    await app.keyboard.press('Control+z');
    await expect.poll(opacities).toEqual([0.8, 1]);
  });

  test('the blend mode chosen is set on every selected layer, Pass Through only on the groups, as one step', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'D');
    await choose(app, 'A', 'C');
    let steps = (await history(app)).index;
    await app.locator('.layers-top select.blend-select').selectOption('multiply');
    await expect.poll(async () => [(await layer(app, 'A')).blend, (await layer(app, 'C')).blend]).toEqual(['multiply', 'multiply']);
    expect((await layer(app, 'B')).blend).toBe('normal');
    await oneStep(app, steps, 'h.layerProps');
    await expect(app.locator('.layers-top select.blend-select')).toHaveValue('multiply');

    // different modes: «—» shown, and the active layer's own mode chosen goes to all
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'C')!.id, { blend: 'screen' }); });
    await expect(app.locator('.layers-top select.blend-select')).toHaveValue('');
    await expect(app.locator('.layers-top select.blend-select option:checked')).toHaveText('—');
    steps = (await history(app)).index;
    await app.locator('.layers-top select.blend-select').selectOption('screen');
    await expect.poll(async () => [(await layer(app, 'A')).blend, (await layer(app, 'C')).blend]).toEqual(['screen', 'screen']);
    await oneStep(app, steps, 'h.layerProps');

    // the group active: Pass Through offered; it goes to the group, the layer keeps its mode
    await choose(app, 'A', 'Group 1');
    steps = (await history(app)).index;
    await app.locator('.layers-top select.blend-select').selectOption('normal');
    await app.locator('.layers-top select.blend-select').selectOption('pass-through');
    await expect.poll(async () => [(await layer(app, 'A')).blend, (await layer(app, 'Group 1')).blend]).toEqual(['normal', 'pass-through']);
    await oneStep(app, steps + 1, 'h.layerProps');
  });

  test('in Russian, different values show «—» too', async ({ app }) => {
    await app.addInitScript(() => localStorage.setItem('pp.lang', 'ru'));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await squares(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'A')!.id, { opacity: 0.5, blend: 'multiply' }); });
    await choose(app, 'A', 'C');
    await expect(app.locator('.layers-top .num-field input.num-input')).toHaveAttribute('placeholder', '—');
    await expect(app.locator('.layers-top select.blend-select option:checked')).toHaveText('—');
  });

  test('the lock locks the transparent pixels of every selected layer, groups left out, and unlocks them when all are locked', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'D');
    const lock = app.locator('.layers-top button.toggle');
    const locks = async () => Promise.all(['A', 'C', 'D', 'Group 1'].map(async n => (await layer(app, n)).lockAlpha));
    // a group alone has no such lock
    await expect(lock).toBeDisabled();

    await choose(app, 'A', 'C', 'Group 1');
    await expect(lock).toBeEnabled();
    await expect(lock).not.toHaveClass(/\bon\b/);
    const steps = (await history(app)).index;
    await lock.click();
    await expect.poll(locks).toEqual([true, true, false, false]);
    await oneStep(app, steps, 'h.layerProps');
    await expect(lock).toHaveClass(/\bon\b/);
    // one of them unlocked: the lock locks it again; all locked: it unlocks all
    await app.evaluate(() => { const l = window.__photopane.app.doc!.layers.find(x => x.name === 'C')!; l.lockAlpha = false; window.__photopane.app.update('layers'); });
    await expect(lock).not.toHaveClass(/\bon\b/);
    await lock.click();
    await expect.poll(locks).toEqual([true, true, false, false]);
    await app.keyboard.press('Slash');
    await expect.poll(locks).toEqual([false, false, false, false]);
  });
});

test.describe('Select Layer Pixels with several layers selected', () => {
  test('selects the pixels of all of them', async ({ app }) => {
    await squares(app);
    await choose(app, 'A', 'C');
    await name(app, 'C').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item', { hasText: /^Select layer pixels/ }).click();
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 0, y: 0, w: 140, h: 40 });
    // and the pixels between them are not selected
    expect(await app.evaluate(() => window.__photopane.app.doc!.selection!.mask.getContext('2d')!.getImageData(60, 20, 1, 1).data[3])).toBe(0);
  });

  test('a group among them gives what its layers show, its mask applied, not the whole picture', async ({ app }) => {
    await squares(app);
    await groupOf(app, 'D');
    // the group's mask hides the right half of D
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [170, 0, 30, 40] });
      await pp.run('maskHideSel');
      await pp.select(null);
    });
    await choose(app, 'A', 'Group 1');
    await name(app, 'Group 1').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item', { hasText: /^Select layer pixels/ }).click();
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 0, y: 0, w: 170, h: 40 });
    const selected = (x: number) => app.evaluate(x => window.__photopane.app.doc!.selection!.mask.getContext('2d')!.getImageData(x, 20, 1, 1).data[3], x);
    // A and the half of D the mask shows; not B, C, the white between them, nor the hidden half
    expect([await selected(20), await selected(160), await selected(70), await selected(120), await selected(180)]).toEqual([255, 255, 0, 0, 0]);
  });
});

test.describe('the layer others are clipped to', () => {
  /** A white 120 × 60 picture; in a group a grey Frame over x 40–80 and two photos clipped to it, each wider on one side. */
  async function framed(app: Page) {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 60 });
      await pp.addLayer({ name: 'Frame', x: 40, y: 10, width: 40, height: 40, fill: 'rgb(128,128,128)' });
      await pp.addLayer({ name: 'Lower', x: 20, y: 10, width: 40, height: 40, fill: 'rgb(220,40,40)', clipped: true });
      await pp.addLayer({ name: 'Upper', x: 60, y: 10, width: 50, height: 40, fill: 'rgb(40,40,220)', clipped: true });
    });
    await choose(app, 'Frame', 'Lower', 'Upper');
    await app.evaluate(() => window.__photopane.run('groupLayers'));
    expect(await look(app)).toEqual({ clipped: ['Lower', 'Upper'], left: WHITE, right: WHITE });
  }
  const WHITE = [255, 255, 255, 255], RED = [220, 40, 40, 255], BLUE = [40, 40, 220, 255];
  /** The clipped layers, and the picture where each photo reaches out of the frame. */
  const look = async (app: Page) => {
    await rest(app);
    return {
      clipped: await app.evaluate(() => window.__photopane.layers().filter(l => l.clipped).map(l => l.name)),
      left: await pixel(app, 25, 30), right: await pixel(app, 100, 30),
    };
  };

  const ways: [string, (app: Page) => Promise<unknown>][] = [
    ['with the Delete key', app => app.keyboard.press('Delete')],
    ['with the bin', app => button(app, 'Delete layer').click()],
    ['dragged onto the bin', app => dragTo(app, 'Frame', button(app, 'Delete layer'))],
    ['from its right-click menu', async app => {
      await row(app, 'Frame').click({ button: 'right' });
      await app.locator('.ctx-menu .menu-item', { hasText: 'Delete Layer' }).click();
    }],
  ];
  for (const [how, remove] of ways) {
    test(`deleted ${how}: every layer clipped to it is released and seen whole, as one step; Undo gives everything back`, async ({ app }) => {
      await framed(app);
      const steps = (await history(app)).index;
      await only(app, 'Frame');
      await rest(app);
      await remove(app);
      await expect.poll(() => tree(app)).toEqual(['Background', 'Group 1', '  Lower', '  Upper']);
      await oneStep(app, steps, 'cmd.deleteLayer');
      expect(await look(app)).toEqual({ clipped: [], left: RED, right: BLUE });
      await expect(app.locator('.layers-list .lrow.clipped')).toHaveCount(0);
      await app.keyboard.press('Control+z');
      await expect.poll(() => tree(app)).toEqual(['Background', 'Group 1', '  Frame', '  Lower', '  Upper']);
      expect(await look(app)).toEqual({ clipped: ['Lower', 'Upper'], left: WHITE, right: WHITE });
    });
  }

  test('deleted together with one of the layers clipped to it: the others are released; hidden with its eye, it releases none', async ({ app }) => {
    await framed(app);
    await only(app, 'Frame');
    await row(app, 'Frame').locator('.lrow-eye').click();
    await expect.poll(async () => (await layer(app, 'Frame')).visible).toBe(false);
    expect(await look(app)).toEqual({ clipped: ['Lower', 'Upper'], left: WHITE, right: WHITE });
    await row(app, 'Frame').locator('.lrow-eye').click();
    await expect.poll(async () => (await layer(app, 'Frame')).visible).toBe(true);

    await choose(app, 'Lower', 'Frame');
    await app.keyboard.press('Delete');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Group 1', '  Upper']);
    expect(await look(app)).toEqual({ clipped: [], left: WHITE, right: BLUE });
  });

  test('a text, all of it erased: what is clipped to it is released, as one step; a new text begun over it and left empty releases nothing', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 60 });
      await pp.setTool('text', { font: 'Arial', size: 20 });
    });
    const at = async (x: number, y: number) => { const p = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const); await app.mouse.click(p.x, p.y); };
    const typing = app.locator('.text-input-proxy');
    await at(10, 40);
    await expect(typing).toBeFocused();
    await app.keyboard.type('HHHH');
    await app.keyboard.press('Escape');
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Photo', fill: 'rgb(220,40,40)', clipped: true }));
    const now = async () => { await rest(app); return { tree: await tree(app), clipped: (await layer(app, 'Photo')).clipped, picture: await pixel(app, 110, 8) }; };
    const was = await now();
    expect(was).toEqual({ tree: ['Background', 'HHHH', 'Photo'], clipped: true, picture: WHITE });
    await only(app, 'HHHH');
    await at(100, 15);
    await expect(typing).toBeFocused();
    await app.keyboard.press('Escape');
    expect(await now()).toEqual(was);
    const steps = (await history(app)).index;
    await at(20, 35);
    await expect(typing).toBeFocused();
    await app.keyboard.press('Control+a');
    await app.keyboard.press('Delete');
    await app.keyboard.press('Escape');
    expect(await now()).toEqual({ tree: ['Background', 'Photo'], clipped: false, picture: RED });
    await oneStep(app, steps, 'cmd.deleteLayer');
    await app.keyboard.press('Control+z');
    await expect.poll(now).toEqual(was);
  });

  test('another layer taken past them with Ctrl+] and Ctrl+[ goes past them all, and they stay clipped', async ({ app }) => {
    await framed(app);
    await app.evaluate(async () => { await window.__photopane.setTool('move'); await window.__photopane.setActiveLayer(window.__photopane.layers().find(l => l.name === 'Frame')!.id); });
    await app.evaluate(async () => { const pp = window.__photopane, d = pp.app.doc!; const star = await pp.addLayer({ name: 'Star', x: 0, y: 0, width: 5, height: 5, fill: 'rgb(0,0,0)' }); d.move(d.find(star.id)!, d.find(star.id)!.parent!, 0); await pp.settle(); });
    await only(app, 'Star');
    const steps = (await history(app)).index;
    await app.keyboard.press('Control+]');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Group 1', '  Frame', '  Lower', '  Upper', '  Star']);
    await expect.poll(async () => (await history(app)).index).toBe(steps + 1);
    expect(await look(app)).toEqual({ clipped: ['Lower', 'Upper'], left: WHITE, right: WHITE });
    await app.keyboard.press('Control+[');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Group 1', '  Star', '  Frame', '  Lower', '  Upper']);
    expect(await look(app)).toEqual({ clipped: ['Lower', 'Upper'], left: WHITE, right: WHITE });
  });

  // (it came between them and the frame: an empty one hid both photos)
  for (const under of ['Frame', 'Lower']) test(`${under === 'Frame' ? 'chosen' : 'or a layer clipped to it chosen'}, and a layer added, in every way: it goes above the whole clipping mask, and that stays as it was`, async ({ app }) => {
    test.setTimeout(120_000);   // (seven documents)
    const click = async (x: number, y: number) => { const p = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const); await app.mouse.click(p.x, p.y); };
    const ways: [string, string, () => Promise<unknown>][] = [
      ['New Layer', 'Layer 1', () => button(app, 'New layer').click()],
      ['New Group', 'Group 2', () => app.evaluate(() => window.__photopane.run('newGroup'))],
      ['Duplicate', `${under} copy`, () => app.keyboard.press('Control+j')],
      ['a piece copied', 'Layer 1', async () => { await app.evaluate(() => window.__photopane.select({ rect: [45, 15, 10, 10] })); await app.keyboard.press('Control+j'); }],
      ['a picture placed', 'photo', async () => { const file = await app.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 8; c.getContext('2d')!.fillRect(0, 0, 8, 8); return c.toDataURL('image/png').split(',')[1]; }); await app.evaluate(b => window.__photopane.openFile(b, 'photo.png', { place: true }), file); }],
      ['a shape', 'Rectangle 1', async () => {
        await app.evaluate(() => window.__photopane.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' }));
        const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(45, 15), window.__photopane.toScreen(60, 30)]);
        await app.mouse.move(a.x, a.y); await app.mouse.down(); await app.mouse.move(b.x, b.y, { steps: 3 }); await app.mouse.up();
      }],
      ['a text', 'Hi', async () => { await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 10 })); await click(45, 30); await app.keyboard.type('Hi'); await app.keyboard.press('Escape'); }],
    ];
    for (const [how, added, add] of ways) {
      await app.evaluate(async () => { await window.__photopane.closeAll(); await window.__photopane.setTool('move'); });
      await framed(app);
      await only(app, under);
      await add();
      // (the copy of a clipped layer is clipped too, right above it)
      const clippedCopy = how === 'Duplicate' && under === 'Lower';
      await expect.poll(() => tree(app), how).toEqual(['Background', 'Group 1', '  Frame', '  Lower', ...(clippedCopy ? ['  ' + added, '  Upper'] : ['  Upper', '  ' + added])]);
      expect((await chosen(app)).names, how).toEqual([added]);
      expect((await look(app)).clipped, how).toEqual(clippedCopy ? ['Lower', added, 'Upper'] : ['Lower', 'Upper']);
      expect((await look(app)).left, how).toEqual(WHITE);
    }
  });

  test('dragged out of its group: the layers left there are released and seen whole, as one step', async ({ app }) => {
    await framed(app);
    const steps = (await history(app)).index;
    await dragTo(app, 'Frame', row(app, 'Background'), 'top');
    await expect.poll(() => tree(app)).toEqual(['Background', 'Frame', 'Group 1', '  Lower', '  Upper']);
    await oneStep(app, steps, 'h.reorder');
    expect(await look(app)).toEqual({ clipped: [], left: RED, right: BLUE });
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await look(app)).clipped).toEqual(['Lower', 'Upper']);
  });
});
