import { test, expect, dialog, expectColor } from './helpers';
import type { Page } from '@playwright/test';

// A side window (Apply Image, Layer Style, a correction) works on the picture it was opened on: what its OK writes
// is a step of that picture, even if another picture became the one shown meanwhile; and a file the desktop app is
// handed by the system while such a window is open waits until the window is closed.

/** A PNG of one colour, made in the page (base64). */
const pngFile = (app: Page, color: string, w = 40, h = 30) => app.evaluate(async ([color, w, h]) => {
  const c = document.createElement('canvas');
  c.width = w as number; c.height = h as number;
  const g = c.getContext('2d')!;
  g.fillStyle = color as string; g.fillRect(0, 0, c.width, c.height);
  const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
  return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
}, [color, w, h] as const);

/** The file opened as from the disk; its document's id. */
const open = (app: Page, bytes: string, name: string) => app.evaluate(([b, name]) => window.__photopane.openFile(b, name).then(d => d.id), [bytes, name] as const);
const state = (app: Page, id: number) => app.evaluate(id => ({ steps: window.__photopane.history(id).steps, dirty: window.__photopane.document(id).dirty }), id);

test.describe('a side window writes into the picture it was opened on', () => {
  for (const onMask of [false, true]) {
    test(`Apply Image on ${onMask ? 'a mask' : 'a layer'}: another picture opened meanwhile, OK makes the step in the first one`, async ({ app }) => {
      const a = await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
      if (onMask) {
        // a mask that shows the layer, chosen with a click on its thumbnail
        await app.evaluate(() => window.__photopane.run('maskReveal'));
        await app.locator('.lrow.on .lthumb.mask').click();
        await expect.poll(() => app.evaluate(() => window.__photopane.document().editMask)).toBe(true);
      }
      const before = await state(app, a);
      await app.getByRole('button', { name: 'Image', exact: true }).click();
      await app.locator('.menu.open .mi-label', { hasText: /^Apply Image/ }).click();
      const win = dialog(app, 'Apply Image');
      await expect(win).toBeVisible();
      await win.locator('.check', { hasText: 'Invert' }).click();
      // another file opened (from the system, say): it is the picture shown now
      const b = await open(app, await pngFile(app, 'rgb(20, 40, 60)'), 'b.png');
      expect(await app.evaluate(() => window.__photopane.document().name)).toBe('b');
      await win.locator('.btn.primary').click();
      await expect(win).toHaveCount(0);
      await expect.poll(() => state(app, a)).toEqual({ steps: [...before.steps, 'cmd.applyImage'], dirty: true });
      expect(await state(app, b)).toEqual({ steps: ['h.open'], dirty: false });
      // and it is the first picture's layer or mask that changed: the colour inverted, or the mask now dark
      if (onMask) expect(await app.evaluate(id => window.__photopane.maskValue(10, 10, { doc: id }), a)).toBeLessThan(160);
      else expectColor(await app.evaluate(id => window.__photopane.pixel(10, 10, { doc: id }), a), [55, 155, 205, 255], 2, 'a.png');
      expectColor(await app.evaluate(id => window.__photopane.pixel(10, 10, { doc: id }), b), [20, 40, 60, 255], 2, 'b.png');
    });
  }

  test('Layer Style: another picture opened meanwhile, OK makes the step in the first one', async ({ app }) => {
    const a = await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
    await app.evaluate(async () => { await window.__photopane.addLayer({ name: 'Box', x: 10, y: 10, width: 20, height: 10, fill: '#2060c0' }); await window.__photopane.run('layerStyle'); });
    const before = await state(app, a);
    const win = dialog(app, 'Layer Style — Box');
    await expect(win).toBeVisible();
    await win.locator('.ls-item', { hasText: 'Stroke' }).first().click();
    const b = await open(app, await pngFile(app, 'rgb(20, 40, 60)'), 'b.png');
    await win.locator('.btn.primary').click();
    await expect(win).toHaveCount(0);
    await expect.poll(() => state(app, a)).toEqual({ steps: [...before.steps, 'cmd.layerStyle'], dirty: true });
    expect(await state(app, b)).toEqual({ steps: ['h.open'], dirty: false });
  });
});

/**
 * The desktop app's side of a file it is handed by the system, faked: its disk (files by path, base64), read when the
 * editor asks, and as much of its window as the editor asks about once it draws its own title bar (Windows).
 */
async function fakeDesktop(app: Page, files: Record<string, string>) {
  await app.evaluate(files => {
    const w = window as any;
    w.__disk = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, window.__photopane.bytes(b).slice().buffer]));
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 0,
      invoke: (cmd: string, args: { path?: string }) => Promise.resolve(cmd === 'plugin:fs|read_file' ? w.__disk[args.path!].slice(0) : undefined),
    };
  }, files);
}
/** A file of the faked desktop's disk written anew (Save As onto it, say). */
const writeDisk = (app: Page, path: string, bytes: string) =>
  app.evaluate(([p, b]) => { (window as any).__disk[p] = window.__photopane.bytes(b).slice().buffer; }, [path, bytes] as const);
/** The system hands the file over (opened with PhotoPane from the file manager). */
const handOver = (app: Page, path: string) => app.evaluate(p => { void window.__photopane.internals.desktop.openPaths([p]); }, path);
const names = (app: Page) => app.evaluate(() => window.__photopane.documents().map(d => d.name));

test.describe('in the desktop app, a file the system hands over', () => {
  test('while Apply Image is open waits until the window is closed', async ({ app }) => {
    const a = await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
    await app.evaluate(() => window.__photopane.run('applyImage'));
    const win = dialog(app, 'Apply Image');
    await expect(win).toBeVisible();
    await win.locator('.check', { hasText: 'Invert' }).click();
    await fakeDesktop(app, { 'C:\\Pictures\\b.png': await pngFile(app, 'rgb(20, 40, 60)') });
    await handOver(app, 'C:\\Pictures\\b.png');
    // the window shakes, and the file waits
    await expect(win).toHaveClass(/\bnudge\b/);
    expect(await names(app)).toEqual(['a']);
    await win.locator('.btn.primary').click();
    await expect(win).toHaveCount(0);
    await expect.poll(() => names(app)).toEqual(['a', 'b']);
    expect(await app.evaluate(() => window.__photopane.document().name)).toBe('b');
    expect((await state(app, a)).steps).toEqual(['h.open', 'cmd.applyImage']);
  });

  test('while a window is open is read once it is closed: written over meanwhile, it opens as it is then', async ({ app }) => {
    await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
    const path = 'C:\\Pictures\\photo.png';
    await fakeDesktop(app, { [path]: await pngFile(app, 'rgb(20, 40, 60)') });
    // Save As open, and the file handed over meanwhile (Open with PhotoPane in Explorer)
    await app.keyboard.press('Control+Shift+s');
    const win = dialog(app, 'Save As');
    await expect(win).toBeVisible();
    await handOver(app, path);
    await app.evaluate(() => window.__photopane.settle());
    expect(await names(app)).toEqual(['a']);
    // the file written over before the window closes (as the save there does)
    await writeDisk(app, path, await pngFile(app, 'rgb(240, 220, 10)'));
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => names(app)).toEqual(['a', 'photo']);
    expectColor(await app.evaluate(() => window.__photopane.pixel(10, 10)), [240, 220, 10, 255], 2, 'the file as it is now');
  });

  test('is opened with the editor held: a correction cannot be opened over the picture shown meanwhile', async ({ app }) => {
    await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
    await fakeDesktop(app, { 'C:\\Pictures\\b.png': await pngFile(app, 'rgb(20, 40, 60)', 400, 300) });
    // the picture's decoding held (a large file takes a while)
    await app.evaluate(() => {
      const w = window as any, decode = w.createImageBitmap.bind(w);
      w.__go = new Promise(res => { w.__release = res; });
      w.createImageBitmap = async (...a: unknown[]) => { w.__decoding = true; await w.__go; return decode(...a); };
    });
    await handOver(app, 'C:\\Pictures\\b.png');
    await expect.poll(() => app.evaluate(() => !!(window as any).__decoding)).toBe(true);
    // Levels asked for while it is decoded: nothing opens
    await app.keyboard.press('Control+l');
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    await app.evaluate(() => (window as any).__release());
    await expect.poll(() => names(app)).toEqual(['a', 'b']);
    expect(await app.evaluate(() => window.__photopane.document().name)).toBe('b');
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    // and the editor takes keys again
    await app.keyboard.press('Control+l');
    await expect(dialog(app, 'Levels')).toBeVisible();
  });

  test('while a modal window is open over a correction does not bring the correction above it: Esc still closes the window on top', async ({ app }) => {
    await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
    await app.keyboard.press('Control+l');
    const levels = dialog(app, 'Levels');
    await expect(levels).toBeVisible();
    // Edit → Settings, over it
    await app.getByRole('button', { name: 'Edit', exact: true }).click();
    await app.locator('.menu.open .mi-label', { hasText: /^Settings/ }).click();
    const settings = dialog(app, 'Settings');
    await expect(settings).toBeVisible();
    await fakeDesktop(app, { 'C:\\Pictures\\b.png': await pngFile(app, 'rgb(20, 40, 60)') });
    await handOver(app, 'C:\\Pictures\\b.png');
    await app.evaluate(() => window.__photopane.settle());
    await expect(levels).not.toHaveClass(/\bnudge\b/);
    await app.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(levels).toBeVisible();
    expect(await names(app)).toEqual(['a']);
    // the correction closed too: the file opens
    await levels.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => names(app)).toEqual(['a', 'b']);
  });
});

test('text selected in Metadata: Ctrl+C copies it, not the layer; with nothing selected, or back on the picture, the layer', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40, name: 'Holiday', background: '#2468ac' });
    // (what the browser copies)
    const w = window as unknown as { copied: string[] };
    w.copied = [];
    document.addEventListener('copy', () => w.copied.push(getSelection()!.toString().trim()));
    await pp.run('metadata');
  });
  const copied = () => app.evaluate(() => ({ text: (window as unknown as { copied: string[] }).copied, layer: !!window.__photopane.app.clipboard }));
  const value = app.locator('.meta-val', { hasText: 'Holiday' });
  // (a click in the window, no text selected)
  await app.locator('.meta-row .muted').first().click();
  await app.keyboard.press('ControlOrMeta+c');
  await expect.poll(copied).toEqual({ text: [], layer: true });
  await app.evaluate(() => { window.__photopane.app.clipboard = null; });

  await value.dblclick({ position: { x: 12, y: 8 } });
  expect(await app.evaluate(() => getSelection()!.toString().trim())).toBe('Holiday');
  await app.keyboard.press('ControlOrMeta+c');
  await expect.poll(copied).toEqual({ text: ['Holiday'], layer: false });
  // (the other keys are the editor's all the same)
  await app.keyboard.press('b');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('brush');

  // back in the editor, with the text still marked in the window
  await app.locator('.lrow .lrow-name').first().click();
  await app.keyboard.press('ControlOrMeta+c');
  await expect.poll(copied).toEqual({ text: ['Holiday'], layer: true });
});
