import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_TEXT, langOfPath, pagePath } from '../../src/pagetext';
import { desktopBuild, manifest, pageHead, pageHtml, russianPage, sitemap, webFiles, webPages } from '../../vite-webpage';

/**
 * The web version's two pages and its files (vite-webpage.ts): the English page at /, the Russian one at /ru/, both
 * with their own title, description and links for search engines; nothing of it in the desktop app's build.
 */

const root = process.cwd();
const source = readFileSync(resolve(root, 'index.html'), 'utf8');
/** An attribute's value in a page (no quotes in these texts). */
const attr = (html: string, pattern: RegExp) => html.match(pattern)?.[1];
/** A PNG's width and height, from its header. */
const pngSize = (b: Uint8Array) => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return [v.getUint32(16), v.getUint32(20)]; };

/** The plugin's hooks called as Vite calls them; `emitted`: the files the build would add. */
function run(env: Record<string, string | undefined>) {
  const plugin = webPages(env) as any;
  plugin.configResolved?.({ root });
  const emitted: Record<string, string | Uint8Array> = {};
  const middlewares: unknown[] = [];
  return {
    html: (html: string, ctx: object = { path: '/index.html', filename: resolve(root, 'index.html') }) => plugin.transformIndexHtml(html, ctx),
    generate: (bundle: object) => plugin.generateBundle.call({
      emitFile: (f: { fileName: string; source: string | Uint8Array }) => { emitted[f.fileName] = f.source; },
      error: (m: string) => { throw new Error(m); },
    }, {}, bundle, false),
    serve: () => { plugin.configureServer({ middlewares: { use: (m: unknown) => middlewares.push(m) } }); return middlewares; },
    emitted,
  };
}

describe('the web version\'s addresses', () => {
  it('name Russian at /ru/, and no language elsewhere', () => {
    for (const p of ['/ru/', '/ru', '/ru/index.html']) expect(langOfPath(p), p).toBe('ru');
    for (const p of ['/', '/index.html', '/russia/', '/en/', '/RU/']) expect(langOfPath(p), p).toBeNull();
    expect(pagePath('ru')).toBe('/ru/');
    expect(pagePath('en')).toBe('/');
  });
});

describe('the pages\' heads', () => {
  it('give each page its own title, description and address, and link both pages', () => {
    for (const [lang, url] of [['en', 'https://app.photopane.net/'], ['ru', 'https://app.photopane.net/ru/']] as const) {
      const html = pageHtml(source, lang);
      expect(html).toContain(`<html lang="${lang}">`);
      expect(attr(html, /<title>([^<]*)<\/title>/)).toBe(PAGE_TEXT[lang].title);
      expect(attr(html, /<meta name="description" content="([^"]*)"/)).toBe(PAGE_TEXT[lang].description);
      expect(attr(html, /<link rel="canonical" href="([^"]*)"/)).toBe(url);
      expect(attr(html, /<meta property="og:url" content="([^"]*)"/)).toBe(url);
      expect(attr(html, /<meta property="og:title" content="([^"]*)"/)).toBe(PAGE_TEXT[lang].title);
      expect(attr(html, /<link rel="manifest" href="([^"]*)"/)).toBe(`${pagePath(lang)}manifest.webmanifest`);
      expect(attr(html, /hreflang="en" href="([^"]*)"/)).toBe('https://app.photopane.net/');
      expect(attr(html, /hreflang="ru" href="([^"]*)"/)).toBe('https://app.photopane.net/ru/');
      expect(attr(html, /hreflang="x-default" href="([^"]*)"/)).toBe('https://app.photopane.net/');
      // the rest of index.html stays: one title, the page's start script
      expect(html.match(/<title>/g)).toHaveLength(1);
      expect(html).toContain('<script type="module" src="/src/main.ts"></script>');
    }
    expect(PAGE_TEXT.en.title).toBe('PhotoPane — Free Online Photo and PSD Editor');
    expect(PAGE_TEXT.ru.title).toBe('PhotoPane — бесплатный онлайн-редактор фото и PSD');
  });

  it('make the Russian page from the English one as built', () => {
    expect(russianPage(pageHtml(source, 'en'))).toBe(pageHtml(source, 'ru'));
    expect(() => russianPage(source)).toThrow();
    expect(() => pageHtml('<html lang="en"><head></head></html>', 'en')).toThrow();
  });

  it('never compare the editor with another one (public texts)', () => {
    // (the PSD files' media type, image/vnd.adobe.photoshop, is the format's name, not a text)
    const all = [pageHead('en'), pageHead('ru'), ...(['en', 'ru'] as const).map(l => { const m = manifest(l); return [m.name, m.short_name, m.description]; }).flat()].join('\n');
    expect(all).not.toMatch(/Photoshop|Photopea|GIMP/i);
  });
});

describe('the app manifests and the files for search engines', () => {
  it('describe one installable app that opens the editor\'s image files, in each language', () => {
    const en = manifest('en'), ru = manifest('ru');
    expect(en.id).toBe(ru.id);
    expect([en.start_url, ru.start_url]).toEqual(['/', '/ru/']);
    expect([en.scope, ru.scope]).toEqual(['/', '/']);
    expect(en.display).toBe('standalone');
    expect(ru.description).toBe(PAGE_TEXT.ru.description);
    expect(en.file_handlers).toEqual([{ action: '/', accept: expect.objectContaining({ 'image/vnd.adobe.photoshop': ['.psd'], 'image/png': ['.png'], 'image/jpeg': ['.jpg', '.jpeg'] }) }]);
    expect(ru.file_handlers[0].action).toBe('/ru/');
    expect(en.launch_handler).toEqual({ client_mode: 'focus-existing' });
  });

  it('have icons of the sizes they say, robots.txt pointing to the sitemap, and a sitemap of both pages', () => {
    const files = webFiles(root);
    expect(Object.keys(files).sort()).toEqual(['icons/icon-256.png', 'icons/icon-512.png', 'manifest.webmanifest', 'robots.txt', 'ru/manifest.webmanifest', 'sitemap.xml']);
    for (const icon of manifest('en').icons.filter(i => i.type === 'image/png')) {
      const [w, h] = pngSize(files[icon.src.slice(1)] as Uint8Array);
      expect(`${w}x${h}`, icon.src).toBe(icon.sizes);
    }
    expect(JSON.parse(files['ru/manifest.webmanifest'] as string)).toEqual(manifest('ru'));
    expect(files['robots.txt']).toContain('Sitemap: https://app.photopane.net/sitemap.xml');
    const map = sitemap();
    expect(map.match(/<loc>[^<]*<\/loc>/g)).toEqual(['<loc>https://app.photopane.net/</loc>', '<loc>https://app.photopane.net/ru/</loc>']);
    expect(map.match(/hreflang="ru"/g)).toHaveLength(2);
  });
});

describe('the build', () => {
  it('of the web version writes the English page, the Russian page and the files', () => {
    const web = run({});
    const english = web.html(source);
    expect(english).toBe(pageHtml(source, 'en'));
    web.generate({ 'index.html': { type: 'asset', source: english } });
    expect(Object.keys(web.emitted).sort()).toEqual(['icons/icon-256.png', 'icons/icon-512.png', 'manifest.webmanifest', 'robots.txt', 'ru/index.html', 'ru/manifest.webmanifest', 'sitemap.xml']);
    expect(web.emitted['ru/index.html']).toBe(pageHtml(source, 'ru'));
    expect(() => run({}).generate({})).toThrow(/index\.html/);
  });

  it('of the web version\'s dev server serves the Russian page at /ru/, and the files', () => {
    const web = run({});
    expect(web.html(source, { path: '/index.html', originalUrl: '/ru/', server: {} })).toBe(pageHtml(source, 'ru'));
    expect(web.html(source, { path: '/index.html', originalUrl: '/', server: {} })).toBe(pageHtml(source, 'en'));
    expect(web.serve()).toHaveLength(1);
  });

  it('of the desktop app (run by Tauri, TAURI_ENV_PLATFORM set) leaves its page as it is and adds nothing', () => {
    expect(desktopBuild({ TAURI_ENV_PLATFORM: 'windows' })).toBe(true);
    expect(desktopBuild({})).toBe(false);
    for (const platform of ['windows', 'darwin', 'linux']) {
      const desktop = run({ TAURI_ENV_PLATFORM: platform });
      expect(desktop.html(source)).toBe(source);
      expect(desktop.html(source, { path: '/index.html', originalUrl: '/ru/', server: {} })).toBe(source);
      desktop.generate({ 'index.html': { type: 'asset', source } });
      expect(desktop.emitted).toEqual({});
      expect(desktop.serve()).toEqual([]);
    }
  });
});
