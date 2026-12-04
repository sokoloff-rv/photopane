import { test, expect, expectColor, paste, quartersFile } from './helpers';

/** What Copy put into PhotoPane's own clipboard, as the PNG the system clipboard would hand back; `shift`: each colour moved by that many levels (rounded on its way through the system). */
const copied = (page: import('@playwright/test').Page, shift = 0) => page.evaluate(async shift => {
  const pp = window.__photopane, src = pp.app.clipboard!.canvas;
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const g = c.getContext('2d')!;
  g.drawImage(src, 0, 0);
  if (shift) { const img = g.getImageData(0, 0, c.width, c.height); for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] += shift; g.putImageData(img, 0, 0); }
  const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
  return pp.base64(new Uint8Array(await blob.arrayBuffer()));
}, shift);

/** A 200 × 150 picture of four quarters, with (30, 20) 50 × 40 of it copied. */
async function copyPart(page: import('@playwright/test').Page) {
  await page.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(page, 200, 150));
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.select({ rect: [30, 20, 50, 40] });
    await pp.run('copy');
    await pp.select(null);
  });
}
const top = (page: import('@playwright/test').Page) => page.evaluate(() => { const ls = window.__photopane.layers(); return { count: ls.length, ...ls[ls.length - 1] }; });

test.describe('paste', () => {
  test('what was copied in PhotoPane is pasted where it was copied from', async ({ app }) => {
    await copyPart(app);
    expect(await app.evaluate(() => { const c = window.__photopane.app.clipboard!; return [c.x, c.y, c.canvas.width, c.canvas.height]; })).toEqual([30, 20, 50, 40]);
    await paste(app, await copied(app));
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40, name: 'Layer' });
    expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('h.paste');
  });

  test('the same picture with its colours rounded by the system clipboard still counts as PhotoPane\'s copy', async ({ app }) => {
    await copyPart(app);
    await paste(app, await copied(app, 3));
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20 });
  });

  test('another picture of the same size, copied elsewhere afterwards, is pasted as itself, centred', async ({ app }) => {
    await copyPart(app);
    // a screenshot of the very same size
    const outside = await quartersFile(app, 50, 40);
    await paste(app, outside);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    const l = await top(app);
    expect(l).toMatchObject({ x: 75, y: 55, width: 50, height: 40 });
    // its own pixels, not PhotoPane's copy
    expectColor(await app.evaluate(id => window.__photopane.pixel(76, 56, { layer: id }), l.id), [224, 32, 32, 255], 0);
    expectColor(await app.evaluate(id => window.__photopane.pixel(120, 90, { layer: id }), l.id), [224, 208, 32, 255], 0);
  });

  test('a picture of another size is pasted centred', async ({ app }) => {
    await copyPart(app);
    await paste(app, await quartersFile(app, 80, 30));
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 60, y: 60, width: 80, height: 30 });
  });

  test('PhotoPane\'s copy goes to its place only in a picture of the size it was copied from', async ({ app }) => {
    await copyPart(app);
    const png = await copied(app);
    await app.evaluate(() => window.__photopane.newDocument({ width: 300, height: 200 }));
    await paste(app, png);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 125, y: 80 });
  });

  test('with nothing in the system clipboard, PhotoPane\'s own copy is pasted', async ({ app }) => {
    await copyPart(app);
    await paste(app, null);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40 });
  });

  test('with no picture open, a pasted picture becomes a new one', async ({ app }) => {
    await paste(app, await quartersFile(app, 80, 30));
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().length)).toBe(1);
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 80, height: 30, layerCount: 1 });
  });

  test('nothing is pasted behind an open window', async ({ app }) => {
    await copyPart(app);
    await app.keyboard.press('Control+Shift+s');
    await expect(app.locator('.dlg')).toBeVisible();
    await paste(app, await copied(app));
    expect((await top(app)).count).toBe(1);
  });
});
