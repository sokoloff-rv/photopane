import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
const names = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => l.name));
/** The rows of the selected layers: the active one and the others selected with it. */
const selectedRows = (app: Page) => app.locator('.lrow.on, .lrow.sel').locator('.lrow-name').allTextContents();

async function threeLayers(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    await pp.addLayer({ name: 'One', fill: '#c00' });
    await pp.addLayer({ name: 'Two', fill: '#0c0' });
    await pp.addLayer({ name: 'Three', fill: '#00c' });
  });
}

test.describe('the Layers panel', () => {
  test('a right click on a row that is not selected, while others are, selects that layer alone', async ({ app }) => {
    await threeLayers(app);
    await row(app, 'One').click();
    await row(app, 'Two').click({ modifiers: ['ControlOrMeta'] });
    // (the rows are drawn again in the next frame)
    await expect.poll(async () => (await selectedRows(app)).sort()).toEqual(['One', 'Two']);
    await row(app, 'Three').click({ button: 'right' });
    await expect(app.locator('.ctx-menu')).toBeVisible();
    await expect.poll(() => selectedRows(app)).toEqual(['Three']);
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['Three']);
    await app.keyboard.press('Escape');
  });

  test('Delete Layer in the menu of one of two selected layers deletes both, as one step', async ({ app }) => {
    await threeLayers(app);
    await row(app, 'One').click();
    await row(app, 'Three').click({ modifiers: ['ControlOrMeta'] });
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    // (on the selected layer that is not the active one)
    await row(app, 'One').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item', { hasText: 'Delete Layer' }).click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Two']);
    expect((await app.evaluate(() => window.__photopane.history().steps.length))).toBe(steps + 1);
    await app.keyboard.press('Control+z');
    await expect.poll(() => names(app)).toEqual(['Background', 'One', 'Two', 'Three']);
  });

  test('a layer renamed in its row is one History step and the picture is not drawn again', async ({ app }) => {
    await threeLayers(app);
    const drawn = await app.evaluate(() => window.__photopane.app.doc!.version);
    // a double click on the name, its two clicks in one go: the panel takes two clicks within 350 ms for one, and on a
    // busy machine more than that can pass between two clicks sent one after the other
    await row(app, 'Two').locator('.lrow-name').evaluate(e => {
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail }));
    });
    const input = app.locator('.lrow input.text-input');
    await expect(input).toBeFocused();
    // the panel drawn again (as the first click asked, making the layer the active one) keeps the field
    await app.evaluate(() => window.__photopane.settle());
    await expect(input).toBeFocused();
    await app.evaluate(() => window.__photopane.app.layersPanel.render());
    await expect(input).toBeFocused();
    await input.fill('Sky');
    await input.press('Enter');
    await expect(row(app, 'Sky')).toHaveCount(1);
    expect(await names(app)).toEqual(['Background', 'One', 'Sky', 'Three']);
    expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('h.rename');
    // (a name changes nothing in the picture: putting a large one together again took most of a second)
    expect(await app.evaluate(() => window.__photopane.app.doc!.version)).toBe(drawn);
    await app.keyboard.press('Control+z');
    await expect(row(app, 'Two')).toHaveCount(1);
  });
});
