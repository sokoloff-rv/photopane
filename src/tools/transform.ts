import { app } from '../app';
import { t } from '../i18n';
import { Tool, PEvent, type PointerPosition } from './tool';
import { Layer, LayerMask, Surface } from '../core/layer';
import { maskCanvas, maskContentBounds } from '../core/maskpixels';
import { Selection } from '../core/selection';
import { createCanvas, ctx2d, cloneCanvas, Rect, alphaBounds, rectUnion, rectIntersect, readPixels } from '../core/util';
import { previews } from '../core/render';
import { layerBounds } from '../core/ops';
import { P, Quad, homography, applyH, rectQuad, quadBounds, pointInPoly, isParallelogram, warp, drawMesh, H } from '../core/geom';
import { numberField, iconButton, sep } from '../ui/controls';
import { toast, confirmDialog } from '../ui/dialog';
import { transformText } from '../core/text';
import { docSizeProblem } from '../ui/docdialogs';
import { collectTargets, snapRect, snapPointTo, clearSmart, snapEnabled, smartLines, tol, Targets } from '../core/snap';
import type { Doc } from '../core/document';
import { withLinked } from '../core/links';

/** `maskFloat`: the piece of the mask edited that is transformed (see beginMask). */
interface Item { layer: Layer; surface: Surface | null; src: HTMLCanvasElement; sx: number; sy: number; kind: 'content' | 'mask' | 'float' | 'sel' | 'maskFloat' }
interface Affine { cx: number; cy: number; sx: number; sy: number; rot: number }

const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M5 12a7 7 0 1 1 7 7" fill="none" stroke="#000" stroke-width="4" stroke-linecap="round"/><path d="M5 12a7 7 0 1 1 7 7" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><path d="M2 9l3 4 3-4" fill="#fff" stroke="#000" stroke-width="1"/></svg>')}") 12 12, crosshair`;

const HANDLES: [number, number][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/** The longest side a canvas holds (Chromium); with MAX_DOC_AREA, the most a transformed layer or mask may cover. */
const MAX_CANVAS_SIDE = 32767;

/**
 * «Keep proportions» (the chain link between W and H, remembered): the side handles scale in proportion too, and
 * W or H typed changes the other; Shift frees them while held. Off, only the corners keep proportions.
 */
const keepRatio = () => app.settings.transformKeepRatio === true;

export class TransformTool extends Tool {
  readonly id = 'transform';
  readonly iconName = 'move';
  cursor = 'default';
  active = false;
  private selOnly = false;
  private items: Item[] = [];
  private B: Rect = { x: 0, y: 0, w: 1, h: 1 };
  private quad: Quad = rectQuad({ x: 0, y: 0, w: 1, h: 1 });
  private aff: Affine | null = null;
  /** The layers whose selected pixels are lifted and transformed: each one's pixels as they were (at bx, by). */
  private floats: { layer: Layer; backup: HTMLCanvasElement; bx: number; by: number }[] = [];
  /** The selection the pixels were lifted with (transformed with them). */
  private floatSel: Selection | null = null;
  /**
   * The mask edited being transformed (beginMask): the mask as it was (`was`, at wx, wy), the mask without the piece
   * (`rest`, at the mask's place), the piece's coverage (`cov`: all of it, or the selection's strength), the selection,
   * and where the piece was last shown in the mask (`shown`, document coordinates).
   */
  private maskInfo: {
    layer: Layer; m: LayerMask; was: HTMLCanvasElement; wx: number; wy: number; rest: HTMLCanvasElement; cov: HTMLCanvasElement; sel: Selection | null; shown: Rect;
    /** the piece's place (document coordinates), and the mask's values there before it was lifted (with a selection) */
    box: Rect; whole: HTMLCanvasElement | null;
    /** the piece's and its coverage's pixels, read once for the distorted previews */
    px?: [ImageData, ImageData];
    /** the values under the piece and its coverage, read once (see clearOnce) */
    under?: [Uint8ClampedArray, Uint8ClampedArray];
  } | null = null;
  private maskStates: { s: Layer; enabled: boolean }[] = [];
  /** Type layer being transformed: its text is transformed (stays editable) instead of its pixels */
  private textLayer: Layer | null = null;
  /** the document being transformed (a question asked on applying may be answered after another one is shown) */
  private doc: Doc | null = null;
  /** the rasterize question is open: applying again (leaving Compare and then the tab) does not ask twice */
  private asking = false;
  private drag: {
    kind: 'move' | 'rotate' | 'handle'; h?: number; start: P; quad: Quad; aff: Affine | null; ctrl: boolean; perspective: boolean;
    /** what the box sticks to while moved or scaled (View → Snap): null while turned, or with snapping off */
    targets: Targets | null;
  } | null = null;

  constructor() { super({}); }

  /** Prepare a transform of the active layer or selection. Returns false if nothing to transform. */
  begin(selOnly = false): boolean {
    const d = app.doc;
    const l = d?.active;
    if (!d || (!l && !selOnly)) return false;
    this.doc = d;
    this.items = [];
    this.floats = [];
    this.floatSel = null;
    this.maskInfo = null;
    this.maskStates = [];
    this.selOnly = selOnly;
    this.textLayer = null;
    if (selOnly) {
      if (!d.selection) return false;
      this.items.push({ layer: d.root, surface: null, src: d.selection.mask, sx: 0, sy: 0, kind: 'sel' });
      this.B = { ...d.selection.bounds };
      app.hideSelection = true;
    } else if (!l) return false;
    // Several layers selected in the Layers panel are transformed together, in one box (a mask chosen is then left
    // out: it is one layer's). With a selection, the selected pixels of each of them that has pixels (a group stands
    // for its layers; a type layer is transformed whole); without one, they and the layers linked with them.
    const panelSel = app.layersPanel.selected(), several = app.layersPanel.several();
    const chosen = panelSel.length ? panelSel : [l!];
    const lifted: Layer[] = [], whole: Layer[] = [];
    if (d.selection && !selOnly) {
      const add = (x: Layer) => { if (x.isGroup) x.children.forEach(add); else if (!lifted.includes(x) && !whole.includes(x)) (x.kind === 'text' ? whole : lifted).push(x); };
      // (one layer alone: its pixels when it has its own, else it whole, as before)
      if (several) chosen.forEach(add); else if (!l!.isGroup && l!.kind !== 'text') lifted.push(l!);
    }
    const mask = several ? null : d.maskEdited;
    if (selOnly) { /* set up above */ }
    else if (mask) { if (!this.beginMask(l!, mask, d.selection)) return false; }
    else if (lifted.length) {
      const sel = d.selection!;
      // (the whole selection, with its part a move took past the picture's edges: the pixels there go along)
      const sp = sel.piece();
      const pieces: { x: Layer; piece: HTMLCanvasElement; r: Rect }[] = [];
      for (const x of lifted) {
        const fc = createCanvas(sp.mask.width, sp.mask.height);
        const g = ctx2d(fc);
        g.drawImage(x.canvas, x.x - sp.x, x.y - sp.y);
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(sp.mask, 0, 0);
        const ab = alphaBounds(fc);
        if (!ab) continue;
        const piece = createCanvas(ab.w, ab.h);
        ctx2d(piece).drawImage(fc, -ab.x, -ab.y);
        pieces.push({ x, piece, r: { x: sp.x + ab.x, y: sp.y + ab.y, w: ab.w, h: ab.h } });
      }
      // (type layers among them are transformed whole: nothing selected in the others still leaves them; the selection
      // goes along only with pixels lifted with it)
      let b: Rect | null = null;
      for (const x of whole) b = rectUnion(b, layerBounds(x));
      if (!pieces.length && !b) { toast(t('app.emptyArea')); return false; }
      if (pieces.length) this.floatSel = sel;
      for (const { x, piece, r } of pieces) {
        this.floats.push({ layer: x, backup: cloneCanvas(x.canvas), bx: x.x, by: x.y });
        const lg = x.content.ctx;
        lg.globalCompositeOperation = 'destination-out';
        lg.drawImage(sp.mask, sp.x - x.x, sp.y - x.y);
        lg.globalCompositeOperation = 'source-over';
        // (its pixels changed: what is kept by its version, as the box around them, is made again)
        x.touch();
        this.items.push({ layer: x, surface: null, src: piece, sx: r.x, sy: r.y, kind: 'float' });
        b = rectUnion(b, r);
      }
      for (const x of whole) this.addWhole(x);
      this.B = b!;
    } else {
      // the layers and the layers linked with them, in one box around them all (type among several is transformed as
      // in a group: a distortion asks to rasterize it)
      const tops = withLinked(chosen, d.layers);
      let b: Rect | null = null;
      for (const x of tops) b = rectUnion(b, layerBounds(x));
      if (!b) { toast(t('app.emptyArea')); return false; }
      this.B = b;
      if (tops.length === 1 && tops[0].kind === 'text') this.textLayer = tops[0];
      for (const x of tops) this.addWhole(x);
    }
    // masks are hidden while the preview is shown
    for (const it of this.items) if (it.kind === 'mask' && it.layer.mask) { this.maskStates.push({ s: it.layer, enabled: it.layer.mask.enabled }); it.layer.mask.enabled = false; }
    const B = this.B;
    this.aff = { cx: B.x + B.w / 2, cy: B.y + B.h / 2, sx: 1, sy: 1, rot: 0 };
    this.quad = this.quadFromAffine(this.aff);
    this.drag = null;
    this.active = true;
    this.installPreview();
    this.redraw('overlay');
    return true;
  }

  /** A layer transformed whole: its pixels (a group's layers', each), and its mask and theirs. */
  private addWhole(L: Layer) {
    const layers = L.isGroup ? [...L.descendants()] : [L];
    for (const x of layers) {
      if (!x.isGroup) this.items.push({ layer: x, surface: x.content, src: x.canvas, sx: x.x, sy: x.y, kind: 'content' });
      if (x.mask) this.items.push({ layer: x, surface: x.mask, src: x.mask.canvas, sx: x.mask.x, sy: x.mask.y, kind: 'mask' });
    }
    if (L.isGroup && L.mask) this.items.push({ layer: L, surface: L.mask, src: L.mask.canvas, sx: L.mask.x, sy: L.mask.y, kind: 'mask' });
  }

  /**
   * The mask edited is transformed, not the layer: what it holds (where it differs from its value beyond its own
   * area), or its part in the selection. That piece is lifted: what it leaves is the mask's value beyond its own area,
   * or, from a selection, hidden (as after Delete). While the box is changed the piece is shown in the mask, over the
   * rest (see showMask); the layer's pixels stay as they are. False: nothing to transform.
   */
  private beginMask(l: Layer, m: LayerMask, sel: Selection | null): boolean {
    const d = this.doc!;
    // (the whole selection, with its part a move took past the picture's edges: what the mask holds there goes along)
    const sp = sel?.piece();
    const B = sp ? { x: sp.x, y: sp.y, w: sp.mask.width, h: sp.mask.height } : maskContentBounds(m);
    if (!B) { toast(t('app.maskEmpty')); return false; }
    const was = cloneCanvas(m.canvas), wx = m.x, wy = m.y;
    // (the mask covers the picture and the piece, so what is shown and lifted is the mask's own pixels)
    m.ensureCovers({ x: 0, y: 0, w: d.width, h: d.height });
    m.ensureCovers(B);
    const whole = sp ? maskCanvas(m, B) : null;
    const piece = maskCanvas(m, B), cov = createCanvas(B.w, B.h), cg = ctx2d(cov);
    if (sp) {
      cg.drawImage(sp.mask, 0, 0);
      const pg = ctx2d(piece);
      pg.globalCompositeOperation = 'destination-in'; pg.drawImage(cov, 0, 0);
    } else { cg.fillStyle = '#fff'; cg.fillRect(0, 0, B.w, B.h); }
    const rest = cloneCanvas(m.canvas), rg = ctx2d(rest);
    if (sp) { rg.globalCompositeOperation = 'destination-out'; rg.drawImage(sp.mask, sp.x - m.x, sp.y - m.y); }
    else {
      rg.clearRect(B.x - m.x, B.y - m.y, B.w, B.h);
      if (m.fill === 255) { rg.fillStyle = '#fff'; rg.fillRect(B.x - m.x, B.y - m.y, B.w, B.h); }
    }
    this.maskInfo = { layer: l, m, was, wx, wy, rest, cov, sel, shown: { ...B }, box: { ...B }, whole };
    this.items.push({ layer: l, surface: m, src: piece, sx: B.x, sy: B.y, kind: 'maskFloat' });
    this.B = { ...B };
    return true;
  }

  /**
   * The mask being transformed as it would come out now: the piece transformed, over the rest (as putMaskPiece puts a
   * piece down; where its places overlap, see clearOnce). Only
   * where the piece was shown and where it is now is drawn again (a whole large mask on every step was slow).
   */
  private showMask() {
    const mi = this.maskInfo, it = this.items.find(x => x.kind === 'maskFloat');
    if (!mi || !it) return;
    const m = mi.m, g = m.ctx;
    const q = quadBounds(this.quad), now = { x: q.x - 2, y: q.y - 2, w: q.w + 4, h: q.h + 4 };
    const r = rectIntersect(rectUnion(mi.shown, now)!, m.bounds());
    mi.shown = now;
    if (!r) return;
    g.save();
    g.beginPath(); g.rect(r.x - m.x, r.y - m.y, r.w, r.h); g.clip();
    g.globalCompositeOperation = 'copy';
    g.drawImage(mi.rest, 0, 0);
    if (this.aff) {
      g.translate(-m.x, -m.y);
      g.globalCompositeOperation = 'destination-out';
      this.drawItem(g, { ...it, src: mi.cov });
      this.clearOnce(cg => this.drawItem(cg, { ...it, src: mi.cov }), now, r, true);
      g.globalCompositeOperation = 'lighter';
      this.drawItem(g, it);
    } else {
      // distorted: as it will be applied (warp). The quick mesh a layer's preview is drawn with has triangles that
      // overlap a little to hide their seams; on a mask, whose values add up there, they showed as a grid of lines
      // (a large one is shown at a reduced size, about half a million pixels, while it is changed: at full size a step
      // took half a second on a large mask)
      const q = rectIntersect(now, m.bounds());
      if (q) {
        const inv = homography(this.quad, rectQuad(this.B)), k = Math.min(1, Math.sqrt(5e5 / (q.w * q.h)));
        const [pp, cp] = mi.px ??= [readPixels(it.src, 0, 0, it.src.width, it.src.height), readPixels(mi.cov, 0, 0, mi.cov.width, mi.cov.height)];
        const piece = warp(pp, it.sx, it.sy, inv, q, k), cov = warp(cp, it.sx, it.sy, inv, q, k);
        g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
        g.globalCompositeOperation = 'destination-out';
        g.drawImage(cov, q.x - m.x, q.y - m.y, q.w, q.h);
        this.clearOnce(cg => { cg.imageSmoothingEnabled = true; cg.imageSmoothingQuality = 'high'; cg.drawImage(cov, q.x, q.y, q.w, q.h); }, q, r, true);
        g.globalCompositeOperation = 'lighter';
        g.drawImage(piece, q.x - m.x, q.y - m.y, q.w, q.h);
      }
    }
    g.restore();
    mi.layer.touch();
  }

  /**
   * A piece cut with a selection, where its place before and where it goes overlap (a flip or a turn in place): the mask
   * under it is cleared there once, as far as the stronger of the two coverages goes, m(1 − max(s, s′)). Cleared by the
   * one and then by the other, it lost m·s·s′ more, and a feathered selection left a fainter rim (a mask that shows the
   * layer, flipped in place: 191 for 255 along the feather). Called once the mask has been cleared by both, before the
   * piece is added; `cover` draws the coverage where the piece goes (in document coordinates, over `at`), and only
   * `within` is drawn again. (`preview`: while the box is changed, a large overlap, read and worked out pixel by pixel
   * on every step, is left as it shows: Enter applies it exactly.)
   */
  private clearOnce(cover: (g: CanvasRenderingContext2D) => void, at: Rect, within: Rect, preview = false) {
    const mi = this.maskInfo!, m = mi.m, B = mi.box;
    if (!mi.whole) return;
    const a = rectIntersect(B, at), b = a && rectIntersect(a, within), I = b && rectIntersect(b, m.bounds());
    if (!I || (preview && I.w * I.h > 2e6)) return;
    const [m0, s1] = mi.under ??= [readPixels(mi.whole, 0, 0, B.w, B.h).data, readPixels(mi.cov, 0, 0, B.w, B.h).data];
    const c = createCanvas(I.w, I.h), cg = ctx2d(c);
    cg.translate(-I.x, -I.y);
    cover(cg);
    const s2 = readPixels(c, 0, 0, I.w, I.h).data, out = new ImageData(I.w, I.h), o = out.data;
    for (let y = 0; y < I.h; y++) {
      let i = ((I.y - B.y + y) * B.w + I.x - B.x) * 4 + 3, j = y * I.w * 4 + 3;
      for (let x = 0; x < I.w; x++, i += 4, j += 4) {
        o[j - 3] = o[j - 2] = o[j - 1] = 255;
        o[j] = Math.round(m0[i] * (255 - Math.max(s1[i], s2[j])) / 255);
      }
    }
    m.ctx.putImageData(out, I.x - m.x, I.y - m.y);
  }

  /** The box changed: the picture is drawn again (with the mask being transformed shown as it now is). */
  private redraw(...also: ('overlay' | 'options')[]) {
    if (this.active) this.showMask();
    app.update('canvas', ...also);
  }

  private quadFromAffine(a: Affine): Quad {
    const ex = { x: Math.cos(a.rot), y: Math.sin(a.rot) }, ey = { x: -Math.sin(a.rot), y: Math.cos(a.rot) };
    const W = this.B.w * a.sx / 2, Hh = this.B.h * a.sy / 2;
    const pt = (u: number, v: number) => ({ x: a.cx + ex.x * u * W + ey.x * v * Hh, y: a.cy + ex.y * u * W + ey.y * v * Hh });
    return [pt(-1, -1), pt(1, -1), pt(1, 1), pt(-1, 1)];
  }

  private matrix(): DOMMatrix {
    const a = this.aff!, B = this.B;
    return new DOMMatrix().translate(a.cx, a.cy).rotate(a.rot * 180 / Math.PI).scale(a.sx, a.sy).translate(-B.w / 2, -B.h / 2).translate(-B.x, -B.y);
  }

  /** Neither scaled nor turned (a flip is fine): the box maps pixels one to one. */
  private wholeShift(a: Affine) { return Math.abs(a.sx) === 1 && Math.abs(a.sy) === 1 && a.rot === 0; }
  /** Not scaled, turned by whole quarter turns or not at all (a flip is fine): pixels map one to one once the corners are on whole pixels. */
  private quarterTurn(a: Affine) {
    const k = a.rot / (Math.PI / 2);
    return Math.abs(a.sx) === 1 && Math.abs(a.sy) === 1 && Math.abs(k - Math.round(k)) < 1e-9;
  }
  /** How far the box has moved from where it began (its centre then: the layer's bounds' centre). */
  private shift(a: Affine): P { return { x: a.cx - this.B.x - this.B.w / 2, y: a.cy - this.B.y - this.B.h / 2 }; }

  private hom(): H { return homography(rectQuad(this.B), this.quad); }

  /** An item transformed onto g, in document coordinates (g's own transform maps them to its pixels, see render.ts). */
  private drawItem(g: CanvasRenderingContext2D, it: Item) {
    g.save();
    g.imageSmoothingQuality = 'high';
    if (this.aff) {
      const m = this.matrix().translate(it.sx, it.sy);
      g.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      g.drawImage(it.src, 0, 0);
    } else drawMesh(g, it.src, it.sx, it.sy, this.hom(), 14);
    g.restore();
  }

  private installPreview() {
    const byLayer = new Map<Layer, Item[]>();
    for (const it of this.items) if (it.kind === 'content' || it.kind === 'float') { const a = byLayer.get(it.layer) || []; a.push(it); byLayer.set(it.layer, a); }
    for (const [l, its] of byLayer) {
      // (a layer whose pixels are lifted shows what is left of it under the piece)
      const lifted = this.floats.some(f => f.layer === l);
      previews.set(l.id, g => {
        if (lifted) g.drawImage(l.canvas, l.x, l.y);
        for (const it of its) this.drawItem(g, it);
      });
    }
  }

  /**
   * Where layer l shows in the preview (View → Show Layer Edges): `own`, the box around its pixels as they are, taken
   * through the transform (with the piece taken from it, when selected pixels are transformed); undefined for a layer
   * the transform leaves as it is.
   */
  previewBounds(l: Layer, own: Rect | null): Rect | null | undefined {
    if (!this.active || app.doc !== this.doc) return undefined;
    let out: Rect | null = null, mine = false;
    for (const it of this.items) {
      if (it.layer !== l || (it.kind !== 'content' && it.kind !== 'float')) continue;
      mine = true;
      if (it.kind === 'float') out = rectUnion(rectUnion(out, own), this.mapRect({ x: it.sx, y: it.sy, w: it.src.width, h: it.src.height }));
      else if (own) out = rectUnion(out, this.mapRect(own));
    }
    return mine ? out : undefined;
  }

  /** The box around a rectangle (document coordinates) taken through the transform. */
  private mapRect(r: Rect): Rect {
    const M = this.aff ? this.matrix() : null, h = M ? null : this.hom();
    const q = rectQuad(r).map(p => (M ? new DOMPoint(p.x, p.y).matrixTransform(M) : applyH(h!, p.x, p.y))) as Quad;
    return exactBounds(q, 0, 0);
  }

  private removePreview() {
    clearSmart();
    for (const it of this.items) previews.delete(it.layer.id);
    for (const m of this.maskStates) if (m.s.mask) m.s.mask.enabled = m.enabled;
  }

  /* ---------------- commit / cancel ---------------- */
  /** Affine matrix of the current transform (null for a perspective / distorted quad). */
  private affineMatrix(): DOMMatrix | null {
    if (this.aff) return this.matrix();
    if (!isParallelogram(this.quad, 0.05)) return null;
    // maps the layer bounds B onto the parallelogram: x axis → edge q0q1, y axis → edge q0q3
    const B = this.B, q = this.quad;
    const a = (q[1].x - q[0].x) / B.w, b = (q[1].y - q[0].y) / B.w;
    const c = (q[3].x - q[0].x) / B.h, d = (q[3].y - q[0].y) / B.h;
    return new DOMMatrix([a, b, c, d, q[0].x - a * B.x - c * B.y, q[0].y - b * B.x - d * B.y]);
  }

  /**
   * `leaving`: applied because another tool, picture or command is chosen (finish, deactivate). A result too large
   * is then dropped as by Escape, since nothing stays open to make it smaller.
   */
  apply(pop = true, leaving = false) {
    if (!this.active || this.asking) return;
    // the box where it began (nothing moved, scaled, turned or distorted): nothing changes and no step is made, as by
    // Escape (pixels lifted with a feathered selection and laid down again came out fainter along its soft edge)
    if (this.unchanged()) { this.drop(); if (pop) app.popTool(); return; }
    const d = this.doc ?? app.doc!;
    // only moved, flipped or turned by quarter turns: the corners go to whole pixels, so the pixels are copied as
    // they are, not resampled soft (turned a quarter, a box whose width and height differ by an odd number of
    // pixels has its corners between pixels)
    const a = this.aff;
    const exact = !!a && this.quarterTurn(a);
    if (a && exact) {
      const b = exactBounds(this.quadFromAffine(a), 0, 0);
      a.cx += Math.round(b.x) - b.x; a.cy += Math.round(b.y) - b.y;
      this.quad = this.quadFromAffine(a);
    }
    // larger than a canvas holds, a layer would come out empty: not applied, the box stays to be made smaller
    const why = this.sizeProblem(d);
    if (why) {
      toast(why, 'error', 6000);
      if (leaving) this.cancel();
      return;
    }
    const tl = this.textLayer;
    if (tl && tl.kind === 'text') {
      const M = this.affineMatrix();
      if (!M) { this.askRasterize([tl], d, pop, leaving); return; }
      this.active = false;
      this.removePreview();
      transformText(tl, M);
      // the layer mask (if any) is transformed as pixels
      for (const it of this.items) {
        if (it.kind !== 'mask' || !it.surface) continue;
        const r = transformPixels(it.src, it.sx, it.sy, M, it.surface.fill, d);
        it.surface.replace(r.c, r.x, r.y);
        it.layer.touch();
      }
      this.items = [];
      this.textLayer = null;
      app.hideSelection = false;
      app.commit('cmd.freeTransform', d);
      if (pop) app.popTool();
      return;
    }
    // type layers in a group stay type: their text is transformed, as a type layer's own is
    const texts = this.items.filter(it => it.kind === 'content' && it.layer.kind === 'text' && it.layer.text);
    const MT = texts.length ? this.affineMatrix() : null;
    if (texts.length && !MT) { this.askRasterize(texts.map(it => it.layer), d, pop, leaving); return; }
    this.active = false;
    this.removePreview();
    const affine = !!this.aff;
    const M = affine ? this.matrix() : null;
    const hInv = affine ? null : homography(this.quad, rectQuad(this.B));
    /** `inPicture`: only the part over the picture is needed (a selection's mask) */
    const xform = (src: HTMLCanvasElement, sx: number, sy: number, fill: 0 | 255, inPicture = false): { c: HTMLCanvasElement; x: number; y: number } => {
      const corners = rectQuad({ x: sx, y: sy, w: src.width, h: src.height });
      const dq = affine ? corners.map(p => new DOMPoint(p.x, p.y).matrixTransform(M!)) : corners.map(p => applyH(this.hom(), p.x, p.y));
      let r = quadBounds(dq);
      if (fill === 255) r = unionRect(r, { x: 0, y: 0, w: d.width, h: d.height });
      if (inPicture) {
        const x0 = Math.max(r.x, 0), y0 = Math.max(r.y, 0);
        r = { x: x0, y: y0, w: Math.max(1, Math.min(r.x + r.w, d.width) - x0), h: Math.max(1, Math.min(r.y + r.h, d.height) - y0) };
      }
      let c: HTMLCanvasElement;
      if (affine) {
        c = createCanvas(r.w, r.h);
        const g = ctx2d(c);
        // (pixel for pixel: nothing to smooth)
        g.imageSmoothingEnabled = !exact;
        g.imageSmoothingQuality = 'high';
        g.setTransform(new DOMMatrix().translate(-r.x, -r.y).multiply(M!).translate(sx, sy));
        g.drawImage(src, 0, 0);
      } else c = warp(src, sx, sy, hInv!, r);
      if (fill === 255) {
        // revealed area outside the transformed mask
        const w = createCanvas(r.w, r.h), g = ctx2d(w);
        g.fillStyle = '#fff'; g.fillRect(0, 0, r.w, r.h);
        g.globalCompositeOperation = 'destination-out';
        g.beginPath(); dq.forEach((p, i) => (i ? g.lineTo(p.x - r.x, p.y - r.y) : g.moveTo(p.x - r.x, p.y - r.y))); g.closePath(); g.fill();
        g.globalCompositeOperation = 'source-over';
        g.drawImage(c, 0, 0);
        c = w;
      }
      return { c, x: r.x, y: r.y };
    };
    for (const it of this.items) {
      if (it.kind === 'sel') {
        const res = xform(it.src, 0, 0, 0, true);
        const m = createCanvas(d.width, d.height);
        ctx2d(m).drawImage(res.c, res.x, res.y);
        d.selection = Selection.fromMask(m);
        continue;
      }
      if (it.kind === 'maskFloat') {
        // the rest, then the transformed piece over it (the mask grows to hold it), and the selection with it
        const mi = this.maskInfo!, m = mi.m;
        const res = xform(it.src, it.sx, it.sy, 0), cov = xform(mi.cov, it.sx, it.sy, 0);
        m.replace(mi.rest, m.x, m.y);
        m.ensureCovers({ x: res.x, y: res.y, w: res.c.width, h: res.c.height });
        const g = m.ctx, at = { x: cov.x, y: cov.y, w: cov.c.width, h: cov.c.height };
        g.globalCompositeOperation = 'destination-out';
        g.drawImage(cov.c, cov.x - m.x, cov.y - m.y);
        g.globalCompositeOperation = 'source-over';
        // (cleared once where the piece's places overlap, see clearOnce)
        this.clearOnce(cg => cg.drawImage(cov.c, cov.x, cov.y), at, at);
        g.globalCompositeOperation = 'lighter';
        g.drawImage(res.c, res.x - m.x, res.y - m.y);
        g.globalCompositeOperation = 'source-over';
        // (the piece's coverage is the selection's, transformed: past the picture's edges too, as a move keeps it)
        if (mi.sel) d.selection = Selection.fromPiece({ mask: cov.c, x: cov.x, y: cov.y }, d.width, d.height);
      } else if (it.kind === 'float') {
        const fl = it.layer;
        const res = xform(it.src, it.sx, it.sy, 0);
        fl.content.ensureCovers({ x: res.x, y: res.y, w: res.c.width, h: res.c.height });
        fl.content.ctx.drawImage(res.c, res.x - fl.x, res.y - fl.y);
        fl.content.markDirty();
      } else if (MT && texts.includes(it)) transformText(it.layer, MT);
      else if (it.surface) {
        const res = xform(it.src, it.sx, it.sy, it.surface.fill);
        it.surface.replace(res.c, res.x, res.y);
      }
      it.layer.touch();
    }
    // the selection the pixels were lifted with, transformed with them: past the picture's edges too (kept there, as a
    // move keeps it, so that moved back it comes back whole), unless that would be larger than a canvas holds
    if (this.floatSel) {
      const sp = this.floatSel.piece(), corners = rectQuad({ x: sp.x, y: sp.y, w: sp.mask.width, h: sp.mask.height });
      const r = quadBounds(affine ? corners.map(p => new DOMPoint(p.x, p.y).matrixTransform(M!)) : corners.map(p => applyH(this.hom(), p.x, p.y)));
      if (!docSizeProblem(r.w, r.h, { width: MAX_CANVAS_SIDE, height: MAX_CANVAS_SIDE })) {
        const res = xform(sp.mask, sp.x, sp.y, 0);
        d.selection = Selection.fromPiece({ mask: res.c, x: res.x, y: res.y }, d.width, d.height);
      } else {
        const sres = xform(this.floatSel.mask, 0, 0, 0, true);
        const m = createCanvas(d.width, d.height);
        ctx2d(m).drawImage(sres.c, sres.x, sres.y);
        d.selection = Selection.fromMask(m);
      }
    }
    this.items = [];
    app.hideSelection = false;
    app.commit(this.selOnly ? 'cmd.transformSel' : 'cmd.freeTransform', d);
    // (a closed picture is not kept in memory by the tool)
    this.doc = null; this.floats = []; this.floatSel = null; this.maskInfo = null;
    if (pop) app.popTool();
  }

  /** Distort / perspective cannot be expressed by type: ask, like a pixel operation would; rasterized, applied again. */
  private askRasterize(layers: Layer[], d: Doc, pop: boolean, leaving: boolean) {
    this.asking = true;
    confirmDialog(t(layers.length > 1 ? 'app.rasterizeAskMany' : 'app.rasterizeAsk'), t('cmd.rasterize')).then(ok => {
      this.asking = false;
      if (!this.active) return;
      // declined after another picture or tool was chosen (the transform was being applied on leaving it):
      // as Escape, rather than left half done with nothing to finish it
      if (!ok) { if (app.doc !== d || app.tool !== this) this.cancel(); return; }
      for (const l of layers) { l.kind = 'raster'; l.text = null; }
      this.textLayer = null;
      this.apply(pop, leaving);
    });
  }

  /**
   * Why the transform cannot be applied (said to the user, as Image Size says it), or null: a layer or mask would
   * come out larger than a canvas holds. (A selection is only kept over the picture: never larger than it.)
   */
  private sizeProblem(d: Doc): string | null {
    const M = this.aff ? this.matrix() : null, h = M ? null : this.hom();
    for (const it of this.items) {
      if (it.kind === 'sel') continue;
      const corners = rectQuad({ x: it.sx, y: it.sy, w: it.src.width, h: it.src.height });
      let r = quadBounds(M ? corners.map(p => new DOMPoint(p.x, p.y).matrixTransform(M)) : corners.map(p => applyH(h!, p.x, p.y)));
      if (it.surface?.fill === 255) r = unionRect(r, { x: 0, y: 0, w: d.width, h: d.height });
      // (a piece cut from a selection goes back into its layer, which grows to hold it)
      if (it.kind === 'float') { const c = it.layer.content; r = unionRect(r, { x: c.x, y: c.y, w: c.w, h: c.h }); }
      if (it.kind === 'maskFloat' && it.surface) r = unionRect(r, it.surface.bounds());
      // (a canvas's own limits, not a new picture's: a picture opened wider than a new one may be is still transformed)
      const why = docSizeProblem(r.w, r.h, { width: MAX_CANVAS_SIDE, height: MAX_CANVAS_SIDE });
      if (why) return why;
    }
    return null;
  }

  /** The box is where it began: not moved, scaled, turned, flipped or distorted. */
  private unchanged(): boolean {
    const r = rectQuad(this.B);
    return this.quad.every((p, i) => Math.abs(p.x - r[i].x) < 1e-6 && Math.abs(p.y - r[i].y) < 1e-6);
  }

  cancel() {
    if (!this.active) return;
    this.drop();
    if (app.tool === this) app.popTool();
  }

  /** Everything put back as it was before the transform began. */
  private drop() {
    this.active = false;
    this.asking = false;
    this.removePreview();
    // (a picture not shown any more, the Compare partner: drawn anew when it is)
    if (this.doc && this.doc !== app.doc) this.doc.invalidate();
    for (const fi of this.floats) {
      fi.layer.content.replace(fi.backup, fi.bx, fi.by);
      fi.layer.content.dirty = 'all';
      fi.layer.touch();
    }
    // (the mask as it was, exactly)
    if (this.maskInfo) {
      const mi = this.maskInfo;
      mi.m.replace(mi.was, mi.wx, mi.wy);
      mi.layer.touch();
    }
    this.doc = null; this.floats = []; this.floatSel = null; this.maskInfo = null;
    this.items = [];
    app.hideSelection = false;
    app.update('canvas', 'overlay');
  }

  deactivate() { if (this.active) this.apply(false, true); }
  /** leaving the picture or running a command applies the transform, as Enter does */
  finish() { if (this.active) this.apply(true, true); }
  busy() { return this.active; }

  /* ---------------- interaction ---------------- */
  private handlePoints(): P[] {
    const q = this.quad;
    const mid = (a: P, b: P) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    return [q[0], mid(q[0], q[1]), q[1], mid(q[1], q[2]), q[2], mid(q[2], q[3]), q[3], mid(q[3], q[0])];
  }

  private hit(e: PointerPosition): { kind: 'handle'; h: number } | { kind: 'move' } | { kind: 'rotate' } {
    const v = app.viewport;
    const hp = this.handlePoints().map(p => v.toScreen(p.x, p.y));
    for (let i = 0; i < hp.length; i++) if (Math.hypot(hp[i].x - e.sx, hp[i].y - e.sy) < 8) return { kind: 'handle', h: i };
    if (pointInPoly({ x: e.x, y: e.y }, this.quad)) return { kind: 'move' };
    return { kind: 'rotate' };
  }

  // Keyboard nudges, zoom and a new transform can all change the hit under a stationary pointer.
  cursorAt(e: PointerPosition): string {
    if (!this.active) return 'default';
    if (this.drag) return this.cursor;
    const h = this.hit(e);
    let c = 'default';
    if (h.kind === 'move') c = 'move';
    else if (h.kind === 'rotate') c = ROTATE_CURSOR;
    else {
      const hp = this.handlePoints();
      const center = { x: (this.quad[0].x + this.quad[2].x) / 2, y: (this.quad[0].y + this.quad[2].y) / 2 };
      const p = hp[h.h];
      const ang = ((Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI + 360) % 180;
      c = ang < 22.5 || ang >= 157.5 ? 'ew-resize' : ang < 67.5 ? 'nwse-resize' : ang < 112.5 ? 'ns-resize' : 'nesw-resize';
      // type is not distorted (it would stop being type): Ctrl on a corner of a type layer still scales
      if (e.ctrl && !(this.textLayer && h.h % 2 === 0)) c = 'crosshair';
    }
    return c;
  }

  down(e: PEvent) {
    if (!this.active) return;
    this.cursor = this.cursorAt(e);
    const h = this.hit(e);
    // type layers: no distort / perspective on corners (Ctrl on a side handle still skews, which stays affine)
    const noDistort = !!this.textLayer && h.kind === 'handle' && h.h % 2 === 0;
    this.drag = {
      kind: h.kind, h: h.kind === 'handle' ? h.h : undefined, start: { x: e.x, y: e.y },
      quad: this.quad.map(p => ({ ...p })) as Quad, aff: this.aff ? { ...this.aff } : null,
      ctrl: e.ctrl && !noDistort, perspective: e.ctrl && e.alt && e.shift && !noDistort,
      // the edges and centres of the other layers, the picture's and the guides (the layers being transformed are
      // not among them; a selection being transformed sticks to every layer)
      targets: h.kind !== 'rotate' && snapEnabled() ? collectTargets(this.selOnly ? null : new Set(this.items.map(it => it.layer)), true) : null,
    };
  }

  move(e: PEvent) {
    const dr = this.drag;
    if (!dr) return;
    let dx = e.x - dr.start.x, dy = e.y - dr.start.y;
    // the box sticks to the targets as a layer dragged with the Move tool does; Ctrl moves or scales it freely
    const snap = dr.targets && !e.ctrl ? dr.targets : null;
    clearSmart();
    if (dr.kind === 'move') {
      if (snap) { const s = snapRect(exactBounds(dr.quad, dx, dy), snap); dx += s.dx; dy += s.dy; }
      // a box only moved keeps to whole pixels, as a layer moved with the Move tool (the preview is what applies)
      if (this.aff && dr.aff && this.wholeShift(dr.aff)) {
        const o = this.shift(dr.aff);
        dx = Math.round(o.x + dx) - o.x; dy = Math.round(o.y + dy) - o.y;
      }
      this.quad = dr.quad.map(p => ({ x: p.x + dx, y: p.y + dy })) as Quad;
      if (this.aff && dr.aff) { this.aff.cx = dr.aff.cx + dx; this.aff.cy = dr.aff.cy + dy; }
    } else if (dr.kind === 'rotate') {
      const c = dr.aff ? { x: dr.aff.cx, y: dr.aff.cy } : { x: (dr.quad[0].x + dr.quad[2].x) / 2, y: (dr.quad[0].y + dr.quad[2].y) / 2 };
      let da = Math.atan2(e.y - c.y, e.x - c.x) - Math.atan2(dr.start.y - c.y, dr.start.x - c.x);
      if (dr.aff && this.aff) {
        let r = dr.aff.rot + da;
        if (e.shift) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
        this.aff.rot = r;
        this.quad = this.quadFromAffine(this.aff);
      } else {
        if (e.shift) da = Math.round(da / (Math.PI / 12)) * (Math.PI / 12);
        const cs = Math.cos(da), sn = Math.sin(da);
        this.quad = dr.quad.map(p => ({ x: c.x + (p.x - c.x) * cs - (p.y - c.y) * sn, y: c.y + (p.x - c.x) * sn + (p.y - c.y) * cs })) as Quad;
      }
    } else {
      const hi = dr.h!;
      const corner = hi % 2 === 0;
      const qi = [0, -1, 1, -1, 2, -1, 3, -1][hi];
      if (!this.aff && corner && this.textLayer) {
        // type after a skew: scale the parallelogram from the opposite corner (stays affine)
        const q = dr.quad.map(p => ({ ...p })) as Quad;
        const o = q[(qi + 2) % 4], n1 = q[(qi + 1) % 4], n2 = q[(qi + 3) % 4];
        const ux = n1.x - o.x, uy = n1.y - o.y, vx = n2.x - o.x, vy = n2.y - o.y;
        const px = q[qi].x + dx - o.x, py = q[qi].y + dy - o.y;
        const det = ux * vy - uy * vx;
        if (Math.abs(det) > 1e-6) {
          let s = (px * vy - py * vx) / det, tt = (ux * py - uy * px) / det;
          if (!e.shift) { const m = (s + tt) / 2; s = tt = m; }
          q[(qi + 1) % 4] = { x: o.x + ux * s, y: o.y + uy * s };
          q[(qi + 3) % 4] = { x: o.x + vx * tt, y: o.y + vy * tt };
          q[qi] = { x: o.x + ux * s + vx * tt, y: o.y + uy * s + vy * tt };
          this.quad = q;
        }
      } else if (dr.ctrl || !this.aff) {
        // distort / skew / perspective — free quad
        this.aff = null;
        const q = dr.quad.map(p => ({ ...p })) as Quad;
        if (corner) {
          if (dr.perspective) {
            // move the neighbouring corner on the same edge in the opposite direction
            const horiz = Math.abs(dx) > Math.abs(dy);
            const nb = horiz ? [1, 0, 3, 2][qi] : [3, 2, 1, 0][qi];
            q[qi] = { x: q[qi].x + (horiz ? dx : 0), y: q[qi].y + (horiz ? 0 : dy) };
            q[nb] = { x: q[nb].x - (horiz ? dx : 0), y: q[nb].y - (horiz ? 0 : dy) };
          } else {
            // a corner dragged on its own sticks each way (a distort is begun with Ctrl: it sticks once Ctrl is let go)
            const c = { x: q[qi].x + dx, y: q[qi].y + dy };
            q[qi] = snap ? snapPointTo(c.x, c.y, snap) : c;
          }
        } else {
          const edge = [[0, 1], [1, 2], [2, 3], [3, 0]][(hi - 1) / 2];
          for (const k of edge) q[k] = { x: q[k].x + dx, y: q[k].y + dy };
        }
        this.quad = q;
      } else {
        const proportional = (corner || keepRatio()) && !e.shift;
        const anchor = this.scaleAffine(dr.aff!, HANDLES[hi], { x: e.x, y: e.y }, proportional, e.alt);
        this.quad = this.quadFromAffine(this.aff);
        if (snap) this.snapScale(snap, hi, anchor, proportional, e.alt);
      }
    }
    this.redraw('options');
  }

  /** Scale from a handle dragged to p; returns the point that stays (the opposite handle, or the centre). */
  private scaleAffine(a0: Affine, [hx, hy]: [number, number], p: P, proportional: boolean, fromCenter: boolean): P {
    const ex = { x: Math.cos(a0.rot), y: Math.sin(a0.rot) }, ey = { x: -Math.sin(a0.rot), y: Math.cos(a0.rot) };
    const W = this.B.w * a0.sx, Hh = this.B.h * a0.sy;
    const anchor = fromCenter ? { x: a0.cx, y: a0.cy }
      : { x: a0.cx - ex.x * hx * W / 2 - ey.x * hy * Hh / 2, y: a0.cy - ex.y * hx * W / 2 - ey.y * hy * Hh / 2 };
    const d = { x: p.x - anchor.x, y: p.y - anchor.y };
    const lx = d.x * ex.x + d.y * ex.y, ly = d.x * ey.x + d.y * ey.y;
    const f = fromCenter ? 2 : 1;
    let W2 = W, H2 = Hh;
    if (proportional) {
      const hv = { x: hx * W / f, y: hy * Hh / f };
      const k = (lx * hv.x + ly * hv.y) / (hv.x * hv.x + hv.y * hv.y || 1);
      W2 = W * k; H2 = Hh * k;
    } else {
      if (hx) W2 = (f * lx) / hx;
      if (hy) H2 = (f * ly) / hy;
    }
    if (Math.abs(W2) < 1) W2 = Math.sign(W2 || 1);
    if (Math.abs(H2) < 1) H2 = Math.sign(H2 || 1);
    const c = fromCenter ? anchor : { x: anchor.x + ex.x * hx * W2 / 2 + ey.x * hy * H2 / 2, y: anchor.y + ex.y * hx * W2 / 2 + ey.y * hy * H2 / 2 };
    this.aff = { cx: c.x, cy: c.y, sx: W2 / this.B.w, sy: H2 / this.B.h, rot: a0.rot };
    return anchor;
  }

  /**
   * A handle dragged on a box that is square to the picture (not turned, or by quarter turns): the edges it moves
   * stick to the targets, as a moved layer's edges do (a corner's both ways, a side's one way, both opposite edges
   * with Alt). In proportion the nearer one sets the size and the other way follows. The lines shown are the
   * targets the moved edges then lie on.
   */
  private snapScale(t: Targets, hi: number, A: P, proportional: boolean, fromCenter: boolean) {
    const f = this.aff;
    if (!f) return;
    const cs = Math.cos(f.rot), sn = Math.sin(f.rot);
    if (Math.abs(cs * sn) > 1e-6) return;
    /** the edges the handle moves, each way */
    const moved = () => {
      const h = this.handlePoints()[hi];
      const xs: number[] = [], ys: number[] = [];
      if (Math.abs(h.x - A.x) > 1e-6) { xs.push(h.x); if (fromCenter) xs.push(2 * A.x - h.x); }
      if (Math.abs(h.y - A.y) > 1e-6) { ys.push(h.y); if (fromCenter) ys.push(2 * A.y - h.y); }
      return { xs, ys };
    };
    const T = tol();
    /** the nearest target within reach: d, how far the edge goes; m, by how much the size changes for it */
    const nearest = (vals: number[], targets: number[], a: number) => {
      let b: { d: number; m: number } | null = null;
      for (const v of vals) for (const tt of targets) {
        const d = tt - v, m = (tt - a) / (v - a);
        if (Math.abs(d) <= T && m > 0 && (!b || Math.abs(d) < Math.abs(b.d))) b = { d, m };
      }
      return b;
    };
    const e0 = moved();
    const bx = nearest(e0.xs, t.xs, A.x), by = nearest(e0.ys, t.ys, A.y);
    if (!bx && !by) return;
    let mx = bx?.m ?? 1, my = by?.m ?? 1;
    if (proportional) mx = my = bx && (!by || Math.abs(bx.d) <= Math.abs(by.d)) ? bx.m : by!.m;
    // (turned a quarter, the box's width runs along the picture's height)
    const quarter = Math.abs(sn) > 0.5;
    f.sx *= quarter ? my : mx; f.sy *= quarter ? mx : my;
    f.cx = A.x + (f.cx - A.x) * mx; f.cy = A.y + (f.cy - A.y) * my;
    this.quad = this.quadFromAffine(f);
    const e1 = moved();
    for (const v of e1.xs) { const x = t.xs.find(tt => Math.abs(tt - v) < 1e-3); if (x !== undefined) smartLines.push({ x }); }
    for (const v of e1.ys) { const y = t.ys.find(tt => Math.abs(tt - v) < 1e-3); if (y !== undefined) smartLines.push({ y }); }
  }

  up() {
    if (!this.drag) return;
    this.drag = null;
    clearSmart();
    app.update('overlay');
    // a free quad that is still a parallelogram can go back to affine mode — keep free for simplicity
    if (!this.aff && isParallelogram(this.quad)) { /* stays free */ }
  }

  dblclick(e: PEvent) { if (this.active && pointInPoly({ x: e.x, y: e.y }, this.quad)) this.apply(); }

  keydown(e: KeyboardEvent) {
    if (!this.active) return false;
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { this.cancel(); return true; }
    const n = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0;
    const dy = e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0;
    if (dx || dy) {
      this.quad = this.quad.map(p => ({ x: p.x + dx, y: p.y + dy })) as Quad;
      if (this.aff) { this.aff.cx += dx; this.aff.cy += dy; }
      this.redraw('overlay');
      return true;
    }
    return false;
  }

  overlay(g: CanvasRenderingContext2D) {
    if (!this.active || app.doc !== this.doc) return;
    const v = app.viewport;
    const q = this.quad.map(p => v.toScreen(p.x, p.y));
    g.save();
    if (this.selOnly) {
      g.save(); g.beginPath(); q.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath();
      g.setLineDash([4, 4]); g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke(); g.restore();
    }
    g.beginPath();
    q.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.closePath();
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 3; g.stroke();
    g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
    for (const p of this.handlePoints().map(pp => v.toScreen(pp.x, pp.y))) {
      g.fillStyle = '#fff';
      g.fillRect(Math.round(p.x) - 3.5, Math.round(p.y) - 3.5, 7, 7);
      g.strokeStyle = 'rgba(0,0,0,0.7)'; g.lineWidth = 1;
      g.strokeRect(Math.round(p.x) - 3.5, Math.round(p.y) - 3.5, 7, 7);
    }
    const c = v.toScreen((this.quad[0].x + this.quad[2].x) / 2, (this.quad[0].y + this.quad[2].y) / 2);
    g.beginPath(); g.arc(c.x, c.y, 3, 0, Math.PI * 2); g.strokeStyle = '#fff'; g.stroke();
    g.restore();
  }

  options() {
    const a = this.aff;
    const els: (HTMLElement | null)[] = [];
    if (a) {
      const pct = (s: number) => Math.round(s * 1000) / 10;
      /** W or H typed (or dragged on its label); with «Keep proportions» the other one follows, its sign kept */
      const scale = (axis: 'sx' | 'sy', v: number, fin: boolean) => {
        const f = this.aff;
        if (!f) return;
        const s = v / 100 || 0.001;
        if (keepRatio()) {
          const other = axis === 'sx' ? 'sy' : 'sx';
          // (kept within the fields' range, ±10000 %)
          f[other] = Math.sign(f[other]) * Math.min(100, Math.abs(f[other] * s / f[axis]));
          (other === 'sx' ? wField : hField).set(pct(f[other]));
        }
        f[axis] = s;
        this.quad = this.quadFromAffine(f);
        this.redraw();
        if (fin) app.update('options');
      };
      const wField = numberField({ label: 'W', value: pct(a.sx), min: -10000, max: 10000, step: 0.1, unit: '%', width: 50, onChange: (v, fin) => scale('sx', v, fin) });
      const hField = numberField({ label: 'H', value: pct(a.sy), min: -10000, max: 10000, step: 0.1, unit: '%', width: 50, onChange: (v, fin) => scale('sy', v, fin) });
      const link = iconButton('link', t('opt.keepRatio'), () => {
        const on = !keepRatio();
        app.settings.transformKeepRatio = on;
        app.saveSettings();
        link.classList.toggle('on', on);
      }, 'toggle' + (keepRatio() ? ' on' : ''));
      els.push(
        wField, link, hField,
        numberField({ label: t('opt.angle'), value: Math.round(a.rot * 1800 / Math.PI) / 10, min: -360, max: 360, step: 0.1, unit: '°', width: 44, onChange: v => { if (!this.aff) return; this.aff.rot = v * Math.PI / 180; this.quad = this.quadFromAffine(this.aff); this.redraw(); } }),
        sep(),
        iconButton('flipH', t('cmd.flipLayerH'), () => { if (!this.aff) return; this.aff.sx = -this.aff.sx; this.quad = this.quadFromAffine(this.aff); this.redraw('options'); }),
        iconButton('flipV', t('cmd.flipLayerV'), () => { if (!this.aff) return; this.aff.sy = -this.aff.sy; this.quad = this.quadFromAffine(this.aff); this.redraw('options'); }),
      );
    } else {
      els.push(span(t('opt.distortMode')));
    }
    els.push(sep(), span(t('hint.transformKeys')));
    els.push(endGroup(textButton(t('dlg.cancel'), () => this.cancel()), textButton(t('opt.apply'), () => this.apply(), true)));
    return els;
  }
}

/** Affine pixel transform of a surface canvas living at (sx, sy); masks (fill 255) keep white outside. */
function transformPixels(src: HTMLCanvasElement, sx: number, sy: number, M: DOMMatrix, fill: 0 | 255, d: { width: number; height: number }) {
  const corners = rectQuad({ x: sx, y: sy, w: src.width, h: src.height }).map(p => new DOMPoint(p.x, p.y).matrixTransform(M));
  let r = quadBounds(corners);
  if (fill === 255) r = unionRect(r, { x: 0, y: 0, w: d.width, h: d.height });
  const c = createCanvas(r.w, r.h);
  const g = ctx2d(c);
  if (fill === 255) {
    g.fillStyle = '#fff'; g.fillRect(0, 0, r.w, r.h);
    g.globalCompositeOperation = 'destination-out';
    g.beginPath(); corners.forEach((p, i) => (i ? g.lineTo(p.x - r.x, p.y - r.y) : g.moveTo(p.x - r.x, p.y - r.y))); g.closePath(); g.fill();
    g.globalCompositeOperation = 'source-over';
  }
  g.imageSmoothingQuality = 'high';
  g.setTransform(new DOMMatrix().translate(-r.x, -r.y).multiply(M).translate(sx, sy));
  g.drawImage(src, 0, 0);
  return { c, x: r.x, y: r.y };
}

/** The quad's bounds moved by (dx, dy), exact (quadBounds rounds them out to whole pixels). */
function exactBounds(q: Quad, dx: number, dy: number): Rect {
  const xs = q.map(p => p.x + dx), ys = q.map(p => p.y + dy);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function span(text: string) { const s = document.createElement('span'); s.className = 'muted sm'; s.textContent = text; return s; }
export function spacer() { const s = document.createElement('div'); s.style.flex = '1'; return s; }
/** Buttons at the right end of the options bar, kept together: should the bar wrap, they go to the next row as one. */
export function endGroup(...els: HTMLElement[]) { const s = document.createElement('div'); s.className = 'opt-end'; s.append(...els); return s; }
export function textButton(text: string, onClick: () => void, primary = false) {
  const b = document.createElement('button');
  b.className = 'btn sm' + (primary ? ' primary' : '');
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}
