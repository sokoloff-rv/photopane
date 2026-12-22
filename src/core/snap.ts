import { app } from '../app';
import type { Doc } from './document';
import { Layer, hasEffects } from './layer';
import { Rect } from './util';
import { pixelBounds, groupReveal } from './edges';
import {
  Scene, GapMark, Anchor, MoveOptions, GuideSnapResult, snapMove, snapHints, snapPointTo as pointToScene, snapCornerTo, snapGuideTo, visibleBoxes, sceneObjects, unionBoxes,
} from './snapgeometry';

/*
 * View → Snap for the tools: what in the current picture a dragged thing sticks to (its scene: the canvas, the guides
 * and the boxes of what the other layers show), and the hints drawn meanwhile. The rules themselves are in
 * snapgeometry.ts, which knows nothing of the app.
 */

/**
 * A line shown while something sticks to it (document coordinates): upright at `x` or level at `y`, drawn between
 * `from` and `to` along it (across the whole view when they are not given).
 */
export interface SmartLine { x?: number; y?: number; from?: number; to?: number }
/** Lines shown while snapping (document coords). */
export const smartLines: SmartLine[] = [];
/** The equal gaps shown while snapping (document coords). */
export const smartGaps: GapMark[] = [];

export function snapEnabled() { return app.settings.snap !== false; }

/** How near (in document pixels: 7 screen pixels) an edge sticks to a target. */
export const tol = () => 7 / (app.doc?.zoom || 1);

export type { Scene } from './snapgeometry';

/** How many scenes have been found (each asks every layer for its box): for the tests. */
export const snapCounts = { scenes: 0 };

/**
 * What a drag sticks to in document d, and what is dragged. `moving`: the layers moved (a group stands for its
 * layers); they are not among the objects. `moved`: the box around what they show (see visibleBoxes), null when
 * they show nothing. The boxes are those View → Show Layer Edges draws (kept for each layer until it changes, so a
 * drag reads no pixels of the layers that stay). A photo clipped to a frame and slid within it on its own (all that
 * moves is clipped to layers that stay) sticks to its frame only, besides the canvas and the guides.
 */
export function snapScene(moving: ReadonlySet<Layer> | null, d: Doc = app.doc!): { scene: Scene; moved: Rect | null } {
  snapCounts.scenes++;
  const r = visibleBoxes<Layer>(d.root.children, {
    own: l => pixelBounds(l, d),
    groupCut: (g, u) => groupReveal(g, u, d, 'normal', true),
    moving: moving ? l => moving.has(l) : undefined,
    styled: l => hasEffects(l.effects),
  });
  const moved = unionBoxes(r.moved);
  return {
    scene: { width: d.width, height: d.height, guides: d.guides, objects: sceneObjects(r.clipsOnly ? r.frames : r.fixed, d.width, d.height, moved) },
    moved,
  };
}

/** The box around what these layers show together (the layers linked or grouped with them are not added). */
export function shownBounds(layers: readonly Layer[], d: Doc = app.doc!): Rect | null {
  return snapScene(new Set(layers), d).moved;
}

/** A scene with the canvas and the guides only (what frames that are not layers stick to). */
export function plainScene(d: Doc = app.doc!): Scene {
  return { width: d.width, height: d.height, guides: d.guides, objects: [] };
}

/**
 * A box moved whole over a scene: by how much it shifts to stick (nothing with snapping off). The hints are not
 * shown yet: the caller puts the box where it will really lie (whole pixels) and calls showHints.
 */
export function snapBox(box: Rect, scene: Scene, o: Omit<MoveOptions, 'tol'> = {}): { dx: number; dy: number } {
  if (!snapEnabled()) return { dx: 0, dy: 0 };
  return snapMove(box, scene, { gaps: true, ...o, tol: tol() });
}

/**
 * A point over a scene: where it sticks to the lines, each way on its own. It is taken for an edge (a corner of a
 * frame): objects' middles only with `mids`.
 */
export function snapPointIn(x: number, y: number, scene: Scene, mids = false): { x: number; y: number } {
  return snapEnabled() ? pointToScene(x, y, scene, tol(), mids) : { x, y };
}

/**
 * The moving corner of a frame being drawn from `anchor`: sticks to lines, equal gaps and canvas margins (including
 * equal margins from opposite canvas edges).
 */
export function snapCornerIn(
  anchor: { x: number; y: number }, cur: { x: number; y: number }, scene: Scene, o: { gaps?: boolean; own?: boolean; whole?: boolean; least?: { w: number; h: number } } = {},
): { x: number; y: number } {
  return snapEnabled() ? snapCornerTo(anchor, cur, scene, { gaps: true, ...o, tol: tol() }) : { x: cur.x, y: cur.y };
}

/** How near (in document pixels: 6 screen pixels) a dragged guide gently sticks to derived spacing / margin positions. */
export const guideTol = () => 6 / (app.doc?.zoom || 1);

/** Snap a dragged guide to canvas/object lines and derived guide layout positions, recording smart hints. */
export function snapGuideIn(axis: 'h' | 'v', at: number, cross: number, scene: Scene): GuideSnapResult {
  clearSmart();
  if (!snapEnabled()) return { pos: Math.round(at), snapped: false, lines: [], gaps: [] };
  const r = snapGuideTo(axis, at, cross, scene, tol(), guideTol());
  smartLines.push(...r.lines);
  smartGaps.push(...r.gaps);
  return r;
}

/**
 * The hints for a box as it now lies (in place of those shown): the lines it is on and its equal gaps. `whole`: the
 * box is kept on whole pixels, so a line or gap half a pixel off counts as held. `x`, `y`: the parts of the box that
 * were free to stick, each way (all by default; none: nothing shown that way).
 */
export function showHints(
  box: Rect, scene: Scene,
  o: { whole?: boolean; gaps?: boolean; x?: readonly Anchor[]; y?: readonly Anchor[]; gapX?: readonly Anchor[]; gapY?: readonly Anchor[] } = {},
) {
  clearSmart();
  if (!snapEnabled()) return;
  const h = snapHints(box, scene, { eps: o.whole ? 0.5 : 0.01, gaps: o.gaps !== false, x: o.x, y: o.y, gapX: o.gapX, gapY: o.gapY });
  smartLines.push(...h.lines);
  smartGaps.push(...h.gaps);
}

/* ---------------- plain lists of lines (the Crop tool's frame) ---------------- */

export interface Targets { xs: number[]; ys: number[] }

/** Snap targets: document edges/center and guides. */
export function collectTargets(): Targets {
  const d = app.doc!;
  return { xs: [0, d.width / 2, d.width, ...d.guides.v], ys: [0, d.height / 2, d.height, ...d.guides.h] };
}

/** Snap a moving rect: returns adjusted delta and records smart guide lines. */
export function snapRect(r: Rect, t: Targets): { dx: number; dy: number } {
  clearSmart();
  if (!snapEnabled()) return { dx: 0, dy: 0 };
  const T = tol();
  const best = (vals: number[], targets: number[]) => {
    let bd = Infinity, bt = 0;
    for (const v of vals) for (const tt of targets) { const dd = tt - v; if (Math.abs(dd) < Math.abs(bd) && Math.abs(dd) <= T) { bd = dd; bt = tt; } }
    return bd === Infinity ? null : { d: bd, t: bt };
  };
  const bx = best([r.x, r.x + r.w / 2, r.x + r.w], t.xs);
  const by = best([r.y, r.y + r.h / 2, r.y + r.h], t.ys);
  if (bx) smartLines.push({ x: bx.t });
  if (by) smartLines.push({ y: by.t });
  return { dx: bx ? bx.d : 0, dy: by ? by.d : 0 };
}

/** Snap a single point to the given targets (each way on its own) and record the lines. */
export function snapPointTo(x: number, y: number, t: Targets): { x: number; y: number } {
  clearSmart();
  if (!snapEnabled()) return { x, y };
  const T = tol();
  let sx = x, sy = y;
  let dx = T + 1, dy = T + 1;
  for (const tx of t.xs) if (Math.abs(tx - x) < dx) { dx = Math.abs(tx - x); sx = tx; }
  for (const ty of t.ys) if (Math.abs(ty - y) < dy) { dy = Math.abs(ty - y); sy = ty; }
  if (dx > T) sx = x; else smartLines.push({ x: sx });
  if (dy > T) sy = y; else smartLines.push({ y: sy });
  return { x: sx, y: sy };
}

export function clearSmart() { smartLines.length = 0; smartGaps.length = 0; }
