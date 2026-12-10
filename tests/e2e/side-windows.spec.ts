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

test('in the desktop app, a file the system hands over while Apply Image is open waits until the window is closed', async ({ app }) => {
  const a = await open(app, await pngFile(app, 'rgb(200, 100, 50)'), 'a.png');
  await app.evaluate(() => window.__photopane.run('applyImage'));
  const win = dialog(app, 'Apply Image');
  await expect(win).toBeVisible();
  await win.locator('.check', { hasText: 'Invert' }).click();
  // the system opens b.png with PhotoPane (double click in the file manager): read through the desktop app's file access
  const bytes = await pngFile(app, 'rgb(20, 40, 60)');
  await app.evaluate(b => {
    const data = window.__photopane.bytes(b).slice().buffer;
    (window as any).__TAURI_INTERNALS__ = { invoke: (cmd: string) => Promise.resolve(cmd === 'plugin:fs|read_file' ? data : undefined) };
    void window.__photopane.internals.desktop.openPaths(['C:\\Pictures\\b.png']);
  }, bytes);
  // the window shakes, and the file, read, waits
  await expect(win).toHaveClass(/\bnudge\b/);
  // (the desktop app's side is needed no more: the editor drawn anew would draw its Windows title bar for it)
  await app.evaluate(() => { delete (window as any).__TAURI_INTERNALS__; });
  expect(await app.evaluate(() => window.__photopane.documents().map(d => d.name))).toEqual(['a']);
  await win.locator('.btn.primary').click();
  await expect(win).toHaveCount(0);
  await expect.poll(() => app.evaluate(() => window.__photopane.documents().map(d => d.name))).toEqual(['a', 'b']);
  expect(await app.evaluate(() => window.__photopane.document().name)).toBe('b');
  expect((await state(app, a)).steps).toEqual(['h.open', 'cmd.applyImage']);
});
