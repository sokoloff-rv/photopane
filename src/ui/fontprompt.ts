import { app } from '../app';
import { Doc } from '../core/document';
import { el } from '../core/util';
import { t } from '../i18n';
import { openDialog, confirmDialog, toast } from './dialog';
import { localFontsPermission, registerNeeded, inDesktopApp } from '../core/fonts';
import { clearFontCaches, renderTextLayer } from '../core/text';
import { isGoogleFamily, ensureGoogleFont, googleConsent, googleConsentPending } from '../core/gfonts';
import { allowGoogleDownload } from './fontconsent';

/** Of these Google families, the ones that could be made usable: from the cache, or (`net`) downloaded. */
const loadGoogle = async (families: string[], net: boolean) =>
  (await Promise.all(families.map(f => ensureGoogleFont(f, net).then(ok => (ok ? f : null))))).filter(Boolean) as string[];

/**
 * The Google Fonts families of an opened document that are not downloaded yet: downloaded only if the user agrees.
 * Asked for each document, by its name (without the consent to downloading from Google, the question is the one
 * about that consent, and "Allow" is kept). Returns the families made usable (`ok`), and `declined` when the user
 * chose not to download the others (or took the consent back while they were on their way).
 */
async function downloadDocFonts(d: Doc, families: string[]): Promise<{ ok: string[]; declined?: boolean }> {
  const names = families.join(', ');
  const lead = t('gf.doc.lead', names, d.fileName ?? d.name);
  // the question about downloading from Google already up (another document's, a font picked) is answered for what
  // it names, not for this document: this one is asked about once that answer is given
  for (let q = googleConsentPending(); q && googleConsent() !== 'yes'; q = googleConsentPending()) await q.then(() => {}, () => {});
  const agreed = googleConsent() === 'yes'
    ? await confirmDialog(`${lead} ${t('gf.doc.ask')}`, t('gf.downloadAllOk'))
    : await allowGoogleDownload(lead);
  if (!agreed) return { ok: [], declined: true };
  const ok = await loadGoogle(families, true);
  const failed = families.filter(f => !ok.includes(f));
  if (!failed.length) return { ok };
  // (the consent taken back while the fonts were on their way: that is the reason then, not the network)
  if (googleConsent() !== 'yes') return { ok, declined: true };
  toast(t('gf.doc.failed', failed.join(', ')), 'error', 6000);
  return { ok };
}

/** After opening a PSD: make fonts the browser cannot see usable (asks for access to local fonts once). */
export async function ensureDocFonts(d: Doc) {
  // Google Fonts families downloaded before come from the cache without asking anything (and with no request to
  // the network); the others are downloaded only if the user agrees
  const google = [...new Set(d.missingFonts.filter(n => isGoogleFamily(n.family)).map(n => n.family))];
  /** Google families the user has just chosen not to download */
  let asked: string[] = [];
  if (google.length) {
    const ok = await loadGoogle(google, false);
    const rest = google.filter(f => !ok.includes(f));
    if (rest.length) {
      const got = await downloadDocFonts(d, rest);
      ok.push(...got.ok);
      const left = rest.filter(f => !got.ok.includes(f));
      if (got.declined) asked = left;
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
  // computer's fonts already given, it was looked for there above, without a question)
  const closed = perm === 'unsupported' || perm === 'denied';
  const names = needs.filter(n => !asked.includes(n.family)).map(n => n.psName).join(', ');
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
