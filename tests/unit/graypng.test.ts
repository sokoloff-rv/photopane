// @vitest-environment happy-dom
import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { grayPng } from '../../src/io/graypng';
import { maskFile } from '../../src/ai/cloudservice';

/** The chunks of a PNG, each checked by its checksum, and its rows unpacked. */
function read(b: Uint8Array) {
  const dv = new DataView(b.buffer, b.byteOffset, b.length), chunks: Record<string, Uint8Array> = {};
  expect([...b.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let p = 8;
  for (; p < b.length; p += 12 + dv.getUint32(p)) {
    const size = dv.getUint32(p), name = String.fromCharCode(...b.subarray(p + 4, p + 8));
    expect(dv.getUint32(p + 8 + size), name).toBe(crc32(b.subarray(p + 4, p + 8 + size)));
    chunks[name] = b.subarray(p + 8, p + 8 + size);
  }
  expect(p).toBe(b.length);
  expect(Object.keys(chunks)).toEqual(['IHDR', 'IDAT', 'IEND']);
  return { head: [...chunks.IHDR], rows: new Uint8Array(inflateSync(chunks.IDAT)) };
}

describe('a PNG of one grey channel', () => {
  it('is 8 bits deep, grey without colour or alpha, and has every value in its place', async () => {
    const { head, rows } = read(await grayPng(new Uint8Array([0, 255, 128, 1, 2, 3]), 3, 2));
    expect(head).toEqual([0, 0, 0, 3, 0, 0, 0, 2, 8, 0, 0, 0, 0]);
    expect([...rows]).toEqual([0, 0, 255, 128, 0, 1, 2, 3]);
  });

  it('holds black and white only when it is a mask, though the browser shifts what is read from the canvas a little', async () => {
    const red = [0, 1, 254, 255, 255, 0], data = new Uint8ClampedArray(red.flatMap(v => [v, v, v, 255]));
    const file = await maskFile({ width: 3, height: 2, getContext: () => ({ getImageData: () => ({ data }) }) } as unknown as HTMLCanvasElement);
    expect(file.type).toBe('image/png');
    const { head, rows } = read(new Uint8Array(await file.arrayBuffer()));
    expect(head.slice(8, 10)).toEqual([8, 0]);
    expect([...rows]).toEqual([0, 0, 0, 255, 0, 255, 255, 0]);
  });

  it('is small for a large mask', async () => {
    const w = 4096, h = 3900, gray = new Uint8Array(w * h);
    for (let y = 1000; y < 2000; y++) gray.fill(255, y * w + 700, y * w + 3000);
    const png = await grayPng(gray, w, h), { head, rows } = read(png);
    expect(head.slice(0, 8)).toEqual([0, 0, 16, 0, 0, 0, 15, 60]);
    expect(png.length).toBeLessThan(300_000);
    expect([rows.length, rows[1000 * (w + 1) + 1 + 699], rows[1000 * (w + 1) + 1 + 700], rows[1999 * (w + 1) + 1 + 2999], rows[2000 * (w + 1) + 1 + 700]]).toEqual([(w + 1) * h, 0, 255, 255, 0]);
  });
});
