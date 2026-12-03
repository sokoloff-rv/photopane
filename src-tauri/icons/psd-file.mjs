// The icon of PSD files in Windows Explorer (psd-file.ico, installed with the app; see src-tauri/windows): a page with a
// folded corner, PhotoPane's mark and a PSD label. Each size is laid out on whole pixels (1 px lines, no blurred edges
// at 16, 32 and 48 px), rendered by headless Chromium and packed into an .ico: a PNG at 256 px, 32-bit bitmaps below.
// The 256 px drawing is also written as psd-file.svg.
//
// To make them again (on Windows, for the Segoe UI of the lettering), from the repository's folder:
//   npm i --no-save playwright && npx playwright install chromium
//   node src-tauri/icons/psd-file.mjs [a folder for a PNG of each size, to look at]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREVIEW = process.argv[2];

const ACCENT = '#0a84ff';      // the app's accent (styles.css)
const INK = '#26262b';         // the app icon's tile

/**
 * Each size laid out by hand on whole pixels: the page (left, top, right, bottom), its fold, its corner radius, the
 * mark (the size of the app's two squares together; at 24 px and below a plain square), the label band (top, height,
 * side inset) and the PSD lettering on it (font size; none below 40 px, where it would only be a smudge).
 */
const LAYOUT = {
  16:  { page: [2, 0, 14, 16], fold: 4, rad: 0, mark: [6, 3, 5], band: [10, 3, 2], text: 0 },
  20:  { page: [3, 0, 17, 20], fold: 5, rad: 0, mark: [7, 4, 6], band: [12, 4, 2], text: 0 },
  24:  { page: [3, 1, 21, 23], fold: 6, rad: 0, mark: [8, 5, 7], band: [15, 4, 3], text: 0 },
  32:  { page: [4, 1, 28, 31], fold: 8, rad: 1, mark: [10, 5, 12], band: [20, 6, 3], text: 0 },
  40:  { page: [5, 1, 35, 39], fold: 10, rad: 1, mark: [12, 6, 15], band: [24, 9, 3], text: 7.5 },
  48:  { page: [6, 2, 42, 46], fold: 12, rad: 1.5, mark: [15, 7, 18], band: [29, 11, 3], text: 9 },
  64:  { page: [8, 2, 56, 62], fold: 16, rad: 2, mark: [20, 10, 24], band: [40, 14, 4], text: 11.5 },
  256: { page: [36, 12, 220, 244], fold: 58, rad: 8, mark: [84, 56, 88], band: [166, 54, 16], text: 40 },
};
const SIZES = Object.keys(LAYOUT).map(Number);

/** Two decimals are plenty. */
const d2 = v => Math.round(v * 100) / 100;

/** The icon at `n` px, in that many pixels (viewBox = the size). */
function svg(n) {
  const { page: [L, T, R, B], fold: F, rad, mark: [mx, my, m], band: [by, bh, bi], text } = LAYOUT[n];
  const w = 1;                                   // the outline: one pixel at every size
  const big = n >= 64;
  const q = Math.SQRT2 - 1;
  const pagePath = (i) => {
    // the page inset by i px (0: its outline; w: its paper), its top right corner cut off at 45° for the fold
    const l = L + i, t = T + i, b = B - i, rr = R - i, fo = d2(F + i * q), rd = Math.max(0, rad - i);
    return `M${l + rd},${t} H${R - fo} L${rr},${T + fo} V${b - rd}` + (rd ? ` Q${rr},${b} ${rr - rd},${b}` : '') +
      ` H${l + rd}` + (rd ? ` Q${l},${b} ${l},${b - rd}` : '') + ` V${t + rd}` + (rd ? ` Q${l},${t} ${l + rd},${t}` : '') + ' Z';
  };
  // the fold's flap, the corner turned down: its outline, then its paper (inset by w)
  const flap = `M${R - F},${T} V${T + F} H${R} Z`;
  const flapIn = `M${R - F + w},${d2(T + w * (1 + Math.SQRT2))} V${T + F - w} H${d2(R - w * (1 + Math.SQRT2))} Z`;
  // PhotoPane's mark (app-icon.svg): a filled square in front of an outlined one, in the tile's colour
  let mark;
  if (n <= 24) mark = `<rect x="${mx}" y="${my}" width="${m}" height="${m}" rx="${n >= 20 ? 1 : 0}" fill="${INK}"/>`;
  else {
    const front = d2(m * 0.75), back = d2(m * 0.672), off = d2(m * 0.328), sw = d2(Math.max(1, m * 0.084));
    mark = `<rect x="${mx + off}" y="${my + off}" width="${back}" height="${back}" rx="${d2(back * 0.223)}" fill="none" stroke="${INK}" stroke-opacity="0.55" stroke-width="${sw}"/>` +
      `<rect x="${mx}" y="${my}" width="${front}" height="${front}" rx="${d2(front * 0.225)}" fill="${INK}"/>`;
  }
  // the label: a band in the app's accent near the bottom, PSD on it where it can be read
  const bx = L + bi, bw = R - bi - bx;
  const label = `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="${n >= 32 ? d2(Math.max(1, bh * 0.14)) : 0}" fill="${ACCENT}"/>` +
    (text ? `<text x="${bx + bw / 2}" y="${by + bh / 2}" dy="0.355em" text-anchor="middle" font-family="Segoe UI, Arial, Helvetica, sans-serif" font-weight="700" font-size="${text}" letter-spacing="${big ? d2(text * 0.03) : 0}" fill="#ffffff">PSD</text>` : '');
  const line = n >= 256 ? '#b2b2b9' : big ? '#9c9ca4' : '#86868e';
  const shadow = n >= 48
    ? `<filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="${big ? d2(n / 85) : 1}" stdDeviation="${big ? d2(n / 60) : 0.8}" flood-color="#000" flood-opacity="0.2"/></filter>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">
  <defs>${shadow}
    <linearGradient id="paper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f0f0f2"/></linearGradient>
  </defs>
  <!-- the page: its outline (a pixel of grey round it), then the paper -->
  <path d="${pagePath(0)}" fill="${line}"${shadow ? ' filter="url(#s)"' : ''}/>
  <path d="${pagePath(w)}" fill="url(#paper)"/>
  <!-- the folded corner -->
  <path d="${flap}" fill="${line}"/>
  <path d="${flapIn}" fill="#dcdce1"/>
  <!-- PhotoPane's mark -->
  ${mark}
  <!-- the PSD label -->
  ${label}
</svg>`;
}

/** An .ico of the given images: 32-bit bitmaps below 256 px (as Windows has always read them), a PNG at 256 px. */
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, e); head.writeUInt8(size >= 256 ? 0 : size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([head, ...images.map(i => i.data)]);
}

/** A 32-bit DIB for an .ico entry: BGRA rows bottom up, then the AND mask (set where fully transparent). */
function dib(size, rgba) {
  const hdr = Buffer.alloc(40);
  hdr.writeUInt32LE(40, 0); hdr.writeInt32LE(size, 4); hdr.writeInt32LE(size * 2, 8);
  hdr.writeUInt16LE(1, 12); hdr.writeUInt16LE(32, 14); hdr.writeUInt32LE(0, 16);
  const maskRow = Math.ceil(size / 32) * 4;
  hdr.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  const px = Buffer.alloc(size * size * 4), mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y++) {
    const dy = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4, d = (dy * size + x) * 4;
      px[d] = rgba[s + 2]; px[d + 1] = rgba[s + 1]; px[d + 2] = rgba[s]; px[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) mask[dy * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([hdr, px, mask]);
}

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { console.error('Playwright is needed: npm i --no-save playwright && npx playwright install chromium'); process.exit(1); }
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent('<!doctype html><body></body>');
const images = [];
for (const n of SIZES) {
  const src = svg(n);
  const { png, rgba } = await page.evaluate(async ({ src, n }) => {
    const img = new Image(n, n);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
    await img.decode();
    const c = document.createElement('canvas'); c.width = n; c.height = n;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, n, n);
    return { png: c.toDataURL('image/png').split(',')[1], rgba: Array.from(g.getImageData(0, 0, n, n).data) };
  }, { src, n });
  const pngBuf = Buffer.from(png, 'base64');
  if (PREVIEW) { fs.mkdirSync(PREVIEW, { recursive: true }); fs.writeFileSync(path.join(PREVIEW, `psd-${n}.png`), pngBuf); }
  images.push({ size: n, data: n >= 256 ? pngBuf : dib(n, rgba) });
}
await browser.close();
fs.writeFileSync(path.join(HERE, 'psd-file.ico'), ico(images));
fs.writeFileSync(path.join(HERE, 'psd-file.svg'), svg(256) + '\n');
console.log(`psd-file.ico (${SIZES.join(', ')} px) and psd-file.svg written`);
