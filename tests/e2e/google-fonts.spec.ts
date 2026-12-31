import { test, expect, clickAt, dialog, b64 } from './helpers';
import type { Page } from '@playwright/test';
import { boxFont } from '../helpers/ttf';
import { textPsdFile } from '../helpers/psd';

/**
 * Google Fonts in the Type tool's font menu (ui/fontpicker.ts, core/gfonts.ts): a family is downloaded the first time
 * it is picked and the text layer is drawn in it. The font service answers each browser in its own way: a browser it
 * recognises gets the files split by script, each after a comment naming it; the WebViews of the macOS and Linux apps
 * get whole fonts with no comments. Both are stood in for here (no network): every font file is a synthetic font
 * whose every letter is a solid box (tests/helpers/ttf.ts), so the layer shows at once whether the font is used.
 *
 * Nothing goes to Google without the user's consent (ui/fontconsent.ts): the menu draws the names from pictures kept
 * in the app and asks the network for nothing; a font is downloaded only when the user picks it, presses "Download
 * all" or agrees to download the fonts of an opened document, and before the first download the app asks once. The
 * second half of this file is about that; the tests of the first half start with the consent already given.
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

/** The user's answer about downloading from Google, as the settings keep it (undefined: not asked yet). */
const consent = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem('pp.settings') || '{}') as { googleFonts?: boolean }).googleFonts);
/** The answer given beforehand, as by the question or the switch in Settings. */
const answer = (page: Page, allow: boolean) => page.evaluate(allow => { const a = window.__photopane.app; a.settings.googleFonts = allow; a.saveSettings(); }, allow);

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
    await answer(app, true);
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
    await answer(app, true);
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
    await answer(app, true);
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
    await answer(app, true);
    let sheet: keyof typeof STYLESHEETS = 'portal';
    const asked = await fontService(app, () => sheet);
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
    sheet = 'whole';
    await pick(app, 'Roboto');
    await expect(app.locator('.font-pop')).toHaveCount(0);
    expect(await layerFont(app)).toBe('Roboto');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    expect(await app.evaluate(async url => (await (await (await caches.open('photopane-fonts-v1')).match(url))?.text()) ?? '', stylesheet)).toBe(STYLESHEETS.whole);
  });
});

/* ---------------- nothing goes to Google without the user's consent ---------------- */

/** Every request of the page that leaves the test server, from now on (those the tests answer themselves too). */
function outside(page: Page) {
  const urls: string[] = [];
  page.on('request', r => { if (/^https?:/.test(r.url()) && !/^(localhost|127\.0\.0\.1)$/.test(new URL(r.url()).hostname)) urls.push(r.url()); });
  return urls;
}

/** The address of a font file of a family, as the stand-in below names them. */
const fileOf = (family: string, n: 1 | 2) => `https://fonts.gstatic.com/s/${family.toLowerCase().replace(/ /g, '')}/${n}.ttf`;
/**
 * The font service with every family of its own: a stylesheet naming two files (fileOf), each the test font. A file
 * `down` says yes to is not to be had (the network dropped); `before` is done before a stylesheet is answered.
 * Returns the addresses asked for.
 */
async function families(page: Page, down: (url: string) => boolean = () => false, before?: (url: string) => Promise<void>) {
  const asked: string[] = [];
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('https://fonts.googleapis.com/**', async r => {
    asked.push(r.request().url());
    await before?.(r.request().url());
    const family = decodeURIComponent(/family=([^:&]+)/.exec(r.request().url())![1]).replace(/\+/g, ' ');
    const body = ([1, 2] as const).map(n => `@font-face {\n  font-family: '${family}';\n  font-style: ${n === 1 ? 'normal' : 'italic'};\n  font-weight: 400;\n  src: url(${fileOf(family, n)}) format('truetype');\n}\n`).join('');
    return r.fulfill({ status: 200, headers: cors, contentType: 'text/css; charset=utf-8', body });
  });
  await page.route('https://fonts.gstatic.com/**', r => {
    asked.push(r.request().url());
    return down(r.request().url()) ? r.abort('connectionfailed') : r.fulfill({ status: 200, headers: cors, contentType: 'font/ttf', body: FONT });
  });
  return asked;
}

/** The font menu opened from the options bar, with the names drawn. */
async function openMenu(page: Page, search = '') {
  await page.locator('.optionsbar .font-pick').click();
  const menu = page.locator('.font-pop');
  await expect(menu).toBeVisible();
  if (search) await menu.locator('.font-q').fill(search);
  await expect(menu.locator('.font-row-name.drawn').first()).toBeVisible();
  return menu;
}
/** The question asked before the first download from Google. */
const question = (page: Page) => page.locator('.dlg.font-consent');
const settings = (page: Page) => dialog(page, 'Settings');
/**
 * The app started again (a new session: nothing registered, the same settings and cache storage). Only in Chromium:
 * the WebKit of the tests runs as a private window, which drops the cache storage when the page is loaded again.
 */
const KEEPS_CACHE = 'the cache storage of the tests\' WebKit does not outlive a reload';
async function restart(page: Page) {
  await page.reload();
  await page.waitForFunction(() => !!window.__photopane);
}
const PSD = b64(textPsdFile({ font: 'RubikWetPaint-Regular' }));
const openPsd = (page: Page) => page.evaluate(b => window.__photopane.openFile(b, 'words.psd'), PSD);
/** Is the family registered with the page (document.fonts.check says yes to any family the page does not know)? */
const registered = (page: Page, family: string) => page.evaluate(f => [...document.fonts].some(face => face.family.replace(/["']/g, '') === f), family);
/** The families of the document's fonts PhotoPane has not got. */
const missing = (page: Page) => page.evaluate(() => window.__photopane.app.doc!.missingFonts.map(f => f.family));

test.describe('Google Fonts only with the user\'s consent', () => {
  test('opening the font menu asks the network for nothing; every family shows its name drawn in it', async ({ app }) => {
    const out = outside(app);
    await textLayer(app, 'HHHH');
    const menu = await openMenu(app);
    const rows = menu.locator('.font-row');
    const count = await rows.count();
    expect(count).toBeGreaterThan(200);
    await expect(menu.locator('.font-row-name.drawn svg path')).toHaveCount(count);

    // each row: the name as text for whatever reads it (out of sight), and a picture of it that has something drawn,
    // in the colour and the size of the row's text, within the row
    const drawn = await rows.evaluateAll(list => list.map(row => {
      const label = row.querySelector('.font-row-name') as HTMLElement, svg = label.querySelector('svg')!, path = svg.querySelector('path')!;
      const text = label.querySelector('.font-row-text') as HTMLElement;
      const box = path.getBBox(), r = row.getBoundingClientRect(), s = svg.getBoundingClientRect(), t = text.getBoundingClientRect();
      return {
        family: (row as HTMLElement).dataset.family, text: row.textContent, hidden: svg.getAttribute('aria-hidden'), textSize: [t.width, t.height],
        tip: label.dataset.tip ?? label.title,
        ink: box.width > 0 && box.height > 0, fill: getComputedStyle(path).fill, color: getComputedStyle(label).color,
        em: parseFloat(getComputedStyle(label).fontSize), height: s.height, width: s.width, inRow: s.top >= r.top && s.bottom <= r.bottom && s.left >= r.left,
      };
    }));
    for (const d of drawn) {
      expect(d.text, `the row of ${d.family}`).toBe(d.family);
      expect(d.hidden).toBe('true');
      expect(d.tip, `the tooltip of the picture of ${d.family}`).toBe(d.family);
      expect(Math.max(...d.textSize), `the text of ${d.family} is out of sight`).toBeLessThanOrEqual(1);
      expect(d.ink, `the picture of ${d.family} has something drawn`).toBe(true);
      expect(d.fill, `the picture of ${d.family} is in the colour of the text`).toBe(d.color);
      expect(d.height, `the picture of ${d.family} is as high as a line of the row's text`).toBeCloseTo(1.5 * d.em, 0);
      expect(d.width, `the picture of ${d.family} has the width of the name`).toBeGreaterThan(d.em);
      expect(d.inRow, `the picture of ${d.family} is within its row`).toBe(true);
    }

    // looked through to the end, searched, the other styles chosen, the other tab and back: still nothing
    await menu.locator('.font-list').evaluate(e => { e.scrollTop = e.scrollHeight; });
    await menu.locator('.font-q').fill('rub');
    await expect(rows.first()).toHaveAttribute('data-family', 'Rubik');
    await expect(menu.locator('.font-row-name.drawn svg')).toHaveCount(await rows.count());
    await menu.locator('.font-q').fill('');
    await menu.locator('.font-cat').selectOption('h');
    await expect(menu.locator('.font-row-name.drawn svg')).toHaveCount(await rows.count());
    await menu.locator('.font-tabs .seg-btn').nth(1).click();
    await menu.locator('.font-tabs .seg-btn').nth(0).click();
    await expect(menu.locator('.font-row-name.drawn').first()).toBeVisible();
    // (not downloaded: marked so, and offered all together)
    await expect(rows.first().locator('.font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
    await expect(menu.locator('.font-foot button')).toHaveText(`Download all (${await rows.count()})`);
    await app.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    expect(out, 'requests that left the app').toEqual([]);
    expect(await consent(app)).toBeUndefined();
  });

  // (the list was made anew with the pictures, and the click was lost)
  test('a font clicked while the pictures of the names arrive is picked, and the list stays where it was scrolled', async ({ app }) => {
    let send!: () => void;
    const arrive = new Promise<void>(r => { send = r; });
    await app.route('**/gfontpreviews*', async r => { await arrive; await r.continue(); });
    await textLayer(app, 'HHHH');
    await app.locator('.font-pick').click();
    const menu = app.locator('.font-pop'), row = menu.locator('.font-row[data-family="Lobster"]');
    await row.evaluate(e => e.scrollIntoView({ block: 'center' }));
    const top = () => menu.locator('.font-list').evaluate(e => e.scrollTop), before = await top();
    expect(before).toBeGreaterThan(0);
    await expect(menu.locator('.font-row-name.drawn')).toHaveCount(0);
    // pressed on the name written as text, let go on its picture
    const name = (await row.locator('.font-row-name').boundingBox())!;
    await app.mouse.move(name.x + 12, name.y + name.height / 2);
    await app.mouse.down();
    send();
    await expect(row.locator('.font-row-name.drawn svg')).toBeVisible();
    await expect(menu.locator('.font-row-name.drawn')).toHaveCount(await menu.locator('.font-row').count());
    expect(await top()).toBe(before);
    await app.mouse.up();
    await expect(question(app)).toContainText('Lobster');
  });

  test('picking a font asks once: on "Allow" the font is downloaded and used, and later picks do not ask', async ({ app }) => {
    const out = outside(app);
    const referers: (string | undefined)[] = [];
    app.on('request', r => { if (/^https:\/\/fonts\.g/.test(r.url())) referers.push(r.headers().referer); });
    const asked = await families(app);
    await textLayer(app, 'HHHH');

    await pick(app, 'Roboto');
    const ask = question(app);
    await expect(ask).toBeVisible();
    // said plainly: where the font comes from, what Google is sent, and where the permission is withdrawn
    await expect(ask.locator('.dlg-text')).toHaveText([
      'The "Roboto" font hasn\'t been downloaded yet.',
      'Fonts from the Google Fonts list are downloaded from Google\'s servers. When downloading, you send Google your IP address and the name of the font you are downloading. Allow downloading Google Fonts? You can withdraw this later in Settings.',
    ]);
    await expect(ask.locator('.dlg-foot .btn')).toHaveText(['Don\'t Allow', 'Allow']);
    // (the menu is out of the way, and nothing has gone anywhere while the question waits)
    await expect(app.locator('.font-pop')).toHaveCount(0);
    expect(out).toEqual([]);
    expect(await layerFont(app)).toBe('Arial');

    await ask.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => layerFont(app)).toBe('Roboto');
    await expect(ask).toHaveCount(0);
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    expect(await errors(app)).toEqual([]);
    expect(await consent(app)).toBe(true);
    expect(asked).toEqual(expect.arrayContaining([fileOf('Roboto', 1), fileOf('Roboto', 2)]));
    expect(asked.filter(u => u.startsWith('https://fonts.googleapis.com/'))).toHaveLength(1);
    // (only the font service was asked, and only for this family; it is not told the address of the app's page)
    expect(out.every(u => /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(u) && /roboto/i.test(u))).toBe(true);
    expect(referers).toHaveLength(3);
    expect(referers.filter(Boolean)).toEqual([]);

    // another family: downloaded at once, no question
    await pick(app, 'Lobster');
    await expect.poll(() => layerFont(app)).toBe('Lobster');
    await expect(question(app)).toHaveCount(0);
    expect(asked).toEqual(expect.arrayContaining([fileOf('Lobster', 1), fileOf('Lobster', 2)]));

    // the menu shows what is downloaded: a loaded family in its own font, no mark to download on it
    const menu = await openMenu(app, 'Roboto');
    const row = menu.locator('.font-row[data-family="Roboto"]');
    await expect(row.locator('.font-row-name')).not.toHaveClass(/drawn/);
    await expect(row.locator('.font-row-name')).toHaveCSS('font-family', /^"?Roboto"?, sans-serif$/);
    await expect(row.locator('.font-row-state svg')).toHaveCount(0);
    await expect(menu.locator('.font-row[data-family="Roboto Mono"] .font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
  });

  test('the question closed with Esc or its × is no answer: nothing is downloaded or kept, and the next pick asks again', async ({ app }) => {
    const out = outside(app);
    await families(app);
    await textLayer(app, 'HHHH');
    await pick(app, 'Roboto');
    await expect(question(app)).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(question(app)).toHaveCount(0);
    expect(await consent(app)).toBeUndefined();
    expect(await layerFont(app)).toBe('Arial');
    // (the menu still offers the downloads, as before)
    const menu = await openMenu(app, 'Roboto');
    await expect(menu.locator('.font-row[data-family="Roboto"] .font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
    await expect(menu.locator('.font-foot button')).toHaveText(/^Download all \(\d+\)$/);
    await app.keyboard.press('Escape');
    await expect(app.locator('.toast')).toHaveCount(0);

    await pick(app, 'Roboto');
    await expect(question(app)).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(question(app)).toHaveCount(0);
    expect(await consent(app)).toBeUndefined();
    expect(await layerFont(app)).toBe('Arial');

    await pick(app, 'Roboto');
    await expect(question(app)).toBeVisible();
    await question(app).locator('.dlg-x').click();
    await expect(question(app)).toHaveCount(0);
    expect(await consent(app)).toBeUndefined();
    expect(out).toEqual([]);
  });

  test('"Don\'t Allow" keeps nothing: nothing is requested, the list still offers the downloads, and every next pick asks again, also after a restart', async ({ app }) => {
    const out = outside(app);
    await families(app);
    await textLayer(app, 'HHHH');

    await pick(app, 'Roboto');
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    expect(await consent(app)).toBeUndefined();
    expect(await layerFont(app)).toBe('Arial');

    // the menu: as before any answer, the family marked as downloaded when picked, "Download all" offered
    const menu = await openMenu(app, 'Roboto');
    const row = menu.locator('.font-row[data-family="Roboto"]');
    await expect(row.locator('.font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
    await expect(menu.locator('.font-foot button')).toHaveText(/^Download all \(\d+\)$/);
    // picked again: the same question, every time
    await row.click();
    await expect(question(app)).toBeVisible();
    await expect(question(app).locator('.dlg-text').nth(0)).toHaveText('The "Roboto" font hasn\'t been downloaded yet.');
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    await restart(app);
    await textLayer(app, 'HHHH');
    await pick(app, 'Lobster');
    await expect(question(app)).toBeVisible();
    await app.keyboard.press('Escape');
    expect(await consent(app)).toBeUndefined();
    expect(await layerFont(app)).toBe('Arial');
    // (never a message in place of the question)
    await expect(app.locator('.toast')).toHaveCount(0);
    expect(out).toEqual([]);
  });

  test('"Don\'t Allow" while a text is edited gives the keyboard back to the text: the next D is typed, not a colour reset', async ({ app }) => {
    await families(app);
    await textLayer(app, 'HHHH');
    // (a background colour D would reset; the foreground colour is the text's while it is edited)
    await app.evaluate(() => window.__photopane.setColors({ bg: [10, 120, 20] }));
    await clickAt(app, 40, 40);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    const colors = await app.evaluate(() => window.__photopane.colors());
    expect(colors.bg).toEqual([10, 120, 20]);
    await pick(app, 'Roboto');
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.press('d');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.text)).toMatch(/^H*dH*$/);
    expect(await app.evaluate(() => window.__photopane.colors())).toEqual(colors);
    expect(await layerFont(app)).toBe('Arial');
  });

  test('"Allow" and the font not to be had, or "Download all" declined, while a text is edited: the keyboard goes back to the text', async ({ app }) => {
    // (no network: the font's files are not to be had)
    await families(app, () => true);
    await textLayer(app, 'HHHH');
    await app.evaluate(() => window.__photopane.setColors({ bg: [10, 120, 20] }));
    await clickAt(app, 40, 40);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    const colors = await app.evaluate(() => window.__photopane.colors());
    await pick(app, 'Roboto');
    await question(app).getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(app.locator('.toast.error')).toHaveText('Couldn\'t download "Roboto". An internet connection is needed the first time you pick a Google Font.');
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.press('d');
    // "Download all" from the menu, the question declined (asked again: the switch turned off)
    await answer(app, false);
    const menu = await openMenu(app, 'PT S');
    await menu.locator('.font-foot button').click();
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.press('e');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.text)).toMatch(/^H*deH*$/);
    expect(await app.evaluate(() => window.__photopane.colors())).toEqual(colors);
    expect(await layerFont(app)).toBe('Arial');
  });

  test('the switch in Settings: "Allow" turns it on; off is no consent, and the question is put before each download again', async ({ app }) => {
    const asked = await families(app);
    await textLayer(app, 'HHHH');
    // not answered yet: off
    await app.evaluate(() => window.__photopane.run('settings'));
    const fonts = settings(app).locator('.prefs-fonts');
    await expect(fonts.locator('.prefs-head')).toHaveText('Fonts');
    await expect(fonts.locator('.check')).toHaveText('Allow downloading Google Fonts');
    await expect(fonts.locator('.prefs-note')).toHaveText('Fonts from the Google Fonts list are downloaded from Google\'s servers. When downloading, you send Google your IP address and the name of the font you are downloading. Each font is downloaded once and then kept on your device.');
    const box = fonts.locator('input[type=checkbox]');
    await expect(box).not.toBeChecked();
    await app.keyboard.press('Escape');
    await expect(settings(app)).toHaveCount(0);

    // "Allow" in the question: on
    await pick(app, 'Roboto');
    await question(app).getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => layerFont(app)).toBe('Roboto');
    await app.evaluate(() => window.__photopane.run('settings'));
    await expect(box).toBeChecked();

    // turned off: the downloaded font goes on working; a new one asks again, and is not downloaded without "Allow"
    await fonts.locator('.check').click();
    await expect(box).not.toBeChecked();
    expect(await consent(app)).toBe(false);
    await app.keyboard.press('Escape');
    await expect(settings(app)).toHaveCount(0);
    asked.length = 0;
    await pick(app, 'Lobster');
    await expect(question(app)).toBeVisible();
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    expect(await layerFont(app)).toBe('Roboto');
    expect(await fill(app)).toBeGreaterThan(0.8);
    expect(asked).toEqual([]);
    await expect(app.locator('.toast')).toHaveCount(0);

    // turned on in Settings: a pick downloads with no question
    await app.evaluate(() => window.__photopane.run('settings'));
    await fonts.locator('.check').click();
    await expect(box).toBeChecked();
    expect(await consent(app)).toBe(true);
    await app.keyboard.press('Escape');
    await pick(app, 'Lobster');
    await expect.poll(() => layerFont(app)).toBe('Lobster');
    await expect(question(app)).toHaveCount(0);
  });

  test('"Download all" asks first too: nothing is requested before the answer, and the question closed downloads nothing and keeps nothing', async ({ app }) => {
    const out = outside(app);
    const asked = await families(app);
    await textLayer(app, 'HHHH');
    let menu = await openMenu(app, 'PT S');
    await menu.locator('.font-foot button').click();
    await expect(question(app)).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(question(app)).toHaveCount(0);
    await expect(dialog(app)).toHaveCount(0);
    expect(await consent(app)).toBeUndefined();
    expect(out).toEqual([]);

    menu = await openMenu(app, 'PT S');
    const count = await menu.locator('.font-row').count();
    await menu.locator('.font-foot button').click();
    await expect(question(app)).toBeVisible();
    // (no family is named: the question is about them all)
    await expect(question(app).locator('.dlg-text')).toHaveCount(1);
    expect(out).toEqual([]);
    await question(app).getByRole('button', { name: 'Allow', exact: true }).click();
    // then the usual question of "Download all", and the download
    const sure = dialog(app);
    await expect(sure).toContainText(`Download all ${count} fonts in the list for offline use?`);
    expect(asked).toEqual([]);
    await sure.getByRole('button', { name: 'Download', exact: true }).click();
    await expect(app.locator('.toast', { hasText: `Fonts downloaded: ${count}` })).toBeVisible();
    expect(await consent(app)).toBe(true);
    expect(asked.filter(u => u.startsWith('https://fonts.gstatic.com/'))).toHaveLength(2 * count);
  });

  test('a text layer in a font of the catalogue that is not downloaded is drawn with a stand-in: nothing is requested, and the app says so once', async ({ app }) => {
    // (also with the consent given: a download is only what the user asks for. The Type tool remembers its font from
    // session to session, and the browser may have dropped the font's files since)
    await answer(app, true);
    const out = outside(app);
    await families(app);
    const type = async (x: number) => {
      await clickAt(app, x, 40);
      await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
      await app.keyboard.insertText('HH');
      await app.keyboard.press('Escape');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    };
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 480, height: 160, name: 'Fonts', background: null });
      await pp.setTool('text', { font: 'Lobster', size: 60 });
    });
    await type(30);
    expect(await layerFont(app)).toBe('Lobster');
    const note = app.locator('.toast', { hasText: 'The "Lobster" font isn\'t downloaded, so the text is shown in a similar font. To download it, pick it in the font list.' });
    await expect(note).toHaveCount(1);
    // (not the boxes of the test font: a stand-in)
    expect(await fill(app)).toBeLessThan(0.6);
    await type(250);
    await expect(note).toHaveCount(1);
    expect(await registered(app, 'Lobster')).toBe(false);
    expect(out).toEqual([]);

    // picked in the menu, it is downloaded, and the layers drawn in the stand-in are drawn anew in it
    await pick(app, 'Lobster');
    await expect.poll(() => registered(app, 'Lobster')).toBe(true);
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
  });

  test('a PSD with a font of the catalogue: nothing is requested before the answer; the question closed keeps nothing; allowed, the font is downloaded', async ({ app }) => {
    const out = outside(app);
    const asked = await families(app);
    await openPsd(app);
    const ask = question(app);
    await expect(ask).toBeVisible();
    await ask.locator('.dlg-x').click();
    await expect(ask).toHaveCount(0);
    expect(await consent(app)).toBeUndefined();
    expect(await missing(app)).toEqual(['Rubik Wet Paint']);
    expect(out).toEqual([]);

    // opened again: asked again
    await openPsd(app);
    await expect(ask).toBeVisible();
    await expect(ask.locator('.dlg-text').nth(0)).toHaveText('The document "words.psd" has text set in Google Fonts catalog fonts that haven\'t been downloaded yet: Rubik Wet Paint.');
    await expect(ask.locator('.dlg-text').nth(1)).toHaveText(/you send Google your IP address and the name of the font/);
    expect(await missing(app)).toEqual(['Rubik Wet Paint']);
    expect(await registered(app, 'Rubik Wet Paint')).toBe(false);
    expect(out).toEqual([]);

    await ask.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => missing(app)).toEqual([]);
    expect(await registered(app, 'Rubik Wet Paint')).toBe(true);
    expect(await consent(app)).toBe(true);
    expect(asked).toEqual(expect.arrayContaining([fileOf('Rubik Wet Paint', 1), fileOf('Rubik Wet Paint', 2)]));
    expect(out.every(u => /rubik(\+|%20)?wet/i.test(u))).toBe(true);

  });

  // (WebKit went on measuring by the stand-in, narrower: the canvas the line was drawn on was too short, its last letters were cut off and saved so)
  test('a line of a PSD whose font is downloaded as it is opened keeps its last letters when it is edited', async ({ app }) => {
    // (a family of one style: with a second one added after it, WebKit looked the font up anew by itself)
    const cors = { 'access-control-allow-origin': '*' };
    await app.route('https://fonts.googleapis.com/**', r => r.fulfill({ status: 200, headers: cors, contentType: 'text/css; charset=utf-8', body: `@font-face {\n  font-family: 'Rubik Wet Paint';\n  font-style: normal;\n  font-weight: 400;\n  src: url(${fileOf('Rubik Wet Paint', 1)}) format('truetype');\n}\n` }));
    await app.route('https://fonts.gstatic.com/**', r => r.fulfill({ status: 200, headers: cors, contentType: 'font/ttf', body: FONT }));
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1200, height: 200, name: 'Card', background: null });
      await pp.setTool('text', { font: 'Arial', size: 60 });
      pp.app.viewport.setZoom(0.8);
      await pp.settle();
    });
    const typing = () => app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    const left = async () => { await app.keyboard.press('Escape'); await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false); };
    await clickAt(app, 40, 100);
    await typing();
    await app.keyboard.insertText('HAPPYNEWYEAR');
    await left();
    const file = await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.app.doc!.layers.find(l => l.kind === 'text')!.text!.font = 'Rubik Wet Paint';
      for (const d of pp.app.docs) d.dirty = false;
      return pp.exportBytes('psd');
    });
    // (opened as the first thing in the program started anew: nothing else has been measured since)
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await app.evaluate(b => window.__photopane.openFile(b, 'card.psd'), file);
    await question(app).getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => registered(app, 'Rubik Wet Paint')).toBe(true);
    await expect.poll(() => missing(app)).toEqual([]);
    const ink = () => app.evaluate(() => {
      const c = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.content, p = c.canvas.getContext('2d')!.getImageData(0, 0, c.w, c.h).data;
      let x0 = 1e9, x1 = -1, y = 0, n = 0;
      for (let i = 3; i < p.length; i += 4) if (p[i] > 100) { const x = (i >> 2) % c.w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y += Math.floor((i >> 2) / c.w); n++; }
      return { x0: x0 + c.x, w: x1 - x0 + 1, y: y / n + c.y };
    });
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setZoom(0.8); await pp.setTool('text'); await pp.settle(); });
    const was = await ink();
    await clickAt(app, was.x0 + 10, was.y);
    await typing();
    await app.keyboard.press('End');
    await app.keyboard.insertText('S');
    await left();
    // (thirteen boxes 60 px apart, each 54 px wide)
    expect((await ink()).w).toBeGreaterThan(12 * 60 + 50);
  });

  test('"Don\'t Allow" asked by "Download all" or by an opened PSD keeps nothing either: nothing is requested, and the next time asks again', async ({ app }) => {
    const out = outside(app);
    await families(app);
    await textLayer(app, 'HHHH');
    for (let i = 0; i < 2; i++) {
      const menu = await openMenu(app, 'PT S');
      await expect(menu.locator('.font-foot button')).toHaveText(/^Download all \(\d+\)$/);
      await menu.locator('.font-foot button').click();
      await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
      await expect(question(app)).toHaveCount(0);
      // (no question about downloading them all follows)
      await expect(dialog(app)).toHaveCount(0);
      expect(await consent(app)).toBeUndefined();
    }
    for (let i = 0; i < 2; i++) {
      await openPsd(app);
      await expect(question(app)).toContainText('The document "words.psd" has text set in Google Fonts catalog fonts that haven\'t been downloaded yet: Rubik Wet Paint.');
      await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
      await expect(question(app)).toHaveCount(0);
      expect(await consent(app)).toBeUndefined();
      expect(await missing(app)).toEqual(['Rubik Wet Paint']);
    }
    expect(await registered(app, 'Rubik Wet Paint')).toBe(false);
    await expect(app.locator('.toast button')).toHaveCount(0);
    expect(out).toEqual([]);
  });

  test('a PSD whose font was downloaded before takes it from the cache when the app is started again: no question, no request', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', KEEPS_CACHE);
    await answer(app, true);
    await families(app);
    await openPsd(app);
    await app.locator('.dlg', { hasText: 'Download them from Google\'s servers?' }).getByRole('button', { name: 'Download', exact: true }).click();
    await expect.poll(() => missing(app)).toEqual([]);

    // (also with the answer about downloading gone from the settings, or a refusal there: the font is in the cache)
    for (const kept of [true, undefined, false]) {
      await app.evaluate(kept => { const a = window.__photopane.app; if (kept === undefined) delete a.settings.googleFonts; else a.settings.googleFonts = kept; a.saveSettings(); }, kept);
      await restart(app);
      const out = outside(app);
      await openPsd(app);
      await expect.poll(() => missing(app), `with the answer ${kept}`).toEqual([]);
      expect(await registered(app, 'Rubik Wet Paint')).toBe(true);
      await expect(app.locator('.dlg')).toHaveCount(0);
      await expect(app.locator('.toast button')).toHaveCount(0);
      expect(out).toEqual([]);
    }
  });

  test('a PSD with a font of the catalogue, with the consent given before: still asked for this document, and "Cancel" downloads nothing', async ({ app }) => {
    await answer(app, true);
    const out = outside(app);
    await families(app);
    await openPsd(app);
    const ask = app.locator('.dlg', { hasText: 'The document "words.psd" has text set in Google Fonts catalog fonts that haven\'t been downloaded yet: Rubik Wet Paint. Download them from Google\'s servers?' });
    await expect(ask).toBeVisible();
    await expect(question(app)).toHaveCount(0);
    expect(out).toEqual([]);
    await ask.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(ask).toHaveCount(0);
    expect(await missing(app)).toEqual(['Rubik Wet Paint']);
    // (one question about this font is enough: the access to the computer's fonts is not asked for it as well)
    await app.waitForTimeout(400);
    await expect(app.locator('.dlg')).toHaveCount(0);
    await expect(app.locator('.toast')).toHaveCount(0);
    expect(out).toEqual([]);
    expect(await consent(app)).toBe(true);
  });

  test('a PSD with a font of the catalogue, with downloading turned off in Settings (or refused in an earlier version): asked, as with no answer', async ({ app }) => {
    await answer(app, false);
    const out = outside(app);
    await families(app);
    await openPsd(app);
    await expect(question(app)).toBeVisible();
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    expect(await missing(app)).toEqual(['Rubik Wet Paint']);
    expect(await consent(app)).toBe(false);
    await expect(app.locator('.toast button')).toHaveCount(0);
    expect(out).toEqual([]);
  });

  /** The families found by "PT S", and the files of them the network loses when it drops part-way. */
  const LOST_OF = ['PT Sans Caption', 'PT Sans Narrow', 'PT Serif Caption'];
  // (of PT Sans Caption one file arrives, of the two others none)
  const LOST = [fileOf('PT Sans Caption', 2), fileOf('PT Sans Narrow', 1), fileOf('PT Sans Narrow', 2), fileOf('PT Serif Caption', 1), fileOf('PT Serif Caption', 2)];
  /** "Download all" of the families found by "PT S", with the network as it is; returns those families. */
  async function downloadAll(page: Page) {
    const menu = await openMenu(page, 'PT S');
    const all = await menu.locator('.font-row').evaluateAll(rows => rows.map(r => (r as HTMLElement).dataset.family!));
    await menu.locator('.font-foot button').click();
    await dialog(page).getByRole('button', { name: 'Download', exact: true }).click();
    return all;
  }

  test('"Download all" interrupted offers the rest the next time and fetches only that; the downloaded fonts then work with the network blocked', async ({ app }) => {
    await answer(app, true);
    let dropped = true;
    const asked = await families(app, url => dropped && LOST.includes(url));
    await textLayer(app, 'HHHH');

    let menu = await openMenu(app, 'PT S');
    const count = await menu.locator('.font-row').count();
    await expect(menu.locator('.font-foot button')).toHaveText(`Download all (${count})`);
    await app.keyboard.press('Escape');
    const all = await downloadAll(app);
    expect(all).toEqual(expect.arrayContaining(['PT Sans', 'PT Serif', ...LOST_OF]));
    const whole = all.filter(f => !LOST_OF.includes(f));
    await expect(app.locator('.toast.error')).toHaveText(`Downloaded ${whole.length} fonts; 3 failed. Please try again later.`);

    // the menu again: the three that are not whole are offered (a family left half downloaded is not shown as
    // downloaded), the others are downloaded
    menu = await openMenu(app, 'PT S');
    await expect(menu.locator('.font-foot button')).toHaveText('Download all (3)');
    for (const f of all) {
      const mark = menu.locator(`.font-row[data-family="${f}"] .font-row-state svg`);
      await expect(mark, `the mark to download on ${f}`).toHaveCount(whole.includes(f) ? 0 : 1);
    }

    // the network is back: the second run fetches the five files that were lost, and nothing else
    dropped = false;
    asked.length = 0;
    await menu.locator('.font-foot button').click();
    await expect(dialog(app)).toContainText('Download all 3 fonts');
    await dialog(app).getByRole('button', { name: 'Download', exact: true }).click();
    await expect(app.locator('.toast', { hasText: 'Fonts downloaded: 3' })).toBeVisible();
    expect(asked.filter(u => u.startsWith('https://fonts.gstatic.com/')).sort()).toEqual([...LOST].sort());
    // (the stylesheets were kept by the first run)
    expect(asked.filter(u => u.startsWith('https://fonts.googleapis.com/'))).toEqual([]);
    menu = await openMenu(app, 'PT S');
    await expect(menu.locator('.font-row-state svg')).toHaveCount(0);
    await expect(menu.locator('.font-foot button')).toHaveCount(0);
    await app.keyboard.press('Escape');

    // the network blocked, and downloading turned off as well: a downloaded font is picked and used with no request
    // and no question (it comes from the cache)
    await app.unroute('https://fonts.googleapis.com/**');
    await app.unroute('https://fonts.gstatic.com/**');
    await answer(app, false);
    const out = outside(app);
    expect(await fill(app)).toBeLessThan(0.6);
    await pick(app, 'PT Sans Caption');
    await expect.poll(() => layerFont(app)).toBe('PT Sans Caption');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    await expect(question(app)).toHaveCount(0);
    await expect(app.locator('.toast button')).toHaveCount(0);
    await expect(app.locator('.toast', { hasText: 'Couldn\'t download' })).toHaveCount(0);
    expect(out).toEqual([]);
  });

  test('after the app is started again: a half-downloaded family is still offered, and the downloaded ones work with the network blocked', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', KEEPS_CACHE);
    await answer(app, true);
    let dropped = true;
    const asked = await families(app, url => dropped && LOST.includes(url));
    await textLayer(app, 'HHHH');
    await downloadAll(app);
    await expect(app.locator('.toast.error')).toHaveText(/3 failed/);

    // the tab closed part-way and the app opened again: the three that are not whole are offered
    await restart(app);
    await textLayer(app, 'HHHH');
    let menu = await openMenu(app, 'PT S');
    await expect(menu.locator('.font-foot button')).toHaveText('Download all (3)');
    await expect(menu.locator('.font-row[data-family="PT Sans Caption"] .font-row-state svg')).toHaveCount(1);
    await expect(menu.locator('.font-row[data-family="PT Sans"] .font-row-state svg')).toHaveCount(0);
    dropped = false;
    asked.length = 0;
    await menu.locator('.font-foot button').click();
    await dialog(app).getByRole('button', { name: 'Download', exact: true }).click();
    await expect(app.locator('.toast', { hasText: 'Fonts downloaded: 3' })).toBeVisible();
    expect(asked.sort()).toEqual([...LOST].sort());

    // started again with the network blocked and no answer about downloading in the settings (as for a user of an
    // earlier version, whose fonts are in the cache): the downloaded fonts work, with no question and no request
    await app.evaluate(() => { const a = window.__photopane.app; delete a.settings.googleFonts; a.saveSettings(); });
    await app.unroute('https://fonts.googleapis.com/**');
    await app.unroute('https://fonts.gstatic.com/**');
    await restart(app);
    const out = outside(app);
    await textLayer(app, 'HHHH');
    menu = await openMenu(app, 'PT S');
    await expect(menu.locator('.font-row-state svg')).toHaveCount(0);
    await expect(menu.locator('.font-foot button')).toHaveCount(0);
    await app.keyboard.press('Escape');
    expect(await fill(app)).toBeLessThan(0.6);
    await pick(app, 'PT Sans Caption');
    await expect.poll(() => layerFont(app)).toBe('PT Sans Caption');
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    await expect(question(app)).toHaveCount(0);
    expect(await errors(app)).toEqual([]);
    // a text layer in a downloaded font that is not registered yet (the tool remembers its font from the session
    // before) takes it from the cache as it is drawn
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'PT Serif', size: 60 }));
    await clickAt(app, 30, 120);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.insertText('HH');
    await app.keyboard.press('Escape');
    await expect.poll(() => registered(app, 'PT Serif')).toBe(true);
    expect(out).toEqual([]);
    expect(await consent(app)).toBeUndefined();

    // a text layer in a font that is not downloaded is drawn with a stand-in, and nothing is requested for it
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Lobster', size: 60 }));
    await clickAt(app, 250, 120);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.insertText('HH');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    expect(await layerFont(app)).toBe('Lobster');
    expect(await registered(app, 'Lobster')).toBe(false);
    expect(out).toEqual([]);
    // (said once, with what to do about it)
    await expect(app.locator('.toast', { hasText: 'The "Lobster" font isn\'t downloaded, so the text is shown in a similar font. To download it, pick it in the font list.' })).toHaveCount(1);

    // one that is not downloaded, picked: asked about, as for anyone not asked yet
    await pick(app, 'Roboto');
    await expect(question(app)).toBeVisible();
    expect(out).toEqual([]);
  });
});

test.describe('Google Fonts only with the user\'s consent: around the edges', () => {
  /** A word typed with the Type tool in `font` at x, in a new document when `fresh`. */
  async function typeIn(page: Page, font: string, x = 30, fresh = true) {
    await page.evaluate(async ([font, fresh]) => {
      const pp = window.__photopane;
      if (fresh) await pp.newDocument({ width: 480, height: 160, name: 'Fonts', background: null });
      await pp.setTool('text', { font: font as string, size: 60 });
    }, [font, fresh] as const);
    await clickAt(page, x, 40);
    await page.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await page.keyboard.insertText('HH');
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  }
  const standInNote = (page: Page, family: string) => page.locator('.toast', { hasText: `The "${family}" font isn't downloaded, so the text is shown in a similar font.` });

  test('a font of the catalogue that is installed on the computer is drawn in that, with no word about downloading', async ({ app }) => {
    const out = outside(app);
    await families(app);
    // (the computer's own Lobster, stood in for by the test font registered with the page)
    await app.evaluate(async font => {
      const face = new FontFace('Lobster', window.__photopane.bytes(font) as BufferSource);
      await face.load();
      document.fonts.add(face);
    }, b64(FONT));
    await typeIn(app, 'Lobster');
    expect(await layerFont(app)).toBe('Lobster');
    // (the boxes of the test font: the layer is drawn in the font the page has, not in a stand-in)
    expect(await fill(app)).toBeGreaterThan(0.8);
    await app.waitForTimeout(400);
    await expect(standInNote(app, 'Lobster')).toHaveCount(0);
    await expect(app.locator('.toast')).toHaveCount(0);
    expect(out).toEqual([]);
  });

  test('after "Download all", a layer drawn with a stand-in is drawn anew in the font', async ({ app }) => {
    await answer(app, true);
    await families(app);
    await typeIn(app, 'Lobster');
    await expect(standInNote(app, 'Lobster')).toHaveCount(1);
    expect(await fill(app)).toBeLessThan(0.6);

    const menu = await openMenu(app, 'Lobster');
    await expect(menu.locator('.font-foot button')).toHaveText('Download all (1)');
    await menu.locator('.font-foot button').click();
    await dialog(app).getByRole('button', { name: 'Download', exact: true }).click();
    await expect(app.locator('.toast', { hasText: 'Fonts downloaded: 1' })).toBeVisible();
    await expect.poll(() => registered(app, 'Lobster')).toBe(true);
    await expect.poll(() => fill(app)).toBeGreaterThan(0.8);
    expect(await layerFont(app)).toBe('Lobster');
  });

  test('downloading turned off while a font is on its way: nothing more is requested, nothing is said, the font is not shown as downloaded, and the next pick asks', async ({ app }) => {
    await answer(app, true);
    // (turned off, as by the switch in Settings in another tab, when the stylesheet has been asked for)
    const asked = await families(app, () => false, () => answer(app, false));
    await textLayer(app, 'HHHH');
    await pick(app, 'Roboto');
    await expect.poll(() => asked.length).toBe(1);
    await expect(app.locator('.font-row[data-family="Roboto"]')).not.toHaveClass(/loading/);
    // (the user turned it off: neither a message about it nor one putting it down to the network)
    await app.waitForTimeout(300);
    await expect(app.locator('.toast')).toHaveCount(0);
    expect(asked[0]).toMatch(/^https:\/\/fonts\.googleapis\.com\/css2\?family=Roboto:/);
    expect(await layerFont(app)).toBe('Arial');
    expect(await registered(app, 'Roboto')).toBe(false);
    await app.keyboard.press('Escape');
    await expect(app.locator('.font-pop')).toHaveCount(0);

    // the menu: Roboto is not downloaded (its stylesheet alone is kept), and nothing is asked for by looking
    const menu = await openMenu(app, 'Roboto');
    const row = menu.locator('.font-row[data-family="Roboto"]');
    await expect(row.locator('.font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
    expect(asked).toHaveLength(1);
    // picked again: the question, as before any answer
    await row.click();
    await expect(question(app)).toBeVisible();
    expect(asked).toHaveLength(1);
  });

  test('a font still downloading when the user goes to another picture is put on neither: only on the text it was picked for, if that is still chosen', async ({ app }) => {
    // the stylesheet is answered only when the test says so (a slow connection)
    let release!: () => void;
    const slow = new Promise<void>(r => { release = r; });
    const asked = await families(app, () => false, () => slow);
    // two pictures, each with a text layer in Arial, the second one in front
    await typeIn(app, 'Arial');
    await app.evaluate(() => { window.__photopane.app.doc!.name = 'First'; });
    await typeIn(app, 'Arial');
    await app.evaluate(() => { window.__photopane.app.doc!.name = 'Second'; window.__photopane.app.update('all'); });
    const fonts = () => app.evaluate(() => window.__photopane.app.docs.map(d => `${d.name}: ${d.layers.filter(l => l.kind === 'text').map(l => l.text!.font).join()}`));
    const tab = (name: string) => app.locator('.tab .tab-name', { hasText: new RegExp(`^${name}( •)?$`) });
    await tab('First').click();
    await expect(app.locator('.tab.on .tab-name')).toHaveText(/^First/);

    // Roboto picked for the first picture's text and agreed to; while it downloads, the second picture is chosen
    await pick(app, 'Roboto');
    await question(app).getByRole('button', { name: 'Allow', exact: true }).click();
    await expect.poll(() => asked.length).toBe(1);
    await tab('Second').click();
    await expect(app.locator('.tab.on .tab-name')).toHaveText(/^Second/);
    release();
    await expect.poll(() => registered(app, 'Roboto')).toBe(true);
    await app.waitForTimeout(300);
    // the font is downloaded, and no text has taken it: not the second picture's, nor the first one, no longer in front
    expect(await fonts()).toEqual(['First: Arial', 'Second: Arial']);
    expect(await errors(app)).toEqual([]);
    await expect(app.locator('.optionsbar .font-pick-name')).toHaveText('Arial');

    // back on the first picture, picked again: downloaded already, it is put on its text at once
    await tab('First').click();
    await pick(app, 'Roboto');
    await expect.poll(fonts).toEqual(['First: Roboto', 'Second: Arial']);
    await expect(question(app)).toHaveCount(0);

    // while a picture's text is edited, a font is put on the characters selected when it was picked; with another
    // part of the text selected by the time it has downloaded, on none
    await clickAt(app, 40, 40);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.evaluate(() => (document.querySelector('.text-input-proxy') as HTMLTextAreaElement).select());
    let release2!: () => void;
    const slow2 = new Promise<void>(r => { release2 = r; });
    await app.unroute('https://fonts.googleapis.com/**');
    await app.unroute('https://fonts.gstatic.com/**');
    await families(app, () => false, () => slow2);
    await pick(app, 'Lobster');
    await expect(app.locator('.optionsbar .font-pick-name')).toHaveText('Loading…');
    await app.evaluate(() => (document.querySelector('.text-input-proxy') as HTMLTextAreaElement).setSelectionRange(0, 1));
    release2();
    await expect.poll(() => registered(app, 'Lobster')).toBe(true);
    await app.waitForTimeout(300);
    expect(await app.evaluate(() => JSON.stringify(window.__photopane.app.doc!.active!.text))).not.toContain('Lobster');
  });

  test('two fonts picked one after another and neither to be had (no network): the menu\'s button shows the font of the text again', async ({ app }) => {
    await answer(app, true);
    // (each family's stylesheet answered when the test says so; its files are not to be had)
    const gates: Record<string, () => void> = {};
    const held = (f: string) => new Promise<void>(r => { gates[f] = r; });
    const roboto = held('Roboto'), lobster = held('Lobster');
    await families(app, () => true, async url => { await (/family=Roboto/.test(url) ? roboto : lobster); });
    await textLayer(app, 'HHHH');
    const label = app.locator('.optionsbar .font-pick-name');
    const menu = await openMenu(app, 'Roboto');
    await menu.locator('.font-row[data-family="Roboto"]').click();
    await expect(label).toHaveText('Loading…');
    // the second picked from the menu still open, while the first is on its way
    await menu.locator('.font-q').fill('Lobster');
    await menu.locator('.font-row[data-family="Lobster"]').click();
    await expect(label).toHaveText('Loading…');
    // the first fails, then the second
    gates.Roboto();
    await expect.poll(() => errors(app)).toHaveLength(1);
    await expect(label).toHaveText('Loading…');
    gates.Lobster();
    await expect.poll(() => errors(app)).toHaveLength(2);
    await expect(label).toHaveText('Arial');
    await expect(app.locator('.optionsbar .font-pick')).not.toHaveClass(/loading/);
    expect(await layerFont(app)).toBe('Arial');
  });

  // (the options were drawn anew under the field, and the text took the keyboard: «20» and a line break went into it)
  test('a font that arrives while a number is typed leaves the field its keyboard and what is typed; the options are drawn anew once it is left', async ({ app }) => {
    await answer(app, true);
    let release!: () => void, slow!: Promise<void>;
    const hold = () => { slow = new Promise<void>(r => { release = r; }); };
    await families(app, () => false, () => slow);
    await textLayer(app, 'HHHH');
    const text = () => app.evaluate(() => { const t = window.__photopane.app.doc!.active!.text!; return { text: t.text, font: t.font, size: t.size }; });
    const label = app.locator('.optionsbar .font-pick-name'), size = app.locator('.optionsbar .num-field', { hasText: 'Size' }).locator('.num-input');
    const settled = () => app.evaluate(async () => { await window.__photopane.settle(); await new Promise(r => setTimeout(r, 100)); await window.__photopane.settle(); });
    /** The font picked, `1` typed in the field while it is on its way, and it arrives. */
    const typeAsItComes = async (family: string, field: typeof size, meanwhile?: () => Promise<unknown>) => {
      hold();
      await pick(app, family);
      await expect(label).toHaveText('Loading…');
      await meanwhile?.();
      await field.click();
      await expect(app.locator('.font-pop')).toHaveCount(0);
      await app.keyboard.press('Control+a');
      await app.keyboard.type('1');
      // (the options as they are drawn now are told from those drawn anew)
      await app.evaluate(() => { document.querySelector<HTMLElement>('.optionsbar .opt-tool')!.dataset.old = ''; });
      release();
      await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.layers.find(l => l.text)!.text!.font)).toBe(family);
      await settled();
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('1');
      await expect(app.locator('.optionsbar .opt-tool[data-old]')).toHaveCount(1);
    };
    const anew = () => expect(app.locator('.optionsbar .opt-tool[data-old]')).toHaveCount(0);
    for (const [family, edited, rest] of [['Roboto', true, '20'], ['Lobster', false, '00']] as const) {
      if (edited) { await clickAt(app, 40, 40); await expect(app.locator('.text-input-proxy')).toBeFocused(); }
      await typeAsItComes(family, size);
      await app.keyboard.type(rest);
      await app.keyboard.press('Enter');
      await anew();
      expect(await text()).toEqual({ text: 'HHHH', font: family, size: +`1${rest}` });
      await expect(label).toHaveText(family);
      await expect(size).toHaveValue(`1${rest}.0`);
      if (edited) { await expect(app.locator('.text-input-proxy')).toBeFocused(); await app.keyboard.press('Escape'); }
    }
    // left by a press on a button of the options: both the number and the click are taken
    await typeAsItComes('Pacifico', size);
    await app.keyboard.type('10');
    const center = (await app.locator('.optionsbar .seg-btn[aria-label="Center"]').boundingBox())!;
    await app.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
    await app.mouse.down();
    await settled();
    await app.mouse.up();
    await anew();
    expect(await text()).toEqual({ text: 'HHHH', font: 'Pacifico', size: 110 });
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.align)).toBe('center');
    // any other redraw goes on as it did: another layer chosen, the field shows its size, and the number is the first one's
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = new pp.internals.Layer('text', 'Other');
      l.text = { ...structuredClone(d.active!.text!), text: 'Other', font: 'Arial', size: 24, ay: 100 };
      const first = d.active!;
      d.add(l); d.setActive(first); pp.app.commit('h.text'); pp.app.update('all'); await pp.settle();
    });
    await typeAsItComes('Oswald', size);
    await app.keyboard.type('5');
    await app.locator('.lrow-name', { hasText: /^Other$/ }).click();
    await expect(size).toHaveValue('24.0');
    expect(await app.evaluate(() => window.__photopane.app.doc!.layers.filter(l => l.text).map(l => l.text!.size))).toEqual([15, 24]);
    // another tool's field
    await app.locator('.lrow-name', { hasText: /^HHHH$/ }).click();
    const width = app.locator('.optionsbar .crop-num input').first();
    await typeAsItComes('Caveat', width, () => app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'free', portrait: false })));
    await app.keyboard.type('20');
    await app.keyboard.press('Enter');
    await anew();
    expect(await app.evaluate(() => window.__photopane.cropFrame()!.w)).toBe(120);
    expect(await errors(app)).toEqual([]);
  });

  test('a font still downloading when another is picked for the same text: the later pick stands, the first is only downloaded', async ({ app }) => {
    await answer(app, true);
    // (Lobster's stylesheet answered when the test says so: a slow connection)
    let release!: () => void;
    const slow = new Promise<void>(r => { release = r; });
    await families(app, () => false, async url => { if (/family=Lobster/.test(url)) await slow; });
    await textLayer(app, 'HHHH');
    const label = app.locator('.optionsbar .font-pick-name');
    const button = app.locator('.optionsbar .font-pick');
    const menu = await openMenu(app, 'Lobster');
    const lobster = menu.locator('.font-row[data-family="Lobster"]');
    const [buttonAt, rowAt] = [await button.boundingBox(), await lobster.boundingBox()];
    await lobster.click();
    await expect(label).toHaveText('Loading…');
    // (the button and the row stay where they are while the font is on its way: neither is laid over the window's
    // corner or the menu's tabs)
    expect(await button.boundingBox()).toMatchObject({ x: buttonAt!.x, y: buttonAt!.y });
    expect(await lobster.boundingBox()).toMatchObject({ x: rowAt!.x, y: rowAt!.y });
    // the user changes their mind in the menu still open: a font of this computer
    await menu.locator('.font-tabs .seg-btn').nth(1).click();
    await menu.locator('.font-q').fill('Verdana');
    await menu.locator('.font-row', { hasText: /^Verdana/ }).first().click();
    await expect.poll(() => layerFont(app)).toBe('Verdana');
    const steps = await app.evaluate(() => window.__photopane.history().index);
    // Lobster arrives: kept downloaded, put on nothing
    release();
    await expect.poll(() => registered(app, 'Lobster')).toBe(true);
    await expect(label).toHaveText('Verdana');
    await app.waitForTimeout(300);
    expect(await layerFont(app)).toBe('Verdana');
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(steps);
    await expect(label).toHaveText('Verdana');
    expect(await errors(app)).toEqual([]);
  });

  test('the consent taken back in one tab of the app holds in another open tab, and is not given back by it', async ({ app }) => {
    await answer(app, true);
    // a second tab, opened while the answer is "download"
    const other = await app.context().newPage();
    const errors: string[] = [];
    other.on('pageerror', e => errors.push(String(e)));
    await other.route(u => /^https?:$/.test(u.protocol) && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname), r => r.abort());
    await other.goto('/');
    await other.waitForFunction(() => !!window.__photopane);
    const out = outside(other);
    const asked = await families(other);
    await textLayer(other, 'HHHH');

    // the first tab: Settings → Fonts → off
    await app.bringToFront();
    await app.evaluate(() => window.__photopane.run('settings'));
    await settings(app).locator('.prefs-fonts .check').click();
    await expect(settings(app).locator('.prefs-fonts input[type=checkbox]')).not.toBeChecked();
    expect(await consent(app)).toBe(false);
    await app.keyboard.press('Escape');

    // the second tab: a pick there asks first, and "Don't Allow" downloads nothing
    await other.bringToFront();
    const menu = await openMenu(other, 'Lobster');
    await menu.locator('.font-row[data-family="Lobster"]').click();
    await expect(question(other)).toBeVisible();
    await question(other).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await expect(question(other)).toHaveCount(0);
    await expect(other.locator('.toast')).toHaveCount(0);
    expect(await layerFont(other)).toBe('Arial');
    expect(out).toEqual([]);
    // it saves a setting of its own (another tool): the consent stays taken back
    await other.evaluate(() => window.__photopane.setTool('brush'));
    expect(await consent(other)).toBe(false);
    expect(await other.evaluate(() => window.__photopane.app.settings.googleFonts)).toBe(false);

    // turned on again in the second tab: the first one downloads with no question
    await other.evaluate(() => window.__photopane.run('settings'));
    await settings(other).locator('.prefs-fonts .check').click();
    await expect(settings(other).locator('.prefs-fonts input[type=checkbox]')).toBeChecked();
    await other.keyboard.press('Escape');
    expect(asked).toEqual([]);
    await app.bringToFront();
    const mine = await families(app);
    await textLayer(app, 'HHHH');
    await pick(app, 'Lobster');
    await expect.poll(() => layerFont(app)).toBe('Lobster');
    await expect(question(app)).toHaveCount(0);
    expect(mine).toEqual(expect.arrayContaining([fileOf('Lobster', 1), fileOf('Lobster', 2)]));
    expect(await consent(app)).toBe(true);
    expect(errors, 'errors thrown in the second tab').toEqual([]);
    await other.close();
  });

  test('a family downloaded in another tab after this one saw it missing is taken from the cache when picked: no question, no request', async ({ app }) => {
    // this tab: Lobster seen in the menu, not downloaded
    const out = outside(app);
    await textLayer(app, 'HHHH');
    let menu = await openMenu(app, 'Lobster');
    await expect(menu.locator('.font-row[data-family="Lobster"] .font-row-state')).toHaveAttribute('data-tip', 'Downloads when selected');
    await app.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    // another tab: downloads it with the consent, then the consent is taken back
    const other = await app.context().newPage();
    await other.goto('/');
    await other.waitForFunction(() => !!window.__photopane);
    await families(other);
    await answer(other, true);
    await textLayer(other, 'HHHH');
    await pick(other, 'Lobster');
    await expect.poll(() => layerFont(other)).toBe('Lobster');
    await answer(other, false);
    await other.close();

    // picked here: from the cache, as downloaded
    await app.bringToFront();
    menu = await openMenu(app, 'Lobster');
    await menu.locator('.font-row[data-family="Lobster"]').click();
    await expect.poll(() => layerFont(app)).toBe('Lobster');
    await expect(question(app)).toHaveCount(0);
    expect(await registered(app, 'Lobster')).toBe(true);
    expect(out).toEqual([]);
    expect(await consent(app)).toBe(false);
  });

  test('a tab that did not hear the consent was taken back (asleep in the background) takes it when it next looks or saves', async ({ app }) => {
    await answer(app, true);
    const out = outside(app);
    await families(app);
    await textLayer(app, 'HHHH');
    // another tab writes its settings with the consent taken back, and this one gets no word of it
    await app.evaluate(() => {
      window.addEventListener('storage', e => e.stopImmediatePropagation(), true);
      const s = JSON.parse(localStorage.getItem('pp.settings') || '{}');
      s.googleFonts = false;
      localStorage.setItem('pp.settings', JSON.stringify(s));
    });
    // it saves a setting of its own: the consent is not written back
    await app.evaluate(() => window.__photopane.app.saveSettings());
    expect(await consent(app)).toBe(false);
    // and a pick asks first
    await pick(app, 'Roboto');
    await expect(question(app)).toBeVisible();
    await app.keyboard.press('Escape');
    expect(await layerFont(app)).toBe('Arial');
    expect(out).toEqual([]);
  });

  test('several PSDs opened at once, with the consent given: each question names its file', async ({ app }) => {
    await answer(app, true);
    const out = outside(app);
    await families(app);
    for (const name of ['first.psd', 'second.psd']) await app.evaluate(([b, name]) => window.__photopane.openFile(b, name), [PSD, name] as const);
    for (const name of ['first.psd', 'second.psd']) {
      await expect(app.locator('.dlg', { hasText: `The document "${name}" has text set in Google Fonts catalog fonts that haven't been downloaded yet: Rubik Wet Paint.` })).toHaveCount(1);
    }
    expect(out).toEqual([]);
  });

  test('several PSDs opened at once before any answer: the first answer is for the file it names; the next is asked about on its own', async ({ app }) => {
    const out = outside(app);
    await families(app);
    const second = b64(textPsdFile({ font: 'Lobster-Regular' }));
    await app.evaluate(([a, b]) => Promise.all([window.__photopane.openFile(a, 'first.psd'), window.__photopane.openFile(b, 'second.psd')]), [PSD, second] as const);
    await expect.poll(() => app.evaluate(() => window.__photopane.app.docs.length)).toBe(2);
    // one question, naming the first file only
    const ask = question(app);
    await expect(ask).toHaveCount(1);
    await expect(ask.locator('.dlg-text').nth(0)).toHaveText('The document "first.psd" has text set in Google Fonts catalog fonts that haven\'t been downloaded yet: Rubik Wet Paint.');
    await ask.getByRole('button', { name: 'Allow', exact: true }).click();
    // the first file's font is downloaded; the second file's is not, until its own question is answered
    await expect.poll(() => out.some(u => /rubik(\+|%20)?wet/i.test(u))).toBe(true);
    const next = app.locator('.dlg', { hasText: 'The document "second.psd" has text set in Google Fonts catalog fonts that haven\'t been downloaded yet: Lobster. Download them from Google\'s servers?' });
    await expect(next).toHaveCount(1);
    await expect(question(app)).toHaveCount(0);
    expect(out.filter(u => /lobster/i.test(u))).toEqual([]);
    await next.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(next).toHaveCount(0);
    await expect.poll(() => registered(app, 'Rubik Wet Paint')).toBe(true);
    expect(out.filter(u => /lobster/i.test(u))).toEqual([]);
    expect(await registered(app, 'Lobster')).toBe(false);
  });

  test('a PSD with a font of the catalogue, "Don\'t Allow", where the computer\'s fonts cannot be looked into: no message after the answer', async ({ app }) => {
    await answer(app, false);
    const out = outside(app);
    // (as in Safari and the macOS and Linux apps: no access to the computer's fonts to ask for)
    await app.evaluate(() => { (window as any).queryLocalFonts = undefined; });
    await openPsd(app);
    await question(app).getByRole('button', { name: 'Don\'t Allow', exact: true }).click();
    await app.waitForTimeout(500);
    await expect(app.locator('.toast')).toHaveCount(0);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await missing(app)).toEqual(['Rubik Wet Paint']);
    expect(out).toEqual([]);
  });

  test('a PSD with a font that is not of the catalogue is still told of, where the computer\'s fonts cannot be looked into', async ({ app }) => {
    await answer(app, false);
    await app.evaluate(() => { (window as any).queryLocalFonts = undefined; });
    await app.evaluate(b => window.__photopane.openFile(b, 'other.psd'), b64(textPsdFile({ font: 'QzxTestFace-Regular' })));
    await expect(app.locator('.toast', { hasText: 'QzxTestFace-Regular' })).toHaveCount(1);
    await expect(app.locator('.toast button')).toHaveCount(0);
  });
});
