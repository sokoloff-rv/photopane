import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

// A double click on the canvas is the tool's (Crop, Perspective Crop and Free Transform apply on it, the Hand fits the
// picture to the window) only when both of its clicks were given to that tool there. The browser also sends one to the
// canvas when just the second click landed on it: after the first one closed a window lying over the picture (its OK
// clicked twice), or made a pane the active one in Compare.

/** Double clicks that reached the canvas are counted from now on, to tell one that did nothing from one that never came. */
const countDoubleClicks = (page: Page) => page.evaluate(() => {
  (window as any).__dbl = 0;
  document.addEventListener('dblclick', e => { if ((e.target as Element | null)?.classList?.contains('vp-overlay')) (window as any).__dbl++; }, true);
});
const doubleClicks = (page: Page) => page.evaluate(() => (window as any).__dbl as number);
const steps = (page: Page) => page.evaluate(() => window.__photopane.history().steps);
const size = (page: Page, doc?: number) => page.evaluate(doc => { const d = window.__photopane.document(doc); return [d.width, d.height]; }, doc);
const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());

/** A white picture of 2400 × 1600 shown at 100 %: it goes under every window opened over the canvas. */
async function largePicture(page: Page) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 2400, height: 1600 });
    await pp.run('actual');
  });
}
/**
 * Image → Canvas Size opened, and its OK double-clicked with the mouse: the first click closes the window (the size
 * is left as it is), the second lands on the canvas under it. Returns the document point under the button.
 */
async function doubleClickCanvasSizeOk(page: Page) {
  await page.evaluate(() => window.__photopane.run('canvasSize'));
  const ok = dialog(page, 'Canvas Size').locator('.dlg-foot .btn.primary');
  const under = await doubleClickOn(page, (await ok.boundingBox())!);
  await expect.poll(() => page.evaluate(() => window.__photopane.dialogs()), 'the first click closed the window').toEqual([]);
  return under;
}
/**
 * A double click with the mouse in the middle of something lying over the canvas, which its first click takes away.
 * Returns the document point under it.
 */
async function doubleClickOn(page: Page, box: { x: number; y: number; width: number; height: number }) {
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const under = await page.evaluate(([x, y]) => {
    const v = window.__photopane.app.viewport, r = v.el.getBoundingClientRect();
    return v.toDoc(x - r.left, y - r.top);
  }, [x, y] as const);
  await page.mouse.dblclick(x, y);
  await settle(page);
  expect(await doubleClicks(page), 'the browser sent the double click to the canvas').toBe(1);
  return under;
}
/** A double click with the mouse at a document point of the active pane. */
async function doubleClickAt(page: Page, x: number, y: number) {
  const p = await page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
  await page.mouse.dblclick(p.x, p.y);
  await settle(page);
}

test.describe('a double click whose first click was not on the canvas', () => {
  test('does not apply Perspective Crop: OK of a window lying over the frame clicked twice', async ({ app }) => {
    await largePicture(app);
    await app.evaluate(() => window.__photopane.setTool('perspCrop'));
    const frame = await app.evaluate(() => window.__photopane.perspCropCorners());
    expect(frame).toEqual([{ x: 240, y: 160 }, { x: 2160, y: 160 }, { x: 2160, y: 1440 }, { x: 240, y: 1440 }]);
    await countDoubleClicks(app);
    const under = await doubleClickCanvasSizeOk(app);
    expect(under.x > 240 && under.x < 2160 && under.y > 160 && under.y < 1440, `the button lay over the frame: ${JSON.stringify(under)}`).toBe(true);
    expect(await size(app)).toEqual([2400, 1600]);
    expect((await steps(app)).filter(s => s.startsWith('tool.'))).toEqual([]);
    expect(await app.evaluate(() => window.__photopane.perspCropCorners())).toEqual(frame);

    // a double click of its own inside the frame applies it all the same
    await app.waitForTimeout(600);
    await doubleClickAt(app, under.x, under.y);
    await expect.poll(() => size(app)).toEqual([1920, 1280]);
    expect((await steps(app)).at(-1)).toBe('tool.perspCrop');
  });

  test('does not apply the Crop tool\'s frame either', async ({ app }) => {
    await largePicture(app);
    const frame = { x: 100, y: 100, w: 2200, h: 1400 };
    await app.evaluate(async r => {
      const pp = window.__photopane;
      await pp.setTool('crop', { ratio: 'free', portrait: false });
      // (a frame as dragged: smaller than the picture)
      (pp.app.tool as unknown as { rect: typeof r }).rect = r;
      pp.app.update('overlay', 'options');
      await pp.settle();
    }, frame);
    expect(await app.evaluate(() => window.__photopane.cropFrame())).toEqual(frame);
    await countDoubleClicks(app);
    await doubleClickCanvasSizeOk(app);
    expect(await size(app)).toEqual([2400, 1600]);
    expect((await steps(app)).filter(s => s.startsWith('tool.'))).toEqual([]);
    expect(await app.evaluate(() => window.__photopane.cropFrame())).toEqual(frame);

    // a double click of its own applies it
    await app.waitForTimeout(600);
    await doubleClickAt(app, 1200, 800);
    await expect.poll(() => size(app)).toEqual([2200, 1400]);
    expect((await steps(app)).at(-1)).toBe('tool.crop');
  });

  test('does not apply a Free Transform under way', async ({ app }) => {
    await largePicture(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Shape', x: 200, y: 200, width: 2000, height: 1200, fill: '#c03030' }));
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    await settle(app);
    // (made narrower: something to apply)
    const w = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'W' }) }).locator('input.num-input');
    await w.fill('90');
    await w.press('Enter');
    const before = await steps(app);
    await countDoubleClicks(app);
    // View → Snap clicked twice, the item lying over the box: the first click runs it and closes the menu (a command of
    // the View menu leaves the transform under way; Canvas Size would apply it by itself)
    await app.locator('.menu-btn', { hasText: /^View$/ }).click();
    const item = app.locator('.menu.open .menu-item', { hasText: /^Snap/ });
    const under = await doubleClickOn(app, (await item.boundingBox())!);
    await expect(app.locator('.menu.open')).toHaveCount(0);
    expect(under.x > 300 && under.x < 2100 && under.y > 200 && under.y < 1400, `the item lay over the box: ${JSON.stringify(under)}`).toBe(true);
    expect(await app.evaluate(() => window.__photopane.tool())).toMatchObject({ id: 'transform', busy: true });
    expect(await steps(app)).toEqual(before);
    expect(await app.evaluate(() => window.__photopane.layer().width), 'the layer is as it was').toBe(2000);

    // a double click of its own inside the box applies it
    await app.waitForTimeout(600);
    await doubleClickAt(app, under.x, under.y);
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    expect((await steps(app)).at(-1)).toBe('cmd.freeTransform');
    // (nine tenths of 2000, to the pixel either way)
    expect(Math.abs(await app.evaluate(() => window.__photopane.layer().width) - 1800)).toBeLessThanOrEqual(1);
  });

  test('in Compare, a double click in the other pane only makes it the active one', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      await pp.setTool('perspCrop');
      await pp.run('compare');
    });
    const sizes = () => app.evaluate(() => window.__photopane.documents().map(d => [d.width, d.height]));
    const activePane = () => app.evaluate(() => { const a = window.__photopane.app; return a.viewport === a.viewportA ? 'A' : 'B'; });
    /** The middle of the picture shown in the pane that is not the active one, on the screen. */
    const otherMiddle = () => app.evaluate(() => {
      const a = window.__photopane.app, v = a.viewport === a.viewportA ? a.viewportB : a.viewportA;
      const r = v.el.getBoundingClientRect(), p = v.toScreen(v.doc!.width / 2, v.doc!.height / 2);
      return { x: r.left + p.x, y: r.top + p.y };
    });
    const before = await sizes();
    const pane = await activePane();
    await countDoubleClicks(app);
    const p = await otherMiddle();
    await app.mouse.dblclick(p.x, p.y);
    await settle(app);
    expect(await doubleClicks(app)).toBe(1);
    expect(await activePane(), 'the pane clicked is the active one now').not.toBe(pane);
    expect(await sizes(), 'no picture is cropped').toEqual(before);

    // a double click of its own in the pane, now active, applies its frame
    await app.waitForTimeout(600);
    await app.mouse.dblclick(p.x, p.y);
    await expect.poll(() => size(app)).toEqual([240, 160]);
  });

  test('does not fit the picture to the window with the Hand, which its own double click does', async ({ app }) => {
    await largePicture(app);
    const zoom = () => app.evaluate(() => window.__photopane.document().zoom);
    const z = await zoom();
    await app.evaluate(() => window.__photopane.setTool('hand'));
    await countDoubleClicks(app);
    await doubleClickCanvasSizeOk(app);
    expect(await zoom()).toBe(z);
    await app.waitForTimeout(600);
    await doubleClickAt(app, 1200, 800);
    await expect.poll(zoom).toBeLessThan(z);
    expect(await doubleClicks(app)).toBe(2);
  });
});

test('a press that pans with the wheel pressed is not half of the tool\'s double click', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200 });
    await pp.setTool('perspCrop');
  });
  await countDoubleClicks(app);
  const p = await app.evaluate(() => window.__photopane.toScreen(150, 100));
  // such a press, and at once a click that the browser counts as the second of a double click
  await app.mouse.move(p.x, p.y);
  await app.mouse.down({ button: 'middle' });
  await app.mouse.up({ button: 'middle' });
  await app.mouse.down({ clickCount: 2 });
  await app.mouse.up({ clickCount: 2 });
  await settle(app);
  expect(await doubleClicks(app)).toBe(1);
  expect(await size(app)).toEqual([300, 200]);
  expect(await steps(app)).toEqual(['h.new']);
});
