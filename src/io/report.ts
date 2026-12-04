/**
 * Help → Report a Problem: the site's report page (photopane.net/report) in the browser, with PhotoPane's version,
 * the system, the kind of PhotoPane (web or desktop) and the interface language filled in from here, so the person
 * only says what happened. The page shows them as sent along with the report.
 */
import { getLang } from '../i18n';
import { inTauri } from './desktop';
import { versionCode } from '../version';

const PAGE = 'https://photopane.net/report';

interface ClientHints { getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }> }

/**
 * The system's version from Chromium's client hints (Chrome, Edge, the Windows app's WebView2): the user agent
 * string says Windows 10 on Windows 11 too, and macOS 10.15 on every later macOS. Asked once at start, so the page
 * opens right on the click (a browser lets a page open a tab only straight from a click).
 */
let platformVersion = '';
if (typeof navigator !== 'undefined') {
  const hints = (navigator as Navigator & { userAgentData?: ClientHints }).userAgentData;
  void hints?.getHighEntropyValues?.(['platformVersion']).then(v => { platformVersion = v.platformVersion || ''; }, () => {});
}

/** The system as the report page reads it: windows-11, macos-14.5, linux, android-14, ios-17.2… ('' if unknown). */
export function systemCode(): string {
  const ua = navigator.userAgent;
  const [major = 0, minor = 0] = platformVersion.split('.').map(n => parseInt(n, 10) || 0);
  if (/Windows/i.test(ua)) return !platformVersion ? 'windows' : major >= 13 ? 'windows-11' : major > 0 ? 'windows-10' : 'windows';
  if (/Android/i.test(ua)) { const m = /Android (\d+)/.exec(ua); return m ? `android-${m[1]}` : 'android'; }
  if (/iPhone|iPad|iPod/.test(ua)) { const m = /OS (\d+)_(\d+)/.exec(ua); return m ? `ios-${m[1]}.${m[2]}` : 'ios'; }
  // (an iPad asks for the desktop site as a Mac with a touch screen)
  if (/Macintosh|Mac OS X/.test(ua)) return navigator.maxTouchPoints > 1 ? 'ipados' : major > 0 ? `macos-${major}${minor ? '.' + minor : ''}` : 'macos';
  if (/CrOS/.test(ua)) return 'chromeos';
  if (/Linux|X11/i.test(ua)) return 'linux';
  return '';
}

/**
 * The page's query: lang, version, os, app (letters, digits, dots, hyphens; the desktop app checks it too). A test
 * build's version names it: 0.9.0-beta.67.947f01a.
 */
export function reportQuery(): string {
  const q = new URLSearchParams({ lang: getLang(), version: versionCode() });
  const os = systemCode();
  if (os) q.set('os', os);
  q.set('app', inTauri() ? 'desktop' : 'web');
  return q.toString();
}

export function openReportPage(): Promise<unknown> | void {
  const query = reportQuery();
  // (the desktop app's window opens no links: the system's browser does, for this page only)
  if (inTauri()) return import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_report_page', { query }));
  window.open(`${PAGE}?${query}`, '_blank', 'noopener');
}
