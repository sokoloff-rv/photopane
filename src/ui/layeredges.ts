import { app } from '../app';
import type { Layer } from '../core/layer';
import type { Rect } from '../core/util';
import type { Doc } from '../core/document';
import { edgesOf, hasRough, refineRough, roughStamp, EdgeMode } from '../core/edges';
import { pointerHeld } from './viewport';
import type { Viewport } from './viewport';
import { pictureBounds } from './picturebounds';

/*
 * View → Show Layer Edges: a thin frame around the pixels of each layer selected in the Layers panel, and one in a
 * lighter blue around the layer whose row the pointer is over there. Drawn over the picture (never into it), one
 * screen pixel wide at any zoom, just outside the pixels it goes around.
 */

/** The selected layers' frame, and the hovered one's. */
const SELECTED = '#0a84ff';
const HOVERED = '#8cc6ff';
/** Around each frame, a faint dark line on its outer side: it stays visible on white (the pixels inside stay clear). */
const UNDER = 'rgba(0, 0, 0, 0.3)';

/** The layer whose row in the Layers panel the pointer is over (its id), or null. */
let hoverId: number | null = null;

/**
 * A tool whose work under way is shown in place of a layer's pixels (a transform's preview, lifted pixels dragged):
 * where the layer shows meanwhile, given the box around its pixels as they are; undefined when the tool leaves it as
 * it is.
 */
interface Previewing {
  previewBounds?(l: Layer, own: Rect | null): Rect | null | undefined;
  hoverLayers?(d: Doc): Layer[] | null;
}

/** Rows of the Layers panel: the pointer over one shows that layer's frame (while the option is on). */
export function installLayerEdges(panelBody: HTMLElement) {
  const hover = (id: number | null) => {
    if (id === hoverId) return;
    hoverId = id;
    if (app.settings.layerEdges === true) app.update('overlay');
  };
  panelBody.addEventListener('pointerover', e => {
    const row = (e.target as Element | null)?.closest?.<HTMLElement>('.lrow');
    hover(row?.dataset.id ? +row.dataset.id : null);
  });
  panelBody.addEventListener('pointerleave', () => hover(null));
}

/** The frames being shown: the box each goes around (document coordinates), and whether it is the hovered layer's. */
export function shownEdges(d: Doc | null = app.doc): { r: Rect; hover: boolean }[] {
  if (!d) return [];
  const viewOn = app.settings.layerEdges === true;
  const tool = app.tool as Previewing;
  const toolHover = d === app.doc ? tool.hoverLayers?.(d) ?? null : null;
  if (!viewOn && !toolHover?.length) return [];
  const out: { r: Rect; hover: boolean }[] = [];
  // (a layer under a tool's preview: where it shows now)
  const preview = (x: Layer, own: Rect | null) => (d === app.doc ? tool.previewBounds?.(x, own) : undefined);
  const leaf = (x: Layer, own: Rect | null) => { const p = preview(x, own); return p === undefined ? own : p; };
  // While a button is held (a stroke, a drag) the pixels are not read: the frames follow without slowing it down. (A
  // layer under a preview is read: its pixels changed once, as the tool took a piece of them, and stay so meanwhile.)
  const held = pointerHeld();
  const away = (x: Layer) => preview(x, null) !== undefined;
  const mode = (x: Layer): EdgeMode => (held && !away(x) ? 'quick' : 'normal');
  const seen = new Set<Layer>();
  // (only what is visible in the picture has a frame)
  const add = (l: Layer, hover: boolean) => {
    if (seen.has(l) || !l.effectiveVisible) return;
    seen.add(l);
    const r = edgesOf(l, d, { mode, leaf, away });
    if (r) out.push({ r, hover });
  };
  if (viewOn) {
    const sel = d === app.doc ? app.layersPanel.selected() : [];
    const h = hoverId === null ? null : d.find(hoverId);
    // (the hovered one first: a selected layer's frame is drawn over it where they meet; a selected layer's row hovered
    // keeps just its own frame)
    if (h && !sel.includes(h)) add(h, true);
    if (toolHover) for (const l of toolHover) if (!sel.includes(l)) add(l, true);
    for (const l of sel) add(l, false);
  } else if (toolHover) {
    for (const l of toolHover) add(l, true);
  }
  return out;
}

/** Where a document point lies on the overlay, in its pixels (the device's), as the picture is drawn there. */
export function toDevice(v: Viewport, d: Doc, x: number, y: number): { x: number; y: number } {
  const b = pictureBounds(d, v.dpr);
  return { x: Math.round(b.x + x * b.sx), y: Math.round(b.y + y * b.sy) };
}

/** The frames on the overlay `g` of viewport v (in its CSS pixels; drawn in the device's own, so they stay sharp). */
export function drawLayerEdges(g: CanvasRenderingContext2D, v: Viewport) {
  const d = v.doc;
  if (!d) return;
  const frames = shownEdges(d);
  // the boxes found the quick way (a layer moved, painted on) are checked against its pixels once the mouse is let go
  if (hasRough()) refineLater();
  if (!frames.length) return;
  const viewOn = app.settings.layerEdges === true;
  const lw = Math.max(1, Math.round(v.dpr));
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  for (const f of frames) {
    const a = toDevice(v, d, f.r.x, f.r.y), b = toDevice(v, d, f.r.x + f.r.w, f.r.y + f.r.h);
    // the line just outside the pixels (a layer smaller than a screen pixel still gets a box)
    const x0 = a.x - lw, y0 = a.y - lw, x1 = Math.max(b.x, a.x + 1), y1 = Math.max(b.y, a.y + 1);
    const w = x1 + lw - x0, h = y1 + lw - y0;
    g.fillStyle = UNDER;
    ring(g, x0 - lw, y0 - lw, w + 2 * lw, h + 2 * lw, lw);
    g.fillStyle = f.hover && viewOn ? HOVERED : SELECTED;
    ring(g, x0, y0, w, h, lw);
  }
  g.restore();
}

/** A rectangle's outline `t` pixels thick, inside x, y, w × h. */
function ring(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t: number) {
  if (w <= 0 || h <= 0) return;
  if (w <= 2 * t || h <= 2 * t) { g.fillRect(x, y, w, h); return; }
  g.fillRect(x, y, w, t);
  g.fillRect(x, y + h - t, w, t);
  g.fillRect(x, y + t, t, h - 2 * t);
  g.fillRect(x + w - t, y + t, t, h - 2 * t);
}

let refineTimer = 0;
/**
 * A moment after the last box was found the quick way, with no button held: the boxes not exact yet read from the
 * pixels. (Not put off by every drawing of the overlay: the selection's outline redraws it all the time.)
 */
function refineLater() {
  if (refineTimer) return;
  const was = roughStamp();
  refineTimer = window.setTimeout(() => {
    refineTimer = 0;
    if (pointerHeld() || roughStamp() !== was) { refineLater(); return; }
    if (refineRough()) app.update('overlay');
  }, 300);
}
