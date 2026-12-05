import { test, expect, pixel, drag, b64, unb64 } from './helpers';
import { linkedPsdFile, psdLinks } from '../helpers/psd';
import type { Page } from '@playwright/test';

// (a click or a key reaches the page a moment after it is sent: what it changes is waited for with expect.poll)

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
const linkButton = (app: Page) => app.locator('.layers-bottom .layers-link');
/** The layers' names with their links: [name, linked with another layer, link group]. */
const links = (app: Page, doc?: number) => app.evaluate(doc => window.__photopane.layers(doc).map(l => [l.name, l.linked, l.link] as [string, boolean, number]), doc);
/** The names of the layers linked with others, bottom to top. */
const linkedNames = async (app: Page) => (await links(app)).filter(l => l[1]).map(l => l[0]);
/** The names on the rows that show the chain, top to bottom. */
const chained = (app: Page) => app.locator('.lrow:has(.lrow-link) .lrow-name').allTextContents();
const at = (app: Page, name: string) => app.evaluate(n => { const l = window.__photopane.layers().find(x => x.name === n)!; return [l.x, l.y]; }, name);
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const RED = [220, 40, 40, 255], BLUE = [40, 40, 220, 255], GREEN = [40, 180, 40, 255], WHITE = [255, 255, 255, 255];

/** A white 200 × 120 picture with three 20 × 20 squares in a row at y 10: A red at x 10, B blue at 60, C green at 110. */
async function squares(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 200, height: 120 });
    await pp.addLayer({ name: 'A', x: 10, y: 10, width: 20, height: 20, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'B', x: 60, y: 10, width: 20, height: 20, fill: 'rgb(40,40,220)' });
    await pp.addLayer({ name: 'C', x: 110, y: 10, width: 20, height: 20, fill: 'rgb(40,180,40)' });
  });
}
/** These layers selected in the panel, then linked with the button. */
async function link(app: Page, ...names: string[]) {
  await select(app, ...names);
  await linkButton(app).click();
  await expect.poll(() => linkedNames(app)).toEqual(expect.arrayContaining(names));
}
/**
 * These layers selected in the panel, the first one active, as clicks and Ctrl+clicks on their rows select them (set
 * directly: two clicks on one row sent one right after the other are a double click, which renames the layer).
 */
async function select(app: Page, ...names: string[]) {
  await app.evaluate(async names => {
    const pp = window.__photopane, d = pp.app.doc!;
    const ls = names.map(n => d.layers.find(l => l.name === n)!);
    d.setActive(ls[0]);
    pp.app.layersPanel.setSelected(d, ls);
    pp.app.update('layers', 'options');
    await pp.settle();
  }, names);
  expect(await app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name).sort())).toEqual([...names].sort());
}

test.describe('linked layers', () => {
  test('the chain button links the selected layers and unlinks them, each a History step, and their rows show a chain', async ({ app }) => {
    await squares(app);
    // one layer that is not linked: nothing to link it with
    await row(app, 'A').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['A']);
    await expect(linkButton(app)).toBeDisabled();
    await expect(linkButton(app)).toHaveAttribute('data-tip', 'Link layers');

    await row(app, 'B').click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['A', 'B']);
    await expect(linkButton(app)).toBeEnabled();
    const drawn = await app.evaluate(() => window.__photopane.app.doc!.version);
    await linkButton(app).click();
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'B']);
    await expect.poll(() => chained(app)).toEqual(['B', 'A']);
    expect((await history(app)).steps.at(-1)).toBe('cmd.linkLayers');
    // (a link changes nothing in the picture: it is not put together again)
    expect(await app.evaluate(() => window.__photopane.app.doc!.version)).toBe(drawn);
    // all the selected layers linked with each other: the same button unlinks them
    await expect(linkButton(app)).toHaveAttribute('data-tip', 'Unlink layers');
    // and so it does for one of them alone
    await select(app, 'B');
    await expect(linkButton(app)).toHaveAttribute('data-tip', 'Unlink layers');
    await linkButton(app).click();
    await expect.poll(() => linkedNames(app)).toEqual([]);
    await expect.poll(() => chained(app)).toEqual([]);
    expect((await history(app)).steps.slice(-2)).toEqual(['cmd.linkLayers', 'cmd.unlinkLayers']);

    // undo and redo put the links back exactly
    await app.keyboard.press('Control+z');
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'B']);
    await expect.poll(() => chained(app)).toEqual(['B', 'A']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => linkedNames(app)).toEqual([]);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'B']);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => linkedNames(app)).toEqual([]);
  });

  test('a layer linked with another and one that is not, linked, join that link: all three are linked', async ({ app }) => {
    await squares(app);
    await link(app, 'A', 'B');
    await select(app, 'B', 'C');
    await expect(linkButton(app)).toHaveAttribute('data-tip', 'Link layers');
    await linkButton(app).click();
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'B', 'C']);
    const ls = await links(app);
    expect(new Set(ls.filter(l => l[1]).map(l => l[2])).size).toBe(1);
    // one of three unlinked: the other two stay linked
    await select(app, 'C');
    await linkButton(app).click();
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'B']);
  });

  test('the layer menu links the selected layers and unlinks them', async ({ app }) => {
    await squares(app);
    const item = (text: string) => app.locator('.ctx-menu > .menu-item', { hasText: new RegExp(`^${text}`) });
    // a right click on a layer not selected: it alone, not linked, so the item is there but unavailable
    await row(app, 'A').click({ button: 'right' });
    await expect(item('Link Layers')).toHaveClass(/disabled/);

    // (the next right click puts its own menu in place of this one: Esc pressed the moment a menu opens may come
    // before the menu listens for it)
    await select(app, 'A', 'C');
    await row(app, 'A').click({ button: 'right' });
    await expect(item('Link Layers')).not.toHaveClass(/disabled/);
    await item('Link Layers').click();
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'C']);
    await expect.poll(() => chained(app)).toEqual(['C', 'A']);
    expect((await history(app)).steps.at(-1)).toBe('cmd.linkLayers');

    await row(app, 'C').click({ button: 'right' });
    await expect(item('Unlink Layers')).toBeVisible();
    await expect(item('Link Layers')).toHaveCount(0);
    await item('Unlink Layers').click();
    await expect.poll(() => linkedNames(app)).toEqual([]);
    await expect.poll(() => chained(app)).toEqual([]);
    expect((await history(app)).steps.at(-1)).toBe('cmd.unlinkLayers');
  });

  test('dragged with the Move tool, a linked layer selected alone takes the layers linked with it along, as one step', async ({ app }) => {
    await squares(app);
    await link(app, 'A', 'B');
    await select(app, 'A');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      // (View > Snap off: the layers would stick to the middle of the picture on their way)
      await pp.run('snap');
      await pp.setTool('move');
    });
    const steps = (await history(app)).steps.length;
    await drag(app, [20, 20], [50, 60]);
    await expect.poll(async () => (await at(app, 'A'))[1]).toBeGreaterThan(40);
    const [ax, ay] = await at(app, 'A'), [bx, by] = await at(app, 'B');
    // (on a screen of two device pixels to one the pointer stops between picture pixels: the nearest whole one)
    expect(Math.abs(ax - 40) <= 1 && Math.abs(ay - 50) <= 1, `A moved to ${ax}, ${ay}`).toBe(true);
    expect([bx - 50, by]).toEqual([ax, ay]);
    expect(await at(app, 'C')).toEqual([110, 10]);
    expect(await pixel(app, ax + 10, ay + 10)).toEqual(RED);
    expect(await pixel(app, bx + 10, by + 10)).toEqual(BLUE);
    expect(await pixel(app, 20, 20)).toEqual(WHITE);
    expect(await pixel(app, 70, 20)).toEqual(WHITE);
    expect(await pixel(app, 120, 20)).toEqual(GREEN);
    const h = await history(app);
    expect(h.steps.length).toBe(steps + 1);
    expect(h.steps.at(-1)).toBe('h.move');

    await app.keyboard.press('Control+z');
    await expect.poll(() => at(app, 'A')).toEqual([10, 10]);
    expect(await at(app, 'B')).toEqual([60, 10]);
    await expect.poll(() => pixel(app, 70, 20)).toEqual(BLUE);
  });

  test('the arrow keys move a linked layer selected alone with the layers linked with it, a linked group with its layers', async ({ app }) => {
    await squares(app);
    await link(app, 'A', 'B');
    await select(app, 'B');
    await app.evaluate(() => window.__photopane.setTool('move'));
    await app.keyboard.press('ArrowRight');
    await expect.poll(() => at(app, 'A')).toEqual([11, 10]);
    expect(await at(app, 'B')).toEqual([61, 10]);
    await app.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => at(app, 'A')).toEqual([11, 20]);
    expect(await at(app, 'B')).toEqual([61, 20]);
    expect(await at(app, 'C')).toEqual([110, 10]);
    expect(await pixel(app, 15, 25)).toEqual(RED);
    expect(await pixel(app, 75, 35)).toEqual(BLUE);
    expect((await history(app)).steps.slice(-2)).toEqual(['h.move', 'h.move']);

    // C in a group, the group linked with A: an arrow on A moves C too, and the group's own layers move once
    await select(app, 'C');
    await app.keyboard.press('Control+g');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toContain('Group 1');
    await link(app, 'A', 'Group 1');
    await select(app, 'A');
    await app.keyboard.press('ArrowLeft');
    await expect.poll(() => at(app, 'C')).toEqual([109, 10]);
    expect(await at(app, 'A')).toEqual([10, 20]);
    expect(await at(app, 'B')).toEqual([60, 20]);
  });

  test('Free Transform of a linked layer selected alone transforms the layers linked with it, in one box around them', async ({ app }) => {
    await squares(app);
    await link(app, 'A', 'B');
    await select(app, 'A');
    // flipped across: the box from x 10 to 80, so A goes where B was and B where A was
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    await app.evaluate(() => window.__photopane.settle());
    const w = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'W' }) }).locator('input.num-input');
    await w.fill('-100');
    await w.press('Enter');
    await app.locator('.optionsbar .opt-end .btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    await expect.poll(() => at(app, 'A')).toEqual([60, 10]);
    expect(await at(app, 'B')).toEqual([10, 10]);
    expect(await at(app, 'C')).toEqual([110, 10]);
    expect(await pixel(app, 20, 20)).toEqual(BLUE);
    expect(await pixel(app, 70, 20)).toEqual(RED);
    expect(await pixel(app, 120, 20)).toEqual(GREEN);
    expect((await history(app)).steps.at(-1)).toBe('cmd.freeTransform');
    await app.keyboard.press('Control+z');
    await expect.poll(() => at(app, 'A')).toEqual([10, 10]);
    expect(await at(app, 'B')).toEqual([60, 10]);

    // the flip of the Move tool's options bar does the same
    await app.evaluate(() => window.__photopane.run('flipLayerH'));
    await expect.poll(() => at(app, 'A')).toEqual([60, 10]);
    expect(await at(app, 'B')).toEqual([10, 10]);
    expect(await at(app, 'C')).toEqual([110, 10]);
  });

  test('a duplicate of a linked layer is not linked; a duplicated group keeps the links inside it, apart from the originals', async ({ app }) => {
    await squares(app);
    await link(app, 'A', 'B');
    await select(app, 'A');
    await app.locator('.layers-bottom [data-tip="Duplicate layer"]').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toContain('A copy');
    expect(await linkedNames(app)).toEqual(['A', 'B']);
    expect((await links(app)).find(l => l[0] === 'A copy')).toEqual(['A copy', false, 0]);

    // A and B in a group, the group duplicated: the copies linked with each other only
    await select(app, 'A', 'B');
    await app.keyboard.press('Control+g');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toContain('Group 1');
    await select(app, 'Group 1');
    await app.locator('.layers-bottom [data-tip="Duplicate layer"]').click();
    await expect.poll(async () => (await links(app)).filter(l => l[0] === 'A').length).toBe(2);
    const ls = await links(app);
    const [a1, a2] = ls.filter(l => l[0] === 'A'), [b1, b2] = ls.filter(l => l[0] === 'B');
    expect([a1[1], a2[1], b1[1], b2[1]]).toEqual([true, true, true, true]);
    expect(a1[2]).toBe(b1[2]);
    expect(a2[2]).toBe(b2[2]);
    expect(a1[2]).not.toBe(a2[2]);
    // the copy moves on its own: an arrow on the copy of A moves the copy of B, not the originals
    await app.evaluate(async id => { await window.__photopane.setActiveLayer(id); await window.__photopane.setTool('move'); },
      await app.evaluate(() => window.__photopane.layers().filter(l => l.name === 'A').at(-1)!.id));
    await app.keyboard.press('ArrowDown');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().filter(l => l.name === 'B').map(l => l.y))).toEqual([10, 11]);
    expect(await app.evaluate(() => window.__photopane.layers().filter(l => l.name === 'A').map(l => l.y))).toEqual([10, 11]);
  });

  test('a merged layer keeps the link of the lower layer, and the upper one leaves its link', async ({ app }) => {
    await squares(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'D', x: 160, y: 10, width: 20, height: 20, fill: 'rgb(40,40,40)' }));
    await link(app, 'A', 'C');
    // D, not linked, merged down into C: the result, C, is still linked with A
    await select(app, 'D');
    await app.keyboard.press('Control+e');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'A', 'B', 'C']);
    expect(await linkedNames(app)).toEqual(['A', 'C']);
    await expect.poll(() => chained(app)).toEqual(['C', 'A']);
    // C, linked, merged down into B, not linked: the result, B, is not linked, and A is left alone in the link
    await select(app, 'C');
    await app.keyboard.press('Control+e');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'A', 'B']);
    expect(await linkedNames(app)).toEqual([]);
    await expect.poll(() => chained(app)).toEqual([]);
    await app.keyboard.press('Control+z');
    await expect.poll(() => linkedNames(app)).toEqual(['A', 'C']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'A', 'B', 'C', 'D']);
    expect(await linkedNames(app)).toEqual(['A', 'C']);
  });

  test('a linked group taken apart leaves its layers linked with the layers it was linked with', async ({ app }) => {
    await squares(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'D', x: 160, y: 10, width: 20, height: 20, fill: 'rgb(40,40,40)' }));
    // A linked with D; A and B in a group, the group linked with C
    await link(app, 'A', 'D');
    await select(app, 'A', 'B');
    await app.keyboard.press('Control+g');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'Group 1', 'A', 'B', 'C', 'D']);
    await link(app, 'Group 1', 'C');
    const before = await links(app);

    await select(app, 'Group 1');
    await app.keyboard.press('Control+Shift+g');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'A', 'B', 'C', 'D']);
    // B, which had no link of its own, takes the group's: linked with C; A keeps its own, with D
    const id = Object.fromEntries((await links(app)).map(l => [l[0], l[2]]));
    expect(await linkedNames(app)).toEqual(['A', 'B', 'C', 'D']);
    expect(id.B).toBe(id.C);
    expect(id.A).toBe(id.D);
    expect(id.A).not.toBe(id.B);
    // and so an arrow on C moves B with it, not A or D
    await select(app, 'C');
    await app.evaluate(() => window.__photopane.setTool('move'));
    await app.keyboard.press('ArrowDown');
    await expect.poll(() => at(app, 'C')).toEqual([110, 11]);
    expect(await at(app, 'B')).toEqual([60, 11]);
    expect(await at(app, 'A')).toEqual([10, 10]);
    expect(await at(app, 'D')).toEqual([160, 10]);

    await app.keyboard.press('Control+z');
    await app.keyboard.press('Control+z');
    await expect.poll(() => links(app)).toEqual(before);
  });

  test('with no picture open, the chain button is unavailable', async ({ app }) => {
    await squares(app);
    await select(app, 'A', 'B');
    await expect(linkButton(app)).toBeEnabled();
    await app.evaluate(() => window.__photopane.closeAll());
    await expect(linkButton(app)).toBeDisabled();
  });

  test('linked layers dragged to another document are copied there linked with each other', async ({ app }) => {
    const [a, b] = await app.evaluate(async () => {
      const pp = window.__photopane;
      const a = await pp.newDocument({ width: 200, height: 150, name: 'Source' });
      await pp.addLayer({ name: 'A', x: 20, y: 20, width: 40, height: 30, fill: '#c03030' });
      await pp.addLayer({ name: 'B', x: 100, y: 20, width: 40, height: 30, fill: '#3030c0' });
      await pp.addLayer({ name: 'C', x: 20, y: 90, width: 40, height: 30, fill: '#30c030' });
      const b = await pp.newDocument({ width: 200, height: 150, name: 'Target' });
      await pp.activate(a.id);
      return [a.id, b.id];
    });
    await link(app, 'A', 'B');
    await select(app, 'A');
    await app.evaluate(() => window.__photopane.setTool('move'));
    const from = await app.evaluate(() => window.__photopane.toScreen(40, 35));
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
    // resting on the other document's tab shows it
    const tab = (await app.locator('.tab', { has: app.locator('.tab-name', { hasText: /^Target/ }) }).boundingBox())!;
    await app.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2, { steps: 5 });
    await app.mouse.move(tab.x + tab.width / 2 + 2, tab.y + tab.height / 2);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().id), { timeout: 5000 }).toBe(b);
    const to = await app.evaluate(() => window.__photopane.toScreen(100, 75));
    // (Shift: at the same place)
    await app.keyboard.down('Shift');
    await app.mouse.move(to.x, to.y, { steps: 5 });
    await app.mouse.up();
    await app.keyboard.up('Shift');
    await expect.poll(() => app.evaluate(id => window.__photopane.layers(id).length, b)).toBe(3);
    const there = await links(app, b), here = await links(app, a);
    expect(there.map(l => [l[0], l[1]])).toEqual([['Background', false], ['A', true], ['B', true]]);
    expect(there[1][2]).toBe(there[2][2]);
    // a link of its own there, and the source as it was
    expect(there[1][2]).not.toBe(here[1][2]);
    expect(here.map(l => [l[0], l[1]])).toEqual([['Background', false], ['A', true], ['B', true], ['C', false]]);
    expect(await app.evaluate(id => window.__photopane.layers(id).map(l => [l.name, l.x, l.y]), b)).toEqual([['Background', 0, 0], ['A', 20, 20], ['B', 100, 20]]);
  });
});

test.describe('linked layers in PSD files', () => {
  test('links are written into a PSD and read back from it', async ({ app }) => {
    await squares(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'D', x: 160, y: 10, width: 20, height: 20, fill: 'rgb(40,40,40)' }));
    await link(app, 'A', 'C');
    // B in a group, the group linked with D
    await select(app, 'B');
    await app.keyboard.press('Control+g');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toContain('Group 1');
    await link(app, 'Group 1', 'D');
    const saved = unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('psd'))));
    const file = psdLinks(saved);
    expect(file.map(([n]) => n)).toEqual(['Background', 'A', 'Group 1', 'B', 'C', 'D']);
    const g = Object.fromEntries(file.map(([n, id]) => [n, id]));
    expect(g.A).toBeGreaterThan(0);
    expect(g.C).toBe(g.A);
    expect(g['Group 1']).toBeGreaterThan(0);
    expect(g.D).toBe(g['Group 1']);
    expect(g['Group 1']).not.toBe(g.A);
    expect([g.Background, g.B]).toEqual([0, 0]);
    expect(file.every(([, , on]) => on)).toBe(true);

    const d = await app.evaluate(bytes => window.__photopane.openFile(bytes, 'linked.psd'), b64(saved));
    expect(d.psdLosses).toEqual([]);
    const ls = await links(app);
    expect(ls.map(l => [l[0], l[1]])).toEqual([['Background', false], ['A', true], ['Group 1', true], ['B', false], ['C', true], ['D', true]]);
    const id = Object.fromEntries(ls.map(l => [l[0], l[2]]));
    expect(id.A).toBe(id.C);
    expect(id['Group 1']).toBe(id.D);
    expect(id.A).not.toBe(id.D);
    // (a chain shows for the link groups of the selected layers: one of each group selected)
    await select(app, 'A', 'D');
    await expect.poll(() => chained(app)).toEqual(['D', 'C', 'Group 1', 'A']);

    // a layer left alone in its link is written without it
    await select(app, 'C');
    await app.keyboard.press('Delete');
    await expect.poll(() => linkedNames(app)).toEqual(['Group 1', 'D']);
    const again = psdLinks(unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('psd')))));
    expect(again.find(([n]) => n === 'A')![1]).toBe(0);
  });

  test('a PSD with linked layers opens with them linked, and they move together', async ({ app }) => {
    const d = await app.evaluate(bytes => window.__photopane.openFile(bytes, 'links.psd'), b64(linkedPsdFile()));
    expect(d.psdLosses).toEqual([]);
    const ls = await links(app);
    expect(ls.map(l => [l[0], l[1]])).toEqual([
      ['Background', false], ['Left', true], ['Right', true], ['Free', false], ['Folder', true], ['Inside', false], ['Partner', true], ['Alone', false],
    ]);
    const id = Object.fromEntries(ls.map(l => [l[0], l[2]]));
    expect(id.Left).toBe(id.Right);
    expect(id.Folder).toBe(id.Partner);
    expect(id.Left).not.toBe(id.Folder);
    // (a chain shows for the link groups of the selected layers: one of each group selected)
    await select(app, 'Left', 'Partner');
    await expect.poll(() => chained(app)).toEqual(['Partner', 'Folder', 'Right', 'Left']);

    // Partner moved with an arrow: the group's layer goes with it
    await select(app, 'Partner');
    await app.evaluate(() => window.__photopane.setTool('move'));
    await app.keyboard.press('ArrowDown');
    await expect.poll(() => at(app, 'Partner')).toEqual([48, 6]);
    expect(await at(app, 'Inside')).toEqual([38, 6]);
    expect(await at(app, 'Left')).toEqual([2, 5]);

    // written back: the same links (Alone, by itself in its link, without one)
    const file = psdLinks(unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('psd')))));
    const g = Object.fromEntries(file.map(([n, v]) => [n, v]));
    expect(g.Left).toBeGreaterThan(0);
    expect(g.Right).toBe(g.Left);
    expect(g.Folder).toBe(g.Partner);
    expect(g.Folder).not.toBe(g.Left);
    expect([g.Background, g.Free, g.Inside, g.Alone]).toEqual([0, 0, 0, 0]);
  });

  test('a link turned off in a PSD is not read as one, and is listed among what saving over the file loses', async ({ app }) => {
    const d = await app.evaluate(bytes => window.__photopane.openFile(bytes, 'off.psd'), b64(linkedPsdFile({ off: true })));
    expect(d.psdLosses).toEqual(['linkOff']);
    expect(await linkedNames(app)).toEqual(['Folder', 'Partner']);
  });
});
