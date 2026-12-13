/**
 * Layers taken out of their document: copied into another one (dragged onto its tab), or made a document of their own
 * (dragged onto "+" on the tab bar, or the empty tab).
 */
import { Doc } from './document';
import { hasEffects, type Layer } from './layer';
import { cloneLayer, cropDocument, layerBounds } from './ops';
import { relinkCopies } from './links';
import { effectsReach } from './effects';
import { convertPixels } from './colorspace';
import { groupReveal, pixelBounds } from './edges';
import { unionBoxes, visibleBoxes } from './snapgeometry';
import { alphaBounds, createCanvas, ctx2d, readPixels, type Rect } from './util';

/** The box around what these layers show (their pixels that are not transparent; a group's layers); null: nothing. */
export function boundsOfLayers(layers: Layer[]): Rect | null {
  let b: Rect | null = null;
  for (const l of layers) {
    const r = layerBounds(l);
    if (!r) continue;
    if (!b) { b = r; continue; }
    const x = Math.min(b.x, r.x), y = Math.min(b.y, r.y);
    b = { x, y, w: Math.max(b.x + b.w, r.x + r.w) - x, h: Math.max(b.y + b.h, r.y + r.h) - y };
  }
  return b;
}

/**
 * Copies of these layers and groups of document `d` for another document, in their order in the stack (the bottom one
 * first), each as it is (pixels, mask, style, blend mode, opacity; a group with what it holds). `pieces`: layers made
 * already (the pixels a selection lifted off a layer, `src`), put among them in their layers' places. Layers linked
 * with each other stay linked, in a link group of their own.
 *
 * The copies lie side by side, so a clipped one is clipped to the nearest unclipped copy below it. It is clipped
 * only when that copy is of the layer its clipping rested on (the nearest unclipped one below it), or of the layer a
 * clipped group it was in rested on (a layer taken out of a group clipped to a layer that comes along, a stack of
 * them seen only within that layer as it was): else it is drawn unclipped, never within another layer.
 */
export function copiesForOtherDoc(d: Doc, layers: Layer[], pieces: { src: Layer; copy: Layer }[] = []): Layer[] {
  const whole = layers.map(l => ({ src: l, copy: cloneLayer(l) }));
  relinkCopies(whole.map(o => [o.src, o.copy]));
  const out = [...pieces, ...whole];
  const order = d.layers;
  out.sort((a, b) => order.indexOf(a.src) - order.indexOf(b.src));
  const base = (l: Layer) => { const s = l.parent!.children; let k = s.indexOf(l) - 1; while (k > 0 && s[k].clipped) k--; return s[k]; };
  /** the source layer of the copy the next clipped copy would be clipped to */
  let under: Layer | null = null;
  for (const o of out) {
    // what it may be clipped to: the base of its own clipping, then those of the clipped groups it was in
    const bases: Layer[] = [];
    if (o.copy.clipped) bases.push(base(o.src));
    for (let g = o.src.parent; g?.parent; g = g.parent) if (g.clipped) bases.push(base(g));
    o.copy.clipped = !!under && bases.includes(under);
    if (!o.copy.clipped) under = o.src;
  }
  return out.map(o => o.copy);
}

/** A layer, or a group with all it holds, moved by (dx, dy): its pixels, its mask, a type layer's text with them. */
function offsetLayer(l: Layer, dx: number, dy: number) {
  if (!l.isGroup) { l.content.x += dx; l.content.y += dy; }
  if (l.text) {
    l.text.ax += dx; l.text.ay += dy;
    // (an imported PSD text's frame, which clicking with the Type tool finds it by)
    if (l.text.psdFrame) { l.text.psdFrame.x += dx; l.text.psdFrame.y += dy; }
  }
  if (l.mask) { l.mask.x += dx; l.mask.y += dy; }
  for (const c of l.children) offsetLayer(c, dx, dy);
  // (cached effects and thumbnails are made again)
  l.touch();
}

/**
 * The box around what copies show in `d` (their pixels where their masks and their groups' masks leave them, as the
 * eye takes them: see visibleBoxes), or around their pixels when they show nothing (hidden, masked out).
 */
function shownBoundsOfCopies(d: Doc, copies: Layer[]): Rect | null {
  // (a layer whose style draws what it shows, its fill transparent: what its mask leaves of it, as the snapping takes it.
  // A group's mask is read over each layer's box, as the snapping does too: a layer it hides all of counts for nothing,
  // though it lies within the box around everything the mask reveals elsewhere)
  const r = visibleBoxes<Layer>(copies, { own: l => pixelBounds(l, d), groupCut: (g, u) => groupReveal(g, u, d, 'normal', true), moving: () => true, styled: l => hasEffects(l.effects) });
  return unionBoxes(r.moved) ?? boundsOfLayers(copies);
}

/**
 * The largest picture drawn to find what styled copies show (see drawnBoundsOfCopies): a larger canvas a browser
 * refuses to draw, and reading one back takes gigabytes.
 */
const DRAWN_BOUNDS_SIDE = 32767, DRAWN_BOUNDS_AREA = 16384 * 16384;

/**
 * The box around what copies with a layer style show, as drawn (the style with them: a shadow cast to a side, the fill
 * at 0 %), in the document they came from; null when nothing of them shows. They are drawn alone, with room around
 * their pixels for what their styles reach (as docOfLayers does), and stay as they were. Copies lying too far apart
 * to be drawn together (two corners of a huge picture, see DRAWN_BOUNDS_AREA) are not drawn: then it is the box
 * around each one's pixels with the room its style may reach to all round.
 */
function drawnBoundsOfCopies(copies: Layer[]): Rect | null {
  const b = boundsOfLayers(copies);
  if (!b) return null;
  const r = reachOfLayers(copies), ox = b.x - r, oy = b.y - r, W = b.w + 2 * r, H = b.h + 2 * r;
  if (W > DRAWN_BOUNDS_SIDE || H > DRAWN_BOUNDS_SIDE || W * H > DRAWN_BOUNDS_AREA) {
    return unionBoxes(copies.flatMap(c => {
      const own = boundsOfLayers([c]), e = reachOfLayers([c]);
      return own ? [{ x: own.x - e, y: own.y - e, w: own.w + 2 * e, h: own.h + 2 * e }] : [];
    }));
  }
  const t = new Doc('', W, H);
  const parents = copies.map(c => c.parent);
  for (const c of copies) { offsetLayer(c, -ox, -oy); t.root.children.push(c); c.parent = t.root; }
  const seen = alphaBounds(t.composite());
  copies.forEach((c, i) => { c.parent = parents[i]; offsetLayer(c, ox, oy); });
  return seen && { x: seen.x + ox, y: seen.y + oy, w: seen.w, h: seen.h };
}

/** The same colour profile: none in either (sRGB), or the same bytes. */
function sameProfile(a: Doc, b: Doc): boolean {
  const x = a.iccProfile, y = b.iccProfile;
  if (!a.colorProfile && !b.colorProfile) return true;
  return !!x && !!y && x.length === y.length && x.every((v, i) => v === y[i]);
}

/**
 * The pixels of copies taken from a document in another colour profile, converted from its profile to that of `to`:
 * they look the same there. Type layers are drawn from their text, and layer styles and type keep their colours as
 * numbers (the numbers are read in the new profile).
 */
function convertCopies(from: Doc, to: Doc, copies: Layer[]) {
  if (sameProfile(from, to)) return;
  const walk = (l: Layer) => {
    if (l.isGroup) { l.children.forEach(walk); return; }
    if (l.kind === 'text') return;
    const s = l.content;
    if (s.w <= 0 || s.h <= 0) return;
    const img = readPixels(s.canvas, 0, 0, s.w, s.h);
    convertPixels(img.data, from.colorProfile, to.colorProfile);
    s.ctx.putImageData(img, 0, 0);
    s.markDirty();
    l.touch();
  };
  copies.forEach(walk);
}

/**
 * Layers copied from another document (`from`) put into `d`, above its active layer (and above the layers clipped
 * with it, whose clipping stays as it was), each next one right above the one before: together in the middle of the
 * picture (of what they show), or where they were in theirs (`samePlace`). Their pixels are converted to `d`'s colour
 * profile. No History step.
 */
export function placeCopies(d: Doc, copies: Layer[], samePlace: boolean, from: Doc | null = null) {
  if (!copies.length) return;
  if (from) convertCopies(from, d, copies);
  if (!samePlace) {
    // With a layer style, what it draws counts too: a shadow cast far to a side may be all that shows of a layer with
    // no fill. (Together with the pixels it is drawn from, which must stay on the canvas: what lies past its edge casts
    // nothing.)
    const shown = shownBoundsOfCopies(d, copies), drawn = reachOfLayers(copies) > 0 ? drawnBoundsOfCopies(copies) : null;
    const b = shown && drawn ? unionBoxes([shown, drawn]) : shown ?? drawn;
    const dx = b ? Math.round((d.width - b.w) / 2 - b.x) : 0, dy = b ? Math.round((d.height - b.h) / 2 - b.y) : 0;
    if (dx || dy) for (const c of copies) offsetLayer(c, dx, dy);
  }
  // where the active layer would take a new one (into an open group, at its top), past the layers clipped right above
  // that place: put under them, a copy would become the layer they are clipped to
  const ref = d.active;
  let parent = d.root, i = d.root.children.length;
  if (ref && ref !== d.root) {
    if (ref.isGroup && ref.expanded) { parent = ref; i = ref.children.length; }
    else if (ref.parent) { parent = ref.parent; i = parent.children.indexOf(ref) + 1; }
  }
  while (i < parent.children.length && parent.children[i].clipped) i++;
  // (each next one right above the one before: an open group among them takes nothing in)
  parent.children.splice(i, 0, ...copies);
  for (const c of copies) c.parent = parent;
  d.setActive(copies[copies.length - 1]);
  d.invalidate();
}

/** The longest name a document made of a layer gets (it is offered as the file's name when it is saved). */
const NAME_MAX = 100;
/** A picture file's extension at the end of a layer's name («logo.png», from a file placed or dropped). */
const PICTURE_EXT = /\.(psd|png|jpe?g|jpe|jfif|webp|gif|bmp|avif|tiff?|heic|heif|svg)$/i;

/**
 * A document's name made of a layer's: without the characters a file's name cannot have (the name is offered when the
 * document is saved), a picture file's extension at its end («logo.png» would be saved as «logo.png.psd»), the spaces
 * and dots at its ends; no longer than NAME_MAX characters, cut at a space when there is one in its second half; a name Windows keeps for a device (CON, PRN, AUX, NUL, COM1–9, LPT1–9, with any extension
 * after it) gets "_" after it. Empty when nothing is left of it.
 */
export function docNameOfLayer(name: string): string {
  const trim = (s: string) => s.replace(/^[\s.]+|[\s.]+$/g, '');
  let n = trim(name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' '));
  n = trim(n.replace(PICTURE_EXT, ''));
  // (by whole characters: a letter made of two UTF-16 units, an emoji, is not cut in half)
  const chars = [...n];
  if (chars.length > NAME_MAX) {
    const cut = chars.slice(0, NAME_MAX + 1).join('');
    const space = cut.lastIndexOf(' ');
    n = trim(space >= cut.length / 2 ? cut.slice(0, space) : chars.slice(0, NAME_MAX).join(''));
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(n)) n = n.replace(/^[^.]+/, m => m + '_');
  return n;
}

/**
 * How far the layer styles of these layers reach past their pixels; 0 with none on. A group's style is drawn around
 * what its layers show with their own styles, so the reaches along the way from a layer up to the group add up.
 */
export function reachOfLayers(layers: Layer[]): number {
  const reach = (l: Layer): number =>
    (hasEffects(l.effects) ? effectsReach(l.effects) : 0) + l.children.reduce((m, c) => Math.max(m, reach(c)), 0);
  return layers.reduce((m, l) => Math.max(m, reach(l)), 0);
}

/**
 * A layer's own pixels (a group's layers' pixels) cut to the box around those that are not transparent: none of them is
 * lost, the transparent margin of a layer as large as the picture it came from goes. A type layer's are drawn from its
 * text and stay as they are.
 */
function trimPixels(l: Layer) {
  if (l.isGroup) { l.children.forEach(trimPixels); return; }
  const s = l.content, b = l.kind === 'text' || s.fill ? null : alphaBounds(s.canvas);
  if (!b || (b.w === s.w && b.h === s.h)) return;
  const c = createCanvas(b.w, b.h);
  ctx2d(c).drawImage(s.canvas, -b.x, -b.y);
  s.replace(c, s.x + b.x, s.y + b.y);
  l.touch();
}

/**
 * A new document made of these layers alone (copies, bottom to top, as copiesForOtherDoc gives them), as large as what
 * they show, which fills it exactly; no background under them. What is seen counts: the layer styles that reach past
 * the pixels (a shadow, a glow, an outer stroke), the masks, the opacity. Pixels a mask hides stay with their layer,
 * past the picture's edge where they fall outside it, so the mask can still be changed (a layer's transparent margin
goes). Layers that show nothing
 * though their pixels are there (hidden, at 0 % opacity, masked out) keep that state, and the document is as large
 * as their pixels. The resolution, the colour profile and the list of missing fonts are those of `src`, the document
 * the layers came from. Null when the layers have no pixels.
 */
export function docOfLayers(src: Doc, copies: Layer[], name: string): Doc | null {
  const b = boundsOfLayers(copies);
  if (!b) return null;
  const d = new Doc(name, src.width, src.height);
  copies.forEach(c => { d.root.children.push(c); c.parent = d.root; });
  d.setActive(copies[copies.length - 1]);
  d.ppi = src.ppi;
  d.missingFonts = src.missingFonts.map(f => ({ ...f }));
  if (src.iccProfile) d.setIccProfile(src.iccProfile);
  // the pixels with room around them for what their styles draw, then the box around what the picture shows in that
  const r = reachOfLayers(copies);
  cropDocument(d, { x: b.x - r, y: b.y - r, w: b.w + 2 * r, h: b.h + 2 * r }, false);
  const seen = alphaBounds(d.composite());
  cropDocument(d, seen ?? { x: r, y: r, w: b.w, h: b.h }, false);
  copies.forEach(trimPixels);
  d.invalidate();
  return d;
}
