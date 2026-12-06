/**
 * Which build of PhotoPane this is, as it shows it. A release (and the web version built on the site) shows its
 * version from package.json. A test build, made by a "Desktop builds" run started by hand
 * (.github/workflows/desktop.yml), is labelled with the release it leads to, the run's number and the commit:
 * «0.9.0 beta, build 67 · 947f01a» in About, Check for Updates and the window's title, «beta 67» beside the name in
 * the menu bar, 0.9.0-beta.67.947f01a on the report page. Its own version stays the released one, so the installers
 * and the updater still take the release 0.9.0 as newer. The dev server says «dev».
 */
import { t } from './i18n';
import { inTauri } from './io/desktop';

/** (a Vite config without __BUILD__, as a test server's may be: not a test build) */
const test = typeof __BUILD__ !== 'undefined' ? __BUILD__ : null;
const dev = import.meta.env.DEV;

/** The version as About and Check for Updates show it: «0.9.0 beta, build 67 · 947f01a», «0.8.2 dev», «0.8.2». */
export function versionLabel(): string {
  if (test) return t('build.beta', test.beta, test.number, test.sha);
  return dev ? t('build.dev', __APP_VERSION__) : __APP_VERSION__;
}

/** The small mark beside the name in the menu bar: «beta 67», «dev», or '' (a release). */
export function buildMark(): string {
  if (test) return t('build.mark', test.number);
  return dev ? t('build.devMark') : '';
}

/**
 * The version as the report page gets it: 0.9.0-beta.67.947f01a, 0.8.2-dev, 0.8.2 (letters, digits, dots and
 * hyphens: the desktop app, the page and its server each check it).
 */
export function versionCode(): string {
  if (test) return `${test.beta}-beta.${test.number}.${test.sha}`;
  return dev ? `${__APP_VERSION__}-dev` : __APP_VERSION__;
}

/** A test build: the release it leads to (0.9.0), or null. */
export const betaOf = (): string | null => test?.beta ?? null;

/**
 * The window's title names a test build and the dev server («PhotoPane 0.9.0 beta, build 67 · 947f01a»); a release
 * keeps «PhotoPane». At start and when the language changes. (The Windows app draws its own title bar, where the
 * menu bar's mark shows it; the system's title is still seen in the taskbar.)
 */
export function showBuildInTitle() {
  if (!test && !dev) return;
  const title = `PhotoPane ${versionLabel()}`;
  document.title = title;
  if (inTauri()) {
    void import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
      .catch(e => console.warn('PhotoPane: window title', e));
  }
}
