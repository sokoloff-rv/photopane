import { test, expect, b64, unb64 } from './helpers';
import { labelledPsdFile, psdLabels, LABELS } from '../helpers/psd';
import type { Page } from '@playwright/test';

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
/** The colour of the backing under a row's eye, or 'none'. */
const backing = (app: Page, name: string) => row(app, name).locator('.lrow-eye').evaluate(e => {
  const s = getComputedStyle(e, '::before');
  return !s.content || s.content === 'none' ? 'none' : s.backgroundColor;
});
const labels = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.color]));

test.describe('colour labels of layers', () => {
  test('two selected layers take a colour from the context menu in one History step, and their rows show it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 60, height: 40 });
      await pp.addLayer({ name: 'One', fill: '#c00' });
      await pp.addLayer({ name: 'Two', fill: '#0c0' });
      await pp.addLayer({ name: 'Three', fill: '#00c' });
    });
    await row(app, 'One').click();
    await row(app, 'Three').click({ modifiers: ['ControlOrMeta'] });
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    const drawn = await app.evaluate(() => window.__photopane.app.doc!.version);
    expect(await backing(app, 'One')).toBe('none');

    // a right click on the selected layer that is not the active one: the menu is for both
    await row(app, 'One').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item.has-sub', { hasText: 'Color' }).hover();
    const sub = app.locator('.ctx-menu .menu-drop.sub');
    await expect(sub.locator('.menu-item')).toHaveText(['None', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Violet', 'Gray'].map(s => new RegExp(s)));
    // (the panel is at the window's right edge: the submenu opens on the left, inside the window)
    const box = (await sub.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1440);
    await sub.locator('.menu-item', { hasText: 'Red' }).click();
    await expect(app.locator('.ctx-menu')).toHaveCount(0);

    expect(await labels(app)).toEqual([['Background', 'none'], ['One', 'red'], ['Two', 'none'], ['Three', 'red']]);
    const h = await app.evaluate(() => window.__photopane.history());
    expect(h.steps.length).toBe(steps + 1);
    expect(h.steps[h.index]).toBe('h.layerColor');
    for (const n of ['One', 'Three']) await expect.poll(() => backing(app, n)).toBe('rgb(229, 72, 77)');
    expect(await backing(app, 'Two')).toBe('none');
    // the picture is not put together again for a label (it took most of a second on a large one)
    expect(await app.evaluate(() => window.__photopane.app.doc!.version)).toBe(drawn);

    // the menu ticks the colour both have
    await row(app, 'Three').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item.has-sub', { hasText: 'Color' }).hover();
    await expect(sub.locator('.menu-item', { hasText: '✓' })).toHaveText(/Red/);
    await app.keyboard.press('Escape');

    // one undo takes it off both, one redo puts it back
    await app.keyboard.press('Control+z');
    await expect.poll(() => labels(app)).toEqual([['Background', 'none'], ['One', 'none'], ['Two', 'none'], ['Three', 'none']]);
    await expect.poll(() => backing(app, 'One')).toBe('none');
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => labels(app)).toEqual([['Background', 'none'], ['One', 'red'], ['Two', 'none'], ['Three', 'red']]);
    await expect.poll(() => backing(app, 'Three')).toBe('rgb(229, 72, 77)');

    // a duplicate keeps the colour
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setActiveLayer(pp.layers().find(l => l.name === 'Three')!.id); await pp.run('duplicate'); });
    expect((await labels(app)).find(([n]) => n === 'Three copy')).toEqual(['Three copy', 'red']);
  });

  test('pixels of a labelled layer dragged with the Move tool to another document keep its label there', async ({ app }) => {
    const [a, b] = await app.evaluate(async () => {
      const pp = window.__photopane;
      const a = await pp.newDocument({ width: 200, height: 150, name: 'Source' });
      await pp.addLayer({ name: 'Piece', x: 20, y: 20, width: 100, height: 80, fill: '#c03030', color: 'violet' });
      const b = await pp.newDocument({ width: 200, height: 150, name: 'Target' });
      await pp.activate(a.id);
      // (with a selection the Move tool lifts the selected pixels only)
      await pp.select({ rect: [40, 30, 40, 30] });
      await pp.setTool('move');
      return [a.id, b.id];
    });
    const from = await app.evaluate(() => window.__photopane.toScreen(60, 45));
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
    // resting on the other document's tab shows it
    const tab = (await app.locator('.tab', { has: app.locator('.tab-name', { hasText: /^Target/ }) }).boundingBox())!;
    await app.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2, { steps: 5 });
    await app.mouse.move(tab.x + tab.width / 2 + 2, tab.y + tab.height / 2);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().id), { timeout: 5000 }).toBe(b);
    const to = await app.evaluate(() => window.__photopane.toScreen(100, 75));
    await app.mouse.move(to.x, to.y, { steps: 5 });
    await app.mouse.up();
    await expect.poll(() => app.evaluate(id => window.__photopane.layers(id).length, b)).toBe(2);
    const copy = await app.evaluate(id => window.__photopane.layers(id).at(-1)!, b);
    // the lifted piece, not the whole layer, with the layer's name and label
    expect(copy).toMatchObject({ name: 'Piece', color: 'violet', width: 40, height: 30 });
    // the source is as it was
    expect(await app.evaluate(id => window.__photopane.layers(id).map(l => [l.name, l.color, l.width]), a)).toEqual([['Background', 'none', 200], ['Piece', 'violet', 100]]);
  });

  test('colour labels come from a PSD, show on the rows, and are written back as they were', async ({ app }) => {
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'labels.psd'), b64(labelledPsdFile()));
    expect(d.psdLosses).toEqual([]);
    const all: [string, string][] = [...LABELS, ['Folder', 'seafoam'], ['Inside', 'indigo'], ['Plain', 'none']];
    expect(await labels(app)).toEqual(all);
    // every one is shown, the one the menu does not offer too
    expect(await backing(app, 'Red')).toBe('rgb(229, 72, 77)');
    expect(await backing(app, 'Folder')).toBe('rgb(54, 187, 166)');
    expect(await backing(app, 'None')).toBe('none');
    const shown = await app.locator('.lrow').evaluateAll(rs => rs.map(r => (r as HTMLElement).dataset.lc ?? 'none'));
    expect(shown.sort()).toEqual(all.map(([, c]) => c).sort());

    // written into a PSD and read back: the same labels, the group's too
    const saved = unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('psd'))));
    expect(psdLabels(saved)).toEqual(all);
    await app.evaluate(b => window.__photopane.openFile(b, 'again.psd'), b64(saved));
    expect(await labels(app)).toEqual(all);

    // a colour chosen in the menu takes the place of one it does not offer
    await row(app, 'Folder').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item.has-sub', { hasText: 'Color' }).hover();
    await app.locator('.ctx-menu .menu-drop.sub .menu-item', { hasText: 'Green' }).click();
    expect((await labels(app)).find(([n]) => n === 'Folder')).toEqual(['Folder', 'green']);
    const resaved = unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('psd'))));
    expect(psdLabels(resaved).find(([n]) => n === 'Folder')).toEqual(['Folder', 'green']);
  });
});
