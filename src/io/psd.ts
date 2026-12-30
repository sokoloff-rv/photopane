// (from the library's dist folder by path, both: the table of block readers patched below is the one its readPsd uses)
import { readPsd, writePsd, getCompositeCanvas } from 'ag-psd/dist/index.js';
import type { Psd, Layer as PsdLayer, LayerEffectsInfo, BlendMode as PsdBlend, Color as PsdColor, ReadOptions } from 'ag-psd/dist/index.js';
import { infoHandlers } from 'ag-psd/dist/additionalInfo.js';
import { largeAdditionalInfoKeys } from 'ag-psd/dist/helpers.js';
import { Doc, PsdGuides, sameGuideColor } from '../core/document';
import { Layer, Surface, BlendMode, LayerEffects, FxBase, FxGradient, KeptGradient, keptGradient, MAX_OF_KIND, listedEffects, defaultEffect, defaultEffects, defaultGradient, TextData, defaultText, CharStyle, LAYER_COLORS } from '../core/layer';
import { GRADIENT_STYLES, GradientStyle, opaque } from '../core/gradient';
import { RGB, BLACK } from '../core/color';
import { createCanvas, ctx2d, uid } from '../core/util';
import { linkGroups } from '../core/links';
import type { FontNeed } from '../core/fonts';
import { baselineOffset, fontAvailable, getRuns, setRuns, baseStyle, textPivot, sizeInMatrix } from '../core/text';
import { validPpi } from './resolution';
import { rgbIcc } from '../core/colormgmt';
import { exifFromTiff, exifToTiff } from './exif';

/* ---------------- blend modes ---------------- */
const FROM_PSD: Partial<Record<PsdBlend, BlendMode>> = {
  'pass through': 'pass-through', normal: 'normal', dissolve: 'normal',
  darken: 'darken', multiply: 'multiply', 'color burn': 'color-burn', 'linear burn': 'multiply', 'darker color': 'darken',
  lighten: 'lighten', screen: 'screen', 'color dodge': 'color-dodge', 'linear dodge': 'lighter', 'lighter color': 'lighten',
  overlay: 'overlay', 'soft light': 'soft-light', 'hard light': 'hard-light', 'vivid light': 'hard-light', 'linear light': 'hard-light',
  'pin light': 'hard-light', 'hard mix': 'hard-light', difference: 'difference', exclusion: 'exclusion', subtract: 'difference',
  divide: 'color-dodge', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};
const TO_PSD: Record<BlendMode, PsdBlend> = {
  'pass-through': 'pass through', normal: 'normal', darken: 'darken', multiply: 'multiply', 'color-burn': 'color burn',
  lighten: 'lighten', screen: 'screen', 'color-dodge': 'color dodge', lighter: 'linear dodge', overlay: 'overlay',
  'soft-light': 'soft light', 'hard-light': 'hard light', difference: 'difference', exclusion: 'exclusion',
  hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};
/** (a mode PhotoPane has no such one for is read as the nearest it has: noted as lost) */
const blendFrom = (b?: string): BlendMode => {
  const m = (b && FROM_PSD[b as PsdBlend]) || 'normal';
  if (b && TO_PSD[m] !== b) lose('blend');
  return m;
};

/* ---------------- what is not kept ---------------- */
/**
 * What a PSD being opened has that PhotoPane reads as something else or drops, so that it would be lost by saving
 * over the file: the keys of their names (psd.loss.*), in the order they are listed.
 */
const LOSSES = ['flat', 'pixels', 'adjustment', 'fill', 'shape', 'vectorMask', 'smart', 'smartData', 'textData', 'blend', 'blendIf',
  'fx', 'textWarp', 'textVertical', 'maskEdge', 'linkOff', 'artboard', 'alpha', 'bits16', 'bits32', 'cmyk', 'gray',
  'indexed', 'bitmap', 'exif', 'unread'] as const;
type PsdLoss = typeof LOSSES[number];
/** What the document being imported loses (see LOSSES). */
let losses = new Set<PsdLoss>();
/** (nothing is noted while an effect not in use is read, see readFx) */
let quiet = false;
const lose = (k: PsdLoss) => { if (!quiet) losses.add(k); };
/**
 * An effect of a layer style in use: on, or turned off with its eye. (A style lists every kind, those not used
 * turned off and absent: their settings are not lost.)
 */
type FxState = { enabled?: boolean; present?: boolean };
const used = (x?: FxState) => !!x && (x.enabled !== false || !!x.present);
/** Read an effect; what one not in use would lose (its blend mode, a noise gradient) is not noted. */
function readFx<T extends FxState, F>(x: T, from: (x: T) => F): F {
  const was = quiet;
  quiet = was || !used(x);
  try { return from(x); } finally { quiet = was; }
}
/**
 * A blending range other than the full one (0–255 of this layer and the one below it); all zeros is taken for one
 * not set (by an app that writes none).
 */
const ranged = (r?: number[]) => !!r && r.some((v, i) => v !== (i < 2 ? 0 : 255)) && r.some(v => v !== 0);

/** What PhotoPane does not keep of a layer (beyond the blend modes and effects, noted as they are read). */
function noteLayerLosses(p: PsdLayer) {
  if (p.adjustment) lose('adjustment');
  if (p.placedLayer) lose('smart');
  // a fill or shape layer is kept as its pixels; a vector mask is dropped
  if (p.vectorFill) lose(p.vectorMask || p.vectorOrigination ? 'shape' : 'fill');
  else if (p.vectorMask) lose('vectorMask');
  const br = p.blendingRanges;
  if (br && [br.compositeGrayBlendSource, br.compositeGraphBlendDestinationRange, ...br.ranges.flatMap(r => [r.sourceRange, r.destRange])].some(ranged)) lose('blendIf');
  if (p.text?.warp?.style && p.text.warp.style !== 'none') lose('textWarp');
  if (p.text?.orientation === 'vertical') lose('textVertical');
  if (p.mask && ((p.mask.userMaskFeather ?? 0) > 0 || (p.mask.userMaskDensity ?? 1) < 1)) lose('maskEdge');
  if (p.artboard) lose('artboard');
}

/* ---------------- colors & units ---------------- */
function colorFrom(c: PsdColor | undefined, def: RGB): RGB {
  if (!c) return { ...def };
  const a = c as any;
  if ('r' in a) return { r: a.r, g: a.g, b: a.b };
  if ('fr' in a) return { r: a.fr * 255, g: a.fg * 255, b: a.fb * 255 };
  if ('k' in a && !('c' in a)) { const v = 255 - a.k * 255 / 100; return { r: v, g: v, b: v }; }
  return { ...def };
}
const colorTo = (c: RGB): PsdColor => ({ r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) });
const units = (u: { value: number } | undefined, def: number) => (u ? u.value : def);
const px = (value: number) => ({ units: 'Pixels' as const, value });
const first = <T,>(v: T | T[] | undefined): T | undefined => (Array.isArray(v) ? v[0] : v);
const pct = (v: number | undefined, def: number) => (v ?? def) * 100;
/**
 * A glow's color: its own, or the first color of the gradient it is drawn with. The gradient itself is not drawn: it
 * is kept with the glow as the file has it, and written back while the glow still has that color (see glowFillTo).
 */
function glowFillFrom(g: { color?: PsdColor; gradient?: any; interpolationMethod?: string }, def: RGB): { color: RGB; fileGradient?: KeptGradient } {
  if (g.color || !g.gradient) return { color: colorFrom(g.color, def) };
  const stop = g.gradient.type === 'solid' ? g.gradient.colorStops?.[0] : undefined;
  const color = colorFrom(stop?.color, def);
  // (a copy of plain values, as the history and a duplicated layer keep it)
  const gradient = JSON.parse(JSON.stringify(g.gradient)) as Record<string, unknown>;
  return { color, fileGradient: { gradient, ...(g.interpolationMethod ? { method: g.interpolationMethod } : {}), shown: { ...color } } };
}
/** What a glow is drawn with, for the file: the gradient it came with, while the glow is still of its color; or its color. */
function glowFillTo(g: { color: RGB; fileGradient?: KeptGradient }) {
  const k = keptGradient(g);
  return k ? { gradient: k.gradient as any, ...(k.method ? { interpolationMethod: k.method as any } : {}) } : { color: colorTo(g.color) };
}
/**
 * Written with a gradient overlay and a gradient stroke, as other programs' files have it with every one of them: how
 * far the gradient's middle is moved (not at all) and that it is not dithered.
 */
const CENTRED = { offset: { x: 0, y: 0 }, dither: false };

/** The linear contour, written with the glows and shadows as their files have it. */
const LINEAR = { name: 'Linear', curve: [{ x: 0, y: 0 }, { x: 255, y: 255 }] };
const isLinear = (c: { curve: { x: number; y: number }[] }) => c.curve.length === 2 && c.curve.every(p => p.x === p.y) && c.curve[0].x === 0 && c.curve[1].x === 255;
/**
 * What a glow's settings have that it is not drawn or written with (always linear, with no noise, jitter or
 * anti-aliasing): another contour, noise, jitter (of a gradient's colors) or anti-aliasing, lost by saving over it.
 */
function glowExtras(g: { contour?: { curve: { x: number; y: number }[] }; noise?: number; jitter?: number; antialiased?: boolean }) {
  if ((g.contour?.curve && !isLinear(g.contour)) || (g.noise ?? 0) > 0 || (g.jitter ?? 0) > 0 || g.antialiased) lose('fx');
}

/* ---------------- gradients ---------------- */
/** An effect of a file on, or off: turned off with its eye (still listed) when it is there but not on. */
const onOf = (x: { enabled?: boolean; present?: boolean }) => (x.enabled !== false ? { enabled: true } : x.present ? { enabled: false, _hidden: true } : { enabled: false });
/** A stop's midpoint when it is not halfway (the usual one is not kept). */
const mid = (s: { midpoint?: number }) => (s.midpoint !== undefined && Math.abs(s.midpoint - 0.5) > 1e-6 ? { mid: s.midpoint } : {});
/** A gradient of a file (its colors and opacity; a noise gradient is read as the usual black to white). */
function gradientFrom(gr: any, style: string | undefined, angle: number | undefined, scale: number | undefined, reverse: boolean | undefined): FxGradient {
  const def = defaultGradient();
  const solid = gr?.type === 'solid' && gr.colorStops?.length;
  if (gr && !solid) lose('fx');
  return {
    stops: solid ? gr.colorStops.map((s: any) => ({ color: colorFrom(s.color, BLACK), pos: s.location, ...mid(s) })) : def.stops,
    alpha: solid && gr.opacityStops?.length ? gr.opacityStops.map((s: any) => ({ opacity: s.opacity, pos: s.location, ...mid(s) })) : opaque(),
    type: GRADIENT_STYLES.includes(style as GradientStyle) ? style as GradientStyle : 'linear',
    angle: angle ?? 90, scale: (scale ?? 1) * 100, reverse: !!reverse,
  };
}
/** (stops in the order of their locations, as files have them: the editor adds them at the end) */
function gradientTo(g: FxGradient) {
  const sorted = <S extends { pos: number }>(a: S[]) => [...a].sort((p, q) => p.pos - q.pos);
  return {
    name: 'Custom', type: 'solid' as const, smoothness: 1,
    colorStops: sorted(g.stops).map(s => ({ color: colorTo(s.color), location: s.pos, midpoint: s.mid ?? 0.5 })),
    opacityStops: sorted(g.alpha).map(s => ({ opacity: s.opacity, location: s.pos, midpoint: s.mid ?? 0.5 })),
  };
}

/* ---------------- effects ---------------- */
/** Document-wide light used by effects with 'Use Global Light'. */
let globalLight = { angle: 120, altitude: 30 };

/** The effects of a kind read: those in the file (the top one first), or the usual one, turned off. */
function listFrom<T extends FxState, F>(v: T | T[] | undefined, from: (x: T) => F, def: () => F): F[] {
  const all = Array.isArray(v) ? v : v ? [v] : [];
  if (all.filter(used).length > MAX_OF_KIND) lose('fx');
  const a = all.slice(0, MAX_OF_KIND).map(x => readFx(x, from));
  return a.length ? a : [def()];
}

function effectsFrom(e: LayerEffectsInfo | undefined): LayerEffects {
  const fx = defaultEffects();
  // (a pattern overlay or a stroke of a pattern in use are not kept)
  if (e && (used(e.patternOverlay) || (Array.isArray(e.stroke) ? e.stroke : [e.stroke]).some(st => used(st) && st?.fillType === 'pattern'))) lose('fx');
  if (!e) return fx;
  fx.dropShadow = listFrom(e.dropShadow, ds => ({
    ...defaultEffect('dropShadow'),
    ...onOf(ds), color: colorFrom(ds.color, BLACK), opacity: ds.opacity ?? 0.75, angle: ds.useGlobalLight ? globalLight.angle : (ds.angle ?? 120),
    distance: units(ds.distance, 5), size: units(ds.size, 5), spread: units(ds.choke, 0), blend: blendFrom(ds.blendMode),
    knockout: ds.layerConceals !== false,
  }), () => defaultEffect('dropShadow'));
  fx.innerShadow = listFrom(e.innerShadow, is => ({
    ...defaultEffect('innerShadow'),
    ...onOf(is), color: colorFrom(is.color, BLACK), opacity: is.opacity ?? 0.75,
    angle: is.useGlobalLight ? globalLight.angle : (is.angle ?? 120), distance: units(is.distance, 5), size: units(is.size, 5),
    choke: units(is.choke, 0), blend: blendFrom(is.blendMode),
  }), () => defaultEffect('innerShadow'));
  const ow = e.outerGlow;
  if (ow) Object.assign(fx.outerGlow, readFx(ow, ow => (glowExtras(ow), {
    ...onOf(ow), ...glowFillFrom(ow, fx.outerGlow.color), opacity: ow.opacity ?? 0.75, size: units(ow.size, 5),
    spread: units(ow.choke, 0), range: pct(ow.range, 0.5), technique: ow.technique === 'precise' ? 'precise' : 'softer', blend: blendFrom(ow.blendMode),
  })));
  const ig = e.innerGlow;
  if (ig) Object.assign(fx.innerGlow, readFx(ig, ig => (glowExtras(ig), {
    ...onOf(ig), ...glowFillFrom(ig, fx.innerGlow.color), opacity: ig.opacity ?? 0.75, size: units(ig.size, 5),
    choke: units(ig.choke, 0), range: pct(ig.range, 0.5), technique: ig.technique === 'precise' ? 'precise' : 'softer',
    source: ig.source === 'center' ? 'center' : 'edge', blend: blendFrom(ig.blendMode),
  })));
  // (a stroke of a pattern is read as one of its color: patterns are not read)
  fx.stroke = listFrom(e.stroke, st => {
    const g = st.fillType === 'gradient' && st.gradient ? st.gradient : null;
    return {
      ...defaultEffect('stroke'),
      ...onOf(st), color: colorFrom(st.color, BLACK), size: units(st.size, 3),
      position: st.position || 'outside', opacity: st.opacity ?? 1, blend: blendFrom(st.blendMode),
      fill: g ? 'gradient' : 'color', gradient: g ? gradientFrom(g, g.style, g.angle, g.scale, g.reverse) : defaultGradient(),
    };
  }, () => defaultEffect('stroke'));
  const sa = e.satin;
  if (sa) Object.assign(fx.satin, readFx(sa, sa => ({
    ...onOf(sa), color: colorFrom(sa.color, BLACK), opacity: sa.opacity ?? 0.5, angle: sa.angle ?? 19,
    distance: units(sa.distance, 11), size: units(sa.size, 14), invert: !!sa.invert, blend: blendFrom(sa.blendMode),
    ...(sa.contour && sa.contour.curve?.length >= 2 && !isLinear(sa.contour) ? { contour: sa.contour } : {}),
  })));
  const bv = first(e.bevel as any) as typeof e.bevel;
  if (bv && typeof bv === 'object') Object.assign(fx.bevel, readFx(bv, bv => ({
    ...onOf(bv),
    style: bv.style === 'outer bevel' ? 'outer' : bv.style === 'emboss' ? 'emboss' : bv.style === 'pillow emboss' ? 'pillow' : 'inner',
    depth: (bv.strength ?? 1) * 100, direction: bv.direction || 'up', size: units(bv.size, 5), soften: units(bv.soften, 0),
    angle: bv.useGlobalLight ? globalLight.angle : (bv.angle ?? 120), altitude: bv.useGlobalLight ? globalLight.altitude : (bv.altitude ?? 30),
    highlightColor: colorFrom(bv.highlightColor, fx.bevel.highlightColor), highlightOpacity: bv.highlightOpacity ?? 0.75,
    highlightBlend: bv.highlightBlendMode ? blendFrom(bv.highlightBlendMode) : 'screen',
    shadowColor: colorFrom(bv.shadowColor, fx.bevel.shadowColor), shadowOpacity: bv.shadowOpacity ?? 0.75,
    shadowBlend: bv.shadowBlendMode ? blendFrom(bv.shadowBlendMode) : 'multiply',
  })));
  fx.colorOverlay = listFrom(e.solidFill, sf => ({
    ...defaultEffect('colorOverlay'), ...onOf(sf), color: colorFrom(sf.color, { r: 255, g: 0, b: 0 }), opacity: sf.opacity ?? 1, blend: blendFrom(sf.blendMode),
  }), () => defaultEffect('colorOverlay'));
  fx.gradientOverlay = listFrom(e.gradientOverlay, go => ({
    ...defaultEffect('gradientOverlay'), ...onOf(go), opacity: go.opacity ?? 1, blend: blendFrom(go.blendMode),
    ...gradientFrom(go.gradient, go.type, go.angle, go.scale, go.reverse),
  }), () => defaultEffect('gradientOverlay'));
  // effects turned off all together are read so, each with its own state (see LayerEffects.disabled)
  if (e.disabled && listedEffects(fx)) fx.disabled = true;
  // (a scale of all of a layer's effects other than 100 % is not kept: they are drawn and written at their own sizes)
  if (e.scale !== undefined && Math.abs(e.scale - 1) > 1e-6 && listedEffects(fx)) lose('fx');
  return fx;
}

/**
 * The effects of a kind to write: those on and those turned off with their eye (kept off in the file), and every one
 * when there are several, so that their order and settings come back.
 */
const toWrite = <T extends FxBase>(list: T[]) => (list.length > 1 ? list : list.filter(f => f.enabled || f._hidden));
/** (`present`: listed with the layer, as one turned off with its eye is; not one turned off in Layer Style) */
const shown = (f: FxBase) => ({ enabled: f.enabled, present: f.enabled || !!f._hidden, showInDialog: true });

function effectsTo(fx: LayerEffects): LayerEffectsInfo | undefined {
  const e: LayerEffectsInfo = {};
  const ds = toWrite(fx.dropShadow);
  if (ds.length) e.dropShadow = ds.map(d => ({
    ...shown(d), color: colorTo(d.color), opacity: d.opacity, angle: d.angle, distance: px(d.distance),
    size: px(d.size), choke: px(d.spread), blendMode: TO_PSD[d.blend], useGlobalLight: false, layerConceals: d.knockout,
    antialiased: false, contour: LINEAR,
  }));
  const is = toWrite(fx.innerShadow);
  if (is.length) e.innerShadow = is.map(s => ({
    ...shown(s), color: colorTo(s.color), opacity: s.opacity, angle: s.angle, distance: px(s.distance),
    size: px(s.size), choke: px(s.choke), blendMode: TO_PSD[s.blend], useGlobalLight: false, antialiased: false, contour: LINEAR,
  }));
  const [ow] = toWrite([fx.outerGlow]);
  if (ow) e.outerGlow = {
    ...shown(ow), ...glowFillTo(ow), opacity: ow.opacity, size: px(ow.size), choke: px(ow.spread),
    range: ow.range / 100, technique: ow.technique, blendMode: TO_PSD[ow.blend], noise: 0, jitter: 0, antialiased: false, contour: LINEAR,
  };
  const [ig] = toWrite([fx.innerGlow]);
  if (ig) e.innerGlow = {
    ...shown(ig), ...glowFillTo(ig), opacity: ig.opacity, size: px(ig.size), choke: px(ig.choke),
    range: ig.range / 100, technique: ig.technique, source: ig.source, blendMode: TO_PSD[ig.blend], noise: 0, jitter: 0, antialiased: false, contour: LINEAR,
  };
  const st = toWrite(fx.stroke);
  if (st.length) e.stroke = st.map(s => ({
    ...shown(s), size: px(s.size), position: s.position, opacity: s.opacity, blendMode: TO_PSD[s.blend],
    // (its color kept with a gradient too, for when it is made a color stroke again)
    color: colorTo(s.color),
    ...(s.fill === 'gradient'
      ? { fillType: 'gradient' as const, gradient: { ...gradientTo(s.gradient), style: s.gradient.type, angle: s.gradient.angle, scale: s.gradient.scale / 100, reverse: s.gradient.reverse, align: true, ...CENTRED } }
      : { fillType: 'color' as const }),
  }));
  const [sa] = toWrite([fx.satin]);
  if (sa) e.satin = {
    ...shown(sa), color: colorTo(sa.color), opacity: sa.opacity, angle: sa.angle, distance: px(sa.distance), size: px(sa.size),
    invert: sa.invert, blendMode: TO_PSD[sa.blend], antialiased: false, contour: sa.contour && sa.contour.curve.length >= 2 ? sa.contour : LINEAR,
  };
  const [b] = toWrite([fx.bevel]);
  if (b) e.bevel = {
    ...shown(b), size: px(b.size), soften: px(b.soften), angle: b.angle, altitude: b.altitude, strength: b.depth / 100,
    style: b.style === 'outer' ? 'outer bevel' : b.style === 'emboss' ? 'emboss' : b.style === 'pillow' ? 'pillow emboss' : 'inner bevel',
    technique: 'smooth', direction: b.direction, useGlobalLight: false,
    highlightColor: colorTo(b.highlightColor), highlightOpacity: b.highlightOpacity, highlightBlendMode: TO_PSD[b.highlightBlend],
    shadowColor: colorTo(b.shadowColor), shadowOpacity: b.shadowOpacity, shadowBlendMode: TO_PSD[b.shadowBlend],
    contour: LINEAR, antialiasGloss: false, useShape: false, useTexture: false,
  };
  const co = toWrite(fx.colorOverlay);
  if (co.length) e.solidFill = co.map(c => ({ ...shown(c), color: colorTo(c.color), opacity: c.opacity, blendMode: TO_PSD[c.blend] }));
  const go = toWrite(fx.gradientOverlay);
  if (go.length) e.gradientOverlay = go.map(g => ({
    ...shown(g), opacity: g.opacity, angle: g.angle, type: g.type, reverse: g.reverse, scale: g.scale / 100,
    blendMode: TO_PSD[g.blend], align: true, gradient: gradientTo(g), ...CENTRED,
  }));
  if (!Object.keys(e).length) return undefined;
  // (all turned off together: the file's switch for all of a layer's effects)
  if (fx.disabled) e.disabled = true;
  return e;
}

/* ---------------- text ---------------- */
const STYLE_WORDS = /(Bold|Black|Heavy|SemiBold|Semibold|DemiBold|Demi|Medium|Light|Thin|Regular|Book|Italic|Oblique|It)/g;

/** Map a PostScript font name (e.g. "Ralenta-Bold", "LazurskiBoldCyrillic", "ArialMT") to an installed family. */
type Resolved = { family: string; bold: boolean; italic: boolean; weight: number; available: boolean };

/** Weight from a PostScript / style name. */
export function weightFromName(n: string): number {
  if (/thin|hairline/i.test(n)) return 100;
  if (/extra-?light|ultra-?light/i.test(n)) return 200;
  if (/light/i.test(n)) return 300;
  if (/medium/i.test(n)) return 500;
  if (/semi-?bold|demi-?bold|demi/i.test(n)) return 600;
  if (/extra-?bold|ultra-?bold/i.test(n)) return 800;
  if (/black|heavy/i.test(n)) return 900;
  if (/bold/i.test(n)) return 700;
  return 400;
}
const fontCache = new Map<string, Resolved>();
/** Fonts of the document being imported that the browser cannot see by name. */
let importNeeds: FontNeed[] = [];
export function resolveFont(psName: string): Resolved {
  let res = fontCache.get(psName);
  if (!res || !res.available) { res = resolveFontUncached(psName); fontCache.set(psName, res); }
  if (!res.available && !importNeeds.some(n => n.psName === psName)) importNeeds.push({ psName, family: res.family, bold: res.bold, italic: res.italic, weight: res.weight });
  return res;
}

function resolveFontUncached(psName: string): Resolved {
  const boldIn = (s: string) => /bold|black|heavy|semibold|demibold/i.test(s);
  const italicIn = (s: string) => /italic|oblique/i.test(s);
  const [base0, style = ''] = psName.split('-');
  const base = base0.replace(/(PSMT|MT|PS)$/, '');
  const spaced = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
  const stripped = base.replace(STYLE_WORDS, '');
  const cands: { family: string; bold: boolean; italic: boolean }[] = [];
  const add = (family: string, bold: boolean, italic: boolean) => { if (family && !cands.some(c => c.family === family)) cands.push({ family, bold, italic }); };
  // family names that already contain the weight (e.g. "Lazurski Bold Cyrillic") need no faux bold
  add(spaced(base), boldIn(style), italicIn(style));
  add(base, boldIn(style), italicIn(style));
  add(spaced(stripped), boldIn(psName), italicIn(psName));
  add(stripped, boldIn(psName), italicIn(psName));
  const firstWord = spaced(base).split(' ')[0];
  add(firstWord, boldIn(psName), italicIn(psName));
  const weight = weightFromName(psName);
  for (const c of cands) if (fontAvailable(c.family)) return { ...c, weight, available: true };
  // not visible to the browser: keep the family name (it may be registered later from the font file)
  const first = cands[0] || { family: 'Arial', bold: false, italic: false };
  return { ...first, bold: boldIn(psName), italic: italicIn(psName), weight, available: false };
}

function textFrom(l: PsdLayer): TextData | null {
  const tx = l.text;
  if (!tx || !tx.text) return null;
  const psRuns = tx.styleRuns || [];
  const ps = { ...(tx.paragraphStyle || {}), ...(tx.paragraphStyleRuns?.[0]?.style || {}) };
  const tr = tx.transform || [1, 0, 0, 1, l.left || 0, l.top || 0];
  // the scale of the letters' height is folded into the font size; rotation, skew and a stretch are kept as a matrix
  // (both scales less than nothing is type upside down)
  // (both scales less than nothing is type upside down)
  const uniform = tr[3] >= 0 && Math.abs(tr[1]) < 1e-4 && Math.abs(tr[2]) < 1e-4 && Math.abs(tr[0] - tr[3]) < 1e-4;
  const baseFontSize = (tx.style?.fontSize ?? psRuns.find(r => r.style.fontSize)?.style.fontSize) ?? 12;
  const scale = uniform ? (Math.abs(tr[3]) || 1) : sizeInMatrix(tr, Math.min(baseFontSize, ...psRuns.map(r => r.style.fontSize ?? baseFontSize)));
  const matrix = [tr[0] / scale, tr[1] / scale, tr[2] / scale, tr[3] / scale] as [number, number, number, number];
  /** PSD character style (base style + run overrides) → our style. */
  const charStyle = (over: any): CharStyle => {
    const st = { ...(tx.style || {}), ...(over || {}) };
    const fs = st.fontSize ?? baseFontSize;
    const f = resolveFont(st.font?.name || 'Arial');
    return {
      font: f.family, size: fs * scale, color: colorFrom(st.fillColor, { r: 0, g: 0, b: 0 }),
      bold: !!st.fauxBold || f.weight >= 600, italic: !!st.fauxItalic || f.italic, underline: !!st.underline,
      weight: st.fauxBold ? Math.max(f.weight, 700) : f.weight, psName: st.font?.name, fauxBold: !!st.fauxBold,
      strike: !!st.strikethrough || undefined, caps: st.fontCaps === 2 || undefined,
      tracking: st.tracking ?? 0, vScale: st.verticalScale ?? 1,
      leading: st.autoLeading === false && st.leading ? st.leading / fs : (ps.autoLeading ?? 1.2),
    };
  };
  const just = ps.justification || 'left';
  const align: TextData['align'] = just.includes('center') ? 'center' : just.includes('right') ? 'right' : 'left';
  const first = charStyle(psRuns[0]?.style);
  const td: TextData = {
    ...defaultText(), text: tx.text.replace(/\r/g, '\n').replace(/\n$/, ''),
    font: first.font, size: first.size, color: first.color, bold: first.bold, italic: first.italic, underline: first.underline,
    align, leading: first.leading, tracking: first.tracking, vScale: first.vScale, box: null, psdPixels: true,
    weight: first.weight, psName: first.psName, fauxBold: first.fauxBold, strike: first.strike, caps: first.caps,
  };
  if (psRuns.length > 1) setRuns(td, psRuns.map(r => ({ len: r.length, s: charStyle(r.style) })));
  if (tx.shapeType === 'box' && tx.boxBounds) {
    const [bl, bt, br, bb] = tx.boxBounds;
    td.box = { w: (br - bl) * scale, h: (bb - bt) * scale };
    td.ax = tr[4] + bl * scale; td.ay = tr[5] + bt * scale;
    if (!uniform) td.tf = { m: matrix, dx: -bl * scale, dy: -bt * scale };
  } else {
    // point text: the transform origin is the baseline of the first line at the alignment point
    td.ax = tr[4];
    td.ay = tr[5] - baselineOffset(td);
    if (!uniform) td.tf = { m: matrix, dx: 0, dy: 0 };
  }
  const bb = tx.bounds;
  if (bb) td.psdFrame = { x: tr[4] + bb.left.value * scale, y: tr[5] + bb.top.value * scale, w: (bb.right.value - bb.left.value) * scale, h: (bb.bottom.value - bb.top.value) * scale };
  // (a file without the text's own bounds, as PhotoPane writes it: the frame is worked out as while the text is edited.
  // The rectangle of the layer's pixels is no frame: it is around the text as it lies turned and scaled already, with
  // room to spare, and turned and scaled once more it lay beside the text)
  return td;
}

const WEIGHT_NAMES: Record<number, string> = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
/** PostScript-style name for a family, weight and slant (read back by weightFromName on import). */
function psFontName(s: CharStyle): string {
  const w = Math.min(900, Math.max(100, Math.round((s.weight ?? (s.bold ? 700 : 400)) / 100) * 100));
  const style = (w === 400 && s.italic ? '' : WEIGHT_NAMES[w]) + (s.italic ? 'Italic' : '');
  return s.font.replace(/\s+/g, '') + '-' + style;
}

function psStyle(s: CharStyle) {
  return {
    font: { name: s.psName || psFontName(s) }, fontSize: s.size,
    fauxBold: s.psName ? !!s.fauxBold : false, fauxItalic: s.psName ? (s.italic && !/italic|oblique/i.test(s.psName)) : false, underline: s.underline,
    tracking: s.tracking, autoLeading: false, leading: s.size * s.leading, fillColor: colorTo(s.color), verticalScale: s.vScale,
    strikethrough: !!s.strike, fontCaps: s.caps ? 2 : 0,
  };
}

function textTo(l: Layer): PsdLayer['text'] {
  const td = l.text!;
  const runs = getRuns(td);
  const base: PsdLayer['text'] = {
    text: td.text.replace(/\n/g, '\r'),
    style: psStyle(runs[0]?.s ?? baseStyle(td)),
    styleRuns: runs.length > 1 ? runs.map(r => ({ length: r.len, style: psStyle(r.s) })) : undefined,
    paragraphStyle: { justification: td.align },
    antiAlias: 'smooth',
  };
  if (td.box) {
    base.shapeType = 'box';
    if (td.tf) {
      const p = textPivot(td);
      base.boxBounds = [td.ax - p.x, td.ay - p.y, td.ax - p.x + td.box.w, td.ay - p.y + td.box.h];
      base.transform = [...td.tf.m, p.x, p.y];
    } else {
      base.boxBounds = [0, 0, td.box.w, td.box.h];
      base.transform = [1, 0, 0, 1, td.ax, td.ay];
    }
  } else {
    base.shapeType = 'point';
    base.transform = td.tf ? [...td.tf.m, td.ax, td.ay + baselineOffset(td)] : [1, 0, 0, 1, td.ax, td.ay + baselineOffset(td)];
  }
  return base;
}

/* ---------------- masks ---------------- */
function maskFrom(m: NonNullable<PsdLayer['mask']>): (Surface & { enabled: boolean }) | null {
  const fill: 0 | 255 = (m.defaultColor ?? 0) >= 128 ? 255 : 0;
  const left = m.left ?? 0, top = m.top ?? 0;
  const w = Math.max(0, (m.right ?? 0) - left), h = Math.max(0, (m.bottom ?? 0) - top);
  const s = new Surface(Math.max(1, w), Math.max(1, h), left, top, 0) as Surface & { enabled: boolean };
  s.fill = fill;
  s.enabled = !m.disabled;
  if (m.canvas && w && h) {
    const src = ctx2d(m.canvas).getImageData(0, 0, w, h).data;
    const img = new ImageData(w, h);
    for (let i = 0; i < src.length; i += 4) { img.data[i] = img.data[i + 1] = img.data[i + 2] = 255; img.data[i + 3] = src[i]; }
    s.ctx.putImageData(img, 0, 0);
  } else if (fill === 255) { const g = s.ctx; g.fillStyle = '#fff'; g.fillRect(0, 0, s.w, s.h); }
  return s;
}

function maskTo(m: Surface & { enabled: boolean }): PsdLayer['mask'] {
  const c = createCanvas(m.w, m.h);
  const g = ctx2d(c);
  const src = m.ctx.getImageData(0, 0, m.w, m.h).data;
  const img = g.createImageData(m.w, m.h);
  for (let i = 0; i < src.length; i += 4) { const v = src[i + 3]; img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255; }
  g.putImageData(img, 0, 0);
  return { left: m.x, top: m.y, right: m.x + m.w, bottom: m.y + m.h, defaultColor: m.fill, disabled: !m.enabled, canvas: c };
}

/* ---------------- reading what the reader cannot take ---------------- */
/**
 * A PSD that cannot be opened, and why (said to the user, see psd.err.*): not a PSD, damaged, its layers unreadable
 * with no merged image kept, too large for the memory, a colour mode PhotoPane does not read (`detail`: which), or
 * too large a picture (set by the caller; `detail`: what is said of its size). `cause`: what the reader threw.
 */
export class PsdError extends Error {
  constructor(readonly reason: 'notPsd' | 'damaged' | 'noMerged' | 'memory' | 'mode' | 'size', readonly detail = '', cause?: unknown) {
    super(`PSD: ${reason}${detail ? ` (${detail})` : ''}`, { cause });
    this.name = 'PsdError';
  }
}

/** The header of a PSD (its size, colour mode and bits), or null when the bytes are not one. */
export function psdHeader(buffer: ArrayBuffer): { version: number; width: number; height: number; bits: number; mode: number } | null {
  if (buffer.byteLength < 26) return null;
  const dv = new DataView(buffer);
  if (dv.getUint32(0) !== 0x38425053) return null;
  return { version: dv.getUint16(4), height: dv.getUint32(14), width: dv.getUint32(18), bits: dv.getUint16(22), mode: dv.getUint16(24) };
}
/** The colour modes the reader does not take (their names, psd.mode.*). */
const MODES_NOT_READ: Record<number, string> = { 7: 'multichannel', 8: 'duotone', 9: 'lab' };

/** A block of a file the reader could not take, skipped: its key and what it belongs to (a layer, or the file). */
interface Skipped { key: string; target: { name?: string }; error: unknown }
/** The blocks skipped by the reading under way (null: none under way, and a block that fails fails the reading). */
let skipped: Skipped[] | null = null;
/*
 * Every block of additional information (a layer's text, style, smart object with its filters; the file's patterns…)
 * is read on its own: one the reader cannot take, damaged or written in a way it does not know (the settings of a
 * smart filter without some of their parts), is skipped to its end and noted, and the rest of the file read, instead
 * of the whole file failing. What the reader had set of the layer (or the file) before it failed is taken back: a
 * text read without its styling would otherwise be taken for the text of the layer, drawn in a default style. (The
 * readers of the blocks are kept in one table, aliases sharing them.)
 */
for (const h of infoHandlers) {
  const read = h.read;
  h.read = (reader, target, left, psd, res) => {
    if (!skipped) return read(reader, target, left, psd, res);
    const t = target as Record<string, unknown>;
    const before = Object.entries(t);
    try { read(reader, target, left, psd, res); } catch (error) {
      for (const k of Object.keys(t)) delete t[k];
      for (const [k, v] of before) t[k] = v;
      skipped.push({ key: h.key, target: target as { name?: string }, error });
      reader.offset += left();
    }
  };
}

/**
 * Beside the full record of a layer's effects a PSD has an older one (lrFX) with narrower limits: sizes up to 250 pixels,
 * and the depth of a bevel in pixels too, from 1 to 250. The library writes the values of the full record there: a
 * depth below 100 % came out under a pixel, a style enlarged with its picture may be larger than 250, and Photoshop said
 * the layer could not be read. The values are kept within the limits there; the full record, which is the one read, has
 * them as they are.
 */
const olderFx = infoHandlers.find(h => h.key === 'lrFX')!, writeOlderFx = olderFx.write;
olderFx.write = (writer, target, ...rest) => {
  const e = target.effects!, within = (px: number) => Math.min(250, px);
  const small = <T extends { size?: { units: any; value: number } }>(f: T): T => (f.size ? { ...f, size: { ...f.size, value: within(f.size.value) } } : f);
  const effects: LayerEffectsInfo = {
    ...e, dropShadow: e.dropShadow?.map(small), innerShadow: e.innerShadow?.map(small),
    outerGlow: e.outerGlow && small(e.outerGlow), innerGlow: e.innerGlow && small(e.innerGlow),
    // (as files of other programs have it, the depth is the size times the share)
    bevel: e.bevel && { ...small(e.bevel), strength: Math.max(1, within(Math.round((e.bevel.size?.value ?? 0) * (e.bevel.strength ?? 1)))) },
  };
  writeOlderFx(writer, { ...target, effects }, ...rest);
};

/** What a skipped block is noted as lost as (another one: 'unread'). */
const SKIPPED_LOSS: Record<string, PsdLoss> = {
  SoLd: 'smartData', SoLE: 'smartData', PlLd: 'smartData', lnk2: 'smartData', FEid: 'smartData',
  TySh: 'textData', tySh: 'textData', lfx2: 'fx', lfxs: 'fx', lmfx: 'fx', lrFX: 'fx',
};
/** The blocks the layers of a file of 16 or 32 bits are in. */
const LAYER_BLOCKS = ['Lr16', 'Lr32', 'Layr'];

/** The file read, with blocks that cannot be read skipped. */
function reading(buffer: ArrayBuffer, options: ReadOptions): { psd: Psd; skips: Skipped[] } {
  const skips: Skipped[] = [];
  skipped = skips;
  try { return { psd: readPsd(buffer, options), skips }; } finally { skipped = null; }
}

/**
 * The file with its layers left out, for its merged image to be read alone. Their section is made empty, but for
 * what says how to read the merged image's first extra channel: that the image has transparency (its colours are then
 * kept mixed with white, which the reader takes out only where the file says so), and the block the layers of a file
 * of 16 or 32 bits are in (kept with no layers: with it, a first extra channel named "Transparency" is the image's
 * transparency, its colours not mixed with white).
 */
function withoutLayers(buffer: ArrayBuffer): ArrayBuffer {
  const { dv, large, head, at, rest } = layerSection(buffer);
  const marks = sectionMarks(dv, at + head, rest, large);
  // (a block of additional information, its length of `head` bytes, as both of these have it in a large document)
  const block = (key: string, data: number[]) => [...[...`8BIM${key}`].map(c => c.charCodeAt(0)), ...new Array(head - 1).fill(0), data.length, ...data];
  const blocks = [
    // (a count of no layers, made four bytes long)
    ...(marks.layers ? block(marks.layers, [0, 0, 0, 0]) : []),
    ...(marks.alpha ? block('Mtrn', []) : []),
  ];
  // (no layers, no global mask, and those blocks)
  const section = blocks.length ? [...new Array(head + 4).fill(0), ...blocks] : [];
  const out = new Uint8Array(at + head + section.length + buffer.byteLength - rest);
  out.set(new Uint8Array(buffer, 0, at));
  new DataView(out.buffer).setUint32(at + head - 4, section.length);
  out.set(section, at + head);
  out.set(new Uint8Array(buffer, rest), at + head + section.length);
  return out.buffer;
}

/**
 * Where the layer section of a file is: its length at `at`, of `head` bytes (8 in a large document), and the rest of
 * the file from `rest`.
 */
function layerSection(buffer: ArrayBuffer) {
  const dv = new DataView(buffer);
  const large = dv.getUint16(4) === 2;
  let at = 26;
  at += 4 + dv.getUint32(at);
  at += 4 + dv.getUint32(at);
  const head = large ? 8 : 4;
  const rest = at + head + (large ? dv.getUint32(at) * 2 ** 32 + dv.getUint32(at + 4) : dv.getUint32(at));
  if (rest > buffer.byteLength) throw new Error('The layer section is longer than the file');
  return { dv, large, head, at, rest };
}

/**
 * Whether a file keeps alpha channels (saved selections, which PhotoPane does not keep): the extra channels of its
 * merged image it names, but for the image's transparency. That one is its first extra channel, named "Transparency",
 * where the file says so as the reader takes it: by a mark of transparency, or by the block the layers of a file of 16
 * or 32 bits are in (see sectionMarks), the names naming every extra channel. Another channel of that name, in a file
 * saying nothing of it, is a saved selection.
 */
function keepsAlphaChannels(buffer: ArrayBuffer, psd: Psd): boolean {
  const names = psd.imageResources?.alphaChannelNames ?? [];
  if (!names.length) return false;
  const colours = psd.colorMode === 3 ? 3 : psd.colorMode === 4 ? 4 : 1;
  let marks: { alpha: boolean; layers: string | null } = { alpha: false, layers: null };
  try {
    const { dv, large, head, at, rest } = layerSection(buffer);
    marks = sectionMarks(dv, at + head, rest, large);
  } catch { /* (a damaged section says nothing) */ }
  const transparency = names[0] === 'Transparency' && names.length === (psd.channels ?? colours) - colours && (marks.alpha || !!marks.layers);
  return names.length > (transparency ? 1 : 0);
}

/**
 * What the layer section of a file (from `start` to `end`) says of its merged image's first extra channel: whether
 * the image has transparency (`alpha`: by a negative count of layers, in the section or in the block the layers of a
 * file of 16 or 32 bits are in, or by a block of its own), and the block those layers are in (`layers`, its key; null
 * when there is none). What cannot be read of it (it is damaged) says nothing.
 */
function sectionMarks(dv: DataView, start: number, end: number, large: boolean): { alpha: boolean; layers: string | null } {
  const head = large ? 8 : 4;
  const length = (p: number) => (large ? dv.getUint32(p) * 2 ** 32 + dv.getUint32(p + 4) : dv.getUint32(p));
  const marks = { alpha: false, layers: null as string | null };
  try {
    if (end - start < head + 2) return marks;
    const layers = length(start);
    if (layers >= 2 && dv.getInt16(start + head) < 0) marks.alpha = true;
    // the blocks after the layers (their length made even) and the global mask
    let p = start + head + layers + (layers % 2);
    p += 4 + dv.getUint32(p);
    while (p + 12 <= end) {
      if (!dv.getUint8(p)) { p++; continue; }
      const sig = dv.getUint32(p), key = String.fromCharCode(dv.getUint8(p + 4), dv.getUint8(p + 5), dv.getUint8(p + 6), dv.getUint8(p + 7));
      if (sig !== 0x3842494d && sig !== 0x38423634) break;
      const wide = sig === 0x38423634 || (large && largeAdditionalInfoKeys.includes(key));
      const n = wide ? dv.getUint32(p + 8) * 2 ** 32 + dv.getUint32(p + 12) : dv.getUint32(p + 8);
      const data = p + (wide ? 16 : 12);
      if (['Mtrn', 'Mt16', 'Mt32'].includes(key)) marks.alpha = true;
      if (LAYER_BLOCKS.includes(key)) {
        marks.layers ??= key;
        if (n >= 2 && dv.getInt16(data) < 0) marks.alpha = true;
      }
      p = data + n + (n % 2);
    }
  } catch { /* (read past the end of the file) */ }
  return marks;
}

/**
 * Whether reading failed for want of memory: the reader's own limit, or an allocation the browser refused ("Array
 * buffer allocation failed", "Out of memory"). (Not any RangeError: damaged data read past its end throws one too.)
 */
const outOfMemory = (e: unknown) => /memory|allocation/i.test(String((e as Error)?.message));

/** The merged image a file keeps, read alone (its layers could not be). `cause`: why they could not. */
function mergedOnly(buffer: ArrayBuffer, cause: unknown): { psd: Psd; skips: Skipped[] } {
  let r: { psd: Psd; skips: Skipped[] };
  try { r = reading(withoutLayers(buffer), { skipThumbnail: true }); } catch (e) {
    console.warn(`PhotoPane: "${importing}": the merged image could not be read either`, e);
    throw new PsdError(outOfMemory(e) ? 'memory' : 'damaged', '', cause);
  }
  // (a file saved without it keeps a blank one)
  if (r.psd.imageResources?.versionInfo?.hasRealMergedData === false) throw new PsdError('noMerged', '', cause);
  if (!r.psd.canvas) throw new PsdError('damaged', '', cause);
  return r;
}

/** What PhotoPane says once a PSD is open: its layers not read (the merged image opened), or some layers' pixels or masks. */
export type PsdNotice = { kind: 'flat' } | { kind: 'pixels'; layers: string[] };

/* ---------------- import ---------------- */
/** The name of the file being imported, and the layers of it whose pixels could not be read. */
let importing = '';
let unreadable: string[] = [];
/**
 * The link groups of the document being imported: the file's ids (`linkGroup`) and the ids they are given here (new
 * ones, never those of other documents' links). A link turned off in the file (`linkGroupEnabled` false) is not
 * read: those layers are not linked, which is noted as lost when it linked layers.
 */
let linkIds = new Map<number, number>();
let linksOff = new Set<number>();

/** Notes a layer whose pixels or mask the reader could not decode (named in what is said once the file is open). */
function unread(p: PsdLayer, what: 'pixels' | 'mask') {
  console.warn(`PhotoPane: "${importing}": the ${what} of the layer "${p.name ?? ''}" could not be read`);
  if (!unreadable.includes(p.name ?? '')) unreadable.push(p.name ?? '');
  lose('pixels');
}

/** Whether the pixels of some layers with an area could not be decoded (the reader left them out), and of none could. */
function noPixels(ls: PsdLayer[] = []): boolean {
  let lost = false;
  const walk = (ls: PsdLayer[]): boolean => ls.every(p => {
    if (p.children) return walk(p.children);
    if (p.canvas?.width && p.canvas.height) return false;
    if ((p.right ?? 0) > (p.left ?? 0) && (p.bottom ?? 0) > (p.top ?? 0)) lost = true;
    return true;
  });
  return walk(ls) && lost;
}

/**
 * A layer of the file. One that cannot be read in full (something of it PhotoPane does not expect) is kept as it
 * shows, its pixels, and noted; its layers, for a group.
 */
function layerFrom(p: PsdLayer): Layer {
  try { return layerFromFile(p); } catch (e) {
    console.warn(`PhotoPane: "${importing}": the layer "${p.name ?? ''}" could not be read in full, kept as its pixels`, e);
    lose('unread');
    const l = new Layer(p.children ? 'group' : 'raster', p.name || '');
    l.visible = !p.hidden;
    l.opacity = p.opacity ?? 1;
    if (p.children) l.children = p.children.map(c => { const n = layerFrom(c); n.parent = l; return n; });
    else l.content.replace(p.canvas?.width && p.canvas.height ? p.canvas : createCanvas(1, 1), p.left ?? 0, p.top ?? 0);
    return l;
  }
}

function layerFromFile(p: PsdLayer): Layer {
  noteLayerLosses(p);
  const isGroup = !!p.children;
  const l = new Layer(isGroup ? 'group' : 'raster', p.name || '');
  l.visible = !p.hidden;
  l.opacity = p.opacity ?? 1;
  if (!isGroup) l.fillOpacity = p.fillOpacity ?? 1;
  l.blend = blendFrom(p.blendMode);
  if (!isGroup && l.blend === 'pass-through') l.blend = 'normal';
  l.clipped = !!p.clipping;
  l.lockAlpha = !!p.transparencyProtected;
  // (every colour the file can have is kept, those the menu does not offer too)
  if (p.layerColor && LAYER_COLORS.includes(p.layerColor)) l.color = p.layerColor;
  if (p.linkGroup && p.linkGroupEnabled === false) linksOff.add(p.linkGroup);
  else if (p.linkGroup) {
    let id = linkIds.get(p.linkGroup);
    if (id === undefined) { id = uid(); linkIds.set(p.linkGroup, id); }
    l.link = id;
  }
  l.effects = effectsFrom(p.effects);
  if (isGroup) {
    l.expanded = p.opened !== false;
    l.children = (p.children || []).map(c => { const n = layerFrom(c); n.parent = l; return n; });
  } else {
    if (p.canvas && p.canvas.width && p.canvas.height) l.content.replace(p.canvas, p.left ?? 0, p.top ?? 0);
    else {
      // (a layer with an area and no pixels: the reader could not decode them, and left it empty)
      if ((p.right ?? 0) > (p.left ?? 0) && (p.bottom ?? 0) > (p.top ?? 0)) unread(p, 'pixels');
      l.content.replace(createCanvas(1, 1), p.left ?? 0, p.top ?? 0);
    }
    const td = textFrom(p);
    if (td) { l.kind = 'text'; l.text = td; }
  }
  const m = p.mask;
  // (a mask with an area and no pixels: the reader could not decode them, it is left of its usual colour)
  if (m && !m.canvas && !m.fromVectorData && (m.right ?? 0) > (m.left ?? 0) && (m.bottom ?? 0) > (m.top ?? 0)) unread(p, 'mask');
  if (m && (m.canvas || m.defaultColor !== undefined) && !m.fromVectorData) l.mask = maskFrom(m);
  return l;
}

export function psdToDoc(buffer: ArrayBuffer, name: string): Doc {
  return readPsdDoc(buffer, name).doc;
}

/**
 * A PSD opened as a document, and what to say of it (see PsdNotice). Blocks of the file the reader cannot take are
 * skipped and noted as lost; when its layers cannot be read at all, its merged image is opened as one layer; when
 * nothing can be, a PsdError says why. (What went wrong is written to the console, for a report.)
 */
export function readPsdDoc(buffer: ArrayBuffer, name: string): { doc: Doc; notice: PsdNotice | null } {
  const head = psdHeader(buffer);
  if (!head) throw new PsdError('notPsd');
  if (MODES_NOT_READ[head.mode]) throw new PsdError('mode', MODES_NOT_READ[head.mode]);
  importing = name; unreadable = [];
  importNeeds = [];
  losses = new Set();
  linkIds = new Map(); linksOff = new Set();
  // (the merged image is read only for a file without layers)
  let r: { psd: Psd; skips: Skipped[] }, flat = false;
  try { r = reading(buffer, { skipThumbnail: true, skipCompositeImageData: true }); } catch (e) {
    console.warn(`PhotoPane: "${name}": the layers could not be read, reading the merged image`, e);
    r = mergedOnly(buffer, e);
    flat = true;
  }
  // no layer's pixels decoded (the reader leaves them out): the merged image shows the picture, when the file keeps it
  if (!flat && noPixels(r.psd.children)) {
    console.warn(`PhotoPane: "${name}": the pixels of no layer could be read, reading the merged image`);
    try { r = mergedOnly(buffer, null); flat = true; } catch { /* (the layers open, empty, and are named) */ }
  }
  // the block the layers of a file of 16 or 32 bits are in could not be read: the merged image read with the file was
  // read as if it had no such block, which says how to read its first extra channel. It is read alone (the blocks
  // skipped still said below)
  const layersSkipped = r.skips.find(s => LAYER_BLOCKS.includes(s.key));
  if (!flat && !r.psd.children?.length && layersSkipped) r = { psd: mergedOnly(buffer, layersSkipped.error).psd, skips: r.skips };
  const { psd, skips } = r;
  for (const s of skips) {
    console.warn(`PhotoPane: "${name}": skipped the block ${s.key} of ${s.target === psd ? 'the file' : `the layer "${s.target.name ?? ''}"`} that could not be read`, s.error);
    // (the layers of a file of 16 or 32 bits are kept in one: it is the merged image that is left)
    if (LAYER_BLOCKS.includes(s.key) && !psd.children?.length) flat = true;
    else lose(SKIPPED_LOSS[s.key] ?? 'unread');
  }
  // (the layers lost, and the merged image a blank one: a file saved without it)
  if (flat && psd.imageResources?.versionInfo?.hasRealMergedData === false) throw new PsdError('noMerged');
  if (flat) lose('flat');
  globalLight = { angle: psd.imageResources?.globalAngle ?? 120, altitude: psd.imageResources?.globalAltitude ?? 30 };
  const d = new Doc(name, psd.width, psd.height);
  if (psd.children && psd.children.length) {
    d.root.children = psd.children.map(c => { const l = layerFrom(c); l.parent = d.root; return l; });
  } else if (psd.canvas) {
    const l = new Layer('raster', 'Background');
    l.content.replace(psd.canvas, 0, 0);
    l.parent = d.root;
    d.root.children = [l];
  } else throw new PsdError('damaged');
  const top = d.root.children[d.root.children.length - 1];
  d.setActive(top || null);
  // (a CMYK or Grey picture is opened as RGB: its own profile is not kept, nor a damaged one)
  d.setIccProfile(rgbIcc(psd.imageResources?.iccProfile));
  // (stored in pixels per inch whatever unit the file says it is shown in)
  const res = validPpi(Math.round((psd.imageResources?.resolutionInfo?.horizontalResolution ?? 0) * 100) / 100);
  if (res) d.ppi = res;
  d.missingFonts = importNeeds;
  importNeeds = [];
  // (the picture's pixels are upright in a PSD: the orientation its EXIF states is not applied, and is set to normal)
  d.exif = exifFromTiff(psd.imageResources?.exifData);
  // (EXIF that cannot be kept with the picture, longer than a JPEG segment holds or not a TIFF structure, is not
  // written back)
  if (!d.exif && psd.imageResources?.exifData?.length) lose('exif');
  const gg = psd.imageResources?.gridAndGuidesInformation;
  if (gg) {
    const guides = (gg.guides ?? []).filter(g => Number.isFinite(g.location));
    d.psdGuides = { ...(gg.grid ? { grid: { ...gg.grid } } : {}), guides: guides.map(g => ({ ...g })) };
    const ofDir = (dir: 'horizontal' | 'vertical') => guides.filter(g => g.direction === dir);
    const h = ofDir('horizontal'), v = ofDir('vertical');
    d.guides = { h: h.map(g => g.location), v: v.map(g => g.location) };
    // (the color a file has for a guide nobody chose one for: an ordinary guide, drawn in the usual color here)
    const own = (g: typeof guides[number]) => (g.color && !sameGuideColor(g.color, PSD_GUIDE_COLOR) ? { ...g.color } : undefined);
    d.guideColors = { h: h.map(own), v: v.map(own) };
  }
  // (the picture is read as 8-bit RGB; spot and alpha channels are not read)
  if (psd.bitsPerChannel === 16) lose('bits16');
  if (psd.bitsPerChannel === 32) lose('bits32');
  const mode = ({ 0: 'bitmap', 1: 'gray', 2: 'indexed', 4: 'cmyk' } as Record<number, PsdLoss>)[psd.colorMode ?? 3];
  if (mode) lose(mode);
  if (keepsAlphaChannels(buffer, psd)) lose('alpha');
  // a link turned off that linked two layers or more
  if (linksOff.size) {
    const n = new Map<number, number>();
    const count = (ls: PsdLayer[] = []) => { for (const p of ls) { if (p.linkGroup) n.set(p.linkGroup, (n.get(p.linkGroup) ?? 0) + 1); count(p.children); } };
    count(psd.children);
    if ([...linksOff].some(id => n.get(id)! >= 2)) lose('linkOff');
  }
  linkIds = new Map(); linksOff = new Set();
  // (the smart objects listed already: the settings of theirs that could not be read go with them)
  if (losses.has('smart')) losses.delete('smartData');
  d.psdLosses = LOSSES.filter(k => losses.has(k));
  losses = new Set();
  const notice: PsdNotice | null = flat ? { kind: 'flat' } : unreadable.length ? { kind: 'pixels', layers: unreadable } : null;
  importing = ''; unreadable = [];
  return { doc: d, notice };
}

/**
 * Flattened image of a PSD (used by "Place"): the merged image the file keeps, when the file says it is the real one
 * (adjustment layers and whatever else PhotoPane does not draw are in it); otherwise (that image is left blank
 * when a file is saved without it) the picture is put together from the layers.
 */
export function psdComposite(buffer: ArrayBuffer): HTMLCanvasElement {
  // (the layers' pixels are not read, the merged image only decoded once it is known to be the real one)
  let merged: HTMLCanvasElement | undefined;
  try {
    const { psd } = reading(buffer, { useRawData: true, skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true, imageResourcesWhitelist: ['versionInfo'] });
    merged = psd.imageResources?.versionInfo?.hasRealMergedData ? getCompositeCanvas(psd) : undefined;
  } catch (e) { console.warn('PhotoPane: the merged image of a PSD could not be read, putting it together from the file', e); }
  if (merged) return merged;
  const d = psdToDoc(buffer, 'tmp');
  return d.composite();
}

/* ---------------- export ---------------- */
/** `link`: the layer's link group as the file numbers them (0: not linked). */
function layerTo(l: Layer, link: (l: Layer) => number): PsdLayer {
  const p: PsdLayer = {
    name: l.name, hidden: !l.visible, opacity: l.opacity, blendMode: TO_PSD[l.blend] || 'normal',
    clipping: l.clipped, transparencyProtected: l.lockAlpha,
  };
  if (!l.isGroup && l.fillOpacity !== 1) p.fillOpacity = l.fillOpacity;
  if (l.color !== 'none') p.layerColor = l.color;
  const g = link(l);
  if (g) { p.linkGroup = g; p.linkGroupEnabled = true; }
  const fx = effectsTo(l.effects);
  if (fx) p.effects = fx;
  if (l.mask) p.mask = maskTo(l.mask);
  if (l.isGroup) {
    p.opened = l.expanded;
    p.children = l.children.map(c => layerTo(c, link));
    if (l.blend === 'normal') p.blendMode = 'normal';
  } else {
    p.left = l.x; p.top = l.y;
    p.canvas = l.canvas;
    if (l.kind === 'text' && l.text) p.text = textTo(l);
  }
  return p;
}

/** The color a guide with none of its own is written to a PSD with (by ag-psd: a PSD has one for each guide). */
const PSD_GUIDE_COLOR = { r: 74, g: 255, b: 255 };

/**
 * The document's guides for the file (in pixels: the file keeps them to 1/32 of one), with the grid of the PSD it
 * was opened from. A guide still where that file has it, in the color it has there, keeps its id. When every guide of
 * that file has an id, a new, moved or recolored guide gets a new one: the file keeps the ids only when every guide has
 * one. A new id is kept with the document's guides from the file (Doc.psdGuides, taken to be the guides as written), so
 * that the guide keeps it at the next save. Nothing for a document that has no guides and did not come from a PSD.
 */
function guidesTo(d: Doc): PsdGuides | undefined {
  const of = (axis: 'h' | 'v', direction: 'horizontal' | 'vertical') =>
    d.guides[axis]
      .map((location, i) => ({ location, direction, color: d.guideColors[axis][i] }))
      .filter(g => Number.isFinite(g.location));
  const now = [...of('v', 'vertical'), ...of('h', 'horizontal')];
  const file = d.psdGuides;
  if (!file && !now.length) return undefined;
  // the file's guides by direction and place, each list in the file's order: a guide takes the first one left there
  // (looked for through a list, tens of thousands of guides kept Ctrl+S waiting for seconds)
  const left = new Map<string, NonNullable<typeof file>['guides']>();
  const at = (g: { direction: string; location: number }) => `${g.direction}:${g.location}`;
  for (const f of file?.guides ?? []) {
    const list = left.get(at(f));
    if (list) list.push(f); else left.set(at(f), [f]);
  }
  const next = new Map<string, number>();
  const withIds = !!file?.guides.length && file.guides.every(g => g.id);
  const taken = new Set(file?.guides.map(g => g.id));
  const upper = withIds && file!.guides.every(g => g.id === g.id!.toUpperCase());
  const freshId = () => {
    let id: string;
    do id = guid(upper); while (taken.has(id));
    taken.add(id);
    return id;
  };
  let fresh = false;
  const guides = now.map(g => {
    const k = at(g), list = left.get(k), i = next.get(k) ?? 0;
    if (list && i < list.length && sameGuideColor(g.color ?? PSD_GUIDE_COLOR, list[i].color ?? PSD_GUIDE_COLOR)) {
      next.set(k, i + 1);
      return list[i];
    }
    const base: PsdGuides['guides'][number] = g.color
      ? { location: g.location, direction: g.direction, color: { ...g.color } }
      : { location: g.location, direction: g.direction };
    if (!withIds) return base;
    fresh = true;
    return { ...base, id: freshId() };
  });
  const out = { ...(file?.grid ? { grid: file.grid } : {}), guides };
  // (a new object: a duplicate of the document shares the old one)
  if (fresh) d.psdGuides = { ...(file?.grid ? { grid: { ...file.grid } } : {}), guides: guides.map(g => ({ ...g })) };
  return out;
}

/** A random GUID (8-4-4-4-12 hex digits), as a PSD names its guides. */
function guid(upper: boolean): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(v => v.toString(16).padStart(2, '0')).join('');
  const s = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  return upper ? s.toUpperCase() : s;
}

/** The document as a PSD, with its guides and the EXIF kept with the picture. */
export function docToPsd(d: Doc): ArrayBuffer {
  // the link groups in force, numbered from 1 (the file keeps them in 16 bits; a layer left alone in one is not linked)
  const ids = new Map<number, number>();
  for (const id of linkGroups(d.layers).keys()) ids.set(id, ids.size + 1);
  const link = (l: Layer) => ids.get(l.link) ?? 0;
  const exif = exifToTiff(d.exif);
  const guides = guidesTo(d);
  const psd: Psd = {
    width: d.width, height: d.height,
    children: d.root.children.map(l => layerTo(l, link)),
    canvas: d.composite(),
    imageResources: {
      ...(d.iccProfile ? { iccProfile: d.iccProfile } : {}),
      resolutionInfo: {
        horizontalResolution: d.ppi, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches',
        verticalResolution: d.ppi, verticalResolutionUnit: 'PPI', heightUnit: 'Inches',
      },
      ...(guides ? { gridAndGuidesInformation: guides } : {}),
      ...(exif ? { exifData: exif } : {}),
    },
  };
  return writePsd(psd, { generateThumbnail: true, noBackground: true, invalidateTextLayers: true });
}
