import { app } from '../app';
import { el } from '../core/util';
import { t } from '../i18n';
import { evalNumber } from './numexpr';
import { profileLabel } from '../core/colormgmt';

export class StatusBar {
  private zoom: HTMLInputElement;
  private size: HTMLElement;
  private profile: HTMLElement;
  private cursor: HTMLElement;
  private hint: HTMLElement;

  constructor(public root: HTMLElement) {
    this.zoom = document.createElement('input');
    this.zoom.className = 'zoom-input';
    this.zoom.addEventListener('change', () => {
      const v = evalNumber(this.zoom.value);
      if (v !== null && app.doc) app.viewport.setDeviceZoom(v / 100);
      this.render();
    });
    this.zoom.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') this.zoom.blur(); });
    this.size = el('span', { class: 'st-item' });
    this.profile = el('span', { class: 'st-item st-profile muted' });
    this.cursor = el('span', { class: 'st-item mono' });
    this.hint = el('span', { class: 'st-hint' });
    root.append(this.zoom, this.size, this.profile, this.cursor, this.hint);
  }

  render() {
    const d = app.doc;
    this.zoom.style.visibility = d ? '' : 'hidden';
    const dz = app.viewport.deviceZoom();
    if (d && document.activeElement !== this.zoom) this.zoom.value = +(dz * 100).toFixed(dz < 0.1 ? 2 : 1) + '%';
    // the working colour space of the picture, sRGB named too (an empty place read as a profile not recognized); a long
    // name is cut short here and given whole in the tooltip
    const profile = d ? profileLabel(d.colorProfile) : '';
    if (profile !== this.profile.textContent) this.profile.textContent = profile;
    // (the app's tooltip is kept in data-tip, see tooltip.ts; in the language chosen now; no document, no tooltip)
    const tip = profile ? t('status.profile', profile) : undefined;
    if (tip !== this.profile.dataset.tip) { if (tip) this.profile.dataset.tip = tip; else delete this.profile.dataset.tip; }
    this.size.textContent = d ? `${d.width} × ${d.height} ${t('dlg.px')}` : '';
    this.renderHint();
  }

  /**
   * What to do with the tool in hand, as it is now (see Tool.hintKey); the page is touched only when that changes. With
   * no picture open the tool has nothing to work on, nor while a correction or filter window holds the canvas.
   */
  renderHint() {
    const key = !app.doc ? 'app.noDoc' : app.viewport.isLocked ? '' : app.tool.hintKey, text = t(key), shown = text === key ? '' : text;
    if (shown !== this.hint.textContent) this.hint.textContent = shown;
  }

  setCursor(p: { x: number; y: number } | null) {
    this.cursor.textContent = p ? `X ${Math.floor(p.x)}  Y ${Math.floor(p.y)}` : '';
  }
}
