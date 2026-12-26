import { test as base, expect, type Page } from '@playwright/test';
import type { TestApi } from '../../src/testhooks';

declare global {
  interface Window { __photopane: TestApi }
}

/**
 * `app`: a page with the editor started, in English, with fresh settings, the test access ready
 * (window.__photopane, see src/testhooks.ts) and every request outside the dev server refused. A test fails if the
 * page throws an error it does not catch.
 */
export const test = base.extend<{ app: Page }>({
  app: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.route(u => /^https?:$/.test(u.protocol) && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname), r => r.abort());
    await page.addInitScript(() => { try { localStorage.setItem('pp.lang', 'en'); } catch { /* no storage */ } });
    await page.goto('/');
    await page.waitForFunction(() => !!window.__photopane);
    await use(page);
    expect(errors, 'errors thrown in the page').toEqual([]);
  },
});
export { expect };

export type Rgba = [number, number, number, number];

/** Within `tol` levels in every channel. */
export function expectColor(actual: number[], expected: number[], tol = 2, what = '') {
  const ok = actual.length === expected.length && actual.every((v, i) => Math.abs(v - expected[i]) <= tol);
  expect(ok, `${what} expected about [${expected}] (±${tol}), got [${actual}]`).toBe(true);
}

export const pixel = (page: Page, x: number, y: number, layer?: number) =>
  page.evaluate(([x, y, layer]) => window.__photopane.pixel(x as number, y as number, { layer }), [x, y, layer] as const) as Promise<Rgba>;

/** A picture read from the page. A plain array of its numbers takes seconds to come on a busy machine (each is packed by itself), a typed one no time. */
export type Pixels = { width: number; height: number; data: ArrayLike<number> };
/** The whole picture as shown (or a layer's own pixels), what waits for the next frame drawn. */
export const pixels = (page: Page, layer?: number) =>
  page.evaluate(async layer => { await window.__photopane.settle(); const p = window.__photopane.pixels({ layer }); return { width: p.width, height: p.height, data: p.data }; }, layer);

/** All there is of the current document, to compare with later: its size, layers with their pixels, masks, styles and texts, what is chosen and selected, guides, History, the unsaved mark and the view. */
export const everything = (page: Page) => page.evaluate(async () => {
  const pp = window.__photopane, d = pp.app.doc!, v = pp.app.viewport;
  await pp.settle();
  const px = (c: HTMLCanvasElement) => pp.base64(new Uint8Array(c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height).data.buffer));
  return {
    size: [d.width, d.height, d.scaleX, d.scaleY, d.ppi], unsaved: d.dirty, history: pp.history(), active: [d.activeId, d.editMask, [...d.picked]], guides: d.guides, view: [d.zoom, v.toScreen(0, 0)],
    layers: d.layers.map(l => ({ id: l.id, name: l.name, at: [l.x, l.y, l.canvas.width, l.canvas.height], px: px(l.canvas), mask: l.mask && [l.mask.x, l.mask.y, l.mask.w, l.mask.h, l.mask.enabled, px(l.mask.canvas)], effects: l.effects, text: l.text })),
    selection: d.selection && [d.selection.bounds, px(d.selection.mask)], shown: px(d.composite()),
  };
});

/** From now on the next picture read back (as a result is worked on) fails, as when memory runs out. */
export const failNextRead = (page: Page) => page.evaluate(() => {
  const p = CanvasRenderingContext2D.prototype, read = p.getImageData;
  p.getImageData = () => { p.getImageData = read; throw new RangeError('Array buffer allocation failed'); };
});

/** The largest and the mean difference between two pictures of the same size, over all channels. */
export function difference(a: Pixels, b: Pixels) {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let max = 0, sum = 0;
  for (let i = 0; i < a.data.length; i++) { const d = Math.abs(a.data[i] - b.data[i]); if (d > max) max = d; sum += d; }
  return { max, mean: sum / a.data.length };
}

/**
 * A synthetic test picture drawn in the page and encoded there: four flat quarters (red, green, blue, yellow) with a
 * white square in the middle, so that every part is told from the others and a turn or a flip shows. As base64.
 */
export function quartersFile(page: Page, w: number, h: number, type: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png'): Promise<string> {
  return page.evaluate(async ([w, h, type]) => {
    const c = document.createElement('canvas');
    c.width = w as number; c.height = h as number;
    const g = c.getContext('2d')!, hw = c.width / 2, hh = c.height / 2;
    g.fillStyle = '#e02020'; g.fillRect(0, 0, hw, hh);
    g.fillStyle = '#20c040'; g.fillRect(hw, 0, hw, hh);
    g.fillStyle = '#2040e0'; g.fillRect(0, hh, hw, hh);
    g.fillStyle = '#e0d020'; g.fillRect(hw, hh, hw, hh);
    g.fillStyle = '#ffffff'; g.fillRect(hw - 4, hh - 4, 8, 8);
    const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), type as string, 0.95));
    return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
  }, [w, h, type] as const);
}
export const QUARTERS = { red: [224, 32, 32, 255], green: [32, 192, 64, 255], blue: [32, 64, 224, 255], yellow: [224, 208, 32, 255], white: [255, 255, 255, 255] };

export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
export const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

/** What the app wrote into a file kept in memory (see TestApi.file), and how many times. */
export async function memoryFile(page: Page, name: string): Promise<{ bytes: Uint8Array; writes: number } | null> {
  const r = await page.evaluate(name => { const f = window.__photopane.file(name); return f ? { b: window.__photopane.base64(f.bytes), writes: f.writes } : null; }, name);
  return r ? { bytes: unb64(r.b), writes: r.writes } : null;
}

/** Waits until the app has written a memory file `writes` times. */
export const waitForWrites = (page: Page, name: string, writes = 1) =>
  page.waitForFunction(([name, n]) => (window.__photopane.file(name as string)?.writes ?? 0) >= (n as number), [name, writes] as const);

/** Decodes an encoded picture in the page: its size and the colours at some points. */
export function decode(page: Page, bytes: Uint8Array, points: [number, number][] = []) {
  return page.evaluate(async ([b, points]) => {
    const bmp = await createImageBitmap(new Blob([window.__photopane.bytes(b as string) as BlobPart]));
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    return { width: bmp.width, height: bmp.height, colors: (points as [number, number][]).map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]) };
  }, [b64(bytes), points] as const);
}

/** The open window on top (its card), by its title when given. */
export const dialog = (page: Page, title?: string | RegExp) =>
  (title ? page.locator('.dlg', { has: page.locator('.dlg-title', { hasText: title }) }) : page.locator('.dlg')).last();

export const toastText = (page: Page) => page.locator('.toast').allTextContents();

/** A real mouse drag between document points. */
export async function drag(page: Page, from: [number, number], to: [number, number], steps = 8) {
  const [a, b] = await page.evaluate(([f, t]) => [window.__photopane.toScreen(f[0], f[1]), window.__photopane.toScreen(t[0], t[1])], [from, to] as const);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps });
  await page.mouse.up();
}
export async function clickAt(page: Page, x: number, y: number, o: { button?: 'left' | 'middle'; clickCount?: number } = {}) {
  const p = await page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
  await page.mouse.click(p.x, p.y, o);
}

/**
 * A paste of a picture from the system clipboard (an encoded file, as base64), or of nothing a picture can be made
 * of (null: what Ctrl+V gives when only PhotoPane's own clipboard holds something).
 */
export function paste(page: Page, file: string | null, type = 'image/png') {
  return page.evaluate(async ([file, type]) => {
    const f = file === null ? null : new File([window.__photopane.bytes(file) as BlobPart], 'image.png', { type: type as string });
    let e: Event | null = null;
    try {
      const dt = new DataTransfer();
      if (f) dt.items.add(f);
      const ce = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      if (ce.clipboardData && (!f || [...ce.clipboardData.items].some(i => i.type === type))) e = ce;
    } catch { /* built by hand below */ }
    if (!e) {
      // (a browser that does not let a script fill a clipboard event: the same event with the data put on it)
      e = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'clipboardData', { value: { items: f ? [{ type, kind: 'file', getAsFile: () => f }] : [] } });
    }
    document.body.dispatchEvent(e);
    await window.__photopane.settle();
  }, [file, type] as const);
}

/** From now on pictures wait to be decoded, as large ones do, until `decoded`. */
export const holdDecoding = (page: Page) => page.evaluate(() => {
  const real = window.createImageBitmap.bind(window) as (...a: unknown[]) => Promise<ImageBitmap>;
  const gate = new Promise<void>(res => { (window as any).__decoded = res; });
  window.createImageBitmap = (async (...a: unknown[]) => { await gate; return real(...a); }) as typeof createImageBitmap;
});
export const decoded = (page: Page) => page.evaluate(() => (window as any).__decoded());

/** A folder of pictures kept in the page, in place of the system's folder window; what the batch writes is kept there too. */
export async function batchFolder(page: Page, files: Record<string, string>) {
  await page.evaluate(files => {
    const pp = window.__photopane, written: Record<string, string> = {};
    (window as unknown as { batchWritten: Record<string, string> }).batchWritten = written;
    const file = (name: string, out: boolean) => ({
      kind: 'file', name,
      async getFile() { return new File([pp.bytes(out ? written[name] : files[name]) as BlobPart], name); },
      async createWritable() {
        let data: Uint8Array;
        return { async write(d: Uint8Array) { data = d; }, async close() { written[name] = pp.base64(data); } };
      },
    });
    const dir = {
      name: 'Photos',
      async *entries() { for (const name of Object.keys(files)) yield [name, file(name, false)]; },
      async getDirectoryHandle() {
        return {
          async getFileHandle(name: string, o?: { create: boolean }) {
            if (!o?.create && !(name in written)) throw new DOMException(name, 'NotFoundError');
            return file(name, true);
          },
        };
      },
    };
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async () => dir });
  }, files);
}
/** What a batch has written there: base64 by the file's name. */
export const batchWritten = (page: Page) => page.evaluate(() => (window as unknown as { batchWritten: Record<string, string> }).batchWritten);

/** A layer's own pixels as a list of rows of [r, g, b, a], cut to the box around what is not transparent. */
export function layerContent(page: Page, layer?: number) {
  return page.evaluate(layer => {
    const p = window.__photopane.pixels({ layer }), d = p.data;
    let x0 = p.width, y0 = p.height, x1 = -1, y1 = -1;
    for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (d[(y * p.width + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < 0) return { x: 0, y: 0, w: 0, h: 0, rows: [] as number[][][] };
    const rows: number[][][] = [];
    for (let y = y0; y <= y1; y++) { const row: number[][] = []; for (let x = x0; x <= x1; x++) { const i = (y * p.width + x) * 4; row.push([d[i], d[i + 1], d[i + 2], d[i + 3]]); } rows.push(row); }
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, rows };
  }, layer);
}

/**
 * The page started anew as in the desktop app on this system, the app's side stood in for: `window.__tauri.calls` has
 * what the page asked it, `window.__tauri.menu()` the menu it has set (macOS), `window.__tauri.choose(text)` an item
 * chosen there. `webView`: the web view's version, as the app tells it.
 */
export async function startInDesktopApp(page: Page, system: 'Windows' | 'macOS' | 'Linux', webView = '') {
  await page.addInitScript(({ system, webView }) => {
    const w = window as any, callbacks = new Map<number, (m: unknown) => void>(), made = new Map<number, any>(), sent = new Map<number, number>();
    let ids = 0, bar = 0;
    const is = (key: string, value: unknown) => Object.defineProperty(navigator, key, { configurable: true, get: () => value });
    is('userAgentData', undefined);
    is('platform', { Windows: 'Win32', macOS: 'MacIntel', Linux: 'Linux x86_64' }[system]);
    is('userAgent', { Windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', macOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', Linux: 'Mozilla/5.0 (X11; Linux x86_64)' }[system]);
    try { localStorage.setItem('pp.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('pp.settings') || '{}'), autoUpdate: false })); } catch { /* no storage */ }
    const calls: string[] = [];
    // (an item given by its number is one made before)
    const item = (i: any): any => {
      const o = Array.isArray(i) ? made.get(i[0]) : i;
      return { text: o.text, ...(o.item ? { item: o.item } : {}), ...(o.accelerator ? { accelerator: o.accelerator } : {}), ...(o.items ? { items: o.items.map(item) } : {}), handler: o.handler?.id };
    };
    const all = (i: any): any[] => [i, ...(i.items ?? []).flatMap(all)];
    w.__tauri = {
      calls,
      menu: () => (bar ? item([bar]).items.map(function plain({ handler, ...i }: any): any { return i.items ? { ...i, items: i.items.map(plain) } : i; }) : null),
      // (the messages to one handler are numbered)
      choose: (text: string) => { const id = all(item([bar])).find(i => i.text === text).handler; callbacks.get(id)!({ index: sent.get(id) ?? 0, message: text }); sent.set(id, (sent.get(id) ?? 0) + 1); },
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: (f: (m: unknown) => void) => { callbacks.set(++ids, f); return ids; },
      unregisterCallback: (id: number) => { callbacks.delete(id); },
      invoke: async (cmd: string, args: any) => {
        calls.push(cmd);
        if (cmd === 'plugin:event|listen') return args.handler;
        if (cmd === 'plugin:menu|new') { made.set(++ids, args.options); return [ids, String(ids)]; }
        if (cmd === 'plugin:menu|set_as_app_menu') { bar = args.rid; return null; }
        if (cmd === 'startup_files') return [];
        if (cmd === 'web_view_version') return webView;
        return undefined;
      },
    };
  }, { system, webView });
  await page.reload();
  await page.waitForFunction(() => !!window.__photopane);
}
