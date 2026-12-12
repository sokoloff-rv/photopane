import { test, expect, dialog, quartersFile, memoryFile, pixel, pixels, difference, expectColor, toastText, decode, drag } from './helpers';
import type { Page } from '@playwright/test';

/*
 * A tab's menu (a right click on it, ui/tabs.ts): Close, Close Others, Duplicate, and in the desktop app, for a
 * document kept in a file, Show in Explorer (Reveal in Finder, Show in Folder) and Copy Path. It is for the tab clicked,
 * which need not be the one shown, and the click does not show it.
 */

const tab = (page: Page, name: string) =>
  page.locator('.tab', { has: page.locator('.tab-name', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}( •)?$`) }) });
const active = (page: Page) => page.locator('.tab.on .tab-name');
const tabNames = (page: Page) => page.locator('.tabs-list .tab-name').allTextContents();
const menu = (page: Page) => page.locator('.ctx-menu');
const item = (page: Page, label: string) => menu(page).locator('.menu-item', { has: page.locator('.mi-label', { hasText: new RegExp(`^${label}$`) }) });
/** The menu as it is drawn: each item's label ('-' for a line between them), with «(off)» after an unavailable one. */
const menuRows = (page: Page) => menu(page).locator(':scope > *').evaluateAll(rows =>
  rows.map(r => (r.classList.contains('menu-sep') ? '-' : r.querySelector('.mi-label')!.textContent + (r.classList.contains('disabled') ? ' (off)' : ''))));
/** A real right click on a tab: its menu opens. */
async function openMenu(page: Page, name: string) {
  await tab(page, name).locator('.tab-name').click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
}
const docs = (page: Page) => page.evaluate(() => window.__photopane.documents().map(d => ({ name: d.name, dirty: d.dirty, active: d.active, hasFile: d.hasFile, fileName: d.fileName })));
const question = (page: Page, name: string) => dialog(page, 'PhotoPane').filter({ hasText: `Save changes to the document "${name}" before closing?` });

/** Three new documents, First, Second and Third (red, green, blue), the last one shown. */
const three = (page: Page) => page.evaluate(async () => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 80, height: 60, name: 'First', background: '#ff0000' });
  await pp.newDocument({ width: 80, height: 60, name: 'Second', background: '#00ff00' });
  await pp.newDocument({ width: 80, height: 60, name: 'Third', background: '#0000ff' });
});

test.describe('a tab\'s menu', () => {
  test('opens on a right click for the tab clicked, which is not shown by it; the web version has no items about the file', async ({ app }) => {
    await three(app);
    await openMenu(app, 'First');
    expect(await menuRows(app)).toEqual(['Close', 'Close Others', '-', 'Duplicate']);
    await expect(active(app)).toHaveText('Third');
    expectColor(await pixel(app, 10, 10), [0, 0, 255, 255]);
    // Esc closes it, and nothing has changed
    await app.keyboard.press('Escape');
    await expect(menu(app)).toHaveCount(0);
    expect(await tabNames(app)).toEqual(['First', 'Second', 'Third']);
    await expect(active(app)).toHaveText('Third');
  });

  test('a left press still shows the tab, and the menu of the tab shown works on it', async ({ app }) => {
    await three(app);
    await tab(app, 'First').locator('.tab-name').click();
    await expect(active(app)).toHaveText('First');
    await openMenu(app, 'First');
    await item(app, 'Close').click();
    await expect.poll(() => tabNames(app)).toEqual(['Second', 'Third']);
    await expect(active(app)).toHaveText('Second');
  });

  test('on a Mac a click with Control opens it without showing the tab, as a right click does', async ({ app }) => {
    await app.addInitScript(() => { Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' }, configurable: true }); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await three(app);
    // (what a Mac's browser sends for it: a press of the main button with Control held, then the menu asked for)
    const b = (await tab(app, 'First').locator('.tab-name').boundingBox())!;
    await app.evaluate(([x, y]) => {
      const at = document.elementFromPoint(x, y)!, o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, ctrlKey: true };
      at.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      at.dispatchEvent(new MouseEvent('mousedown', o));
      at.dispatchEvent(new MouseEvent('contextmenu', o));
      at.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }, [b.x + b.width / 2, b.y + b.height / 2]);
    await expect(menu(app)).toBeVisible();
    await expect(active(app)).toHaveText('Third');
    expectColor(await pixel(app, 10, 10), [0, 0, 255, 255]);
    // the menu is the clicked tab's
    await item(app, 'Close').click();
    await expect.poll(() => tabNames(app)).toEqual(['Second', 'Third']);
    await expect(active(app)).toHaveText('Third');
  });

  test('in Russian the items are named in Russian', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await three(app);
    await openMenu(app, 'First');
    expect(await menuRows(app)).toEqual(['Закрыть', 'Закрыть другие', '-', 'Дублировать']);
  });
});

test.describe('Close in a tab\'s menu', () => {
  test('closes a tab that is not shown, the one shown staying shown', async ({ app }) => {
    await three(app);
    await openMenu(app, 'First');
    await item(app, 'Close').click();
    await expect.poll(() => tabNames(app)).toEqual(['Second', 'Third']);
    await expect(active(app)).toHaveText('Third');
    expectColor(await pixel(app, 10, 10), [0, 0, 255, 255]);
    await expect(menu(app)).toHaveCount(0);
  });

  test('asks about unsaved changes as the tab\'s × does: Cancel keeps the tab, Don\'t Save closes it', async ({ app }) => {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.openFile(b, 'Draft.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
      await pp.newDocument({ width: 80, height: 60, name: 'Other' });
    }, await quartersFile(app, 64, 48));
    await openMenu(app, 'Draft');
    await item(app, 'Close').click();
    await expect(question(app, 'Draft')).toBeVisible();
    // (the document asked about is shown)
    await expect(active(app)).toHaveText('Draft •');
    await question(app, 'Draft').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await tabNames(app)).toEqual(['Draft •', 'Other']);
    expectColor(await pixel(app, 12, 12), [192, 42, 220, 255]);

    await openMenu(app, 'Draft');
    await item(app, 'Close').click();
    await question(app, 'Draft').getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect.poll(() => tabNames(app)).toEqual(['Other']);
    expect((await memoryFile(app, 'Draft.png'))?.writes).toBe(0);
  });

  test('closes the empty tab', async ({ app }) => {
    await three(app);
    await app.locator('.tab-add').click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'Second', 'Third', 'New Tab']);
    await tab(app, 'Third').locator('.tab-name').click();
    await openMenu(app, 'New Tab');
    expect(await menuRows(app)).toEqual(['Close', 'Close Others', '-', 'Duplicate (off)']);
    await item(app, 'Close').click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'Second', 'Third']);
    await expect(active(app)).toHaveText('Third');
  });
});

test.describe('Close Others', () => {
  test('closes every other tab, the empty one too, and shows the tab it was asked on', async ({ app }) => {
    await three(app);
    await app.locator('.tab-add').click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'Second', 'Third', 'New Tab']);
    await openMenu(app, 'Second');
    await item(app, 'Close Others').click();
    await expect.poll(() => tabNames(app)).toEqual(['Second']);
    await expect(active(app)).toHaveText('Second');
    expectColor(await pixel(app, 10, 10), [0, 255, 0, 255]);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
  });

  test('asked on the tab shown, a Free Transform under way there goes on, as when the other tabs are closed with their ×', async ({ app }) => {
    await three(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Box', x: 10, y: 10, width: 30, height: 20, fill: '#ffffff' });
      await pp.settle();
    });
    const steps = await app.evaluate(() => window.__photopane.history().index);
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    await openMenu(app, 'Third');
    await item(app, 'Close Others').click();
    await expect.poll(() => tabNames(app)).toEqual(['Third •']);
    await app.waitForTimeout(200);
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
    // (and Esc still cancels it)
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
  });

  test('with a Free Transform under way in the tab asked on, another tab\'s question leaves it so: Cancel keeps it, Save writes that tab', async ({ app }) => {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.openFile(b, 'Other.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
      await pp.newDocument({ width: 80, height: 60, name: 'Kept', background: '#ff0000' });
      await pp.addLayer({ name: 'Box', x: 10, y: 10, width: 30, height: 20, fill: '#ffffff' });
      await pp.settle();
    }, await quartersFile(app, 64, 48));
    const steps = await app.evaluate(() => window.__photopane.history().index);
    const transforming = () => app.evaluate(() => window.__photopane.tool().id === 'transform' && window.__photopane.tool().busy);
    await app.keyboard.press('Control+t');
    await expect.poll(transforming).toBe(true);
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('ArrowRight');
    // asked about the other tab, the one asked on stays shown, its transform under way; Cancel leaves it so
    await openMenu(app, 'Kept');
    await item(app, 'Close Others').click();
    await expect(question(app, 'Other')).toBeVisible();
    await expect(active(app)).toHaveText('Kept •');
    expect(await transforming()).toBe(true);
    await question(app, 'Other').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog(app, 'PhotoPane')).toHaveCount(0);
    await app.evaluate(() => window.__photopane.settle());
    expect(await tabNames(app)).toEqual(['Other •', 'Kept •']);
    await expect(active(app)).toHaveText('Kept •');
    expect(await transforming()).toBe(true);
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
    // Save writes the other tab's picture and closes it; the transform is still under way
    await openMenu(app, 'Kept');
    await item(app, 'Close Others').click();
    await question(app, 'Other').getByRole('button', { name: 'Save', exact: true }).click();
    const save = dialog(app, 'Save As');
    await expect(save).toBeVisible();
    await save.getByRole('button', { name: 'PNG', exact: true }).click();
    await save.locator('input.text-input').fill('Other saved');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => tabNames(app)).toEqual(['Kept •']);
    const written = (await memoryFile(app, 'Other saved.png'))!;
    expect(written.writes).toBe(1);
    const got = await decode(app, written.bytes, [[12, 12], [40, 30]]);
    expect([got.width, got.height]).toEqual([64, 48]);
    expectColor(got.colors[0], [192, 42, 220, 255]);
    expect(await transforming()).toBe(true);
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
    // (and Esc still cancels it)
    await app.keyboard.press('Escape');
    await expect.poll(transforming).toBe(false);
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
  });

  for (const pane of ['left', 'right'] as const) {
    test(`in Compare, asked on the ${pane} pane's tab with a Free Transform under way there, closing the other pane leaves the transform going`, async ({ app }) => {
      await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 80, height: 60, name: 'Kept', background: '#ff0000' });
        await pp.addLayer({ name: 'Box', x: 10, y: 10, width: 30, height: 20, fill: '#ffffff' });
        await pp.run('compare');
        await pp.settle();
      });
      expect(await tabNames(app)).toEqual(['Kept •', 'Kept (copy) •']);
      const name = pane === 'left' ? 'Kept' : 'Kept (copy)', other = pane === 'left' ? 'Kept (copy)' : 'Kept';
      // the pane of `name` made the active one with a click into it
      await app.evaluate(right => {
        const a = window.__photopane.app;
        if ((a.viewport === a.viewportB) !== right) a.activatePane(right ? a.viewportB : a.viewportA);
      }, pane === 'right');
      await expect(active(app)).toHaveText(`${name} •`);
      const steps = await app.evaluate(() => window.__photopane.history().index);
      const transforming = () => app.evaluate(() => window.__photopane.tool().id === 'transform' && window.__photopane.tool().busy);
      await app.keyboard.press('Control+t');
      await expect.poll(transforming).toBe(true);
      await app.keyboard.press('ArrowRight');
      await app.keyboard.press('ArrowRight');
      await openMenu(app, name);
      await item(app, 'Close Others').click();
      await question(app, other).getByRole('button', { name: 'Don\'t Save', exact: true }).click();
      await expect.poll(() => tabNames(app)).toEqual([`${name} •`]);
      expect(await app.evaluate(() => !!window.__photopane.app.split)).toBe(false);
      await app.waitForTimeout(200);
      expect(await transforming()).toBe(true);
      expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
      // (Esc still cancels it: the box where it was)
      await app.keyboard.press('Escape');
      await expect.poll(transforming).toBe(false);
      expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
      expect(await app.evaluate(() => { const l = window.__photopane.layer(); return [l.x, l.y]; })).toEqual([10, 10]);
    });
  }

  for (const pane of ['left', 'right'] as const) {
    for (const how of ['Close Others', 'the other tab\'s ×'] as const) {
      test(`in Compare, a text typed in the ${pane} pane goes on when the other pane closes (${how}): the next letter is typed where the caret was`, async ({ app }) => {
        await app.evaluate(async () => {
          const pp = window.__photopane;
          await pp.newDocument({ width: 400, height: 240, name: 'Kept', background: '#ffffff' });
          await pp.run('compare');
          await pp.settle();
          await pp.setTool('text', { font: 'Arial', size: 48 });
        });
        expect(await tabNames(app)).toEqual(['Kept', 'Kept (copy) •']);
        const name = pane === 'left' ? 'Kept' : 'Kept (copy)', other = pane === 'left' ? 'Kept (copy)' : 'Kept';
        await app.evaluate(right => {
          const a = window.__photopane.app;
          if ((a.viewport === a.viewportB) !== right) a.activatePane(right ? a.viewportB : a.viewportA);
        }, pane === 'right');
        const editing = () => app.evaluate(() => document.activeElement?.classList.contains('text-input-proxy') ?? false);
        const at = await app.evaluate(() => window.__photopane.toScreen(60, 150));
        await app.mouse.click(at.x, at.y);
        await expect.poll(editing).toBe(true);
        await app.keyboard.type('Ab');
        // the caret between the letters
        await app.keyboard.press('ArrowLeft');
        if (how === 'Close Others') {
          await openMenu(app, name);
          await item(app, 'Close Others').click();
        } else await tab(app, other).locator('.tab-x').click();
        // (the copy has unsaved changes: asked about; the original has none)
        if (other === 'Kept (copy)') await question(app, other).getByRole('button', { name: 'Don\'t Save', exact: true }).click();
        await expect.poll(() => tabNames(app)).toEqual([pane === 'left' ? 'Kept' : 'Kept (copy) •']);
        expect(await app.evaluate(() => !!window.__photopane.app.split)).toBe(false);
        // the keyboard is the text's again: C is a letter (not the Crop tool), typed where the caret was
        await expect.poll(editing).toBe(true);
        await app.keyboard.press('c');
        await expect.poll(() => app.evaluate(() => window.__photopane.layer().text)).toBe('Acb');
        expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('text');
        // the hidden textarea is in the view that is left (it goes with the caret, for the input method's window)
        expect(await app.evaluate(() => {
          const a = window.__photopane.app, ta = document.querySelector('.text-input-proxy');
          return !!ta && ta.parentElement === a.viewport.el && !a.viewport.el.classList.contains('hidden');
        })).toBe(true);
      });
    }
  }

  for (const compare of [false, true]) {
    test(`${compare ? 'in Compare, ' : ''}another tab with no unsaved changes closed with its × while a text is typed${compare ? ' in the left pane' : ''}: the next letter is typed, C is not Crop`, async ({ app }) => {
      await app.evaluate(async compare => {
        const pp = window.__photopane;
        if (!compare) await pp.newDocument({ width: 80, height: 60, name: 'Other', background: '#00ff00' });
        await pp.newDocument({ width: 400, height: 240, name: 'Kept', background: '#ffffff' });
        if (compare) {
          await pp.run('compare');
          await pp.settle();
          // (the copy saved: it closes without a question; the left pane active)
          const a = pp.app;
          a.docs[1].dirty = false;
          a.docs[1].name = 'Other';
          a.activatePane(a.viewportA);
          a.update('all');
        }
        await pp.setTool('text', { font: 'Arial', size: 48 });
      }, compare);
      expect(await tabNames(app)).toEqual(compare ? ['Kept', 'Other'] : ['Other', 'Kept']);
      await expect(active(app)).toHaveText('Kept');
      const editing = () => app.evaluate(() => document.activeElement?.classList.contains('text-input-proxy') ?? false);
      const at = await app.evaluate(() => window.__photopane.toScreen(60, 150));
      await app.mouse.click(at.x, at.y);
      await expect.poll(editing).toBe(true);
      await app.keyboard.type('Ab');
      await tab(app, 'Other').locator('.tab-x').click();
      await expect.poll(() => tabNames(app)).toEqual(['Kept']);
      expect(await app.evaluate(() => !!window.__photopane.app.split)).toBe(false);
      await expect.poll(editing).toBe(true);
      await app.keyboard.press('c');
      await expect.poll(() => app.evaluate(() => window.__photopane.layer().text)).toBe('Abc');
      expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('text');
    });
  }

  for (const how of ['Close Others', 'the other tab\'s ×'] as const) {
    test(`Cancel on another tab's question (${how}) while a text is typed in the tab shown gives the text the keyboard back: D typed next is a letter`, async ({ app }) => {
      await app.evaluate(async b => {
        const pp = window.__photopane;
        await pp.openFile(b, 'Other.png');
        await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
        await pp.newDocument({ width: 400, height: 240, name: 'Kept', background: '#ffffff' });
        await pp.setColors({ fg: [220, 20, 20], bg: [20, 40, 220] });
        await pp.setTool('text', { font: 'Arial', size: 48 });
      }, await quartersFile(app, 64, 48));
      const editing = () => app.evaluate(() => document.activeElement?.classList.contains('text-input-proxy') ?? false);
      const at = await app.evaluate(() => window.__photopane.toScreen(60, 150));
      await app.mouse.click(at.x, at.y);
      await expect.poll(editing).toBe(true);
      await app.keyboard.type('Ab');
      if (how === 'Close Others') {
        await openMenu(app, 'Kept');
        await item(app, 'Close Others').click();
      } else await tab(app, 'Other').locator('.tab-x').click();
      await question(app, 'Other').getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(dialog(app, 'PhotoPane')).toHaveCount(0);
      expect(await tabNames(app)).toEqual(['Other •', 'Kept']);
      await expect(active(app)).toHaveText('Kept');
      await expect.poll(editing).toBe(true);
      await app.keyboard.press('d');
      await expect.poll(() => app.evaluate(() => window.__photopane.layer().text)).toBe('Abd');
      expect(await app.evaluate(() => window.__photopane.colors())).toEqual({ fg: [220, 20, 20], bg: [20, 40, 220] });
    });
  }

  test('is unavailable with a single tab', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 80, height: 60, name: 'Only' }));
    await openMenu(app, 'Only');
    expect(await menuRows(app)).toEqual(['Close', 'Close Others (off)', '-', 'Duplicate']);
    await item(app, 'Close Others').click();
    // (a click on it does nothing, and leaves the menu open)
    await expect(menu(app)).toBeVisible();
    expect(await tabNames(app)).toEqual(['Only']);
  });

  /** Keep (clean), One (changed, a file), Clean, Two (changed, a file): the last one shown. */
  async function mixed(app: Page) {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 80, height: 60, name: 'Keep', background: '#ff0000' });
      await pp.openFile(b, 'One.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
      await pp.newDocument({ width: 80, height: 60, name: 'Clean' });
      await pp.openFile(b, 'Two.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#10e0a0');
    }, await quartersFile(app, 64, 48));
    expect(await tabNames(app)).toEqual(['Keep', 'One •', 'Clean', 'Two •']);
    await expect(active(app)).toHaveText('Two •');
  }

  test('asks about each changed document in the tabs\' order; Don\'t Save closes it, Cancel stops the rest', async ({ app }) => {
    await mixed(app);
    await openMenu(app, 'Keep');
    await item(app, 'Close Others').click();
    // the first changed one is shown and asked about; nothing after it is closed yet
    await expect(question(app, 'One')).toBeVisible();
    await expect(active(app)).toHaveText('One •');
    expect(await tabNames(app)).toEqual(['Keep', 'One •', 'Clean', 'Two •']);
    await question(app, 'One').getByRole('button', { name: "Don't Save", exact: true }).click();
    // it closes, the unchanged one after it closes unasked, and the next changed one is asked about
    await expect(question(app, 'Two')).toBeVisible();
    await expect(active(app)).toHaveText('Two •');
    await expect.poll(() => tabNames(app)).toEqual(['Keep', 'Two •']);
    await question(app, 'Two').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog(app, 'PhotoPane')).toHaveCount(0);
    // cancelled: it stays, changed and shown, with the tab asked on
    await expect.poll(() => tabNames(app)).toEqual(['Keep', 'Two •']);
    await expect(active(app)).toHaveText('Two •');
    expectColor(await pixel(app, 12, 12), [16, 224, 160, 255]);
    expect((await memoryFile(app, 'One.png'))?.writes).toBe(0);
    expect((await memoryFile(app, 'Two.png'))?.writes).toBe(0);
  });

  test('Cancel on the first question closes nothing', async ({ app }) => {
    await mixed(app);
    await openMenu(app, 'Keep');
    await item(app, 'Close Others').click();
    await question(app, 'One').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog(app, 'PhotoPane')).toHaveCount(0);
    await app.evaluate(() => window.__photopane.settle());
    expect(await tabNames(app)).toEqual(['Keep', 'One •', 'Clean', 'Two •']);
    await expect(active(app)).toHaveText('One •');
  });

  test('Save writes the document, closes it and goes on to the next', async ({ app }) => {
    await mixed(app);
    await openMenu(app, 'Keep');
    await item(app, 'Close Others').click();
    await expect(question(app, 'One')).toBeVisible();
    // Enter is Save: the save window, the file written, the tab closed
    await app.keyboard.press('Enter');
    const save = dialog(app, 'Save As');
    await expect(save).toBeVisible();
    await save.getByRole('button', { name: 'PNG', exact: true }).click();
    await save.locator('input.text-input').fill('One saved');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(question(app, 'Two')).toBeVisible();
    await expect.poll(() => tabNames(app)).toEqual(['Keep', 'Two •']);
    expect((await memoryFile(app, 'One saved.png'))?.writes).toBe(1);
    await question(app, 'Two').getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect.poll(() => tabNames(app)).toEqual(['Keep']);
    await expect(active(app)).toHaveText('Keep');
    expectColor(await pixel(app, 10, 10), [255, 0, 0, 255]);
    expect((await memoryFile(app, 'Two.png'))?.writes).toBe(0);
  });

  test('two tabs of one file both saved over it: the second asks first, and goes to another file or back to its save window', async ({ app }) => {
    // Shot.png opened twice (one file, two tabs), a different change in each; Keep after them
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      const one = await pp.openFile(b, 'Shot.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
      await pp.openFile(b, 'Shot.png', { file: false });
      const d1 = pp.app.docs.find(d => d.id === one.id)!, d2 = pp.app.doc!;
      d2.fileHandle = d1.fileHandle; d2.fileName = d1.fileName;
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#10e0a0');
      await pp.newDocument({ width: 80, height: 60, name: 'Keep' });
    }, await quartersFile(app, 64, 48));
    expect(await tabNames(app)).toEqual(['Shot •', 'Shot •', 'Keep']);
    const saveOver = async () => {
      const save = dialog(app, 'Save As');
      await expect(save).toBeVisible();
      await save.getByRole('button', { name: 'PNG', exact: true }).click();
      await expect(save.locator('input.text-input')).toHaveValue('Shot');
      await save.getByRole('button', { name: 'Save', exact: true }).click();
    };
    await openMenu(app, 'Keep');
    await item(app, 'Close Others').click();
    // the first: saved over its file, as always
    await question(app, 'Shot').getByRole('button', { name: 'Save', exact: true }).click();
    await saveOver();
    await expect.poll(() => tabNames(app)).toEqual(['Shot •', 'Keep']);
    expect((await memoryFile(app, 'Shot.png'))?.writes).toBe(1);
    // the second: asked before that version is replaced
    await question(app, 'Shot').getByRole('button', { name: 'Save', exact: true }).click();
    await saveOver();
    const warn = dialog(app, 'PhotoPane').filter({ hasText: '"Shot.png" has just been saved from another tab.' });
    await expect(warn).toBeVisible();
    // Cancel: back to the save window, nothing written
    await warn.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(warn).toHaveCount(0);
    await expect(dialog(app, 'Save As')).toBeVisible();
    expect((await memoryFile(app, 'Shot.png'))?.writes).toBe(1);
    // Save As…: the system's save window, where another name is picked
    await app.evaluate(() => {
      const w = window as any, pick = w.showSaveFilePicker;
      w.showSaveFilePicker = (o: { suggestedName?: string }) => pick({ ...o, suggestedName: 'Shot (2).png' });
    });
    await dialog(app, 'Save As').getByRole('button', { name: 'Save', exact: true }).click();
    await warn.getByRole('button', { name: 'Save As…', exact: true }).click();
    await expect.poll(() => tabNames(app)).toEqual(['Keep']);
    // each version in a file of its own
    expect((await memoryFile(app, 'Shot.png'))?.writes).toBe(1);
    expect((await memoryFile(app, 'Shot (2).png'))?.writes).toBe(1);
    expectColor((await decode(app, (await memoryFile(app, 'Shot.png'))!.bytes, [[12, 12]])).colors[0], [192, 42, 220, 255]);
    expectColor((await decode(app, (await memoryFile(app, 'Shot (2).png'))!.bytes, [[12, 12]])).colors[0], [16, 224, 160, 255]);
  });
});

test.describe('Duplicate', () => {
  /**
   * Photo, opened from a file and as saved: a picture with a half-transparent layer that has a stroke, guides,
   * a selection, 300 ppi and the Display P3 profile; and another document after it, the one shown.
   */
  async function photo(app: Page) {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.openFile(b, 'Photo.png');
      await pp.addLayer({ name: 'Box', x: 10, y: 8, width: 30, height: 20, fill: '#c02adc', opacity: 0.5, effects: { stroke: [{ enabled: true, size: 3 }] } });
      await pp.run('selectAll');
      await pp.run('colorProfile');
    }, await quartersFile(app, 64, 48));
    // (assigned in its window: the pixels stay, the profile is the document's)
    const profile = dialog(app, 'Color Profile');
    await profile.getByRole('button', { name: 'Display P3', exact: true }).last().click();
    await app.keyboard.press('Escape');
    await expect(profile).toHaveCount(0);
    return app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      d.ppi = 300;
      d.guides = { h: [12], v: [20, 40] };
      pp.app.guidesEdited(d);
      // (as after Ctrl+S)
      d.dirty = false;
      const id = d.id;
      await pp.newDocument({ width: 80, height: 60, name: 'Other' });
      return id;
    });
  }
  /** What a document holds, to compare a copy with its original. */
  const held = (app: Page, id: number) => app.evaluate(id => {
    const pp = window.__photopane, d = pp.app.docs.find(x => x.id === id)!, info = pp.document(id);
    return {
      size: [info.width, info.height], ppi: info.ppi, guides: info.guides, selection: info.selection,
      profile: d.colorProfile?.name ?? null, icc: d.iccProfile ? d.iccProfile.length : 0,
      layers: pp.layers(id).map(l => ({ name: l.name, kind: l.kind, x: l.x, y: l.y, width: l.width, height: l.height, opacity: l.opacity, effects: l.effects })),
    };
  }, id);

  test('makes a copy of the document in the next tab, not saved and with no file, and shows it', async ({ app }) => {
    const id = await photo(app);
    const before = await app.evaluate(id => window.__photopane.history(id), id);
    await expect(active(app)).toHaveText('Other');
    await openMenu(app, 'Photo');
    await item(app, 'Duplicate').click();
    await expect.poll(() => tabNames(app)).toEqual(['Photo', 'Photo (copy) •', 'Other']);
    await expect(active(app)).toHaveText('Photo (copy) •');
    const all = await docs(app);
    // the copy is a new document without a file; the original is still its file's, as saved
    expect(all[1]).toEqual({ name: 'Photo (copy)', dirty: true, active: true, hasFile: false, fileName: null });
    expect(all[0]).toEqual({ name: 'Photo', dirty: false, active: false, hasFile: true, fileName: 'Photo.png' });
    expect((await memoryFile(app, 'Photo.png'))?.writes).toBe(0);
    expect(await app.evaluate(id => window.__photopane.history(id), id)).toEqual(before);
    // its History starts at the copy
    const copy = await app.evaluate(() => window.__photopane.document().id);
    expect(await app.evaluate(() => window.__photopane.history())).toEqual({ index: 0, steps: ['h.duplicateDoc'], canUndo: false, canRedo: false });

    // the same picture: layers, style, guides, selection, resolution, profile, pixels
    const [o, c] = [await held(app, id), await held(app, copy)];
    expect(c).toEqual(o);
    expect(o.profile).toMatch(/P3/);
    expect(o.ppi).toBe(300);
    expect(o.layers.map(l => l.name)).toEqual(['Background', 'Box']);
    const [po, pc] = [await app.evaluate(id => { const p = window.__photopane.pixels({ doc: id }); return { width: p.width, height: p.height, data: Array.from(p.data) }; }, id), await pixels(app)];
    expect(difference(po, pc).max).toBe(0);
    // (the layers are the copy's own)
    const ids = await app.evaluate(([a, b]) => [window.__photopane.layers(a).map(l => l.id), window.__photopane.layers(b).map(l => l.id)], [id, copy] as const);
    expect(ids[0].some(x => ids[1].includes(x))).toBe(false);
  });

  test('its groups are open or closed as the original\'s are now, though that is no step of History', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 80, height: 60, name: 'Folders' });
      for (const n of ['A', 'B']) {
        const l = await pp.addLayer({ name: n, x: 10, y: 10, width: 20, height: 20, fill: '#c02adc' });
        await pp.setActiveLayer(l.id);
        await pp.run('groupLayers');
        await pp.setActiveLayer(pp.layers()[0].id);
      }
    });
    const groupRow = (name: string) => app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
    const expanded = () => app.evaluate(() => window.__photopane.app.doc!.layers.filter(l => l.isGroup).map(l => [l.name, l.expanded]));
    expect(await expanded()).toEqual([['Group 2', true], ['Group 1', true]]);
    // Group 1 closed by its arrow in the panel, no step made
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    await groupRow('Group 1').locator('.lrow-chev').click();
    expect(await expanded()).toEqual([['Group 2', true], ['Group 1', false]]);
    expect(await app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps);
    await openMenu(app, 'Folders');
    await item(app, 'Duplicate').click();
    await expect(active(app)).toHaveText('Folders (copy) •');
    expect(await expanded()).toEqual([['Group 2', true], ['Group 1', false]]);
    await expect(groupRow('A')).toHaveCount(0);
    await expect(groupRow('B')).toHaveCount(1);
  });

  test('the copy and the original change apart', async ({ app }) => {
    const id = await photo(app);
    await openMenu(app, 'Photo');
    await item(app, 'Duplicate').click();
    await expect(active(app)).toHaveText('Photo (copy) •');
    const untouched = await app.evaluate(id => { const p = window.__photopane.pixels({ doc: id }); return { width: p.width, height: p.height, data: Array.from(p.data) }; }, id);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select(null);
      await pp.fillRect(pp.layers()[0].id, { x: 0, y: 0, w: 64, h: 48 }, '#101010');
    });
    expectColor(await pixel(app, 60, 44), [16, 16, 16, 255]);
    const after = await app.evaluate(id => { const p = window.__photopane.pixels({ doc: id }); return { width: p.width, height: p.height, data: Array.from(p.data) }; }, id);
    expect(difference(untouched, after).max).toBe(0);
    expect((await docs(app))[0]).toMatchObject({ name: 'Photo', dirty: false });
    // undone in the copy, back to the copied picture and no further
    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().index)).toBe(0);
    // (the picture is put together anew with the next frame)
    await app.evaluate(() => window.__photopane.settle());
    const back = await pixels(app);
    expect(difference(untouched, back).max).toBe(0);
    await app.keyboard.press('Control+z');
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(0);
  });

  test('Save As offers a copy its whole name, a dot in it no extension; the original its file\'s name', async ({ app }) => {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.openFile(b, 'Poster.v2.png');
    }, await quartersFile(app, 64, 48));
    const offered = async () => {
      await app.keyboard.press('Control+Shift+s');
      const save = dialog(app, 'Save As');
      await expect(save).toBeVisible();
      const name = await save.locator('input.text-input').inputValue();
      await app.keyboard.press('Escape');
      await expect(save).toHaveCount(0);
      return name;
    };
    expect(await offered()).toBe('Poster.v2');
    await openMenu(app, 'Poster.v2');
    await item(app, 'Duplicate').click();
    await expect(active(app)).toHaveText('Poster.v2 (copy) •');
    expect(await offered()).toBe('Poster.v2 (copy)');
  });

  test('a copy of the document shown comes after it, and a copy of a copy is named so', async ({ app }) => {
    await three(app);
    await openMenu(app, 'Third');
    await item(app, 'Duplicate').click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'Second', 'Third', 'Third (copy) •']);
    await openMenu(app, 'First');
    await item(app, 'Duplicate').click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'First (copy) •', 'Second', 'Third', 'Third (copy) •']);
    await expect(active(app)).toHaveText('First (copy) •');
    expectColor(await pixel(app, 10, 10), [255, 0, 0, 255]);
    await openMenu(app, 'First (copy)');
    await item(app, 'Duplicate').click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'First (copy) •', 'First (copy) (copy) •', 'Second', 'Third', 'Third (copy) •']);
    // closing a copy asks, as any document not saved yet
    await openMenu(app, 'Third (copy)');
    await item(app, 'Close').click();
    await expect(question(app, 'Third (copy)')).toBeVisible();
    await question(app, 'Third (copy)').getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect.poll(() => tabNames(app)).toEqual(['First', 'First (copy) •', 'First (copy) (copy) •', 'Second', 'Third']);
  });

  test('selected pixels moved before, moved again in the copy, leave what they had covered as in the original', async ({ app }) => {
    // a red square on blue, selected and moved with the Move tool: it covers blue at 120…160
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 150, name: 'Moved', background: '#0000ff' });
      pp.app.settings.snap = false;
      await pp.fillRect(undefined, { x: 20, y: 20, w: 40, h: 40 }, '#ff0000');
      await pp.select({ rect: [20, 20, 40, 40] });
      await pp.setTool('move');
    });
    await drag(app, [40, 40], [140, 40]);
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('h.move');
    await openMenu(app, 'Moved');
    await item(app, 'Duplicate').click();
    await expect(active(app)).toHaveText('Moved (copy) •');
    // moved on in the copy, the square leaves the blue it covered, as in the original (not a hole)
    await drag(app, [140, 40], [140, 110]);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await pixel(app, 130, 30), [0, 0, 255, 255]);
    expectColor(await pixel(app, 130, 100), [255, 0, 0, 255]);
    // (where it was first taken from stays a hole, one only)
    expectColor(await pixel(app, 30, 30), [0, 0, 0, 0]);
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.duplicateDoc', 'h.move']);
  });
});

/**
 * The desktop app, stood in for in the page: its bridge (window.__TAURI_INTERNALS__) with a disk of files by path,
 * read when the editor opens them, and the commands the page sends recorded in `window.__sent` (the plugins' own left
 * out). `system`: what the system says it is (Windows, macOS, Linux); `revealFails`: the error the app gives when it
 * is asked to show the file ('gone': the file is not there any more; another: the file manager could not show it).
 */
async function desktopApp(page: Page, files: Record<string, string>, o: { system?: string; revealFails?: string } = {}) {
  await page.evaluate(({ files, o }) => {
    const w = window as any;
    w.__disk = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, window.__photopane.bytes(b).slice().buffer]));
    const sent: [string, unknown][] = (w.__sent = []);
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 0,
      invoke: async (cmd: string, args: { path?: string }) => {
        if (cmd === 'plugin:fs|read_file') return w.__disk[args.path!].slice(0);
        if (cmd.startsWith('plugin:')) return undefined;
        sent.push([cmd, args]);
        if (cmd === 'reveal_file' && o.revealFails) throw o.revealFails;
        return undefined;
      },
    };
    if (o.system) Object.defineProperty(navigator, 'userAgentData', { value: { platform: o.system }, configurable: true });
  }, { files, o });
}
/** The system hands files over (opened with PhotoPane from the file manager): documents kept in those files. */
const handOver = (page: Page, ...paths: string[]) => page.evaluate(async paths => { await window.__photopane.internals.desktop.openPaths(paths); await window.__photopane.settle(); }, paths);
const sent = (page: Page, cmd: string) => page.evaluate(cmd => ((window as any).__sent as [string, unknown][]).filter(c => c[0] === cmd).map(c => c[1]), cmd);
/** The page's clipboard stood in for: what is written to it is kept in `window.__copied` (`refuses`: it takes nothing). */
const clipboard = (page: Page, refuses = false) => page.evaluate(refuses => {
  const w = window as any;
  w.__copied = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (s: string) => { if (refuses) throw new DOMException('Write permission denied.', 'NotAllowedError'); w.__copied.push(s); } },
  });
}, refuses);
const copied = (page: Page) => page.evaluate(() => (window as any).__copied as string[]);

// (spaces, a comma, Cyrillic: a path is passed on as it is)
const PATH = 'C:\\Users\\me\\Мои фото, 2026\\Photo one.png';

test.describe('in the desktop app, a tab\'s menu', () => {
  test('has the two items about the file, available for a document kept in a file and not for one that is not', async ({ app }) => {
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system: 'Windows' });
    await handOver(app, PATH);
    await app.evaluate(() => window.__photopane.newDocument({ width: 80, height: 60, name: 'Fresh' }));
    expect(await tabNames(app)).toEqual(['Photo one', 'Fresh']);
    await openMenu(app, 'Photo one');
    expect(await menuRows(app)).toEqual(['Close', 'Close Others', '-', 'Duplicate', '-', 'Show in Explorer', 'Copy Path']);
    await app.keyboard.press('Escape');
    await openMenu(app, 'Fresh');
    expect(await menuRows(app)).toEqual(['Close', 'Close Others', '-', 'Duplicate', '-', 'Show in Explorer (off)', 'Copy Path (off)']);
    // (clicked all the same, they do nothing)
    await clipboard(app);
    await item(app, 'Show in Explorer').click();
    await item(app, 'Copy Path').click();
    await app.evaluate(() => window.__photopane.settle());
    expect(await sent(app, 'reveal_file')).toEqual([]);
    expect(await copied(app)).toEqual([]);
    await app.keyboard.press('Escape');
    // a copy of the document in the file has no file of its own
    await openMenu(app, 'Photo one');
    await item(app, 'Duplicate').click();
    await expect.poll(() => tabNames(app)).toEqual(['Photo one', 'Photo one (copy) •', 'Fresh']);
    await openMenu(app, 'Photo one (copy)');
    expect((await menuRows(app)).slice(-2)).toEqual(['Show in Explorer (off)', 'Copy Path (off)']);
  });

  test('Show in Explorer asks the app to show the file, by its whole path as it is', async ({ app }) => {
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system: 'Windows' });
    await handOver(app, PATH);
    await app.evaluate(() => window.__photopane.newDocument({ width: 80, height: 60, name: 'Fresh' }));
    // (from the menu of a tab that is not shown)
    await openMenu(app, 'Photo one');
    await item(app, 'Show in Explorer').click();
    await expect.poll(() => sent(app, 'reveal_file')).toEqual([{ path: PATH }]);
    await expect(menu(app)).toHaveCount(0);
    await expect(active(app)).toHaveText('Fresh');
    expect(await toastText(app)).toEqual([]);
  });

  test('says so when the file is not there any more', async ({ app }) => {
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system: 'Windows', revealFails: 'gone' });
    await handOver(app, PATH);
    await openMenu(app, 'Photo one');
    await item(app, 'Show in Explorer').click();
    await expect(app.locator('.toast.error')).toHaveText('Could not show the file: it was moved, renamed or deleted');
    expect(await sent(app, 'reveal_file')).toEqual([{ path: PATH }]);
  });

  test('when the file is there and the file manager could not show it, says only that', async ({ app }) => {
    for (const [system, text] of [['Windows', 'Could not show the file in Explorer'], ['macOS', 'Could not show the file in Finder'], ['Linux', "Could not open the file's folder"]]) {
      await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system, revealFails: 'the folder could not be opened (0x80070057)' });
      await app.evaluate(() => window.__photopane.closeAll());
      await handOver(app, PATH);
      await openMenu(app, 'Photo one');
      await item(app, system === 'Windows' ? 'Show in Explorer' : system === 'macOS' ? 'Reveal in Finder' : 'Show in Folder').click();
      await expect(app.locator('.toast.error').last(), system).toHaveText(text);
    }
  });

  test('Copy Path puts the whole path on the clipboard and says so', async ({ app }) => {
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system: 'Windows' });
    await handOver(app, PATH);
    await clipboard(app);
    await openMenu(app, 'Photo one');
    await item(app, 'Copy Path').click();
    await expect.poll(() => copied(app)).toEqual([PATH]);
    await expect(app.locator('.toast')).toHaveText('Path copied');
    expect(await sent(app, 'reveal_file')).toEqual([]);
  });

  test('Copy Path where the page\'s clipboard refuses a write copies it as a selection, and says when nothing took it', async ({ app }) => {
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system: 'Linux' });
    await handOver(app, PATH);
    await clipboard(app, true);
    // (the browser's own copy command stood in for: what is selected when it is asked for)
    await app.evaluate(() => {
      const w = window as any;
      w.__selected = [];
      document.execCommand = ((cmd: string) => {
        const f = document.activeElement as HTMLTextAreaElement | null;
        w.__selected.push([cmd, f?.value.slice(f.selectionStart ?? 0, f.selectionEnd ?? 0)]);
        return !w.__copyRefused;
      }) as typeof document.execCommand;
    });
    await openMenu(app, 'Photo one');
    await item(app, 'Copy Path').click();
    await expect.poll(() => app.evaluate(() => (window as any).__selected)).toEqual([['copy', PATH]]);
    await expect(app.locator('.toast')).toHaveText('Path copied');
    // (the field it was copied from is gone)
    expect(await app.locator('body > textarea').count()).toBe(0);
    await app.evaluate(() => { (window as any).__copyRefused = true; });
    await openMenu(app, 'Photo one');
    await item(app, 'Copy Path').click();
    await expect(app.locator('.toast.error')).toHaveText('Could not copy the path');
  });

  const MANAGERS = [['Windows', 'explorer', 'Show in Explorer', 'Открыть в проводнике'], ['macOS', 'finder', 'Reveal in Finder', 'Показать в Finder'], ['Linux', 'folder', 'Show in Folder', 'Показать в папке']];
  for (const [system, id, label] of MANAGERS) {
    test(`names the file manager as the system does: ${label} on ${system}`, async ({ app }) => {
      const path = system === 'Windows' ? PATH : '/home/me/Мои фото, 2026/Photo one.png';
      await desktopApp(app, { [path]: await quartersFile(app, 64, 48) }, { system });
      await handOver(app, path);
      expect(await app.evaluate(() => window.__photopane.internals.desktop.fileManager())).toBe(id);
      await openMenu(app, 'Photo one');
      expect((await menuRows(app)).slice(-2)).toEqual([label, 'Copy Path']);
      await item(app, label).click();
      await expect.poll(() => sent(app, 'reveal_file')).toEqual([{ path }]);
    });
  }

  test('in Russian the items about the file are named in Russian, for each system', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) });
    await handOver(app, PATH);
    for (const [system, , , label] of MANAGERS) {
      await app.evaluate(system => { Object.defineProperty(navigator, 'userAgentData', { value: { platform: system }, configurable: true }); }, system);
      await openMenu(app, 'Photo one');
      expect(await menuRows(app), system).toEqual(['Закрыть', 'Закрыть другие (off)', '-', 'Дублировать', '-', label, 'Скопировать путь']);
      await app.keyboard.press('Escape');
      await expect(menu(app)).toHaveCount(0);
    }
    await clipboard(app);
    await openMenu(app, 'Photo one');
    await item(app, 'Скопировать путь').click();
    await expect(app.locator('.toast')).toHaveText('Путь скопирован');
  });

  test('where the system does not say what it is by `userAgentData`, its platform name tells', async ({ app }) => {
    const names = await app.evaluate(() => {
      const fm = window.__photopane.internals.desktop.fileManager;
      const as = (platform: string) => {
        Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true });
        Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
        return fm();
      };
      return [as('Win32'), as('MacIntel'), as('Linux x86_64')];
    });
    expect(names).toEqual(['explorer', 'finder', 'folder']);
  });

  test('a document\'s path is known only in the desktop app, for a document kept in a file there', async ({ app }) => {
    const web = await app.evaluate(async () => {
      const pp = window.__photopane, { docPath } = pp.internals.desktop;
      await pp.newDocument({ width: 80, height: 60, name: 'Fresh' });
      const fresh = docPath(pp.app.doc!);
      // (a document with what the desktop app keeps for a file, in a browser: still no path)
      return [fresh, docPath({ fileHandle: { tauriPath: 'C:\\a.png', name: 'a.png' } })];
    });
    expect(web).toEqual([null, null]);
    await desktopApp(app, { [PATH]: await quartersFile(app, 64, 48) }, { system: 'Windows' });
    await handOver(app, PATH);
    const desktop = await app.evaluate(() => {
      const pp = window.__photopane, { docPath } = pp.internals.desktop;
      return [docPath(pp.app.doc!), docPath(pp.app.docs[0]), docPath({ fileHandle: null }), docPath({ fileHandle: { name: 'x.png' } })];
    });
    expect(desktop).toEqual([PATH, null, null, null]);
  });
});
