import { describe, expect, it } from 'vitest';
import { extractExif, insertExif } from '../../src/io/exif';
import { exifSegment, jfifSegment, jpegOf, readExifSegment, findExif } from '../helpers/exif';

const buf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const THUMB = new Uint8Array(200).fill(0xab);
const has = (hay: Uint8Array, needle: number, run: number) => {
  let n = 0;
  for (const v of hay) { n = v === needle ? n + 1 : 0; if (n >= run) return true; }
  return false;
};

describe('EXIF taken from a JPEG', () => {
  it('finds the segment after other segments', () => {
    const seg = extractExif(buf(jpegOf(jfifSegment(72), exifSegment({ thumbnail: null }))))!;
    expect(seg).not.toBeNull();
    const r = readExifSegment(seg);
    expect(r.make).toBe('PhotoPane Test Camera');
    expect(r.date).toBe('2020:01:02 03:04:05');
    expect(r.ppi).toBe(240);
  });

  it('is null for a JPEG without EXIF and for other files', () => {
    expect(extractExif(buf(jpegOf(jfifSegment(72))))).toBeNull();
    expect(extractExif(buf(new Uint8Array([0x89, 0x50, 0x4e, 0x47])))).toBeNull();
    expect(extractExif(new ArrayBuffer(0))).toBeNull();
  });

  it.each([false, true])('resets the orientation to normal (big-endian: %s)', bigEndian => {
    const src = exifSegment({ orientation: 6, bigEndian });
    expect(readExifSegment(src).orientation).toBe(6);
    expect(readExifSegment(extractExif(buf(jpegOf(src)))!).orientation).toBe(1);
  });

  it.each([false, true])('drops the embedded thumbnail and cuts it off the end (big-endian: %s)', bigEndian => {
    const src = exifSegment({ thumbnail: THUMB, bigEndian });
    expect(has(src, 0xab, 100)).toBe(true);
    const seg = extractExif(buf(jpegOf(src)))!;
    const r = readExifSegment(seg);
    expect(r.nextIfd).toBe(0);
    expect(has(seg, 0xab, 8)).toBe(false);
    expect(seg.length).toBe(src.length - THUMB.length);
    // the length the segment states is its own
    expect((seg[2] << 8) | seg[3]).toBe(seg.length - 2);
    // the rest of the metadata is where it was
    expect(r.make).toBe('PhotoPane Test Camera');
    expect(r.date).toBe('2020:01:02 03:04:05');
    expect(r.ppi).toBe(240);
  });

  it('keeps a segment without a thumbnail at its length', () => {
    const src = exifSegment({ thumbnail: null });
    expect(extractExif(buf(jpegOf(src)))!.length).toBe(src.length);
  });

  it('does not change the file it reads from', () => {
    const file = jpegOf(exifSegment({ thumbnail: THUMB }));
    const before = file.slice();
    extractExif(buf(file));
    expect(file).toEqual(before);
  });

  it('survives a segment cut short', () => {
    const src = exifSegment({ thumbnail: THUMB });
    for (const n of [12, 20, 40, 90, src.length - 150]) {
      const cut = src.slice(0, n);
      cut[2] = (n - 2) >> 8; cut[3] = (n - 2) & 255;
      expect(() => extractExif(buf(jpegOf(cut)))).not.toThrow();
    }
  });
});

describe('EXIF put into an encoded JPEG', () => {
  it('goes first, in place of the encoder\'s JFIF segment', async () => {
    const exif = extractExif(buf(jpegOf(exifSegment())))!;
    const out = new Uint8Array(await (await insertExif(new Blob([jpegOf(jfifSegment(72)) as BlobPart], { type: 'image/jpeg' }), exif)).arrayBuffer());
    expect([...out.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe1]);
    expect(findExif(out)).toEqual(exif);
    expect([...out.subarray(2 + exif.length)]).toEqual([0xff, 0xda, 0, 2, 0xff, 0xd9]);
  });

  it('leaves what is not a JPEG alone', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    expect(await insertExif(blob, exifSegment())).toBe(blob);
  });
});
