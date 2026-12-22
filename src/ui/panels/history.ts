import { app } from '../../app';
import { el } from '../../core/util';
import { t } from '../../i18n';
import { Panel } from './panel';
import { iconButton } from '../controls';
import { waitsForPress } from '../viewport';
import type { Doc } from '../../core/document';

export class HistoryPanel extends Panel {
  private list: HTMLElement;
  private count: HTMLElement;
  private undoBtn: HTMLButtonElement;
  private redoBtn: HTMLButtonElement;

  constructor() {
    super('panel.history', 'hist');
    this.list = el('div', { class: 'hist-list' });
    this.body.append(this.list);
    this.count = el('span', { class: 'panel-badge' });
    // a mouse click leaves no focus on the button (Chrome and the Windows app focus a clicked button): Enter
    // afterwards pressed it again; reached with the keyboard, it keeps the focus
    const button = (id: string) => {
      const b = iconButton(id, '', e => { app.run(id); if (e.detail) b.blur(); });
      return b;
    };
    this.undoBtn = button('undo');
    this.redoBtn = button('redo');
    this.extra.append(this.count, this.undoBtn, this.redoBtn);
  }

  /** The picture whose steps are shown. */
  private shown: Doc | null = null;
  private redraw = () => app.update('history');

  render() {
    // (a row pressed stays till it is let go, as in the Layers panel: a size typed in the options makes a step then)
    if (this.shown === app.doc && waitsForPress([this.list], this.redraw, 1000)) return;
    this.shown = app.doc;
    this.renderTitle();
    // the tooltips in the language chosen now (the app's tooltip keeps a title as data-tip and the button's name)
    for (const [b, key] of [[this.undoBtn, 'cmd.undo'], [this.redoBtn, 'cmd.redo']] as const) {
      b.dataset.tip = t(key);
      b.setAttribute('aria-label', t(key));
    }
    this.list.innerHTML = '';
    const d = app.doc;
    if (!d) { this.count.textContent = ''; return; }
    const h = d.history;
    this.count.textContent = `${h.index + 1}/${h.entries.length}`;
    h.entries.forEach((e, i) => {
      const row = el('div', { class: 'hist-row' + (i === h.index ? ' on' : '') + (i > h.index ? ' future' : '') },
        el('span', { class: 'hist-dot' }), el('span', {}, t(e.label)));
      // (its place now: the step made by the press moves them all in a full History, and ends what was undone)
      row.addEventListener('click', () => app.historyGo(() => h.goto(h.entries.indexOf(e))));
      this.list.append(row);
    });
    const on = this.list.querySelector('.on') as HTMLElement | null;
    on?.scrollIntoView({ block: 'nearest' });
  }
}
