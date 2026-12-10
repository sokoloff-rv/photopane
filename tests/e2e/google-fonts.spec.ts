import { test, expect, clickAt } from './helpers';
import type { Page } from '@playwright/test';
import { boxFont } from '../helpers/ttf';

/**
 * Google Fonts in the Type tool's font menu (ui/fontpicker.ts, core/gfonts.ts): a family is downloaded the first time
 * it is picked and the text layer is drawn in it. The font service answers each browser in its own way: a browser it
 * recognises gets the files split by script, each after a comment naming it; the WebViews of the macOS and Linux apps
 * get whole fonts with no comments. Both are stood in for here (no network): every font file is a synthetic font
 * whose every letter is a solid box (tests/helpers/ttf.ts), so the layer shows at once whether the font is used.
 */

const FONT = Buffer.from(boxFont());
const G = 'https://fonts.gstatic.com/s/roboto/v51/';
const face = (style: string, url: string, comment?: string, range?: string) =>
  `${comment ? `/* ${comment} */\n` : ''}@font-face {\n  font-family: 'Roboto';\n  font-style: ${style};\n  font-weight: 100 900;\n  font-stretch: 100%;\n  font-display: block;\n  src: url(${url}) format('woff2');\n${range ? `  unicode-range: ${range};\n` : ''}}\n`;

const STYLESHEETS = {
  /** the answer to the WebView of the macOS app: one whole font per style, no comments */
  whole: face('italic', G + 'italic.woff2') + face('normal', G + 'normal.woff2'),
  /** the answer to a browser: split by script (a large family's numbered slices first, with no comment) */
  split: [
    face('normal', G + 'slice.1.woff2', undefined, 'U+1F235-1F23B, U+2000B, U+20089-2008A'),
    face('normal', G + 'cyrillic.woff2', 'cyrillic', 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'),
    face('normal', G + 'greek.woff2', 'greek', 'U+0370-0377, U+037A-037F, U+0384-038A'),
    face('normal', G + 'latin.woff2', 'latin', 'U+0000-00FF, U+0131, U+0152-0153'),
  ].join(''),
  /** what a captive portal gives in place of any page */
  portal: '<!doctype html><title>Sign in to the network</title><p>Sign in to use the Internet.</p>',
};

/** The font service stood in for; returns the addresses asked for (stylesheets and font files). */
async function fontService(page: Page, answer: () => keyof typeof STYLESHEETS) {
  const asked: string[] = [];
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('https://fonts.googleapis.com/**', r => {
    asked.push(r.request().url());
    // (the font menu's previews of the names: one small face)
    if (r.request().url().includes('&text=')) return r.fulfill({ status: 200, headers: cors, contentType: 'text/css', body: face('normal', G + 'preview.woff2') });
    const a = answer();
    return r.fulfill({ status: 200, headers: cors, contentType: a === 'portal' ? 'text/html' : 'text/css; charset=utf-8', body: STYLESHEETS[a] });
  });
  await page.route('https://fonts.gstatic.com/**', r => {
    asked.push(r.request().url());
    return r.fulfill({ status: 200, headers: cors, contentType: 'font/ttf', body: FONT });
  });
  return asked;
}

/** A text layer typed with the Type tool in Arial, then left (it stays the active layer). */
async function textLayer(page: Page, text: string) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 480, height: 160, name: 'Fonts', background: null });
    await pp.setTool('text', { font: 'Arial', size: 60 });
  });
  await clickAt(page, 30, 40);
  await page.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await page.keyboard.insertText(text);
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => window.__photopane.tool().busy)).toBe(false);
}

/** The font menu opened from the options bar, the family searched for and its row clicked. */
async function pick(page: Page, family: string) {
  await page.locator('.optionsbar .font-pick').click();
  const menu = page.locator('.font-pop');
  await expect(menu).toBeVisible();
  await menu.locator('.font-q').fill(family);
  await menu.locator(`.font-row[data-family="${family}"]`).click();
}

const layerFont = (page: Page) => page.evaluate(() => window.__photopane.app.doc!.active!.text!.font);
const errors = (page: Page) => page.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text));

/**
 * How much of the box around the layer's letters is covered: about 0.9 for the boxes of the test font, well under
 * half for the letters of any real font.
 */
const fill = (page: Page) => page.evaluate(() => {
  const pp = window.__photopane, p = pp.pixels({ layer: pp.layer().id }), d = p.data;
  let x0 = p.width, y0 = p.height, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    if (d[(y * p.width + x) * 4 + 3] < 128) continue;
    n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return x1 < 0 ? 0 : n / ((x1 - x0 + 1) * (y1 - y0 + 1));
});

test.describe('Google Fonts in the font menu', () => {
  test('a family the font service sends as whole fonts (the macOS and Linux apps) is downloaded and used', async ({ app }) => {
    const asked = await fontService(app, () => 'whole');
    await textLayer(app, 'HHHH');
    expect(await fill(app)).toBeLessThan(0.6);

    await pick(app, 'Roboto');
    await expect(app.locator('.font-pop')).toHaveCount(0);
    expect(await errors(app)).toEqual([]);
    expect(await layerFont(app)).toBe('Roboto');
    await expect(app.locator('.optionsbar .font-pick-name')).toHaveText('Roboto');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    expect(asked).toEqual(expect.arrayContaining([G + 'italic.woff2', G + 'normal.woff2']));
  });

  test('a family split by script (browsers) is downloaded in Latin and Cyrillic only, and used', async ({ app }) => {
    const asked = await fontService(app, () => 'split');
    await textLayer(app, 'HHHH');

    await pick(app, 'Roboto');
    await expect(app.locator('.font-pop')).toHaveCount(0);
    expect(await errors(app)).toEqual([]);
    expect(await layerFont(app)).toBe('Roboto');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    expect(asked).toEqual(expect.arrayContaining([G + 'latin.woff2', G + 'cyrillic.woff2']));
    expect(asked).not.toContain(G + 'greek.woff2');
    expect(asked).not.toContain(G + 'slice.1.woff2');
  });

  test('a family picked while the browser cannot keep its files (no room left) is used, and still offered for download', async ({ app }) => {
    await fontService(app, () => 'whole');
    // (the cache storage takes the stylesheet and refuses the font files)
    await app.evaluate(() => {
      const put = Cache.prototype.put;
      Cache.prototype.put = function (request: RequestInfo | URL, response: Response) {
        const url = request instanceof Request ? request.url : String(request);
        if (url.startsWith('https://fonts.gstatic.com/')) return Promise.reject(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
        return put.call(this, request, response);
      };
    });
    await textLayer(app, 'HHHH');
    await pick(app, 'Roboto');
    await expect(app.locator('.font-pop')).toHaveCount(0);
    expect(await errors(app)).toEqual([]);
    expect(await layerFont(app)).toBe('Roboto');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);

    // the menu again: Roboto is not kept for use without the internet, and "Download all" counts it
    await app.locator('.optionsbar .font-pick').click();
    const menu = app.locator('.font-pop');
    await menu.locator('.font-q').fill('Roboto');
    // (its row marked to be downloaded: the tooltip the app keeps of the title)
    await expect(menu.locator('.font-row[data-family="Roboto"] .font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
    const rows = await menu.locator('.font-row').count();
    await expect(menu.locator('.font-foot button')).toHaveText(`Download all (${rows})`);
  });

  test('a page kept in place of the stylesheet (by an earlier version, behind a captive portal) does not keep the family broken', async ({ app }) => {
    let answer: keyof typeof STYLESHEETS = 'portal';
    const asked = await fontService(app, () => answer);
    await textLayer(app, 'HHHH');

    // behind the portal: the family cannot be loaded, the layer keeps its font, and the page is not kept
    await pick(app, 'Roboto');
    await expect.poll(() => errors(app)).toEqual(['Couldn\'t download "Roboto". An internet connection is needed the first time you pick a Google Font.']);
    expect(await layerFont(app)).toBe('Arial');
    const stylesheet = asked.find(u => u.includes('family=Roboto:ital'))!;
    expect(stylesheet).toBeTruthy();
    expect(await app.evaluate(async () => (await (await caches.open('photopane-fonts-v1')).keys()).length)).toBe(0);
    await app.keyboard.press('Escape');
    await expect(app.locator('.font-pop')).toHaveCount(0);

    // the portal's page kept as the family's stylesheet, as 0.9.0 kept any answer; then the network is back
    await app.evaluate(async ([url, page]) => {
      await (await caches.open('photopane-fonts-v1')).put(url, new Response(page, { headers: { 'content-type': 'text/html' } }));
    }, [stylesheet, STYLESHEETS.portal] as const);
    answer = 'whole';
    await pick(app, 'Roboto');
    await expect(app.locator('.font-pop')).toHaveCount(0);
    expect(await layerFont(app)).toBe('Roboto');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    expect(await app.evaluate(async url => (await (await (await caches.open('photopane-fonts-v1')).match(url))?.text()) ?? '', stylesheet)).toBe(STYLESHEETS.whole);
  });
});
