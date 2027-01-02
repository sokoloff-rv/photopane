/**
 * The picture's resolution, in pixels per inch: only the print density kept with the file (Image → Image Size),
 * never a resampling. Read from JPEG (the JFIF density, else EXIF XResolution) and PNG (pHYs); written into the
 * JPEG and PNG files PhotoPane encodes. PSD keeps it in its resolution info (io/psd.ts).
 */

/** pixels per inch, to two decimals (300 ppi stored in a PNG as 11811 px/m reads back as 300) */
const tidy = (ppi: number) => Math.round(ppi * 100) / 100;

/** A resolution a file states, if it is one (1 to 30000 ppi): 0, or a broken huge value, counts as none. */
export const validPpi = (ppi: number): number | null => (ppi >= 1 && ppi <= 30000 ? ppi : null);

/** The resolution a JPEG or PNG file states, or null when it states none (only a pixel aspect ratio, or nothing). */
export function readPpi(buf: ArrayBuffer): number | null {
  const b = new Uint8Array(buf);
  if (b[0] === 0xff && b[1] === 0xd8) return jpegPpi(b);
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return pngPpi(b);
  return null;
}

/** The resolution written into an encoded JPEG or PNG (other formats as they are). */
export async function withPpi(blob: Blob, ppi: number): Promise<Blob> {
  if (blob.type !== 'image/jpeg' && blob.type !== 'image/png') return blob;
  const b = new Uint8Array(await blob.arrayBuffer());
  const out = blob.type === 'image/jpeg' ? jpegWithPpi(b, ppi) : pngWithPpi(b, ppi);
  return new Blob([out as BlobPart], { type: blob.type });
}

const isText = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/* ---------------- JPEG ---------------- */

/** The segments before the picture data: marker, start of its data, its end. */
function* jpegSegments(b: Uint8Array) {
  let p = 2;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }               // fill byte
    if (m === 0xda || m === 0xd9) return;             // start of scan, end of image
    const end = p + 2 + ((b[p + 2] << 8) | b[p + 3]);
    if (end > b.length) return;
    yield { m, s: p + 4, end };
    p = end;
  }
}

/** JFIF APP0: "JFIF\0", version (2), units (0 aspect only, 1 per inch, 2 per cm), X density (2), Y density (2) */
const isJfif = (b: Uint8Array, m: number, s: number, end: number) => m === 0xe0 && end - s >= 12 && isText(b, s, 'JFIF\0');
const isExif = (b: Uint8Array, m: number, s: number, end: number) => m === 0xe1 && end - s >= 14 && isText(b, s, 'Exif\0\0');

function jpegPpi(b: Uint8Array): number | null {
  let exif: number | null = null;
  for (const { m, s, end } of jpegSegments(b)) {
    if (isJfif(b, m, s, end)) {
      const unit = b[s + 7], x = (b[s + 8] << 8) | b[s + 9];
      const v = unit === 1 || unit === 2 ? validPpi(tidy(unit === 1 ? x : x * 2.54)) : null;
      if (v) return v;
    } else if (exif === null && isExif(b, m, s, end)) exif = validPpi(tiffResolution(b, s + 6, end)?.ppi ?? 0);
  }
  return exif;
}

/**
 * XResolution, YResolution and ResolutionUnit of the first image of a TIFF structure (EXIF) at `t`: where their
 * values are, and the resolution they state (null for none, ResolutionUnit 1).
 */
function tiffResolution(b: Uint8Array, t: number, end: number) {
  const le = b[t] === 0x49;
  const u16 = (o: number) => (o + 2 > end ? 0 : le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (o + 4 > end ? 0 : le
    ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
    : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  const ifd = t + u32(t + 4);
  if (ifd + 2 > end) return null;
  const r: { le: boolean; x?: number; y?: number; unit?: number; ppi: number | null } = { le, ppi: null };
  const rational = (e: number) => { const at = t + u32(e + 8); return u16(e + 2) === 5 && u32(e + 4) === 1 && at + 8 <= end ? at : undefined; };
  for (let i = 0, n = u16(ifd); i < n && i < 500; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > end) break;
    const tag = u16(e);
    if (tag === 0x011a) r.x = rational(e);
    else if (tag === 0x011b) r.y = rational(e);
    else if (tag === 0x0128 && u16(e + 2) === 3) r.unit = e + 8;
  }
  const unit = r.unit !== undefined ? u16(r.unit) : 2;    // inches when the tag is missing
  if (r.x !== undefined && (unit === 2 || unit === 3)) {
    const d = u32(r.x + 4), x = d ? u32(r.x) / d : 0;
    if (x > 0) r.ppi = tidy(unit === 2 ? x : x * 2.54);
  }
  return r;
}

/** As a rational: a whole number over 1, else to three decimals. */
const asRational = (ppi: number): [number, number] => (Number.isInteger(ppi) ? [ppi, 1] : [Math.round(ppi * 1000), 1000]);

/**
 * The resolution put into the JPEG's JFIF density and EXIF resolution, where they are; a JPEG with neither
 * gets a JFIF segment after its start (where the encoder puts one).
 */
function jpegWithPpi(b: Uint8Array, ppi: number): Uint8Array {
  const dens = Math.max(1, Math.min(65535, Math.round(ppi)));
  let set = false;
  for (const { m, s, end } of jpegSegments(b)) {
    if (isJfif(b, m, s, end)) {
      b[s + 7] = 1;
      b[s + 8] = b[s + 10] = dens >> 8; b[s + 9] = b[s + 11] = dens & 255;
      set = true;
    } else if (isExif(b, m, s, end)) {
      const r = tiffResolution(b, s + 6, end);
      if (!r || r.x === undefined) continue;
      const put32 = (o: number, v: number) => {
        const bytes = [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
        (r.le ? bytes.reverse() : bytes).forEach((x, i) => { b[o + i] = x; });
      };
      const [num, den] = asRational(ppi);
      for (const at of [r.x, r.y]) if (at !== undefined) { put32(at, num); put32(at + 4, den); }
      if (r.unit !== undefined) { b[r.unit] = r.le ? 2 : 0; b[r.unit + 1] = r.le ? 0 : 2; }
      set = true;
    }
  }
  if (set) return b;
  const app0 = [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, dens >> 8, dens & 255, dens >> 8, dens & 255, 0, 0];
  const out = new Uint8Array(b.length + app0.length);
  out.set(b.subarray(0, 2)); out.set(app0, 2); out.set(b.subarray(2), 2 + app0.length);
  return out;
}

/* ---------------- PNG ---------------- */

/** pHYs: pixels per unit across (4), down (4), unit (1: the metre; 0: only an aspect ratio) */
function pngPpi(b: Uint8Array): number | null {
  const u32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  for (let p = 8; p + 12 <= b.length;) {
    const len = u32(p);
    if (isText(b, p + 4, 'IDAT') || isText(b, p + 4, 'IEND')) break;
    if (isText(b, p + 4, 'pHYs') && len >= 9 && p + 17 <= b.length) {
      const x = u32(p + 8);
      if (b[p + 16] !== 1 || !x) return null;
      // (pixels per inch were stored rounded to pixels per metre: the whole number that gives the same is taken)
      const whole = Math.round(x * 0.0254);
      return validPpi(Math.round(whole / 0.0254) === x ? whole : tidy(x * 0.0254));
    }
    p += 12 + len;
  }
  return null;
}

let crcTable: Uint32Array | null = null;
/** The checksum of a PNG chunk, over its type and data. */
export function crc32(b: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The PNG with a pHYs chunk (pixels per metre) right after its header, in place of any it had. */
function pngWithPpi(b: Uint8Array, ppi: number): Uint8Array {
  const u32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (!isText(b, 12, 'IHDR')) return b;
  const ppm = Math.max(1, Math.round(ppi / 0.0254));
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);           // "pHYs"
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const ihdrEnd = 8 + 12 + u32(8);
  const parts: Uint8Array[] = [b.subarray(0, ihdrEnd), chunk];
  for (let p = ihdrEnd; p + 12 <= b.length;) {
    const next = p + 12 + u32(p);
    if (!isText(b, p + 4, 'pHYs')) parts.push(b.subarray(p, Math.min(next, b.length)));
    p = next;
  }
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return out;
}
