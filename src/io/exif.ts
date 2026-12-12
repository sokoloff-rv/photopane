/**
 * Minimal EXIF handling: extract the APP1 Exif segment from a JPEG and insert it into another JPEG; the same segment
 * from and for a PSD, which keeps the TIFF structure alone.
 */

export function extractExif(buf: ArrayBuffer): Uint8Array | null {
  const b = new Uint8Array(buf);
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let p = 2;
  while (p + 4 < b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1];
    if (marker === 0xda || marker === 0xd9) return null; // start of scan / end
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xe1 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66) {
      const seg = b.slice(p, p + 2 + len);
      resetOrientation(seg);
      return dropThumbnail(seg);
    }
    p += 2 + len;
  }
  return null;
}

/** "Exif\0\0", which a JPEG puts before the TIFF structure. */
const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0, 0];
/** The most a JPEG segment holds after its marker (its two length bytes counted). */
const SEGMENT_MAX = 0xffff;

/**
 * The EXIF of a PSD (its "EXIF data 1" resource: a TIFF structure, with no "Exif" before it) as it is kept with a
 * picture: the segment a JPEG would have it in, the orientation set to normal (a PSD's pixels are stored upright,
 * whatever its EXIF says) and the thumbnail dropped, as from a JPEG. Null for what is not a TIFF structure, one too
 * long for a JPEG segment, or one whose directories make no sense (see usedRanges).
 */
export function exifFromTiff(data: Uint8Array | undefined | null): Uint8Array | null {
  if (!data) return null;
  // (a writer that put the JPEG's "Exif\0\0" before it)
  const tiff = EXIF_ID.every((v, i) => data[i] === v) ? data.subarray(6) : data;
  const le = tiff[0] === 0x49 && tiff[1] === 0x49 && tiff[2] === 42 && tiff[3] === 0;
  const be = tiff[0] === 0x4d && tiff[1] === 0x4d && tiff[2] === 0 && tiff[3] === 42;
  // (one too long for a segment is not kept, before anything is done with it: even with its thumbnail dropped)
  if (tiff.length < 8 || !(le || be) || 8 + tiff.length > SEGMENT_MAX) return null;
  const whole = new Uint8Array(10 + tiff.length);
  whole.set([0xff, 0xe1, 0, 0, ...EXIF_ID]);
  whole.set(tiff, 10);
  resetOrientation(whole);
  const seg = dropThumbnail(whole);
  if (!seg) return null;
  const len = seg.length - 2;
  seg[2] = len >> 8; seg[3] = len & 0xff;
  return seg;
}

/** The EXIF kept with a picture as a PSD keeps it: the TIFF structure alone (null when the segment has none). */
export function exifToTiff(seg: Uint8Array | null): Uint8Array | null {
  if (!seg || seg.length < 18 || seg[0] !== 0xff || seg[1] !== 0xe1 || !EXIF_ID.every((v, i) => seg[4 + i] === v)) return null;
  return seg.slice(10);
}

/** Reading the TIFF structure of an Exif segment, in its byte order. */
function tiffOf(seg: Uint8Array) {
  const tiff = 10; // FF E1 len(2) "Exif\0\0"
  const le = seg[tiff] === 0x49;
  const u16 = (o: number) => (le ? seg[o] | (seg[o + 1] << 8) : (seg[o] << 8) | seg[o + 1]);
  const u32 = (o: number) => (le ? (seg[o] | (seg[o + 1] << 8) | (seg[o + 2] << 16) | (seg[o + 3] << 24)) >>> 0 : ((seg[o] << 24) | (seg[o + 1] << 16) | (seg[o + 2] << 8) | seg[o + 3]) >>> 0);
  return { tiff, le, u16, u32 };
}

/** Pixels are already rotated on import, so the Orientation tag must become 1 (normal). */
function resetOrientation(seg: Uint8Array) {
  const { tiff, le, u16, u32 } = tiffOf(seg);
  const ifd0 = tiff + u32(tiff + 4);
  if (ifd0 + 2 > seg.length) return;
  const n = u16(ifd0);
  for (let i = 0; i < n; i++) {
    const e = ifd0 + 2 + i * 12;
    if (e + 12 > seg.length) return;
    if (u16(e) === 0x0112) {
      if (le) { seg[e + 8] = 1; seg[e + 9] = 0; } else { seg[e + 8] = 0; seg[e + 9] = 1; }
      return;
    }
  }
}

/** Bytes per value of each TIFF type (BYTE, ASCII, SHORT, LONG, RATIONAL…); an unknown type counts 1. */
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

/**
 * The byte ranges in use besides the thumbnail: the segment's header, IFD0 and the IFDs it leads to (Exif, GPS,
 * Interop), their directories and every value stored outside them (the MakerNote among them). Null for a segment
 * whose directories make no sense: more entries read than its length holds (a crafted one of IFDs overlapping each
 * other, each read over the rest of the segment, took seconds and a gigabyte).
 */
function usedRanges(seg: Uint8Array, ifd0: number): [number, number][] | null {
  const { tiff, u16, u32 } = tiffOf(seg);
  const used: [number, number][] = [[0, tiff + 8]];
  const seen = new Set<number>();
  // (an entry takes 12 bytes and the directories of a sound segment are apart: they hold a twelfth of its length at
  // most; a damaged one may read some of them over again, not hundreds of times over)
  let budget = seg.length / 2;
  const walk = (ifd: number, depth: number) => {
    if (depth > 4 || seen.has(ifd) || ifd + 2 > seg.length) return;
    seen.add(ifd);
    const n = u16(ifd);
    used.push([ifd, ifd + 2 + n * 12 + 4]);
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (e + 12 > seg.length || --budget < 0) return;
      const tag = u16(e), size = (TYPE_SIZE[u16(e + 2)] ?? 1) * u32(e + 4), at = tiff + u32(e + 8);
      if (size > 4) used.push([at, at + size]);
      if (tag === 0x8769 || tag === 0x8825 || tag === 0xa005) walk(at, depth + 1);
    }
  };
  walk(ifd0, 0);
  return budget < 0 ? null : used;
}

/**
 * The thumbnail (IFD1) shows the picture as it was taken, before any cropping or retouching: it is unlinked from
 * IFD0 and its bytes are wiped, whether it is a JPEG or uncompressed strips (or tiles); when it ends the segment (as
 * cameras write it), it is cut off. Nothing else moves, so the offsets of the other tags and values stay as they were.
 * Null for a segment whose directories make no sense (see usedRanges): it is not kept, as one that cannot be read.
 */
function dropThumbnail(seg: Uint8Array): Uint8Array | null {
  const { tiff, u16, u32 } = tiffOf(seg);
  if (tiff + 8 > seg.length) return seg;
  const ifd0 = tiff + u32(tiff + 4);
  if (ifd0 + 2 > seg.length) return seg;
  // the offset of the next IFD, after IFD0's entries
  const link = ifd0 + 2 + u16(ifd0) * 12;
  if (link + 4 > seg.length) return seg;
  const next = u32(link);
  seg.fill(0, link, link + 4);
  const ifd1 = tiff + next;
  if (!next || ifd1 + 2 > seg.length) return seg;
  // the values of a SHORT or LONG entry (those of a damaged one as far as the segment goes)
  const values = (e: number): number[] => {
    const type = u16(e + 2), size = type === 3 ? 2 : type === 4 ? 4 : 0;
    if (!size) return [];
    const count = u32(e + 4), at = count * size <= 4 ? e + 8 : tiff + u32(e + 8);
    const out: number[] = [];
    for (let i = 0; i < count && at + (i + 1) * size <= seg.length; i++) out.push(size === 2 ? u16(at + i * 2) : u32(at + i * 4));
    return out;
  };
  let jpeg = 0, jpegSize = 0;
  const tags = new Map<number, number[]>();
  for (let i = 0, n = u16(ifd1); i < n; i++) {
    const e = ifd1 + 2 + i * 12;
    if (e + 12 > seg.length) break;
    const tag = u16(e);
    if (tag === 0x0201) jpeg = u32(e + 8);              // JPEGInterchangeFormat
    else if (tag === 0x0202) jpegSize = u32(e + 8);     // JPEGInterchangeFormatLength
    // StripOffsets, StripByteCounts, TileOffsets, TileByteCounts; a tag said again is not read again (a crafted IFD1
    // of thousands of them, each over the whole segment, took seconds)
    else if ((tag === 0x0111 || tag === 0x0117 || tag === 0x0144 || tag === 0x0145) && !tags.has(tag)) tags.set(tag, values(e));
  }
  // the thumbnail's bytes, within the segment
  const parts: [number, number][] = [];
  const add = (at: number, size: number) => { if (size && at < seg.length) parts.push([at, Math.min(seg.length, at + size)]); };
  add(tiff + jpeg, jpegSize);
  for (const [offsets, counts] of [[0x0111, 0x0117], [0x0144, 0x0145]]) {
    const o = tags.get(offsets) ?? [], c = tags.get(counts) ?? [];
    for (let i = 0; i < Math.min(o.length, c.length); i++) add(tiff + o[i], c[i]);
  }
  if (!parts.length) return seg;
  // (bytes other metadata uses too, in a damaged segment or a preview shared with the MakerNote, are left alone)
  const used = usedRanges(seg, ifd0);
  if (!used) return null;
  // (the bytes marked once, not each part cut against each used range: a crafted segment can hold thousands of
  // both, and the cost stays in proportion to its length; counts of the ranges over each byte, from their edges)
  const L = seg.length;
  const inUsed = new Int32Array(L + 1), inPart = new Int32Array(L + 1);
  const mark = (to: Int32Array, a: number, b: number) => {
    a = Math.max(0, Math.min(L, a)); b = Math.max(0, Math.min(L, b));
    if (a < b) { to[a]++; to[b]--; }
  };
  for (const [a, b] of used) mark(inUsed, a, b);
  for (const [a, b] of parts) mark(inPart, a, b);
  const wiped = new Uint8Array(L);
  for (let i = 0, u = 0, p = 0; i < L; i++) {
    u += inUsed[i]; p += inPart[i];
    if (p > 0 && u === 0) { seg[i] = 0; wiped[i] = 1; }
  }
  // what is wiped up to the end is cut off (a value stored after it takes more than 4 bytes; fewer are padding): from
  // the end back, each wiped run ending at most 4 bytes before the part cut off so far moves its start
  let tail = L;
  for (;;) {
    let t = tail;
    while (t > tail - 4 && t > 0 && !wiped[t - 1]) t--;
    if (t <= 0 || !wiped[t - 1]) break;
    while (t > 0 && wiped[t - 1]) t--;
    tail = t;
  }
  if (tail === seg.length || used.some(([a, b]) => b > tail && a < seg.length)) return seg;
  const out = seg.slice(0, tail);
  const len = out.length - 2;
  out[2] = len >> 8; out[3] = len & 0xff;
  return out;
}

export async function insertExif(jpeg: Blob, exif: Uint8Array): Promise<Blob> {
  const b = new Uint8Array(await jpeg.arrayBuffer());
  if (b[0] !== 0xff || b[1] !== 0xd8) return jpeg;
  // skip a JFIF APP0 written by the encoder so EXIF comes first (as cameras do)
  let p = 2;
  if (b[2] === 0xff && b[3] === 0xe0) p = 4 + ((b[4] << 8) | b[5]);
  return new Blob([b.slice(0, 2), exif as BlobPart, b.slice(p)], { type: 'image/jpeg' });
}
