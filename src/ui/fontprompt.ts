import { app } from '../app';
import { Doc } from '../core/document';
import { el } from '../core/util';
import { t } from '../i18n';
import { openDialog, toast } from './dialog';
import { localFontsPermission, registerNeeded, inDesktopApp } from '../core/fonts';
import { clearFontCaches, renderTextLayer } from '../core/text';
import { isGoogleFamily, ensureGoogleFont } from '../core/gfonts';

/** After opening a PSD: make fonts the browser cannot see usable (asks for access to local fonts once). */
export async function ensureDocFonts(d: Doc) {
  // Google Fonts families come from Google (or the cache) without asking anything
  const google = [...new Set(d.missingFonts.filter(n => isGoogleFamily(n.family)).map(n => n.family))];
  if (google.length) {
    const ok = (await Promise.all(google.map(f => ensureGoogleFont(f).then(r => (r ? f : null))))).filter(Boolean) as string[];
    d.missingFonts = d.missingFonts.filter(n => !ok.includes(n.family));
    clearFontCaches();
    for (const l of d.layers) if (l.kind === 'text' && l.text && !l.text.psdPixels) renderTextLayer(l);
    app.update('canvas', 'options', 'overlay');
  }
  const needs = d.missingFonts;
  if (!needs.length) return;
  const names = needs.map(n => n.psName).join(', ');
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
  // (the desktop app's texts speak of no browser: its web view on macOS and Linux shows every installed font by name,
  // so one it does not show is not found on the computer; in the Windows app only PhotoPane asks, see
  // localFontsPermission)
  const desktop = inDesktopApp();
  if (perm === 'unsupported' || perm === 'denied') { toast(t(desktop ? 'fonts.unavailableApp' : 'fonts.unavailable', names), 'info', 6000); return; }
  openDialog({
    title: t('fonts.title'),
    body: el('div', {}, el('p', { class: 'dlg-text' }, t(desktop ? 'fonts.textApp' : 'fonts.text')), el('p', { class: 'dlg-text mono' }, names)),
    okLabel: t('fonts.allow'), cancelLabel: t('fonts.later'), width: 440,
    onOk: () => { run(); },
  });
}
