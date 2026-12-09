import type { Browser, Page } from '@playwright/test';
import { test, expect, dialog, quartersFile } from './helpers';
import { PAGE_TEXT } from '../../src/pagetext';

/**
 * The web version's two pages (vite-webpage.ts, pagemeta.ts): the English one at /, the Russian one at /ru/, each
 * arriving with its own title, description and links for search engines; the Russian page opens in Russian, the
 * English one in the language chosen before (moving to /ru/ for Russian); a change of language in Settings moves to
 * the other page in place, keeping the open documents. The pages are an installable app that opens image files.
 */

const description = (page: Page) => page.locator('meta[name="description"]').getAttribute('content');
const attr = (html: string, pattern: RegExp) => html.match(pattern)?.[1];

/** A new page, the network outside the test server refused, with a language chosen before (or none). */
async function newPage(browser: Browser, o: { saved?: 'ru' | 'en'; locale?: string } = {}) {
  const context = await browser.newContext({ locale: o.locale ?? 'en-US' });
  const page = await context.newPage();
  await page.route(u => /^https?:$/.test(u.protocol) && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname), r => r.abort());
  if (o.saved) await page.addInitScript(l => { try { if (!sessionStorage.getItem('pp.test.started')) localStorage.setItem('pp.lang', l); sessionStorage.setItem('pp.test.started', '1'); } catch { /* no storage */ } }, o.saved);
  return page;
}
const started = (page: Page) => page.waitForFunction(() => !!window.__photopane);
const path = (page: Page) => new URL(page.url()).pathname;

test.describe('The web version\'s pages', () => {
  test('arrive with their own title, description, addresses and app manifest, before any script runs', async ({ request }) => {
    for (const [address, lang] of [['/', 'en'], ['/ru/', 'ru']] as const) {
      const html = await (await request.get(address)).text();
      expect(html).toContain(`<html lang="${lang}">`);
      expect(attr(html, /<title>([^<]*)<\/title>/), address).toBe(PAGE_TEXT[lang].title);
      expect(attr(html, /<meta name="description" content="([^"]*)"/)).toBe(PAGE_TEXT[lang].description);
      expect(attr(html, /<link rel="canonical" href="([^"]*)"/)).toBe(`https://app.photopane.net${address}`);
      expect(attr(html, /hreflang="ru" href="([^"]*)"/)).toBe('https://app.photopane.net/ru/');
      expect(attr(html, /hreflang="en" href="([^"]*)"/)).toBe('https://app.photopane.net/');
      const manifest = await (await request.get(attr(html, /<link rel="manifest" href="([^"]*)"/)!)).json();
      expect(manifest.start_url).toBe(address);
      expect(manifest.lang).toBe(lang);
      for (const icon of manifest.icons) {
        const r = await request.get(icon.src);
        expect(r.ok(), icon.src).toBe(true);
        expect(r.headers()['content-type'], icon.src).toMatch(/^image\//);
      }
    }
    expect(await (await request.get('/robots.txt')).text()).toContain('Sitemap: https://app.photopane.net/sitemap.xml');
    expect(await (await request.get('/sitemap.xml')).text()).toContain('<loc>https://app.photopane.net/ru/</loc>');
  });

  test('the Russian page opens in Russian whatever was chosen before, and says so before the editor starts', async ({ browser }) => {
    // the page as it arrives, before the editor's script runs
    const arriving = await newPage(browser, { saved: 'en' });
    await arriving.route(u => u.pathname.endsWith('.js'), r => r.abort());
    await arriving.goto('/ru/');
    await expect(arriving.locator('html')).toHaveAttribute('lang', 'ru');
    await arriving.context().close();

    const page = await newPage(browser, { saved: 'en' });
    await page.goto('/ru/');
    await started(page);
    await expect(page.locator('.menu-btn').first()).toHaveText('Файл');
    await expect(page).toHaveTitle(PAGE_TEXT.ru.title);
    expect(await description(page)).toBe(PAGE_TEXT.ru.description);
    expect(path(page)).toBe('/ru/');
    // and Russian is the choice from now on
    expect(await page.evaluate(() => localStorage.getItem('pp.lang'))).toBe('ru');
    await page.context().close();
  });

  test('the English page opens in the language chosen before, or the system\'s, and moves to /ru/ for Russian', async ({ browser }) => {
    const english = await newPage(browser);
    await english.goto('/');
    await started(english);
    await expect(english.locator('.menu-btn').first()).toHaveText('File');
    await expect(english).toHaveTitle(PAGE_TEXT.en.title);
    expect(path(english)).toBe('/');
    await english.context().close();

    for (const o of [{ saved: 'ru' as const }, { locale: 'ru-RU' }]) {
      const page = await newPage(browser, o);
      await page.goto('/');
      await started(page);
      await expect(page.locator('.menu-btn').first()).toHaveText('Файл');
      await expect(page).toHaveTitle(PAGE_TEXT.ru.title);
      expect(path(page), JSON.stringify(o)).toBe('/ru/');
      await page.context().close();
    }
  });

  test('a change of language in Settings moves to the other page in place, keeping the open document', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120, name: 'Kept' }));
    await app.evaluate(() => { (window as any).__notReloaded = true; });
    expect(path(app)).toBe('/');

    await app.evaluate(() => window.__photopane.run('settings'));
    await dialog(app, 'Settings').locator('select:has(option[value="ru"])').selectOption('ru');
    await expect.poll(() => path(app)).toBe('/ru/');
    await expect(app).toHaveTitle(PAGE_TEXT.ru.title);
    expect(await description(app)).toBe(PAGE_TEXT.ru.description);
    await expect(app.locator('html')).toHaveAttribute('lang', 'ru');

    await dialog(app).locator('select:has(option[value="ru"])').selectOption('en');
    await expect.poll(() => path(app)).toBe('/');
    await expect(app).toHaveTitle(PAGE_TEXT.en.title);
    expect(await app.evaluate(() => [(window as any).__notReloaded, window.__photopane.documents().map(d => d.name)])).toEqual([true, ['Kept']]);
  });

  test('a page reloaded after a change of language opens in it', async ({ app }) => {
    await app.evaluate(() => window.__photopane.run('settings'));
    // (a change of language loads the Learn window's module: a reload must not cut it off)
    const guide = app.waitForEvent('requestfinished', r => /\/assets\/guide-[^/]*\.js$/.test(new URL(r.url()).pathname));
    await dialog(app, 'Settings').locator('select:has(option[value="ru"])').selectOption('ru');
    await expect.poll(() => path(app)).toBe('/ru/');
    await guide;
    await app.evaluate(() => new Promise(r => setTimeout(r, 50)));
    // (the fixture's start script chooses English again before each load: the address is what keeps Russian)
    await app.reload();
    await started(app);
    await expect(app.locator('.menu-btn').first()).toHaveText('Файл');
    expect(path(app)).toBe('/ru/');
  });

  test('images opened with the installed web version from the system open as documents', async ({ browser }) => {
    const page = await newPage(browser);
    // the browser's launch queue, as an installed app has it: the files given to it are handed over here
    await page.addInitScript(() => {
      Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer(c: unknown) { (window as any).__launch = c; } } });
    });
    await page.goto('/');
    await started(page);
    const png = await quartersFile(page, 64, 48);
    await page.evaluate(async png => {
      const file = new File([window.__photopane.bytes(png) as BlobPart], 'Opened.png', { type: 'image/png' });
      await (window as any).__launch({ files: [{ kind: 'file', name: file.name, getFile: async () => file }] });
      await window.__photopane.settle();
    }, png);
    expect(await page.evaluate(() => window.__photopane.documents().map(d => [d.name, d.width, d.height]))).toEqual([['Opened', 64, 48]]);
    await page.context().close();
  });
});

test.describe('The web version as an app', () => {
  test('can be installed from either page', async ({ browser, browserName }) => {
    test.skip(browserName !== 'chromium', 'the installability check is Chromium\'s');
    for (const address of ['/', '/ru/']) {
      const page = await newPage(browser);
      await page.goto(address);
      await started(page);
      const cdp = await page.context().newCDPSession(page);
      await expect.poll(async () => (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, { message: address }).toEqual([]);
      const { url } = await cdp.send('Page.getAppManifest');
      expect(new URL(url).pathname).toBe(`${address}manifest.webmanifest`);
      await page.context().close();
    }
  });
});
