import { test, expect, drag, clickAt } from './helpers';
import type { Page } from '@playwright/test';

// The numbers in the names the editor gives new layers («Группа 2», «Слой 3», «Rectangle 2»): the next one after those
// the document has now, so that a number whose layer is gone (its creation undone) is given again and each document
// numbers its own layers.
// (A click or a key reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

/** The layers, bottom to top, groups before what they hold, by name. */
const names = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => l.name));
/** A button at the bottom of the Layers panel, by its tooltip. */
const button = (app: Page, tip: string) => app.locator(`.layers-bottom button[data-tip="${tip}"]`);
/** A row of the History panel, by its place in the list (0: the first step). */
const historyRow = (app: Page, i: number) => app.locator('.hist-row').nth(i);
const tab = (app: Page, name: string) => app.locator('.tab .tab-name', { hasText: new RegExp(`^${name}( •)?$`) });

async function russian(app: Page) {
  await app.addInitScript(() => localStorage.setItem('pp.lang', 'ru'));
  await app.reload();
  await app.waitForFunction(() => !!window.__photopane);
}

test.describe('the number of a new group or layer', () => {
  test('a group whose creation is undone gives its number back: «Группа 1» again after Ctrl+Z and after a click in History', async ({ app }) => {
    await russian(app);
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    await button(app, 'Новая группа').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Группа 1']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => names(app)).toEqual(['Background']);
    await button(app, 'Новая группа').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Группа 1']);

    // a second one, then History clicked back to the step of the first: the next one is «Группа 2» again
    await button(app, 'Новая группа').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Группа 1', 'Группа 2']);
    await expect(historyRow(app, 1)).toHaveText('Новая группа');
    await historyRow(app, 1).click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Группа 1']);
    // (Ctrl+G puts the active group into a new one)
    await app.keyboard.press('Control+g');
    await expect.poll(() => names(app)).toEqual(['Background', 'Группа 2', 'Группа 1']);
  });

  test('a new layer whose creation is undone gives its number back; the first one in a picture with a background is «Layer 1»', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => names(app)).toEqual(['Background']);
    await button(app, 'New layer').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1']);
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1', 'Layer 2']);
    await historyRow(app, 1).click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1']);
    await button(app, 'New layer').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1', 'Layer 2']);

    // a transparent picture's first layer is «Layer 1»: the next one is «Layer 2»
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120, background: null }));
    await expect.poll(() => names(app)).toEqual(['Layer 1']);
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Layer 1', 'Layer 2']);
  });

  test('two documents number their groups and layers each on its own', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120, name: 'First' }));
    await button(app, 'New group').click();
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Group 1', 'Layer 1']);

    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120, name: 'Second' }));
    await button(app, 'New group').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Group 1']);
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Group 1', 'Layer 1']);

    await tab(app, 'First').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.document().name)).toBe('First');
    await button(app, 'New group').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Group 1', 'Layer 1', 'Group 2']);
  });

  test('Merge Visible names its result after the merge: «Layer 1» when the merged layers are gone, after the hidden ones it keeps', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    for (let i = 0; i < 3; i++) await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1', 'Layer 2', 'Layer 3']);
    await app.keyboard.press('Control+Shift+E');
    await expect.poll(() => names(app)).toEqual(['Layer 1']);
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Layer 1', 'Layer 2']);

    // a hidden layer is kept: the merged one is numbered after it
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    for (let i = 0; i < 3; i++) await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1', 'Layer 2', 'Layer 3']);
    await app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Layer 2$/ }) }).locator('.lrow-eye').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Layer 2')!.visible)).toBe(false);
    await app.keyboard.press('Control+Shift+E');
    await expect.poll(() => names(app)).toEqual(['Layer 3', 'Layer 2']);
  });

  test('names given in the other language count: after «Layer 2» made in English, the next one in Russian is «Слой 3»', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    await app.keyboard.press('Control+Shift+N');
    await app.keyboard.press('Control+Shift+N');
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1', 'Layer 2']);
    // the language switched in Settings
    await app.keyboard.press('Control+k');
    await app.locator('.dlg select', { has: app.locator('option[value="ru"]') }).selectOption('ru');
    await expect(app.locator('.dlg-title').last()).toHaveText('Настройки');
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await button(app, 'Новый слой').click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Layer 1', 'Layer 2', 'Слой 3']);
  });
});

test.describe('the number of a new shape or type layer', () => {
  test('a shape whose creation is undone gives its number back, each kind and each document counting its own', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120 });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await drag(app, [20, 20], [80, 60]);
    await expect.poll(() => names(app)).toEqual(['Background', 'Rectangle 1']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => names(app)).toEqual(['Background']);
    await drag(app, [20, 20], [80, 60]);
    await drag(app, [100, 20], [160, 60]);
    await expect.poll(() => names(app)).toEqual(['Background', 'Rectangle 1', 'Rectangle 2']);
    await app.evaluate(() => window.__photopane.setTool('shape', { kind: 'ellipse' }));
    await drag(app, [40, 70], [100, 110]);
    await expect.poll(() => names(app)).toEqual(['Background', 'Rectangle 1', 'Rectangle 2', 'Ellipse 1']);

    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    await drag(app, [40, 70], [100, 110]);
    await expect.poll(() => names(app)).toEqual(['Background', 'Ellipse 1']);
  });

  test('a type layer is «Type 1» while it is typed when the document has no other, after one made and undone too', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 160 });
      await pp.setTool('text');
    });
    const typing = async (x: number, y: number) => {
      await clickAt(app, x, y);
      await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
      return app.evaluate(() => window.__photopane.layer().name);
    };
    expect(await typing(30, 60)).toBe('Type 1');
    await app.keyboard.type('Hi');
    await app.keyboard.press('Escape');
    await expect.poll(() => names(app)).toEqual(['Background', 'Hi']);
    // (named after its text: «Type 1» is free again)
    expect(await typing(30, 130)).toBe('Type 1');
    await app.keyboard.press('Escape');
    await expect.poll(() => names(app)).toEqual(['Background', 'Hi']);
    await app.evaluate(() => window.__photopane.setTool('move'));
    await app.keyboard.press('Control+z');
    await expect.poll(() => names(app)).toEqual(['Background']);
    await app.evaluate(() => window.__photopane.setTool('text'));
    expect(await typing(30, 60)).toBe('Type 1');
  });
});
