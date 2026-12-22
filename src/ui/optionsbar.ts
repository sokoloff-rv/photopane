import { app } from '../app';
import { el } from '../core/util';
import { t } from '../i18n';
import { icon } from './icons';
import { waitsForPress } from './viewport';
import { keysOf } from './controls';

export class OptionsBar {
  constructor(public el: HTMLElement) {}

  private redraw = () => app.update('options');
  /** The size of the picture the options were drawn with. */
  private size = '';
  private sizeNow = () => `${app.doc?.width} × ${app.doc?.height}`;
  /**
   * The picture has another size now, however it came to it (Image Size, a crop, Undo or Redo of them): what the options
   * show may go by it, a text's size or the width and height of the crop.
   */
  get outdated() { return this.size !== this.sizeNow(); }
  /** Whose options are shown: a tool's, or those of a window beside the picture. */
  private owner: unknown = null;

  /**
   * `keepKeys`: the number field that has the keyboard goes on having it (see App.keepKeys), while the options are of the
   * same tool: Undo in a field of Free Transform ends it, and the field in that place is another one, the brush's size.
   */
  render(keepKeys = false) {
    // (a slider, or a field's label, is being dragged: the bar is drawn anew once it is let go. Taken from under the
    // pointer, by a font that has just loaded, it did not get the rest of the drag)
    if (waitsForPress(this.el.querySelectorAll('.range, .num-label'), this.redraw)) return;
    this.size = this.sizeNow();
    const fields = () => [...this.el.querySelectorAll('.num-field, .crop-num')];
    const so = app.sideOptions, owner = so ?? app.tool;
    const keys = keepKeys && owner === this.owner ? fields().map(keysOf) : [];
    this.owner = owner;
    this.el.innerHTML = '';
    if (so) {
      // a correction window is open: its own controls (they stay usable while the rest of the bar is locked)
      const box = el('div', { class: 'side-opts' }, el('div', { class: 'opt-tool' }, icon(so.icon, 16), el('span', {}, so.title)), el('div', { class: 'opt-sep' }));
      for (const c of so.items()) if (c) box.append(c);
      this.el.append(box);
      return;
    }
    const tl = app.tool;
    const head = el('div', { class: 'opt-tool' }, icon(tl.iconName, 16), el('span', {}, t(tl.nameKey)));
    this.el.append(head, el('div', { class: 'opt-sep' }));
    for (const c of tl.options()) if (c) this.el.append(c);
    fields().forEach((f, i) => keys[i]?.(f));
  }
}

