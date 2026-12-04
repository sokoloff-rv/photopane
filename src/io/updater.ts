/**
 * Desktop app only: updates from the GitHub releases (Tauri's updater plugin). PhotoPane looks for one a few seconds
 * after it starts (unless Check for updates at start is turned off in Edit → Settings) and on Help → Check for
 * Updates. An update found is offered with its version; accepted, it is downloaded, checked against the signature in
 * tauri.conf.json, installed, and PhotoPane starts again. A release is seen only once it is published (latest.json of
 * the newest published release), so a draft reaches no one.
 * The portable version (Windows, the zip) installs nothing: an update found is announced with its release page,
 * where the new zip is.
 */
import { app } from '../app';
import { t } from '../i18n';
import { el } from '../core/util';
import { openDialog, toast, busy, confirmDialog, sideDialogOpen, dialogOpen } from '../ui/dialog';
import { checkbox } from '../ui/controls';
import { inTauri, isPortable } from './desktop';
import { versionLabel, betaOf } from '../version';
import type { Update } from '@tauri-apps/plugin-updater';

export const autoUpdateOn = () => app.settings.autoUpdate !== false;

export function setAutoUpdate(on: boolean) {
  app.settings.autoUpdate = on;
  app.saveSettings();
}

/** At start: a few seconds later, once, when the automatic check is on (then still). */
export function updateCheckAtStart() {
  if (inTauri() && autoUpdateOn()) setTimeout(() => { if (autoUpdateOn()) void checkForUpdates(false); }, 5000);
}

let checking = false;
/** the check at start asked for the check under way: an update it finds is offered, nothing else is said */
let atStart = false;
/** Help → Check for Updates: its window, waiting for the answer of the check under way (the one at start, if it runs) */
let asked: CheckWindow | null = null;
/** an update is being offered or installed: another check (the one at start, a manual one) offers nothing more */
let offering = false;
/**
 * `manual`: Help → Check for Updates opens a window at once, saying it checks, and then gives the answer in it (an
 * update found is offered in its own window); the automatic check stays quiet unless it finds an update.
 */
export async function checkForUpdates(manual: boolean) {
  if (!inTauri() || offering) return;
  if (manual) { if (asked) return; asked = checkWindow(); }
  else atStart = true;
  if (checking) return;
  checking = true;
  let update: Update | null = null, failed = false;
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    // (a request that stalls ends as a failed check, not a window checking for ever)
    update = await check({ timeout: 30000 });
  } catch (e) {
    console.warn('PhotoPane: update check', e);
    failed = true;
  } finally { checking = false; }
  const win = asked, quiet = atStart;
  asked = null; atStart = false;
  if (failed) { win?.answer(t('upd.checkFailed')); return; }
  // A test build is the released version inside: the coming release (or a later one) is what updates it. A release
  // older than it (a fix of the current version, out meanwhile) is not offered: it would take its new features away
  const beta = betaOf();
  if (update && beta && olderThan(update.version, beta)) { void update.close().catch(() => {}); update = null; }
  if (!update) { win?.answer(beta ? t('upd.testBuild', versionLabel(), beta) : t('upd.latest', versionLabel())); return; }
  if (win) win.close();
  // the window of a manual check was cancelled: the update is not offered (unless the check at start wants it)
  else if (!quiet) { void update.close().catch(() => {}); return; }
  // the offer at start waits while a window or a busy screen is up: under it, unseen, a key could accept it
  else await new Promise<void>(res => { const tick = () => (dialogOpen() || sideDialogOpen() ? setTimeout(tick, 1000) : res()); tick(); });
  if (offering) { void update.close().catch(() => {}); return; }
  offer(update);
}

/** Version a is older than b (x.y.z, as numbers; anything after them is not looked at). */
function olderThan(a: string, b: string): boolean {
  const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

interface CheckWindow { answer: (text: string) => void; close: () => void }
/** The window of Help → Check for Updates while it checks (Cancel: its answer is not waited for), then its answer (OK). */
function checkWindow(): CheckWindow {
  const spin = el('div', { class: 'busy-spin' });
  const text = el('span', {}, t('upd.checking'));
  const forget = () => { if (asked === w) asked = null; };
  const dlg = openDialog({
    title: t('upd.title'), body: el('div', { class: 'dlg-text upd-check' }, spin, text), width: 420,
    okLabel: t('dlg.cancel'), cancelLabel: null, onOk: forget, onCancel: forget,
    // Enter does nothing while it checks: pressed as the offer of an update replaces this window, it would land
    // on its Update (Esc, × and Cancel still cancel)
    keys: e => e.key === 'Enter' && spin.isConnected,
  });
  // its one button: a plain Cancel while it checks, OK once it answers
  const ok = dlg.root.querySelector('.dlg-foot .btn.primary');
  ok?.classList.remove('primary');
  const w: CheckWindow = {
    answer: s => { spin.remove(); text.textContent = s; if (ok) { ok.textContent = t('dlg.ok'); ok.classList.add('primary'); } },
    close: dlg.close,
  };
  return w;
}

function releasePage(version: string) {
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_release_page', { version }))
    .catch(e => toast(String(e), 'error'));
}

function offer(u: Update) {
  offering = true;
  // (Later: the update's resource in the app is let go, and the next check may offer it again)
  const done = () => { offering = false; void u.close().catch(() => {}); };
  // the portable version is not installed: the new one is downloaded from the release page by hand
  if (isPortable()) {
    openDialog({
      title: t('upd.title'), width: 420, okLabel: t('upd.download'), cancelLabel: t('upd.later'),
      body: el('div', { class: 'form' },
        el('p', { class: 'dlg-text' }, t('upd.portable', u.version, versionLabel())),
        checkbox(t('cmd.autoUpdate'), autoUpdateOn(), v => setAutoUpdate(v))),
      onOk: () => { releasePage(u.version); done(); },
      onCancel: done,
    });
    return;
  }
  const news = el('button', { type: 'button', class: 'about-link' }, t('upd.whatsNew'));
  news.addEventListener('click', () => releasePage(u.version));
  const body = el('div', { class: 'form' },
    el('p', { class: 'dlg-text' }, t('upd.text', u.version, versionLabel())),
    news,
    checkbox(t('cmd.autoUpdate'), autoUpdateOn(), v => setAutoUpdate(v)));
  openDialog({
    title: t('upd.title'), body, width: 420, okLabel: t('upd.install'), cancelLabel: t('upd.later'),
    onOk: async () => {
      // the installer closes PhotoPane: what is not saved, still under way in a tool (a transform, the Blur Gallery)
      // or in a correction window would be lost without a word
      const pending = app.docs.some(d => d.dirty) || app.tool.busy() || sideDialogOpen();
      if (pending && !(await confirmDialog(t('upd.unsaved'), t('upd.install')))) return false;
      void install(u, done);
    },
    onCancel: done,
  });
}

async function install(u: Update, done: () => void) {
  const ui = busy(t('upd.downloading'));
  let total = 0, got = 0;
  try {
    await u.downloadAndInstall(e => {
      if (e.event === 'Started') { total = e.data.contentLength ?? 0; ui.set(t('upd.downloading'), total ? 0 : undefined); }
      else if (e.event === 'Progress') { got += e.data.chunkLength; if (total) ui.set(t('upd.downloading'), Math.min(1, got / total)); }
      else ui.set(t('upd.installing'));
    });
    // (Windows: the installer has closed PhotoPane already and starts it again itself)
    const { relaunch } = await import('@tauri-apps/plugin-process');
    await relaunch();
  } catch (e: any) {
    ui.close();
    done();
    console.warn('PhotoPane: update install', e);
    // (a .deb or .rpm install, which the updater cannot replace, among others): the release page, to download it
    openDialog({
      title: t('upd.title'), width: 420, okLabel: t('upd.download'),
      body: el('p', { class: 'dlg-text' }, t('upd.failed', u.version)),
      onOk: () => releasePage(u.version),
    });
  }
}
