// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Setting the macOS app's menu (io/macmenu.ts), the app's side stood in for; its items are in tests/e2e/mac-menu.spec.ts. */

vi.mock('../../src/app', () => ({ app: { run: vi.fn() } }));
vi.mock('../../src/io/files', () => ({ openFiles: vi.fn() }));

const w = window as any;
let made: Map<number, any>, shown: string[], windows: number[], fail: boolean;

async function start(platform: string) {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  let ids = 0;
  w.__TAURI_INTERNALS__ = {
    transformCallback: () => ++ids,
    invoke: async (cmd: string, args: any) => {
      // (each answer a moment later, as between two processes)
      await new Promise(r => setTimeout(r, 1));
      if (cmd === 'plugin:menu|new') { if (fail) throw new Error('no menu'); made.set(++ids, args.options); return [ids, String(ids)]; }
      if (cmd === 'plugin:menu|set_as_app_menu') { shown.push(made.get(made.get(args.rid).items[1][0]).text); return null; }
      if (cmd === 'plugin:menu|set_as_windows_menu_for_nsapp') { windows.push(args.rid); return null; }
      throw new Error(cmd);
    },
  };
  const i18n = await import('../../src/i18n');
  i18n.setLang('en');
  return { ...i18n, ...await import('../../src/io/macmenu') };
}

beforeEach(() => { vi.resetModules(); made = new Map(); shown = []; windows = []; fail = false; vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); delete w.__TAURI_INTERNALS__; localStorage.clear(); });

describe('the macOS menu', () => {
  it('is set again for each language, the last one chosen staying, its Window menu given to the system', async () => {
    const { showMacMenu, setLang } = await start('MacIntel');
    void showMacMenu();
    setLang('ru'); void showMacMenu();
    setLang('en'); void showMacMenu();
    setLang('ru'); await showMacMenu();
    expect(shown.at(-1)).toBe('Редактирование');
    expect(made.get(windows.at(-1)!).text).toBe('Окно');
  });

  it('that could not be set leaves the one there was and is set at the next change of the language', async () => {
    const { showMacMenu, setLang } = await start('MacIntel');
    fail = true;
    await showMacMenu();
    expect(shown).toEqual([]);
    fail = false;
    setLang('ru'); await showMacMenu();
    expect(shown).toEqual(['Редактирование']);
  });

  it('gives its items no ids of their own: a menu let go would take the handlers of the next one with the same ids', async () => {
    const { showMacMenu } = await start('MacIntel');
    await showMacMenu();
    const items = [...made.values()].flatMap(o => [o, ...(o.items ?? [])]).filter(i => !Array.isArray(i));
    expect(items.length).toBeGreaterThan(20);
    expect(items.filter(i => 'id' in i)).toEqual([]);
  });

  it('is not set in the Windows and Linux apps, nor in a browser on a Mac', async () => {
    for (const platform of ['Win32', 'Linux x86_64', 'MacIntel']) {
      vi.resetModules();
      const { showMacMenu } = await start(platform);
      if (platform === 'MacIntel') delete w.__TAURI_INTERNALS__;
      await showMacMenu();
    }
    expect(made.size).toBe(0);
  });
});
