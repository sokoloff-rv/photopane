import { el } from '../../core/util';
import { t } from '../../i18n';
import { icon } from '../icons';

export class Panel {
  el: HTMLElement;
  body: HTMLElement;
  head: HTMLElement;
  private titleEl: HTMLElement;

  constructor(public titleKey: string, public cls: string) {
    this.titleEl = el('span', { class: 'panel-title' });
    const chevron = el('span', { class: 'panel-chev' }, icon('chevronDown', 14));
    this.head = el('div', { class: 'panel-head' }, chevron, this.titleEl, el('div', { class: 'panel-head-extra' }));
    this.body = el('div', { class: 'panel-body' });
    this.el = el('div', { class: 'panel ' + cls }, this.head, this.body);
    const key = 'pp.panel.' + cls;
    if (localStorage.getItem(key) === 'collapsed') this.el.classList.add('collapsed');
    this.head.addEventListener('click', e => {
      if ((e.target as HTMLElement).closest('.panel-head-extra')) return;
      this.el.classList.toggle('collapsed');
      try { localStorage.setItem(key, this.el.classList.contains('collapsed') ? 'collapsed' : ''); } catch {}
    });
  }

  get extra() { return this.head.querySelector('.panel-head-extra') as HTMLElement; }

  renderTitle() { this.titleEl.textContent = t(this.titleKey); }
}

/** View → Reset layout: default column width, panel heights, all panels expanded. */
export function resetPanelLayout() {
  try {
    for (const k of Object.keys(localStorage)) if (k === 'pp.panelsW' || k.startsWith('pp.panelH.') || k.startsWith('pp.panel.')) localStorage.removeItem(k);
  } catch { /* nothing kept */ }
  document.documentElement.style.removeProperty('--panels-w');
  document.querySelectorAll<HTMLElement>('.panels .panel').forEach(p => { p.style.height = ''; p.classList.remove('collapsed'); });
}

/** Splitters: right column width and heights of the stacked panels. */
export function installPanelResizers(column: HTMLElement, panels: Panel[]) {
  const root = document.documentElement;
  const savedW = parseInt(localStorage.getItem('pp.panelsW') || '');
  if (savedW) root.style.setProperty('--panels-w', savedW + 'px');
  const vs = document.createElement('div');
  vs.className = 'panels-splitter';
  column.prepend(vs);
  vs.addEventListener('pointerdown', e => {
    e.preventDefault();
    vs.setPointerCapture(e.pointerId);
    vs.classList.add('drag');
    const startX = e.clientX, startW = column.getBoundingClientRect().width;
    const move = (ev: PointerEvent) => {
      const w = Math.max(220, Math.min(620, startW - (ev.clientX - startX)));
      root.style.setProperty('--panels-w', w + 'px');
    };
    const up = () => {
      vs.classList.remove('drag');
      vs.removeEventListener('pointermove', move); vs.removeEventListener('pointerup', up);
      try { localStorage.setItem('pp.panelsW', String(Math.round(column.getBoundingClientRect().width))); } catch {}
    };
    vs.addEventListener('pointermove', move); vs.addEventListener('pointerup', up);
  });
  // horizontal splitters below every panel except the last one
  panels.slice(0, -1).forEach(p => {
    const key = 'pp.panelH.' + p.cls;
    const saved = parseInt(localStorage.getItem(key) || '');
    if (saved) p.el.style.height = saved + 'px';
    const hs = document.createElement('div');
    hs.className = 'panel-resizer';
    p.el.after(hs);
    hs.addEventListener('pointerdown', e => {
      if (p.el.classList.contains('collapsed')) return;
      e.preventDefault();
      hs.setPointerCapture(e.pointerId);
      hs.classList.add('drag');
      const startY = e.clientY, startH = p.el.getBoundingClientRect().height;
      // while the splitter moves, the panels above the last one stay at the height they are shown at (one shrunk to fit
      // a short window too), so that only this one and the last one change; let go, the others get back the height
      // they had, and follow the window again (all read before any is set: each one set would share out the shortage
      // anew)
      const held = panels.slice(0, -1).filter(o => !o.el.classList.contains('collapsed'))
        .map(o => ({ n: o.el, h: o.el.getBoundingClientRect().height, was: o.el.style.height }));
      for (const x of held) x.n.style.height = x.h + 'px';
      // down to the panel's minimum (styles.css); up to what the last panel can give above its own minimum and what is
      // left under it, so that the panels between keep their height
      const minOf = (n: HTMLElement) => parseFloat(getComputedStyle(n).minHeight) || 0;
      const last = panels[panels.length - 1].el, lr = last.getBoundingClientRect();
      const room = Math.max(0, column.getBoundingClientRect().bottom - lr.bottom) + (last.classList.contains('collapsed') ? 0 : Math.max(0, lr.height - minOf(last)));
      const minH = Math.min(minOf(p.el), startH), maxH = Math.max(minH, Math.min(700, startH + room));
      let h = startH;
      const move = (ev: PointerEvent) => { h = Math.max(minH, Math.min(maxH, startH + ev.clientY - startY)); p.el.style.height = h + 'px'; };
      const up = () => {
        hs.classList.remove('drag');
        hs.removeEventListener('pointermove', move); hs.removeEventListener('pointerup', up);
        // let go without a move: this one too as it was, and nothing kept. Moved: this one keeps its new height (on a
        // short window the panels then share out its shortage anew, so it can end a little shorter than let go at)
        const moved = Math.abs(h - startH) > 0.5;
        for (const x of held) if (x.n !== p.el || !moved) x.n.style.height = x.was;
        if (moved) try { localStorage.setItem(key, String(Math.round(h))); } catch {}
      };
      hs.addEventListener('pointermove', move); hs.addEventListener('pointerup', up);
    });
  });
}
