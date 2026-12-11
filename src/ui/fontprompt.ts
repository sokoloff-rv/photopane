import { app } from '../app';
import { Doc } from '../core/document';
import { el } from '../core/util';
import { t } from '../i18n';
import { openDialog, confirmDialog, toast } from './dialog';
import { localFontsPermission, registerNeeded, inDesktopApp } from '../core/fonts';
import { clearFontCaches, renderTextLayer } from '../core/text';
import { isGoogleFamily, ensureGoogleFont, googleConsent, googleConsentPending } from '../core/gfonts';
import { allowGoogleDownload, downloadsOffToast } from './fontconsent';

/** Of these Google families, the ones that could be made usable: from the cache, or (`net`) downloaded. */
const loadGoogle = async (families: string[], net: boolean) =>
  (await Promise.all(families.map(f => ensureGoogleFont(f, net).then(ok => (ok ? f : null))))).filter(Boolean) as string[];

/**
 * The Google Fonts families of an opened document that are not downloaded yet: downloaded only if the user agrees.
 * Asked for each document, by its name (the first time ever, the question is the one about downloading from Google
 * at all, and its answer is kept); with downloading turned off, a message says why the fonts are not there. Returns
 * the families made usable (`ok`), and what the user was told of the others: 'declined' when the user chose not to
 * download them, 'off' when the message said that downloading is off.
 */
async function downloadDocFonts(d: Doc, families: string[]): Promise<{ ok: string[]; said?: 'declined' | 'off' }> {
  const names = families.join(', ');
  const lead = t('gf.doc.lead', names, d.fileName ?? d.name);
  // the question about downloading from Google already up (another document's, a font picked) is answered for what
  // it names, not for this document: this one is asked about once that answer is given
  for (let q = googleConsentPending(); q && googleConsent() === 'ask'; q = googleConsentPending()) await q.then(() => {}, () => {});
  if (googleConsent() === 'no') { downloadsOffToast(t('gf.off.doc', names)); return { ok: [], said: 'off' }; }
  const agreed = googleConsent() === 'yes'
    ? await confirmDialog(`${lead} ${t('gf.doc.ask')}`, t('gf.downloadAllOk'))
    : await allowGoogleDownload(lead);
  if (!agreed) return { ok: [], said: 'declined' };
  const ok = await loadGoogle(families, true);
  const failed = families.filter(f => !ok.includes(f));
  if (!failed.length) return { ok };
  // (downloading turned off while the fonts were on their way: that is the reason then, not the network)
  if (googleConsent() !== 'yes') { downloadsOffToast(t('gf.off.doc', failed.join(', '))); return { ok, said: 'off' }; }
  toast(t('gf.doc.failed', failed.join(', ')), 'error', 6000);
  return { ok };
}

/** After opening a PSD: make fonts the browser cannot see usable (asks for access to local fonts once). */
export async function ensureDocFonts(d: Doc) {
  // Google Fonts families downloaded before come from the cache without asking anything (and with no request to
  // the network); the others are downloaded only if the user agrees
  const google = [...new Set(d.missingFonts.filter(n => isGoogleFamily(n.family)).map(n => n.family))];
  /**
   * Google families the user has just been told of: `asked`, chose not to download them; `told`, a message has said
   * that they are not downloaded because downloading is off
   */
  let asked: string[] = [], told: string[] = [];
  if (google.length) {
    const ok = await loadGoogle(google, false);
    const rest = google.filter(f => !ok.includes(f));
    if (rest.length) {
      const got = await downloadDocFonts(d, rest);
      ok.push(...got.ok);
      const left = rest.filter(f => !got.ok.includes(f));
      if (got.said === 'declined') asked = left; else if (got.said === 'off') told = left;
    }
    d.missingFonts = d.missingFonts.filter(n => !ok.includes(n.family));
    clearFontCaches();
    for (const l of d.layers) if (l.kind === 'text' && l.text && !l.text.psdPixels) renderTextLayer(l);
    app.update('canvas', 'options', 'overlay');
  }
  const needs = d.missingFonts;
  if (!needs.length) return;
  const perm = await localFontsPermission();
  const run = async () => {
    const found = await registerNeeded(needs);
    clearFontCaches();
    for (const l of d.layers) if (l.kind === 'text' && l.text && !l.text.psdPixels) renderTextLayer(l);
    d.missingFonts = needs.filter(n => !found.includes(n.psName));
    app.update('canvas', 'options', 'overlay');
    if (d.missingFonts.length) toast(t('fonts.notInstalled', d.missingFonts.map(n => n.psName).join(', ')), 'error', 6000);
    else if (found.length && perm !== 'granted') toast(t('fonts.loaded'));
  };
  if (perm === 'granted') { await run(); return; }
  // a font the user has just chosen not to download is not asked about a second time (with the access to the
  // computer's fonts already given, it was looked for there above, without a question); where the computer's fonts
  // cannot be looked into at all, a second message about the fonts the "downloading is off" one has just named
  // would say nothing new either (where they can be, the question about that access is still put for them: someone
  // who keeps downloading off may have the font installed)
  const closed = perm === 'unsupported' || perm === 'denied';
  const names = needs.filter(n => !asked.includes(n.family) && !(closed && told.includes(n.family))).map(n => n.psName).join(', ');
  if (!names) return;
  // (the desktop app's texts speak of no browser: its web view on macOS and Linux shows every installed font by name,
  // so one it does not show is not found on the computer; in the Windows app only PhotoPane asks, see
  // localFontsPermission)
  const desktop = inDesktopApp();
  if (closed) { toast(t(desktop ? 'fonts.unavailableApp' : 'fonts.unavailable', names), 'info', 6000); return; }
  openDialog({
    title: t('fonts.title'),
    body: el('div', {}, el('p', { class: 'dlg-text' }, t(desktop ? 'fonts.textApp' : 'fonts.text')), el('p', { class: 'dlg-text mono' }, names)),
    okLabel: t('fonts.allow'), cancelLabel: t('fonts.later'), width: 440,
    onOk: () => { run(); },
  });
}
