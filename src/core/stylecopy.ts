import { Layer, LayerEffects, listedEffects } from './layer';

/**
 * Copy Layer Style and Paste Layer Style (the layer's right-click menu). A style is what Clear Layer Style takes
 * away: every effect, those hidden with their eye in the Layers panel too, and the fill's opacity (a group has none of
 * its own). The layer's blend mode and opacity are not part of it.
 */
export interface CopiedStyle { effects: LayerEffects; fillOpacity: number }

/** (a style is plain data, as History keeps it: a copy shares nothing with what it was made from) */
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const fillOf = (l: Layer) => (l.isGroup ? 1 : l.fillOpacity);

/** The style kept by Copy Layer Style, for the session, whatever tab it is pasted in (none until something is copied). */
let copied: CopiedStyle | null = null;

/** Whether the layer has a style to copy: an effect listed under it in the Layers panel, or a fill less than full. */
export function hasStyle(l: Layer): boolean {
  return listedEffects(l.effects) || fillOf(l) !== 1;
}

/** The layer's style, a copy of it. */
export function styleOf(l: Layer): CopiedStyle {
  return { effects: clone(l.effects), fillOpacity: fillOf(l) };
}

/**
 * The style given put on the layer in place of its own, whole (its effects not kept, nor added to), a copy of it, so
 * that layers pasted to share nothing. A group takes the effects: its fill is always full. False: it had that style
 * already, nothing changed.
 */
export function applyStyle(l: Layer, s: CopiedStyle): boolean {
  const effects = JSON.stringify(s.effects);
  const fill = l.isGroup ? l.fillOpacity : s.fillOpacity;
  if (JSON.stringify(l.effects) === effects && l.fillOpacity === fill) return false;
  l.effects = JSON.parse(effects);
  l.fillOpacity = fill;
  l.touch();
  return true;
}

/** Copy Layer Style: the layer's style kept for pasting. */
export function copyStyle(l: Layer) { copied = styleOf(l); }

/** What Copy Layer Style keeps (null: nothing copied yet). */
export function copiedStyle(): CopiedStyle | null { return copied; }

/**
 * Paste Layer Style: the style copied put on each of these layers in place of theirs. The layers that changed (none:
 * nothing to make a History step of).
 */
export function pasteStyle(ls: Layer[]): Layer[] {
  const s = copied;
  return s ? ls.filter(l => applyStyle(l, s)) : [];
}

/** (tests) Nothing copied, as at the start. */
export function forgetCopiedStyle() { copied = null; }
