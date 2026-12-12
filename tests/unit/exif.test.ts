import { describe, expect, it } from 'vitest';
import { extractExif, insertExif, exifFromTiff } from '../../src/io/exif';
import { exifSegment, jfifSegment, jpegOf, readExifSegment, findExif, stripThumbTiff, overlappingIfdsTiff, STRIP_CAMERA } from '../helpers/exif';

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

const segmentOf = (tiff: Uint8Array) => {
  const seg = new Uint8Array(10 + tiff.length);
  seg.set([0xff, 0xe1, (tiff.length + 8) >> 8, (tiff.length + 8) & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  seg.set(tiff, 10);
  return seg;
};

describe('an uncompressed thumbnail', () => {
  const cases = [
    { type: 4, strips: [120] },          // one LONG, in the entry
    { type: 3, strips: [60, 50] },       // two SHORTs, in the entry
    { type: 3, strips: [40, 30, 50] },   // SHORTs after the entries
    { type: 4, strips: [40, 30, 50] },   // LONGs after the entries
  ] as const;
  for (const bigEndian of [false, true]) {
    for (const c of cases) {
      it(`has its strips wiped and cut off the end (${bigEndian ? 'big' : 'little'}-endian, ${c.type === 3 ? 'SHORT' : 'LONG'}, ${c.strips.length} strip(s))`, () => {
        const tiff = stripThumbTiff({ bigEndian, type: c.type, strips: [...c.strips] });
        expect(has(tiff, 0xcd, 30)).toBe(true);
        const kept = c.strips.reduce((s, v) => s + v + 2, 0);
        for (const seg of [exifFromTiff(tiff)!, extractExif(buf(jpegOf(segmentOf(tiff))))!]) {
          expect(has(seg, 0xcd, 4)).toBe(false);
          const r = readExifSegment(seg);
          expect(r.nextIfd).toBe(0);
          expect(r.make).toBe(STRIP_CAMERA);
          expect(seg.length).toBe(10 + tiff.length - kept);
          expect((seg[2] << 8) | seg[3]).toBe(seg.length - 2);
        }
      });
    }
    it(`has its strips wiped in place when a value comes after them (${bigEndian ? 'big' : 'little'}-endian)`, () => {
      const tiff = stripThumbTiff({ bigEndian, type: 4, strips: [40, 30], nameLast: true });
      const seg = exifFromTiff(tiff)!;
      expect(has(seg, 0xcd, 4)).toBe(false);
      expect(seg.length).toBe(10 + tiff.length);
      expect(readExifSegment(seg).make).toBe(STRIP_CAMERA);
    });
  }

  it('survives strips said to be beyond the segment, and wipes the part of one that is in it', () => {
    const ifd1 = 8 + 2 + 2 * 12 + 4;
    // (the second strip said to be far beyond the segment: it is left alone, the first one is wiped)
    let first = 0;
    const beyond = stripThumbTiff({ type: 4, strips: [40, 30], place: at => { first = at[0]; return [at[0], 0x7fff0000]; } });
    const seg = exifFromTiff(beyond)!;
    expect(seg.length).toBeGreaterThan(10 + first + 40);
    expect([...seg.subarray(10 + first, 10 + first + 40)].every(v => v === 0)).toBe(true);
    expect(readExifSegment(seg).make).toBe(STRIP_CAMERA);
    // (the first strip said to be larger than the segment: wiped up to its end)
    const long = stripThumbTiff({ type: 4, strips: [40, 30], counts: [0xffffffff, 30] });
    const cut = exifFromTiff(long)!;
    expect(has(cut, 0xcd, 4)).toBe(false);
    expect(readExifSegment(cut).make).toBe(STRIP_CAMERA);
    // (a count of offsets far beyond the segment)
    const odd = stripThumbTiff({ type: 4, strips: [40, 30] });
    new DataView(odd.buffer).setUint32(ifd1 + 14 + 4, 0xffffffff, true);
    expect(() => exifFromTiff(odd)).not.toThrow();
    expect(readExifSegment(exifFromTiff(odd)!).make).toBe(STRIP_CAMERA);
  });

  it('a thumbnail of thousands of strips is cut off at once, and EXIF too long to keep is refused before anything', () => {
    // (strips in file order, each a byte, two bytes apart: trimming the end one strip at a time over the whole list
    // took seconds and held up opening the picture)
    const n = 9000;
    const tiff = stripThumbTiff({ type: 3, strips: new Array(n).fill(1) });
    expect(10 + tiff.length).toBeLessThan(0xffff);
    let t0 = performance.now();
    const seg = exifFromTiff(tiff)!;
    expect(performance.now() - t0).toBeLessThan(200);
    // (every strip cut off: the segment ends where the first one began)
    expect(seg.length).toBe(10 + tiff.length - 3 * n);
    expect((seg[2] << 8) | seg[3]).toBe(seg.length - 2);
    expect(readExifSegment(seg)).toMatchObject({ make: STRIP_CAMERA, nextIfd: 0 });
    // (a PSD's EXIF of 20 000 strips is longer than a JPEG segment holds: not kept, and refused at once)
    const big = stripThumbTiff({ type: 4, strips: new Array(20_000).fill(1) });
    expect(big.length).toBeGreaterThan(0xffff);
    t0 = performance.now();
    expect(exifFromTiff(big)).toBeNull();
    expect(performance.now() - t0).toBeLessThan(200);
  });

  it('a crafted thumbnail of many strips over thousands of values is wiped at once, the values kept', () => {
    // (IFD0: E text values of 5 bytes, 6 bytes apart; IFD1: S strips, all the same [v, 2v), over every one of those
    // values. Cutting each strip against each value one at a time took seconds to half an hour and froze opening the
    // picture)
    const E = 3500, S = 100;
    const ifd0 = 8, ifd1 = ifd0 + 2 + 12 * E + 4, v = ifd1 + 30, base = v + 2, L = base + 6 * E;
    expect(2 * v).toBeGreaterThan(L);
    const tiff = new Uint8Array(L).fill(0x5a);
    const dv = new DataView(tiff.buffer);
    tiff.set([0x49, 0x49, 42, 0]); dv.setUint32(4, ifd0, true);
    dv.setUint16(ifd0, E, true);
    for (let i = 0; i < E; i++) {
      const e = ifd0 + 2 + i * 12;
      dv.setUint16(e, 0x010e, true); dv.setUint16(e + 2, 2, true); dv.setUint32(e + 4, 5, true); dv.setUint32(e + 8, base + 6 * i, true);
    }
    dv.setUint32(ifd0 + 2 + 12 * E, ifd1, true);
    dv.setUint16(ifd1, 2, true);
    // StripOffsets and StripByteCounts, SHORTs sharing one list (every one v), laid over the values
    dv.setUint16(ifd1 + 2, 0x0111, true); dv.setUint16(ifd1 + 4, 3, true); dv.setUint32(ifd1 + 6, S, true); dv.setUint32(ifd1 + 10, base, true);
    dv.setUint16(ifd1 + 14, 0x0117, true); dv.setUint16(ifd1 + 16, 3, true); dv.setUint32(ifd1 + 18, S, true); dv.setUint32(ifd1 + 22, base, true);
    dv.setUint32(ifd1 + 26, 0, true);
    for (let i = 0; i < S; i++) dv.setUint16(base + 2 * i, v, true);
    expect(10 + tiff.length).toBeLessThan(0xffff);
    for (const read of [() => exifFromTiff(tiff)!, () => extractExif(buf(jpegOf(segmentOf(tiff))))!]) {
      const t0 = performance.now();
      const seg = read();
      expect(performance.now() - t0).toBeLessThan(200);
      expect(readExifSegment(seg).nextIfd).toBe(0);
      // (every value as it was; the strip's other bytes wiped; the last one, a gap after the last value, cut off)
      expect(seg.length).toBe(10 + L - 1);
      for (let i = 0; i < E; i++) {
        const at = base + 6 * i;
        expect([...seg.subarray(10 + at, 10 + at + 5)]).toEqual([...tiff.subarray(at, at + 5)]);
        if (at + 5 < L - 1) expect(seg[10 + at + 5]).toBe(0);
      }
      expect([...seg.subarray(10 + v, 10 + base)]).toEqual([0, 0]);
      // (IFD1, before the strip, is left as it was)
      expect(seg[10 + ifd1 + 2]).toBe(0x11);
    }
  });

  it('a crafted thumbnail of thousands of strip lists, each over the whole segment, is read once: the first list', () => {
    // (IFD1: the thumbnail's own StripOffsets and StripByteCounts, then thousands more of them, each a SHORT list said
    // to run from the start of the structure to its end. Reading every one of them again took 0.5–1.6 s)
    const L = 65000, N = 600, X = L - N;
    const n = Math.floor((X - 14 - 2 - 4) / 12);
    const tiff = new Uint8Array(L);
    const dv = new DataView(tiff.buffer);
    tiff.set([0x49, 0x49, 42, 0]); dv.setUint32(4, 8, true);
    dv.setUint16(8, 0, true); dv.setUint32(10, 14, true);
    dv.setUint16(14, n, true);
    for (let i = 0; i < n; i++) {
      const e = 16 + i * 12;
      dv.setUint16(e, i % 2 ? 0x0117 : 0x0111, true);
      if (i < 2) { dv.setUint16(e + 2, 4, true); dv.setUint32(e + 4, 1, true); dv.setUint32(e + 8, i ? N : X, true); }
      else { dv.setUint16(e + 2, 3, true); dv.setUint32(e + 4, 0xffffffff, true); dv.setUint32(e + 8, 0, true); }
    }
    tiff.fill(0xcd, X);
    expect(10 + tiff.length).toBeLessThan(0xffff);
    // (the work counted, not timed: values are gathered with push, and reading the lists again took about
    // n × L / 2 of them; once, it is a few times L)
    const push = Array.prototype.push;
    let pushes = 0;
    Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
      if (++pushes > 4 * L) throw new Error('the strip lists were read again');
      return push.apply(this, items);
    };
    let segs: Uint8Array[];
    try {
      segs = [exifFromTiff(tiff)!, extractExif(buf(jpegOf(segmentOf(tiff))))!];
    } finally {
      Array.prototype.push = push;
    }
    for (const seg of segs) {
      // (the first lists are the thumbnail's: it is wiped and cut off, as before)
      expect(seg.length).toBe(10 + X);
      expect(has(seg, 0xcd, 1)).toBe(false);
      expect(readExifSegment(seg).nextIfd).toBe(0);
    }
  });

  it('crafted IFDs laid over each other, each read over the rest of the segment, make the EXIF unreadable at once', () => {
    // (64 KiB of them were read about 15 million entries over, which took over 2 s and a gigabyte to open the picture)
    const tiff = overlappingIfdsTiff(5456);
    const L = 10 + tiff.length;
    expect(L).toBeLessThan(0xffff);
    const push = Array.prototype.push;
    let pushes = 0;
    Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
      if (++pushes > 2 * L) throw new Error('the directories were read over and over');
      return push.apply(this, items);
    };
    const t0 = performance.now();
    let out: (Uint8Array | null)[];
    try {
      out = [exifFromTiff(tiff), extractExif(buf(jpegOf(segmentOf(tiff))))];
    } finally {
      Array.prototype.push = push;
    }
    expect(performance.now() - t0).toBeLessThan(200);
    // (not kept: as EXIF that cannot be read; a PSD notes it as lost by saving over the file)
    expect(out).toEqual([null, null]);
  });

  it('a few IFDs laid over each other are still read, the thumbnail dropped', () => {
    const tiff = overlappingIfdsTiff(4);
    for (const seg of [exifFromTiff(tiff)!, extractExif(buf(jpegOf(segmentOf(tiff))))!]) {
      expect(seg).not.toBeNull();
      expect(readExifSegment(seg).nextIfd).toBe(0);
    }
  });

  it('keeps the bytes a strip shares with another value, and wipes the rest of it', () => {
    // (the first strip said to start at the camera's name, which comes right before it, and to take both)
    const tiff = stripThumbTiff({ type: 4, strips: [40, 30], counts: [60, 30], place: (at, make) => [make, at[1]] });
    for (const seg of [exifFromTiff(tiff)!, extractExif(buf(jpegOf(segmentOf(tiff))))!]) {
      expect(readExifSegment(seg).make).toBe(STRIP_CAMERA);
      expect(has(seg, 0xcd, 4)).toBe(false);
    }
  });
});
