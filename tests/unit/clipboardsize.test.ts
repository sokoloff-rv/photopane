// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crc32 } from 'node:zlib';

/** PhotoPane's own clipboard (what Copy kept), the only part of the app these functions use. */
const fakeApp = vi.hoisted(() => ({ clipboard: null as null | { canvas: { width: number; height: number } } }));
vi.mock(import('../../src/app'), async orig => ({ ...await orig(), app: fakeApp as any }));
const { pngSize, clipboardImageSize, clipboardImageSizeQuietly, readClipboardImage, writeClipboard, desktopClipboardHeld } = await import('../../src/io/files');

/** The start of a PNG file of w × h: the signature and its IHDR chunk. */
function pngHead(w: number, h: number): Uint8Array {
  const out = new Uint8Array(33), dv = new DataView(out.buffer);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  dv.setUint32(8, 13);
  out.set([...'IHDR'].map(c => c.charCodeAt(0)), 12);
  dv.setUint32(16, w); dv.setUint32(20, h);
  out.set([8, 6, 0, 0, 0], 24);
  dv.setUint32(29, crc32(out.subarray(12, 29)));
  return out;
}
const png = (w: number, h: number) => new Blob([pngHead(w, h) as BlobPart, new Uint8Array(40) as BlobPart], { type: 'image/png' });

/**
 * The browser's side: what the permission query answers ('throws' as in Safari and Firefox, which know no such
 * permission), and what the system clipboard holds (pictures, text, 'nothing' at all, or 'denied': reading it fails).
 * Counts the reads.
 */
function browser(o: { permission?: PermissionState | 'throws'; holds?: Blob | 'text' | 'nothing' | 'denied'; api?: boolean }) {
  const reads = { n: 0 };
  const item = (b: Blob) => ({ types: [b.type], getType: async () => b });
  const clipboard = o.api === false ? undefined : {
    read: vi.fn(async () => {
      reads.n++;
      if (o.holds === 'denied') throw new DOMException('Read permission denied.', 'NotAllowedError');
      if (o.holds === 'nothing') return [];
      return o.holds === 'text' || !o.holds ? [item(new Blob(['words'], { type: 'text/plain' }))] : [item(new Blob(['words'], { type: 'text/plain' })), item(o.holds)];
    }),
  };
  const permissions = {
    query: vi.fn(async (d: { name: string }) => {
      if (o.permission === 'throws' || d.name !== 'clipboard-read') throw new TypeError('Type error');
      return { state: o.permission ?? 'prompt' };
    }),
  };
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  Object.defineProperty(navigator, 'permissions', { value: permissions, configurable: true });
  return reads;
}

/**
 * Something w × h copied in PhotoPane (its own copy), and how its write into the system clipboard went: 'done', 'refused'
 * (as WebKit may refuse it) or 'pending' (still under way). Call before browser(), which replaces the clipboard.
 */
async function copy(w: number, h: number, write: 'done' | 'refused' | 'pending') {
  const canvas = { width: w, height: h, toBlob: (f: (b: Blob) => void) => f(new Blob()) };
  fakeApp.clipboard = { canvas };
  vi.stubGlobal('ClipboardItem', class { constructor(readonly items: unknown) {} });
  const clipboard = {
    write: async () => {
      if (write === 'refused') throw new DOMException('The request is not allowed by the user agent.', 'NotAllowedError');
      if (write === 'pending') await new Promise(() => {});
    },
  };
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
  const done = writeClipboard(canvas as unknown as HTMLCanvasElement);
  if (write !== 'pending') await done;
}

afterEach(() => { fakeApp.clipboard = null; vi.unstubAllGlobals(); });

describe('the size in a PNG header', () => {
  it('is read from the IHDR chunk', () => {
    expect(pngSize(pngHead(250, 40))).toEqual({ w: 250, h: 40 });
    expect(pngSize(pngHead(30000, 16384))).toEqual({ w: 30000, h: 16384 });
    // (24 bytes are enough)
    expect(pngSize(pngHead(7, 3).subarray(0, 24))).toEqual({ w: 7, h: 3 });
    // (a view into a larger buffer)
    const big = new Uint8Array(100);
    big.set(pngHead(640, 480), 10);
    expect(pngSize(big.subarray(10))).toEqual({ w: 640, h: 480 });
  });

  it('is null for anything else: another format, a cut header, another first chunk, a zero side', () => {
    expect(pngSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(40).fill(0)]))).toBeNull();
    expect(pngSize(pngHead(250, 40).subarray(0, 23))).toBeNull();
    const other = pngHead(250, 40); other.set([...'IDAT'].map(c => c.charCodeAt(0)), 12);
    expect(pngSize(other)).toBeNull();
    expect(pngSize(pngHead(0, 40))).toBeNull();
    expect(pngSize(pngHead(250, 0))).toBeNull();
  });
});

describe('the clipboard picture\'s size when File → New opens', () => {
  it('is read where reading is allowed already (Chromium), from the PNG header without decoding it', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const reads = browser({ permission: 'granted', holds: png(250, 40) });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 250, h: 40 });
    expect(reads.n).toBe(1);
    expect(decode).not.toHaveBeenCalled();
  });

  it('is not read where reading would ask the user: not allowed yet (Chromium), or no such permission (Safari, the WebKit apps, Firefox)', async () => {
    for (const permission of ['prompt', 'throws'] as const) {
      const reads = browser({ permission, holds: png(250, 40) });
      expect(await clipboardImageSizeQuietly(), permission).toBe('ask');
      expect(reads.n, permission).toBe(0);
    }
  });

  it('where the user has blocked reading it, is the size of PhotoPane\'s own copy (what Edit → Paste takes), else none', async () => {
    const reads = browser({ permission: 'denied', holds: png(250, 40) });
    expect(await clipboardImageSizeQuietly()).toBeNull();
    fakeApp.clipboard = { canvas: { width: 50, height: 40 } };
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
    expect(reads.n).toBe(0);
  });

  it('is none when the clipboard holds no picture and PhotoPane\'s own copy had reached it (something copied since replaced it); the copy\'s size when it never had', async () => {
    await copy(50, 40, 'done');
    browser({ permission: 'granted', holds: 'text' });
    expect(await clipboardImageSizeQuietly()).toBeNull();
    await copy(60, 30, 'refused');
    browser({ permission: 'granted', holds: 'text' });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 60, h: 30 });
  });

  it('is the size of PhotoPane\'s own copy when the clipboard holds nothing at all, even once the copy had reached it', async () => {
    await copy(50, 40, 'done');
    browser({ permission: 'granted', holds: 'nothing' });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
  });

  it('is the size of PhotoPane\'s own copy while it is still being written into the clipboard, which is not read (it holds what was copied before)', async () => {
    await copy(50, 40, 'pending');
    const reads = browser({ permission: 'granted', holds: png(250, 40) });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
    expect(reads.n).toBe(0);
  });

  it('is left to a click when reading fails after all (a page without the focus)', async () => {
    browser({ permission: 'granted', holds: 'denied' });
    expect(await clipboardImageSizeQuietly()).toBe('ask');
  });

  it('in a browser without the clipboard API, is the size of PhotoPane\'s own copy, else none', async () => {
    browser({ api: false });
    expect(await clipboardImageSizeQuietly()).toBeNull();
    fakeApp.clipboard = { canvas: { width: 50, height: 40 } };
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
  });

  it('decodes a picture that is not a PNG', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 120, height: 90, close })));
    browser({ permission: 'granted', holds: new Blob([new Uint8Array(64) as BlobPart], { type: 'image/jpeg' }) });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 120, h: 90 });
    expect(close).toHaveBeenCalled();
  });
});

describe('the clipboard picture\'s size on a click of the Clipboard preset', () => {
  it('reads the system clipboard whatever the permission says (the browser asks the user itself)', async () => {
    const reads = browser({ permission: 'throws', holds: png(1366, 768) });
    expect(await clipboardImageSize()).toEqual({ w: 1366, h: 768 });
    expect(reads.n).toBe(1);
  });

  it('asks for the clipboard straight from the click, with nothing awaited before (Safari refuses otherwise)', () => {
    const reads = browser({ permission: 'throws', holds: png(10, 10) });
    void clipboardImageSize();
    expect(reads.n).toBe(1);
  });

  it('takes PhotoPane\'s own copy when the system clipboard cannot be read, as Edit → Paste does', async () => {
    fakeApp.clipboard = { canvas: { width: 50, height: 40 } };
    browser({ permission: 'throws', holds: 'denied' });
    expect(await clipboardImageSize()).toEqual({ w: 50, h: 40 });
  });

  it('is none when the clipboard was read and neither holds a picture', async () => {
    browser({ permission: 'throws', holds: 'text' });
    expect(await clipboardImageSize()).toBeNull();
  });

  it('is none when the clipboard holds no picture and PhotoPane\'s own copy had reached it; the copy\'s size when it never had, as Edit → Paste', async () => {
    await copy(50, 40, 'done');
    browser({ permission: 'throws', holds: 'text' });
    expect(await clipboardImageSize()).toBeNull();
    await copy(60, 30, 'refused');
    browser({ permission: 'throws', holds: 'text' });
    expect(await clipboardImageSize()).toEqual({ w: 60, h: 30 });
  });

  it('is the size of PhotoPane\'s own copy when the clipboard holds nothing at all, or while the copy is still being written there (the clipboard not read)', async () => {
    await copy(50, 40, 'done');
    browser({ permission: 'throws', holds: 'nothing' });
    expect(await clipboardImageSize()).toEqual({ w: 50, h: 40 });
    await copy(60, 30, 'pending');
    const reads = browser({ permission: 'throws', holds: png(250, 40) });
    expect(await clipboardImageSize()).toEqual({ w: 60, h: 30 });
    expect(reads.n).toBe(0);
  });

  it('tells a refused read (the Paste button dismissed, reading blocked) from an empty clipboard', async () => {
    browser({ permission: 'throws', holds: 'denied' });
    expect(await clipboardImageSize()).toBe('refused');
  });
});

describe('the picture Edit → Paste and New from Clipboard take', () => {
  const bitmaps = () => vi.stubGlobal('createImageBitmap', vi.fn(async (c: unknown) => ({ of: c })));

  it('with the system clipboard holding no picture: none once PhotoPane\'s own copy had reached it, as text copied elsewhere since replaced it', async () => {
    bitmaps();
    await copy(50, 40, 'done');
    browser({ holds: 'text' });
    expect(await readClipboardImage()).toBeNull();
  });

  it('with the system clipboard holding no picture: PhotoPane\'s own copy when it never reached it (its write refused, or still under way)', async () => {
    bitmaps();
    for (const write of ['refused', 'pending'] as const) {
      await copy(50, 40, write);
      browser({ holds: 'text' });
      expect(await readClipboardImage(), write).toEqual({ of: fakeApp.clipboard!.canvas });
    }
    // (one copied after another that had reached it)
    await copy(50, 40, 'done');
    await copy(60, 30, 'refused');
    browser({ holds: 'text' });
    expect(await readClipboardImage()).toEqual({ of: fakeApp.clipboard!.canvas });
  });

  it('PhotoPane\'s own copy when the system clipboard holds nothing at all, even once the copy had reached it', async () => {
    bitmaps();
    await copy(50, 40, 'done');
    browser({ holds: 'nothing' });
    expect(await readClipboardImage()).toEqual({ of: fakeApp.clipboard!.canvas });
    // (and none with no copy of its own)
    fakeApp.clipboard = null;
    expect(await readClipboardImage()).toBeNull();
  });

  it('PhotoPane\'s own copy, not the picture copied before it, while the copy is still being written into the system clipboard', async () => {
    bitmaps();
    await copy(50, 40, 'pending');
    const reads = browser({ holds: png(250, 40) });
    expect(await readClipboardImage()).toEqual({ of: fakeApp.clipboard!.canvas });
    expect(reads.n).toBe(0);
  });

  it('PhotoPane\'s own copy where the system clipboard cannot be read, whether or not it had reached it', async () => {
    bitmaps();
    for (const write of ['done', 'refused'] as const) {
      await copy(50, 40, write);
      browser({ holds: 'denied' });
      expect(await readClipboardImage(), write).toEqual({ of: fakeApp.clipboard!.canvas });
    }
  });
});

/**
 * The desktop app, which reads the system clipboard itself (clipboard_image_size in main.rs): its answer, or 'fails'
 * (the command fails: the clipboard held by another program). Counts the commands sent; the page's own clipboard API is
 * there to show it is not used.
 */
function desktop(answer: unknown) {
  const sent: string[] = [];
  (window as any).__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      sent.push(cmd);
      if (answer === 'fails') throw 'clipboard occupied';
      return answer;
    },
  };
  const reads = browser({ permission: 'granted', holds: png(250, 40) });
  return { sent, reads };
}
const image = (width: number, height: number) => ({ kind: 'image', width, height });

describe('the desktop app\'s answer about the system clipboard', () => {
  afterEach(() => { delete (window as any).__TAURI_INTERNALS__; });

  it('is read as a picture and its size, text, or nothing', () => {
    expect(desktopClipboardHeld(image(250, 40))).toEqual({ held: 'image', size: { w: 250, h: 40 } });
    expect(desktopClipboardHeld({ kind: 'other' })).toEqual({ held: 'other' });
    expect(desktopClipboardHeld({ kind: 'nothing' })).toEqual({ held: 'nothing' });
  });

  it('is a picture of a size not known where the app could not decode it (or gave no usable size)', () => {
    for (const answer of [{ kind: 'image' }, image(0, 40), image(250, 0), image(-1, 40), image(2.5, 40), { kind: 'image', width: '250', height: '40' }]) {
      expect(desktopClipboardHeld(answer), JSON.stringify(answer)).toEqual({ held: 'image' });
    }
  });

  it('is taken as one that could not be read when it is none of these', () => {
    for (const answer of [null, undefined, 'image', 42, {}, { kind: 'text' }]) {
      expect(desktopClipboardHeld(answer), JSON.stringify(answer)).toEqual({ held: 'unread' });
    }
  });

  it('gives File → New the picture\'s size at once, without the page reading the clipboard', async () => {
    const { sent, reads } = desktop(image(1366, 768));
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 1366, h: 768 });
    expect(sent).toEqual(['clipboard_image_size']);
    expect(reads.n).toBe(0);
    expect(navigator.permissions.query).not.toHaveBeenCalled();
  });

  it('with no picture there: none, or PhotoPane\'s own copy where Edit → Paste takes it', async () => {
    // text: none once the copy had reached the clipboard (copied after it), the copy's size when it never had
    desktop({ kind: 'other' });
    expect(await clipboardImageSizeQuietly()).toBeNull();
    await copy(50, 40, 'done');
    desktop({ kind: 'other' });
    expect(await clipboardImageSizeQuietly()).toBeNull();
    await copy(60, 30, 'refused');
    desktop({ kind: 'other' });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 60, h: 30 });
    // nothing at all: the copy, even once it had reached the clipboard
    fakeApp.clipboard = null;
    desktop({ kind: 'nothing' });
    expect(await clipboardImageSizeQuietly()).toBeNull();
    await copy(50, 40, 'done');
    desktop({ kind: 'nothing' });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
  });

  it('where the clipboard could not be read: PhotoPane\'s own copy, else none', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    desktop('fails');
    expect(await clipboardImageSizeQuietly()).toBeNull();
    await copy(50, 40, 'done');
    desktop('fails');
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
    desktop({ kind: 'what' });
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
    vi.restoreAllMocks();
  });

  it('a picture there is taken over PhotoPane\'s own copy, as Edit → Paste takes it', async () => {
    await copy(50, 40, 'done');
    desktop(image(250, 40));
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 250, h: 40 });
  });

  it('a picture the app could not decode: its size is left to a click (which reads it through the page), also over PhotoPane\'s own copy', async () => {
    const { reads } = desktop({ kind: 'image' });
    expect(await clipboardImageSizeQuietly()).toBe('ask');
    expect(reads.n).toBe(0);
    await copy(50, 40, 'done');
    desktop({ kind: 'image' });
    expect(await clipboardImageSizeQuietly()).toBe('ask');
    // (the click then reads the page's clipboard, as in a browser)
    expect(await clipboardImageSize()).toEqual({ w: 250, h: 40 });
  });

  it('while PhotoPane\'s own copy is still being written into the clipboard: its size, the clipboard not read', async () => {
    await copy(50, 40, 'pending');
    const { sent } = desktop(image(250, 40));
    expect(await clipboardImageSizeQuietly()).toEqual({ w: 50, h: 40 });
    expect(sent).toEqual([]);
  });
});
