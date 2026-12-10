/**
 * The web version's page in the interface's language: the page's language, its title (the browser tab, bookmarks,
 * search results) and description, and its address — / for English, /ru/ for Russian (pagetext.ts). The address
 * changes in place, with no reload, so a change of language in Settings keeps the open documents.
 *
 * The desktop app has no address and keeps the name «PhotoPane» on its window: there only the page's language is set.
 * A test build and the dev server then name themselves (version.ts, showBuildInTitle, called after this).
 */
import { getLang } from './i18n';
import { PAGE_TEXT, pagePath } from './pagetext';

/** The web version, not the desktop app (Tauri). */
export const webPage = () => !(window as any).__TAURI_INTERNALS__;

/** At start and when the language changes. */
export function showPageMeta() {
  const lang = getLang();
  document.documentElement.lang = lang;
  if (!webPage()) return;
  const text = PAGE_TEXT[lang];
  document.title = text.title;
  document.querySelector('meta[name="description"]')?.setAttribute('content', text.description);
  const path = pagePath(lang);
  if (location.pathname !== path) {
    try { history.replaceState(history.state, '', path + location.search + location.hash); }
    catch (e) { console.warn('PhotoPane: page address', e); }
  }
}
