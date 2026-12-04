/**
 * Synthetic PSD files for the tests, written with the same library the app reads them with (ag-psd), from plain
 * pixel arrays: files with what PhotoPane does not keep (an adjustment layer), with layer styles as other
 * programs write them, with colour labels on layers and with linked layers; and the labels and links a PSD has, read
 * with it too.
 */
import { writePsd, readPsd, type Layer, type LayerColor, type Psd } from 'ag-psd';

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
   * the second layer has an outer glow (`inner`: an inner glow) drawn with 'gradient' (yellow to transparent) or with a
   * 'solid' color; 'listed' — a gradient one listed in the style but not in use
   */
  glow?: 'gradient' | 'solid' | 'listed';
  inner?: boolean;
}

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
      range: 0.5, jitter: 0, noise: 0, antialiased: false,
      ...(o.glow === 'solid' ? { color: { r: 255, g: 230, b: 40 } } : {
        gradient: {
          name: 'Custom', type: 'solid' as const, smoothness: 1,
          colorStops: [{ color: { r: 255, g: 230, b: 40 }, location: 0, midpoint: 0.5 }, { color: { r: 255, g: 230, b: 40 }, location: 1, midpoint: 0.5 }],
          opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 0, location: 1, midpoint: 0.5 }],
        },
      }),
    };
    children[1].effects = { scale: 1, ...(o.inner ? { innerGlow: { ...glow, source: 'edge' as const } } : { outerGlow: glow }) };
  }
  if (o.adjustment) children.push({ name: 'Brightness', adjustment: { type: 'brightness/contrast', brightness: 20, contrast: 10, useLegacy: false } });
  const psd: Psd = { width: 40, height: 30, imageData: flat(40, 30, [200, 200, 200, 255]), children };
  return new Uint8Array(writePsd(psd, { generateThumbnail: false }));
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
