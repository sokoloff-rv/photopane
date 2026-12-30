/**
 * Synthetic PSD files for the tests, written with the same library the app reads them with (ag-psd), from plain
 * pixel arrays: files with what PhotoPane does not keep (an adjustment layer), with layer styles as other
 * programs write them, with colour labels on layers and with linked layers; and the labels and links a PSD has, read
 * with it too.
 */
import { deflateSync } from 'node:zlib';
import { writePsd, readPsd, type Layer, type LayerColor, type Psd, type LayerEffectsOuterGlow, type LayerEffectInnerGlow } from 'ag-psd';

const flat = (w: number, h: number, c: [number, number, number, number]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(c, i * 4);
  return { width: w, height: h, data };
};
const px = (value: number) => ({ units: 'Pixels' as const, value });

export interface PsdOptions {
  /** an adjustment layer on top (PhotoPane does not keep those) */
  adjustment?: boolean;
  /**
   * the second layer has a drop shadow in a blend mode PhotoPane does not have: 'off' — listed in the style but
   * not in use (as a style lists every kind of effect), 'on' — in use
   */
  shadow?: 'off' | 'on';
  /**
   * the second layer has an outer glow (`inner`: an inner glow) drawn with 'gradient' (GLOW_GRADIENT: yellow to a
   * transparent blue, its colors mixed the "classic" way), with a 'noise' gradient (GLOW_NOISE) or with a 'solid'
   * color; 'listed' — a gradient one listed in the style but not in use
   */
  glow?: 'gradient' | 'noise' | 'solid' | 'listed';
  inner?: boolean;
  /** settings of that glow other than the usual ones (a linear contour, no jitter, noise or anti-aliasing) */
  glowSettings?: Pick<LayerEffectsOuterGlow, 'contour' | 'jitter' | 'noise' | 'antialiased'>;
  /** the file's grid and guides, as its resource has them (a guide's place in pixels) */
  guides?: NonNullable<Psd['imageResources']>['gridAndGuidesInformation'];
  /** the file's EXIF: a TIFF structure, as the "EXIF data 1" resource has it */
  exif?: Uint8Array;
}

/** The gradient of psdFile's glow, as the library reads it back from a file. */
export const GLOW_GRADIENT = {
  name: 'Sunset', type: 'solid' as const, smoothness: 0.75,
  colorStops: [
    { color: { r: 255, g: 230, b: 40 }, location: 0, midpoint: 0.5 },
    { color: { r: 220, g: 60, b: 30 }, location: 0.5, midpoint: 0.25 },
    { color: { r: 40, g: 120, b: 255 }, location: 1, midpoint: 0.5 },
  ],
  opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 0, location: 1, midpoint: 0.75 }],
};
/** A noise gradient (it has no colors of its own: such a glow is shown in the usual glow color). */
export const GLOW_NOISE = {
  name: 'Noise', type: 'noise' as const, roughness: 0.5, colorModel: 'hsb' as const, randomSeed: 12345,
  restrictColors: true, addTransparency: false, min: [0, 0.25, 0.5, 0], max: [1, 0.75, 1, 1],
};

/** A 40 × 30 PSD: a grey background and a blue 20 × 15 layer at (5, 5). */
export function psdFile(o: PsdOptions = {}): Uint8Array {
  const children: Layer[] = [
    { name: 'Background', left: 0, top: 0, right: 40, bottom: 30, imageData: flat(40, 30, [200, 200, 200, 255]) },
    { name: 'Blue', left: 5, top: 5, right: 25, bottom: 20, imageData: flat(20, 15, [30, 60, 200, 255]) },
  ];
  if (o.shadow) {
    children[1].effects = {
      scale: 1,
      dropShadow: [{
        enabled: o.shadow === 'on', present: o.shadow === 'on', size: px(5), distance: px(5), choke: px(0), angle: 90, color: { r: 0, g: 0, b: 0 },
        blendMode: 'linear burn', opacity: 0.5, useGlobalLight: false, antialiased: false, layerConceals: true,
      }],
    };
  }
  if (o.glow) {
    const on = o.glow !== 'listed';
    const glow = {
      enabled: on, present: on, size: px(8), choke: px(0), opacity: 0.75, blendMode: 'screen' as const, technique: 'softer' as const,
      range: 0.5, jitter: 0, noise: 0, antialiased: false, ...o.glowSettings,
      ...(o.glow === 'solid' ? { color: { r: 255, g: 230, b: 40 } }
        : o.glow === 'noise' ? { gradient: GLOW_NOISE }
          : { gradient: GLOW_GRADIENT, interpolationMethod: 'classic' as const }),
    };
    children[1].effects = { scale: 1, ...(o.inner ? { innerGlow: { ...glow, source: 'edge' as const } } : { outerGlow: glow }) };
  }
  if (o.adjustment) children.push({ name: 'Brightness', adjustment: { type: 'brightness/contrast', brightness: 20, contrast: 10, useLegacy: false } });
  const psd: Psd = { width: 40, height: 30, imageData: flat(40, 30, [200, 200, 200, 255]), children };
  if (o.guides || o.exif) psd.imageResources = { ...(o.guides ? { gridAndGuidesInformation: o.guides } : {}), ...(o.exif ? { exifData: o.exif } : {}) };
  return new Uint8Array(writePsd(psd, { generateThumbnail: false }));
}

/** The effects of a layer of a PSD (by name, or the second layer), as the library reads them from the file. */
export function psdEffects(bytes: Uint8Array, name?: string) {
  const layers = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).children ?? [];
  return (name ? layers.find(l => l.name === name) : layers[1])?.effects;
}

/**
 * The older records of the layers' effects (lrFX) in a PSD, one for each layer that has effects: the numbers of each
 * effect by the name it has there (dsdw, isdw: shadows; oglw, iglw: glows; bevl: the bevel, with its depth), in pixels.
 */
export function psdOlderEffects(bytes: Uint8Array): Record<string, { size: number; depth?: number }>[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), key = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4)), fixed = (o: number) => v.getInt32(o) / 65536;
  const out: Record<string, { size: number; depth?: number }>[] = [];
  for (let i = 0; i + 12 < bytes.length; i++) {
    if (key(i) !== '8BIM' || key(i + 4) !== 'lrFX') continue;
    const end = i + 12 + v.getUint32(i + 8), found: Record<string, { size: number; depth?: number }> = {};
    // (two bytes of version, two of how many there are; then each with its length and its own version)
    for (let o = i + 16; o + 12 < end && key(o) === '8BIM'; o += 12 + v.getUint32(o + 8)) {
      const k = key(o + 4), d = o + 16;
      if (k === 'bevl') found[k] = { size: fixed(d + 8), depth: fixed(d + 4) };
      else if (k !== 'cmnS' && k !== 'sofi') found[k] = { size: fixed(d) };
    }
    out.push(found);
    i = end - 1;
  }
  return out;
}

/** The mask of a PSD's layer of this name: where it lies and its value beyond that area (`defaultColor`), as the library reads it from the file. */
export const psdMask = (bytes: Uint8Array, name: string) =>
  readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).children?.find(l => l.name === name)?.mask;

/** The glow of a PSD's second layer (see psdFile), as the library reads it from the file. */
export function psdGlow(bytes: Uint8Array, inner = false): LayerEffectsOuterGlow | LayerEffectInnerGlow | undefined {
  const fx = psdEffects(bytes);
  return inner ? fx?.innerGlow : fx?.outerGlow;
}

/** The grid and guides of a PSD, as the library reads them from the file. */
export const psdGuides = (bytes: Uint8Array) =>
  readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).imageResources?.gridAndGuidesInformation;

/** The bytes of an image resource of a PSD, read from the file itself (null: it has none of this id). */
export function psdResource(bytes: Uint8Array, id: number): Uint8Array | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 26;
  p += 4 + dv.getUint32(p);
  const end = p + 4 + dv.getUint32(p);
  p += 4;
  while (p + 12 <= end) {
    const rid = dv.getUint16(p + 4), name = 1 + bytes[p + 6];
    const at = p + 6 + name + (name % 2), size = dv.getUint32(at);
    if (rid === id) return bytes.slice(at + 4, at + 4 + size);
    p = at + 4 + size + (size % 2);
  }
  return null;
}

/**
 * The "Grid and guides" resource (1032) as files have it: the grid's spacing and each guide's place in 1/32 of a
 * pixel (`at`), across (a horizontal guide) or down.
 */
export function guidesResource(grid: [number, number], guides: { at: number; horizontal: boolean }[]): [number, number[]] {
  const out = new Out().u32(1).u32(grid[0]).u32(grid[1]).u32(guides.length);
  for (const g of guides) out.u32(g.at >>> 0).u8(g.horizontal ? 1 : 0);
  return [1032, [...out.out()]];
}
/** What a "Grid and guides" resource (1032) says, read from its bytes. */
export function readGuidesResource(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const guides: { at: number; horizontal: boolean }[] = [];
  for (let i = 0, n = dv.getUint32(12); i < n; i++) guides.push({ at: dv.getInt32(16 + i * 5), horizontal: b[20 + i * 5] === 1 });
  return { version: dv.getUint32(0), grid: [dv.getUint32(4), dv.getUint32(8)], guides };
}

/**
 * A 40 × 30 PSD whose layers have colour labels: a layer of each colour the menu offers (named after it, "None"
 * without one), and on top a group labelled seafoam (a colour the menu does not offer) holding a layer labelled
 * indigo and one without a label. Bottom to top.
 */
export function labelledPsdFile(): Uint8Array {
  const layer = (name: string, layerColor: LayerColor, i: number): Layer => ({
    name, layerColor, left: i, top: i, right: i + 10, bottom: i + 10, imageData: flat(10, 10, [20 * i, 100, 200, 255]),
  });
  const children: Layer[] = LABELS.map(([name, c], i) => layer(name, c, i));
  children.push({ name: 'Folder', layerColor: 'seafoam', opened: true, children: [layer('Inside', 'indigo', 2), layer('Plain', 'none', 3)] });
  const psd: Psd = { width: 40, height: 30, imageData: flat(40, 30, [200, 200, 200, 255]), children };
  return new Uint8Array(writePsd(psd, { generateThumbnail: false }));
}
/** The layers of labelledPsdFile outside the group, bottom to top: their names and labels. */
export const LABELS: [string, LayerColor][] = [
  ['None', 'none'], ['Red', 'red'], ['Orange', 'orange'], ['Yellow', 'yellow'], ['Green', 'green'], ['Blue', 'blue'], ['Violet', 'violet'], ['Gray', 'gray'],
];

/** The colour labels a PSD has, layer by layer as the app lists them (bottom to top, a group before its layers). */
export function psdLabels(bytes: Uint8Array): [string, string][] {
  const psd = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  const out: [string, string][] = [];
  const walk = (ls: Layer[] = []) => { for (const l of ls) { out.push([l.name ?? '', l.layerColor ?? 'none']); walk(l.children); } };
  walk(psd.children);
  return out;
}

/**
 * A 60 × 40 PSD with linked layers, bottom to top: a grey Background; Left and Right (red and blue 10 × 10 squares
 * in a row at y 5), linked; Free (green), not linked; a group Folder holding Inside (yellow), the group linked with
 * Partner (magenta) above it; and Alone (cyan, below at y 25), the only layer of its link group. `off`: the link of
 * Left and Right is turned off in the file (`linkGroupEnabled` false).
 */
export function linkedPsdFile(o: { off?: boolean } = {}): Uint8Array {
  const sq = (name: string, x: number, c: [number, number, number, number], link = 0, y = 5): Layer => ({
    name, left: x, top: y, right: x + 10, bottom: y + 10, imageData: flat(10, 10, c),
    ...(link ? { linkGroup: link, linkGroupEnabled: !(o.off && link === 3) } : {}),
  });
  const children: Layer[] = [
    { name: 'Background', left: 0, top: 0, right: 60, bottom: 40, imageData: flat(60, 40, [200, 200, 200, 255]) },
    sq('Left', 2, [220, 30, 30, 255], 3), sq('Right', 14, [30, 30, 220, 255], 3), sq('Free', 26, [30, 200, 30, 255]),
    { name: 'Folder', opened: true, linkGroup: 9, children: [sq('Inside', 38, [230, 210, 30, 255])] },
    sq('Partner', 48, [220, 30, 220, 255], 9),
    sq('Alone', 2, [30, 200, 200, 255], 4, 25),
  ];
  const psd: Psd = { width: 60, height: 40, imageData: flat(60, 40, [200, 200, 200, 255]), children };
  return new Uint8Array(writePsd(psd, { generateThumbnail: false }));
}

/**
 * The link groups a PSD has, layer by layer as the app lists them: the name, `linkGroup` (0: none) and whether the
 * link is on.
 */
export function psdLinks(bytes: Uint8Array): [string, number, boolean][] {
  const psd = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
  const out: [string, number, boolean][] = [];
  const walk = (ls: Layer[] = []) => { for (const l of ls) { out.push([l.name ?? '', l.linkGroup ?? 0, l.linkGroupEnabled !== false]); walk(l.children); } };
  walk(psd.children);
  return out;
}

/** A 2 × 2 BMP (24 bits): red, green on top, blue, white below. */
export function bmpFile(): Uint8Array {
  const b = new Uint8Array(54 + 16), dv = new DataView(b.buffer);
  b[0] = 0x42; b[1] = 0x4d;
  dv.setUint32(2, b.length, true); dv.setUint32(10, 54, true);
  dv.setUint32(14, 40, true); dv.setInt32(18, 2, true); dv.setInt32(22, 2, true);
  dv.setUint16(26, 1, true); dv.setUint16(28, 24, true); dv.setUint32(34, 16, true);
  // rows from the bottom, pixels as blue, green, red, each row padded to four bytes
  b.set([255, 0, 0, 255, 255, 255, 0, 0, 0, 0, 255, 0, 255, 0, 0, 0], 54);
  return b;
}

/* ---------------- files written byte by byte ---------------- */

/** Big-endian values written one after another. */
class Out {
  private a: number[] = [];
  get length() { return this.a.length; }
  u8(v: number) { this.a.push(v & 255); return this; }
  u16(v: number) { return this.u8(v >>> 8).u8(v); }
  u32(v: number) { return this.u16(v >>> 16).u16(v & 0xffff); }
  f32(v: number) { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v); return this.bytes(b); }
  str(s: string) { for (const c of s) this.u8(c.charCodeAt(0)); return this; }
  bytes(b: ArrayLike<number>) { for (let i = 0; i < b.length; i++) this.a.push(b[i] & 255); return this; }
  /** a length (32 bits, 64 in a large document when `large`) and the data, padded to `pad` bytes */
  section(data: Out | ArrayLike<number>, large = false, pad = 1) {
    const b = data instanceof Out ? data.out() : data;
    const n = Math.ceil(b.length / pad) * pad;
    if (large) this.u32(0);
    return this.u32(n).bytes(b).bytes(new Array(n - b.length).fill(0));
  }
  out() { return new Uint8Array(this.a); }
}

/** A layer of rawPsd: one value for each of its channels (a value of 0…255, 0…65535 or 0…1 for the file's bits). */
export interface RawLayer {
  name: string; left: number; top: number; width: number; height: number;
  /** the channels, [id, value]: 0, 1, 2 (3 in CMYK) the colours, -1 the transparency */
  channels: [number, number][];
  /** additional layer information: [key, data] */
  info?: [string, ArrayLike<number>][];
  /** the signature its blend mode starts with ('8BIM'; another breaks the layer records) */
  signature?: string;
  /** its first channel's data damaged (marked compressed with ZIP, and not) */
  damaged?: boolean;
  /** a layer mask of one value (0…255), its data damaged as above when `damaged` */
  mask?: { left: number; top: number; width: number; height: number; value: number; damaged?: boolean };
}

export interface RawPsd {
  width: number; height: number;
  /** 0 bitmap, 1 grayscale, 2 indexed, 3 RGB, 4 CMYK, 7 multichannel, 8 duotone, 9 Lab */
  mode: number;
  bits?: 1 | 8 | 16 | 32;
  /** the merged image: a value for each of its channels (as many as the file has) */
  composite: number[];
  /** bottom to top */
  layers?: RawLayer[];
  /** 2: a large document (PSB) */
  version?: 1 | 2;
  /** image resources: [id, data] */
  resources?: [number, ArrayLike<number>][];
  /** the colour mode data (an indexed picture's palette, a duotone's inks) */
  colorData?: ArrayLike<number>;
  /** additional information of the file, after its layers: [key, data] (the layers of a file of 16 bits in 'Lr16') */
  info?: [string, ArrayLike<number>][];
  /**
   * the merged image's first extra channel is its transparency, said by a negative count of layers (its colours are
   * then kept mixed with white)
   */
  mergedAlpha?: boolean;
  /**
   * the layers kept in this block of the file's additional information, as a file of 16 or 32 bits keeps them, the
   * layer section's own list left empty
   */
  layersIn?: 'Lr16' | 'Lr32';
  /**
   * how the merged image is compressed: 0 not at all (the default), 2 ZIP, 3 ZIP with prediction (all its channels in
   * one stream, as psd-tools writes it; 8 or 16 bits)
   */
  compression?: 0 | 2 | 3;
}

/** One channel of w × h pixels of one value, uncompressed. */
function plane(w: number, h: number, bits: number, v: number): Out {
  const o = new Out();
  if (bits === 1) { const row = Math.ceil(w / 8); for (let i = 0; i < row * h; i++) o.u8(v ? 0xff : 0); return o; }
  for (let i = 0; i < w * h; i++) {
    if (bits === 8) o.u8(v); else if (bits === 16) o.u16(v); else o.f32(v);
  }
  return o;
}

/**
 * Channels of w pixels a row (their rows one after another) compressed with ZIP, with prediction when `predict`: each
 * value of a row stored as its difference from the one before it.
 */
function zip(planes: Uint8Array, w: number, bits: number, predict: boolean): Uint8Array {
  if (bits !== 8 && bits !== 16) throw new Error(`ZIP of ${bits} bits is not written here`);
  const data = planes.slice();
  if (predict) {
    const dv = new DataView(data.buffer), row = w * bits / 8;
    for (let r = 0; r < data.length; r += row) {
      for (let x = w - 1; x > 0; x--) {
        if (bits === 8) data[r + x] = (data[r + x] - data[r + x - 1]) & 0xff;
        else dv.setUint16(r + x * 2, (dv.getUint16(r + x * 2) - dv.getUint16(r + x * 2 - 2)) & 0xffff);
      }
    }
  }
  return new Uint8Array(deflateSync(data));
}

/**
 * A PSD written byte by byte as the format describes it (not by ag-psd, which writes RGB only): any colour mode
 * and bit depth, pixels uncompressed (the merged image ZIP-compressed if asked), layers with channels of one value
 * each, and what a file made elsewhere may have that the reader cannot take (a broken layer record, damaged channel
 * data, an unknown or broken block).
 */
export function rawPsd(o: RawPsd): Uint8Array {
  const bits = o.bits ?? 8, large = o.version === 2;
  const f = new Out().str('8BPS').u16(o.version ?? 1).bytes([0, 0, 0, 0, 0, 0])
    .u16(o.composite.length).u32(o.height).u32(o.width).u16(bits).u16(o.mode);
  f.section(o.colorData ?? []);
  const res = new Out();
  for (const [id, data] of o.resources ?? []) res.str('8BIM').u16(id).u16(0).section(data, false, 2);
  f.section(res);
  const layers = o.layers ?? [];
  // each layer's channels: id, data (with its compression first)
  const channels = layers.map(l => {
    const zipped = (p: Out) => { const d = new Out().u16(2); for (let k = 0; k < p.length; k++) d.u8(k % 2 ? 0xff : 0x7f); return d; };
    const out = l.channels.map(([id, v], i): [number, Out] => {
      const p = plane(l.width, l.height, bits, v);
      // (ZIP compressed: bytes that are not)
      return [id, l.damaged && i === 0 ? zipped(p) : new Out().u16(0).bytes(p.out())];
    });
    const m = l.mask;
    if (m) { const p = plane(m.width, m.height, bits, m.value); out.push([-2, m.damaged ? zipped(p) : new Out().u16(0).bytes(p.out())]); }
    return out;
  });
  if (layers.length || o.info?.length) {
    const info = new Out();
    if (layers.length) info.u16(o.mergedAlpha ? -layers.length : layers.length);
    layers.forEach((l, n) => {
      info.u32(l.top).u32(l.left).u32(l.top + l.height).u32(l.left + l.width).u16(channels[n].length);
      for (const [id, d] of channels[n]) { info.u16(id & 0xffff); if (large) info.u32(0); info.u32(d.length); }
      info.str(l.signature ?? '8BIM').str('norm').u8(255).u8(0).u8(8).u8(0);
      const m = l.mask;
      const extra = new Out();
      if (m) extra.u32(20).u32(m.top).u32(m.left).u32(m.top + m.height).u32(m.left + m.width).u8(0).u8(0).u16(0);
      else extra.u32(0);
      extra.u32(0);
      const name = l.name.slice(0, 255);
      const nameLen = Math.ceil((name.length + 1) / 4) * 4;
      extra.u8(name.length).str(name).bytes(new Array(nameLen - name.length - 1).fill(0));
      for (const [key, data] of l.info ?? []) extra.str('8BIM').str(key).section(data, false, 4);
      info.section(extra);
    });
    for (const ch of channels) for (const [, d] of ch) info.bytes(d.out());
    const section = o.layersIn
      ? new Out().section([], large, 2).u32(0).str('8BIM').str(o.layersIn).section(info, large, 4)
      : new Out().section(info, large, 2).u32(0);
    for (const [key, data] of o.info ?? []) section.str('8BIM').str(key).section(data, false, 4);
    f.section(section, large);
  } else f.section([], large);
  f.u16(o.compression ?? 0);
  const planes = new Out();
  for (const v of o.composite) planes.bytes(plane(o.width, o.height, bits, v).out());
  f.bytes(o.compression ? zip(planes.out(), o.width, bits, o.compression === 3) : planes.out());
  return f.out();
}

/** The resource naming the extra channels of the merged image (1045, the names in Unicode). */
export function alphaNames(...names: string[]): [number, number[]] {
  return [1045, names.flatMap(n => [0, 0, 0, n.length, ...[...n].flatMap(c => [0, c.charCodeAt(0)])])];
}

/**
 * A 20 × 10 PSD with text: a red layer Plain, and above it Words, the text "Hi" over its pixels (blue 6 × 4 at
 * (8, 2)). `blankStyle`: the text's styling (its EngineData) blanked, as a damaged file may have it: the reader fails
 * on it after it has taken the text itself. `font`: the PostScript name of the text's font (Arial's by default).
 */
export function textPsdFile(o: { blankStyle?: boolean; font?: string } = {}): Uint8Array {
  const children: Layer[] = [
    { name: 'Plain', left: 0, top: 0, right: 6, bottom: 4, imageData: flat(6, 4, [200, 30, 30, 255]) },
    {
      name: 'Words', left: 8, top: 2, right: 14, bottom: 6, imageData: flat(6, 4, [30, 30, 200, 255]),
      text: { text: 'Hi', transform: [1, 0, 0, 1, 8, 6], style: { font: { name: o.font ?? 'ArialMT' }, fontSize: 4, fillColor: { r: 30, g: 30, b: 200 } } },
    },
  ];
  const bytes = new Uint8Array(writePsd({ width: 20, height: 10, imageData: flat(20, 10, [0, 0, 0, 255]), children }, { generateThumbnail: false }));
  if (o.blankStyle) {
    // (in the text's descriptor: the key, its type 'tdta', the length of the data, the data)
    const key = [...'EngineDatatdta'].map(c => c.charCodeAt(0));
    const at = bytes.findIndex((_, i) => key.every((v, k) => bytes[i + k] === v));
    if (at < 0) throw new Error('no EngineData in the file');
    const start = at + key.length + 4;
    bytes.fill(0x20, start, start + new DataView(bytes.buffer).getUint32(at + key.length));
  }
  return bytes;
}

/** The version info resource (1057): whether the file's merged image is the real picture. */
export function versionInfo(hasRealMergedData: boolean): [number, number[]] {
  const name = [...'PhotoPane tests'];
  const s = (t: string[]) => [0, 0, 0, t.length, ...t.flatMap(c => [0, c.charCodeAt(0)])];
  return [1057, [0, 0, 0, 1, hasRealMergedData ? 1 : 0, ...s(name), ...s(name), 0, 0, 0, 1]];
}

/**
 * A 40 × 30 PSD with a smart object: a grey background, and on top a red 20 × 15 layer at (5, 5), a smart object
 * with a Smart Sharpen smart filter. `bare`: the filter's settings without their shadow and highlight parts (the
 * keys renamed in the bytes), as some files have them, which the reader fails on.
 */
export function smartFilterPsdFile(o: { bare?: boolean } = {}): Uint8Array {
  const id = '20953ddb-9391-11ec-b4f1-c15674f50bc4';
  const children: Layer[] = [
    { name: 'Background', left: 0, top: 0, right: 40, bottom: 30, imageData: flat(40, 30, [200, 200, 200, 255]) },
    {
      name: 'Smart', left: 5, top: 5, right: 25, bottom: 20, imageData: flat(20, 15, [220, 30, 30, 255]),
      placedLayer: {
        id, placed: id, type: 'raster', width: 20, height: 15, transform: [5, 5, 25, 5, 25, 20, 5, 20],
        filter: {
          enabled: true, validAtPosition: true, maskEnabled: false, maskLinked: false, maskExtendWithWhite: true,
          list: [{
            type: 'smart sharpen', name: 'Smart Sharpen', opacity: 1, blendMode: 'normal', enabled: true, hasOptions: true,
            foregroundColor: { r: 0, g: 0, b: 0 }, backgroundColor: { r: 255, g: 255, b: 255 },
            filter: {
              amount: 1, radius: { units: 'Pixels', value: 1 }, threshold: 0, angle: 0, moreAccurate: true, blur: 'gaussian blur', preset: '',
              shadow: { fadeAmount: 0, tonalWidth: 0.5, radius: 1 }, highlight: { fadeAmount: 0, tonalWidth: 0.5, radius: 1 },
            },
          }],
        },
      },
    },
  ];
  const psd: Psd = {
    width: 40, height: 30, imageData: flat(40, 30, [200, 200, 200, 255]), children,
    linkedFiles: [{ id, name: 'red.png', data: new Uint8Array(8) }],
  };
  const bytes = new Uint8Array(writePsd(psd, { generateThumbnail: false }));
  if (o.bare) {
    // (a key of four letters is written after a length of 0)
    const rename = (from: string, to: string) => {
      const key = [0, 0, 0, 0, ...[...from].map(c => c.charCodeAt(0))];
      for (let i = 0; i + key.length <= bytes.length; i++) {
        if (key.every((v, k) => bytes[i + k] === v)) bytes.set([...to].map(c => c.charCodeAt(0)), i + 4);
      }
    };
    rename('sdwM', 'sdwX');
    rename('hglM', 'hglX');
  }
  return bytes;
}
