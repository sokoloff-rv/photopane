import { test, expect } from './helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * The pointer moved from a row across the gap into its submenu a quarter of a pixel at a time (as a mouse moves on a
 * screen of 125 or 150 %): the submenu stays open all the way.
 */
async function crossGap(app: Page, row: Locator, sub: Locator) {
  const r = (await row.boundingBox())!;
  const y = r.y + r.height / 2;
  await app.mouse.move(r.x + r.width / 2, y);
  await expect(sub).toBeVisible();
  const s = (await sub.boundingBox())!;
  const right = s.x >= r.x + r.width - 2;
  const [from, to] = right ? [r.x + r.width - 2, s.x + 3] : [r.x + 2, s.x + s.width - 3];
  for (let x = from; right ? x <= to : x >= to; x += right ? 0.25 : -0.25) {
    await app.mouse.move(x, y);
    expect(await sub.isVisible(), `the submenu with the pointer at x = ${x}`).toBe(true);
  }
}

const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });

test.describe('submenus', () => {
  test('the Color submenu of a layer, on the left of its menu, stays open on the way to it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 60, height: 40 });
      await pp.addLayer({ name: 'One' });
    });
    await row(app, 'One').click({ button: 'right' });
    const color = app.locator('.ctx-menu > .menu-item.has-sub', { hasText: 'Color' });
    const sub = color.locator('.menu-drop.sub');
    await crossGap(app, color, sub);
    // (the Layers panel is at the window's right edge: it opened on the left)
    expect((await sub.boundingBox())!.x).toBeLessThan((await color.boundingBox())!.x);
    await sub.locator('.menu-item', { hasText: 'Blue' }).click();
    expect((await app.evaluate(() => window.__photopane.layers().map(l => l.color)))).toEqual(['none', 'blue']);
  });

  test('Image → Image Rotation stays open on the way to it', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 60, height: 40 }));
    await app.locator('.menu-btn', { hasText: 'Image' }).click();
    const rotation = app.locator('.menu.open .menu-item.has-sub', { hasText: 'Image Rotation' });
    await crossGap(app, rotation, rotation.locator('.menu-drop.sub'));
  });

  test('File → Open Recent stays open on the way to it', async ({ app }) => {
    await app.locator('.menu-btn', { hasText: 'File' }).click();
    const recent = app.locator('.menu.open .menu-item.has-sub', { hasText: 'Open Recent' });
    // (offered only where a file can be opened again: not in Safari)
    test.skip(!(await recent.count()), 'no Open Recent in this browser');
    await crossGap(app, recent, recent.locator('.menu-drop.sub'));
    await expect(recent.locator('.menu-drop.sub')).toContainText('No recent files');
  });

  test('a click on the row below a submenu\'s row, beside the submenu, reaches that row', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 60, height: 40, background: null });
      await pp.addLayer({ name: 'One', x: 10, y: 10, width: 20, height: 10, fill: '#c00' });
    });
    await row(app, 'One').click({ button: 'right' });
    const color = app.locator('.ctx-menu > .menu-item.has-sub', { hasText: 'Color' });
    const c = (await color.boundingBox())!;
    await app.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await expect(color.locator('.menu-drop.sub')).toBeVisible();
    // its left edge, next to the submenu that opened on the left
    const below = (await app.locator('.ctx-menu > .menu-item', { hasText: 'Select layer pixels' }).boundingBox())!;
    await app.mouse.click(below.x + 2, below.y + below.height / 2);
    await expect(app.locator('.ctx-menu')).toHaveCount(0);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 10, y: 10, w: 20, h: 10 });
  });
});

test.describe('right-click menus', () => {
  test("Esc pressed right after a layer's menu shows, while the page is busy, closes it", async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 60, height: 40 });
      await pp.addLayer({ name: 'One' });
    });
    const name = (await row(app, 'One').locator('.lrow-name').boundingBox())!;
    // the menu opened as a right click opens it, and the page kept busy for 300 ms after that; Esc is pressed once the
    // page says the menu is there, so it waits for the page
    const shown = app.waitForEvent('console', m => m.text() === 'menu shown');
    const busy = app.evaluate(([x, y]) => {
      document.elementFromPoint(x, y)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
      console.log(document.querySelector('.ctx-menu') ? 'menu shown' : 'no menu');
      const t = performance.now();
      while (performance.now() - t < 300) { /* busy */ }
    }, [name.x + name.width / 2, name.y + name.height / 2]);
    await shown;
    await app.keyboard.press('Escape');
    await busy;
    await expect(app.locator('.ctx-menu')).toHaveCount(0);
  });
});

test.describe('menu bar', () => {
  test('the menus are named Filters / «Фильтры», and the Filters menu opens with the filters', async ({ app }) => {
    const names = () => app.locator('.menu-btn').allTextContents();
    expect(await names()).toContain('Filters');
    expect(await names()).not.toContain('Filter');
    await app.getByRole('button', { name: 'Filters', exact: true }).click();
    await expect(app.locator('.menu.open .mi-label', { hasText: /^Invert/ })).toBeVisible();
    await app.keyboard.press('Escape');

    await app.addInitScript(() => { try { localStorage.setItem('pp.lang', 'ru'); } catch { /* no storage */ } });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    expect(await names()).toContain('Фильтры');
    expect(await names()).not.toContain('Фильтр');
  });

  test('View has Duplicate and Compare / «Дублировать и сравнить», which shows two copies side by side, ticked while they are', async ({ app }) => {
    const compare = (menu: string, label: string) => ({
      open: () => app.locator('.menu-btn', { hasText: menu }).click(),
      item: app.locator('.menu.open .menu-item', { has: app.locator('.mi-label', { hasText: new RegExp(`^${label}$`) }) }),
    });
    const tabs = () => app.evaluate(() => window.__photopane.documents().map(d => d.name));
    await app.evaluate(() => window.__photopane.newDocument({ width: 60, height: 40, name: 'One' }));
    const en = compare('View', 'Duplicate and Compare');
    await en.open();
    await expect(en.item).toBeVisible();
    await expect(compare('View', 'Duplicate').item).toHaveCount(0);
    await expect(en.item.locator('.mi-check svg')).toHaveCount(0);
    await en.item.click();
    await expect.poll(tabs).toEqual(['One', 'One (copy)']);
    await en.open();
    await expect(en.item.locator('.mi-check svg')).toHaveCount(1);
    await app.keyboard.press('Escape');

    await app.addInitScript(() => { try { localStorage.setItem('pp.lang', 'ru'); } catch { /* no storage */ } });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    const ru = compare('Просмотр', 'Дублировать и сравнить');
    await ru.open();
    await expect(ru.item).toBeVisible();
    await expect(compare('Просмотр', 'Дублировать').item).toHaveCount(0);
  });
});
