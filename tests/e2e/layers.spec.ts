import { test, expect, pixel, clickAt } from './helpers';
import type { Page } from '@playwright/test';

// (a key press reaches the page a moment after it is sent: what it changes is waited for with expect.poll)

const layerNames = (page: Page) => page.evaluate(() => window.__photopane.layers().map(l => l.name));
const history = (page: Page) => page.evaluate(() => window.__photopane.history());
/** The layers chosen in the Layers panel, by name, in stack order. */
const chosen = (page: Page) => page.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name));
/** A layer's name in the Layers panel (a click there chooses the layer, with Ctrl adds it to the chosen ones). */
const rowName = (page: Page, name: string) => page.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${name}$`) });

/** A type layer made as the Type tool makes one: a click on the picture, the text typed, Esc. */
async function typeLayer(page: Page, x: number, y: number, text: string) {
  await page.evaluate(() => window.__photopane.setTool('text'));
  await clickAt(page, x, y);
  await page.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await page.keyboard.type(text);
}
async function endTyping(page: Page) {
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  await page.evaluate(() => window.__photopane.setTool('move'));
}

test.describe('Delete and Backspace', () => {
  test('with a selection, they erase its area on the active layer, and no layer goes', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'Red', fill: '#ff0000' });
      await pp.select({ rect: [40, 30, 60, 40] });
    });
    await app.keyboard.press('Delete');
    await expect.poll(() => pixel(app, 50, 40)).toEqual([255, 255, 255, 255]);
    expect(await pixel(app, 150, 100)).toEqual([255, 0, 0, 255]);
    expect(await layerNames(app)).toEqual(['Background', 'Red']);
    expect(await history(app)).toMatchObject({ steps: ['h.new', 'cmd.newLayer', 'cmd.clear'] });

    await app.evaluate(() => window.__photopane.select({ rect: [120, 30, 40, 40] }));
    await app.keyboard.press('Backspace');
    await expect.poll(() => pixel(app, 130, 40)).toEqual([255, 255, 255, 255]);
    expect(await layerNames(app)).toEqual(['Background', 'Red']);
    expect(await history(app)).toMatchObject({ steps: ['h.new', 'cmd.newLayer', 'cmd.clear', 'cmd.clear'] });
  });

  test('with a selection on a type layer, Delete asks to rasterize it and the layer stays', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    await typeLayer(app, 30, 80, 'Type');
    await endTyping(app);
    await app.evaluate(() => window.__photopane.select('all'));
    await app.keyboard.press('Delete');
    await expect.poll(() => app.evaluate(() => window.__photopane.dialogs())).toEqual(['PhotoPane']);
    await expect(app.locator('.dlg')).toContainText('rasterize');
    expect(await layerNames(app)).toEqual(['Background', 'Type']);
  });

  test('without a selection, Delete deletes the layers chosen in the panel, a type layer and a group among them, and one Undo brings them back', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
      await pp.addLayer({ name: 'B', x: 100, width: 100, fill: '#0000ff' });
    });
    // a type layer above B (Backspace and Delete while typing edit the text), then A and B grouped below it
    await typeLayer(app, 30, 100, 'Hellox');
    await app.keyboard.press('Backspace');
    await app.keyboard.press('ArrowLeft');
    await app.keyboard.press('Delete');
    await app.keyboard.press('o');
    await endTyping(app);
    expect(await app.evaluate(() => window.__photopane.layer().text)).toBe('Hello');
    await rowName(app, 'A').click();
    await rowName(app, 'B').click({ modifiers: ['Control'] });
    await app.keyboard.press('Control+g');
    await expect.poll(() => layerNames(app)).toEqual(['Background', 'Group 1', 'A', 'B', 'Hello']);
    const before = await app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.kind, l.depth]));
    const steps = (await history(app)).index;

    await rowName(app, 'Group 1').click();
    await rowName(app, 'Hello').click({ modifiers: ['Control'] });
    expect(await chosen(app)).toEqual(['Group 1', 'Hello']);
    await app.keyboard.press('Delete');
    await expect.poll(() => layerNames(app)).toEqual(['Background']);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps[steps + 1]).toBe('cmd.deleteLayer');
    await expect.poll(() => pixel(app, 180, 20)).toEqual([255, 255, 255, 255]);

    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.kind, l.depth]))).toEqual(before);
    // (the picture is put together again with the next frame)
    await expect.poll(() => pixel(app, 180, 20)).toEqual([0, 0, 255, 255]);
    expect(await history(app)).toMatchObject({ index: steps });
  });

  test('Backspace deletes the active layer as Delete does, and the last layer is never deleted', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
    });
    await app.keyboard.press('Backspace');
    await expect.poll(() => layerNames(app)).toEqual(['Background']);
    expect(await history(app)).toMatchObject({ index: 2, steps: ['h.new', 'cmd.newLayer', 'cmd.deleteLayer'] });

    // the only layer stays, and so do two layers that are both chosen (none would be left)
    expect((await app.evaluate(() => window.__photopane.commands())).find(c => c.id === 'clear')?.enabled).toBe(false);
    await app.keyboard.press('Delete');
    await app.keyboard.press('Backspace');
    await app.evaluate(() => window.__photopane.settle());
    expect(await layerNames(app)).toEqual(['Background']);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'A', fill: '#ff0000' }));
    await rowName(app, 'Background').click({ modifiers: ['Control'] });
    expect(await chosen(app)).toEqual(['Background', 'A']);
    await app.keyboard.press('Delete');
    await app.evaluate(() => window.__photopane.settle());
    expect(await layerNames(app)).toEqual(['Background', 'A']);
    expect(await history(app)).toMatchObject({ index: 3 });
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
  });

  test('Edit → Clear is named for what the keys do: Delete Layer without a selection', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
    });
    const editMenu = async () => {
      await app.locator('.menu-btn', { hasText: 'Edit' }).click();
      const labels = await app.locator('.menu-drop .menu-item .mi-label').allTextContents();
      await app.keyboard.press('Escape');
      return labels;
    };
    expect(await editMenu()).toContain('Delete Layer');
    await app.evaluate(() => window.__photopane.select('all'));
    const labels = await editMenu();
    expect(labels).toContain('Clear');
    expect(labels).not.toContain('Delete Layer');
  });

  test('while a polygonal lasso outline is being built, Backspace takes back its last point, and no layer goes', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
      await pp.setTool('lasso', { type: 'poly', mode: 'new', feather: 0 });
    });
    for (const [x, y] of [[20, 20], [120, 20], [120, 80], [180, 110]]) await clickAt(app, x, y);
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Enter');
    // the outline closed with three points: (20, 20) to (120, 80), not out to the fourth one
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).not.toBeNull();
    const sel = (await app.evaluate(() => window.__photopane.document().selection))!;
    expect(Math.abs(sel.x - 20) <= 1 && Math.abs(sel.y - 20) <= 1 && Math.abs(sel.x + sel.w - 120) <= 1 && Math.abs(sel.y + sel.h - 80) <= 1, JSON.stringify(sel)).toBe(true);
    expect(await layerNames(app)).toEqual(['Background', 'A']);
    expect(await history(app)).toMatchObject({ steps: ['h.new', 'cmd.newLayer', 'h.select'] });
  });

  test('while a freehand lasso outline is being drawn, Delete and Backspace leave it and the layers alone', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
      await pp.setTool('lasso', { type: 'free', mode: 'new', feather: 0 });
    });
    const at = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
    let p = await at(20, 20);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    for (const [x, y] of [[150, 20], [150, 90]]) { p = await at(x, y); await app.mouse.move(p.x, p.y, { steps: 5 }); }
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Delete');
    p = await at(20, 90);
    await app.mouse.move(p.x, p.y, { steps: 5 });
    await app.mouse.up();
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).not.toBeNull();
    const sel = (await app.evaluate(() => window.__photopane.document().selection))!;
    expect(sel.w > 120 && sel.h > 60, JSON.stringify(sel)).toBe(true);
    expect(await layerNames(app)).toEqual(['Background', 'A']);
  });

  test('while typing, Backspace stays with the text after a click in the Layers panel: it has the keyboard again, and no layer goes', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
    });
    await typeLayer(app, 30, 80, 'Hello');
    const eye = app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^A$/ }) }).locator('.lrow-eye');
    // (the eye of the other layer: the type layer stays the active one, its text still being edited)
    await eye.click();
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.press('Backspace');
    await expect.poll(() => app.evaluate(() => window.__photopane.layer().text)).toBe('Hell');
    // (a button reached with Tab has the keyboard: the key gives it back to the text, and no layer goes either)
    // (put there by the test, not by a key, it may be taken back by the text a moment later: once it stays)
    await expect(async () => {
      await eye.focus();
      await app.waitForTimeout(100);
      await expect(eye).toBeFocused({ timeout: 100 });
    }).toPass();
    await app.keyboard.press('Tab');
    await expect(app.locator('.text-input-proxy')).not.toBeFocused();
    await app.keyboard.press('Backspace');
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    expect(await app.evaluate(() => window.__photopane.tool().busy)).toBe(true);
    expect(await app.evaluate(() => window.__photopane.layers().length)).toBe(3);
    await endTyping(app);
    expect(await layerNames(app)).toEqual(['Background', 'A', 'Hell']);
  });

  test('Delete held down deletes one layer, not one after another', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      for (const name of ['A', 'B', 'C']) await pp.addLayer({ name, fill: '#ff0000' });
    });
    // (the second and third presses come as the key's repeats)
    await app.keyboard.down('Delete');
    await app.keyboard.down('Delete');
    await app.keyboard.down('Delete');
    await app.keyboard.up('Delete');
    await expect.poll(() => layerNames(app)).toEqual(['Background', 'A', 'B']);
    await app.evaluate(() => window.__photopane.settle());
    expect(await layerNames(app)).toEqual(['Background', 'A', 'B']);
    expect((await history(app)).steps.filter(s => s === 'cmd.deleteLayer')).toHaveLength(1);
  });

  test('a layer\'s right-click menu shows the key beside Delete Layer, and goes when the key deletes the layer', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
      await pp.addLayer({ name: 'B', fill: '#0000ff' });
    });
    await rowName(app, 'B').click({ button: 'right' });
    const menu = app.locator('.ctx-menu');
    await expect(menu).toBeVisible();
    await expect(menu.locator('.menu-item', { hasText: 'Delete Layer' }).locator('.mi-key')).toHaveText(/^(Del|⌫)$/);
    await app.keyboard.press('Delete');
    await expect.poll(() => layerNames(app)).toEqual(['Background', 'A']);
    await expect(menu).toHaveCount(0);
  });

  test('a picture keeps a layer that is not a group: the last layers inside its only group stay', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
    });
    await rowName(app, 'Background').click({ modifiers: ['Control'] });
    await app.keyboard.press('Control+g');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.depth]))).toEqual([['Group 1', 0], ['Background', 1], ['A', 1]]);
    const steps = (await history(app)).index;
    await rowName(app, 'Background').click();
    await rowName(app, 'A').click({ modifiers: ['Control'] });
    expect(await chosen(app)).toEqual(['Background', 'A']);
    const enabled = () => app.evaluate(() => window.__photopane.commands().filter(c => c.id === 'clear' || c.id === 'deleteLayer').map(c => c.enabled));
    expect(await enabled()).toEqual([false, false]);
    await app.keyboard.press('Delete');
    await app.evaluate(() => window.__photopane.settle());
    expect(await layerNames(app)).toEqual(['Group 1', 'Background', 'A']);
    expect(await history(app)).toMatchObject({ index: steps });
    // one of them can go (another row than the last one clicked: two clicks on one name would rename it)
    await rowName(app, 'Background').click();
    await app.keyboard.press('Delete');
    await expect.poll(() => layerNames(app)).toEqual(['Group 1', 'A']);
  });

  for (const tool of ['crop', 'perspCrop']) {
    test(`with the ${tool} frame on the picture, Delete and Backspace delete nothing, and Alt+Backspace still fills`, async ({ app }) => {
      await app.evaluate(async tool => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 200, height: 120 });
        await pp.addLayer({ name: 'A', x: 50, y: 30, width: 100, height: 60, fill: '#ff0000' });
        await pp.setColors({ fg: [0, 0, 255] });
        await pp.setTool(tool);
      }, tool);
      await app.keyboard.press('Delete');
      await app.keyboard.press('Backspace');
      await app.evaluate(() => window.__photopane.settle());
      expect(await layerNames(app)).toEqual(['Background', 'A']);
      expect(await history(app)).toMatchObject({ steps: ['h.new', 'cmd.newLayer'] });
      await app.keyboard.press('Alt+Backspace');
      await expect.poll(() => history(app)).toMatchObject({ steps: ['h.new', 'cmd.newLayer', 'cmd.fill'] });
      await expect.poll(() => pixel(app, 10, 10)).toEqual([0, 0, 255, 255]);
    });
  }

  test('in a text field (the layer opacity) they edit the field, not the layers', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#ff0000' });
    });
    const field = app.locator('.layers-top .num-input');
    await field.click();
    await app.keyboard.press('End');
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Home');
    await app.keyboard.press('Delete');
    await expect(field).toHaveValue('0');
    expect(await layerNames(app)).toEqual(['Background', 'A']);
  });

  test('in the Curves window Delete takes out the chosen point, and no layer goes', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.addLayer({ name: 'A', fill: '#808080' });
    });
    await app.keyboard.press('Control+m');
    const curve = app.locator('.curves-canvas');
    await expect(curve).toBeVisible();
    const box = (await curve.boundingBox())!;
    // a point at input 128 raised to output about 190: the grey gets lighter
    await app.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.25);
    await expect.poll(async () => (await pixel(app, 100, 60))[0]).toBeGreaterThan(160);
    await app.keyboard.press('Delete');
    await expect.poll(async () => (await pixel(app, 100, 60))[0]).toBeLessThan(140);
    expect(await layerNames(app)).toEqual(['Background', 'A']);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual(['Curves']);
  });
});
