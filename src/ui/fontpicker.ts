/**
 * Font menu of the text tool: Google Fonts with Cyrillic first (downloaded when picked, no installation), the fonts
 * of this computer on a second tab. Names are shown in their own font. Opening the menu asks the network for
 * nothing: the name of a Google family not loaded yet is a picture of it kept in the app (the outline of the
 * letters, data/gfontpreviews.ts), and a family is downloaded only when it is picked or with "Download all", after
 * the user's consent to downloading from Google (fontconsent.ts).
 */
import { app } from '../app';
import { el } from '../core/util';
import { t } from '../i18n';
import { icon } from './icons';
import { showPopup, closeContextMenu } from './contextmenu';
import { toast, confirmDialog, busy } from './dialog';
import {
  GOOGLE_FONTS, GFamily, NamePreview, googleNamePreviews, ensureGoogleFont, isGoogleLoaded, googleNotCached,
  downloadGoogleFonts, googleConsent,
} from '../core/gfonts';
import { allowGoogleDownload } from './fontconsent';
import { retryStandIns } from '../core/text';

export interface SystemFonts {
  list: () => string[];
  /** All installed fonts can still be listed (asks the browser for access). */
  canLoadMore: () => boolean;
  loadMore: () => Promise<boolean>;
  /** Make a picked installed family usable. */
  register: (family: string) => Promise<void>;
}

type Tab = 'google' | 'system';
const CATS: GFamily['cat'][] = ['s', 'r', 'd', 'h', 'm'];
let lastCat: GFamily['cat'] | '' = '';
/** Families picked so far: one still downloading is not put on the text once another has been picked after it. */
let picks = 0;

/** The drawn names, once their data has arrived (the first time the menu opens). */
let drawn: Map<string, NamePreview> | null = null;
/** How far the picture of a name reaches above and below the baseline, in em (styles.css sets it on the baseline of the row's text). */
const ABOVE = 1.1, BELOW = 0.4;
const SVG = 'http://www.w3.org/2000/svg';

/**
 * The name of a row as a picture of it in its family, in the colour and the size of the row's text. The name itself
 * stays in the row as text, out of sight: for screen readers and for whatever reads the row; pointed at, the picture
 * says it too (some families draw their letters as bars or patterns).
 */
function drawName(label: HTMLElement, family: string, p: NamePreview) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 ${Math.round(-ABOVE * p.em)} ${p.width} ${Math.round((ABOVE + BELOW) * p.em)}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.style.width = p.width / p.em + 'em';
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', p.path);
  svg.append(path);
  label.classList.add('drawn');
  label.title = family;
  // (beside the text, which stays where it is: WebKit forgets a press on it once it is moved, and no click comes)
  label.append(svg);
}

/**
 * `onPick` is called as a family is clicked, and says what it is for then; the function it returns puts the family
 * there once it is ready (it may have had to be downloaded first) and says whether it did (false: what it was for is
 * gone or no longer chosen).
 */
export function fontPicker(current: string, sys: SystemFonts, onPick: () => (family: string) => boolean): HTMLElement {
  const name = el('span', { class: 'font-pick-name', style: { fontFamily: `"${current}", sans-serif` } }, current);
  const btn = el('button', { class: 'font-pick', title: t('opt.font') }, name, icon('chevronDown', 14));
  btn.addEventListener('mousedown', e => e.preventDefault());   // keep the text selection of the editor
  btn.addEventListener('click', () => open());
  // the fonts on their way, and the name the button shows when none is (put back when the last is done: with two at
  // once, the second took the first one's "Loading…" for the name, and kept showing it after both failed)
  let loading = 0;
  let shown = current;

  function open() {
    let tab: Tab = 'google';
    const panel = el('div', { class: 'menu-drop ctx-menu font-pop' });
    const tabs = el('div', { class: 'seg font-tabs' });
    const search = el('input', { class: 'text-input font-q', type: 'text', placeholder: t('gf.search') }) as HTMLInputElement;
    const cat = el('select', { class: 'select font-cat' }) as HTMLSelectElement;
    cat.append(el('option', { value: '' }, t('gf.all')), ...CATS.map(c => el('option', { value: c }, t('gf.cat.' + c))));
    cat.value = lastCat;
    const list = el('div', { class: 'font-list' });
    const foot = el('div', { class: 'font-foot' });
    panel.append(tabs, el('div', { class: 'font-search' }, search, cat), list, foot);
    // the menu keeps its keys while it is open: a click beside its fields leaves them where they are, in the search
    // mostly, and none goes to the text being edited
    panel.addEventListener('mousedown', e => { if (!(e.target as Element).closest('input, select')) e.preventDefault(); });
    panel.addEventListener('keydown', e => e.stopPropagation());

    const tabBtn = (v: Tab, label: string) => {
      const b = el('button', { class: 'seg-btn' }, label);
      // (clicked: a name can be typed at once)
      b.addEventListener('click', e => { tab = v; render(); if (e.detail) search.focus(); });
      return b;
    };
    tabs.append(tabBtn('google', t('gf.google')), tabBtn('system', t('gf.system')));

    /** The picker's own button says the font is on its way (the menu is closed by then, or about to be). */
    const fetching = async (fam: string) => {
      btn.classList.add('loading');
      loading++;
      name.textContent = t('gf.loading');
      try { return await ensureGoogleFont(fam, true); }
      finally { if (!--loading) { btn.classList.remove('loading'); name.textContent = shown; } }
    };

    const pick = async (fam: string, row: HTMLElement, google: boolean) => {
      if (row.classList.contains('loading')) return;
      const my = ++picks;
      const apply = onPick();
      row.classList.add('loading');
      const st = row.querySelector('.font-row-state') as HTMLElement;
      const state = [...st.childNodes];
      st.textContent = t('gf.loading');
      // a Google family: from the cache with no request (looked into anew: another tab of the app may have
      // downloaded it meanwhile); one not downloaded yet, after the user's consent
      let ok = google ? await ensureGoogleFont(fam, false, true) : (await sys.register(fam), true);
      /** The question was put (its window took the keyboard, the menu is closed). */
      let asked = false;
      if (!ok) {
        if (googleConsent() !== 'yes') {
          asked = true;
          // (the question is a window: the menu goes first, so that its keys are the window's)
          row.classList.remove('loading');
          st.replaceChildren(...state);
          closeContextMenu();
          // (declined: the keyboard goes back to the text being edited, if any, as from the menu closed with nothing
          // picked; the menu gave it back already, but the question's window had it then)
          if (!(await allowGoogleDownload(t('gf.consent.pick', fam)))) { app.tool.keyboardBack(); return; }
        }
        ok = await fetching(fam);
      }
      row.classList.remove('loading');
      if (!ok) {
        st.replaceChildren(...state);
        // (the consent taken back while the font was on its way, in Settings or in another tab of the app: that is
        // the reason then, not the network, and the user knows it)
        if (!google || googleConsent() === 'yes') toast(t('gf.failed', fam), 'error', 5000);
        // (allowed, and not to be had: the keyboard goes back to the text too)
        if (asked) app.tool.keyboardBack();
        return;
      }
      // (picked again meanwhile: the later choice stands, this family is only kept downloaded; the menu, open for it
      // perhaps, stays)
      if (my !== picks) return;
      closeContextMenu();
      if (!apply(fam)) return;
      shown = fam;
      if (!loading) name.textContent = fam;
      name.style.fontFamily = `"${fam}", sans-serif`;
    };

    let footSeq = 0;
    const downloadAll = async (families: string[]) => {
      // (the question closes the menu: declined, or the download not confirmed, the keyboard goes back to the text
      // being edited, if any)
      const asking = googleConsent() !== 'yes';
      if (asking) closeContextMenu();
      if (!(await allowGoogleDownload()) || !(await confirmDialog(t('gf.downloadAllAsk', families.length), t('gf.downloadAllOk')))) {
        if (asking) app.tool.keyboardBack();
        return;
      }
      let stop = false;
      const ui = busy(t('gf.downloadingAll', 0, families.length), () => { stop = true; });
      try {
        const r = await downloadGoogleFonts(families, (done, total) => ui.set(t('gf.downloadingAll', done, total), done / total), () => stop);
        const mb = (r.bytes / 1048576).toFixed(0);
        // layers drawn with a stand-in for a font that is downloaded now are drawn in the font
        retryStandIns();
        // (stopped by the consent taken back meanwhile: nothing to say, the rest stays to be downloaded)
        if (googleConsent() === 'yes') {
          if (r.failed.length) toast(t('gf.downloadAllFailed', families.length - r.failed.length, r.failed.length), 'error', 6000);
          else if (!stop) toast(t('gf.downloadAllDone', families.length, mb), 'info', 4000);
        }
      } finally { ui.close(); }
      render();
    };

    const render = () => {
      [...tabs.children].forEach((b, i) => b.classList.toggle('on', (i === 0) === (tab === 'google')));
      cat.style.display = tab === 'google' ? '' : 'none';
      list.innerHTML = '';
      foot.innerHTML = '';
      const q = search.value.trim().toLowerCase();
      if (tab === 'google') {
        lastCat = cat.value as GFamily['cat'] | '';
        const items = GOOGLE_FONTS.filter(g => (!q || g.family.toLowerCase().includes(q)) && (!lastCat || g.cat === lastCat));
        const rows = new Map<string, HTMLElement>();
        for (const g of items) {
          // (a family loaded in this session is shown in the font itself, the others as pictures of their names)
          const loaded = isGoogleLoaded(g.family);
          const label = el('span', { class: 'font-row-name', style: loaded ? { fontFamily: `"${g.family}", sans-serif` } : {} }, el('span', { class: 'font-row-text' }, g.family));
          const preview = loaded ? undefined : drawn?.get(g.family);
          if (preview) drawName(label, g.family, preview);
          const row = el('div', { class: 'font-row' + (g.family === current ? ' on' : '') }, label,
            el('span', { class: 'font-row-state' }, g.family === current ? icon('check', 13) : ''));
          row.dataset.family = g.family;
          row.addEventListener('click', () => pick(g.family, row, true));
          list.append(row);
          rows.set(g.family, row);
        }
        const seq = ++footSeq;
        // the pictures of the names arrive a moment after the menu first opens: put into the rows there are (with new
        // rows in their place, a click on one, pressed before and let go after, was lost)
        if (!drawn) void googleNamePreviews().then(map => {
          drawn = map;
          if (seq !== footSeq) return;
          for (const [fam, row] of rows) {
            const preview = isGoogleLoaded(fam) ? undefined : map.get(fam);
            if (preview) drawName(row.querySelector<HTMLElement>('.font-row-name')!, fam, preview);
          }
        }, () => { /* the names stay plain text */ });
        if (!items.length) list.append(el('div', { class: 'font-empty' }, t('gf.empty')));
        else {
          // what is not downloaded yet is marked in its row, and can be downloaded in one go (all, or the found /
          // the chosen category) for offline work: no button once all of them are downloaded
          void googleNotCached(items.map(g => g.family)).then(missing => {
            if (seq !== footSeq) return;
            for (const fam of missing) {
              const st = rows.get(fam)!.querySelector('.font-row-state') as HTMLElement;
              if (fam !== current) st.replaceChildren(icon('cloudDown', 13));
              st.title = t('gf.download');
            }
            if (!missing.length) return;
            const all = el('button', { class: 'btn sm' }, t('gf.downloadAll', missing.length));
            all.addEventListener('click', () => void downloadAll(missing));
            foot.append(all);
          });
        }
      } else {
        const items = sys.list().filter(f => !q || f.toLowerCase().includes(q));
        for (const f of items) {
          const row = el('div', { class: 'font-row' + (f === current ? ' on' : '') },
            el('span', { class: 'font-row-name', style: { fontFamily: `"${f}", sans-serif` } }, f),
            el('span', { class: 'font-row-state' }, f === current ? icon('check', 13) : ''));
          row.addEventListener('click', () => pick(f, row, false));
          list.append(row);
        }
        if (!items.length) list.append(el('div', { class: 'font-empty' }, t('gf.empty')));
        if (sys.canLoadMore()) {
          const more = el('button', { class: 'btn sm' }, t('gf.moreSystem'));
          more.addEventListener('click', async () => { if (await sys.loadMore()) render(); });
          foot.append(more);
        }
      }
      list.scrollTop = 0;
    };
    search.addEventListener('input', () => render());
    cat.addEventListener('change', () => render());
    render();
    const r = btn.getBoundingClientRect();
    showPopup(panel, r.left, r.bottom + 4, btn);
    setTimeout(() => search.focus(), 0);
  }
  return btn;
}
