/**
 * The web version's two pages (app.photopane.net): the English one at /, the Russian one at /ru/. Their addresses,
 * titles and descriptions, used twice: by the build (vite-webpage.ts writes them into each page's HTML for search
 * engines and link previews) and by the page itself (pagemeta.ts: the title in the interface's language, the address
 * following it). The desktop app has neither (no address, its window keeps the name «PhotoPane»).
 *
 * Plain data and string functions only: the build reads this module outside a browser.
 */
import type { Lang } from './i18n';

export const WEB_ORIGIN = 'https://app.photopane.net';

export const PAGE_TEXT: Record<Lang, { title: string; description: string; image: string; locale: string }> = {
  en: {
    title: 'PhotoPane — Free Online Photo and PSD Editor',
    description:
      'Edit photos and PSD files right in your browser: layers, masks, retouching, filters, and local AI. Free, with no account and no ads; your files are processed on your computer.',
    image: 'https://photopane.net/screenshots/en/main.jpg',
    locale: 'en_US',
  },
  ru: {
    title: 'PhotoPane — бесплатный онлайн-редактор фото и PSD',
    description:
      'Редактируйте фото и файлы PSD прямо в браузере: слои, маски, ретушь, фильтры и локальный ИИ. Бесплатно, без регистрации и рекламы, файлы обрабатываются на вашем компьютере.',
    image: 'https://photopane.net/screenshots/ru/main.jpg',
    locale: 'ru_RU',
  },
};

/** The page of a language: / or /ru/. */
export const pagePath = (lang: Lang): string => (lang === 'ru' ? '/ru/' : '/');

/**
 * The language an address names: Russian for /ru/ (and /ru, /ru/index.html), none for the rest — the English page
 * opens in the language chosen before, or the system's (i18n.ts).
 */
export const langOfPath = (path: string): Lang | null => (/^\/ru(\/|$)/.test(path) ? 'ru' : null);
