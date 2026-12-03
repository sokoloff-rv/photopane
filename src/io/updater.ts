/**
 * Desktop app only: updates from the GitHub releases (Tauri's updater plugin). PhotoPane looks for one a few seconds
 * after it starts (unless Help → Check for Updates at Start is turned off) and on Help → Check for Updates. An update
 * found is offered with its version; accepted, it is downloaded, checked against the signature in tauri.conf.json,
 * installed, and PhotoPane starts again. A release is seen only once it is published (latest.json of the newest
 * published release), so a draft reaches no one.
 */
import { app } from '../app';
import { t } from '../i18n';
import { el } from '../core/util';
import { openDialog, toast, busy, confirmDialog, sideDialogOpen, dialogOpen } from '../ui/dialog';
import { checkbox } from '../ui/controls';
import { inTauri } from './desktop';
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
/** Help → Check for Updates while the check at start is running: its answer is said */
let askedMeanwhile = false;
/** an update is being offered or installed: another check (the one at start, a manual one) offers nothing more */
let offering = false;
/** `manual`: Help → Check for Updates says when there is none or the check failed; the automatic one stays quiet. */
export async function checkForUpdates(manual: boolean) {
  if (!inTauri() || offering) return;
  if (checking) { if (manual) askedMeanwhile = true; return; }
  checking = true;
  let update: Update | null = null, failed = false;
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    update = await check();
  } catch (e) {
    console.warn('PhotoPane: update check', e);
    failed = true;
  } finally { checking = false; }
  const said = manual || askedMeanwhile;
  askedMeanwhile = false;
  if (failed) { if (said) toast(t('upd.checkFailed'), 'error', 6000); return; }
  if (!update) { if (said) toast(t('upd.latest', __APP_VERSION__), 'info', 4000); return; }
  // the offer at start waits while a window or a busy screen is up: under it, unseen, a key could accept it
  if (!said) await new Promise<void>(res => { const tick = () => (dialogOpen() || sideDialogOpen() ? setTimeout(tick, 1000) : res()); tick(); });
  if (offering) { void update.close().catch(() => {}); return; }
  offer(update);
}

function releasePage(version: string) {
  void import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_release_page', { version }))
    .catch(e => toast(String(e), 'error'));
}

function offer(u: Update) {
  offering = true;
  // (Later: the update's resource in the app is let go, and the next check may offer it again)
  const done = () => { offering = false; void u.close().catch(() => {}); };
  const news = el('button', { type: 'button', class: 'about-link' }, t('upd.whatsNew'));
  news.addEventListener('click', () => releasePage(u.version));
  const body = el('div', { class: 'form' },
    el('p', { class: 'dlg-text' }, t('upd.text', u.version, u.currentVersion)),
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
