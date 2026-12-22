import { Layer, Surface, TILE, LayerKind, BlendMode, LayerEffects, TextData, LayerColor } from './layer';
import { Selection } from './selection';
import { createCanvas, ctx2d, uid, readPixels, clamp } from './util';
import { type Doc, type GuideColors, copyGuideColors } from './document';

type Tile = ImageData | null;

interface SurfSnap { x: number; y: number; w: number; h: number; fill: 0 | 255; tiles: Tile[]; enabled?: boolean }

interface LayerSnap {
  id: number; kind: LayerKind; name: string; visible: boolean; opacity: number; blend: BlendMode;
  clipped: boolean; lockAlpha: boolean; expanded: boolean; color: LayerColor; link: number; effects: string; fillOpacity: number; text: string | null;
  content: SurfSnap; mask: SurfSnap | null; children: LayerSnap[];
}

interface DocSnap {
  w: number; h: number; layers: LayerSnap[]; activeId: number; editMask: boolean;
  /** Doc.picked: the other layers selected in the Layers panel */
  picked?: number[];
  sel: Uint32Array | null; selObj: Selection | null;
  /** the selection's part beyond the document's edges (moved there with its pixels), which `sel` does not hold */
  selOut?: ReturnType<Selection['outsideRle']>;
  /** what a tool keeps with the step (the Move tool: the pieces it put down, which still float), for recent steps */
  float?: unknown;
  /** the document's ICC profile (the same bytes object while it is unchanged) */
  icc?: Uint8Array | null;
  /** Doc.scaleX, scaleY */
  scale?: [number, number];
  /** Doc.ppi */
  ppi?: number;
  /** Doc.guides (a copy) */
  guides?: { h: number[]; v: number[] };
  /** Doc.guideColors (a copy) */
  guideColors?: GuideColors;
}

/**
 * What a tool keeps with a step, for a copy of the document whose layers are `id`'s: the Move tool's pieces (see
 * FloatSnap in tools/basic.ts) name their layers by `layerId`, and the copy's layers have ids of their own. (The pieces'
 * canvases are shared: they are not drawn into once kept.)
 */
function floatFor(f: unknown, id: (n: number) => number): unknown {
  const puts = (f as { puts?: { layerId: number }[] } | undefined)?.puts;
  return puts ? { ...(f as object), puts: puts.map(u => ({ ...u, layerId: id(u.layerId) })) } : undefined;
}

/** (copied both ways: the guides of the document are changed in place as they are dragged) */
const copyGuides = (g: { h: number[]; v: number[] }) => ({ h: [...g.h], v: [...g.v] });

export interface HistoryEntry { label: string; snap: DocSnap; bytes: number }

/** How many steps a picture keeps: Edit → Settings → Performance (fewer save memory on large pictures). */
export const HISTORY_STEPS = { def: 100, min: 10, max: 200 };
let maxSteps = HISTORY_STEPS.def;
export function setHistoryLimit(n: number) { maxSteps = clamp(Math.round(n) || HISTORY_STEPS.def, HISTORY_STEPS.min, HISTORY_STEPS.max); }
const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;

export class History {
  entries: HistoryEntry[] = [];
  index = -1;
  /** How many steps were ever made. With as many kept as the settings allow, a new one has the number (`index`) of the one before it. */
  made = 0;
  private cache = new WeakMap<Surface, SurfSnap>();
  /** The version of its layer each surface had when its tiles in `cache` were taken or put back (see kept). */
  private vers = new WeakMap<Surface, number>();
  private newBytes = 0;
  /** what a tool kept with the step forget() left the document at: the next step made takes it (see forget) */
  private keptFloat: unknown;

  constructor(private doc: Doc) {}

  get canUndo() { return this.index > 0; }
  get canRedo() { return this.index < this.entries.length - 1; }

  push(label: string) {
    this.newBytes = 0;
    const snap = this.snapshot();
    // (the first step after forget(): the pieces a move put down still float on it)
    if (this.keptFloat !== undefined && this.index < 0) snap.float = this.keptFloat;
    this.keptFloat = undefined;
    this.add({ label, snap, bytes: this.newBytes });
  }

  /**
   * A step that changes the guides alone: the picture as the current step has it (the very same layers, see
   * samePicture, and the pieces a move put down, which float on), with the guides as they are now. The layers are not
   * read: they may show what is not done yet (a transform under way, the preview of an open correction window), which
   * may still be cancelled.
   */
  pushGuides(label: string) {
    const e = this.entries[this.index];
    if (!e) return this.push(label);
    this.add({ label, snap: { ...e.snap, guides: copyGuides(this.doc.guides), guideColors: copyGuideColors(this.doc.guideColors) }, bytes: 0 });
  }

  /** Whether two steps have the same picture: only steps of the guides (pushGuides) lie between them. */
  samePicture(a: HistoryEntry | undefined, b: HistoryEntry | undefined): boolean { return !!a && a.snap.layers === b?.snap.layers; }

  /** The document's layers its current step has: without one only begun (a text box with nothing typed in it yet). */
  get layers(): Layer[] {
    const ids = new Set<number>(), add = (ls: LayerSnap[]) => { for (const l of ls) { ids.add(l.id); add(l.children); } };
    add(this.entries[this.index]?.snap.layers ?? []);
    return this.doc.layers.filter(l => ids.has(l.id));
  }

  /** The step goes after the current one, in place of the undone ones. */
  private add(e: HistoryEntry) {
    this.entries.splice(this.index + 1);
    this.entries.push(e);
    this.index = this.entries.length - 1;
    this.made++;
    // keep live selection objects only for recent steps (they hold document-sized canvases)
    for (let i = 0; i < this.entries.length - 3; i++) this.entries[i].snap.selObj = null;
    // and the floating pieces of moves (each one's pixels and what they cover) for a few more
    for (let i = 0; i < this.entries.length - 10; i++) this.entries[i].snap.float = undefined;
    this.trim();
  }

  /** Replace the label/state of the current step (used for continuous edits). */
  amend(label?: string) {
    if (this.index < 0) return this.push(label || '');
    this.newBytes = 0;
    const e = this.entries[this.index];
    e.snap = this.snapshot();
    e.bytes += this.newBytes;
    if (label) e.label = label;
  }

  /**
   * No more steps than the settings allow (lowered there, or a new step pushed): the oldest go first. The current
   * state always stays; only if it is the first one left do the furthest undone steps go too.
   */
  limit() {
    while (this.entries.length > maxSteps && this.index > 0) { this.entries.shift(); this.index--; }
    if (this.entries.length > maxSteps) this.entries.splice(maxSteps);
  }

  private trim() {
    this.limit();
    let total = this.entries.reduce((s, e) => s + e.bytes, 0);
    while (total > MAX_BYTES && this.entries.length > 5) {
      total -= this.entries[0].bytes;
      this.entries.shift(); this.index--;
    }
  }

  /**
   * Take over a copy of another document's history (Compare): the steps share their immutable tiles,
   * layer ids are remapped so both documents stay independent, and the current step is restored here. The pieces a
   * move put down float on in the copy too (moved again there, they are lifted off what they covered, see floatFor).
   * `only`: the copy has this one step instead, and is as it left the picture.
   */
  adopt(src: History, only?: HistoryEntry) {
    const ids = new Map<number, number>();
    const id = (n: number) => { let v = ids.get(n); if (v === undefined) { v = uid(); ids.set(n, v); } return v; };
    const layer = (l: LayerSnap): LayerSnap => ({ ...l, id: id(l.id), children: l.children.map(layer) });
    // (the steps of the guides share their layers in the copy too, see samePicture)
    const trees = new Map<LayerSnap[], LayerSnap[]>();
    const tree = (t: LayerSnap[]) => { let c = trees.get(t); if (!c) trees.set(t, c = t.map(layer)); return c; };
    this.entries = (only ? [only] : src.entries).map(e => ({
      label: e.label, bytes: e.bytes,
      snap: {
        ...e.snap, layers: tree(e.snap.layers), activeId: e.snap.activeId >= 0 ? id(e.snap.activeId) : -1, picked: e.snap.picked?.map(id),
        selObj: null, float: floatFor(e.snap.float, id),
      },
    }));
    this.index = only ? 0 : src.index;
    if (this.index >= 0) this.restore(this.entries[this.index].snap, true);
  }

  /**
   * The steps are forgotten, the document left as it is now (a copy that starts its own history: the tab menu's
   * Duplicate). What the steps knew of its layers' pixels stays, so that the first step made after shares them, and so
   * do the pieces the move of the current step put down: they float on with that first step.
   */
  forget() {
    this.keptFloat = this.entries[this.index]?.snap.float;
    this.entries = [];
    this.index = -1;
  }

  /**
   * Other layers were selected in the Layers panel, or another layer made the active one (its pixels or its mask), by
   * hand: no step of its own, as what is selected is not undone. The current step takes them as they are now, so that
   * undoing the next step gives back the layers it was made on (Undo of grouping two layers selects the two again, not
   * the layer that was active when the step before it was made).
   */
  selectionChanged() {
    const e = this.entries[this.index], d = this.doc;
    if (!e) return;
    e.snap.activeId = d.activeId;
    e.snap.editMask = d.editMask;
    e.snap.picked = [...d.picked];
  }

  /** The document as the current step has it: a change that failed halfway, before a step of its own was made, is gone. */
  putBack() { const e = this.entries[this.index]; if (e) this.restore(e.snap); }

  undo() { if (this.canUndo) this.goto(this.index - 1); }
  redo() { if (this.canRedo) this.goto(this.index + 1); }

  goto(i: number) {
    if (i < 0 || i >= this.entries.length || i === this.index) return;
    const from = this.entries[this.index], to = this.entries[i];
    this.index = i;
    if (!this.samePicture(from, to)) { this.restore(to.snap); return; }
    // only the guides differ: the layers chosen, the mask edited and the selection stay as they are now, and are this
    // step's from now on (else a stroke made next and undone would give back the layer chosen when the step was made)
    this.restoreGuides(to.snap);
    this.selectionChanged();
  }

  /* ---------------- snapshot ---------------- */
  private snapSurface(s: Surface): SurfSnap {
    const prev = this.cache.get(s);
    let tiles: Tile[];
    const cols = s.cols, rows = s.rows;
    const sameGeom = prev && prev.w === s.w && prev.h === s.h && s.dirty !== 'all';
    if (sameGeom && (s.dirty as Set<number>).size === 0) {
      tiles = prev!.tiles;
    } else {
      tiles = sameGeom ? prev!.tiles.slice() : new Array(cols * rows).fill(null);
      const indices = sameGeom ? [...(s.dirty as Set<number>)] : [...Array(cols * rows).keys()];
      // the changed tiles are read row by row: one strip per tile row, from its first to its last changed
      // tile (through a CPU copy, so the layer stays on the GPU); one box around all of them could be the
      // whole layer for a diagonal stroke
      const rowsOf = new Map<number, number[]>();
      for (const idx of indices) { const ty = Math.floor(idx / cols); const r = rowsOf.get(ty); if (r) r.push(idx); else rowsOf.set(ty, [idx]); }
      const strips = new Map<number, { x0: number; w: number; data: Uint8ClampedArray }>();
      for (const [ty, list] of rowsOf) {
        const y = ty * TILE, h = Math.min(TILE, s.h - y);
        let c0 = cols, c1 = -1;
        for (const idx of list) { const tx = idx % cols; if (tx < c0) c0 = tx; if (tx > c1) c1 = tx; }
        const x0 = c0 * TILE, x1 = Math.min(s.w, (c1 + 1) * TILE);
        if (h > 0 && x1 > x0) strips.set(ty, { x0, w: x1 - x0, data: readPixels(s.canvas, x0, y, x1 - x0, h).data });
      }
      for (const idx of indices) {
        const tx = idx % cols, ty = Math.floor(idx / cols);
        const x = tx * TILE, y = ty * TILE;
        const w = Math.min(TILE, s.w - x), h = Math.min(TILE, s.h - y);
        const strip = strips.get(ty);
        if (w <= 0 || h <= 0 || !strip) continue;
        const img = new ImageData(w, h);
        for (let r = 0; r < h; r++) {
          const o = (r * strip.w + (x - strip.x0)) * 4;
          img.data.set(strip.data.subarray(o, o + w * 4), r * w * 4);
        }
        const d = img.data;
        let empty = true;
        for (let k = 3; k < d.length; k += 4) if (d[k]) { empty = false; break; }
        tiles[idx] = empty ? null : img;
        if (!empty) this.newBytes += d.length;
      }
    }
    const snap: SurfSnap = { x: s.x, y: s.y, w: s.w, h: s.h, fill: s.fill, tiles };
    this.cache.set(s, snap);
    s.dirty = new Set();
    return snap;
  }

  /**
   * A surface's pixels as the last step made or gone back to keeps them (TILE × TILE tiles, null where empty) and its
   * layer's version then: while the layer still has that version they are its pixels as they are now, read from memory
   * (View → Show Layer Edges finds its box in them instead of reading the layer back from the video card).
   */
  kept(s: Surface): { tiles: readonly (ImageData | null)[]; x: number; y: number; w: number; h: number; ver: number } | null {
    const snap = this.cache.get(s), ver = this.vers.get(s);
    return snap && ver !== undefined ? { tiles: snap.tiles, x: snap.x, y: snap.y, w: snap.w, h: snap.h, ver } : null;
  }

  private snapLayer(l: Layer): LayerSnap {
    let mask: SurfSnap | null = null;
    if (l.mask) { mask = { ...this.snapSurface(l.mask), enabled: l.mask.enabled }; this.vers.set(l.mask, l.version); }
    this.vers.set(l.content, l.version);
    return {
      id: l.id, kind: l.kind, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend,
      clipped: l.clipped, lockAlpha: l.lockAlpha, expanded: l.expanded, color: l.color, link: l.link,
      effects: JSON.stringify(l.effects), fillOpacity: l.fillOpacity, text: l.text ? JSON.stringify(l.text) : null,
      content: this.snapSurface(l.content), mask,
      children: l.children.map(c => this.snapLayer(c)),
    };
  }

  private snapshot(): DocSnap {
    const d = this.doc;
    let sel: Uint32Array | null = null, selOut: DocSnap['selOut'] = null;
    const prevSel = this.index >= 0 ? this.entries[this.index]?.snap : undefined;
    if (d.selection) {
      if (prevSel && prevSel.selObj === d.selection) { sel = prevSel.sel; selOut = prevSel.selOut ?? null; }
      else {
        sel = d.selection.rle(); this.newBytes += sel.byteLength;
        selOut = d.selection.outsideRle(); if (selOut) this.newBytes += selOut.rle.byteLength;
      }
    }
    return {
      w: d.width, h: d.height, layers: d.root.children.map(l => this.snapLayer(l)),
      activeId: d.activeId, editMask: d.editMask, picked: [...d.picked], sel, selObj: d.selection, selOut, icc: d.iccProfile, scale: [d.scaleX, d.scaleY], ppi: d.ppi,
      guides: copyGuides(d.guides),
      guideColors: copyGuideColors(d.guideColors),
    };
  }

  /* ---------------- restore ---------------- */
  private restoreSurface(s: Surface | null, snap: SurfSnap): Surface {
    const cached = s ? this.cache.get(s) : undefined;
    if (s && cached && cached.w === snap.w && cached.h === snap.h && s.w === snap.w && s.h === snap.h && s.dirty !== 'all') {
      const g = s.ctx;
      const dirty = s.dirty as Set<number>;
      for (let i = 0; i < snap.tiles.length; i++) {
        if (cached.tiles[i] === snap.tiles[i] && !dirty.has(i)) continue;
        this.putTile(g, snap, i);
      }
    } else {
      if (!s) s = new Surface(snap.w, snap.h, snap.x, snap.y, snap.fill);
      const c = createCanvas(snap.w, snap.h);
      const g = ctx2d(c);
      for (let i = 0; i < snap.tiles.length; i++) if (snap.tiles[i]) this.putTile(g, snap, i);
      s.canvas = c;
    }
    s.x = snap.x; s.y = snap.y; s.fill = snap.fill;
    s.dirty = new Set();
    this.cache.set(s, snap);
    return s;
  }

  private putTile(g: CanvasRenderingContext2D, snap: SurfSnap, i: number) {
    const cols = Math.ceil(snap.w / TILE);
    const x = (i % cols) * TILE, y = Math.floor(i / cols) * TILE;
    const t = snap.tiles[i];
    if (t) g.putImageData(t, x, y);
    else g.clearRect(x, y, TILE, TILE);
  }

  private restoreLayer(snap: LayerSnap, existing: Map<number, Layer>, parent: Layer): Layer {
    let l = existing.get(snap.id);
    // (a group is opened and closed by hand, which is no step: only one brought back is as the step has it)
    if (!l) { l = new Layer(snap.kind, snap.name); l.id = snap.id; l.expanded = snap.expanded; }
    l.kind = snap.kind; l.name = snap.name; l.visible = snap.visible; l.opacity = snap.opacity;
    l.blend = snap.blend; l.clipped = snap.clipped; l.lockAlpha = snap.lockAlpha; l.color = snap.color;
    l.link = snap.link;
    l.effects = JSON.parse(snap.effects) as LayerEffects;
    l.fillOpacity = snap.fillOpacity;
    l.text = snap.text ? (JSON.parse(snap.text) as TextData) : null;
    l.content = this.restoreSurface(existing.has(snap.id) ? l.content : null, snap.content);
    if (snap.mask) {
      const m = this.restoreSurface(l.mask, snap.mask) as Surface & { enabled: boolean };
      m.enabled = !!snap.mask.enabled;
      l.mask = m;
    } else l.mask = null;
    l.parent = parent;
    l.children = snap.children.map(c => this.restoreLayer(c, existing, l!));
    l.touch();
    this.vers.set(l.content, l.version);
    if (l.mask) this.vers.set(l.mask, l.version);
    return l;
  }

  private restoreGuides(snap: DocSnap) {
    if (!snap.guides) return;
    this.doc.guides = copyGuides(snap.guides);
    if (snap.guideColors) this.doc.guideColors = copyGuideColors(snap.guideColors);
  }

  /** `own`: the layers selected in the Layers panel are the step's own (a copy of the document starts with them). */
  private restore(snap: DocSnap, own = false) {
    const d = this.doc;
    const existing = new Map<number, Layer>(), was = d.activeId;
    for (const l of d.root.descendants()) existing.set(l.id, l);
    // (the group each layer selected in the Layers panel is in now, see the end)
    const pickedIn = new Map<number, Layer | null>();
    for (const id of d.picked) { const l = existing.get(id); if (l) pickedIn.set(id, l.parent); }
    d.width = snap.w; d.height = snap.h;
    [d.scaleX, d.scaleY] = snap.scale ?? [1, 1];
    d.ppi = snap.ppi ?? d.ppi;
    this.restoreGuides(snap);
    d.root.children = snap.layers.map(s => this.restoreLayer(s, existing, d.root));
    d.activeId = snap.activeId;
    d.editMask = snap.editMask;
    if (snap.selObj && snap.selObj.width === snap.w && snap.selObj.height === snap.h) d.selection = snap.selObj;
    else {
      // (with its part beyond the edges, so a piece moved out and back after an undo comes back whole)
      const s = snap.sel ? Selection.fromRle(snap.sel, snap.w, snap.h) : null;
      d.selection = s && snap.selOut ? s.withOutside(snap.selOut) : s;
    }
    snap.selObj = d.selection;
    if (snap.icc !== undefined && snap.icc !== d.iccProfile) d.setIccProfile(snap.icc);
    if (!d.find(d.activeId)) d.activeId = d.root.children[d.root.children.length - 1]?.id ?? -1;
    // (another layer made active in a group closed by hand: the group opens, so that it is seen what is drawn on next)
    if (d.activeId !== was) for (let p = d.find(d.activeId)?.parent; p?.parent; p = p.parent) p.expanded = true;
    // several layers selected in the Layers panel stay selected while they are the same layers, each in the same group,
    // with the active layer the step gives back among them (a flip undone leaves the layers it turned selected);
    // otherwise the step's own are taken back, those the next step was made on (see selectionChanged): Undo of Ungroup
    // selects the groups again, not the layers it took out of them, Undo of Group or Merge the layers grouped or merged.
    // So too when the step's own include a layer it brings back (an empty group taken apart with a layer selected
    // beside it: the layer is still selected, but the group is selected again too)
    const keep = !own && pickedIn.size > 0 && d.picked.has(d.activeId) && [...pickedIn].every(([id, p]) => d.find(id)?.parent === p)
      && !snap.picked?.some(id => !existing.has(id) && d.find(id));
    if (!keep) d.picked = new Set(snap.picked);
  }
}
