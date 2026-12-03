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
import { openDialog, toast, busy, confirmDialog, sideDialogOpen } from '../ui/dialog';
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
/** an update is being offered or installed: another check (the one at start, a manual one) offers nothing more */
let offering = false;
/** `manual`: Help → Check for Updates says when there is none or the check failed; the automatic one stays quiet. */
export async function checkForUpdates(manual: boolean) {
  if (!inTauri() || checking || offering) return;
  checking = true;
  let update: Update | null = null;
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    update = await check();
  } catch (e) {
    console.warn('PhotoPane: update check', e);
    if (manual) toast(t('upd.checkFailed'), 'error', 6000);
    return;
  } finally { checking = false; }
  if (!update) { if (manual) toast(t('upd.latest', __APP_VERSION__), 'info', 4000); return; }
  if (offering) { void update.close(); return; }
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
      // what the tool has under way is finished first (a transform applied as by Enter), so that it counts as a
      // change; a question it asks on the way is answered before the update goes on
      app.tool.finish();
      if (app.tool.busy()) return false;
      // the installer closes PhotoPane: what is not saved (or is still in a correction window) would be lost
      // without a word
      if ((app.docs.some(d => d.dirty) || sideDialogOpen()) && !(await confirmDialog(t('upd.unsaved'), t('upd.install')))) return false;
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
