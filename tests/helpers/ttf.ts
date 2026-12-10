/**
 * A tiny TrueType font made for the tests, so that no real font file is needed: every printable ASCII character and
 * the basic Cyrillic letters (А…я) are one glyph, a solid box that fills most of its cell (90 % of the advance,
 * from a little below the baseline to the cap height). Text set in it is a row of boxes, told at a glance from any
 * other font.
 */

const u16 = (v: number) => [(v >> 8) & 255, v & 255];
const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const i16 = (v: number) => u16(v & 0xffff);

const EM = 1000, ASC = 800, DESC = 200;
/** The box glyph: x 50…950, y −100…700 (font units). */
const BOX = { x0: 50, y0: -100, x1: 950, y1: 700 };
/** Characters drawn as the box: [first, last] code points. */
const RANGES: [number, number][] = [[0x21, 0x7e], [0x410, 0x44f]];

function checksum(b: number[]): number {
  let sum = 0;
  for (let i = 0; i < b.length; i += 4) sum = (sum + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0;
  return sum;
}

function cmap(): number[] {
  // format 4: the ranges (each to glyph 1 through the glyph id array) and the closing 0xFFFF segment
  const segs = [...RANGES, [0xffff, 0xffff] as [number, number]];
  const n = segs.length;
  let pow = 1, log = 0;
  while (pow * 2 <= n) { pow *= 2; log++; }
  const glyphIds: number[] = [];
  const rangeOffsets: number[] = [];
  segs.forEach(([a, b], i) => {
    if (a === 0xffff) { rangeOffsets.push(0); return; }
    // (bytes from this idRangeOffset entry to the segment's first entry in the glyph id array)
    rangeOffsets.push(2 * (n - i + glyphIds.length));
    for (let c = a; c <= b; c++) glyphIds.push(1);
  });
  const body = [
    ...u16(n * 2), ...u16(pow * 2), ...u16(log), ...u16(n * 2 - pow * 2),
    ...segs.flatMap(s => u16(s[1])), ...u16(0), ...segs.flatMap(s => u16(s[0])),
    ...segs.flatMap(s => i16(s[0] === 0xffff ? 1 : 0)), ...rangeOffsets.flatMap(u16), ...glyphIds.flatMap(u16),
  ];
  const sub = [...u16(4), ...u16(6 + body.length), ...u16(0), ...body];
  // one subtable for Unicode BMP (0, 3) and Windows Unicode BMP (3, 1)
  return [...u16(0), ...u16(2), ...u16(0), ...u16(3), ...u32(20), ...u16(3), ...u16(1), ...u32(20), ...sub];
}

function name(family: string): number[] {
  const records: [number, string][] = [[1, family], [2, 'Regular'], [3, family + ' Regular'], [4, family + ' Regular'], [6, family.replace(/[^A-Za-z0-9-]/g, '') + '-Regular']];
  const strings: number[] = [];
  const recs: number[] = [];
  for (const [id, text] of records) {
    const bytes = [...text].flatMap(ch => u16(ch.charCodeAt(0)));
    recs.push(...u16(3), ...u16(1), ...u16(0x409), ...u16(id), ...u16(bytes.length), ...u16(strings.length));
    strings.push(...bytes);
  }
  return [...u16(0), ...u16(records.length), ...u16(6 + recs.length), ...recs, ...strings];
}

/** The font file's bytes; `family` is the name kept inside it (a page can register it under any name). */
export function boxFont(family = 'PP Test Box'): Uint8Array {
  const glyph = [
    ...i16(1), ...i16(BOX.x0), ...i16(BOX.y0), ...i16(BOX.x1), ...i16(BOX.y1),
    ...u16(3), ...u16(0),                       // the last point of the contour, no instructions
    1, 1, 1, 1,                                 // four points on the curve, 16-bit coordinates
    ...i16(BOX.x0), ...i16(0), ...i16(BOX.x1 - BOX.x0), ...i16(0),
    ...i16(BOX.y0), ...i16(BOX.y1 - BOX.y0), ...i16(0), ...i16(BOX.y0 - BOX.y1),
  ];
  while (glyph.length % 4) glyph.push(0);
  const last = RANGES[RANGES.length - 1][1];
  const tables: Record<string, number[]> = {
    'OS/2': [
      ...u16(4), ...i16(EM), ...u16(400), ...u16(5), ...u16(0),
      ...i16(650), ...i16(600), ...i16(0), ...i16(75), ...i16(650), ...i16(600), ...i16(0), ...i16(350),
      ...i16(50), ...i16(300), ...i16(0), ...new Array(10).fill(0),
      ...u32(1 | (1 << 9)), ...u32(0), ...u32(0), ...u32(0),     // Basic Latin, Cyrillic
      ...[...'NONE'].map(c => c.charCodeAt(0)), ...u16(0x40), ...u16(RANGES[0][0]), ...u16(last),
      ...i16(ASC), ...i16(-DESC), ...i16(0), ...u16(ASC), ...u16(DESC),
      ...u32(1 | (1 << 2)), ...u32(0),                             // Latin 1, Cyrillic code pages
      ...i16(500), ...i16(BOX.y1), ...u16(0), ...u16(0x20), ...u16(1),
    ],
    cmap: cmap(),
    glyf: glyph,
    head: [
      ...u32(0x10000), ...u32(0x10000), ...u32(0), ...u32(0x5f0f3cf5), ...u16(0x000b), ...u16(EM),
      ...new Array(16).fill(0),
      ...i16(BOX.x0), ...i16(BOX.y0), ...i16(BOX.x1), ...i16(BOX.y1),
      ...u16(0), ...u16(8), ...i16(2), ...i16(0), ...i16(0),
    ],
    hhea: [
      ...u32(0x10000), ...i16(ASC), ...i16(-DESC), ...i16(0), ...u16(EM), ...i16(0), ...i16(0), ...i16(BOX.x1),
      ...i16(1), ...i16(0), ...i16(0), ...new Array(8).fill(0), ...i16(0), ...u16(2),
    ],
    hmtx: [...u16(EM / 2), ...i16(0), ...u16(EM), ...i16(BOX.x0)],
    loca: [...u16(0), ...u16(0), ...u16(glyph.length / 2)],
    maxp: [...u32(0x10000), ...u16(2), ...u16(4), ...u16(1), ...u16(0), ...u16(0), ...u16(2), ...new Array(16).fill(0)],
    name: name(family),
    post: [...u32(0x30000), ...u32(0), ...i16(-100), ...i16(50), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0)],
  };
  const tags = Object.keys(tables).sort();
  let pow = 1, log = 0;
  while (pow * 2 <= tags.length) { pow *= 2; log++; }
  const out = [...u32(0x10000), ...u16(tags.length), ...u16(pow * 16), ...u16(log), ...u16(tags.length * 16 - pow * 16)];
  let offset = 12 + tags.length * 16;
  const data: number[] = [];
  for (const tag of tags) {
    const t = tables[tag];
    out.push(...[...tag].map(c => c.charCodeAt(0)), ...u32(checksum(t)), ...u32(offset), ...u32(t.length));
    const padded = [...t];
    while (padded.length % 4) padded.push(0);
    data.push(...padded);
    offset += padded.length;
  }
  const font = [...out, ...data];
  // head.checkSumAdjustment: the whole file sums to 0xB1B0AFBA
  const headAt = 12 + tags.length * 16 + tags.slice(0, tags.indexOf('head')).reduce((s, tag) => s + Math.ceil(tables[tag].length / 4) * 4, 0);
  font.splice(headAt + 8, 4, ...u32((0xb1b0afba - checksum(font)) >>> 0));
  return new Uint8Array(font);
}
