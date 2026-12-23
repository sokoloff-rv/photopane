import { test, expect, dialog, startInDesktopApp } from './helpers';
import type { Page } from '@playwright/test';

/** The macOS app's menu at the top of the screen (io/macmenu.ts); the app's side is stood in for (startInDesktopApp). */

const menu = (page: Page) => page.evaluate(() => (window as any).__tauri.menu() as { text: string; items: { text?: string; item?: string; accelerator?: string }[] }[] | null);
const texts = async (page: Page) => (await menu(page))?.map(m => [m.text, ...m.items.filter(i => i.item !== 'Separator').map(i => i.text)]);
const choose = (page: Page, text: string) => page.evaluate(text => { (window as any).__tauri.choose(text); }, text);
/** Whether the page takes a key itself; one it does not take goes on to the menu. */
const takes = (page: Page, code: string, o: { key?: string; shiftKey?: boolean; altKey?: boolean; metaKey?: boolean } = {}, target = 'body') => page.locator(target).first().evaluate((el, [code, o]) => {
  const e = new KeyboardEvent('keydown', { code, key: code.replace('Key', '').toLowerCase(), metaKey: true, bubbles: true, cancelable: true, ...o });
  el.dispatchEvent(e);
  return e.defaultPrevented;
}, [code, o] as const);

const ENGLISH = [
  ['PhotoPane', 'About PhotoPane', 'Settings…', 'Services', 'Hide PhotoPane', 'Hide Others', 'Show All', 'Quit PhotoPane'],
  ['Edit', 'Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Select All'],
  ['Window', 'Minimize', 'Zoom', 'Full Screen'],
];
const RUSSIAN = [
  ['PhotoPane', 'О программе PhotoPane', 'Настройки…', 'Службы', 'Скрыть PhotoPane', 'Скрыть остальные', 'Показать все', 'Завершить PhotoPane'],
  ['Редактирование', 'Отменить', 'Повторить', 'Вырезать', 'Копировать', 'Вставить', 'Выделить всё'],
  ['Окно', 'Убрать в Dock', 'Изменить масштаб окна', 'Полноэкранный режим'],
];

test('the macOS menu is in the language of the interface and follows it when it is changed in Settings', async ({ app }) => {
  await startInDesktopApp(app, 'macOS');
  await expect.poll(() => texts(app)).toEqual(ENGLISH);
  await app.evaluate(() => window.__photopane.run('settings'));
  await dialog(app).locator('select').first().selectOption('ru');
  await expect.poll(() => texts(app)).toEqual(RUSSIAN);
  await dialog(app).locator('select').first().selectOption('en');
  await expect.poll(() => texts(app)).toEqual(ENGLISH);
});

test('the system carries out quitting, hiding, the text actions and the window\'s; About and Settings open PhotoPane\'s own windows', async ({ app }) => {
  await startInDesktopApp(app, 'macOS');
  await expect.poll(() => menu(app)).not.toBeNull();
  const items = (await menu(app))!.flatMap(m => m.items);
  expect(items.filter(i => i.item && i.item !== 'Separator').map(i => i.item)).toEqual([
    'Services', 'Hide', 'HideOthers', 'ShowAll', 'Quit', 'Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'SelectAll', 'Minimize', 'Maximize', 'Fullscreen',
  ]);
  expect(items.filter(i => !i.item)).toEqual([{ text: 'About PhotoPane' }, { text: 'Settings…', accelerator: 'CmdOrCtrl+,' }]);

  const before = await app.evaluate(() => (window as any).__tauri.calls.length);
  await choose(app, 'About PhotoPane');
  await expect(dialog(app, 'About PhotoPane')).toBeVisible();
  // (the window brought back first, should it be in the Dock)
  expect(await app.evaluate(n => (window as any).__tauri.calls.slice(n).filter((c: string) => c.startsWith('plugin:window')), before)).toEqual(['plugin:window|unminimize', 'plugin:window|set_focus']);
  // (under a window the editor takes no commands, from this menu either)
  await choose(app, 'Settings…');
  await expect(app.locator('.dlg')).toHaveCount(1);
  await app.keyboard.press('Escape');
  await expect(app.locator('.dlg')).toHaveCount(0);
  await choose(app, 'Settings…');
  await expect(dialog(app, 'Settings')).toBeVisible();
});

test('on the canvas the editor keeps ⌘Z, ⌘C, ⌘A and ⌘M; ⌘V, ⌘Q, ⌘H, ⌥⌘H and ⌘, go on to the menu, and in a text field all do', async ({ app }) => {
  await startInDesktopApp(app, 'macOS');
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40, background: '#2468ac' });
    await pp.fillRect(undefined, { x: 0, y: 0, w: 20, h: 20 }, '#28b040');
    await pp.settle();
  });
  const undone = () => app.evaluate(() => window.__photopane.app.doc!.history.canRedo);
  expect(await undone()).toBe(false);
  expect(await takes(app, 'KeyZ')).toBe(true);
  expect(await undone()).toBe(true);
  expect(await takes(app, 'KeyZ', { shiftKey: true })).toBe(true);
  expect(await undone()).toBe(false);
  for (const code of ['KeyC', 'KeyA']) expect(await takes(app, code), code).toBe(true);
  for (const [code, key] of [['KeyV', 'v'], ['KeyQ', 'q'], ['KeyH', 'h'], ['Comma', ',']]) expect(await takes(app, code, { key }), code).toBe(false);
  // (Hide Others; a key with ⌥ alone types a character, which the editor keeps from going anywhere, and ⌥⌘I is Image Size)
  expect(await takes(app, 'KeyH', { key: '˙', altKey: true })).toBe(false);
  expect(await takes(app, 'KeyH', { key: '˙', altKey: true, metaKey: false })).toBe(true);
  expect(await takes(app, 'KeyI', { key: 'ˆ', altKey: true })).toBe(true);
  await expect(dialog(app, 'Image Size')).toBeVisible();
  await app.keyboard.press('Escape');
  await expect(app.locator('.dlg')).toHaveCount(0);
  // Curves, not Minimize
  expect(await takes(app, 'KeyM')).toBe(true);
  await expect(dialog(app, 'Curves')).toBeVisible();
  await app.keyboard.press('Escape');

  await app.evaluate(() => window.__photopane.run('imageSize'));
  const field = '.dlg input[type="text"], .dlg input:not([type])';
  await expect(app.locator(field).first()).toBeVisible();
  for (const code of ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyA']) expect(await takes(app, code, {}, field), code).toBe(false);
});

for (const system of ['Windows', 'Linux'] as const) {
  test(`the ${system} app gets no such menu, whatever the language`, async ({ app }) => {
    await startInDesktopApp(app, system);
    await app.evaluate(() => window.__photopane.run('settings'));
    await dialog(app).locator('select').first().selectOption('ru');
    await expect(app.locator('.menubar .menu-btn').first()).toHaveText('Файл');
    // (a while for a menu that would come late)
    await app.waitForTimeout(300);
    expect(await app.evaluate(() => (window as any).__tauri.calls.filter((c: string) => c.startsWith('plugin:menu')))).toEqual([]);
  });
}
