/**
 * The macOS app's menu at the top of the screen, in the interface's language: until a menu is set, Tauri shows its own
 * there, always in English. Only what a Mac app has there besides its window's own menus: the app's items, the text
 * actions and the window's.
 */
import type { PredefinedMenuItemOptions } from '@tauri-apps/api/menu';
import { app } from '../app';
import { t, isMac } from '../i18n';
import { dialogOpen } from '../ui/dialog';
import { inTauri } from './desktop';

/**
 * A command chosen there; as with the editor's shortcuts, not while a modal window or the busy screen is up. The window
 * comes back from the Dock first: what the command opens is inside it, and nothing would be seen.
 */
const run = (id: string) => async () => {
  try {
    const w = (await import('@tauri-apps/api/window')).getCurrentWindow();
    await w.unminimize();
    await w.setFocus();
  } catch (e) { console.warn('PhotoPane: window', e); }
  if (!dialogOpen()) app.run(id);
};
/** An item the system itself carries out, with the keys it has on every Mac. */
const own = (item: PredefinedMenuItemOptions['item'], text: string): PredefinedMenuItemOptions => ({ item, text: t(text) });
const LINE: PredefinedMenuItemOptions = { item: 'Separator' };

let setting: Promise<void> = Promise.resolve();

/** Shows the menu, or shows it anew in the language now chosen (App.relocalize). Does nothing outside the macOS app. */
export function showMacMenu(): Promise<void> {
  if (!inTauri() || !isMac) return setting;
  // (one after another: the last language chosen is the one that stays)
  return setting = setting.then(setMenu).catch(e => console.warn('PhotoPane: menu', e));
}

async function setMenu() {
  const { Menu, Submenu } = await import('@tauri-apps/api/menu');
  // (no ids of our own: an item's handler is kept by its id and goes with the item, so the menu shown before, let go
  // later, would take the new one's handlers with it)
  const main = await Submenu.new({
    text: 'PhotoPane',
    items: [
      { text: t('macMenu.about'), action: run('about') }, LINE,
      { text: t('macMenu.settings'), accelerator: 'CmdOrCtrl+,', action: run('settings') }, LINE,
      own('Services', 'macMenu.services'), LINE,
      own('Hide', 'macMenu.hide'), own('HideOthers', 'macMenu.hideOthers'), own('ShowAll', 'macMenu.showAll'), LINE,
      // (asks about unsaved pictures, as closing the window does: mac_quit in main.rs)
      own('Quit', 'macMenu.quit'),
    ],
  });
  // The text fields get ⌘C, ⌘V, ⌘Z and the rest from here, and the canvas its paste. The page sees each key first: what
  // it takes (⌘Z on the canvas) never comes to the menu
  const edit = await Submenu.new({
    text: t('menu.edit'),
    items: [
      own('Undo', 'cmd.undo'), own('Redo', 'cmd.redo'), LINE,
      own('Cut', 'cmd.cut'), own('Copy', 'cmd.copy'), own('Paste', 'cmd.paste'), own('SelectAll', 'ctx.selectAll'),
    ],
  });
  // (no Close Window: its ⌘W is the editor's Close, of a tab; with the only window closed PhotoPane quits, as by Quit)
  const win = await Submenu.new({
    text: t('macMenu.window'),
    items: [own('Minimize', 'macMenu.minimize'), own('Maximize', 'macMenu.zoom'), LINE, own('Fullscreen', 'macMenu.fullScreen')],
  });
  await (await Menu.new({ items: [main, edit, win] })).setAsAppMenu();
  // (macOS adds its own there: the window's places on the screen)
  await win.setAsWindowsMenuForNSApp();
}
