import { describe, expect, it } from 'vitest';
import { crc32 } from 'node:zlib';
import { readPpi, withPpi, validPpi } from '../../src/io/resolution';
import { exifSegment, jfifSegment, jpegOf, findExif, readExifSegment } from '../helpers/exif';

const buf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

function chunk(type: string, data: number[] | Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function png(...chunks: Uint8Array[]): Uint8Array {
  const all = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]), ...chunks, chunk('IDAT', [1, 2, 3]), chunk('IEND', [])];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of all) { out.set(c, at); at += c.length; }
  return out;
}
function phys(perMetre: number, unit = 1): Uint8Array {
  const d = new Uint8Array(9), dv = new DataView(d.buffer);
  dv.setUint32(0, perMetre); dv.setUint32(4, perMetre); d[8] = unit;
  return chunk('pHYs', d);
}
/** The chunks of a PNG: type, data, and whether the checksum stored with it is right. */
function chunks(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out: { type: string; data: Uint8Array; crcOk: boolean }[] = [];
  for (let p = 8; p + 12 <= b.length;) {
    const len = dv.getUint32(p);
    out.push({ type: String.fromCharCode(...b.subarray(p + 4, p + 8)), data: b.subarray(p + 8, p + 8 + len), crcOk: dv.getUint32(p + 8 + len) === crc32(b.subarray(p + 4, p + 8 + len)) });
    p += 12 + len;
  }
  return out;
}
const written = async (bytes: Uint8Array, type: string, ppi: number) => new Uint8Array(await (await withPpi(new Blob([bytes as BlobPart], { type }), ppi)).arrayBuffer());

describe('reading the resolution a file states', () => {
  it('reads the JFIF density of a JPEG, per inch and per centimetre', () => {
    expect(readPpi(buf(jpegOf(jfifSegment(300))))).toBe(300);
    expect(readPpi(buf(jpegOf(jfifSegment(118, 2))))).toBe(299.72);
  });

  it('takes a JFIF density without a unit for none, and then asks EXIF', () => {
    expect(readPpi(buf(jpegOf(jfifSegment(1, 0))))).toBeNull();
    expect(readPpi(buf(jpegOf(jfifSegment(1, 0), exifSegment({ ppi: 240 }))))).toBe(240);
  });

  it('reads the EXIF resolution in either byte order', () => {
    expect(readPpi(buf(jpegOf(exifSegment({ ppi: 350 }))))).toBe(350);
    expect(readPpi(buf(jpegOf(exifSegment({ ppi: 350, bigEndian: true }))))).toBe(350);
  });

  it('prefers the JFIF density over EXIF', () => {
    expect(readPpi(buf(jpegOf(jfifSegment(96), exifSegment({ ppi: 240 }))))).toBe(96);
  });

  it('reads pHYs of a PNG as whole pixels per inch', () => {
    expect(readPpi(buf(png(phys(11811))))).toBe(300);
    expect(readPpi(buf(png(phys(2835))))).toBe(72);
    expect(readPpi(buf(png(phys(5000))))).toBe(127);
  });

  it('states none for a PNG without pHYs or with only an aspect ratio', () => {
    expect(readPpi(buf(png()))).toBeNull();
    expect(readPpi(buf(png(phys(1, 0))))).toBeNull();
  });

  it('knows no resolution in other files, nor in a cut-off one', () => {
    expect(readPpi(buf(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])))).toBeNull();
    expect(readPpi(new ArrayBuffer(0))).toBeNull();
    expect(readPpi(buf(jpegOf(jfifSegment(300)).subarray(0, 9)))).toBeNull();
  });

  it('accepts 1 to 30000 ppi only', () => {
    expect(validPpi(0)).toBeNull();
    expect(validPpi(0.5)).toBeNull();
    expect(validPpi(1)).toBe(1);
    expect(validPpi(30000)).toBe(30000);
    expect(validPpi(30001)).toBeNull();
    expect(validPpi(NaN)).toBeNull();
    expect(readPpi(buf(jpegOf(jfifSegment(0))))).toBeNull();
  });
});

describe('writing the resolution into an encoded file', () => {
  it('puts a pHYs chunk right after the header of a PNG, with a valid checksum', async () => {
    const out = await written(png(), 'image/png', 300);
    const cs = chunks(out);
    expect(cs.map(c => c.type)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND']);
    expect(cs.every(c => c.crcOk)).toBe(true);
    expect(readPpi(buf(out))).toBe(300);
  });

  it('replaces the pHYs a PNG already has', async () => {
    const out = await written(png(phys(2835)), 'image/png', 150);
    expect(chunks(out).filter(c => c.type === 'pHYs')).toHaveLength(1);
    expect(readPpi(buf(out))).toBe(150);
  });

  it('keeps a fractional resolution to two decimals through a PNG', async () => {
    expect(readPpi(buf(await written(png(), 'image/png', 72.5)))).toBeCloseTo(72.5, 1);
  });

  it('sets the JFIF density of a JPEG', async () => {
    const out = await written(jpegOf(jfifSegment(72)), 'image/jpeg', 300);
    expect(out.length).toBe(jpegOf(jfifSegment(72)).length);
    expect(readPpi(buf(out))).toBe(300);
  });

  it('adds a JFIF segment to a JPEG that has neither JFIF nor EXIF', async () => {
    const out = await written(jpegOf(), 'image/jpeg', 200);
    expect([...out.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(readPpi(buf(out))).toBe(200);
  });

  it('sets the EXIF resolution of a JPEG, both directions, in the segment\'s byte order', async () => {
    for (const bigEndian of [false, true]) {
      const out = await written(jpegOf(exifSegment({ ppi: 240, bigEndian })), 'image/jpeg', 300);
      expect(readPpi(buf(out))).toBe(300);
      const kept = readExifSegment(findExif(out)!);
      expect(kept.ppi).toBe(300);
      expect(kept.make).toBe('PhotoPane Test Camera');
    }
    const out = await written(jpegOf(exifSegment({ ppi: 240 })), 'image/jpeg', 72.5);
    expect(readPpi(buf(out))).toBe(72.5);
  });

  it('leaves other formats as they are', async () => {
    const webp = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' });
    expect(await withPpi(webp, 300)).toBe(webp);
  });
});
