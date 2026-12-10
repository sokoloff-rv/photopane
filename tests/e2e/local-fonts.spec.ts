import { test, expect, dialog, b64 } from './helpers';
import type { Page } from '@playwright/test';
import { textPsdFile } from '../helpers/psd';
import { boxFont } from '../helpers/ttf';

/**
 * Fonts of a PSD that the page cannot see by name (core/fonts.ts, ui/fontprompt.ts): PhotoPane asks for access to the
 * computer's fonts in its own window, then loads them with the Local Font Access API. Where PhotoPane runs is stood in
 * for here: the desktop app (its bridge, window.__TAURI_INTERNALS__, recording the commands the page sends), the
 * system (the user agent), the API itself (window.queryLocalFonts) and the permission the web view keeps for it. The
 * font on the computer is a synthetic one (tests/helpers/ttf.ts).
 *
 * In the Windows app PhotoPane gives the access itself (allow_local_fonts, main.rs) before it reads the fonts: the web
 * view then has nothing left to ask, and does not ask a second time in a window of its own, on behalf of
 * "http://tauri.localhost". The stand-in API notes whether the access was given already when it was called.
 */

const PS_NAME = 'QzxTestFace-Regular';
/** the family PhotoPane takes from that name (io/psd.ts) */
const FAMILY = 'Qzx Test Face';
const FONT = b64(boxFont());
const PSD = b64(textPsdFile({ font: PS_NAME }));
const AGENT = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
};

interface Place {
  /** the desktop app on this system; none: the web version */
  app?: 'windows' | 'mac';
  /** the web view has the Local Font Access API (WebView2 and Chromium do; WKWebView and WebKitGTK do not) */
  api: boolean;
  /** what the web view keeps for the page's access to local fonts */
  permission?: PermissionState;
  /** the document's font is on the computer */
  installed?: boolean;
}

/**
 * Where the page runs, set in the page already loaded (the app reads it each time it is needed). What is called, in
 * order, goes to window.__calls: a command sent to the app by its name, the API as `query:<the permission it found>`.
 */
async function runIn(page: Page, place: Place) {
  const agent = place.app ? AGENT[place.app] : null;
  await page.evaluate(([place, agent, psName, family, font]) => {
    const w = window as any;
    const calls: string[] = (w.__calls = []);
    let permission: PermissionState = place.permission ?? 'prompt';
    if (place.app) {
      // (allow_local_fonts gives the access, as main.rs does. The Windows app's title bar asks its window about
      // itself through the plugins: answered with nothing, and left out of the record)
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
        transformCallback: () => 0,
        invoke: (cmd: string) => {
          if (!cmd.startsWith('plugin:')) calls.push(cmd);
          if (cmd === 'allow_local_fonts') permission = 'granted';
          return Promise.resolve();
        },
      };
      Object.defineProperty(navigator, 'userAgent', { get: () => agent, configurable: true });
    }
    const ask = navigator.permissions?.query.bind(navigator.permissions);
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: (d: PermissionDescriptor) => (d.name === ('local-fonts' as PermissionName) ? Promise.resolve({ state: permission }) : ask!(d)) },
    });
    const face = {
      postscriptName: psName, fullName: `${family} Regular`, family, style: 'Regular',
      blob: async () => new Blob([window.__photopane.bytes(font) as BlobPart]),
    };
    // (where the access is still to be asked, the browser asks in its own window: taken as allowed here)
    w.queryLocalFonts = place.api ? async () => { calls.push(`query:${permission}`); return place.installed ? [face] : []; } : undefined;
  }, [place, agent, PS_NAME, FAMILY, FONT] as const);
}

const calls = (page: Page) => page.evaluate(() => (window as any).__calls as string[]);
/** The document's fonts PhotoPane has not found yet (all of them until it has looked). */
const missing = (page: Page) => page.evaluate(() => window.__photopane.app.doc!.missingFonts.map(f => f.psName));
const openPsd = (page: Page) => page.evaluate(b => window.__photopane.openFile(b, 'fonts.psd'), PSD);
const fontsWindow = (page: Page) => dialog(page, 'Document fonts');
const toast = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });

test.describe('fonts of a PSD the page cannot see by name', () => {
  test('Windows app: PhotoPane asks in its own window, then gives the access itself before reading the fonts', async ({ app }) => {
    await runIn(app, { app: 'windows', api: true, permission: 'prompt', installed: true });
    await openPsd(app);
    const win = fontsWindow(app);
    await expect(win).toBeVisible();
    // its own words, no browser in them
    await expect(win.locator('.dlg-text').first()).toHaveText(/^This document uses fonts PhotoPane can't see by name/);
    await expect(win).not.toContainText(/browser/i);
    await expect(win.locator('.dlg-text.mono')).toHaveText(PS_NAME);
    expect(await calls(app)).toEqual([]);

    await win.getByRole('button', { name: 'Allow font access', exact: true }).click();
    await expect(toast(app, /^Document fonts loaded$/)).toBeVisible();
    await expect(win).toHaveCount(0);
    // the access was given before the fonts were read: the web view had nothing to ask
    expect(await calls(app)).toEqual(['allow_local_fonts', 'query:granted']);
    expect(await missing(app)).toEqual([]);
    expect(await app.evaluate(f => document.fonts.check(`12px "${f}"`), FAMILY)).toBe(true);
  });

  test('Windows app: a refusal left by the web view\'s own window of 0.9.0 is asked again, and agreeing replaces it', async ({ app }) => {
    await runIn(app, { app: 'windows', api: true, permission: 'denied', installed: false });
    await openPsd(app);
    const win = fontsWindow(app);
    await expect(win).toBeVisible();
    await expect(win).not.toContainText(/browser/i);
    await expect(toast(app, /grant access/)).toHaveCount(0);

    await win.getByRole('button', { name: 'Allow font access', exact: true }).click();
    // (the font is not on this computer)
    await expect(toast(app, `Fonts not found on this computer: ${PS_NAME}`)).toBeVisible();
    expect(await calls(app)).toEqual(['allow_local_fonts', 'query:granted']);
    expect(await missing(app)).toEqual([PS_NAME]);
  });

  test('Windows app: with the access given before, the fonts load without a window', async ({ app }) => {
    await runIn(app, { app: 'windows', api: true, permission: 'granted', installed: true });
    await openPsd(app);
    await expect.poll(() => missing(app)).toEqual([]);
    expect(await calls(app)).toEqual(['allow_local_fonts', 'query:granted']);
    await expect(fontsWindow(app)).toHaveCount(0);
    expect(await app.evaluate(f => document.fonts.check(`12px "${f}"`), FAMILY)).toBe(true);
    // (nothing to tell: it was all as before)
    await expect(app.locator('.toast')).toHaveCount(0);
  });

  test('macOS and Linux apps: no window, and a message that names neither a browser nor a refusal', async ({ app }) => {
    await runIn(app, { app: 'mac', api: false });
    await openPsd(app);
    const message = `This document's fonts weren't found on this computer: ${PS_NAME}. Text still looks as it did in the PSD, but editing will fall back to a similar font.`;
    await expect(toast(app, message)).toBeVisible();
    await expect(app.locator('.toast')).not.toContainText(/browser/i);
    await expect(fontsWindow(app)).toHaveCount(0);
    expect(await calls(app)).toEqual([]);
    expect(await missing(app)).toEqual([PS_NAME]);
  });

  test('web version: the window speaks of the browser, which asks itself; nothing is sent to an app', async ({ app }) => {
    await runIn(app, { api: true, permission: 'prompt', installed: true });
    await openPsd(app);
    const win = fontsWindow(app);
    await expect(win.locator('.dlg-text').first()).toHaveText(/^This document uses fonts the browser can't see by name/);
    await win.getByRole('button', { name: 'Allow font access', exact: true }).click();
    await expect(toast(app, /^Document fonts loaded$/)).toBeVisible();
    expect(await calls(app)).toEqual(['query:prompt']);
  });

  test('web version: a refusal of the browser is told as before, without a window', async ({ app }) => {
    await runIn(app, { api: true, permission: 'denied', installed: true });
    await openPsd(app);
    await expect(toast(app, `The browser didn't grant access to local fonts: ${PS_NAME}.`)).toBeVisible();
    await expect(fontsWindow(app)).toHaveCount(0);
    expect(await calls(app)).toEqual([]);
  });

  test('Russian: the Windows app\'s window and the macOS app\'s message', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await runIn(app, { app: 'windows', api: true, permission: 'prompt' });
    await openPsd(app);
    const win = dialog(app, 'Шрифты документа');
    await expect(win.locator('.dlg-text').first()).toHaveText(/^В этом документе используются шрифты, которые PhotoPane не видит напрямую/);
    await expect(win).not.toContainText(/браузер/i);
    await win.getByRole('button', { name: 'Позже', exact: true }).click();
    expect(await calls(app)).toEqual([]);

    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await runIn(app, { app: 'mac', api: false });
    await openPsd(app);
    await expect(toast(app, `Шрифты документа не найдены на этом компьютере: ${PS_NAME}.`)).toBeVisible();
    await expect(app.locator('.toast')).not.toContainText(/браузер/i);
  });
});

test('Windows app: the Type tool\'s list of all the computer\'s fonts is read after the app has given the access', async ({ app }) => {
  await runIn(app, { app: 'windows', api: true, permission: 'prompt', installed: true });
  await app.evaluate(async () => {
    await window.__photopane.newDocument({ width: 200, height: 100 });
    await window.__photopane.setTool('text');
  });
  await app.locator('.font-pick').click();
  const menu = app.locator('.font-pop');
  await menu.getByRole('button', { name: 'System fonts', exact: true }).click();
  await expect(menu.locator('.font-row-name', { hasText: FAMILY })).toHaveCount(0);
  await menu.getByRole('button', { name: 'Show all system fonts on this computer' }).click();
  await expect(menu.locator('.font-row-name', { hasText: FAMILY })).toBeVisible();
  expect(await calls(app)).toEqual(['allow_local_fonts', 'query:granted']);
});
