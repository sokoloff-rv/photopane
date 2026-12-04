/**
 * Help → Learn: a window with the sections of the guide on the left and their text on the right, and a search
 * over all of it. It floats (stays open while you work and try what it describes), like Show Metadata.
 */
import { app } from '../app';
import { t, getLang, keyLabels, isMac } from '../i18n';
import { el } from '../core/util';
import { openDialog } from './dialog';

let open: { close: () => void } | null = null;
let opening = false;
/** Draws the open window again in the language now chosen. */
let relocalize: (() => void) | null = null;

/** The language changed (Settings): the open Learn window is drawn in the new one, at the same section or search. */
export function relocalizeGuide() { relocalize?.(); }

export async function openGuide() {
  // (a second F1 while the text is still loading opens no second window)
  if (open || opening) return;
  opening = true;
  let GUIDE: typeof import('./guidetext').GUIDE;
  try { ({ GUIDE } = await import('./guidetext')); } finally { opening = false; }
  if (open) return;
  let L = getLang() === 'en' ? 1 : 0;
  const nav = el('div', { class: 'guide-nav' });
  const content = el('div', { class: 'guide-body' });
  const search = el('input', { class: 'text-input guide-search', type: 'search', placeholder: t('guide.search'), spellcheck: 'false' }) as HTMLInputElement;
  // the window's keys stay in the field (the editor's shortcuts must not fire while typing)
  search.addEventListener('keydown', e => { if (e.key !== 'Escape') e.stopPropagation(); });
  let current = (app.settings.guideSection as string) || GUIDE[0].id;

  // (keys as the system writes them: ⌘ and ⌥ on a Mac)
  const paragraphs = (text: string, cls?: string) =>
    keyLabels(text).split('\n\n').map(p => el('p', cls ? { class: cls } : {}, p));

  const item = (it: (typeof GUIDE)[number]['items'][number]) =>
    el('div', { class: 'guide-item' },
      el('div', { class: 'guide-item-head' }, el('h4', {}, it.t[L]), it.k ? el('kbd', {}, keyLabels(it.k)) : null),
      ...paragraphs(it.d[L]));

  const showSection = (id: string) => {
    current = id;
    app.settings.guideSection = id;
    const s = GUIDE.find(x => x.id === id) ?? GUIDE[0];
    nav.querySelectorAll('.guide-link').forEach(b => b.classList.toggle('on', (b as HTMLElement).dataset.id === s.id));
    content.innerHTML = '';
    content.append(el('h3', {}, s.t[L]));
    if (s.intro) content.append(...paragraphs(s.intro[L], 'guide-intro'));
    for (const it of s.items) content.append(item(it));
    if (s.id === 'start') {
      const sc = el('button', { class: 'btn sm' }, t('cmd.shortcuts'));
      sc.addEventListener('click', () => app.run('shortcuts'));
      content.append(el('div', { class: 'guide-more' }, sc));
    }
    content.scrollTop = 0;
  };

  const showSearch = (q: string) => {
    // word endings dropped, so «маска» finds «маской» and «размытие» «размытия» (Russian changes its endings)
    // (only words of letters: «ctrl+j» is looked for as it is)
    const stem = (w: string) => (!/^[a-zа-я]+$/.test(w) ? w : w.length > 5 ? w.slice(0, -2) : w.length > 4 ? w.slice(0, -1) : w);
    const words = q.toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean).map(stem);
    nav.querySelectorAll('.guide-link').forEach(b => b.classList.remove('on'));
    content.innerHTML = '';
    let found = 0;
    // (on a Mac also by the keys as shown and by the Mac's names of them: «⌘j», «cmd+j», «command j», «opt+click»,
    // «option» find what «ctrl+j», «alt+click» and «alt» find)
    const matchesIn = (text: string) => { const s2 = text.toLowerCase().replace(/ё/g, 'е'); return words.every(w => s2.includes(w)); };
    const macNames = (text: string) => ['Cmd', 'Command'].flatMap(c => ['Opt', 'Option'].map(o => text.replace(/\bCtrl\b/g, c).replace(/\bAlt\b/g, o)));
    const matches = (text: string) => matchesIn(text) || (isMac && [keyLabels(text), ...macNames(text)].some(matchesIn));
    for (const s of GUIDE) {
      // a section's introduction counts as an entry of its own (the AI one says where the models are kept)
      const intro = s.intro && matches(s.t[L] + ' ' + s.intro[L]) ? [{ t: s.t, d: s.intro }] : [];
      const hits = [...intro, ...s.items.filter(it => matches(it.t[L] + ' ' + it.d[L] + ' ' + (it.k ?? '')))];
      if (!hits.length) continue;
      found += hits.length;
      content.append(el('div', { class: 'guide-found-in' }, s.t[L]));
      for (const it of hits) content.append(item(it));
    }
    if (!found) content.append(el('p', { class: 'muted' }, t('guide.nothing')));
    content.scrollTop = 0;
  };

  const fillNav = () => nav.replaceChildren(...GUIDE.map(s => {
    const b = el('button', { class: 'guide-link', 'data-id': s.id }, s.t[L]);
    b.addEventListener('click', () => { search.value = ''; showSection(s.id); });
    return b;
  }));
  const show = () => { const q = search.value.trim(); if (q) showSearch(q); else showSection(current); };
  search.addEventListener('input', show);
  fillNav();
  showSection(current);

  const body = el('div', { class: 'guide' }, el('div', { class: 'guide-side' }, search, nav), content);
  const closed = () => { open = null; relocalize = null; app.saveSettings(); };
  const dlg = openDialog({
    title: t('guide.title'), body, width: 860, okLabel: null, cancelLabel: null,
    floating: true, posKey: 'guide', autoFocus: false,
    onOk: closed, onCancel: closed,
  });
  open = dlg;
  relocalize = () => {
    L = getLang() === 'en' ? 1 : 0;
    dlg.root.querySelector('.dlg-title')!.textContent = t('guide.title');
    search.placeholder = t('guide.search');
    fillNav();
    // (scrolled as it was, about the same place in the other language's text)
    const top = content.scrollTop;
    show();
    content.scrollTop = top;
  };
}
