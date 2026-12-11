/**
 * Downloading fonts from Google needs the user's consent (core/gfonts.ts keeps the answer and refuses every request
 * without it). The question is put once, before the first download; after a refusal nothing asks again: what would
 * have downloaded says shortly why it did not, with a button that opens Settings, where the answer can be changed.
 */
import { el } from '../core/util';
import { t } from '../i18n';
import { openDialog, toast } from './dialog';
import { googleConsent, googleDownloadAllowed } from '../core/gfonts';
import { settingsDialog } from './settings';

/** The question: true to download, false not to, null when the window was closed without an answer. */
function askConsent(lead?: string): Promise<boolean | null> {
  return new Promise(res => {
    const body = el('div', {},
      lead ? el('p', { class: 'dlg-text' }, lead) : null,
      el('p', { class: 'dlg-text' }, t('gf.consent.text')),
      el('p', { class: 'dlg-text muted sm' }, t('gf.consent.note')));
    const dlg = openDialog({
      title: t('gf.consent.title'), body, okLabel: t('gf.consent.yes'), cancelLabel: t('gf.consent.no'), width: 440,
      onOk: () => res(true), onCancel: dismissed => res(dismissed ? null : false),
    });
    dlg.root.classList.add('font-consent');
  });
}

/** Settings opened at the switch for downloading fonts. */
export const openFontSettings = () => settingsDialog({ show: 'fonts' });

const OFF_MS = 7000;
let offShown = 0;
/** Said in place of a download after a refusal (not again while the message is still up). */
export function downloadsOffToast(text = t('gf.off.toast')) {
  if (Date.now() - offShown < OFF_MS) return;
  offShown = Date.now();
  toast(text, 'info', OFF_MS, { label: t('prefs.title'), run: () => { offShown = 0; openFontSettings(); } });
}

/**
 * May a font the user asked for be downloaded from Google now? With the consent given before, yes at once; not
 * answered yet, the question is put (`lead`: what is about to be downloaded, said before it) and the answer kept;
 * after a refusal, no, and a message says why and where to change it.
 */
export async function allowGoogleDownload(lead?: string): Promise<boolean> {
  if (googleConsent() === 'no') { downloadsOffToast(); return false; }
  return googleDownloadAllowed(() => askConsent(lead));
}
