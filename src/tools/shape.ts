import { app, PaintTarget } from '../app';
import { t, tAll } from '../i18n';
import { Tool, PEvent } from './tool';
import { css } from '../core/color';
import { newRasterLayer, numberedName } from '../core/layer';
import { snapScene, snapPointIn, snapCornerIn, showHints, clearSmart, snapEnabled, Scene } from '../core/snap';
import { keepExtent } from '../core/snapgeometry';
import { numberField, segmented, checkbox, colorSwatch, sep, select } from '../ui/controls';
import { snap45, EDGES } from './select';
import { applyBuffer } from './paint';
import { createCanvas, ctx2d } from '../core/util';

type ShapeKind = 'rect' | 'ellipse' | 'triangle' | 'line';
const SHAPE_ICONS: Record<ShapeKind, string> = { rect: 'square', ellipse: 'circle', triangle: 'shapeTriangle', line: 'line' };
/**
 * `layer`: where a shape is drawn, the layer selected in the Layers panel (drawn in pixels) or a new one. The colours
 * are not the tool's own: a shape is filled with the foreground colour and stroked with the background colour (a line
 * is drawn in the foreground colour), so the options and the toolbar's squares are the same two colours.
 */
interface ShapeOpts { kind: ShapeKind; fill: boolean; strokeWidth: number; radius: number; layer: 'current' | 'new' }

/** A shape this big is drawn (2 pixels or more either way); a smaller one is a click, which draws nothing. */
const big = (k: { x0: number; y0: number; x1: number; y1: number }) => Math.abs(k.x1 - k.x0) >= 2 || Math.abs(k.y1 - k.y0) >= 2;

export class ShapeTool extends Tool<ShapeOpts> {
  readonly id = 'shape';
  readonly key = 'U';
  // the toolbar shows the chosen shape (as the marquee and the lasso show their type)
  get iconName() { return SHAPE_ICONS[this.o.kind] ?? 'shape'; }
  private a: { x: number; y: number } | null = null;
  private b: { x: number; y: number } | null = null;
  /** where the shape was pressed: as the pointer was, and as it stuck (the same until it sticks) */
  private pressed = { raw: { x: 0, y: 0 }, stuck: { x: 0, y: 0 } };
  private live = { shift: false, alt: false };
  /**
   * what the shape's edges stick to while it is drawn (View → Snap): the canvas, the guides and what the layers show;
   * found, and the press stuck to it, once the shape is big enough to be drawn (see big; a click, though the pointer
   * wobbled, reads no layer): undefined till then
   */
  private scene: Scene | null | undefined = null;
  /** Ctrl was held at the press: where it was pressed does not stick */
  private ctrlAtStart = false;
  /** Ctrl is held: drawn freely for the moment */
  private free = false;
  /** the drag's last pointer event: Ctrl pressed or let go applies to it at once */
  private last: PEvent | null = null;

  constructor() {
    super({ kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'current' });
  }

  get hintKey() { return 'hint.shape.' + this.o.kind; }

  /** (the tool's own fill and stroke colours of earlier versions are dropped: the shape takes the toolbar's two) */
  override loadOptions(saved: any) {
    if (!saved) return;
    const rest = { ...saved };
    delete rest.fillColor; delete rest.strokeColor;
    super.loadOptions(rest);
  }

  /** The options show the two colours. */
  override colorsChanged(_fg: boolean) { app.update('options'); }

  down(e: PEvent) {
    this.scene = undefined;
    this.free = this.ctrlAtStart = e.ctrl;
    this.last = null;
    this.a = { x: e.x, y: e.y }; this.b = { ...this.a };
    this.pressed = { raw: { ...this.a }, stuck: { ...this.a } };
  }

  move(e: PEvent) {
    if (!this.a) return;
    this.last = e;
    this.live = { shift: e.shift, alt: e.alt };
    this.free = e.ctrl;
    if (this.scene === undefined) {
      this.b = this.o.kind === 'line' && e.shift ? snap45(this.a, { x: e.x, y: e.y }) : { x: e.x, y: e.y };
      if (big(this.geom())) {
        this.scene = snapEnabled() ? snapScene(null).scene : null;
        if (this.scene && !this.ctrlAtStart) this.pressed.stuck = snapPointIn(this.pressed.raw.x, this.pressed.raw.y, this.scene);
      }
    }
    const snap = this.scene && !e.ctrl ? this.scene : null;
    const a = this.pressed.stuck;
    if (this.o.kind === 'line' && e.shift) { this.a = a; this.b = snap45(a, { x: e.x, y: e.y }); }
    else {
      const target = snap
        ? (this.o.kind === 'line' || this.live.alt ? snapPointIn(e.x, e.y, snap) : snapCornerIn(a, e, snap))
        : { x: e.x, y: e.y };
      // (a narrow shape across an edge, both its sides stuck to it, is not squeezed flat, nor a line to a point: see keepExtent)
      const k = keepExtent(this.pressed.raw, e, a, target, this.o.kind === 'line');
      this.a = k.a; this.b = k.b;
    }
    this.hints();
    app.update('overlay');
  }

  /**
   * The lines the shape's edges lie on, and equal gaps / margins for its moving edges, as it comes out (held square or
   * drawn from its centre, not every edge is where the pointer is); a line's, those its end lies on.
   */
  private hints() {
    clearSmart();
    if (!this.scene || this.free || !this.a || !this.b) return;
    if (this.o.kind === 'line') { showHints({ x: this.b.x, y: this.b.y, w: 0, h: 0 }, this.scene, { gaps: false, x: ['min'], y: ['min'] }); return; }
    const k = this.geom();
    const gapX = !this.live.alt && this.b.x !== this.a.x ? [this.b.x > this.a.x ? 'max' : 'min'] as const : [];
    const gapY = !this.live.alt && this.b.y !== this.a.y ? [this.b.y > this.a.y ? 'max' : 'min'] as const : [];
    showHints({ x: k.x0, y: k.y0, w: k.x1 - k.x0, h: k.y1 - k.y0 }, this.scene, { gaps: !this.live.alt, x: EDGES, y: EDGES, gapX, gapY });
  }

  /**
   * Alt (from the centre) and Shift (square/circle) pressed or released mid-drag apply at once, without moving; so does
   * Ctrl (drawn freely or stuck again where the pointer is).
   */
  keydown(e: KeyboardEvent) {
    this.ctrlChanged(e);
    if (this.a && (e.key === 'Alt' || e.key === 'Shift')) {
      if (this.last) this.move({ ...this.last, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });
      else { this.live = { shift: e.shiftKey, alt: e.altKey }; this.hints(); app.update('overlay'); }
      return true;
    }
    return false;
  }
  keyup(e: KeyboardEvent) {
    this.ctrlChanged(e);
    if (this.a && (e.key === 'Alt' || e.key === 'Shift')) {
      if (this.last) this.move({ ...this.last, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });
      else { this.live = { shift: e.shiftKey, alt: e.altKey }; this.hints(); app.update('overlay'); }
    }
  }
  private ctrlChanged(e: KeyboardEvent) {
    if (!this.a || !this.last || e.repeat || (e.key !== 'Control' && e.key !== 'Meta')) return;
    this.move({ ...this.last, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });
  }

  /** Geometry in document coordinates. */
  private geom() {
    const a = this.a!, b = this.b!;
    if (this.o.kind === 'line') return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
    let w = b.x - a.x, h = b.y - a.y;
    if (this.live.shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
    let x = a.x, y = a.y;
    if (this.live.alt) { x -= w; y -= h; w *= 2; h *= 2; }
    return { x0: Math.min(x, x + w), y0: Math.min(y, y + h), x1: Math.max(x, x + w), y1: Math.max(y, y + h) };
  }

  /** Draw the shape path with g already scaled to document space. */
  private path(g: CanvasRenderingContext2D, k: { x0: number; y0: number; x1: number; y1: number }) {
    const o = this.o;
    g.beginPath();
    if (o.kind === 'rect') {
      const r = Math.min(o.radius, (k.x1 - k.x0) / 2, (k.y1 - k.y0) / 2);
      if (r > 0) g.roundRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0, r); else g.rect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0);
    } else if (o.kind === 'ellipse') {
      g.ellipse((k.x0 + k.x1) / 2, (k.y0 + k.y1) / 2, (k.x1 - k.x0) / 2, (k.y1 - k.y0) / 2, 0, 0, Math.PI * 2);
    } else if (o.kind === 'triangle') {
      g.moveTo((k.x0 + k.x1) / 2, k.y0); g.lineTo(k.x1, k.y1); g.lineTo(k.x0, k.y1); g.closePath();
    } else {
      g.moveTo(k.x0, k.y0); g.lineTo(k.x1, k.y1);
    }
  }

  private paint(g: CanvasRenderingContext2D, k: ReturnType<ShapeTool['geom']>) {
    const o = this.o;
    this.path(g, k);
    if (o.kind === 'line') {
      g.lineWidth = Math.max(1, o.strokeWidth || 2);
      g.lineCap = 'round';
      g.strokeStyle = css(app.fg);
      g.stroke();
      return;
    }
    if (o.fill) { g.fillStyle = css(app.fg); g.fill(); }
    if (o.strokeWidth > 0) { g.lineWidth = o.strokeWidth; g.lineJoin = 'round'; g.strokeStyle = css(app.bg); g.stroke(); }
  }

  up() {
    if (!this.a || !this.b) return;
    const k = this.geom();
    this.a = null;
    clearSmart();
    const d = app.doc!;
    if (!big(k)) { app.update('overlay'); return; }
    const pad = Math.ceil((this.o.kind === 'line' ? Math.max(1, this.o.strokeWidth || 2) : this.o.strokeWidth) / 2) + 2;
    const x = Math.floor(Math.min(k.x0, k.x1)) - pad, y = Math.floor(Math.min(k.y0, k.y1)) - pad;
    const w = Math.ceil(Math.abs(k.x1 - k.x0)) + pad * 2 + 1, h = Math.ceil(Math.abs(k.y1 - k.y0)) + pad * 2 + 1;
    const kind = this.o.kind;
    // "Current layer": on the layer selected in the Layers panel (or its mask being edited), drawn
    // in pixels, so several shapes can share a layer; within the selection, keeping a locked transparency,
    // as a brush does. A new layer when that one cannot take pixels (a group, type) or does not show, or when
    // "New layer" is chosen.
    const l0 = this.o.layer === 'new' ? null : d.active;
    const onMask = !!(d.editMask && l0?.mask);
    const target: PaintTarget | null = l0 && l0.effectiveVisible && (onMask || (!l0.isGroup && l0.kind !== 'text'))
      ? { layer: l0, surface: onMask ? l0.mask! : l0.content, isMask: onMask } : null;
    if (target) {
      const buf = createCanvas(w, h), bg = ctx2d(buf);
      bg.translate(-x, -y);
      this.paint(bg, k);
      // (on a mask the shape's colour stands for its grey: the fill's, a line's, or the stroke's for an outline)
      const color = kind === 'line' || this.o.fill ? app.fg : app.bg;
      applyBuffer(target, buf, x, y, 1, color);
      // (the changed part, for History: unmarked, its step kept the layer as it was before)
      target.surface.markDirtyDoc({ x, y, w, h });
      app.commit('tool.shape');
      return;
    }
    // («Прямоугольник 2»: numbered after the shapes of its kind the document has now)
    const l = newRasterLayer(numberedName(d.root, t('shape.' + kind), tAll('shape.' + kind)), w, h, x, y);
    const g = l.content.ctx;
    g.translate(-x, -y);
    this.paint(g, k);
    d.add(l);
    app.layersPanel.clearMulti();
    app.commit('tool.shape');
  }

  cancel() { this.a = null; clearSmart(); app.update('overlay'); }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.a || !this.b) return;
    const d = app.doc!;
    g.save();
    g.translate(d.panX, d.panY);
    g.scale(d.zoom, d.zoom);
    g.globalAlpha = 0.85;
    this.paint(g, this.geom());
    g.restore();
  }

  options() {
    const o = this.o;
    return [
      segmented<ShapeKind>([
        { value: 'rect', icon: 'square', title: t('shape.rect') },
        { value: 'ellipse', icon: 'circle', title: t('shape.ellipse') },
        { value: 'triangle', icon: 'shapeTriangle', title: t('shape.triangle') },
        { value: 'line', icon: 'line', title: t('shape.line') },
      ], o.kind, v => { this.set('kind', v); app.update('options'); }),
      select<ShapeOpts['layer']>([
        { value: 'current', label: t('opt.shapeCurrent') }, { value: 'new', label: t('opt.shapeNew') },
      ], o.layer, v => this.set('layer', v), 'fit'),
      sep(),
      // (the swatches are the toolbar's squares: a colour picked here is the foreground or background colour)
      o.kind !== 'line' ? checkbox(t('opt.fill'), o.fill, v => this.set('fill', v)) : null,
      colorSwatch(app.fg, t(o.kind === 'line' ? 'opt.lineColor' : 'opt.fillColor'), c => app.setColor('fg', c)),
      sep(),
      // (on the brush size's scale too: on an even one, 1–3 px lines could not be set with the slider)
      numberField({ label: o.kind === 'line' ? t('opt.lineWidth') : t('opt.stroke'), value: o.strokeWidth, min: 0, max: 500, unit: 'px', log: true, onChange: v => this.set('strokeWidth', v) }),
      o.kind !== 'line' ? colorSwatch(app.bg, t('opt.strokeColor'), c => app.setColor('bg', c)) : null,
      o.kind === 'rect' ? sep() : null,
      // (the corner radius on the brush size's scale: on an even one, each pixel of the slider was 13 px of radius)
      o.kind === 'rect' ? numberField({ label: t('opt.radius'), value: o.radius, min: 0, max: 2000, unit: 'px', log: true, onChange: v => this.set('radius', v) }) : null,
    ];
  }
}
