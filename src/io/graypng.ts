/** A PNG of one grey channel, 8 bits deep: what a canvas writes always has colour channels. */
import { crc32 } from './resolution';

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(12 + data.length), dv = new DataView(b.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i);
  b.set(data, 8);
  dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
  return b;
}

/** `gray`: w × h values from 0 (black) to 255 (white), row by row. */
export async function grayPng(gray: Uint8Array, w: number, h: number): Promise<Uint8Array<ArrayBuffer>> {
  const { deflate } = await import('pako');
  const head = new Uint8Array(13), dv = new DataView(head.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  // (8 bits, grey without alpha; the three after them have one value only)
  head[8] = 8;
  // each row starts with how it is filtered: 0, not at all
  const rows = new Uint8Array((w + 1) * h);
  for (let y = 0; y < h; y++) rows.set(gray.subarray(y * w, (y + 1) * w), y * (w + 1) + 1);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflate(rows, { level: 1 })), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
