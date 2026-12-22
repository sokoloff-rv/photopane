// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas, standInSize } from '../helpers/fakecanvas';
import { exifSegment, jfifSegment, jpegOf, findExif, readExifSegment } from '../helpers/exif';
import { readPpi } from '../../src/io/resolution';
import { BATCH_DEFAULTS, BatchAi, BatchItem, BatchOps, BatchOutput, BatchSource, batchOps, outFolderName, processImage, runBatch } from '../../src/io/batch';

/**
 * The batch with its files, its folder and its AI steps stood in for: a "file" is a few bytes, decoding gives a
 * picture of 40 × 30 (or fails for a file that starts with BAD), and encoding gives a stand-in file of the format.
 */
beforeAll(() => {
  installFakeCanvas();
  (globalThis as any).createImageBitmap = async (blob: Blob) => {
    const b = new Uint8Array(await blob.arrayBuffer());
    if (b[0] === 0x42 && b[1] === 0x41 && b[2] === 0x44) throw new Error('decode');
    return { width: 40, height: 30, close() {} };
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const OPS: BatchOps = { ...BATCH_DEFAULTS, resize: false };
const bytes = (s: string) => new TextEncoder().encode(s);

function source(names: string[], o: { data?: (name: string) => Uint8Array; existing?: string[]; failWrite?: (name: string) => boolean } = {}) {
  const written: { name: string; data: Uint8Array }[] = [];     // into the separate folder
  const overwritten: { item: string; name: string }[] = [];     // over the originals
  const read: string[] = [];
  const items: BatchItem[] = names.map(name => ({
    name,
    read: async () => { read.push(name); return o.data?.(name) ?? bytes('picture ' + name); },
    write: async (_data, outName) => { if (o.failWrite?.(outName)) throw new Error('disk full'); overwritten.push({ item: name, name: outName }); },
  }));
  const taken = new Set((o.existing ?? []).map(n => n.toLowerCase()));
  const out: BatchOutput = {
    taken: async name => taken.has(name.toLowerCase()),
    write: async (data, name) => { if (o.failWrite?.(name)) throw new Error('disk full'); written.push({ name, data }); taken.add(name.toLowerCase()); },
  };
  const src: BatchSource = { kind: 'folder', folder: 'Photos', items, outLabel: 'Photos (Processed)', openOutput: async () => out };
  return { src, out, written, overwritten, read };
}
const never = () => false;
const names = (w: { name: string }[]) => w.map(x => x.name);

describe('batch: file names in the separate folder', () => {
  it('keeps a file\'s name in its own format, the extension as it was spelled', async () => {
    const s = source(['IMG_1.JPG', 'photo.jpeg', 'art.png', 'pic.webp']);
    const r = await runBatch(s.src, OPS, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['IMG_1.JPG', 'photo.jpeg', 'art.png', 'pic.webp']);
    expect(r).toEqual({ done: 4, errors: [], stopped: false });
  });

  it('gives a converted file the extension of its format', async () => {
    const s = source(['a.png', 'b.webp', 'c.jpg', 'd.gif', 'e.bmp']);
    await runBatch(s.src, { ...OPS, format: 'jpeg' }, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg', 'e.jpg']);
  });

  it('saves GIF and BMP as PNG when the format is kept', async () => {
    const s = source(['anim.gif', 'old.BMP']);
    await runBatch(s.src, OPS, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['anim.png', 'old.png']);
    expect(s.written[0].data[0]).toBe(0x89);
  });

  it('never writes two results under one name: « (2)», « (3)» are added', async () => {
    const s = source(['a.jpg', 'a.png', 'A.webp', 'b.png']);
    await runBatch(s.src, { ...OPS, format: 'jpeg' }, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['a.jpg', 'a (2).jpg', 'A (3).jpg', 'b.jpg']);
  });

  it('does not write over the results of an earlier run', async () => {
    const s = source(['a.jpg', 'b.jpg'], { existing: ['a.jpg', 'a (2).jpg', 'B.JPG'] });
    await runBatch(s.src, OPS, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['a (3).jpg', 'b (2).jpg']);
  });

  it('names the folder after the picked one, or plainly for picked files', () => {
    expect(outFolderName({ kind: 'folder', folder: 'Photos' }, 'Processed')).toBe('Photos (Processed)');
    expect(outFolderName({ kind: 'files', folder: 'Photos' }, 'Processed')).toBe('Processed');
  });
});

describe('batch: over the originals', () => {
  it('writes each file under its own name, in its own format whatever format is chosen', async () => {
    const s = source(['a.jpg', 'b.png']);
    const r = await runBatch(s.src, { ...OPS, overwrite: true, format: 'webp' }, null, () => {}, never);
    expect(s.overwritten).toEqual([{ item: 'a.jpg', name: 'a.jpg' }, { item: 'b.png', name: 'b.png' }]);
    expect(r.done).toBe(2);
  });

  it('refuses GIF and BMP, which would become new files, and goes on', async () => {
    const s = source(['a.gif', 'b.jpg', 'c.bmp']);
    const r = await runBatch(s.src, { ...OPS, overwrite: true }, null, () => {}, never);
    expect(s.overwritten).toEqual([{ item: 'b.jpg', name: 'b.jpg' }]);
    expect(s.read).toEqual(['b.jpg']);
    expect(r.errors.map(e => e.name)).toEqual(['a.gif', 'c.bmp']);
    expect(r.stopped).toBe(false);
  });
});

describe('batch: errors', () => {
  it('lists a file that cannot be read as a picture and goes on with the next', async () => {
    const s = source(['a.jpg', 'broken.jpg', 'c.jpg'], { data: n => bytes(n === 'broken.jpg' ? 'BAD' : 'ok') });
    const r = await runBatch(s.src, OPS, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['a.jpg', 'c.jpg']);
    expect(r.done).toBe(2);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].name).toBe('broken.jpg');
    expect(r.stopped).toBe(false);
  });

  it('lists a result that could not be written and goes on, when nothing is paid for', async () => {
    const s = source(['a.jpg', 'b.jpg', 'c.jpg'], { failWrite: n => n === 'b.jpg' });
    const r = await runBatch(s.src, OPS, s.out, () => {}, never);
    expect(names(s.written)).toEqual(['a.jpg', 'c.jpg']);
    expect(r.errors.map(e => e.name)).toEqual(['b.jpg']);
    expect(r.errors[0].message).toContain('disk full');
    expect(r.stopped).toBe(false);
  });

  it('stops at the first result it cannot write when a cloud service is paid for each file', async () => {
    const sent: number[] = [];
    const ai: BatchAi = { enhance: async c => c, upscale: async c => { sent.push(c.width); return c; }, matte: async c => c };
    const s = source(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'], { failWrite: n => n === 'b.jpg' });
    const r = await runBatch(s.src, { ...OPS, upscale: true, upscaleEngine: 'topaz' }, s.out, () => {}, never, ai);
    expect(names(s.written)).toEqual(['a.jpg']);
    expect(sent).toHaveLength(2);
    expect(s.read).toEqual(['a.jpg', 'b.jpg']);
    expect(r.errors.map(e => e.name)).toEqual(['b.jpg']);
    expect(r.stopped).toBe(true);
  });

  it('an error that every file would meet (the service refusing the key) stops the batch', async () => {
    const ai: BatchAi = { enhance: async c => c, upscale: async () => { throw Object.assign(new Error('bad key'), { everyFile: true }); }, matte: async c => c };
    const s = source(['a.jpg', 'b.jpg', 'c.jpg']);
    const r = await runBatch(s.src, { ...OPS, upscale: true, upscaleEngine: 'recraft' }, s.out, () => {}, never, ai);
    expect(s.written).toEqual([]);
    expect(s.read).toEqual(['a.jpg']);
    expect(r.errors).toEqual([{ name: 'a.jpg', message: 'bad key' }]);
    expect(r.stopped).toBe(true);
  });
});

describe('batch: cancelling', () => {
  it('stops before the next file', async () => {
    const s = source(['a.jpg', 'b.jpg', 'c.jpg']);
    let cancelled = false;
    const seen: string[] = [];
    const r = await runBatch(s.src, OPS, s.out, (_i, _n, name) => { seen.push(name); if (name === 'b.jpg') cancelled = true; }, () => cancelled);
    // (b.jpg was announced, then cancelled while it was made: not written)
    expect(names(s.written)).toEqual(['a.jpg']);
    expect(s.read).toEqual(['a.jpg', 'b.jpg']);
    expect(r).toEqual({ done: 1, errors: [], stopped: true });
    expect(seen).toEqual(['a.jpg', 'b.jpg', '']);
  });

  it('writes nothing for a file whose AI step gave up, and lists no error for it', async () => {
    let cancelled = false, calls = 0;
    const ai: BatchAi = { enhance: async c => c, upscale: async c => { if (++calls === 2) { cancelled = true; return null; } return c; }, matte: async c => c };
    const s = source(['a.jpg', 'b.jpg', 'c.jpg']);
    const r = await runBatch(s.src, { ...OPS, upscale: true }, s.out, () => {}, () => cancelled, ai);
    expect(names(s.written)).toEqual(['a.jpg']);
    expect(calls).toBe(2);
    expect(r).toEqual({ done: 1, errors: [], stopped: true });
  });

  it('writes nothing for a file whose cloud request came back after Cancel, and sends no more', async () => {
    let cancelled = false, calls = 0;
    // (the request cancelled too late: its answer still comes)
    const ai: BatchAi = { enhance: async c => c, upscale: async c => c, matte: async c => { calls++; cancelled = true; return c; } };
    for (const overwrite of [false, true]) {
      cancelled = false; calls = 0;
      const s = source(['a.png', 'b.png']);
      const r = await runBatch(s.src, { ...OPS, overwrite, removeBg: true, bgEngine: 'recraft' }, overwrite ? null : s.out, () => {}, () => cancelled, ai);
      expect(s.written).toEqual([]);
      expect(s.overwritten).toEqual([]);
      expect(calls).toBe(1);
      expect(r).toEqual({ done: 0, errors: [], stopped: true });
    }
  });

  it('writes nothing for a file cancelled while a free name for it was looked for in the folder', async () => {
    let cancelled = false;
    const s = source(['a.jpg', 'b.jpg'], { existing: ['a.jpg'] });
    const taken = s.out.taken;
    // (the folder answers slowly, and Cancel is pressed meanwhile)
    s.out.taken = async name => { await new Promise(r => setTimeout(r, 20)); cancelled = true; return taken(name); };
    const r = await runBatch(s.src, OPS, s.out, () => {}, () => cancelled);
    expect(s.written).toEqual([]);
    expect(r).toEqual({ done: 0, errors: [], stopped: true });
  });

  it('an error of the file being made when Cancel is pressed is not listed', async () => {
    let cancelled = false;
    const ai: BatchAi = { enhance: async c => c, upscale: async () => { cancelled = true; throw new Error('aborted'); }, matte: async c => c };
    const s = source(['a.jpg', 'b.jpg']);
    const r = await runBatch(s.src, { ...OPS, upscale: true }, s.out, () => {}, () => cancelled, ai);
    expect(r).toEqual({ done: 0, errors: [], stopped: true });
  });

  it('reports the progress of every file and the end', async () => {
    const s = source(['a.jpg', 'b.jpg']);
    const seen: [number, number, string][] = [];
    await runBatch(s.src, OPS, s.out, (i, n, name) => seen.push([i, n, name]), never);
    expect(seen).toEqual([[0, 2, 'a.jpg'], [1, 2, 'b.jpg'], [2, 2, '']]);
  });
});

describe('batch: one picture', () => {
  it('makes the long side the asked size, only reducing unless asked to enlarge', async () => {
    const size = async (ops: Partial<BatchOps>) => standInSize((await processImage(bytes('x'), 'a.png', { ...OPS, resize: true, ...ops })).data);
    expect(await size({ long: 20 })).toEqual({ w: 20, h: 15 });
    expect(await size({ long: 80 })).toEqual({ w: 40, h: 30 });
    expect(await size({ long: 80, enlarge: true })).toEqual({ w: 80, h: 60 });
    expect(await size({ long: 40 })).toEqual({ w: 40, h: 30 });
  });

  it('runs the AI steps in order, upscaling first, and uses their results', async () => {
    const order: string[] = [];
    const ai: BatchAi = {
      enhance: async c => { order.push(`enhance ${c.width}`); return c; },
      upscale: async c => { order.push(`upscale ${c.width}`); const u = document.createElement('canvas'); u.width = c.width * 2; u.height = c.height * 2; return u; },
      matte: async c => { order.push(`matte ${c.width}`); return c; },
    };
    const r = await processImage(bytes('x'), 'a.png', { ...OPS, upscale: true, removeBg: true }, ai);
    expect(order).toEqual(['upscale 40', 'matte 80']);
    expect(standInSize(r.data)).toEqual({ w: 80, h: 60 });
  });

  it('enhances the quality first, at the picture\'s own size, and the other steps work on its result', async () => {
    const order: string[] = [];
    const enhanced = document.createElement('canvas');
    enhanced.width = 40; enhanced.height = 30;
    const ai: BatchAi = {
      enhance: async c => { order.push(`enhance ${c.width}×${c.height}`); return enhanced; },
      upscale: async c => { order.push(`upscale ${c === enhanced}`); return c; },
      matte: async c => { order.push(`matte ${c === enhanced}`); return c; },
    };
    const r = await processImage(bytes('x'), 'a.png', { ...OPS, enhance: true, removeBg: true }, ai);
    expect(order).toEqual(['enhance 40×30', 'matte true']);
    expect(standInSize(r.data)).toEqual({ w: 40, h: 30 });
    // (the window offers one of the two; given both, the enhancement goes first)
    order.length = 0;
    await processImage(bytes('x'), 'a.png', { ...OPS, enhance: true, upscale: true }, ai);
    expect(order).toEqual(['enhance 40×30', 'upscale true']);
    // without the step it is not called
    order.length = 0;
    await processImage(bytes('x'), 'a.png', OPS, ai);
    expect(order).toEqual([]);
  });

  it('a cancelled enhancement leaves the file, and a cloud one stops the batch at a result it cannot write', async () => {
    let cancelled = false;
    const s = source(['a.jpg', 'b.jpg', 'c.jpg']);
    const stops: BatchAi = { enhance: async () => { cancelled = true; return null; }, upscale: async c => c, matte: async c => c };
    const r = await runBatch(s.src, { ...OPS, enhance: true }, s.out, () => {}, () => cancelled, stops);
    expect([r.done, r.errors, r.stopped, s.written]).toEqual([0, [], true, []]);

    const sent: string[] = [];
    const paid: BatchAi = { enhance: async c => { sent.push('x'); return c; }, upscale: async c => c, matte: async c => c };
    const f = source(['a.jpg', 'b.jpg', 'c.jpg'], { failWrite: n => n === 'a.jpg' });
    const cloud = await runBatch(f.src, { ...OPS, enhance: true, enhanceEngine: 'recraft' }, f.out, () => {}, never, paid);
    expect([sent.length, cloud.stopped]).toEqual([1, true]);
    // (a local model costs nothing: the batch goes on to the other files)
    const g = source(['a.jpg', 'b.jpg', 'c.jpg'], { failWrite: n => n === 'a.jpg' });
    const local = await runBatch(g.src, { ...OPS, enhance: true, enhanceEngine: 'localPhoto' }, g.out, () => {}, never, paid);
    expect([local.done, local.stopped]).toEqual([2, false]);
  });

  it('keeps the resolution the file states, 72 when it states none', async () => {
    const withDensity = jpegOf(jfifSegment(300));
    expect(readPpi((await processImage(withDensity, 'a.jpg', OPS)).data.buffer as ArrayBuffer)).toBe(300);
    expect(readPpi((await processImage(bytes('x'), 'a.jpg', OPS)).data.buffer as ArrayBuffer)).toBe(72);
    expect(readPpi((await processImage(withDensity, 'a.jpg', { ...OPS, format: 'png' })).data.buffer as ArrayBuffer)).toBe(300);
  });

  it('keeps a JPEG\'s metadata, without its thumbnail, unless told not to', async () => {
    const src = jpegOf(exifSegment({ ppi: 240, orientation: 6 }));
    const kept = findExif((await processImage(src, 'a.jpg', OPS)).data);
    expect(kept).not.toBeNull();
    const r = readExifSegment(kept!);
    expect([r.make, r.orientation, r.nextIfd, r.ppi]).toEqual(['PhotoPane Test Camera', 1, 0, 240]);
    expect(findExif((await processImage(src, 'a.jpg', { ...OPS, keepExif: false })).data)).toBeNull();
    // (another format has no place for it)
    expect((await processImage(src, 'a.jpg', { ...OPS, format: 'png' })).name).toBe('a.png');
  });
});

describe('batch: remembered options', () => {
  it('fills in the defaults', () => {
    const o = batchOps(undefined);
    expect(o).toMatchObject({ resize: true, long: 2000, format: 'same', quality: 90, overwrite: false, scale: 2, upscaleEngine: 'local' });
    expect(['local', 'localFast']).toContain(o.bgEngine);
  });

  it('takes the long side from the frame an earlier version kept', () => {
    const o = batchOps({ maxW: 1600, maxH: 1200 }) as BatchOps & Record<string, unknown>;
    expect(o.long).toBe(1600);
    expect('maxW' in o || 'maxH' in o).toBe(false);
    expect(batchOps({ maxW: 1600, long: 900 }).long).toBe(900);
  });

  it('puts right what it cannot use', () => {
    const o = batchOps({ scale: 3, upscaleEngine: 'gone', bgEngine: 'gone', long: 4 });
    expect(o.scale).toBe(2);
    expect(o.upscaleEngine).toBe('local');
    expect(['local', 'localFast']).toContain(o.bgEngine);
    expect(o.long).toBe(2000);
    expect(batchOps({ scale: 4 }).scale).toBe(4);
  });

  it('a long side or quality the window cannot give, or an option of the wrong kind, is the default', () => {
    // (4294967297 px wraps around to 1 px in a canvas)
    for (const long of [4294967297, 30001, 15, 1600.5, NaN, Infinity, '2000', null]) expect(batchOps({ long }).long, String(long)).toBe(2000);
    for (const quality of [1e9, 9, 101, 85.5, NaN, '90']) expect(batchOps({ quality }).quality, String(quality)).toBe(90);
    expect(batchOps({ long: 16, quality: 10 })).toMatchObject({ long: 16, quality: 10 });
    expect(batchOps({ long: 30000, quality: 100 })).toMatchObject({ long: 30000, quality: 100 });
    expect(batchOps({ maxW: 4294967297 }).long).toBe(2000);
    const o = batchOps({ resize: 'yes', overwrite: 1, enlarge: 'true', keepExif: 0, format: 'exe', adjust: 5, scale: '4' });
    expect(o).toMatchObject({ resize: true, overwrite: false, enlarge: false, keepExif: true, format: 'same', adjust: '', scale: 2 });
  });

  it('refuses a long side it cannot make, and writes nothing over the original', async () => {
    const s = source(['a.png', 'b.png']);
    const r = await runBatch(s.src, { ...OPS, resize: true, enlarge: true, overwrite: true, long: 4294967297 }, null, () => {}, never);
    expect(s.overwritten).toEqual([]);
    expect([r.done, r.errors.map(e => e.name)]).toEqual([0, ['a.png', 'b.png']]);
    expect(r.errors[0].message).toMatch(/4294967297/);
    await expect(processImage(bytes('x'), 'a.png', { ...OPS, resize: true, long: 0.5 })).rejects.toThrow();
    // (without resizing the long side is not used)
    expect(standInSize((await processImage(bytes('x'), 'a.png', { ...OPS, resize: false, long: 4294967297 })).data)).toEqual({ w: 40, h: 30 });
  });

  it('Enhance quality is off until chosen, with a local model; with Upscale chosen too, Upscale stays', () => {
    expect(batchOps(undefined)).toMatchObject({ enhance: false, enhanceEngine: 'local' });
    expect(batchOps({ enhance: true, enhanceEngine: 'bria' })).toMatchObject({ enhance: true, enhanceEngine: 'bria', upscale: false });
    expect(batchOps({ enhance: true, enhanceEngine: 'gone' }).enhanceEngine).toBe('local');
    expect(batchOps({ enhance: true, upscale: true })).toMatchObject({ enhance: false, upscale: true });
  });

  it('a service that is gone, or is in the desktop app only, gives way to the local model', () => {
    const saved = { enhanceEngine: 'topaz', upscaleEngine: 'stability', bgEngine: 'stability' };
    expect(batchOps(saved)).toMatchObject({ enhanceEngine: 'local', upscaleEngine: 'local', bgEngine: 'localFast' });
    (window as any).__TAURI_INTERNALS__ = {};
    try { expect(batchOps(saved)).toMatchObject({ enhanceEngine: 'topaz', upscaleEngine: 'local', bgEngine: 'localFast' }); } finally { delete (window as any).__TAURI_INTERNALS__; }
  });
});
