/**
 * Synthetic PSD files for the tests, written with the same library the app reads them with (ag-psd), from plain
 * pixel arrays: files with what PhotoPane does not keep (an adjustment layer), and with layer styles as other
 * programs write them.
 */
import { writePsd, type Layer, type Psd } from 'ag-psd';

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
  if (o.adjustment) children.push({ name: 'Brightness', adjustment: { type: 'brightness/contrast', brightness: 20, contrast: 10, useLegacy: false } });
  const psd: Psd = { width: 40, height: 30, imageData: flat(40, 30, [200, 200, 200, 255]), children };
  return new Uint8Array(writePsd(psd, { generateThumbnail: false }));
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
