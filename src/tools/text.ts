import { app } from '../app';
import { t, tAll } from '../i18n';
import { Tool, PEvent } from './tool';
import type { Doc } from '../core/document';
import type { HistoryEntry } from '../core/history';
import { Layer, TextData, defaultText, CharStyle, numberedName, hasEffects } from '../core/layer';
import {
  layoutText, renderTextLayer, COMMON_FONTS, baselineOffset, styleAt, applyStyle, applyStyleAll, textEdited,
  caretPos, hitIndex, selectionRects, baseStyle, toLocalPoint, toDocPoint, textQuad, textMatrix, fontWeight,
  onFontNotDownloaded, getRuns,
} from '../core/text';
import { icon } from '../ui/icons';
import { fontPicker } from '../ui/fontpicker';
import { onGoogleFontLoaded } from '../core/gfonts';
import { pointInPoly } from '../core/geom';
import { css, RGB } from '../core/color';
import { el, normRect, Rect, rectUnion } from '../core/util';
import { changeReach } from '../core/effects';
import { layerBounds, releaseLeft } from '../core/ops';
import { numberField, select, segmented, colorSwatch, sep, isUndoKey } from '../ui/controls';
import { MAX_BRUSH_SIZE } from '../ui/sizecurve';
import { spacer, textButton } from './transform';
import { toast, dialogOpen } from '../ui/dialog';
import { pickTarget } from '../ui/colorpicker';
import { loadLocalFontList, localFamilies, registerFamily, localFontsSupported } from '../core/fonts';
import { clearFontCaches } from '../core/text';
import { snapScene, snapPointIn, snapCornerIn, showHints, clearSmart, snapEnabled, Scene } from '../core/snap';
import { EDGES } from './select';

interface TextOpts { font: string; size: number; bold: boolean; italic: boolean; underline: boolean; align: 'left' | 'center' | 'right'; leading: number; tracking: number; weight: number; strike: boolean; caps: boolean }

// a Google family finished loading: redraw the text layers that use it (they were drawn with a fallback)
onGoogleFontLoaded(family => {
  clearFontCaches();
  for (const d of app.docs) for (const l of d.layers) {
    const td = l.text;
    if (l.kind !== 'text' || !td || td.psdPixels) continue;
    if (td.font === family || td.runs?.some(r => r.s.font === family)) renderTextLayer(l);
  }
  app.update('canvas', 'overlay');
  app.optionsbar.fontLoaded();
});
// a text layer drawn in a Google family that is not downloaded: said once, with what to do (nothing is downloaded
// unless the user picks the font)
onFontNotDownloaded(family => toast(t('gf.standIn', family), 'info', 7000));

let systemFonts: string[] | null = null;

/**
 * Nothing else has the keyboard: the focus is on the page, on a button that was clicked, or in a window going away (not
 * in a field, nor on a button reached with Tab, nor is a window open that takes the keys or has the focus in it).
 */
function keyboardFree() {
  const a = document.activeElement as HTMLElement | null;
  if (dialogOpen()) return false;
  if (!a || a === document.body || a.closest('.dlg-overlay.closing')) return true;
  return !a.closest('.dlg-overlay') && !a.matches('input, textarea, select') && !a.isContentEditable && !app.tabbed.has(a);
}
/** All that the options change letter by letter in a text, to tell whether they did. */
const stylesOf = (l: Layer | null) => (l?.text ? JSON.stringify([getRuns(l.text), !!l.text.psdPixels]) : '');
/** The same colour as far as the foreground colour can tell (it is kept in whole numbers). */
const sameColor = (a: RGB, b: RGB) => Math.round(a.r) === Math.round(b.r) && Math.round(a.g) === Math.round(b.g) && Math.round(a.b) === Math.round(b.b);

/** Whether layer l has any of its pixels within 4 of a document point. */
const inkNear = (l: Layer, x: number, y: number) =>
  l.content.ctx.getImageData(Math.floor(x - l.x) - 4, Math.floor(y - l.y) - 4, 9, 9).data.some((v, i) => i % 4 === 3 && v > 0);

/**
 * Type tool. Text input goes through a hidden textarea (keyboard, IME, clipboard, selection offsets);
 * the caret and the selection are drawn on the canvas from our own layout, so they match characters of
 * different sizes exactly. Option changes apply to the selected characters, or to the whole layer.
 */
export class TextTool extends Tool<TextOpts> {
  readonly id = 'text';
  readonly iconName = 'text';
  readonly key = 'T';
  cursor = 'text';
  private editing: Layer | null = null;
  private isNew = false;
  private before = '';
  private ta: HTMLTextAreaElement | null = null;
  private lastText = '';
  private dragStart: { x: number; y: number } | null = null;
  private dragCur: { x: number; y: number } | null = null;
  /** the drag has gone far enough from the press to draw a box (by where the pointer is, not where it sticks) */
  private dragFar = false;
  /**
   * what the edges of a text box being drawn stick to (View → Snap): the canvas, the guides and what the layers show;
   * found once the pointer is far enough for a box (a click, or a wobble, reads no layer): undefined till then
   */
  private scene: Scene | null | undefined = null;
  /**
   * where a text box drawn begins: the press, stuck to that (a click puts a line of text exactly where it is made);
   * found with the scene. Ctrl held at the press: not stuck
   */
  private boxStart: { x: number; y: number } | null = null;
  private ctrlAtStart = false;
  /** the box drag's last pointer event: Ctrl pressed or let go applies to it at once */
  private lastDrag: PEvent | null = null;
  private selecting: number | null = null;
  private blinkOn = true;
  private blinkTimer = 0;
  private lastClick = { time: 0, idx: -1, count: 0 };

  constructor() { super({ font: 'Arial', size: 48, bold: false, italic: false, underline: false, align: 'left', leading: 1.2, tracking: 0, weight: 400, strike: false, caps: false }); }

  get hintKey() { return this.editing ? 'hint.text.edit' : 'hint.text'; }

  /** Text layer under a document point. */
  private hitText(x: number, y: number): Layer | null {
    const d = app.doc!;
    for (const l of [...d.layers].reverse()) {
      if (l.kind !== 'text' || !l.text || !l.effectiveVisible) continue;
      const p = toLocalPoint(l.text, x, y);
      const holds = (f: Rect | null) => !!f && p.x >= f.x - 4 && p.y >= f.y - 4 && p.x <= f.x + f.w + 4 && p.y <= f.y + f.h + 4;
      // (shown as the PSD has it, its letters may lie past that frame, laid out by the font there is: its own is not
      // here, or came later. The box around the letters themselves, no more: another line may be right beside them.
      // Around turned ones it is no box: a click right at a letter)
      if (holds(layoutText(l.text).frame) || (l.text.psdPixels && (l.text.tf ? inkNear(l, x, y) : holds(layerBounds(l))))) return l;
    }
    return null;
  }

  private insideEditing(x: number, y: number) {
    const tx = this.editing?.text;
    if (!tx) return false;
    const f = layoutText(tx).frame;
    const m = 6 / (app.doc?.zoom || 1);
    const p = toLocalPoint(tx, x, y);
    return p.x >= f.x - m && p.y >= f.y - m && p.x <= f.x + f.w + m && p.y <= f.y + f.h + m;
  }

  down(e: PEvent) {
    if (this.editing) {
      if (this.insideEditing(e.x, e.y)) { this.pointerSelect(e); return; }
      this.commit();
      return;
    }
    const hit = this.hitText(e.x, e.y);
    if (hit) { this.edit(hit); this.pointerSelect(e); return; }
    this.dragStart = { x: e.x, y: e.y };
    this.dragCur = { x: e.x, y: e.y };
    this.dragFar = false;
    this.scene = undefined;
    this.boxStart = null;
    this.ctrlAtStart = e.ctrl;
    this.lastDrag = null;
  }

  /** The least a text box is made: 10 pixels wide and a line of the type's size high. */
  private leastBox() {
    const td = { ...defaultText(), ...this.o };
    return { w: 10, h: td.size * td.leading };
  }

  /**
   * The text box being drawn, as it is drawn, stuck to and made: from where the press stuck to, to where the pointer
   * sticks, no smaller than the least one (growing right and down from its top left corner). Null when no box is
   * being drawn.
   */
  private boxRect(): Rect | null {
    const s = this.dragStart, c = this.dragCur;
    if (!s || !c) return null;
    const b = this.boxStart ?? s, r = normRect(b.x, b.y, c.x, c.y), least = this.leastBox();
    return { x: r.x, y: r.y, w: Math.max(least.w, r.w), h: Math.max(least.h, r.h) };
  }

  /** Click / double click / triple click inside the edited text. */
  private pointerSelect(e: PEvent) {
    const tx = this.editing?.text, ta = this.ta;
    if (!tx || !ta) return;
    const lp = toLocalPoint(tx, e.x, e.y);
    const i = hitIndex(tx, lp.x, lp.y);
    const now = performance.now();
    const same = Math.abs(i - this.lastClick.idx) <= 1 && now - this.lastClick.time < 400;
    this.lastClick = { time: now, idx: i, count: same ? this.lastClick.count + 1 : 1 };
    if (this.lastClick.count === 2) {
      // select word
      const s = tx.text;
      let a = i, b = i;
      while (a > 0 && /[\p{L}\p{N}_]/u.test(s[a - 1])) a--;
      while (b < s.length && /[\p{L}\p{N}_]/u.test(s[b])) b++;
      ta.setSelectionRange(a, b);
      this.selecting = null;
    } else if (this.lastClick.count >= 3) {
      // select line (paragraph)
      const s = tx.text;
      const a = s.lastIndexOf('\n', i - 1) + 1, bb = s.indexOf('\n', i);
      ta.setSelectionRange(a, bb < 0 ? s.length : bb);
      this.selecting = null;
    } else if (e.shift) {
      const anchor = ta.selectionDirection === 'backward' ? ta.selectionEnd : ta.selectionStart;
      this.setSel(anchor, i);
      this.selecting = anchor;
    } else {
      ta.setSelectionRange(i, i);
      this.selecting = i;
    }
    this.focusSoon();
    this.restartBlink();
    app.update('overlay', 'options');
  }

  private setSel(anchor: number, focus: number) {
    const ta = this.ta!;
    if (focus >= anchor) ta.setSelectionRange(anchor, focus, 'forward'); else ta.setSelectionRange(focus, anchor, 'backward');
  }

  move(e: PEvent) {
    if (this.selecting !== null && this.editing?.text) {
      const lp = toLocalPoint(this.editing.text, e.x, e.y);
      this.setSel(this.selecting, hitIndex(this.editing.text, lp.x, lp.y));
      this.restartBlink();
      app.update('overlay');
      return;
    }
    if (this.dragStart) {
      this.lastDrag = e;
      // a text box drawn sticks by its edges, once it is a box (Ctrl held: drawn freely for the moment)
      const s = this.dragStart, far = Math.hypot(e.x - s.x, e.y - s.y) * (app.doc?.zoom || 1) > 8;
      if (this.scene === undefined && far) {
        this.scene = snapEnabled() ? snapScene(null).scene : null;
        this.boxStart = this.scene && !this.ctrlAtStart ? snapPointIn(s.x, s.y, this.scene) : { ...s };
      }
      this.dragFar = far;
      const snap = far && this.scene && !e.ctrl ? this.scene : null;
      const anchor = this.boxStart ?? s;
      this.dragCur = snap ? snapCornerIn(anchor, e, snap, { least: this.leastBox() }) : { x: e.x, y: e.y };
      clearSmart();
      if (snap) {
        const gapX = this.dragCur.x !== anchor.x ? [this.dragCur.x > anchor.x ? 'max' : 'min'] as const : [];
        const gapY = this.dragCur.y !== anchor.y ? [this.dragCur.y > anchor.y ? 'max' : 'min'] as const : [];
        showHints(this.boxRect()!, snap, { gaps: true, x: EDGES, y: EDGES, gapX, gapY });
      }
      app.update('overlay');
    }
  }

  up() {
    if (this.selecting !== null) { this.selecting = null; app.update('options'); return; }
    if (!this.dragStart) return;
    const s = this.dragStart, r = this.dragFar ? this.boxRect() : null;
    this.dragStart = null;
    clearSmart();
    const d = app.doc!;
    const td: TextData = { ...defaultText(), ...this.o, color: { ...app.fg }, text: '' };
    // (a box when the pointer went far enough, as drawn while dragging: the end stuck to a line may be nearer the press)
    if (r) {
      td.box = { w: r.w, h: r.h };
      td.ax = r.x; td.ay = r.y; td.align = this.o.align;
    } else {
      td.ax = s.x; td.ay = s.y - baselineOffset(td);
    }
    // (named after its text once typed; till then «Текст 2», numbered after the layers the document has now)
    const l = new Layer('text', numberedName(d.root, t('tool.text'), tAll('tool.text')));
    l.text = td;
    renderTextLayer(l);
    const { activeId, editMask, picked } = d;
    this.chosen = { activeId, editMask, picked };
    d.add(l);
    app.layersPanel.clearMulti();
    this.isNew = true;
    this.startEditor(l);
    app.update('canvas', 'layers', 'overlay');
  }

  /** What was chosen in the Layers panel before a new text was begun: it is again, if nothing is typed. */
  private chosen: Pick<Doc, 'activeId' | 'editMask' | 'picked'> | null = null;

  /** Start editing an existing text layer. */
  edit(l: Layer) {
    // (it is being edited: a double click on its thumbnail)
    if (l === this.editing) return;
    const d = app.doc!;
    d.setActive(l);
    // (it alone is selected, as after a click with Move: Delete or Move after the edit takes no other layer with it)
    app.layersPanel.clearMulti();
    const { canvas, x, y } = l.content;
    this.asInPsd = l.text?.psdPixels ? { text: { ...l.text }, canvas, x, y, step: d.history.entries[d.history.index] } : null;
    if (l.text) { l.text.psdPixels = false; l.text.mixedStyles = false; }
    this.isNew = false;
    this.startEditor(l);
    if (l.text) this.redraw(l);
    app.update('layers', 'options');
  }

  /**
   * The text being edited as the PSD has it, with its pixels, and the History step it was so at: drawn anew to be edited,
   * it is that again if it is left with nothing changed.
   */
  private asInPsd: { text: TextData; canvas: HTMLCanvasElement; x: number; y: number; step: HistoryEntry } | null = null;

  /**
   * The text being edited drawn anew, and in the picture only what that changed: where its pixels were and where they
   * are now, with as much around as the styles they show in reach (the whole picture took a moment on every letter on a
   * large canvas or with many layers). The layer's canvas holds all of its ink, what sticks out of the lines too.
   */
  private redraw(l: Layer) {
    const was = l.content.bounds();
    renderTextLayer(l);
    const r = rectUnion(was, l.content.bounds())!, e = changeReach(l);
    // (a group with a style may hold the text, and its style is made anew with every letter then: it counts as slow too.
    // One the text is not in keeps its style)
    const styled = !!e || app.doc!.layers.some(g => g.isGroup && hasEffects(g.effects) && g.effectiveVisible);
    if (e === null) app.update('canvas', 'overlay');
    else { app.paintDirty({ x: r.x - e, y: r.y - e, w: r.w + 2 * e, h: r.h + 2 * e }, styled); app.update('overlay'); }
  }

  private startEditor(l: Layer) {
    this.editing = l;
    this.named = null;
    this.before = JSON.stringify(l.text);
    this.lastText = l.text!.text;
    const ta = el('textarea', { class: 'text-input-proxy', spellcheck: false, autocomplete: 'off' }) as HTMLTextAreaElement;
    ta.value = l.text!.text;
    ta.addEventListener('input', () => this.onInput());
    // the keys pressed since the text has the keyboard: one held down from before (Enter that pressed a button, which gave
    // the keyboard back) types nothing by its repeats
    const pressed = new Set<string>();
    ta.addEventListener('blur', () => pressed.clear());
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (!e.repeat) pressed.add(e.code);
      else if (!pressed.has(e.code)) { e.preventDefault(); return; }
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.commit(); return; }
      requestAnimationFrame(() => { this.restartBlink(); app.update('overlay', 'options'); });
    });
    ta.addEventListener('keyup', () => app.update('overlay'));
    ta.addEventListener('paste', e => e.stopPropagation());
    ta.addEventListener('blur', () => app.update('overlay'));
    document.addEventListener('selectionchange', this.onSelChange);
    app.viewport.el.append(ta);
    this.ta = ta;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    this.focusSoon();
    this.restartBlink();
    app.update('options', 'overlay');
  }

  private onSelChange = () => { if (this.ta && document.activeElement === this.ta) { this.restartBlink(); app.update('overlay'); } };

  private focusSoon() { setTimeout(() => this.ta?.focus({ preventScroll: true }), 0); }

  private restartBlink() {
    // (the caret has moved or the text has changed)
    this.followCaret();
    this.blinkOn = true;
    clearInterval(this.blinkTimer);
    this.blinkTimer = window.setInterval(() => { this.blinkOn = !this.blinkOn; app.update('overlay'); }, 530);
    this.placeProxy();
  }

  /**
   * The text being edited is in the foreground colour: the foreground colour becomes the colour at the caret, the one
   * typing there gives (of the first letter selected), so the toolbar's square and the options show the same colour.
   * Not a History step: the foreground colour is not part of the picture.
   */
  private followCaret() {
    const st = this.editing ? this.shownStyle() : null;
    if (!st || sameColor(st.color, app.fg)) return;
    this.followingCaret = true;
    try { app.setColor('fg', st.color); } finally { this.followingCaret = false; }
  }
  /** The foreground colour is being set by followCaret (taken from the text, not picked for it). */
  private followingCaret = false;

  /**
   * A new foreground colour (the toolbar's square, X, D, the Eyedropper…) recolours the text being edited, the letters
   * selected or all of it, as a colour picked in the options does (one History step with the rest of the editing).
   * A pick of the colour the caret already shows counts too: letters of other colours selected with it take it.
   */
  override colorsChanged(fg: boolean) {
    if (fg && !this.followingCaret && this.editing) {
      // (picked in a colour picker opened for other work than this edit: with no text edited, or while another one, in
      // this picture or another, was; it only sets the foreground colour, see pickTarget. Opened during this edit, it
      // recolours the letters selected as it is closed, though others were selected as it opened)
      const p = pickTarget(), was = p?.target as ReturnType<TextTool['colorTarget']> | undefined, now = this.colorTarget();
      const mine = !p || (!!was && !!now && was.doc === now.doc && was.layer === now.layer && was.ta === now.ta);
      if (mine && this.recolours(app.fg)) this.setStyle({ color: { ...app.fg } });
      // (the same colour, or a pick for other work: nothing changes, and the text gets the keyboard back all the same, as
      // after a change)
      else this.focusSoon();
    }
    // (a background colour picked meanwhile: the text gets the keyboard back too, so the next key is typed in it)
    else if (!fg && this.editing) this.focusSoon();
    app.update('options');
  }
  /** The text being edited (this edit of it): what a colour picked now recolours, the letters selected in it then. */
  override colorTarget() {
    return this.editing ? { doc: app.doc, layer: this.editing, ta: this.ta } : null;
  }
  /**
   * (as long as a text is edited the keys are typed in it, X and D among them, not taken for shortcuts, whatever was
   * pressed meanwhile: a slider's arrow, a layer's eye, a ruler; after the colour picker, a menu or the font list too,
   * with nothing picked. The text has the keyboard again before the next key, not with it: an input method composes the
   * very first letter. Not when the user has put it somewhere else: a field, a control reached with Tab, a window)
   */
  override keyboardBack() {
    if (!this.editing) return;
    setTimeout(() => { if (this.editing && keyboardFree()) this.ta?.focus({ preventScroll: true }); }, 0);
  }

  /**
   * Whether `c` would change the text being edited: some letter it goes to (those selected, or all of them) is of
   * another colour. (Not otherwise: the same colour picked again leaves no History step.)
   */
  private recolours(c: RGB) {
    const tx = this.editing?.text;
    if (!tx) return false;
    if (!tx.text.length) return !sameColor(tx.color, c);
    const [a, b] = this.range() ?? [0, tx.text.length];
    let at = 0;
    for (const r of getRuns(tx)) {
      if (at < b && at + r.len > a && !sameColor(r.s.color, c)) return true;
      at += r.len;
    }
    return false;
  }

  /** Keep the hidden textarea at the caret so IME candidate windows appear in the right place. */
  private placeProxy() {
    const tx = this.editing?.text, ta = this.ta;
    if (!tx || !ta) return;
    const c = caretPos(tx, ta.selectionEnd);
    const d = toDocPoint(tx, c.x, c.bottom);
    const p = app.viewport.toScreen(d.x, d.y);
    ta.style.left = p.x + 'px';
    ta.style.top = p.y + 'px';
  }

  private onInput() {
    const l = this.editing, ta = this.ta;
    if (!l?.text || !ta) return;
    l.text.text = ta.value;
    textEdited(l.text, this.lastText);
    this.lastText = ta.value;
    this.redraw(l);
    this.restartBlink();
  }

  viewChanged() { this.placeProxy(); }

  /**
   * The text being edited goes on in the view its picture is shown in now: the hidden textarea moves there with its
   * caret and selection, and takes the keyboard back (left in the pane that was hidden, it could not, and the next
   * letter was taken for a shortcut).
   */
  override paneMoved() {
    const ta = this.ta;
    if (!this.editing || !ta || ta.parentElement === app.viewport.el) return;
    const { selectionStart: a, selectionEnd: b, selectionDirection: dir } = ta;
    app.viewport.el.append(ta);
    ta.setSelectionRange(a, b, dir ?? undefined);
    this.placeProxy();
    this.keyboardBack();
  }

  commit() {
    const l = this.editing;
    if (!l) return;
    this.closeEditor();
    const d = app.doc!, psd = this.asInPsd;
    this.asInPsd = null;
    // (a step made meanwhile, of the layer's opacity, has it as it is drawn now: so it stays)
    if (psd && JSON.stringify(l.text) === this.before && d.history.samePicture(psd.step, d.history.entries[d.history.index])) {
      l.text = psd.text;
      l.content.replace(psd.canvas, psd.x, psd.y);
      l.touch();
      d.invalidate();
      app.update('canvas', 'layers');
      return;
    }
    if (!l.text || !l.text.text.trim()) {
      const was = this.isNew && d.activeId === l.id ? this.chosen : null, release = releaseLeft([l]);
      d.remove(l);
      if (was && d.find(was.activeId)) Object.assign(d, was);
      // (what was clipped to it is released, as by Delete Layer; a new text only stood in between for a moment)
      if (!this.isNew) { release(); app.commit('cmd.deleteLayer'); }
      else app.update('canvas', 'layers');
      return;
    }
    this.step(l, l.text);
  }

  /** The text being edited as it is now becomes a History step, if it has changed since the last one. */
  private step(l: Layer, tx: TextData) {
    const now = JSON.stringify(tx);
    if (!this.isNew && now === this.before) return;
    // name new layers after their content (and anew at the next step, when the text has been saved half typed)
    if (this.isNew || l.name === this.named) l.name = this.named = tx.text.split('\n')[0].slice(0, 32) || l.name;
    this.isNew = false;
    this.before = now;
    app.commit('h.text');
  }
  /** The name step() gave the layer during this edit. */
  private named: string | null = null;

  /** (with nothing typed there is no step: the file is written as History has the picture, without the empty layer) */
  override stepSoFar() {
    const l = this.editing;
    if (l?.text?.text.trim()) this.step(l, l.text);
    return !!l;
  }

  private closeEditor() {
    clearInterval(this.blinkTimer);
    document.removeEventListener('selectionchange', this.onSelChange);
    this.ta?.remove();
    this.ta = null;
    this.editing = null;
    this.selecting = null;
    app.update('options', 'overlay');
  }

  cancel() { if (this.editing) this.commit(); if (this.dragStart) clearSmart(); this.dragStart = null; }
  deactivate() { this.cancel(); }
  busy() { return !!this.editing; }

  /** Ctrl pressed or let go while a text box is drawn: it sticks again, or is drawn freely, at once where the pointer is. */
  private ctrlChanged(e: KeyboardEvent) {
    if (!this.dragStart || !this.lastDrag || e.repeat || (e.key !== 'Control' && e.key !== 'Meta')) return;
    this.move({ ...this.lastDrag, ctrl: e.ctrlKey || e.metaKey });
  }

  keyup(e: KeyboardEvent) { this.ctrlChanged(e); }

  keydown(e: KeyboardEvent) {
    this.ctrlChanged(e);
    // (a control reached with Tab has the keyboard while a text is edited, and takes Enter, or the text of Learn or
    // Metadata, clicked: a letter or a space is still the text's, not a tool's key, and Esc finishes it; Backspace and
    // Delete only take the keyboard back, and delete no layer. A space in those windows is the Hand's, as with no text)
    if (this.editing && e.key === 'Escape') { this.commit(); return true; }
    const letter = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.key === ' ' && (e.target as Element).closest?.('.dlg'));
    if (this.editing && (letter || e.key === 'Backspace' || e.key === 'Delete')) {
      this.ta?.focus({ preventScroll: true });
      if (letter) document.execCommand('insertText', false, e.key);
      this.restartBlink();
      app.update('overlay');
      return true;
    }
    if (e.key === 'Enter' && !this.editing) {
      const l = app.doc?.active;
      if (l?.kind === 'text') { this.edit(l); return true; }
    }
    return false;
  }

  overlay(g: CanvasRenderingContext2D) {
    const v = app.viewport;
    if (this.dragStart && this.dragCur) {
      // (once it is a box, as it will be made; till then, a click's short way)
      const from = this.boxStart ?? this.dragStart;
      const r = this.dragFar ? this.boxRect()! : normRect(from.x, from.y, this.dragCur.x, this.dragCur.y);
      const a = v.toScreen(r.x, r.y), b = v.toScreen(r.x + r.w, r.y + r.h);
      g.save(); g.setLineDash([4, 3]); g.strokeStyle = '#fff'; g.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y); g.restore();
    }
    const l = this.editing || app.doc?.active;
    if (!(l?.kind === 'text' && l.text)) return;
    const tx = l.text;
    const lay = layoutText(tx);
    const m = textMatrix(tx, lay);
    const scr = (x: number, y: number) => { const d = toDocPoint(tx, x, y, m); return v.toScreen(d.x, d.y); };
    const poly = (pts: { x: number; y: number }[]) => { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); };
    g.save();
    g.strokeStyle = 'rgba(10,132,255,0.6)'; g.lineWidth = 1;
    poly(textQuad(tx, lay).map(p => v.toScreen(p.x, p.y)));
    g.stroke();
    if (this.editing && this.ta) {
      const s0 = this.ta.selectionStart, s1 = this.ta.selectionEnd;
      if (s1 > s0) {
        g.fillStyle = 'rgba(10,132,255,0.32)';
        for (const r of selectionRects(tx, s0, s1, lay)) {
          poly([scr(r.x, r.y), scr(r.x + r.w, r.y), scr(r.x + r.w, r.y + r.h), scr(r.x, r.y + r.h)]);
          g.fill();
        }
      } else if (this.blinkOn && document.activeElement === this.ta) {
        const c = caretPos(tx, s1, lay);
        const p = scr(c.x, c.top), q = scr(c.x, c.bottom);
        g.strokeStyle = 'rgba(0,0,0,0.65)'; g.lineWidth = 3;
        g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
        g.strokeStyle = '#fff'; g.lineWidth = 1.2; g.stroke();
      }
    }
    g.restore();
    void pointInPoly;
  }

  /* ---------- options ---------- */
  /** The text data the options apply to (editing layer, active text layer) */
  private targetLayer(): Layer | null {
    if (this.editing) return this.editing;
    const l = app.doc?.active;
    return l?.kind === 'text' ? l : null;
  }

  /** Selected character range while editing (null = whole layer). */
  private range(): [number, number] | null {
    if (!this.editing || !this.ta) return null;
    const a = this.ta.selectionStart, b = this.ta.selectionEnd;
    return b > a ? [a, b] : null;
  }

  /** Style shown in the options bar: selection start / caret, or the layer's base style. */
  private shownStyle(): CharStyle | null {
    const l = this.targetLayer();
    if (!l?.text) return null;
    if (this.editing && this.ta) {
      const a = this.ta.selectionStart, b = this.ta.selectionEnd;
      return styleAt(l.text, b > a ? a : Math.max(0, a - 1));
    }
    return baseStyle(l.text);
  }

  /**
   * What the options apply to now: the document, its text layer (none: only the tool's own options) and, while it is
   * edited, the characters selected.
   */
  private styleTarget() {
    return { doc: app.doc, layer: this.targetLayer(), editing: !!this.editing, range: this.range() };
  }

  /**
   * `target`: what the change was asked for (see styleTarget); when the options no longer apply to that, nothing
   * changes. Whether it changed anything. `part`: the change goes on (see slide), only the picture shows it.
   */
  private setStyle(patch: Partial<CharStyle>, target = this.styleTarget(), part = false): boolean {
    const now = this.styleTarget();
    if (now.doc !== target.doc || now.layer !== target.layer || now.editing !== target.editing || String(now.range) !== String(target.range)) return false;
    for (const [k, v] of Object.entries(patch)) if (k in this.o) this.set(k as keyof TextOpts, v as never);
    const l = this.targetLayer();
    if (!l?.text) return true;
    const r = this.range();
    if (r) applyStyle(l.text, r[0], r[1], patch);
    else applyStyleAll(l.text, patch);
    if (part) { this.redraw(l); return true; }
    if (this.editing) this.redraw(l); else { renderTextLayer(l); app.commit('h.text'); }
    // (a font that took a while to download, and a number is being typed by now: the field keeps the keyboard)
    if ('font' in patch && app.optionsbar.fontLoaded()) return true;
    // (the selection put back as it was, its direction too: a Shift-click extends it from where it was begun)
    if (this.ta) { const ta = this.ta; const a = ta.selectionStart, b = ta.selectionEnd, dir = ta.selectionDirection; this.focusSoon(); setTimeout(() => ta.setSelectionRange(a, b, dir), 0); }
    app.update('options');
    return true;
  }

  /** What a number of the options being dragged goes to, and what that was like before it (see slide). */
  private sliding: ReturnType<TextTool['styleTarget']> & { was: string } | null = null;

  /**
   * A number of the options changes: the text follows it while its slider (or its label) is dragged, and let go it is
   * one History step, none when all is as it was (while the text is edited, the step is the edit's). It goes to what
   * it was begun on, the letters selected or else the whole layer, whatever is chosen meanwhile.
   * The options are not drawn anew for it, as the field shows it: the slider stays open for the next drag, and a field
   * typed in keeps the keyboard (each arrow key counts, not only the first).
   */
  private slide(patch: Partial<CharStyle>, final: boolean) {
    const s = this.sliding ??= { ...this.styleTarget(), was: stylesOf(this.targetLayer()) };
    const taken = this.setStyle(patch, s, true);
    if (!final) return;
    this.sliding = null;
    if (!taken) app.update('options');
    if (!s.editing && s.layer && s.doc!.layers.includes(s.layer) && stylesOf(s.layer) !== s.was) app.commit('h.text', s.doc, true);
  }

  options() {
    const l = this.targetLayer();
    const st = this.shownStyle();
    const td = st ? { ...st, align: l!.text!.align } : { ...this.o, color: app.fg, vScale: 1 };
    const fontSel = fontPicker(td.font, {
      list: () => [...new Set([...COMMON_FONTS, ...(systemFonts || [])])].sort((a, b) => a.localeCompare(b)),
      canLoadMore: () => !systemFonts && localFontsSupported(),
      loadMore: async () => {
        const list = await loadLocalFontList();
        if (list) { systemFonts = localFamilies(); return true; }
        toast(t('opt.fontsDenied'));
        return false;
      },
      register: async f => { if (systemFonts?.includes(f)) await registerFamily(f); },
    }, () => {
      // (what the font is for is taken as it is picked: one that takes a while to download is not put on another
      // document, layer or part of the text the user has gone to meanwhile)
      const target = this.styleTarget();
      return f => { clearFontCaches(); return this.setStyle({ font: f, psName: undefined }, target); };
    });
    // style toggles as icons of one size (letters in different faces looked uneven)
    const toggle = (k: 'italic' | 'underline' | 'strike' | 'caps', ico: string) => {
      const on = !!(td as any)[k];
      const b = el('button', { class: 'seg-btn' + (on ? ' on' : ''), title: t('opt.' + k) }, icon(ico, 15));
      // (keep the text selection; a number field is left by the press, which gives what is typed in it: WebKit does not
      // tell a field taken out of the page that it was left, and the click has the options drawn anew)
      b.addEventListener('mousedown', e => { if (!document.activeElement?.matches('.num-input')) e.preventDefault(); });
      b.addEventListener('click', () => {
        const patch: Partial<CharStyle> = { [k]: !on };
        if (k === 'italic') Object.assign(patch, { psName: undefined });   // a manual change leaves the exact PSD face
        this.setStyle(patch);
      });
      return b;
    };
    // weight: the whole range instead of a bold on/off button
    const w = fontWeight(td as CharStyle);
    const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
    const weightSel = select(weights.map(v => ({ value: String(v), label: t('opt.weight' + v) })), String(weights.includes(w) ? w : Math.round(w / 100) * 100), v => {
      const n = +v;
      // (the options are not drawn anew for it, as for a number: the list has the keyboard for the next arrow key too.
      // After a choice with the mouse it gives it up)
      this.slide({ weight: n, bold: n >= 600, psName: undefined, fauxBold: undefined }, true);
      if (byMouse) weightSel.blur();
      chosen = true;
    }, 'weight-select');
    weightSel.title = t('opt.weight');
    let byMouse = false, chosen = false;
    weightSel.addEventListener('pointerdown', () => { byMouse = true; });
    // (a key held down chooses once, as in the list of blend modes; Ctrl+Z after a choice undoes it)
    weightSel.addEventListener('keydown', e => {
      // (closed with nothing else chosen, it has the keyboard: Esc, or a letter after the mouse, gives it back to the text)
      if (!e.ctrlKey && !e.metaKey && (e.key === 'Escape' || (byMouse && e.key.length === 1))) { if (this.editing) this.ta?.focus({ preventScroll: true }); else weightSel.blur(); return; }
      if (e.key !== 'Enter') byMouse = false;
      if (e.repeat && e.key !== 'Tab') e.preventDefault();
      if (!chosen || !isUndoKey(e)) return;
      e.preventDefault(); e.stopPropagation();
      app.run(e.shiftKey || e.code === 'KeyY' ? 'redo' : 'undo');
    });
    weightSel.addEventListener('mousedown', e => e.stopPropagation());
    return [
      fontSel,
      weightSel,
      numberField({ label: t('opt.size'), value: Math.round(td.size * 10) / 10, min: 1, max: MAX_BRUSH_SIZE, step: 0.5, unit: 'px', log: true, onChange: (v, fin) => this.slide({ size: v }, fin) }),
      // the colour is the foreground colour: picked here, it is that too, and recolours the text only while it is
      // edited (the letters selected, or all of it); with no text edited it is the colour of the next text, and a text
      // layer merely chosen keeps its colour (its letters are recoloured by clicking into it)
      colorSwatch(this.editing ? td.color as RGB : app.fg, t('opt.textColor'), c => {
        // (while a text is edited, the new foreground colour recolours it: see colorsChanged)
        app.setColor('fg', c);
      }),
      sep(),
      el('div', { class: 'seg' }, toggle('italic', 'italic'), toggle('underline', 'underline'), toggle('strike', 'strike')),
      sep(),
      segmented<'left' | 'center' | 'right'>([
        { value: 'left', icon: 'alignL', title: t('opt.alignLeft') },
        { value: 'center', icon: 'alignC', title: t('opt.alignCenter') },
        { value: 'right', icon: 'alignR', title: t('opt.alignRight') },
      ], td.align, v => this.setAlign(v)),
      numberField({ label: t('opt.leading'), value: Math.round(td.leading * 100), min: 50, max: 2000, unit: '%', presets: [80, 100, 115, 125, 150, 175, 200, 250, 300], onChange: (v, fin) => this.slide({ leading: v / 100 }, fin) }),
      numberField({ label: t('opt.tracking'), title: t('opt.trackingTip'), value: td.tracking, min: -200, max: 1000, presets: [-100, -75, -50, -25, -10, 0, 10, 25, 50, 75, 100, 200], onChange: (v, fin) => this.slide({ tracking: v }, fin) }),
      ...(this.editing ? [spacer(), textButton(t('opt.apply'), () => this.commit(), true)] : []),
    ];
  }

  /** Change alignment (whole layer) keeping point text visually in place. */
  private setAlign(v: 'left' | 'center' | 'right') {
    this.set('align', v);
    const l = this.targetLayer();
    if (!l?.text) return;
    if (!l.text.box) {
      const f = layoutText(l.text).frame;
      l.text.ax = v === 'left' ? f.x : v === 'center' ? f.x + f.w / 2 : f.x + f.w;
    }
    l.text.align = v;
    if (this.editing) { this.redraw(l); this.focusSoon(); } else { renderTextLayer(l); app.commit('h.text'); }
  }
}
