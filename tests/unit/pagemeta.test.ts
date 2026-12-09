// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_TEXT } from '../../src/pagetext';

/**
 * The web version's page follows the interface's language (pagemeta.ts): its title, description and address (/ or
 * /ru/, changed in place); the language it starts in comes from the address on the Russian page (i18n.ts). The
 * desktop app has no address: it keeps its title and its language as chosen.
 */

/** The page at an address, with a language chosen before (or none), in the web version or the desktop app. */
function at(path: string, o: { saved?: 'ru' | 'en'; desktop?: boolean; system?: string } = {}) {
  (window as any).happyDOM.setURL(`https://app.photopane.net${path}`);
  localStorage.clear();
  if (o.saved) localStorage.setItem('pp.lang', o.saved);
  if (o.desktop) (window as any).__TAURI_INTERNALS__ = {}; else delete (window as any).__TAURI_INTERNALS__;
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(o.system ?? 'en-US');
}
/** i18n.ts and pagemeta.ts loaded anew, as at a page's start. */
async function start() {
  vi.resetModules();
  const i18n = await import('../../src/i18n');
  const meta = await import('../../src/pagemeta');
  return { ...i18n, ...meta };
}
const description = () => document.querySelector('meta[name="description"]')!.getAttribute('content');

beforeEach(() => {
  document.head.innerHTML = '<title>PhotoPane</title><meta name="description" content="from index.html">';
});
afterEach(() => {
  delete (window as any).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('the language the web version starts in', () => {
  it('is Russian on the Russian page, whatever was chosen before', async () => {
    at('/ru/', { saved: 'en' });
    expect((await start()).getLang()).toBe('ru');
    at('/ru', { system: 'de-DE' });
    expect((await start()).getLang()).toBe('ru');
  });

  it('is the one chosen before on the English page, or the system\'s', async () => {
    at('/', { saved: 'ru' });
    expect((await start()).getLang()).toBe('ru');
    at('/', { saved: 'en', system: 'ru-RU' });
    expect((await start()).getLang()).toBe('en');
    at('/', { system: 'ru-RU' });
    expect((await start()).getLang()).toBe('ru');
    at('/', {});
    expect((await start()).getLang()).toBe('en');
  });

  it('in the desktop app is the one chosen before, or the system\'s, whatever its address', async () => {
    at('/ru/', { desktop: true, saved: 'en' });
    expect((await start()).getLang()).toBe('en');
    at('/ru/', { desktop: true, system: 'en-GB' });
    expect((await start()).getLang()).toBe('en');
  });
});

describe('the web version\'s page', () => {
  it('has the title, description and address of the interface\'s language, changed in place', async () => {
    at('/?file=a#x', { saved: 'en' });
    const { setLang, showPageMeta } = await start();
    const replace = vi.spyOn(history, 'replaceState');

    showPageMeta();
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe(PAGE_TEXT.en.title);
    expect(description()).toBe(PAGE_TEXT.en.description);
    expect(location.pathname).toBe('/');
    expect(replace).not.toHaveBeenCalled();

    setLang('ru');
    showPageMeta();
    expect(document.documentElement.lang).toBe('ru');
    expect(document.title).toBe(PAGE_TEXT.ru.title);
    expect(description()).toBe(PAGE_TEXT.ru.description);
    // the rest of the address stays
    expect(location.pathname + location.search + location.hash).toBe('/ru/?file=a#x');

    setLang('en');
    showPageMeta();
    expect(location.pathname + location.search + location.hash).toBe('/?file=a#x');
    expect(replace).toHaveBeenCalledTimes(2);
  });

  it('moves from the English page to the Russian one when Russian was chosen before', async () => {
    at('/', { saved: 'ru' });
    const { showPageMeta } = await start();
    showPageMeta();
    expect(location.pathname).toBe('/ru/');
    expect(document.title).toBe(PAGE_TEXT.ru.title);
  });
});

describe('the desktop app\'s page', () => {
  it('keeps its title, description and address, and still says its language', async () => {
    at('/', { desktop: true, saved: 'ru' });
    const { setLang, showPageMeta } = await start();
    const replace = vi.spyOn(history, 'replaceState');
    showPageMeta();
    setLang('en');
    showPageMeta();
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toBe('PhotoPane');
    expect(description()).toBe('from index.html');
    expect(location.pathname).toBe('/');
    expect(replace).not.toHaveBeenCalled();
  });
});
