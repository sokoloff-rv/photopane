/**
 * The web version's pages and files (app.photopane.net), made by the build and the dev server:
 * - index.html gets the English page's title, description, canonical address, links to both pages (hreflang), link
 *   preview tags and its app manifest, in place of its plain <title>PhotoPane</title>;
 * - ru/index.html, the same page with the Russian ones (the Russian page, /ru/; the language comes from the address,
 *   i18n.ts);
 * - the app manifests (/manifest.webmanifest, /ru/manifest.webmanifest: the browser offers to install the web version,
 *   which then opens image files from the system, io/launch.ts), their icons, robots.txt and sitemap.xml.
 *
 * None of this in the desktop app: Tauri's command line runs its builds and its dev server (tauri.conf.json,
 * beforeBuildCommand and beforeDevCommand) with TAURI_ENV_PLATFORM set, and then this plugin does nothing — the
 * desktop app's page stays as index.html writes it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import type { Lang } from './src/i18n';
import { PAGE_TEXT, WEB_ORIGIN, langOfPath, pagePath } from './src/pagetext';

/** A desktop build, or the desktop app's dev server. */
export const desktopBuild = (env: Record<string, string | undefined> = process.env) => !!env.TAURI_ENV_PLATFORM;

const LANGS: Lang[] = ['en', 'ru'];
/** The page's background in the default (dark) theme: the browser's bar and an installed app's window while it starts. */
const THEME = '#1e1e1e';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const url = (lang: Lang) => WEB_ORIGIN + pagePath(lang);

/** What a page has in its head instead of <title>PhotoPane</title>. */
export function pageHead(lang: Lang): string {
  const t = PAGE_TEXT[lang];
  const other = LANGS.find(l => l !== lang)!;
  return [
    `<title>${esc(t.title)}</title>`,
    `<meta name="description" content="${esc(t.description)}" />`,
    `<link rel="canonical" href="${url(lang)}" />`,
    ...LANGS.map(l => `<link rel="alternate" hreflang="${l}" href="${url(l)}" />`),
    `<link rel="alternate" hreflang="x-default" href="${url('en')}" />`,
    `<link rel="manifest" href="${pagePath(lang)}manifest.webmanifest" />`,
    `<meta name="theme-color" content="${THEME}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="PhotoPane" />`,
    `<meta property="og:locale" content="${t.locale}" />`,
    `<meta property="og:locale:alternate" content="${PAGE_TEXT[other].locale}" />`,
    `<meta property="og:url" content="${url(lang)}" />`,
    `<meta property="og:title" content="${esc(t.title)}" />`,
    `<meta property="og:description" content="${esc(t.description)}" />`,
    `<meta property="og:image" content="${t.image}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:image" content="${t.image}" />`,
  ].join('\n  ');
}

const TITLE = '<title>PhotoPane</title>';
const HTML_LANG = /<html lang="[a-z]+">/;

/** index.html (as written, or as built) made into a language's page. */
export function pageHtml(html: string, lang: Lang): string {
  if (!html.includes(TITLE) || !HTML_LANG.test(html)) throw new Error(`index.html: no ${TITLE} or <html lang> to replace`);
  return html.replace(TITLE, pageHead(lang)).replace(HTML_LANG, `<html lang="${lang}">`);
}

/** The English page as built made into the Russian one. */
export function russianPage(english: string): string {
  const head = pageHead('en');
  if (!english.includes(head) || !english.includes('<html lang="en">')) throw new Error('index.html: not the English page');
  return english.replace(head, pageHead('ru')).replace('<html lang="en">', '<html lang="ru">');
}

/** The image files the web version opens from the system once installed (File → Open's, io/files.ts). */
export const FILE_TYPES: Record<string, string[]> = {
  'image/vnd.adobe.photoshop': ['.psd'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/bmp': ['.bmp'],
  'image/avif': ['.avif'],
};

/** A language's app manifest: one app (the same id) whichever page it is installed from. */
export function manifest(lang: Lang) {
  return {
    id: '/',
    name: 'PhotoPane',
    short_name: 'PhotoPane',
    description: PAGE_TEXT[lang].description,
    lang,
    start_url: pagePath(lang),
    scope: '/',
    display: 'standalone',
    background_color: THEME,
    theme_color: THEME,
    icons: [
      { src: '/icons/icon-256.png', sizes: '256x256', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
    file_handlers: [{ action: pagePath(lang), accept: FILE_TYPES }],
    // a file opened from the system while the web version is open goes to the open window, as in the desktop app
    launch_handler: { client_mode: 'focus-existing' },
  };
}

export function sitemap(): string {
  const alternates = [...LANGS.map(l => [l, url(l)]), ['x-default', url('en')]]
    .map(([l, u]) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${u}" />`).join('\n');
  const entries = LANGS.map(l => `  <url>\n    <loc>${url(l)}</loc>\n${alternates}\n  </url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries}\n</urlset>\n`;
}

/** The files besides the pages, by their address without the leading slash. */
export function webFiles(root: string): Record<string, string | Uint8Array> {
  return {
    'manifest.webmanifest': JSON.stringify(manifest('en'), null, 2) + '\n',
    'ru/manifest.webmanifest': JSON.stringify(manifest('ru'), null, 2) + '\n',
    // (the desktop app's own icons, the same picture)
    'icons/icon-256.png': readFileSync(resolve(root, 'src-tauri/icons/128x128@2x.png')),
    'icons/icon-512.png': readFileSync(resolve(root, 'src-tauri/icons/icon.png')),
    'robots.txt': `User-agent: *\nAllow: /\n\nSitemap: ${WEB_ORIGIN}/sitemap.xml\n`,
    'sitemap.xml': sitemap(),
  };
}

const TYPES: Record<string, string> = {
  webmanifest: 'application/manifest+json', png: 'image/png', txt: 'text/plain; charset=utf-8', xml: 'application/xml',
};

export function webPages(env: Record<string, string | undefined> = process.env): Plugin {
  const desktop = desktopBuild(env);
  let root = process.cwd();
  return {
    name: 'photopane-web-pages',
    // (after Vite's own: the built index.html is in the bundle by then)
    enforce: 'post',
    configResolved(config) { root = config.root; },
    transformIndexHtml(html, ctx) {
      if (desktop) return html;
      // the dev server serves index.html for /ru/ too; the build makes the Russian page from the English one
      return pageHtml(html, ctx.server && langOfPath(ctx.originalUrl ?? ctx.path) === 'ru' ? 'ru' : 'en');
    },
    configureServer(server) {
      if (desktop) return;
      let files: Record<string, string | Uint8Array> | null = null;
      server.middlewares.use((req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        files ??= webFiles(root);
        if (!(name in files)) return next();
        res.setHeader('Content-Type', TYPES[name.split('.').pop()!] ?? 'application/octet-stream');
        res.end(files[name]);
      });
    },
    generateBundle(_options, bundle) {
      if (desktop) return;
      const page = bundle['index.html'];
      if (!page || page.type !== 'asset') return this.error('photopane-web-pages: the built index.html is not in the bundle');
      this.emitFile({ type: 'asset', fileName: 'ru/index.html', source: russianPage(String(page.source)) });
      for (const [fileName, source] of Object.entries(webFiles(root))) this.emitFile({ type: 'asset', fileName, source });
    },
  };
}
