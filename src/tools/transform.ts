import { app } from '../app';
import { t } from '../i18n';
import { Tool, PEvent } from './tool';
import { Layer, LayerMask, Surface } from '../core/layer';
import { maskCanvas, maskContentBounds } from '../core/maskpixels';
import { Selection } from '../core/selection';
import { createCanvas, ctx2d, cloneCanvas, Rect, alphaBounds, rectUnion, rectIntersect, readPixels, el } from '../core/util';
import { previews } from '../core/render';
import { layerBounds } from '../core/ops';
import { P, Quad, homography, applyH, rectQuad, quadBounds, pointInPoly, isParallelogram, warp, drawMesh, H } from '../core/geom';
import { numberField, iconButton, sep } from '../ui/controls';
import { toast, confirmDialog } from '../ui/dialog';
import { transformText } from '../core/text';
import { docSizeProblem } from '../ui/docdialogs';
import { snapScene, snapBox, snapPointIn, showHints, clearSmart, snapEnabled, tol, Scene } from '../core/snap';
import { sideTargets, snapHints } from '../core/snapgeometry';
import type { Doc } from '../core/document';
import { withLinked } from '../core/links';
import { Affine, scaleMode, scaleBox, scaleQuad, affineQuad, flipQuad, perspectiveQuad, landingOutline, landsWhole, shapeApplies } from './transformgeometry';
import type { CtxItem } from '../ui/contextmenu';

/**
 * `maskFloat`: the piece of the mask edited that is transformed (see beginMask). `held`: for a layer's mask, where it
 * differs from its value beyond its own area, piece by piece (empty: nowhere), once found (see heldOf).
 */
interface Item { layer: Layer; surface: Surface | null; src: HTMLCanvasElement; sx: number; sy: number; kind: 'content' | 'mask' | 'float' | 'sel' | 'maskFloat'; held?: Rect[] }
/**
 * What a handle dragged does: it scales the box ('free': the ordinary transform), or, chosen with the options bar's
 * buttons or the right-click menu, it distorts it ('distort': a corner or a side moves on its own) or changes its
 * perspective ('perspective': a corner moves along a side of the box and the corner at that side's other end the
 * opposite way). In every mode Ctrl held does what Distort does and Ctrl+Alt+Shift what Perspective does.
 */
type Mode = 'free' | 'distort' | 'perspective';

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
  /**
   * The box around what the transformed layers show, before the transform (within B, the box around all their
   * pixels): it is what sticks to the other layers (View → Snap). A photo clipped to a frame and transformed with it
   * counts by the frame, not by its own hidden edges. Null: the same as B.
   */
  private V: Rect | null = null;
  /** The layers V is still to be found for, on the first press that sticks (see findV): the transform begins reading no other layer. */
  private vDue: ReadonlySet<Layer> | null = null;
  private quad: Quad = rectQuad({ x: 0, y: 0, w: 1, h: 1 });
  private aff: Affine | null = null;
  /** see Mode; chosen for one transform: the next one begins as the ordinary one */
  private mode: Mode = 'free';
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
    /**
     * the last pointer event of the drag: a key pressed or let go applies to it at once (see keyChanged); null till the
     * pointer moves (a key pressed while a handle is only held changes nothing)
     */
    last: PEvent | null;
    /** what the box sticks to while moved or scaled (View → Snap): null while turned, or with snapping off */
    scene: Scene | null;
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
    this.mode = 'free';
    this.drag = null;
    this.V = null;
    this.vDue = null;
    if (selOnly) {
      if (!d.selection) return false;
      this.items.push({ layer: d.root, surface: null, src: d.selection.mask, sx: 0, sy: 0, kind: 'sel' });
      this.B = { ...d.selection.bounds };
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
      // (found on the first press that drags with View → Snap on, with the masks, off for the preview, on again for
      // the moment: findV; the box shown, typed sizes, flips and arrow keys need no other layer)
      this.vDue = new Set(tops);
      if (tops.length === 1 && tops[0].kind === 'text') this.textLayer = tops[0];
      for (const x of tops) this.addWhole(x);
    }
    // masks are hidden while the preview is shown
    for (const it of this.items) if (it.kind === 'mask' && it.layer.mask) { this.maskStates.push({ s: it.layer, enabled: it.layer.mask.enabled }); it.layer.mask.enabled = false; }
    const B = this.B;
    this.aff = { cx: B.x + B.w / 2, cy: B.y + B.h / 2, sx: 1, sy: 1, rot: 0 };
    this.quad = this.quadFromAffine(this.aff);
    this.active = true;
    // the selection's outline is not drawn while the box is: the box is the selection's frame (Transform Selection),
    // or goes around what is taken from it, and the outline would stay behind where the pixels were. It is back, as
    // the selection then is, once the transform is applied or dropped (apply, drop)
    app.hideSelection = d.selection ? d : null;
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
      // took half a second on a large mask). Over where it lands as applied, the near side of the line where the
      // perspective turns over only (in a box pushed in, a band around the box is not hidden then shown again)
      const B = this.B, q = rectIntersect(this.landing(this.doc ?? app.doc!, it.src, it.sx, it.sy, true).r, m.bounds());
      if (q) {
        const inv = homography(this.quad, rectQuad(B)), k = Math.min(1, Math.sqrt(5e5 / (q.w * q.h)));
        const near = applyH(this.hom(), B.x + B.w / 2, B.y + B.h / 2);
        const [pp, cp] = mi.px ??= [readPixels(it.src, 0, 0, it.src.width, it.src.height), readPixels(mi.cov, 0, 0, mi.cov.width, mi.cov.height)];
        const piece = warp(pp, it.sx, it.sy, inv, q, k, near), cov = warp(cp, it.sx, it.sy, inv, q, k, near);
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

  private quadFromAffine(a: Affine): Quad { return affineQuad(a, this.B.w, this.B.h); }

  private matrix(): DOMMatrix {
    const a = this.aff!, B = this.B;
    return new DOMMatrix().translate(a.cx, a.cy).rotate(a.rot * 180 / Math.PI).scale(a.sx, a.sy).translate(-B.w / 2, -B.h / 2).translate(-B.x, -B.y);
  }

  /** Not scaled, turned by whole quarter turns or not at all (a flip is fine): pixels map one to one once the corners are on whole pixels. */
  private quarterTurn(a: Affine) {
    const k = a.rot / (Math.PI / 2);
    return Math.abs(a.sx) === 1 && Math.abs(a.sy) === 1 && Math.abs(k - Math.round(k)) < 1e-9;
  }

  private hom(): H { return homography(rectQuad(this.B), this.quad); }

  /** An item transformed onto g, in document coordinates (g's own transform maps them to its pixels, see render.ts). */
  private drawItem(g: CanvasRenderingContext2D, it: Item) {
    g.save();
    g.imageSmoothingQuality = 'high';
    if (this.aff) {
      const m = this.matrix().translate(it.sx, it.sy);
      g.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      g.drawImage(it.src, 0, 0);
    } else {
      // (only what is within the box: a layer's canvas may reach far beyond its pixels, past where the perspective
      // turns over, and a mesh over all of it was coarse over the pixels themselves)
      const part = rectIntersect(this.B, { x: it.sx, y: it.sy, w: it.src.width, h: it.src.height }), h = this.hom();
      // (a box no transform makes, see shapeProblem, is not applied: drawn as the mesh makes it, the warp has no numbers)
      if (part && (landsWhole(rectQuad(part), h, { x: this.B.x + this.B.w / 2, y: this.B.y + this.B.h / 2 }) || this.shapeProblem())) {
        drawMesh(g, it.src, it.sx, it.sy, h, 14, { x: part.x - it.sx, y: part.y - it.sy, w: part.w, h: part.h });
      } else if (part) {
        // a box pushed in: that line crosses the pixels, and the mesh drew pieces of them far off, which are
        // not applied. Drawn as it is applied instead (a large one at a reduced size, see warped)
        const w = this.warped(it);
        g.imageSmoothingEnabled = true;
        g.drawImage(w.c, w.r.x, w.r.y, w.r.w, w.r.h);
      }
    }
    g.restore();
  }

  /** An item's pixels as read, and the last result of warped(it), for the box's corners then. */
  private warps = new WeakMap<Item, { px: ImageData; at: string; c: HTMLCanvasElement; r: Rect }>();
  /**
   * An item warped as apply warps it, for the preview: where it lands (see landing), at a reduced size when that is
   * more than about half a million pixels. Worked out again only when the box has changed.
   */
  private warped(it: Item) {
    const at = this.quad.map(p => `${p.x},${p.y}`).join(' '), was = this.warps.get(it);
    if (was?.at === at) return was;
    const px = was?.px ?? readPixels(it.src, 0, 0, it.src.width, it.src.height), B = this.B;
    const r = this.landing(this.doc ?? app.doc!, it.src, it.sx, it.sy, true).r, k = Math.min(1, Math.sqrt(5e5 / (r.w * r.h)));
    const c = warp(px, it.sx, it.sy, homography(this.quad, rectQuad(B)), r, k, applyH(this.hom(), B.x + B.w / 2, B.y + B.h / 2));
    const now = { px, at, c, r };
    this.warps.set(it, now);
    return now;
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
    // a box no transform makes (two corners in one place, squeezed into a line, crossed), or larger than a canvas
    // holds (a layer would come out empty): not applied, the box stays to be changed
    const why = this.shapeProblem() ?? this.sizeProblem(d);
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
      app.hideSelection = null;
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
    const centre = applyH(this.hom(), this.B.x + this.B.w / 2, this.B.y + this.B.h / 2);
    /** `inPicture`: only the part over the picture is needed (a selection's mask) */
    /** `boxed`: the pixels are all within the box (a layer's, a piece cut out); `held`: what a mask holds; see landing */
    const xform = (src: HTMLCanvasElement, sx: number, sy: number, fill: 0 | 255, inPicture = false, boxed = false, held?: Rect[]): { c: HTMLCanvasElement; x: number; y: number } => {
      const { poly: dq, r: r0 } = this.landing(d, src, sx, sy, boxed, held);
      let r = r0;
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
      } else c = warp(src, sx, sy, hInv!, r, 1, centre);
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
        const res = xform(it.src, it.sx, it.sy, 0, false, true), cov = xform(mi.cov, it.sx, it.sy, 0, false, true);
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
        const res = xform(it.src, it.sx, it.sy, 0, false, true);
        fl.content.ensureCovers({ x: res.x, y: res.y, w: res.c.width, h: res.c.height });
        fl.content.ctx.drawImage(res.c, res.x - fl.x, res.y - fl.y);
        fl.content.markDirty();
      } else if (MT && texts.includes(it)) transformText(it.layer, MT);
      else if (it.surface) {
        const res = xform(it.src, it.sx, it.sy, it.surface.fill, false, it.kind === 'content', this.heldOf(it));
        it.surface.replace(res.c, res.x, res.y);
      }
      it.layer.touch();
    }
    // the selection the pixels were lifted with, transformed with them: past the picture's edges too (kept there, as a
    // move keeps it, so that moved back it comes back whole), unless that would be larger than a canvas holds
    if (this.floatSel) {
      const sp = this.floatSel.piece(), r = this.landing(d, sp.mask, sp.x, sp.y, false).r;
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
    app.hideSelection = null;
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
    for (const it of this.items) {
      if (it.kind === 'sel') continue;
      let r = this.landing(d, it.src, it.sx, it.sy, it.kind !== 'mask', this.heldOf(it)).r;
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

  /** Why a distorted box cannot be applied as it is (said to the user), or null: see shapeApplies. */
  private shapeProblem(): string | null {
    if (this.aff) return null;
    const src = rectQuad(this.B);
    return shapeApplies(src, this.quad, this.hom(), homography(this.quad, src)) ? null : t('app.transformShape');
  }

  /** For a layer's mask: where it differs from its value beyond its own area (what it holds), found once; else undefined. */
  private heldOf(it: Item): Rect[] | undefined {
    if (it.kind !== 'mask' || !it.layer.mask) return undefined;
    return it.held ??= maskContentParts(it.layer.mask);
  }

  /**
   * Where a canvas at (sx, sy) lands when the transform is applied: its outline there (`poly`) and the box of whole
   * pixels around it (`r`). Distorted or in perspective, only the part of the canvas that can land is taken. `boxed`
   * (a layer's pixels, a piece cut out: all within the box B): the part within B, since a layer's canvas may reach far
   * beyond its pixels, past the line where the perspective turns over, where its corners went nowhere near (the layer
   * came out empty, or «too large» by many digits). Otherwise (a mask, the selection): all of it when all of it lands
   * and a canvas holds that, else the part on the near side of that line, as far as it lands over the picture or the
   * box, and as far as what a mask holds (`held`, see heldOf) lands (see below).
   * A box pushed in at a corner (B itself does not land whole: the line crosses it) keeps everything to the box, as
   * the pixels are kept: on the near side of the line B lands on an endless area, which would reach to the picture's
   * edges (a selection all the way there, that the box never showed), or to that limit (a mask).
   */
  private landing(d: Doc, src: { width: number; height: number }, sx: number, sy: number, boxed: boolean, held?: Rect[]): { poly: P[]; r: Rect } {
    const whole = { x: sx, y: sy, w: src.width, h: src.height };
    if (this.aff) {
      const M = this.matrix(), poly = rectQuad(whole).map(p => new DOMPoint(p.x, p.y).matrixTransform(M));
      return { poly, r: quadBounds(poly) };
    }
    const h = this.hom(), B = this.B, part = boxed ? rectIntersect(whole, B) : whole, box = quadBounds(this.quad);
    const ref = { x: B.x + B.w / 2, y: B.y + B.h / 2 }, pushed = !landsWhole(rectQuad(B), h, ref);
    // (what a mask holds that lands past the picture and the box is kept, not cut off there)
    if (!boxed && !pushed && landsWhole(rectQuad(whole), h, ref)) {
      const poly = rectQuad(whole).map(p => applyH(h, p.x, p.y)), r = quadBounds(poly);
      if (!docSizeProblem(r.w, r.h, { width: MAX_CANVAS_SIDE, height: MAX_CANVAS_SIDE })) return { poly, r };
    }
    // How far it may land (see landingOutline): what is within B, within the box around the box's corners (all of it
    // does in a box that bulges out everywhere; in one pushed in the line crosses B, and what lands is kept
    // to that box, not painted out to the picture's edges); a mask or the selection, over that box and the picture,
    // unless the box is pushed in. (A box only skewed takes everything along, as an upright one does: nothing of it
    // goes far off.)
    let reach = isParallelogram(this.quad, 1e-6) ? null : boxed || pushed ? box : unionRect(box, { x: 0, y: 0, w: d.width, h: d.height });
    // (a mask whose value all around it crosses that line: what it holds is kept where it lands, past the picture and
    // the box too, piece by piece, so that a piece beyond the line does not take the others with it; only the value
    // around it is cut at the line. A piece that lands whole is kept whole, as far as a canvas holds; one the line
    // crosses, within the picture's own width and height on each side of it (towards the line what lands goes ever
    // farther off), and so is everything when the whole would be more than a canvas holds)
    if (reach && !pushed && held?.length) {
      const near = unionRect(reach, { x: -d.width, y: -d.height, w: 3 * d.width, h: 3 * d.height });
      const fits = (r: Rect) => !docSizeProblem(r.w, r.h, { width: MAX_CANVAS_SIDE, height: MAX_CANVAS_SIDE });
      let grown = reach;
      for (const p of held) {
        const q = rectQuad(p);
        if (landsWhole(q, h, ref)) { grown = unionRect(grown, quadBounds(q.map(p => applyH(h, p.x, p.y)))); continue; }
        const o = landingOutline(q, h, ref, near);
        if (o.length) grown = unionRect(grown, rectIntersect(quadBounds(o), near) ?? grown);
      }
      if (!fits(grown)) grown = rectIntersect(grown, near) ?? reach;
      if (fits(grown)) reach = grown;
    }
    const poly = part ? landingOutline(rectQuad(part), h, ref, reach) : [];
    const r = !poly.length ? null : reach ? rectIntersect(quadBounds(poly), reach) : quadBounds(poly);
    // (nothing lands: a pixel's worth of nothing, where the box is)
    return { poly, r: r ?? { x: Math.floor(this.quad[0].x), y: Math.floor(this.quad[0].y), w: 1, h: 1 } };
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
    app.hideSelection = null;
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

  private hit(e: PEvent): { kind: 'handle'; h: number } | { kind: 'move' } | { kind: 'rotate' } {
    const v = app.viewport;
    const hp = this.handlePoints().map(p => v.toScreen(p.x, p.y));
    for (let i = 0; i < hp.length; i++) if (Math.hypot(hp[i].x - e.sx, hp[i].y - e.sy) < 8) return { kind: 'handle', h: i };
    if (pointInPoly({ x: e.x, y: e.y }, this.quad)) return { kind: 'move' };
    return { kind: 'rotate' };
  }

  hover(e: PEvent) {
    if (!this.active) return;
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
      if (this.handleAction(h.h, e) !== 'scale') c = 'crosshair';
    }
    if (c !== this.cursor) { this.cursor = c; app.viewport.updateCursor(); }
  }

  /**
   * What dragging handle `hi` does, as the drag begins. The keys come first (Ctrl+Alt+Shift: perspective, Ctrl:
   * distort), then the mode chosen. A type layer's corners only scale (no distort / perspective: it would stop being
   * type); Ctrl on its side still skews, which stays affine.
   */
  private handleAction(hi: number, e: Pick<PEvent, 'shift' | 'alt' | 'ctrl'>): 'scale' | 'distort' | 'perspective' {
    if (this.textLayer && hi % 2 === 0) return 'scale';
    if (e.ctrl) return e.alt && e.shift ? 'perspective' : 'distort';
    return this.mode === 'free' ? 'scale' : this.mode;
  }

  down(e: PEvent) {
    if (!this.active) return;
    const h = this.hit(e);
    if (h.kind !== 'rotate' && snapEnabled()) this.findV();
    const act = h.kind === 'handle' ? this.handleAction(h.h, e) : 'scale';
    this.drag = {
      kind: h.kind, h: h.kind === 'handle' ? h.h : undefined, start: { x: e.x, y: e.y },
      quad: this.quad.map(p => ({ ...p })) as Quad, aff: this.aff ? { ...this.aff } : null,
      ctrl: act !== 'scale', perspective: act === 'perspective', last: null,
      // the edges and centres of what the other layers show, the picture's and the guides (the layers being
      // transformed are not among them; a selection being transformed sticks to every layer)
      scene: h.kind !== 'rotate' && snapEnabled() ? snapScene(this.selOnly ? null : new Set(this.items.map(it => it.layer)), this.doc ?? app.doc!).scene : null,
    };
  }

  move(e: PEvent) {
    const dr = this.drag;
    if (!dr) return;
    dr.last = e;
    let dx = e.x - dr.start.x, dy = e.y - dr.start.y;
    // the box sticks to the targets as a layer dragged with the Move tool does; Ctrl moves or scales it freely
    const snap = dr.scene && !e.ctrl ? dr.scene : null;
    clearSmart();
    if (dr.kind === 'move') {
      // (what sticks is what the layers show; equal gaps are offered to a box that stands square to the picture: the
      // gaps beside the corners of a turned one say little)
      const gaps = isSquare(dr.quad);
      // a box only moved, flipped or turned by quarter turns keeps to whole pixels, as a layer moved with the Move tool:
      // its bounds' corner on a whole pixel, as apply puts it (the preview, its lines and gaps are what applies)
      const whole = !!this.aff && !!dr.aff && this.quarterTurn(dr.aff);
      if (snap) { const s = snapBox(this.shownBox(dr.quad, dx, dy), snap, { gaps, whole }); dx += s.dx; dy += s.dy; }
      if (whole) {
        const o = exactBounds(dr.quad, 0, 0);
        dx = Math.round(o.x + dx) - o.x; dy = Math.round(o.y + dy) - o.y;
      }
      if (snap) showHints(this.shownBox(dr.quad, dx, dy), snap, { whole, gaps });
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
      if (dr.ctrl) {
        // distort / skew / perspective — free quad
        this.aff = null;
        let q = dr.quad.map(p => ({ ...p })) as Quad;
        if (corner) {
          // (perspective: along a side of the box, the corner at the side's other end the opposite way)
          if (dr.perspective) q = perspectiveQuad(dr.quad, qi, dx, dy);
          else {
            // a corner dragged on its own sticks each way (a distort is begun with Ctrl: it sticks once Ctrl is let go)
            const c = { x: q[qi].x + dx, y: q[qi].y + dy };
            q[qi] = snap ? snapPointIn(c.x, c.y, snap) : c;
            if (snap) showHints({ x: q[qi].x, y: q[qi].y, w: 0, h: 0 }, snap, { gaps: false, x: ['min'], y: ['min'] });
          }
        } else {
          const edge = [[0, 1], [1, 2], [2, 3], [3, 0]][(hi - 1) / 2];
          for (const k of edge) q[k] = { x: q[k].x + dx, y: q[k].y + dy };
        }
        this.quad = q;
      } else {
        const { proportional, fromCenter } = scaleMode(corner, e.shift, e.alt, keepRatio());
        if (this.aff && dr.aff) {
          const s = scaleBox(dr.aff, this.B.w, this.B.h, HANDLES[hi], { x: e.x, y: e.y }, proportional, fromCenter);
          this.aff = s.aff;
          this.quad = this.quadFromAffine(this.aff);
          if (snap) this.snapScale(snap, hi, s.anchor, proportional, fromCenter);
        } else {
          // a box already skewed or distorted is scaled as it looks (a type layer's after a skew too: it stays affine)
          this.quad = scaleQuad(dr.quad, HANDLES[hi], { x: e.x, y: e.y }, proportional, fromCenter);
        }
      }
    }
    this.redraw('options');
  }

  /**
   * V, on the first press that sticks (View → Snap on, not a turn): found with the layers' masks on again for the moment
   * (they are off for the preview), as they were when it began.
   */
  private findV() {
    const due = this.vDue;
    if (!due) return;
    this.vDue = null;
    for (const m of this.maskStates) m.s.mask!.enabled = m.enabled;
    try { this.V = snapScene(due, this.doc ?? app.doc!).moved; } finally { for (const m of this.maskStates) m.s.mask!.enabled = false; }
  }

  /**
   * The box around what the transformed layers show (see V), as the box `q`, moved by (dx, dy), places it: exact, not
   * rounded to whole pixels.
   */
  private shownBox(q: Quad, dx = 0, dy = 0): Rect {
    const B = this.B, V = this.V;
    if (!V || !B.w || !B.h || (V.x === B.x && V.y === B.y && V.w === B.w && V.h === B.h)) return exactBounds(q, dx, dy);
    const h = homography(rectQuad(B), q);
    return exactBounds(rectQuad(V).map(p => applyH(h, p.x, p.y)) as Quad, dx, dy);
  }

  /**
   * A handle dragged on a box that is square to the picture (not turned, or by quarter turns): the edges it moves
   * stick as a moved layer's do, to the lines of the scene and to the places where the gap beside the edge equals
   * another (a corner's both ways, a side's one way, both opposite edges with Alt). The edges are those of what the
   * layers show (see V). In proportion the nearer place sets the size and the other way follows. The hints shown are
   * what then holds for the moved edges.
   */
  private snapScale(scene: Scene, hi: number, A: P, proportional: boolean, fromCenter: boolean) {
    const f = this.aff;
    if (!f) return;
    const cs = Math.cos(f.rot), sn = Math.sin(f.rot);
    if (Math.abs(cs * sn) > 1e-6) return;
    const h = this.handlePoints()[hi];
    /** the sides the handle moves, each way */
    const sides = (hv: number, a: number): ('min' | 'max')[] => (Math.abs(hv - a) <= 1e-6 ? [] : fromCenter ? ['min', 'max'] : [hv > a ? 'max' : 'min']);
    const sx = sides(h.x, A.x), sy = sides(h.y, A.y);
    const T = tol(), b0 = this.shownBox(this.quad);
    /** the nearest place within reach: d, how far the edge goes; m, by how much the size changes for it */
    const nearest = (ax: 'x' | 'y', list: ('min' | 'max')[], a: number) => {
      let b: { d: number; m: number } | null = null;
      for (const side of list) {
        const v = ax === 'x' ? (side === 'min' ? b0.x : b0.x + b0.w) : (side === 'min' ? b0.y : b0.y + b0.h);
        if (Math.abs(v - a) <= 1e-6) continue;
        for (const tt of sideTargets(b0, ax, side, scene, { tol: T, gaps: true, own: !fromCenter })) {
          const d = tt - v, m = (tt - a) / (v - a);
          if (Math.abs(d) <= T && m > 0 && (!b || Math.abs(d) < Math.abs(b.d))) b = { d, m };
        }
      }
      return b;
    };
    const bx = nearest('x', sx, A.x), by = nearest('y', sy, A.y);
    if (bx || by) {
      let mx = bx?.m ?? 1, my = by?.m ?? 1;
      /** the ways whose place set the size */
      const set = { x: !!bx, y: !!by };
      if (proportional) {
        const byX = !!bx && (!by || Math.abs(bx.d) <= Math.abs(by.d));
        mx = my = byX ? bx!.m : by!.m;
        set.x = byX; set.y = !byX;
      }
      const f0 = { ...f };
      const put = () => {
        Object.assign(f, f0);
        // (turned a quarter, the box's width runs along the picture's height)
        const quarter = Math.abs(sn) > 0.5;
        f.sx *= quarter ? my : mx; f.sy *= quarter ? mx : my;
        f.cx = A.x + (f.cx - A.x) * mx; f.cy = A.y + (f.cy - A.y) * my;
        this.quad = this.quadFromAffine(f);
      };
      put();
      // A gap the edge was put at may be gone where the box now lies (in proportion the other way changes too, and a
      // neighbour can stop facing it): with nothing to say why, the edge is not stuck this time.
      const h = snapHints(this.shownBox(this.quad), scene, { eps: 0.01, gaps: true, x: sx, y: sy });
      const told = (ax: 'x' | 'y') => h.lines.some(l => l[ax] !== undefined) || h.gaps.some(g => g.axis === ax);
      const lostX = set.x && !told('x'), lostY = set.y && !told('y');
      if (lostX || lostY) {
        if (proportional) mx = my = 1;
        else { if (lostX) mx = 1; if (lostY) my = 1; }
        put();
      }
    }
    showHints(this.shownBox(this.quad), scene, { x: sx, y: sy });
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

  /**
   * Shift, Alt or Ctrl pressed or let go while a handle or the box is dragged: the drag is worked out again where
   * the pointer is, with the keys as they now are, without waiting for the mouse to move.
   */
  private keyChanged(e: KeyboardEvent) {
    const dr = this.drag;
    if (!this.active || !dr?.last || e.repeat || !['Shift', 'Alt', 'Control', 'Meta'].includes(e.key)) return;
    this.move({ ...dr.last, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });
    app.update('overlay');
  }

  keyup(e: KeyboardEvent) { this.keyChanged(e); }

  keydown(e: KeyboardEvent) {
    if (!this.active) return false;
    this.keyChanged(e);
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

  /**
   * The status bar's hint says what the handles do now: by the mode, and by «Keep proportions» for the keys (a type
   * layer on its own is not offered what it cannot take).
   */
  get hintKey() {
    if (this.mode === 'distort') return 'hint.transformDistort';
    if (this.mode === 'perspective') return 'hint.transformPerspective';
    return (keepRatio() ? 'hint.transformRatio' : 'hint.transform') + (this.canDistort() ? '' : 'Type');
  }

  /** The transform under way, for the test access (testhooks.ts): its mode, its box, and whether one is dragged. */
  state() {
    return {
      active: this.active, mode: this.mode, dragging: !!this.drag, aff: this.aff ? { ...this.aff } : null,
      quad: this.quad.map(p => [p.x, p.y] as [number, number]),
    };
  }

  /**
   * Distort and Perspective are not offered for a type layer on its own (its corners only scale: it would stop
   * being type). Among several layers or in a group type is distorted with them, and asked about when applied.
   */
  private canDistort() { return !this.textLayer; }

  /** The mode chosen (a button of the options bar, an item of the menu); chosen again, back to the ordinary one. */
  private setMode(m: Mode) {
    if (!this.active || (m !== 'free' && !this.canDistort())) return;
    this.mode = this.mode === m ? 'free' : m;
    app.update('options', 'overlay', 'status');
  }

  /** The box flipped in place, along its own width ('h') or height ('v'); a distorted one keeps its outline. */
  private flip(axis: 'h' | 'v') {
    if (!this.active) return;
    if (this.aff) {
      if (axis === 'h') this.aff.sx = -this.aff.sx; else this.aff.sy = -this.aff.sy;
      this.quad = this.quadFromAffine(this.aff);
    } else this.quad = flipQuad(this.quad, axis);
    this.redraw('options', 'overlay');
  }

  /**
   * The right-click menu while a transform is under way; none in the middle of a drag. A press that has not moved yet
   * is not one: on a Mac a click with Ctrl held, which begins a drag as any press does, asks for the menu, so that
   * drag is let go and the menu shown.
   */
  contextMenu(): CtxItem[] | null {
    if (!this.active || app.doc !== this.doc) return null;
    const dr = this.drag;
    if (dr?.last && (dr.last.x !== dr.start.x || dr.last.y !== dr.start.y)) return null;
    this.drag = null;
    const off = !this.canDistort();
    return [
      { label: t('cmd.flipLayerH'), run: () => this.flip('h') },
      { label: t('cmd.flipLayerV'), run: () => this.flip('v') },
      '-',
      { label: t('opt.distort'), checked: this.mode === 'distort', disabled: off, run: () => this.setMode('distort') },
      { label: t('opt.perspective'), checked: this.mode === 'perspective', disabled: off, run: () => this.setMode('perspective') },
    ];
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
        // (the field shows what was taken, 0 as 0.1 %. Set in place: the bar drawn anew here, as the field is left
        // for the next one, took that one away with the focus just put into it, and what was typed next went to the
        // editor's own keys)
        if (fin) (axis === 'sx' ? wField : hField).set(pct(s));
      };
      const wField = numberField({ label: 'W', value: pct(a.sx), min: -10000, max: 10000, step: 0.1, unit: '%', width: 50, onChange: (v, fin) => scale('sx', v, fin) });
      const hField = numberField({ label: 'H', value: pct(a.sy), min: -10000, max: 10000, step: 0.1, unit: '%', width: 50, onChange: (v, fin) => scale('sy', v, fin) });
      const link = iconButton('link', t('opt.keepRatio'), () => {
        const on = !keepRatio();
        app.settings.transformKeepRatio = on;
        app.saveSettings();
        link.classList.toggle('on', on);
        app.update('status');
      }, 'toggle' + (keepRatio() ? ' on' : ''));
      els.push(
        wField, link, hField,
        numberField({ label: t('opt.angle'), value: Math.round(a.rot * 1800 / Math.PI) / 10, min: -360, max: 360, step: 0.1, unit: '°', width: 44, onChange: v => { if (!this.aff) return; this.aff.rot = v * Math.PI / 180; this.quad = this.quadFromAffine(this.aff); this.redraw(); } }),
      );
    } else {
      // (a distorted box has no one width, height or angle to show)
      els.push(span(t('opt.boxDistorted')));
    }
    const modeButton = (m: 'distort' | 'perspective'): HTMLElement => {
      const tip = t(m === 'distort' ? 'opt.distortTip' : 'opt.perspectiveTip');
      const b = iconButton(m, tip, () => this.setMode(m), 'toggle' + (this.mode === m ? ' on' : ''));
      b.dataset.mode = m;
      if (this.canDistort()) return b;
      // unavailable: the tooltip says why (a disabled button takes no pointer, so what holds it shows the tooltip);
      // the button keeps its name for screen readers
      b.disabled = true;
      b.removeAttribute('title');
      b.setAttribute('aria-label', tip);
      return el('span', { class: 'opt-off', title: t('opt.noDistortType') }, b);
    };
    els.push(
      sep(),
      iconButton('flipH', t('cmd.flipLayerH'), () => this.flip('h')),
      iconButton('flipV', t('cmd.flipLayerV'), () => this.flip('v')),
      sep(),
      modeButton('distort'), modeButton('perspective'),
    );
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

/** The quad is a rectangle that stands square to the picture (not turned, skewed or distorted; flipped or turned by quarters it still is). */
function isSquare(q: Quad): boolean {
  const e = 1e-6;
  const level = (a: P, b: P) => Math.abs(a.y - b.y) < e, upright = (a: P, b: P) => Math.abs(a.x - b.x) < e;
  return (level(q[0], q[1]) && level(q[2], q[3]) && upright(q[1], q[2]) && upright(q[3], q[0]))
    || (upright(q[0], q[1]) && upright(q[2], q[3]) && level(q[1], q[2]) && level(q[3], q[0]));
}

/** The quad's bounds moved by (dx, dy), exact (quadBounds rounds them out to whole pixels). */
function exactBounds(q: Quad, dx: number, dy: number): Rect {
  const xs = q.map(p => p.x + dx), ys = q.map(p => p.y + dy);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * Where a mask differs from its value beyond its own area (what it holds, see maskContentBounds), as the box around
 * that within each square of a grid laid over the mask, empty squares left out: finer than one box around all of it,
 * so that one thing it holds far off does not decide where all the others go (see landing).
 */
function maskContentParts(m: LayerMask): Rect[] {
  const W = m.w, Hh = m.h, src = createCanvas(W, Hh), g = ctx2d(src);
  if (m.fill === 255) {
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, Hh);
    g.globalCompositeOperation = 'destination-out';
  }
  g.drawImage(m.canvas, 0, 0);
  const a = readPixels(src, 0, 0, W, Hh).data;
  // (squares of 64 pixels, larger in a large mask: at most 64 of them each way)
  const T = Math.max(64, Math.ceil(Math.max(W, Hh) / 64)), cols = Math.ceil(W / T), n = cols * Math.ceil(Hh / T);
  const x0 = new Int32Array(n).fill(W), y0 = new Int32Array(n), x1 = new Int32Array(n).fill(-1), y1 = new Int32Array(n);
  for (let y = 0, i = 3; y < Hh; y++) {
    const row = Math.floor(y / T) * cols;
    for (let x = 0; x < W; x++, i += 4) {
      if (!a[i]) continue;
      const k = row + Math.floor(x / T);
      if (x1[k] < 0) y0[k] = y;
      if (x < x0[k]) x0[k] = x;
      if (x > x1[k]) x1[k] = x;
      y1[k] = y;
    }
  }
  const out: Rect[] = [];
  for (let k = 0; k < n; k++) if (x1[k] >= 0) out.push({ x: x0[k] + m.x, y: y0[k] + m.y, w: x1[k] - x0[k] + 1, h: y1[k] - y0[k] + 1 });
  return out;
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
