import { test, expect, expectColor, paste, quartersFile } from './helpers';

/**
 * What Copy put into PhotoPane's own clipboard, as the PNG the system clipboard would hand back; `shift`: each colour
 * moved by that many levels (rounded on its way through the system); `marks`: rectangles [x, y, w, h] painted black
 * on it (another picture that differs only there: a new screenshot with one line changed).
 */
const copied = (page: import('@playwright/test').Page, shift = 0, marks: [number, number, number, number][] = []) => page.evaluate(async ([shift, marks]) => {
  const pp = window.__photopane, src = pp.app.clipboard!.canvas;
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const g = c.getContext('2d')!;
  g.drawImage(src, 0, 0);
  if (shift) { const img = g.getImageData(0, 0, c.width, c.height); for (let i = 0; i < img.data.length; i += 4) for (let k = 0; k < 3; k++) img.data[i + k] += shift; g.putImageData(img, 0, 0); }
  g.fillStyle = '#000';
  for (const [x, y, w, h] of marks) g.fillRect(x, y, w, h);
  const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
  return pp.base64(new Uint8Array(await blob.arrayBuffer()));
}, [shift, marks] as [number, [number, number, number, number][]]);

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
/**
 * How the system clipboard takes what PhotoPane copies: true the write goes through, false it is refused (as WebKit may
 * refuse it), 'held' it is under way until `window.__finishWrite()`.
 */
const systemWrites = (page: import('@playwright/test').Page, ok: boolean | 'held') => page.evaluate(ok => {
  navigator.clipboard.write = async () => {
    if (ok === 'held') await new Promise(res => { (window as any).__finishWrite = res; });
    else if (!ok) throw new DOMException('The request is not allowed by the user agent.', 'NotAllowedError');
  };
}, ok);
/** A paste of text copied in another program (Ctrl+V): the event carries text and no picture. */
const pasteText = (page: import('@playwright/test').Page) => page.evaluate(async () => {
  let e: Event | null = null;
  try {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'words');
    const ce = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    if (ce.clipboardData?.types.includes('text/plain')) e = ce;
  } catch { /* built by hand below */ }
  if (!e) {
    e = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'clipboardData', { value: { items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }], types: ['text/plain'] } });
  }
  document.body.dispatchEvent(e);
  await window.__photopane.settle();
});
/** The system clipboard holding text only, as Edit → Paste reads it; the reads counted in `window.__clipboardReads`. */
const holdsText = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const w = window as any;
  w.__clipboardReads = 0;
  navigator.clipboard.read = async () => {
    w.__clipboardReads++;
    return [{ types: ['text/plain'], getType: async () => new Blob(['words'], { type: 'text/plain' }), presentationStyle: 'unspecified' } as unknown as ClipboardItem];
  };
});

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

  test('a nearly transparent copy, its colours rounded through a PNG, still counts as PhotoPane\'s copy', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 150, background: null });
      await pp.addLayer({ name: 'Faint', fill: 'rgba(200, 120, 40, 0.06)' });
      await pp.fillRect(undefined, { x: 60, y: 40, w: 50, h: 40 }, 'rgba(30, 90, 220, 0.3)');
      await pp.select({ rect: [30, 20, 120, 90] });
      await pp.run('copy');
      await pp.select(null);
    });
    await paste(app, await copied(app));
    await expect.poll(async () => (await top(app)).count).toBe(3);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 120, height: 90 });
  });

  test('a large picture the same as PhotoPane\'s copy but for a few pixels is pasted as itself, centred', async ({ app }) => {
    // (1800 × 1300 copied from 1900 × 1400, at 30, 20; centred, a picture of that size goes to 50, 50. Over two million
    // pixels: compared in two bands of rows, the second from row 1165)
    await app.evaluate(b => window.__photopane.openFile(b, 'big.png'), await quartersFile(app, 1900, 1400));
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [30, 20, 1800, 1300] });
      await pp.run('copy');
      await pp.select(null);
    });
    await paste(app, await copied(app));
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 1800, height: 1300 });
    // a 3 × 3 block changed, a line one pixel high, a single pixel in the second band: as a new screenshot of the same
    // screen would have
    const marks: [number, number, number, number][] = [[641, 513, 3, 3], [100, 257, 40, 1], [902, 1200, 1, 1]];
    for (const [k, mark] of marks.entries()) {
      await paste(app, await copied(app, 0, [mark]));
      await expect.poll(async () => (await top(app)).count).toBe(3 + k);
      const l = await top(app);
      expect(l, `changed at ${mark}`).toMatchObject({ x: 50, y: 50, width: 1800, height: 1300 });
      expect(await app.evaluate(([id, x, y]) => window.__photopane.pixel(x, y, { layer: id }), [l.id, 50 + mark[0], 50 + mark[1]])).toEqual([0, 0, 0, 255]);
    }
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

  test('PhotoPane\'s copy is not compared with a picture pasted into one of another size', async ({ app }) => {
    await copyPart(app);
    const png = await copied(app);
    await app.evaluate(() => window.__photopane.newDocument({ width: 300, height: 200 }));
    // (the copy's pixels are read only to be compared: counted while the picture is pasted)
    await app.evaluate(() => {
      const w = window as any, proto = CanvasRenderingContext2D.prototype, draw = proto.drawImage;
      w.__copyReads = 0;
      proto.drawImage = function (this: CanvasRenderingContext2D, src: CanvasImageSource, ...rest: number[]) {
        if (src === window.__photopane.app.clipboard?.canvas) w.__copyReads++;
        return (draw as any).call(this, src, ...rest);
      } as any;
    });
    await paste(app, png);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 125, y: 80 });
    expect(await app.evaluate(() => (window as any).__copyReads)).toBe(0);
  });

  test('with nothing in the system clipboard, PhotoPane\'s own copy is pasted', async ({ app }) => {
    await copyPart(app);
    await paste(app, null);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40 });
  });

  test('PhotoPane\'s copy that reached the system clipboard is pasted when the paste carries nothing at all', async ({ app }) => {
    // (as a paste may carry nothing of a picture PhotoPane wrote into the clipboard)
    await systemWrites(app, true);
    await copyPart(app);
    await paste(app, null);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40 });
  });

  test('PhotoPane\'s copy that reached the system clipboard is not pasted once something else is copied there; a copy that never reached it is', async ({ app }) => {
    await systemWrites(app, true);
    await copyPart(app);
    // text copied in another program since: Ctrl+V gives no picture, and Edit → Paste reads none
    await pasteText(app);
    expect((await top(app)).count).toBe(1);
    await holdsText(app);
    await app.evaluate(() => window.__photopane.run('paste'));
    await expect.poll(() => app.evaluate(() => (window as any).__clipboardReads)).toBe(1);
    await app.evaluate(() => window.__photopane.settle());
    expect((await top(app)).count).toBe(1);

    // copied again, its write refused (as WebKit may refuse it): the system clipboard still holds the text, older
    await systemWrites(app, false);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [30, 20, 50, 40] });
      await pp.run('copy');
      await pp.select(null);
    });
    await pasteText(app);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40 });
    await app.evaluate(() => window.__photopane.run('paste'));
    await expect.poll(async () => (await top(app)).count).toBe(3);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40 });
  });

  test('PhotoPane\'s copy is pasted, not the picture copied before it, while the copy is still being written into the system clipboard', async ({ app }) => {
    // (a picture copied elsewhere before, still in the clipboard: of another size, so it would go to the middle)
    const before = await quartersFile(app, 80, 30);
    await systemWrites(app, 'held');
    await copyPart(app);
    await paste(app, before);
    await expect.poll(async () => (await top(app)).count).toBe(2);
    expect(await top(app)).toMatchObject({ x: 30, y: 20, width: 50, height: 40 });
    await app.evaluate(() => (window as any).__finishWrite());
    // the write done: the clipboard's picture is what a paste carries again
    await paste(app, before);
    await expect.poll(async () => (await top(app)).count).toBe(3);
    expect(await top(app)).toMatchObject({ x: 60, y: 60, width: 80, height: 30 });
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
