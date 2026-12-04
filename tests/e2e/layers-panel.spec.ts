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
    expect((await selectedRows(app)).sort()).toEqual(['One', 'Two']);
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
    // a double click on the name, as a hand makes it (the panel is drawn again between the two clicks)
    await row(app, 'Two').locator('.lrow-name').click();
    await app.evaluate(() => window.__photopane.settle());
    await row(app, 'Two').locator('.lrow-name').click();
    const input = app.locator('.lrow input.text-input');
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
