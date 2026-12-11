/**
 * Downloading fonts from Google needs the user's consent (core/gfonts.ts keeps it and refuses every request without
 * it). Until it is given, the question is put before each download: "Allow" gives it, and it is kept (the switch in
 * Settings then shows it on, and nothing asks again); "Don't Allow", Esc or × keep nothing, and nothing is downloaded
 * that time. The switch turned off takes the consent back: the question is put again.
 */
import { el } from '../core/util';
import { t } from '../i18n';
import { openDialog } from './dialog';
import { googleDownloadAllowed } from '../core/gfonts';

/** The question: true to allow downloading, false not this time ("Don't Allow", Esc, ×). */
function askConsent(lead?: string): Promise<boolean> {
  return new Promise(res => {
    const body = el('div', {},
      lead ? el('p', { class: 'dlg-text' }, lead) : null,
      el('p', { class: 'dlg-text' }, t('gf.consent.text')));
    const dlg = openDialog({
      title: t('gf.consent.title'), body, okLabel: t('gf.consent.yes'), cancelLabel: t('gf.consent.no'), width: 440,
      onOk: () => res(true), onCancel: () => res(false),
    });
    dlg.root.classList.add('font-consent');
  });
}

/**
 * May a font the user asked for be downloaded from Google now? With the consent given, yes at once; else the question
 * is put (`lead`: what is about to be downloaded, said before it), and "Allow" is kept.
 */
export function allowGoogleDownload(lead?: string): Promise<boolean> {
  return googleDownloadAllowed(() => askConsent(lead));
}
