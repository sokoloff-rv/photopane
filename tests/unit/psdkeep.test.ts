// @vitest-environment happy-dom
/**
 * What a PSD keeps through PhotoPane, written and read back through the real bytes: guides (with the file's grid),
 * the picture's EXIF, and the gradient of a glow, which PhotoPane shows in one colour. The files are synthetic:
 * written by ag-psd or byte by byte (tests/helpers/psd.ts), the EXIF built by hand (tests/helpers/exif.ts).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { psdFile, psdEffects, psdOlderEffects, psdGlow, psdGuides, psdResource, guidesResource, readGuidesResource, rawPsd, GLOW_GRADIENT, GLOW_NOISE } from '../helpers/psd';
import { exifSegment, readExifSegment, jpegOf, jfifSegment, findExif, stripThumbTiff, overlappingIfdsTiff, STRIP_CAMERA } from '../helpers/exif';
import { psdToDoc, docToPsd } from '../../src/io/psd';
import { extractExif, insertExif, exifFromTiff, exifToTiff } from '../../src/io/exif';
import { readExif } from '../../src/io/exifread';
import { cloneDoc, DEFAULT_GUIDE_COLOR } from '../../src/core/document';
import { duplicateLayers } from '../../src/core/ops';
import { scaledEffects } from '../../src/core/effects';
import { writePsd } from 'ag-psd';
import { defaultEffect, keptGradient } from '../../src/core/layer';

// (the file's thumbnail is a scaled drawing the canvas of these tests does not make: written without it)
vi.mock('ag-psd/dist/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('ag-psd')>();
  return { ...real, writePsd: (psd: any, o: any) => real.writePsd(psd, { ...o, generateThumbnail: false }) };
});
vi.mock('../../src/core/text', async importOriginal => ({ ...await importOriginal<typeof import('../../src/core/text')>(), fontAvailable: () => true }));

beforeAll(() => installFakeCanvas());

const buf = (b: Uint8Array) => b.slice().buffer as ArrayBuffer;
const open = (b: Uint8Array) => psdToDoc(buf(b), 'x');
const save = (d: Parameters<typeof docToPsd>[0]) => new Uint8Array(docToPsd(d));
const GUIDES = 1032, EXIF = 1058, GUIDE_IDS = 1097;

describe('guides in a PSD', () => {
  it('are written in 1/32 of a pixel, down and across, and read back where they were', () => {
    const d = open(psdFile());
    expect(d.guides).toEqual({ h: [], v: [] });
    // (a guide on a half pixel, guides outside the picture on both sides)
    d.guides = { v: [10, 25.5, -4], h: [7, 1000] };
    const bytes = save(d);
    expect(readGuidesResource(psdResource(bytes, GUIDES)!)).toEqual({
      version: 1, grid: [576, 576],
      guides: [{ at: 320, horizontal: false }, { at: 816, horizontal: false }, { at: -128, horizontal: false }, { at: 224, horizontal: true }, { at: 32000, horizontal: true }],
    });
    expect(open(bytes).guides).toEqual({ v: [10, 25.5, -4], h: [7, 1000] });
  });

  it('a place between the file\'s steps is written to the nearest 1/32 of a pixel', () => {
    const d = open(psdFile());
    d.guides = { v: [100 / 3], h: [] };
    const back = open(save(d)).guides.v[0];
    expect(back).toBe(Math.round(100 / 3 * 32) / 32);
    expect(Math.abs(back - 100 / 3)).toBeLessThan(1 / 64 + 1e-9);
  });

  it('a document with no guides that did not come from a PSD writes no guides resource; what is not a number is left out', () => {
    const d = open(psdFile());
    expect(d.psdGuides).toBeNull();
    expect(psdResource(save(d), GUIDES)).toBeNull();
    d.guides = { v: [NaN, 12], h: [Infinity] };
    expect(psdGuides(save(d))!.guides!.map(g => [g.direction, g.location])).toEqual([['vertical', 12]]);
  });

  it('are read from a file that has only the plain resource, as older programs write it, with its grid kept on saving', () => {
    // (the grid every 10 and 20 pixels; guides at 12.5 across the picture's width and at 6 down, one above the picture)
    const file = rawPsd({
      width: 40, height: 30, mode: 3, composite: [10, 20, 30],
      layers: [{ name: 'A', left: 0, top: 0, width: 40, height: 30, channels: [[-1, 255], [0, 200], [1, 30], [2, 30]] }],
      resources: [guidesResource([320, 640], [{ at: 400, horizontal: false }, { at: 192, horizontal: true }, { at: -64, horizontal: true }])],
    });
    const d = open(file);
    expect(d.guides).toEqual({ v: [12.5], h: [6, -2] });
    // one guide moved, one removed, one added: the file gets the document's guides as they are now, and its grid
    d.guides = { v: [12.5, 30], h: [8] };
    expect(readGuidesResource(psdResource(save(d), GUIDES)!)).toEqual({
      version: 1, grid: [320, 640],
      guides: [{ at: 400, horizontal: false }, { at: 960, horizontal: false }, { at: 256, horizontal: true }],
    });
    // every guide removed: none in the file, the grid still there
    d.guides = { v: [], h: [] };
    expect(readGuidesResource(psdResource(save(d), GUIDES)!)).toEqual({ version: 1, grid: [320, 640], guides: [] });
  });

  it('a guide still where the file has it keeps its colour and id; a moved or new one gets the usual colour and a new id', () => {
    const red = { r: 255, g: 0, b: 0 }, green = { r: 0, g: 200, b: 0 };
    const ids = ['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002'];
    const file = psdFile({
      guides: {
        grid: { horizontal: 320, vertical: 320 },
        guides: [{ location: 10, direction: 'vertical', color: red, id: ids[0] }, { location: 5, direction: 'horizontal', color: green, id: ids[1] }],
      },
    });
    expect(psdResource(file, GUIDE_IDS)).not.toBeNull();
    const d = open(file);
    expect(d.guides).toEqual({ v: [10], h: [5] });
    expect(psdGuides(save(d))).toEqual(psdGuides(file));
    // (a green guide at 5 down replaced with an ordinary one at 6)
    d.guides = { v: [10, 20], h: [6] };
    d.guideColors.v[0] = red;
    const bytes = save(d);
    expect(psdResource(bytes, GUIDE_IDS)).not.toBeNull();
    const now = psdGuides(bytes)!;
    expect(now.grid).toEqual({ horizontal: 320, vertical: 320 });
    const cyan = { r: 74, g: 255, b: 255 };
    expect(now.guides!.map(({ id: _, ...g }) => g)).toEqual([
      { location: 10, direction: 'vertical', color: red },
      { location: 20, direction: 'vertical', color: cyan },
      { location: 6, direction: 'horizontal', color: cyan },
    ]);
    const got = now.guides!.map(g => g.id!);
    expect(got[0]).toBe(ids[0]);
    for (const id of got.slice(1)) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(new Set([...got, ids[1]]).size).toBe(4);
  });

  it('an ordinary guide put where the file has a coloured one is a new guide, of the usual colour; where the file has an ordinary one, that one', () => {
    const red = { r: 255, g: 0, b: 0 }, cyan = { r: 74, g: 255, b: 255 };
    const ids = ['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002'];
    const d = open(psdFile({ guides: { guides: [{ location: 60, direction: 'vertical', color: red, id: ids[0] }, { location: 80, direction: 'vertical', id: ids[1] }] } }));
    d.guides = { h: [], v: [] };
    d.addGuide('v', 60); d.addGuide('v', 80);
    const [a, b] = psdGuides(save(d))!.guides!;
    expect(a).toMatchObject({ location: 60, color: cyan });
    expect(a.id).not.toBe(ids[0]);
    expect(b).toEqual({ location: 80, direction: 'vertical', color: cyan, id: ids[1] });
    // (and so at the next save)
    expect(psdGuides(save(d))!.guides).toEqual([a, b]);
    expect(open(save(d)).guideColor('v', 0)).toEqual(DEFAULT_GUIDE_COLOR);
  });

  it('a new guide keeps the id it was given at the next save; moved, it gets another', () => {
    const file = psdFile({ guides: { guides: [{ location: 10, direction: 'vertical', id: 'aaaaaaaa-0000-0000-0000-000000000001' }] } });
    const d = open(file);
    const copy = cloneDoc(d, 'copy');
    const before = copy.psdGuides;
    d.guides = { v: [10, 20], h: [7] };
    const ids = () => psdGuides(save(d))!.guides!.map(g => [g.direction, g.location, g.id]);
    const first = ids();
    expect(first[0][2]).toBe('aaaaaaaa-0000-0000-0000-000000000001');
    expect(new Set(first.map(g => g[2])).size).toBe(3);
    // (Ctrl+S twice: the same file)
    expect(ids()).toEqual(first);
    expect(ids()).toEqual(first);
    // the guide moved from 20 to 25 gets a new id; the others keep theirs
    d.guides = { v: [10, 25], h: [7] };
    const moved = ids();
    expect([moved[0], moved[2]]).toEqual([first[0], first[2]]);
    expect(moved[1][2]).not.toBe(first[1][2]);
    expect(ids()).toEqual(moved);
    // (a copy of the document made before has the guides of the file it came from, as they were)
    expect(copy.psdGuides).toBe(before);
    expect(before!.guides.map(g => g.id)).toEqual(['aaaaaaaa-0000-0000-0000-000000000001']);
  });

  it('a guide added to a file whose guides have upper-case ids gets one written the same way; a file without ids gets none', () => {
    const upper = psdFile({ guides: { guides: [{ location: 10, direction: 'vertical', id: 'ABCDEF01-0000-0000-0000-000000000001' }] } });
    const d = open(upper);
    d.guides = { v: [10, 15], h: [] };
    const ids = psdGuides(save(d))!.guides!.map(g => g.id);
    expect(ids[0]).toBe('ABCDEF01-0000-0000-0000-000000000001');
    expect(ids[1]).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
    const plain = open(psdFile({ guides: { guides: [{ location: 10, direction: 'vertical' }] } }));
    plain.guides = { v: [10, 15], h: [] };
    const bytes = save(plain);
    expect(psdResource(bytes, GUIDE_IDS)).toBeNull();
    expect(psdGuides(bytes)!.guides!.map(g => g.id)).toEqual([undefined, undefined]);
  });

  it('guides at the same place keep their own colours and ids, in the file\'s order', () => {
    const red = { r: 255, g: 0, b: 0 }, green = { r: 0, g: 200, b: 0 }, blue = { r: 0, g: 0, b: 255 };
    const id = (n: number) => `aaaaaaaa-0000-0000-0000-00000000000${n}`;
    const d = open(psdFile({
      guides: {
        guides: [
          { location: 10, direction: 'vertical', color: red, id: id(1) }, { location: 10, direction: 'horizontal', color: blue, id: id(2) },
          { location: 10, direction: 'vertical', color: green, id: id(3) },
        ],
      },
    }));
    expect(d.guides).toEqual({ v: [10, 10], h: [10] });
    const of = () => psdGuides(save(d))!.guides!.map(g => [g.direction, g.location, g.color, g.id]);
    expect(of()).toEqual([['vertical', 10, red, id(1)], ['vertical', 10, green, id(3)], ['horizontal', 10, blue, id(2)]]);
    // one of the two removed: the first one stays as it was
    d.removeGuide('v', 1);
    expect(of()).toEqual([['vertical', 10, red, id(1)], ['horizontal', 10, blue, id(2)]]);
  });

  it('tens of thousands of guides are matched with the file\'s at once (Ctrl+S kept the editor waiting for seconds)', () => {
    // (the document's guides in the order opposite to the file's, alternately down and across: each one looked for
    // through what was left of the file's guides, 6.7 s for 120 000)
    const n = 60_000;
    const id = (i: number) => `aaaaaaaa-0000-0000-0000-${String(i).padStart(12, '0')}`;
    const file = Array.from({ length: n }, (_, i) => ({
      location: Math.floor(i / 2), direction: (i % 2 ? 'horizontal' : 'vertical') as 'horizontal' | 'vertical', color: { r: i % 256, g: 0, b: 0 }, id: id(i),
    }));
    const d = open(psdFile());
    d.psdGuides = { guides: file };
    const back = (dir: string) => file.filter(g => g.direction === dir).reverse();
    d.guides = { v: back('vertical').map(g => g.location), h: back('horizontal').map(g => g.location) };
    d.guideColors = { v: back('vertical').map(g => g.color), h: back('horizontal').map(g => g.color) };
    const t0 = performance.now();
    const out = psdGuides(save(d))!.guides!;
    const ms = performance.now() - t0;
    expect(out).toHaveLength(n);
    // each guide with its own colour and id: the vertical ones first, then the horizontal, as the document has them
    const want = [...back('vertical'), ...back('horizontal')];
    expect(out.every((g, i) => g.id === want[i].id && g.color!.r === want[i].color.r && g.location === want[i].location && g.direction === want[i].direction)).toBe(true);
    expect(ms, `${ms.toFixed(0)} ms`).toBeLessThan(3000);
  });

  it('go with a copy of the document (Compare), the file\'s grid too', () => {
    const d = open(psdFile({ guides: { grid: { horizontal: 320, vertical: 320 }, guides: [{ location: 10, direction: 'vertical' }] } }));
    const copy = cloneDoc(d, 'copy');
    expect(copy.guides).toEqual({ v: [10], h: [] });
    expect(psdGuides(save(copy))!.grid).toEqual({ horizontal: 320, vertical: 320 });
  });

  it('a guide created with a custom colour saves that colour to PSD and opens back with it', () => {
    const d = open(psdFile());
    const coral = { r: 255, g: 80, b: 40 };
    d.addGuide('v', 15, coral);
    d.addGuide('h', 25);
    const bytes = save(d);
    const reopened = open(bytes);
    expect(reopened.guides).toEqual({ v: [15], h: [25] });
    expect(reopened.guideColor('v', 0)).toEqual(coral);
    // dragging a coloured guide keeps its colour on save
    reopened.guides.v[0] = 30;
    const moved = open(save(reopened));
    expect(moved.guides.v).toEqual([30]);
    expect(moved.guideColor('v', 0)).toEqual(coral);
  });

  it('a guide with no colour of its own has none after it is opened again either, however many times; the file keeps the usual one', () => {
    const cyan = { r: 74, g: 255, b: 255 };
    const d = open(psdFile());
    d.addGuide('v', 15); d.addGuide('h', 25);
    let bytes = save(d);
    for (let i = 0; i < 2; i++) {
      expect(psdGuides(bytes)!.guides!.map(g => g.color)).toEqual([cyan, cyan]);
      const again = open(bytes);
      expect(again.guideColors).toEqual({ v: [undefined], h: [undefined] });
      expect(again.guideColor('v', 0)).toEqual(DEFAULT_GUIDE_COLOR);
      bytes = save(again);
    }
  });

  it('a file from another program: a guide of the usual colour is an ordinary one, and is written back as it came; one a shade off keeps its own', () => {
    const cyan = { r: 74, g: 255, b: 255 }, near = { r: 74, g: 255, b: 254 };
    const ids = ['aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000002'];
    const file = psdFile({ guides: { guides: [{ location: 10, direction: 'vertical', color: cyan, id: ids[0] }, { location: 20, direction: 'vertical', color: near, id: ids[1] }] } });
    const d = open(file);
    expect([d.guideColor('v', 0), d.guideColor('v', 1)]).toEqual([DEFAULT_GUIDE_COLOR, near]);
    expect(psdGuides(save(d))).toEqual(psdGuides(file));
  });
});

describe('EXIF in a PSD', () => {
  const tiffOf = (seg: Uint8Array) => seg.slice(10);

  it.each([false, true])('a PSD\'s EXIF is kept with the picture, read by the Metadata window\'s reader, and written back byte for byte (big-endian: %s)', bigEndian => {
    const tiff = tiffOf(exifSegment({ orientation: 1, thumbnail: null, bigEndian, make: 'Synthetic Cam', date: '2021:05:06 07:08:09' }));
    const d = open(psdFile({ exif: tiff }));
    expect(d.exif).not.toBeNull();
    // the segment a JPEG would carry: its marker, its own length, "Exif\0\0", the file's bytes
    expect([...d.exif!.subarray(0, 10)]).toEqual([0xff, 0xe1, (tiff.length + 8) >> 8, (tiff.length + 8) & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]);
    expect(readExif(d.exif)).toMatchObject({ make: 'Synthetic Cam', date: '2021:05:06 07:08:09' });
    expect(psdResource(save(d), EXIF)).toEqual(tiff);
  });

  it('a photo opened from a JPEG and saved as PSD carries its EXIF, which comes back from the PSD and goes into a JPEG again', async () => {
    const jpeg = jpegOf(jfifSegment(72), exifSegment({ orientation: 6, make: 'Synthetic Cam' }));
    const d = open(psdFile());
    expect(d.exif).toBeNull();
    d.exif = extractExif(buf(jpeg));   // (as opening the JPEG keeps it: turned upright, the thumbnail dropped)
    const psd = save(d);
    expect(psdResource(psd, EXIF)).toEqual(d.exif!.slice(10));
    const back = open(psd);
    expect(back.exif).toEqual(d.exif);
    expect(readExifSegment(back.exif!)).toMatchObject({ make: 'Synthetic Cam', orientation: 1, date: '2020:01:02 03:04:05' });
    const out = new Uint8Array(await (await insertExif(new Blob([jpegOf(jfifSegment(72)) as BlobPart]), back.exif!)).arrayBuffer());
    expect(findExif(out)).toEqual(d.exif);
  });

  it('an orientation a PSD\'s EXIF states is not applied to its pixels and is set to normal; an embedded thumbnail is dropped', () => {
    const thumb = new Uint8Array(200).fill(0xab);
    const file = psdFile({ exif: tiffOf(exifSegment({ orientation: 6, thumbnail: thumb })) });
    const d = open(file);
    expect([d.width, d.height]).toEqual([40, 30]);
    expect(pixelOf(d.layers[1].canvas, 0, 0)).toEqual([30, 60, 200, 255]);
    expect([d.layers[1].x, d.layers[1].y, d.layers[1].canvas.width, d.layers[1].canvas.height]).toEqual([5, 5, 20, 15]);
    const r = readExifSegment(d.exif!);
    expect(r).toMatchObject({ orientation: 1, nextIfd: 0, make: 'PhotoPane Test Camera' });
    expect((d.exif![2] << 8) | d.exif![3]).toBe(d.exif!.length - 2);
    const written = psdResource(save(d), EXIF)!;
    expect(written.length).toBe(d.exif!.length - 10);
    expect(written.includes(0xab)).toBe(false);
  });

  it.each([false, true])('an uncompressed thumbnail in a PSD\'s EXIF is dropped with its strips, from the PSD and a JPEG (big-endian: %s)', async bigEndian => {
    const tiff = stripThumbTiff({ bigEndian, type: 4, strips: [48, 48, 24] });
    const strip = (b: Uint8Array) => b.some((v, i) => v === 0xcd && b[i + 1] === 0xcd && b[i + 2] === 0xcd && b[i + 3] === 0xcd);
    expect(strip(tiff)).toBe(true);
    const d = open(psdFile({ exif: tiff }));
    expect(readExifSegment(d.exif!)).toMatchObject({ nextIfd: 0, make: STRIP_CAMERA });
    const written = psdResource(save(d), EXIF)!;
    expect(strip(written)).toBe(false);
    expect(written.length).toBeLessThan(tiff.length - 100);
    const jpeg = new Uint8Array(await (await insertExif(new Blob([jpegOf(jfifSegment(72)) as BlobPart], { type: 'image/jpeg' }), d.exif!)).arrayBuffer());
    expect(strip(findExif(jpeg)!)).toBe(false);
  });

  it('is always written into a PSD when the picture has it; a picture without it writes none', () => {
    const tiff = tiffOf(exifSegment({ orientation: 1, thumbnail: null }));
    const d = open(psdFile({ exif: tiff }));
    expect(d.psdLosses).toEqual([]);
    expect(psdResource(save(d), EXIF)).toEqual(tiff);
    expect(psdResource(save(open(psdFile())), EXIF)).toBeNull();
  });

  it('EXIF that cannot be kept with the picture (too long for a JPEG segment, not a TIFF structure, or its directories crafted to be read over and over) is noted as lost by saving over the file', () => {
    const tiff = tiffOf(exifSegment({ orientation: 1, thumbnail: null }));
    // (65 527 bytes is the most a segment holds after its marker, length and "Exif\0\0")
    const most = new Uint8Array(65527), over = new Uint8Array(65528);
    most.set(tiff); over.set(tiff);
    const kept = open(psdFile({ exif: most }));
    expect(kept.exif).not.toBeNull();
    expect(kept.psdLosses).toEqual([]);
    expect(psdResource(save(kept), EXIF)).toEqual(most);
    const long = open(psdFile({ exif: over }));
    expect(long.exif).toBeNull();
    expect(long.psdLosses).toEqual(['exif']);
    expect(open(psdFile({ exif: new Uint8Array(40).fill(7) })).psdLosses).toEqual(['exif']);
    const crafted = open(psdFile({ exif: overlappingIfdsTiff(5456) }));
    expect(crafted.exif).toBeNull();
    expect(crafted.psdLosses).toEqual(['exif']);
    expect(open(psdFile()).psdLosses).toEqual([]);
  });

  it('what is not a TIFF structure is not taken for EXIF; one with the JPEG\'s "Exif" before it is; one too long for a JPEG segment is not kept', () => {
    const tiff = tiffOf(exifSegment({ orientation: 1, thumbnail: null }));
    expect(exifFromTiff(undefined)).toBeNull();
    expect(exifFromTiff(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))).toBeNull();
    expect(exifFromTiff(tiff.subarray(0, 6))).toBeNull();
    expect(open(psdFile({ exif: new Uint8Array(40).fill(7) })).exif).toBeNull();
    const prefixed = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
    expect(exifFromTiff(prefixed)).toEqual(exifFromTiff(tiff));
    expect(exifToTiff(exifFromTiff(tiff))).toEqual(tiff);
    expect(exifToTiff(null)).toBeNull();
    expect(exifToTiff(new Uint8Array(30))).toBeNull();
    const long = new Uint8Array(70000);
    long.set(tiff);
    expect(exifFromTiff(long)).toBeNull();
    // (the bytes it is made from are not changed)
    const src = tiffOf(exifSegment({ orientation: 6 })), before = src.slice();
    exifFromTiff(src);
    expect(src).toEqual(before);
  });
});

describe('a glow drawn with a gradient in a PSD', () => {
  it.each([[false, 'outerGlow'], [true, 'innerGlow']] as const)('is shown in the gradient\'s first colour, is no loss, and is written back as it came (inner: %s)', (inner, kind) => {
    const file = psdFile({ glow: 'gradient', inner });
    expect(psdGlow(file, inner)).toMatchObject({ gradient: GLOW_GRADIENT, interpolationMethod: 'classic' });
    const d = open(file);
    expect(d.psdLosses).toEqual([]);
    const glow = d.layers[1].effects[kind];
    expect(glow).toMatchObject({ enabled: true, color: { r: 255, g: 230, b: 40 }, size: 8 });
    expect(keptGradient(glow)).not.toBeNull();
    const back = psdGlow(save(d), inner)!;
    expect(back.gradient).toEqual(GLOW_GRADIENT);
    expect(back.interpolationMethod).toBe('classic');
    expect(back.color).toBeUndefined();
    // and once more, from the file PhotoPane wrote
    expect(psdGlow(save(open(save(d))), inner)!.gradient).toEqual(GLOW_GRADIENT);
  });

  it('a noise gradient is kept too, the glow shown in the usual glow colour', () => {
    const file = psdFile({ glow: 'noise' });
    const d = open(file);
    expect(d.psdLosses).toEqual([]);
    expect(d.layers[1].effects.outerGlow.color).toEqual({ r: 255, g: 255, b: 190 });
    const back = psdGlow(save(d))!;
    expect(back.gradient).toEqual(psdGlow(file)!.gradient);
    expect(back.gradient).toMatchObject(GLOW_NOISE);
    expect(back.color).toBeUndefined();
  });

  it('stays through the glow\'s other settings being changed', () => {
    const d = open(psdFile({ glow: 'gradient' }));
    Object.assign(d.layers[1].effects.outerGlow, { size: 20, opacity: 0.4, blend: 'normal', spread: 10, range: 80, technique: 'precise' });
    const back = psdGlow(save(d))!;
    expect(back.gradient).toEqual(GLOW_GRADIENT);
    expect(back).toMatchObject({ size: { value: 20 }, opacity: 0.4, blendMode: 'normal', technique: 'precise' });
  });

  it('goes with the style through History, a duplicated layer, a resized picture and a copy of the document', () => {
    const d = open(psdFile({ glow: 'gradient' }));
    d.history.push('open');
    const l = d.layers[1];
    l.effects.outerGlow.size = 12; d.history.push('size');
    d.history.undo();
    expect(d.layers[1].effects.outerGlow.size).toBe(8);
    expect(psdGlow(save(d))!.gradient).toEqual(GLOW_GRADIENT);
    d.history.redo();
    expect(psdGlow(save(d))!.gradient).toEqual(GLOW_GRADIENT);

    const [[, copy]] = duplicateLayers(d, [d.layers[1]], ' copy');
    expect(copy.effects.outerGlow.fileGradient).toEqual(d.layers[1].effects.outerGlow.fileGradient);
    expect(copy.effects.outerGlow.fileGradient).not.toBe(d.layers[1].effects.outerGlow.fileGradient);
    const saved = save(d);
    expect(psdGlow(saved)!.gradient).toEqual(GLOW_GRADIENT);
    expect(open(saved).layers[2].effects.outerGlow.fileGradient?.gradient).toEqual(GLOW_GRADIENT);

    d.layers[1].effects = scaledEffects(d.layers[1].effects, 2);
    expect(psdGlow(save(d))).toMatchObject({ gradient: GLOW_GRADIENT, size: { value: 24 } });
    expect(psdGlow(save(cloneDoc(d, 'copy')))!.gradient).toEqual(GLOW_GRADIENT);
  });

  it('a colour picked for the glow makes it a glow of that colour in the file; undoing the pick brings the gradient back', () => {
    const d = open(psdFile({ glow: 'gradient' }));
    d.history.push('open');
    const glow = d.layers[1].effects.outerGlow;
    // (as Layer Style does on a picked colour)
    glow.color = { r: 10, g: 200, b: 90 }; delete glow.fileGradient;
    d.history.push('colour');
    const back = psdGlow(save(d))!;
    expect(back.color).toEqual({ r: 10, g: 200, b: 90 });
    expect(back.gradient).toBeUndefined();
    expect(back.interpolationMethod).toBeUndefined();
    expect(open(save(d)).layers[1].effects.outerGlow).toMatchObject({ color: { r: 10, g: 200, b: 90 } });
    expect(open(save(d)).layers[1].effects.outerGlow.fileGradient).toBeUndefined();
    d.history.undo();
    expect(psdGlow(save(d))).toMatchObject({ gradient: GLOW_GRADIENT });
  });

  it('a colour set some other way, the gradient left with the glow, is written as that colour too', () => {
    const d = open(psdFile({ glow: 'gradient', inner: true }));
    const glow = d.layers[1].effects.innerGlow;
    glow.color = { r: 255, g: 230, b: 41 };
    expect(keptGradient(glow)).toBeNull();
    const back = psdGlow(save(d), true)!;
    expect(back.color).toEqual({ r: 255, g: 230, b: 41 });
    expect(back.gradient).toBeUndefined();
  });

  it('a glow of one colour, and one not in use, are read and written as before', () => {
    const solid = open(psdFile({ glow: 'solid' }));
    expect(solid.layers[1].effects.outerGlow.fileGradient).toBeUndefined();
    expect(psdGlow(save(solid))).toMatchObject({ color: { r: 255, g: 230, b: 40 } });
    expect(psdGlow(save(solid))!.gradient).toBeUndefined();
    const listed = open(psdFile({ glow: 'listed' }));
    expect(listed.psdLosses).toEqual([]);
    expect(listed.layers[1].effects.outerGlow.enabled).toBe(false);
    expect(psdGlow(save(listed))).toBeUndefined();
  });
});

describe('settings of a glow that are written as the usual ones', () => {
  const CONE = { name: 'Cone', curve: [{ x: 0, y: 0 }, { x: 128, y: 255 }, { x: 255, y: 0 }] };
  const settings = {
    contour: { contour: CONE }, jitter: { jitter: 0.8 }, noise: { noise: 0.3 }, 'anti-aliasing': { antialiased: true },
  } as const;
  const cases = Object.entries(settings).flatMap(([what, s]) => (['gradient', 'solid'] as const).flatMap(glow =>
    [false, true].map(inner => [what, glow, inner, s] as const)));

  it.each(cases)('%s of a glow in use (%s, inner: %s) is a loss: saving over the file asks first', (_, glow, inner, s) => {
    const file = psdFile({ glow, inner, glowSettings: s });
    // (the file has it, and PhotoPane writes the glow without it)
    expect(psdGlow(file, inner)).toMatchObject(s);
    expect(psdGlow(save(open(file)), inner)).toMatchObject({ jitter: 0, noise: 0, antialiased: false, contour: { name: 'Linear' } });
    expect(open(file).psdLosses).toEqual(['fx']);
  });

  it('a glow with the usual ones (a linear contour named so, no jitter, noise or anti-aliasing) is no loss', () => {
    const glowSettings = { contour: { name: 'Linear', curve: [{ x: 0, y: 0 }, { x: 255, y: 255 }] }, jitter: 0, noise: 0, antialiased: false };
    for (const glow of ['gradient', 'solid'] as const) for (const inner of [false, true]) {
      expect(open(psdFile({ glow, inner, glowSettings })).psdLosses).toEqual([]);
    }
  });

  it('a glow not in use, which is not written at all, is no loss whatever its settings', () => {
    const glowSettings = { contour: CONE, jitter: 0.8, noise: 0.3, antialiased: true };
    for (const inner of [false, true]) expect(open(psdFile({ glow: 'listed', inner, glowSettings })).psdLosses).toEqual([]);
  });
});

describe('contours written with layer effects', () => {
  const LINEAR = { name: 'Linear', curve: [{ x: 0, y: 0 }, { x: 255, y: 255 }] };

  it('writes a two-point linear contour for drop shadow, inner shadow, glows, satin and bevel', () => {
    const d = open(psdFile());
    const fx = d.layers[1].effects;
    fx.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, distance: 8, size: 12 }];
    fx.innerShadow = [{ ...defaultEffect('innerShadow'), enabled: true }];
    fx.outerGlow.enabled = true;
    fx.innerGlow.enabled = true;
    fx.satin.enabled = true;
    fx.bevel.enabled = true;

    const written = psdEffects(save(d))!;
    expect(written.dropShadow?.[0].contour).toEqual(LINEAR);
    expect(written.innerShadow?.[0].contour).toEqual(LINEAR);
    expect(written.outerGlow?.contour).toEqual(LINEAR);
    expect(written.innerGlow?.contour).toEqual(LINEAR);
    expect(written.satin?.contour).toEqual(LINEAR);
    expect(written.bevel).toMatchObject({ contour: LINEAR, antialiasGloss: false, useShape: false, useTexture: false });

    // multiple drop shadows (written in the multi-effect block) each keep the linear contour too
    fx.dropShadow.push({ ...defaultEffect('dropShadow'), enabled: true, distance: 20, size: 4 });
    const multi = psdEffects(save(d))!;
    expect(multi.dropShadow?.map(s => s.contour)).toEqual([LINEAR, LINEAR]);
  });

  it('keeps a valid non-linear satin contour and replaces an empty one with the linear contour', () => {
    const CONE = { name: 'Cone', curve: [{ x: 0, y: 0 }, { x: 128, y: 255 }, { x: 255, y: 0 }] };
    const withSatin = (contour: { name: string; curve: { x: number; y: number }[] }) => new Uint8Array(writePsd({
      width: 20, height: 20,
      children: [{
        name: 'S', left: 0, top: 0, right: 20, bottom: 20,
        imageData: { width: 20, height: 20, data: new Uint8ClampedArray(20 * 20 * 4).fill(255) },
        effects: {
          scale: 1,
          satin: {
            enabled: true, present: true, showInDialog: true, color: { r: 0, g: 0, b: 0 }, opacity: 0.5,
            angle: 19, distance: { value: 11, units: 'Pixels' }, size: { value: 14, units: 'Pixels' },
            invert: true, blendMode: 'multiply', antialiased: false, contour,
          },
        },
      }],
    }, { generateThumbnail: false }));

    expect(psdEffects(save(open(withSatin(CONE))), 'S')?.satin?.contour).toEqual(CONE);
    expect(psdEffects(save(open(withSatin({ name: '', curve: [] }))), 'S')?.satin?.contour).toEqual(LINEAR);
  });
});

describe('gradients written with layer effects', () => {
  it('a gradient overlay and a gradient stroke say where their middle is, one or several of them', () => {
    const d = open(psdFile()), fx = d.layers[1].effects;
    const over = () => ({ ...defaultEffect('gradientOverlay'), enabled: true }), stroke = () => ({ ...defaultEffect('stroke'), enabled: true, fill: 'gradient' as const });
    const centred = { offset: { x: 0, y: 0 }, dither: false };
    fx.gradientOverlay = [over()]; fx.stroke = [stroke()];
    let e = psdEffects(save(d))!;
    expect(e.gradientOverlay).toMatchObject([centred]);
    expect(e.stroke).toMatchObject([{ gradient: centred }]);
    // (several of a kind are written in a block of their own)
    fx.gradientOverlay.push(over()); fx.stroke.push(stroke());
    e = psdEffects(save(d))!;
    expect(e.gradientOverlay).toMatchObject([centred, centred]);
    expect(e.stroke).toMatchObject([{ gradient: centred }, { gradient: centred }]);
  });
});

describe('the older record of layer effects, written beside the full one', () => {
  const older = (set: (fx: ReturnType<typeof open>['layers'][number]['effects']) => void) => {
    const d = open(psdFile());
    set(d.layers[1].effects);
    const bytes = save(d);
    return { older: psdOlderEffects(bytes)[0], full: psdEffects(bytes)! };
  };

  // (a depth under a pixel or over 250 there made Photoshop say the layer could not be read)
  it('has the depth of a bevel in pixels, from 1 to 250, and the full record has it as it is set', () => {
    for (const [depth, size, want] of [[57, 5, 3], [100, 4, 4], [1, 5, 1], [57, 0, 1], [1000, 250, 250], [150, 100, 150]]) {
      const r = older(fx => Object.assign(fx.bevel, { enabled: true, depth, size }));
      expect(r.older, `${depth} % of ${size} px`).toEqual({ bevl: { size, depth: want } });
      expect(r.full.bevel).toMatchObject({ strength: depth / 100, size: { value: size } });
    }
  });

  it('has no size over 250 pixels, as a style enlarged with its picture may be; the full record keeps it', () => {
    const r = older(fx => {
      fx.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, size: 600 }];
      fx.innerShadow = [{ ...defaultEffect('innerShadow'), enabled: true, size: 251 }];
      Object.assign(fx.outerGlow, { enabled: true, size: 400 });
      Object.assign(fx.innerGlow, { enabled: true, size: 249 });
      Object.assign(fx.bevel, { enabled: true, size: 700, depth: 10 });
    });
    expect(r.older).toEqual({ dsdw: { size: 250 }, isdw: { size: 250 }, oglw: { size: 250 }, iglw: { size: 249 }, bevl: { size: 250, depth: 70 } });
    expect([r.full.dropShadow![0].size, r.full.innerShadow![0].size, r.full.outerGlow!.size, r.full.innerGlow!.size, r.full.bevel!.size].map(s => s!.value)).toEqual([600, 251, 400, 249, 700]);
  });
});
