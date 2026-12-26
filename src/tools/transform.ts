import { app } from '../app';
import { t } from '../i18n';
import { Tool, PEvent, type PointerPosition } from './tool';
import { Layer, LayerMask, Surface, hasEffects } from '../core/layer';
import { maskCanvas, maskContentBounds, maskDetail, maskPieceHasDetail, transformMask, warpMask } from '../core/maskpixels';
import { Selection } from '../core/selection';
import { createCanvas, ctx2d, cloneCanvas, Rect, alphaBounds, rectUnion, rectIntersect, readPixels, el } from '../core/util';
import { maskPreviews, previews } from '../core/render';
import { effectsReach } from '../core/effects';
import { layerBounds } from '../core/ops';
import { reachOfLayers } from '../core/layerdoc';
import { P, Quad, homography, applyH, rectQuad, quadBounds, pointInPoly, isParallelogram, warp, H } from '../core/geom';
import { Tile, RipMap, foldedTiles, meshTiles, drawTiles, deviceBox, canvasToPicture, exactPlan, meshLimits } from '../core/meshwarp';
import { fillUnder, partsWhere, softParts } from '../core/softcut';
import { hasSurface, marginBounds, quadWarp, QuadWarp, withMargins } from '../core/quadwarp';
import { numberField, iconButton, sep } from '../ui/controls';
import { toast, confirmDialog } from '../ui/dialog';
import { transformText, transformedTextCanvas } from '../core/text';
import { docSizeProblem } from '../ui/docdialogs';
import { snapScene, snapBox, snapPointIn, showHints, clearSmart, snapEnabled, tol, Scene } from '../core/snap';
import { sideTargets, snapHints } from '../core/snapgeometry';
import type { Doc } from '../core/document';
import { withLinked } from '../core/links';
import { Affine, scaleMode, scaleBox, scaleQuad, affineQuad, flipQuad, quadCenter, perspectiveQuad, perspectiveSide, distortQuad, landingOutline, shapeApplies } from './transformgeometry';
import type { CtxItem } from '../ui/contextmenu';
import { arrowBadgeCursor } from '../ui/icons';
import type { Viewport } from '../ui/viewport';

/**
 * `maskFloat`: the piece of the mask edited that is transformed (see beginMask). `held`: for a layer's mask, what it
 * holds, piece by piece (empty: nothing), once found (see heldOf). `detail`: for a layer's mask as the preview draws it
 * (see installPreview), the box around that, once found (null: nothing).
 */
interface Item { layer: Layer; surface: Surface | null; src: HTMLCanvasElement; sx: number; sy: number; kind: 'content' | 'mask' | 'float' | 'sel' | 'maskFloat'; held?: Rect[]; detail?: Rect | null }
/**
 * What a handle dragged does: it scales the box ('free': the ordinary transform), or, chosen with the options bar's
 * buttons or the right-click menu, it distorts it ('distort': a corner or a side moves on its own) or changes its
 * perspective ('perspective': a corner moves along a side of the box and the corner at that side's other end the
 * opposite way). In every mode Ctrl held does what Distort does and Ctrl+Alt+Shift what Perspective does.
 */
type Mode = 'free' | 'distort' | 'perspective';

const HANDLES: [number, number][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/** The most tiles a distorted box's preview takes while it is dragged (see drawDistorted). */
const QUICK_TILES = 3000;
/** The squares (pixels of the canvas drawn on) the tiles worked out exactly are gathered by (see drawExact). */
const EXACT_SQUARE = 128;
/** While dragged: tiles this far off (pixels of the canvas) are drawn as they are, those farther off worked out within DRAFT_MOST pixels. */
const DRAFT_ERR = 2;
/** Once let go: tiles not fine enough but no farther off than this (pixels of the canvas) are drawn as they are. */
const EXACT_ERR = 1;
const DRAFT_MOST = 40_000;

/** The longest side a canvas holds (Chromium); with MAX_DOC_AREA, the most a transformed layer or mask may cover. */
const MAX_CANVAS_SIDE = 32767;
/** Whether a canvas holds that much. */
const fits = (r: Rect) => !docSizeProblem(r.w, r.h, { width: MAX_CANVAS_SIDE, height: MAX_CANVAS_SIDE });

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
  private floats: { layer: Layer; backup: HTMLCanvasElement; bx: number; by: number; marks: Set<number> | null }[] = [];
  /** The selection the pixels were lifted with (transformed with them). */
  private floatSel: Selection | null = null;
  /** Its mask and where that lies (Selection.piece), and the parts of the document where it is soft, once found (see softParts). */
  private cut: { mask: HTMLCanvasElement; x: number; y: number; soft?: Rect[] } | null = null;
  /**
   * The mask edited being transformed (beginMask): the mask as it was (`was`, at wx, wy), the mask without the piece
   * (`rest`, at the mask's place), the piece's coverage (`cov`: all of it, or the selection's strength), the selection,
   * and where the piece was last shown in the mask (`shown`, document coordinates).
   */
  private maskInfo: {
    layer: Layer; m: LayerMask; was: HTMLCanvasElement; wx: number; wy: number; marks: Set<number> | null; rest: HTMLCanvasElement; cov: HTMLCanvasElement; sel: Selection | null; shown: Rect;
    /** the piece's place (document coordinates), and the mask's values there before it was lifted (with a selection) */
    box: Rect; whole: HTMLCanvasElement | null;
    /** the piece's and its coverage's pixels, read once for the distorted previews */
    px?: [ImageData, ImageData];
    /** the values under the piece and its coverage, read once (see clearOnce) */
    under?: [Uint8ClampedArray, Uint8ClampedArray];
  } | null = null;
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
    /** Corner paired with the one being dragged, once the direction of a perspective drag is clear. */
    partner?: number;
  } | null = null;

  constructor() {
    super({});
    // (the window losing the keyboard while an arrow key is held: its keyup never comes, see letGoKeys)
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', this.letGoKeys);
      document.addEventListener('visibilitychange', this.letGoKeys);
    }
  }

  /** Prepare a transform of the active layer or selection. Returns false if nothing to transform. */
  begin(selOnly = false): boolean {
    const d = app.doc;
    const l = d?.active;
    if (!d || (!l && !selOnly)) return false;
    this.doc = d;
    this.items = [];
    this.floats = [];
    this.floatSel = null;
    this.cut = null;
    this.maskInfo = null;
    this.selOnly = selOnly;
    this.textLayer = null;
    this.mode = 'free';
    this.drag = null;
    this.V = null;
    this.vDue = null;
    this.letGoPixels();
    this.nudging = false;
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
      if (pieces.length) { this.floatSel = sel; this.cut = { ...sp }; }
      for (const { x, piece, r } of pieces) {
        this.floats.push({ layer: x, backup: cloneCanvas(x.canvas), bx: x.x, by: x.y, marks: x.content.marks() });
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
      // (found on the first press that drags with View → Snap on, see findV; the box shown, typed sizes, flips and arrow
      // keys need no other layer)
      this.vDue = new Set(tops);
      if (tops.length === 1 && tops[0].kind === 'text') this.textLayer = tops[0];
      for (const x of tops) this.addWhole(x);
    }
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
    const was = cloneCanvas(m.canvas), wx = m.x, wy = m.y, marks = m.marks();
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
    this.maskInfo = { layer: l, m, was, wx, wy, marks, rest, cov, sel, shown: { ...B }, box: { ...B }, whole };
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
      // took half a second on a large mask). Use the same mapping for the pixels and their coverage.
      const q = hasSurface(this.quad) && rectIntersect(this.landing(this.doc ?? app.doc!, it.src, it.sx, it.sy, true).r, m.bounds());
      if (q) {
        const { inv, near } = this.mapping(), k = Math.min(1, Math.sqrt(5e5 / (q.w * q.h)));
        const [pp, cp] = mi.px ??= [readPixels(it.src, 0, 0, it.src.width, it.src.height), readPixels(mi.cov, 0, 0, mi.cov.width, mi.cov.height)];
        this.read.set(it.src, pp); this.read.set(mi.cov, cp);
        // While a handle is dragged or an arrow key held, use the quick preview.
        const quick = !!this.drag?.last || this.nudging;
        const piece = warp(pp, it.sx, it.sy, inv, q, k, near, quick), cov = warp(cp, it.sx, it.sy, inv, q, k, near, quick);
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

  /** The same destination-to-source map for the preview, Enter, masks and selections. */
  private mapping(): { inv: H | QuadWarp; near?: P } {
    const B = this.B, folded = quadWarp(B, this.quad);
    if (folded) return { inv: folded };
    return { inv: homography(this.quad, rectQuad(B)), near: applyH(this.hom(), B.x + B.w / 2, B.y + B.h / 2) };
  }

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
      // turns over, and a mesh over all of it was coarse over the pixels themselves. Of a mask, what it holds: it goes on
      // past the box, and only what lands about the box is drawn, see drawDistorted)
      const part = it.kind === 'mask' ? this.detailOf(it) : rectIntersect(this.B, { x: it.sx, y: it.sy, w: it.src.width, h: it.src.height });
      if (part && hasSurface(this.quad)) this.drawDistorted(g, it, part);
    }
    g.restore();
  }

  /**
   * A distorted box's item (its pixels within the box, `part`) drawn onto g as Enter makes it, at g's own size: in
   * tiles of g's pixels, each fine enough that no point shows the picture more than a quarter of a pixel of the screen
   * from where Enter puts it (see meshwarp.ts), from reduced copies where it is squeezed (thin details are averaged in,
   * as Enter averages them), on the picture's pixels where g has them (the full picture, or zoomed in). The same while
   * a handle or the box is dragged (`quick`: up to half a pixel off), so the preview is as sharp then as once let go
   * and after Enter. Where that would take too many tiles (by the line where the perspective turns over), the picture
   * is worked out exactly, as Enter does, there and only as far as g reaches, unless quick. What lands is kept to where
   * Enter keeps it (see landing), and nothing of the far side of that line is drawn. A mask is drawn where the layer's
   * pixels are, about the box (a group's as far as its layers' shadows and glows reach past it).
   */
  private drawDistorted(g: CanvasRenderingContext2D, it: Item, part: Rect) {
    const d = this.doc ?? app.doc!, T = g.getTransform();
    const s = Math.sqrt(Math.abs(T.a * T.d - T.b * T.c)) || 1, cw = g.canvas.width, ch = g.canvas.height;
    const quick = !!this.drag?.last || this.nudging, mask = it.kind === 'mask';
    let lands: Rect | null = this.landing(d, it.src, it.sx, it.sy, !mask).r;
    if (mask) {
      const q = quadBounds(this.quad), e = 2 + (it.layer.isGroup ? reachOfLayers([it.layer]) : 0);
      lands = rectIntersect(lands, { x: q.x - e, y: q.y - e, w: q.w + 2 * e, h: q.h + 2 * e });
    }
    const clip = lands && rectIntersect(lands, deviceBox(T.inverse(), { x: 0, y: 0, w: cw, h: ch }));
    const box = clip && rectIntersect(deviceBox(T, clip), { x: 0, y: 0, w: cw, h: ch });
    if (!box) return;
    // how far a point may show the picture from its place, in pixels of g: a quarter of a pixel of the screen (two
    // tiles side by side then differ by half a pixel at most) where it is in view; a pixel of g elsewhere on the
    // picture at its full size (drawn again once zoomed in or moved, see viewChanged)
    const v = app.viewport, shown = v.doc === d, z = shown ? d.zoom * v.dpr : s, fine = 0.25 * s / z;
    let tolOf: (t: Rect) => number = () => fine, inView: Rect | null = null;
    // (the whole picture at its full size; a layer with effects may have room around it there: see render.ts, heldArea)
    const full = T.a === 1 && T.b === 0 && T.c === 0 && T.d === 1 && T.e >= 0 && T.f >= 0 && T.e + d.width <= cw && T.f + d.height <= ch;
    if (s >= 0.999 && shown) {
      // (what lies out of view but casts a shadow or a glow into it is drawn as finely)
      const seen = viewRect(v, d), e = styleReach(it.layer), coarse = Math.max(fine, 1);
      const iv = inView = deviceBox(T, { x: seen.x - e, y: seen.y - e, w: seen.w + 2 * e, h: seen.h + 2 * e });
      tolOf = t => (rectIntersect(t, iv) ? fine : coarse);
      if (full) this.fine = { z, seen };
    }
    let { inv, near } = this.mapping();
    if (mask && !Array.isArray(inv)) inv = this.extend(inv, it.src, it.sx, it.sy);
    // Small folds fit in the exact budget. Once the pointer is up, render at the
    // destination resolution so even detail at the crease is sampled as for Enter.
    if (!quick && !Array.isArray(inv) && box.w * box.h <= meshLimits.exact) {
      this.drawExact(g, it, [{ box, rs: [box] }], inv, near, 1, false);
      if (full && !mask) this.tileCounts = { ok: 0, exact: [box], warped: box.w * box.h };
      return;
    }
    const rip = this.ripOf(it, part);
    // (while dragged, at most QUICK_TILES: a frame takes no longer than the plain mesh it was drawn with before)
    const opts = {
      // Near a fold, even a small error on a zoomed-out screen can move a fine line
      // across several source pixels. Keep the settled tiles accurate in document pixels too.
      tol: (t: Rect) => quick ? 2 * tolOf(t) : Array.isArray(inv) ? tolOf(t) : Math.min(tolOf(t), 0.25),
      part: rip.part, most: quick ? QUICK_TILES : undefined,
      near: near && { x: T.a * near.x + T.c * near.y + T.e, y: T.b * near.x + T.d * near.y + T.f },
    };
    const tiles = Array.isArray(inv) ? meshTiles(canvasToPicture(inv, T, it.sx, it.sy), box, opts)
      : foldedTiles(inv, this.quad, T, it.sx, it.sy, box, opts);
    // The tiles not fine enough (beyond the most tiles, or by the line where the perspective turns over): a pixel or so
    // off (DRAFT_ERR while dragged, EXACT_ERR once let go), drawn as they are; farther off, they showed another part of
    // the picture, and are worked out as Enter works them out instead where they are in view, by squares of g (not one
    // box over the whole picture), at the screen's size (coarser, if that is more than meshLimits.exact pixels; while
    // dragged, quickly, one sample a pixel, within DRAFT_MOST pixels). Out of view (the picture at its full size), a
    // tile far off is left out until it comes into view (see viewChanged).
    const scale = Math.min(1, z / s);
    const off = (t: Tile) => !t.ok && (t.crossed || t.err > (quick ? DRAFT_ERR : EXACT_ERR));
    const exact = new Set(tiles.filter(t => off(t) && (quick || !inView || rectIntersect(t, inView))));
    drawTiles(g, rip, tiles.filter(t => !exact.has(t) && !off(t)), !quick);
    const plan = exactPlan([...exact], quick ? 2 * EXACT_SQUARE : EXACT_SQUARE, scale, quick ? DRAFT_MOST : meshLimits.exact);
    if (exact.size) this.drawExact(g, it, plan.groups, inv, near, plan.scale, quick);
    if (full && !mask) this.tileCounts = { ok: tiles.length - exact.size, exact: [...exact].map(t => ({ x: t.x, y: t.y, w: t.w, h: t.h })), warped: exact.size ? plan.pixels : 0 };
    if (!quick) this.readSoon();
  }

  /** For the tests: the tiles of the last drawing of a layer's pixels at the picture's full size (see drawDistorted). */
  private tileCounts: { ok: number; exact: Rect[]; warped: number } | null = null;

  /** Reading the pixels Enter warps (see read), due once the box has stood still a moment. */
  private reading = 0;
  /**
   * The box stands still: in a moment, unless it is changed meanwhile, the pixels Enter warps are read, so that Enter
   * takes no longer than when the preview itself read them.
   */
  private readSoon() {
    if (this.reading || typeof window === 'undefined') return;
    this.reading = window.setTimeout(() => {
      this.reading = 0;
      if (!this.active || this.aff || this.drag || this.nudging) return;
      for (const it of this.items) if ((it.kind === 'content' || it.kind === 'float') && !this.read.has(it.src)) this.read.set(it.src, readPixels(it.src, 0, 0, it.src.width, it.src.height));
    }, 400);
  }

  /**
   * Parts of g that tiles could not draw (gathered by squares, see exactPlan), worked out as Enter works them out, at
   * `scale` of g's size, each square only where its parts are (`inv`, `near`: see warp; `quick`: one sample a pixel).
   */
  private drawExact(g: CanvasRenderingContext2D, it: Item, groups: { box: Rect; rs: Rect[] }[], inv: H | QuadWarp, near: P | undefined, scale: number, quick: boolean) {
    const T = g.getTransform();
    let px = this.read.get(it.src);
    if (!px) this.read.set(it.src, px = readPixels(it.src, 0, 0, it.src.width, it.src.height));
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.imageSmoothingEnabled = true;
    for (const { box: D, rs } of groups) {
      // (g's transform only scales and moves: the box of whole pixels of g, in the document)
      const at = { x: (D.x - T.e) / T.a, y: (D.y - T.f) / T.d, w: D.w / T.a, h: D.h / T.d };
      const c = warp(px, it.sx, it.sy, inv, at, T.a * scale, near, quick);
      g.save();
      g.beginPath();
      for (const t of rs) g.rect(t.x, t.y, t.w, t.h);
      g.clip();
      g.drawImage(c, D.x, D.y, D.w, D.h);
      g.restore();
    }
    g.restore();
  }

  /** The reduced copies of an item's pixels within the box (see RipMap), made once for the transform. */
  private rips = new Map<HTMLCanvasElement, RipMap>();
  private ripOf(it: Item, part: Rect): RipMap {
    const x = Math.floor(part.x - it.sx), y = Math.floor(part.y - it.sy);
    const r = { x, y, w: Math.ceil(part.x + part.w - it.sx) - x, h: Math.ceil(part.y + part.h - it.sy) - y };
    let m = this.rips.get(it.src);
    if (m && (m.part.x !== r.x || m.part.y !== r.y || m.part.w !== r.w || m.part.h !== r.h)) { m.drop(); m = undefined; }
    if (!m) this.rips.set(it.src, m = new RipMap(it.src, r));
    return m;
  }

  /**
   * The picture at its full size was last drawn with the distorted box fine enough for this zoom (screen pixels per
   * picture pixel) where this part of it (document coordinates) was in view: zoomed in further or moved, it is drawn
   * again (see viewChanged).
   */
  private fine: { z: number; seen: Rect } | null = null;

  viewChanged() {
    const f = this.fine, d = this.doc, v = app.viewport;
    if (!f || !this.active || this.aff || !d || v.doc !== d) return;
    if (d.zoom * v.dpr <= f.z * 1.001 && within(viewRect(v, d), f.seen)) return;
    this.fine = null;
    app.update('canvas');
  }

  /** What the transform has read or made of the pixels (see read), let go. */
  private letGoPixels() {
    if (this.reading) { clearTimeout(this.reading); this.reading = 0; }
    this.read.clear();
    for (const m of this.rips.values()) m.drop();
    this.rips.clear();
    this.tileCounts = null;
    this.fine = null;
  }

  /**
   * Pixels read during this transform, by the canvas they were read from (once the box stands still, see readSoon,
   * or for the parts of the preview worked out exactly, see drawExact): apply warps them instead of reading them again
   * (and the warp's reduced copies of them are made once, see warp). Let go when the transform ends, applied or not
   * (with their copies, a large picture's are some hundreds of megabytes).
   */
  private read = new Map<HTMLCanvasElement, ImageData>();
  /** An arrow key held down, its repeats moving the box: the preview quick, as while a handle is dragged (see keyup). */
  private nudging = false;

  private installPreview() {
    const byLayer = new Map<Layer, Item[]>();
    for (const it of this.items) if (it.kind === 'content' || it.kind === 'float') { const a = byLayer.get(it.layer) || []; a.push(it); byLayer.set(it.layer, a); }
    for (const [l, its] of byLayer) {
      // (a layer whose pixels are lifted shows what is left of it under the piece)
      const lifted = this.floats.some(f => f.layer === l);
      previews.set(l.id, g => {
        if (lifted) {
          g.drawImage(l.canvas, l.x, l.y);
          for (const it of its) this.readyUnder(g, l, quadBounds(this.quad), c => this.drawItem(c, it), c => this.drawItem(c, { ...it, src: this.cut!.mask, sx: this.cut!.x, sy: this.cut!.y }));
        }
        for (const it of its) this.drawItem(g, it);
      });
    }
    // The masks transformed with the layers, where they are on (one turned off stays so, and shows nothing)
    for (const it of this.items) if (it.kind === 'mask' && it.layer.mask?.enabled) {
      const shown: Item = { ...it, src: maskDetail(it.layer.mask) };
      maskPreviews.set(it.layer.id, { draw: g => this.drawItem(g, shown), whole: () => !!this.aff });
    }
  }

  /**
   * What is left on g of layer l, whose selected pixels are transformed, made ready for the piece to be laid over it (see
   * softcut.ts; nothing to do for a selection with hard edges). `piece` and `cover` draw the piece and the selection
   * where the transform takes them, within `at`.
   */
  private readyUnder(g: CanvasRenderingContext2D, l: Layer, at: Rect, piece: (g: CanvasRenderingContext2D) => void, cover: (g: CanvasRenderingContext2D) => void) {
    const { mask, x, y } = this.cut!, soft = this.cut!.soft ??= softParts(mask, x, y), was = this.floats.find(f => f.layer === l)!;
    if (soft.length) fillUnder(g, soft, at, { layer: c => c.drawImage(was.backup, was.bx, was.by), piece, cover, cut: c => { c.imageSmoothingQuality = 'high'; c.drawImage(mask, x, y); } });
  }

  /** Where a mask holds something, in the document (see Item.detail): a mask of one value all over needs no drawing. */
  private detailOf(it: Item): Rect | null {
    if (it.detail === undefined) it.detail = maskContentBounds(it.layer.mask!);
    return it.detail;
  }

  /**
   * Where layer l shows in the preview (View → Show Layer Edges): `own`, the box around its pixels as they are, taken
   * through the transform (with the piece taken from it, when selected pixels are transformed); undefined for a layer
   * the transform leaves as it is. A group is asked about only for its mask, transformed with all it holds.
   */
  previewBounds(l: Layer, own: Rect | null): Rect | null | undefined {
    if (!this.active || app.doc !== this.doc) return undefined;
    let out: Rect | null = null, mine = false;
    for (const it of this.items) {
      if (it.layer !== l || (it.kind !== 'content' && it.kind !== 'float' && !(it.kind === 'mask' && l.isGroup))) continue;
      mine = true;
      if (it.kind === 'float') out = rectUnion(rectUnion(out, own), this.mapRect({ x: it.sx, y: it.sy, w: it.src.width, h: it.src.height }));
      else if (own) out = rectUnion(out, this.mapRect(own));
    }
    return mine ? out : undefined;
  }

  /** The box around a rectangle (document coordinates) taken through the transform. */
  private mapRect(r: Rect): Rect {
    const M = this.aff ? this.matrix() : null, fold = M ? null : quadWarp(this.B, this.quad);
    if (fold) return exactBounds(fold.outline(r), 0, 0);
    const h = M ? null : this.hom();
    const q = rectQuad(r).map(p => (M ? new DOMPoint(p.x, p.y).matrixTransform(M) : applyH(h!, p.x, p.y)));
    return exactBounds(q, 0, 0);
  }

  private removePreview() {
    clearSmart();
    for (const it of this.items) previews.delete(it.layer.id);
    // (all of them: Enter refused may have left some masks out of the items, see apply)
    maskPreviews.clear();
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
    // (a mask that has its value beyond its own area all over that area too, as Reveal All and Hide All make it, would
    // come out the same: it is left as it is, however far the box takes its corners)
    this.items = this.items.filter(it => it.kind !== 'mask' || (it.layer.mask && maskContentBounds(it.layer.mask)));
    // Keep a box with no area, or too large for a canvas, editable.
    // Each layer checked for disappearing at a fold is reused in xform.
    const made = new Map<HTMLCanvasElement, { r: Rect; c: HTMLCanvasElement }>();
    const why = this.shapeProblem() ?? this.sizeProblem(d) ?? this.lossProblem(made);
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
        const m = it.surface;
        const corners = rectQuad({ x: m.x, y: m.y, w: m.w, h: m.h }).map(p => new DOMPoint(p.x, p.y).matrixTransform(M));
        let r = quadBounds(corners);
        if (m.fill === 255) r = unionRect(r, { x: 0, y: 0, w: d.width, h: d.height });
        if (!fits(r)) r = this.landing(d, it.src, it.sx, it.sy, false, it).r;
        m.replace(transformMask(m, M, r, exact), r.x, r.y);
        it.layer.touch();
      }
      this.items = [];
      this.doc = this.textLayer = this.vDue = null;
      this.letGoPixels(); this.nudging = false;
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
    const mapping = affine ? null : this.mapping();
    /** `inPicture`: only the part over the picture is needed (a selection's mask) */
    /** `boxed`: the pixels are all within the box (a layer's, a piece cut out); see landing */
    const xform = (src: HTMLCanvasElement, sx: number, sy: number, inPicture = false, boxed = false): { c: HTMLCanvasElement; x: number; y: number } => {
      let { r } = this.landing(d, src, sx, sy, boxed);
      if (inPicture) {
        const x0 = Math.max(r.x, 0), y0 = Math.max(r.y, 0);
        r = { x: x0, y: y0, w: Math.max(1, Math.min(r.x + r.w, d.width) - x0), h: Math.max(1, Math.min(r.y + r.h, d.height) - y0) };
      }
      const ready = made.get(src);
      if (ready) return { c: ready.c, x: ready.r.x, y: ready.r.y };
      let c: HTMLCanvasElement;
      if (affine) {
        c = createCanvas(r.w, r.h);
        const g = ctx2d(c);
        // (pixel for pixel: nothing to smooth)
        g.imageSmoothingEnabled = !exact;
        g.imageSmoothingQuality = 'high';
        g.setTransform(new DOMMatrix().translate(-r.x, -r.y).multiply(M!).translate(sx, sy));
        g.drawImage(src, 0, 0);
      } else {
        let { inv, near } = mapping!;
        if (!boxed && !Array.isArray(inv)) inv = this.extend(inv, src, sx, sy);
        c = warp(this.read.get(src) ?? src, sx, sy, inv, r, 1, near);
      }
      return { c, x: r.x, y: r.y };
    };
    // the selection the pixels were lifted with, transformed with them: past the picture's edges too (kept there, as a
    // move keeps it, so that moved back it comes back whole), unless that would be larger than a canvas holds
    const cut = this.cut;
    let cover: ReturnType<typeof xform> | null = null;
    if (cut) {
      const r = this.landing(d, cut.mask, cut.x, cut.y, false).r;
      if (fits(r)) cover = xform(cut.mask, cut.x, cut.y);
    }
    for (const it of this.items) {
      if (it.kind === 'sel') {
        const res = xform(it.src, 0, 0, true);
        const m = createCanvas(d.width, d.height);
        ctx2d(m).drawImage(res.c, res.x, res.y);
        d.selection = Selection.fromMask(m);
        continue;
      }
      if (it.kind === 'maskFloat') {
        // the rest, then the transformed piece over it (the mask grows to hold it), and the selection with it
        const mi = this.maskInfo!, m = mi.m;
        const res = xform(it.src, it.sx, it.sy, false, true), cov = xform(mi.cov, it.sx, it.sy, false, true);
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
        const res = xform(it.src, it.sx, it.sy, false, true);
        const at = { x: res.x, y: res.y, w: res.c.width, h: res.c.height };
        fl.content.ensureCovers(at);
        const g = fl.content.ctx;
        g.save();
        g.translate(-fl.x, -fl.y);
        this.readyUnder(g, fl, at, c => c.drawImage(res.c, res.x, res.y), c => { const s = cover ?? xform(cut!.mask, cut!.x, cut!.y, false, true); c.drawImage(s.c, s.x, s.y); });
        g.drawImage(res.c, res.x, res.y);
        g.restore();
        fl.content.markDirty();
      } else if (MT && texts.includes(it)) transformText(it.layer, MT);
      else if (it.kind === 'mask' && it.surface) {
        const ready = made.get(it.src);
        if (ready) it.surface.replace(ready.c, ready.r.x, ready.r.y);
        else {
          const m = it.surface, { r } = this.landing(d, it.src, it.sx, it.sy, false, it);
          let c: HTMLCanvasElement;
          if (affine) c = transformMask(m, M!, r, exact);
          else {
            let { inv, near } = mapping!;
            if (!Array.isArray(inv)) inv = this.extend(inv, it.src, it.sx, it.sy);
            c = warpMask(m, inv, r, false, near);
          }
          m.replace(c, r.x, r.y);
        }
      } else if (it.surface) {
        const res = xform(it.src, it.sx, it.sy, false, true);
        it.surface.replace(res.c, res.x, res.y);
      }
      it.layer.touch();
    }
    if (this.floatSel) {
      if (cover) d.selection = Selection.fromPiece({ mask: cover.c, x: cover.x, y: cover.y }, d.width, d.height);
      else {
        const sres = xform(this.floatSel.mask, 0, 0, true);
        const m = createCanvas(d.width, d.height);
        ctx2d(m).drawImage(sres.c, sres.x, sres.y);
        d.selection = Selection.fromMask(m);
      }
    }
    this.items = [];
    app.hideSelection = null;
    app.commit(this.selOnly ? 'cmd.transformSel' : 'cmd.freeTransform', d);
    // (a closed picture is not kept in memory by the tool, nor the pixels read)
    this.doc = null; this.floats = []; this.floatSel = null; this.cut = null; this.maskInfo = null; this.vDue = null;
    this.letGoPixels(); this.nudging = false;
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
    const M = this.affineMatrix();
    for (const it of this.items) {
      if (it.kind === 'sel') continue;
      // (type is not resampled but drawn anew, on a canvas for all of its box, not only its letters: one too large came out empty)
      const text = M && it.kind === 'content' && it.layer.kind === 'text' ? it.layer.text : null;
      let r = text ? transformedTextCanvas(text, M!) : this.landing(d, it.src, it.sx, it.sy, it.kind !== 'mask', it).r;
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
    if (!hasSurface(this.quad)) return t('app.transformShape');
    if (quadWarp(this.B, this.quad)) return null;
    const src = rectQuad(this.B);
    return shapeApplies(src, this.quad, this.hom(), homography(this.quad, src)) ? null : t('app.transformShape');
  }

  private extend(fold: QuadWarp, src: HTMLCanvasElement, sx: number, sy: number) {
    const B = this.B;
    if (!fold.margins || within({ x: sx, y: sy, w: src.width, h: src.height }, B)) return fold;
    return withMargins(fold, homography(this.quad, rectQuad(B)), applyH(this.hom(), B.x + B.w / 2, B.y + B.h / 2));
  }

  /** A small layer or its mask could vanish at a fold. Check all affected layers at full resolution
   * before changing any of them. Keep the results so that Enter only resamples once. */
  private lossProblem(made: Map<HTMLCanvasElement, { r: Rect; c: HTMLCanvasElement }>): string | null {
    if (this.aff) return null;
    const B = this.B, fold = quadWarp(B, this.quad);
    if (!fold) return null;
    for (const it of this.items) {
      if (it.kind === 'maskFloat') {
        // With the thumbnail selected the mask itself is the live preview. Compare
        // the lifted pixels and coverage with the full-size result, never the preview.
        const { cov, m } = this.maskInfo!;
        const { r } = this.landing(this.doc!, it.src, it.sx, it.sy, true);
        const pixels = (c: HTMLCanvasElement) => this.read.get(c) ?? readPixels(c, 0, 0, c.width, c.height);
        const bend = (src: HTMLCanvasElement) => {
          const c = warp(this.read.get(src) ?? src, it.sx, it.sy, fold, r);
          made.set(src, { r, c });
          return c;
        };
        const piece = bend(it.src), coverage = bend(cov);
        if (!maskPieceHasDetail(pixels(piece), pixels(coverage), m.fill) &&
            maskPieceHasDetail(pixels(it.src), pixels(cov), m.fill)) return t('app.transformMaskLoss');
        continue;
      }
      if (it.kind === 'mask') {
        const { src, sx, sy } = it, mask = it.surface!;
        const { r } = this.landing(this.doc!, src, sx, sy, false, it);
        const c = warpMask(mask, this.extend(fold, src, sx, sy), r, true);
        if (!c) return t('app.transformMaskLoss');
        made.set(src, { r, c });
        continue;
      }
      if (it.kind !== 'content' && it.kind !== 'float') continue;
      const own = alphaBounds(it.src), part = own && rectIntersect(B, { x: it.sx + own.x, y: it.sy + own.y, w: own.w, h: own.h });
      if (!part) continue;
      const { r } = this.landing(this.doc!, it.src, it.sx, it.sy, true);
      const c = warp(this.read.get(it.src) ?? it.src, it.sx, it.sy, fold, r);
      made.set(it.src, { r, c });
      if (!alphaBounds(c)) return t('app.transformShape');
    }
    return null;
  }

  /** For a layer's mask: what it holds (see maskContentParts), found once; else undefined. */
  private heldOf(it: Item): Rect[] | undefined {
    if (it.kind !== 'mask' || !it.layer.mask) return undefined;
    return it.held ??= maskContentParts(it.layer.mask, this.doc ?? app.doc!);
  }

  /**
   * Where a canvas at (sx, sy) lands when the transform is applied: its outline there (`poly`) and the box of whole
   * pixels around it (`r`). Distorted or in perspective, only the part of the canvas that can land is taken. `boxed`
   * (a layer's pixels, a piece cut out: all within the box B): the part within B, since a layer's canvas may reach far
   * beyond its pixels, past the line where the perspective turns over, where its corners went nowhere near (the layer
   * came out empty, or «too large» by many digits). Otherwise (a mask, the selection) the part on the near side of that
   * line, as far as it lands over the picture or the box, and as far as what a mask holds (`held`, see heldOf) lands (see
   * below): their own area can land many times as large as the picture, with none of the pixels transformed there.
   * A folded box keeps everything to the two wings or the inside of the bend. A narrow but still convex
   * perspective also takes along the part of a selection or mask outside the box.
   * Not distorted, all of the canvas is taken; only where that is more than a canvas holds, a layer's pixels and masks are
   * cut as in perspective: a small layer made many times larger was refused for the size of its mask. `it`: the item, of
   * a layer's mask (one that shows the layer beyond its own area takes in the picture too).
   */
  private landing(d: Doc, src: { width: number; height: number }, sx: number, sy: number, boxed: boolean, it?: Item): { poly: P[]; r: Rect } {
    const whole = { x: sx, y: sy, w: src.width, h: src.height }, mask = it?.kind === 'mask' ? it : null, held = mask ? this.heldOf(mask) : undefined;
    const land = (trim: boolean) => {
      const l = this.landingOf(d, whole, boxed, held, trim);
      return mask?.surface?.fill === 255 ? { poly: l.poly, r: unionRect(l.r, { x: 0, y: 0, w: d.width, h: d.height }) } : l;
    };
    const all = land(false);
    return fits(all.r) || !(boxed || mask) ? all : land(true);
  }

  /** `trim`: a box not distorted, too, takes only what lands about it (see landing). */
  private landingOf(d: Doc, whole: Rect, boxed: boolean, held: Rect[] | undefined, trim: boolean): { poly: P[]; r: Rect } {
    if (this.aff && !trim) {
      const M = this.matrix(), poly = rectQuad(whole).map(p => new DOMPoint(p.x, p.y).matrixTransform(M));
      return { poly, r: quadBounds(poly) };
    }
    const B = this.B, fold = quadWarp(B, this.quad);
    if (!fold) return this.projectedLanding(d, whole, boxed, held, trim);
    const part = rectIntersect(whole, B);
    const poly = part ? fold.outline(part) : [];
    let r = poly.length ? quadBounds(poly) : null;
    if (!boxed && fold.margins && !within(whole, B)) {
      // A mask can be partly inside the frame and partly outside it. Keep both pieces.
      const margins = fold.margins;
      r = rectUnion(r, this.projectedLanding(d, marginBounds(margins, whole), false, held?.map(p => marginBounds(margins, p))).r);
    }
    return { poly, r: r ?? { x: Math.floor(this.quad[0].x), y: Math.floor(this.quad[0].y), w: 1, h: 1 } };
  }

  private projectedLanding(d: Doc, whole: Rect, boxed: boolean, held?: Rect[], trim = false): { poly: P[]; r: Rect } {
    // (trimmed: with a pixel around the box, over which its pixels fade out, many times larger as they are)
    const flat = isParallelogram(this.quad, 1e-6), e = flat && trim ? 1 : 0, h = this.hom();
    const B = { x: this.B.x - e, y: this.B.y - e, w: this.B.w + 2 * e, h: this.B.h + 2 * e };
    const box = quadBounds(e ? rectQuad(B).map(p => applyH(h, p.x, p.y)) : this.quad);
    const part = boxed ? rectIntersect(whole, B) : whole;
    const ref = { x: B.x + B.w / 2, y: B.y + B.h / 2 };
    // A mask or selection can reach beyond the box. Keep at least what lands over the picture.
    let reach = flat && !trim ? null : boxed ? box : unionRect(box, { x: 0, y: 0, w: d.width, h: d.height });
    // (what a mask holds is kept where it lands, past the picture and the box too, piece by piece, so that a piece
    // beyond the line does not take the others with it, no farther off than the picture's own width and height. But only
    // while that takes no more than four times the picture and the box, and a canvas holds it: a mask with something all
    // over it, a gradient, grew to nine pictures. Of such a mask what lands past the picture and the box is given up:
    // none of the transformed pixels are there)
    if (reach && held) {
      // (with some room around the box, and for the layers' shadows and glows: cut right at the edge of the pixels it
      // hides, a mask let them through there, a thin line, once transformed again, the more the smaller they were made;
      // and a hidden group's shadow showed once moved back over the picture)
      const room = 32 + reachOfLayers(this.items.map(it => it.layer));
      const wide = unionRect(reach, { x: box.x - room, y: box.y - room, w: box.w + 2 * room, h: box.h + 2 * room });
      if (fits(wide)) reach = wide;
      const near = unionRect(reach, { x: -d.width, y: -d.height, w: 3 * d.width, h: 3 * d.height });
      let grown = reach;
      for (const p of held) {
        // (with a pixel around it: resampled, its edge goes softly over into the value around it)
        const o = landingOutline(rectQuad({ x: p.x - 1, y: p.y - 1, w: p.w + 2, h: p.h + 2 }), h, ref, near);
        if (o.length) grown = unionRect(grown, rectIntersect(quadBounds(o), near) ?? grown);
      }
      if (grown.w * grown.h <= 4 * reach.w * reach.h && fits(grown)) reach = grown;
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
    // (exactly as it was: not a change either, unless there was one before, see Surface.marks)
    const back = (s: Surface, was: HTMLCanvasElement, x: number, y: number, marks: Set<number> | null) => {
      const same = s.unchanged(marks);
      s.replace(was, x, y);
      if (same) s.dirty = marks!;
    };
    for (const fi of this.floats) { back(fi.layer.content, fi.backup, fi.bx, fi.by, fi.marks); fi.layer.touch(); }
    if (this.maskInfo) { const mi = this.maskInfo; back(mi.m, mi.was, mi.wx, mi.wy, mi.marks); mi.layer.touch(); }
    this.doc = null; this.floats = []; this.floatSel = null; this.cut = null; this.maskInfo = null; this.vDue = null;
    this.items = [];
    this.textLayer = null;
    this.letGoPixels(); this.nudging = false;
    app.hideSelection = null;
    app.update('canvas', 'overlay');
  }

  deactivate() { if (this.active) this.apply(false, true); }
  /** leaving the picture or running a command applies the transform, as Enter does */
  finish() { if (this.active) this.apply(true, true); }
  busy() { return this.active; }

  /* ---------------- interaction ---------------- */
  /** When two corners coincide, a new drag resumes with the one the user just moved. */
  private lastCorner = 0;

  private handlePoints(q = this.quad): P[] {
    const mid = (a: P, b: P) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    return [q[0], mid(q[0], q[1]), q[1], mid(q[1], q[2]), q[2], mid(q[2], q[3]), q[3], mid(q[3], q[0])];
  }

  private hit(e: Pick<PEvent, 'x' | 'y' | 'sx' | 'sy'>): { kind: 'handle'; h: number } | { kind: 'move' } | { kind: 'rotate' } {
    const v = app.viewport;
    const hp = this.handlePoints().map(p => v.toScreen(p.x, p.y));
    // Take the nearest handle, with corners first on ties so a side pinched to a point can be pulled apart again.
    let best = -1, bd = 8;
    for (const i of [0, 2, 4, 6, 1, 3, 5, 7]) {
      const d = Math.hypot(hp[i].x - e.sx, hp[i].y - e.sy);
      if (d < bd || (best >= 0 && d === bd && i === this.lastCorner)) { best = i; bd = d; }
    }
    if (best >= 0) return { kind: 'handle', h: best };
    if (pointInPoly({ x: e.x, y: e.y }, this.quad)) return { kind: 'move' };
    return { kind: 'rotate' };
  }

  /**
   * The cursor at a picture point: what a press there would do, with the keys held now (the viewport asks again when
   * a key is pressed or let go, or the mode changes, without the mouse moving). A drag keeps the cursor it began with.
   */
  cursorAt(e: PointerPosition): string {
    if (!this.active) return 'default';
    if (this.drag) return this.cursor;
    const h = this.hit(e);
    let c = 'default';
    if (h.kind !== 'handle') c = h.kind;
    else {
      const hp = this.handlePoints();
      const center = quadCenter(this.quad);
      const p = hp[h.h];
      const ang = ((Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI + 360) % 180;
      c = ang < 22.5 || ang >= 157.5 ? 'ew-resize' : ang < 67.5 ? 'nwse-resize' : ang < 112.5 ? 'ns-resize' : 'nesw-resize';
      // type is not distorted (it would stop being type): Ctrl on a corner of a type layer still scales.
      // A handle that moves on its own shows the arrow with the icon of what it does: a corner in perspective
      // (the mode, Ctrl+Alt+Shift) Perspective's, any other (a corner distorted, a side moved: skewed) Distort's
      const act = this.handleAction(h.h, e);
      if (act !== 'scale') c = arrowBadgeCursor(act === 'perspective' && h.h % 2 === 0 ? 'perspective' : 'distort');
    }
    return c;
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
    // (the cursor the drag keeps: the keys may have changed since the pointer last moved)
    this.cursor = this.cursorAt(e);
    const h = this.hit(e);
    if (h.kind === 'handle' && h.h % 2 === 0) this.lastCorner = h.h;
    // (a press while an arrow key repeats: the preview drawn as applied again now, its keyup may come later)
    this.letGoKeys();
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
    if (!dr || !this.doc) return;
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
      const c = dr.aff ? { x: dr.aff.cx, y: dr.aff.cy } : quadCenter(dr.quad);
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
      if (dr.ctrl) {
        const qi = Math.floor(hi / 2);
        this.aff = null;
        if (corner && dr.perspective) {
          // Stay on the chosen side through the whole drag. Returning to the start lets the user change direction.
          if (Math.hypot(dx, dy) * this.doc.zoom < 3) dr.partner = undefined;
          else dr.partner ??= perspectiveSide(dr.quad, qi, dx, dy);
          this.quad = perspectiveQuad(dr.quad, qi, dx, dy, dr.partner);
        } else {
          let q: Quad | undefined;
          if (corner && snap) {
            const p = dr.quad[qi], stuck = snapPointIn(p.x + dx, p.y + dy, snap);
            const snapped = distortQuad(dr.quad, hi, stuck.x - p.x, stuck.y - p.y, e.shift, e.alt);
            // Keep following the pointer when a snap would leave the whole box without area.
            if (hasSurface(snapped)) {
              q = snapped;
              showHints({ x: stuck.x, y: stuck.y, w: 0, h: 0 }, snap, { gaps: false, x: ['min'], y: ['min'] });
            }
          }
          this.quad = q ?? distortQuad(dr.quad, hi, dx, dy, e.shift, e.alt);
        }
      } else {
        // Keep the initial grab offset, including on small or overlapping handles.
        const h = this.handlePoints(dr.quad)[hi], target = { x: h.x + dx, y: h.y + dy };
        const { proportional, fromCenter } = scaleMode(corner, e.shift, e.alt, keepRatio());
        if (this.aff && dr.aff) {
          const s = scaleBox(dr.aff, this.B.w, this.B.h, HANDLES[hi], target, proportional, fromCenter);
          this.aff = s.aff;
          this.quad = this.quadFromAffine(this.aff);
          if (snap) this.snapScale(snap, hi, s.anchor, proportional, fromCenter);
        } else {
          // a box already skewed or distorted is scaled as it looks (a type layer's after a skew too: it stays affine)
          this.quad = scaleQuad(dr.quad, HANDLES[hi], target, proportional, fromCenter);
        }
      }
    }
    this.redraw('options');
  }

  /** V, on the first press that sticks (View → Snap on, not a turn). */
  private findV() {
    const due = this.vDue;
    if (!due) return;
    this.vDue = null;
    this.V = snapScene(due, this.doc ?? app.doc!).moved;
  }

  /**
   * The box around what the transformed layers show (see V), as the box `q`, moved by (dx, dy), places it: exact, not
   * rounded to whole pixels.
   */
  private shownBox(q: Quad, dx = 0, dy = 0): Rect {
    const B = this.B, V = this.V;
    if (!V || !B.w || !B.h || (V.x === B.x && V.y === B.y && V.w === B.w && V.h === B.h)) return exactBounds(q, dx, dy);
    const folded = quadWarp(B, q);
    if (folded) return exactBounds(folded.outline(V), dx, dy);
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
        for (const tt of sideTargets(b0, ax, side, scene, { tol: T, gaps: true, own: !fromCenter, anchor: a })) {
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
    const moved = !!this.drag.last;
    this.drag = null;
    clearSmart();
    // (a distorted box drawn quickly while dragged is drawn as finely as Enter makes it once let go, see drawDistorted;
    // a mask being transformed too, see showMask)
    if (moved && !this.aff) this.redraw('overlay'); else app.update('overlay');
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

  keyup(e: KeyboardEvent) {
    this.keyChanged(e);
    if (e.key.startsWith('Arrow')) this.letGoKeys();
  }

  /** An arrow key held, let go (or the window lost the keyboard meanwhile): the preview drawn as applied again. */
  private letGoKeys = () => {
    if (!this.nudging) return;
    this.nudging = false;
    if (this.active) this.redraw('overlay');
  };

  keydown(e: KeyboardEvent) {
    if (!this.active) return false;
    this.keyChanged(e);
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { this.cancel(); return true; }
    const n = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0;
    const dy = e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0;
    if (dx || dy) {
      // (held, its repeats move the box quickly: see nudging; a single press is drawn as applied)
      this.nudging = e.repeat;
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
    const pivot = quadCenter(this.quad), c = v.toScreen(pivot.x, pivot.y);
    g.beginPath(); g.arc(c.x, c.y, 3, 0, Math.PI * 2); g.strokeStyle = '#fff'; g.stroke();
    g.restore();
  }

  /** The status bar's hint says what the handles do now: by the mode, and by «Keep proportions» for the ordinary one. */
  get hintKey() {
    return 'hint.transform' + (this.mode !== 'free' ? '.' + this.mode : keepRatio() ? '.ratio' : '');
  }

  /** The transform under way, for the test access (testhooks.ts): its mode, its box, and whether one is dragged. */
  state() {
    return {
      active: this.active, mode: this.mode, dragging: !!this.drag, aff: this.aff ? { ...this.aff } : null,
      quad: this.quad.map(p => [p.x, p.y] as [number, number]),
      // (the preview drawn quickly, an arrow key held: see nudging)
      quick: this.nudging,
      // (a distorted box: the tiles of the last drawing at the picture's full size, see drawDistorted)
      tiles: this.tileCounts ? { ok: this.tileCounts.ok, exact: this.tileCounts.exact.map(r => ({ ...r })), warped: this.tileCounts.warped } : null,
    };
  }

  /** How many pictures' pixels, or reduced copies of them, the transform keeps (none once it has ended: see read, rips). */
  keptPixels() { return this.read.size + [...this.rips.values()].reduce((n, m) => n + m.size, 0); }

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

/** The quad is a rectangle that stands square to the picture (not turned, skewed or distorted; flipped or turned by quarters it still is). */
function isSquare(q: Quad): boolean {
  const e = 1e-6;
  const level = (a: P, b: P) => Math.abs(a.y - b.y) < e, upright = (a: P, b: P) => Math.abs(a.x - b.x) < e;
  return (level(q[0], q[1]) && level(q[2], q[3]) && upright(q[1], q[2]) && upright(q[3], q[0]))
    || (upright(q[0], q[1]) && upright(q[2], q[3]) && level(q[1], q[2]) && level(q[3], q[0]));
}

/** The quad's bounds moved by (dx, dy), exact (quadBounds rounds them out to whole pixels). */
function exactBounds(q: P[], dx: number, dy: number): Rect {
  const xs = q.map(p => p.x + dx), ys = q.map(p => p.y + dy);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * What a mask holds: where it differs from the value around it, as the box around that within each square of a grid laid
 * over the mask, empty squares left out: finer than one box around all of it, so that one thing it holds far off does
 * not decide where all the others go (see landing). The value around it is the one beyond its own area; but in a mask no
 * smaller than the picture with one value all along its edge, that one (a mask that shows the layer, inverted or painted
 * black and opened over the layer, holds the opening, not all of the black).
 */
function maskContentParts(m: LayerMask, d: Doc): Rect[] {
  const W = m.w, Hh = m.h, src = maskDetail(m);
  const a = readPixels(src, 0, 0, W, Hh).data, at = (x: number, y: number) => a[(y * W + x) * 4 + 3];
  let around = W >= d.width && Hh >= d.height ? at(0, 0) : 0;
  for (let x = 0; around && x < W; x++) if (at(x, 0) !== around || at(x, Hh - 1) !== around) around = 0;
  for (let y = 0; around && y < Hh; y++) if (at(0, y) !== around || at(W - 1, y) !== around) around = 0;
  return partsWhere(a, W, Hh, m.x, m.y, v => v !== around);
}

/** The part of the picture in view in a pane (document coordinates; none: a point at its corner). */
function viewRect(v: Viewport, d: Doc): Rect {
  const a = v.toDoc(0, 0), b = v.toDoc(v.w, v.h);
  return rectIntersect({ x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }, { x: 0, y: 0, w: d.width, h: d.height }) ?? { x: 0, y: 0, w: 0, h: 0 };
}

/** How far the pixels of a layer reach by its style and those of the groups it is in (see reachOfLayers). */
function styleReach(l: Layer | null): number {
  return l ? (hasEffects(l.effects) ? effectsReach(l.effects) : 0) + styleReach(l.parent) : 0;
}

/** Is a wholly within b? */
function within(a: Rect, b: Rect): boolean {
  return a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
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
