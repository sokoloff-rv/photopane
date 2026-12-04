/**
 * Synthetic JPEG metadata for the tests: an EXIF segment built by hand (camera name, orientation, resolution, the
 * date taken in the Exif sub-directory and, optionally, an embedded thumbnail), and the smallest files around it.
 */

export interface ExifOptions {
  make?: string;
  orientation?: number;
  ppi?: number;
  date?: string;
  /** the embedded thumbnail's bytes, stored last in the segment as cameras store it (null: none) */
  thumbnail?: Uint8Array | null;
  bigEndian?: boolean;
}

/** An APP1 "Exif" segment (FF E1, its length, "Exif\0\0", a TIFF structure). */
export function exifSegment(o: ExifOptions = {}): Uint8Array {
  const le = !o.bigEndian;
  const make = (o.make ?? 'PhotoPane Test Camera') + '\0';
  const date = (o.date ?? '2020:01:02 03:04:05') + '\0';
  const thumb = o.thumbnail === undefined ? new Uint8Array(64).fill(0xab) : o.thumbnail;
  const even = (n: number) => n + (n & 1);

  const ifd0 = 8, n0 = 6;
  const makeAt = ifd0 + 2 + n0 * 12 + 4;
  const xAt = makeAt + even(make.length), yAt = xAt + 8;
  const exifIfd = yAt + 8;
  const dateAt = exifIfd + 2 + 12 + 4;
  const ifd1 = dateAt + even(date.length);
  const thumbAt = ifd1 + 2 + 2 * 12 + 4;
  const size = thumb ? thumbAt + thumb.length : ifd1;

  const t = new Uint8Array(size), dv = new DataView(t.buffer);
  const u16 = (at: number, v: number) => dv.setUint16(at, v, le);
  const u32 = (at: number, v: number) => dv.setUint32(at, v, le);
  const ascii = (at: number, s: string) => { for (let i = 0; i < s.length; i++) t[at + i] = s.charCodeAt(i); };
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    u16(at, tag); u16(at + 2, type); u32(at + 4, count);
    if (type === 3) u16(at + 8, value); else u32(at + 8, value);
  };
  ascii(0, le ? 'II' : 'MM'); u16(2, 42); u32(4, ifd0);
  u16(ifd0, n0);
  let e = ifd0 + 2;
  entry(e, 0x010f, 2, make.length, makeAt); e += 12;        // Make
  entry(e, 0x0112, 3, 1, o.orientation ?? 6); e += 12;      // Orientation
  entry(e, 0x011a, 5, 1, xAt); e += 12;                     // XResolution
  entry(e, 0x011b, 5, 1, yAt); e += 12;                     // YResolution
  entry(e, 0x0128, 3, 1, 2); e += 12;                       // ResolutionUnit: inches
  entry(e, 0x8769, 4, 1, exifIfd); e += 12;                 // Exif sub-directory
  u32(e, thumb ? ifd1 : 0);                                 // next directory: the thumbnail's
  ascii(makeAt, make);
  u32(xAt, o.ppi ?? 240); u32(xAt + 4, 1);
  u32(yAt, o.ppi ?? 240); u32(yAt + 4, 1);
  u16(exifIfd, 1);
  entry(exifIfd + 2, 0x9003, 2, date.length, dateAt);       // DateTimeOriginal
  u32(exifIfd + 14, 0);
  ascii(dateAt, date);
  if (thumb) {
    u16(ifd1, 2);
    entry(ifd1 + 2, 0x0201, 4, 1, thumbAt);                 // JPEGInterchangeFormat
    entry(ifd1 + 14, 0x0202, 4, 1, thumb.length);           // JPEGInterchangeFormatLength
    u32(ifd1 + 26, 0);
    t.set(thumb, thumbAt);
  }
  const seg = new Uint8Array(10 + t.length);
  seg.set([0xff, 0xe1, (t.length + 8) >> 8, (t.length + 8) & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  seg.set(t, 10);
  return seg;
}

/** What a reader finds in an EXIF segment made by exifSegment (or kept from one). */
export function readExifSegment(seg: Uint8Array) {
  const T = 10, dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  const le = seg[T] === 0x49;
  const u16 = (at: number) => dv.getUint16(at, le), u32 = (at: number) => dv.getUint32(at, le);
  const str = (at: number, n: number) => String.fromCharCode(...seg.subarray(at, at + n - 1));
  const out: { make?: string; orientation?: number; ppi?: number; date?: string; nextIfd: number; length: number } = { nextIfd: 0, length: seg.length };
  const ifd0 = T + u32(T + 4), n = u16(ifd0);
  for (let i = 0; i < n; i++) {
    const e = ifd0 + 2 + i * 12, tag = u16(e);
    if (tag === 0x010f) out.make = str(T + u32(e + 8), u32(e + 4));
    else if (tag === 0x0112) out.orientation = u16(e + 8);
    else if (tag === 0x011a) out.ppi = u32(T + u32(e + 8)) / u32(T + u32(e + 8) + 4);
    else if (tag === 0x8769) { const x = T + u32(e + 8); if (u16(x + 2) === 0x9003) out.date = str(T + u32(x + 10), u32(x + 6)); }
  }
  out.nextIfd = u32(ifd0 + 2 + n * 12);
  return out;
}

/** JFIF APP0 segment with a density (unit 1: per inch, 2: per cm, 0: an aspect ratio only). */
export function jfifSegment(density: number, unit = 1): Uint8Array {
  return new Uint8Array([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, unit, density >> 8, density & 255, density >> 8, density & 255, 0, 0]);
}

/** A JPEG's outline: the start marker, these segments, then a start of scan and the end (no picture in it). */
export function jpegOf(...segments: Uint8Array[]): Uint8Array {
  const tail = [0xff, 0xda, 0, 2, 0xff, 0xd9];
  const out = new Uint8Array(2 + segments.reduce((n, s) => n + s.length, 0) + tail.length);
  out.set([0xff, 0xd8]);
  let at = 2;
  for (const s of segments) { out.set(s, at); at += s.length; }
  out.set(tail, at);
  return out;
}

/** A real JPEG with a segment put in right after its start marker. */
export function withSegment(jpeg: Uint8Array, seg: Uint8Array): Uint8Array {
  const out = new Uint8Array(jpeg.length + seg.length);
  out.set(jpeg.subarray(0, 2)); out.set(seg, 2); out.set(jpeg.subarray(2), 2 + seg.length);
  return out;
}

/** The first EXIF segment of a JPEG file, or null. */
export function findExif(jpeg: Uint8Array): Uint8Array | null {
  for (let p = 2; p + 4 < jpeg.length && jpeg[p] === 0xff;) {
    const m = jpeg[p + 1];
    if (m === 0xda || m === 0xd9) return null;
    const len = (jpeg[p + 2] << 8) | jpeg[p + 3];
    if (m === 0xe1 && jpeg[p + 4] === 0x45 && jpeg[p + 5] === 0x78) return jpeg.slice(p, p + 2 + len);
    p += 2 + len;
  }
  return null;
}
