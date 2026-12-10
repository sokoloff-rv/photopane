// @vitest-environment happy-dom
/**
 * Opening PSD files the reader cannot take in full (a block it fails on, a broken layer record, pixels it cannot
 * decode, a colour mode it does not read, damaged bytes): what opens, what is noted as lost, and the plain reason when
 * nothing can be opened. The files are synthetic: written by ag-psd or byte by byte (tests/helpers/psd.ts).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePsd, readPsd } from 'ag-psd';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { psdFile, smartFilterPsdFile, textPsdFile, rawPsd, versionInfo, alphaNames, type RawLayer, type RawPsd } from '../helpers/psd';
import { readPsdDoc, psdToDoc, psdComposite, PsdError } from '../../src/io/psd';

// a layer PhotoPane fails on while it reads it (as a text layer would, on something it does not expect)
const text = vi.hoisted(() => ({ fail: false }));
// the reader failing as it reads a file's merged image alone (`merged`: what it throws)
const reader = vi.hoisted(() => ({ merged: null as Error | null }));
vi.mock('ag-psd/dist/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('ag-psd')>();
  return {
    ...real,
    readPsd: (...a: Parameters<typeof real.readPsd>) => {
      if (reader.merged && !a[1]?.skipCompositeImageData) throw reader.merged;
      return real.readPsd(...a);
    },
  };
});
vi.mock('../../src/core/text', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/core/text')>();
  return {
    ...real,
    // (text is not measured on the canvas of these tests)
    fontAvailable: () => true,
    baselineOffset: () => {
      if (text.fail) throw new TypeError('not expected');
      return 3;
    },
  };
});

beforeAll(() => installFakeCanvas());
beforeEach(() => { text.fail = false; reader.merged = null; vi.spyOn(console, 'warn').mockImplementation(() => {}); });

const buf = (b: Uint8Array) => b.slice().buffer;
/** A layer 4 × 2 at (1, 1) of one colour, opaque. */
const layer = (name: string, rgb: [number, number, number], o: Partial<RawLayer> = {}): RawLayer =>
  ({ name, left: 1, top: 1, width: 4, height: 2, channels: [[-1, 255], [0, rgb[0]], [1, rgb[1]], [2, rgb[2]]], ...o });
/** An 8 × 6 RGB file whose merged image is (10, 20, 30). */
const rgb = (o: Partial<RawPsd> = {}) => rawPsd({ width: 8, height: 6, mode: 3, composite: [10, 20, 30], ...o });
const names = (d: { layers: { name: string }[] }) => d.layers.map(l => l.name);
const reason = (f: () => unknown) => { try { f(); } catch (e) { return e instanceof PsdError ? [e.reason, e.detail] : String(e); } return 'opened'; };

describe('a block of the file the reader fails on', () => {
  it('a smart filter whose settings lack parts it expects: the file opens, its layers and pixels kept, the smart object noted as lost', () => {
    // (the reader failed on the whole file: "Cannot read properties of undefined (reading 'Amnt')"; the settings it
    // could not read are the smart object's, listed already)
    const { doc, notice } = readPsdDoc(buf(smartFilterPsdFile({ bare: true })), 'cover');
    expect(names(doc)).toEqual(['Background', 'Smart']);
    expect(doc.psdLosses).toEqual(['smart']);
    expect(notice).toBeNull();
    const smart = doc.layers[1];
    expect([smart.x, smart.y, smart.content.w, smart.content.h]).toEqual([5, 5, 20, 15]);
    expect(pixelOf(smart.content.canvas, 3, 3)).toEqual([220, 30, 30, 255]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('SoLd of the layer "Smart"'), expect.any(TypeError));
  });

  it('the same file with the filter\'s settings whole opens as before', () => {
    const { doc } = readPsdDoc(buf(smartFilterPsdFile()), 'cover');
    expect(names(doc)).toEqual(['Background', 'Smart']);
    expect(doc.psdLosses).toEqual(['smart']);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each<[string, string, string]>([
    ['a layer style', 'lfx2', 'fx'],
    ['text', 'TySh', 'textData'],
    // (one that fails before it says it is a smart object: its settings are listed alone)
    ['a smart object', 'SoLd', 'smartData'],
    ['a block it has no reader for', 'Zzzz', 'none'],
  ])('%s it cannot read is skipped, the layer kept as its pixels', (_, key, loss) => {
    // (a version the reader does not know)
    const d = psdToDoc(buf(rgb({ layers: [layer('A', [200, 30, 30]), layer('B', [30, 200, 30], { info: [[key, [0, 0, 0, 9, 0, 0, 0, 16]]] })] })), 'x');
    expect(names(d)).toEqual(['A', 'B']);
    expect(d.psdLosses).toEqual(loss === 'none' ? [] : [loss]);
    expect(pixelOf(d.layers[1].content.canvas, 0, 0)).toEqual([30, 200, 30, 255]);
  });

  it('text whose styling cannot be read is kept as its pixels, not made text of a default style', () => {
    // (the reader takes the text itself before it fails on its styling: what it took is not kept either)
    const { doc, notice } = readPsdDoc(buf(textPsdFile({ blankStyle: true })), 'x');
    expect(names(doc)).toEqual(['Plain', 'Words']);
    expect(doc.layers.map(l => l.kind)).toEqual(['raster', 'raster']);
    expect(doc.layers[1].text).toBeFalsy();
    expect([doc.layers[1].x, doc.layers[1].y]).toEqual([8, 2]);
    expect(pixelOf(doc.layers[1].content.canvas, 1, 1)).toEqual([30, 30, 200, 255]);
    expect(doc.psdLosses).toEqual(['textData']);
    expect(notice).toBeNull();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('TySh of the layer "Words"'), expect.any(Error));
    // the same file whole: its text is text, in its own style
    const whole = psdToDoc(buf(textPsdFile()), 'x').layers[1];
    expect(whole.kind).toBe('text');
    expect(whole.text).toMatchObject({ text: 'Hi', size: 4 });
    expect(Object.values(whole.text!.color).map(Math.round)).toEqual([30, 30, 200]);
  });

  it('Place takes the file\'s merged image all the same', () => {
    const c = psdComposite(buf(smartFilterPsdFile({ bare: true })));
    expect([c.width, c.height]).toEqual([40, 30]);
    expect(pixelOf(c, 0, 0)).toEqual([200, 200, 200, 255]);
  });
});

describe('layers that cannot be read', () => {
  it('a broken layer record: the merged image opens as one layer, noted and said', () => {
    const { doc, notice } = readPsdDoc(buf(rgb({ layers: [layer('A', [200, 30, 30]), layer('B', [30, 200, 30], { signature: 'XXXX' })] })), 'x');
    expect(names(doc)).toEqual(['Background']);
    expect([doc.width, doc.height]).toEqual([8, 6]);
    expect(pixelOf(doc.layers[0].content.canvas, 2, 2)).toEqual([10, 20, 30, 255]);
    expect(doc.psdLosses).toEqual(['flat']);
    expect(notice).toEqual({ kind: 'flat' });
  });

  it('the merged image of a file whose layers cannot be read keeps its half-transparent edges\' colour', () => {
    // (a black shape on transparency, its edge half transparent: the merged image keeps it mixed with white, as grey,
    // which the reader takes out where the file says the image has transparency: a negative count of layers, or a
    // block of its own)
    const edge = { composite: [128, 128, 128, 128] };
    const files: [string, Uint8Array][] = [
      ['a broken layer record', rgb({ ...edge, mergedAlpha: true, layers: [layer('A', [0, 0, 0]), layer('B', [0, 0, 0], { signature: 'XXXX' })] })],
      ['a broken layer record, the transparency said by a block', rgb({ ...edge, info: [['Mtrn', []]], layers: [layer('A', [0, 0, 0], { signature: 'XXXX' })] })],
      ['a broken layer record in a large document (PSB)', rgb({ ...edge, version: 2, mergedAlpha: true, layers: [layer('A', [0, 0, 0], { signature: 'XXXX' })] })],
      ['no layer\'s pixels decoded', rgb({ ...edge, mergedAlpha: true, layers: [layer('A', [0, 0, 0], { damaged: true })] })],
    ];
    // (as PhotoPane and ag-psd write it: the layer's blend signature then damaged)
    const edgePx = { width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4).map((_, i) => (i % 4 === 3 ? 128 : 0)) } as ImageData;
    const written = new Uint8Array(writePsd({ width: 8, height: 6, imageData: edgePx, children: [{ name: 'A', left: 0, top: 0, right: 8, bottom: 6, imageData: edgePx }] }, { generateThumbnail: false }));
    const sig = written.findIndex((_, i) => String.fromCharCode(...written.subarray(i, i + 8)) === '8BIMnorm');
    written.set([88, 88, 88, 88], sig);
    files.push(['a file written by PhotoPane', written]);
    for (const [what, bytes] of files) {
      const { doc, notice } = readPsdDoc(buf(bytes), 'x');
      expect(notice, what).toEqual({ kind: 'flat' });
      const [r, g, b, a] = pixelOf(doc.layers[0].content.canvas, 2, 2);
      expect([Math.max(r, g, b) <= 3, a], what).toEqual([true, 128]);
    }
    // (a file that does not say so: its colours as they are)
    const plain = readPsdDoc(buf(rgb({ ...edge, layers: [layer('A', [0, 0, 0], { signature: 'XXXX' })] })), 'x').doc;
    expect(pixelOf(plain.layers[0].content.canvas, 2, 2)).toEqual([128, 128, 128, 128]);
  });

  it('a broken layer record in a file saved without its merged image: the reason is said', () => {
    const bytes = rgb({ composite: [255, 255, 255], resources: [versionInfo(false)], layers: [layer('A', [200, 30, 30], { signature: 'XXXX' })] });
    expect(reason(() => readPsdDoc(buf(bytes), 'x'))).toEqual(['noMerged', '']);
  });

  it('a file of 16 bits whose layers cannot be read: the merged image opens as one layer, noted and said', () => {
    // (its layers in the block Lr16: one layer, its record broken)
    const lr16: [string, number[]] = ['Lr16', [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, ...[...'XXXXnorm'].map(c => c.charCodeAt(0))]];
    const bytes = (o: Partial<RawPsd> = {}) => rawPsd({ width: 8, height: 6, mode: 3, bits: 16, composite: [10 * 257, 20 * 257, 30 * 257], info: [lr16], ...o });
    const { doc, notice } = readPsdDoc(buf(bytes()), 'x');
    expect(names(doc)).toEqual(['Background']);
    expect(pixelOf(doc.layers[0].content.canvas, 2, 2)).toEqual([10, 20, 30, 255]);
    expect(doc.psdLosses).toEqual(['flat', 'bits16']);
    expect(notice).toEqual({ kind: 'flat' });
    // saved without its merged image (a blank one kept): nothing to open, and it is said why
    expect(reason(() => readPsdDoc(buf(bytes({ composite: [65535, 65535, 65535], resources: [versionInfo(false)] })), 'x'))).toEqual(['noMerged', '']);
  });

  it('a file of 16 bits whose layers cannot be read, its merged image\'s transparency said by its name alone: the merged image keeps it', () => {
    // (Photoshop names the merged image's transparency "Transparency" in a file of 16 bits that keeps its layers in the
    // block Lr16 and says it no other way; the colours are not mixed with white then. A layer whose pixels cannot be
    // decoded, and one whose record is broken)
    const file = (l: Partial<RawLayer>, version: 1 | 2 = 1) => rawPsd({
      width: 8, height: 6, mode: 3, bits: 16, version, composite: [10 * 257, 20 * 257, 30 * 257, 30000], resources: [alphaNames('Transparency')],
      layersIn: 'Lr16', layers: [{ name: 'A', left: 1, top: 1, width: 4, height: 2, channels: [[-1, 30000], [0, 2570], [1, 5140], [2, 7710]], ...l }],
    });
    // (the file whole: the merged image as the reader takes it)
    const whole = new Uint16Array(readPsd(file({}), { skipThumbnail: true, useImageData: true }).imageData!.data.buffer);
    expect([...whole.subarray(0, 4)]).toEqual([2570, 5140, 7710, 30000]);
    const cases = [['pixels that cannot be decoded', { damaged: true }, 1], ['a broken layer record', { signature: 'XXXX' }, 1], ['a large document (PSB)', { damaged: true }, 2]] as const;
    for (const [what, l, version] of cases) {
      const { doc, notice } = readPsdDoc(buf(file(l, version)), 'x');
      expect(notice, what).toEqual({ kind: 'flat' });
      expect(doc.psdLosses, what).toEqual(['flat', 'bits16']);
      expect(pixelOf(doc.layers[0].content.canvas, 2, 2), what).toEqual([10, 20, 30, 117]);
    }
  });

  it.each<[string, Error, string]>([
    ['an allocation the browser refuses', new RangeError('Array buffer allocation failed'), 'memory'],
    ['an allocation WebKit refuses', new RangeError('Out of memory'), 'memory'],
    ['the limit of the reader',new Error('Exceeded memory limit'), 'memory'],
    ['damaged data read past its end', new RangeError('Offset is outside the bounds of the DataView'), 'damaged'],
  ])('layers that cannot be read, and the merged image not either for %s: the reason', (_, error, why) => {
    reader.merged = error;
    const bytes = rgb({ layers: [layer('A', [200, 30, 30], { signature: 'XXXX' })] });
    expect(reason(() => readPsdDoc(buf(bytes), 'x'))).toEqual([why, '']);
  });

  it('a layer whose pixels cannot be decoded opens empty, named in what is said', () => {
    const { doc, notice } = readPsdDoc(buf(rgb({ layers: [layer('A', [200, 30, 30]), layer('Bad', [30, 200, 30], { damaged: true })] })), 'x');
    expect(names(doc)).toEqual(['A', 'Bad']);
    expect(doc.psdLosses).toEqual(['pixels']);
    expect(notice).toEqual({ kind: 'pixels', layers: ['Bad'] });
    expect(pixelOf(doc.layers[0].content.canvas, 0, 0)).toEqual([200, 30, 30, 255]);
  });

  it('no layer\'s pixels can be decoded: the merged image opens as one layer, noted and said', () => {
    const bytes = rgb({ layers: [layer('A', [200, 30, 30], { damaged: true }), layer('B', [30, 200, 30], { damaged: true })] });
    const { doc, notice } = readPsdDoc(buf(bytes), 'x');
    expect(names(doc)).toEqual(['Background']);
    expect([doc.width, doc.height]).toEqual([8, 6]);
    expect(pixelOf(doc.layers[0].content.canvas, 2, 2)).toEqual([10, 20, 30, 255]);
    expect(doc.psdLosses).toEqual(['flat']);
    expect(notice).toEqual({ kind: 'flat' });
    // (a layer with no area has no pixels to decode: it does not count)
    const empty: RawLayer = { name: 'Empty', left: 0, top: 0, width: 0, height: 0, channels: [] };
    const alone = readPsdDoc(buf(rgb({ layers: [empty, layer('A', [200, 30, 30], { damaged: true })] })), 'x');
    expect([names(alone.doc), alone.notice]).toEqual([['Background'], { kind: 'flat' }]);
  });

  it('no layer\'s pixels can be decoded in a file saved without its merged image: the layers open empty, named', () => {
    const bytes = rgb({ composite: [255, 255, 255], resources: [versionInfo(false)], layers: [layer('A', [200, 30, 30], { damaged: true }), layer('B', [30, 200, 30], { damaged: true })] });
    const { doc, notice } = readPsdDoc(buf(bytes), 'x');
    expect(names(doc)).toEqual(['A', 'B']);
    expect(doc.psdLosses).toEqual(['pixels']);
    expect(notice).toEqual({ kind: 'pixels', layers: ['A', 'B'] });
  });

  it('a layer mask that cannot be decoded is left of its usual colour, the layer named in what is said', () => {
    const mask = { left: 0, top: 0, width: 6, height: 4, value: 0 };
    const ok = psdToDoc(buf(rgb({ layers: [layer('M', [200, 30, 30], { mask })] })), 'x');
    expect(ok.psdLosses).toEqual([]);
    expect(pixelOf(ok.layers[0].mask!.canvas, 2, 2)[3]).toBe(0);
    const { doc, notice } = readPsdDoc(buf(rgb({ layers: [layer('A', [30, 200, 30]), layer('M', [200, 30, 30], { mask: { ...mask, damaged: true } })] })), 'x');
    expect(names(doc)).toEqual(['A', 'M']);
    expect(pixelOf(doc.layers[1].content.canvas, 0, 0)).toEqual([200, 30, 30, 255]);
    expect(doc.layers[1].mask).toBeTruthy();
    expect(doc.psdLosses).toEqual(['pixels']);
    expect(notice).toEqual({ kind: 'pixels', layers: ['M'] });
  });

  it('a layer PhotoPane fails on while reading it is kept as its pixels, the others as they are', () => {
    const px = (w: number, h: number, c: [number, number, number, number]) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).map((_, i) => c[i % 4]) }) as ImageData;
    const bytes = new Uint8Array(writePsd({
      width: 20, height: 10, imageData: px(20, 10, [0, 0, 0, 255]),
      children: [
        { name: 'Plain', left: 0, top: 0, right: 6, bottom: 4, imageData: px(6, 4, [200, 30, 30, 255]) },
        { name: 'Words', left: 8, top: 2, right: 14, bottom: 6, imageData: px(6, 4, [30, 30, 200, 255]), text: { text: 'Hi', transform: [1, 0, 0, 1, 8, 6], style: { font: { name: 'ArialMT' }, fontSize: 4 } } },
      ],
    }, { generateThumbnail: false }));
    expect(psdToDoc(buf(bytes), 'x').layers.map(l => l.kind)).toEqual(['raster', 'text']);
    text.fail = true;
    const d = psdToDoc(buf(bytes), 'x');
    expect(names(d)).toEqual(['Plain', 'Words']);
    expect(d.layers.map(l => l.kind)).toEqual(['raster', 'raster']);
    expect([d.layers[1].x, d.layers[1].y]).toEqual([8, 2]);
    expect(pixelOf(d.layers[1].content.canvas, 1, 1)).toEqual([30, 30, 200, 255]);
    expect(d.psdLosses).toEqual(['unread']);
  });
});

describe('files that cannot be opened: the reason', () => {
  it.each<[string, number, string]>([['Lab', 9, 'lab'], ['Multichannel', 7, 'multichannel'], ['Duotone', 8, 'duotone']])('%s mode', (_, mode, name) => {
    const bytes = rawPsd({ width: 8, height: 6, mode, composite: mode === 8 ? [100] : [100, 128, 128] });
    expect(reason(() => readPsdDoc(buf(bytes), 'x'))).toEqual(['mode', name]);
  });

  it('not a PSD, or nothing in it', () => {
    expect(reason(() => readPsdDoc(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new Array(40).fill(0)]).buffer, 'x'))).toEqual(['notPsd', '']);
    expect(reason(() => readPsdDoc(new ArrayBuffer(0), 'x'))).toEqual(['notPsd', '']);
  });

  it('a file cut short in its layers is damaged', () => {
    const bytes = rgb({ layers: [layer('A', [200, 30, 30])] });
    expect(reason(() => readPsdDoc(buf(bytes.slice(0, 120)), 'x'))).toEqual(['damaged', '']);
  });
});

describe('files that opened before open as before', () => {
  it('a saved selection named "Transparency" is noted as lost; the merged image\'s transparency named so is not', () => {
    // (an opaque layered file, its merged image with one extra channel named "Transparency" and nothing saying it is
    // the image's transparency: the reader takes it for a saved selection, which PhotoPane does not keep)
    const losses = (o: Partial<RawPsd>) => psdToDoc(buf(rgb({ layers: [layer('A', [200, 30, 30])], ...o })), 'x').psdLosses;
    expect(losses({ composite: [10, 20, 30, 0], resources: [alphaNames('Transparency')] })).toEqual(['alpha']);
    expect(losses({ composite: [10, 20, 30, 255, 0], resources: [alphaNames('Transparency', 'Alpha 1')] })).toEqual(['alpha']);
    // the merged image's transparency: said by a negative count of layers or by a block, or named so in a file of 16
    // bits keeping its layers in the block Lr16
    expect(losses({ composite: [10, 20, 30, 255], resources: [alphaNames('Transparency')], mergedAlpha: true })).toEqual([]);
    expect(losses({ composite: [10, 20, 30, 255], resources: [alphaNames('Transparency')], info: [['Mtrn', []]] })).toEqual([]);
    expect(losses({ bits: 16, composite: [2570, 5140, 7710, 65535], resources: [alphaNames('Transparency')], layersIn: 'Lr16', layers: [layer('A', [50000, 0, 0])] })).toEqual(['bits16']);
    // and a saved selection besides it
    expect(losses({ composite: [10, 20, 30, 255, 0], resources: [alphaNames('Transparency', 'Alpha 1')], mergedAlpha: true })).toEqual(['alpha']);
    // (a saved selection of another name, as before)
    expect(losses({ composite: [10, 20, 30, 0], resources: [alphaNames('Alpha 1')] })).toEqual(['alpha']);
  });

  it.each<[string, Partial<RawPsd>, string[]]>([
    ['CMYK with a layer', { mode: 4, composite: [0, 255, 255, 0], layers: [{ name: 'C', left: 1, top: 1, width: 4, height: 2, channels: [[-1, 255], [0, 0], [1, 255], [2, 255], [3, 255]] }] }, ['cmyk']],
    ['16 bits', { bits: 16, composite: [1000, 2000, 3000], layers: [{ name: 'X', left: 1, top: 1, width: 4, height: 2, channels: [[-1, 65535], [0, 60000], [1, 0], [2, 0]] }] }, ['bits16']],
    ['a large document (PSB)', { version: 2, layers: [layer('A', [200, 30, 30])] }, []],
  ])('%s', (_, o, losses) => {
    const d = psdToDoc(buf(rgb(o)), 'x');
    expect(d.layers).toHaveLength(1);
    expect(d.psdLosses).toEqual(losses);
  });

  it('a PSD written by ag-psd with an adjustment layer', () => {
    const { doc, notice } = readPsdDoc(buf(psdFile({ adjustment: true })), 'x');
    expect(names(doc)).toEqual(['Background', 'Blue', 'Brightness']);
    expect(doc.psdLosses).toEqual(['adjustment']);
    expect(notice).toBeNull();
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('a merged image compressed with ZIP', () => {
  it.each<[string, 2 | 3, 8 | 16]>([
    ['ZIP', 2, 8], ['ZIP with prediction', 3, 8], ['ZIP, 16 bits', 2, 16], ['ZIP with prediction, 16 bits', 3, 16],
  ])('a file without layers whose merged image is compressed with %s', (_, compression, bits) => {
    // (as psd-tools writes it; a valid file, not a damaged one)
    const v = (c: number) => (bits === 16 ? c * 257 : c);
    const bytes = (o: Partial<RawPsd> = {}) => rgb({ bits, composite: [v(10), v(20), v(30)], compression, ...o });
    const { doc, notice } = readPsdDoc(buf(bytes()), 'x');
    expect(names(doc)).toEqual(['Background']);
    expect([doc.width, doc.height]).toEqual([8, 6]);
    for (const [x, y] of [[0, 0], [5, 3], [7, 5]]) expect(pixelOf(doc.layers[0].content.canvas, x, y)).toEqual([10, 20, 30, 255]);
    expect(doc.psdLosses).toEqual(bits === 16 ? ['bits16'] : []);
    expect(notice).toBeNull();
    // its layers that cannot be read: the merged image opened in their place
    const flat = readPsdDoc(buf(bytes({ layers: [layer('A', [200, 30, 30], { signature: 'XXXX' })] })), 'x');
    expect(flat.notice).toEqual({ kind: 'flat' });
    expect(pixelOf(flat.doc.layers[0].content.canvas, 5, 3)).toEqual([10, 20, 30, 255]);
    // placed into another picture
    expect(pixelOf(psdComposite(buf(bytes({ resources: [versionInfo(true)] }))), 5, 3)).toEqual([10, 20, 30, 255]);
  });
});
