import { test, expect, pixels, difference, drag, quartersFile } from './helpers';
import type { Page } from '@playwright/test';

// Perspective Crop: a double click inside the frame applies the crop, as Enter and the Apply button do.

/** A 160 × 120 picture of four quarters with the Perspective Crop tool chosen: its frame is 16 and 12 px in from the edges. */
async function start(page: Page) {
  await page.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(page, 160, 120));
  await page.evaluate(() => window.__photopane.setTool('perspCrop'));
  expect(await corners(page)).toEqual(FRAME);
  // every double click the canvas gets is counted, to tell one that did nothing from one that never came
  await page.evaluate(() => {
    (window as any).__dbl = 0;
    document.addEventListener('dblclick', () => { (window as any).__dbl++; }, true);
  });
}
const FRAME = [{ x: 16, y: 12 }, { x: 144, y: 12 }, { x: 144, y: 108 }, { x: 16, y: 108 }];
const corners = (page: Page) => page.evaluate(() => window.__photopane.perspCropCorners());
const steps = (page: Page) => page.evaluate(() => window.__photopane.history().steps);
const size = (page: Page) => page.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
const doubleClicks = (page: Page) => page.evaluate(() => (window as any).__dbl as number);
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
async function doubleClick(page: Page, x: number, y: number) {
  const p = await at(page, x, y);
  await page.mouse.dblclick(p.x, p.y);
  await page.evaluate(() => window.__photopane.settle());
}
/**
 * A drag between document points and, at once after it, a click where it ended that the browser counts as the second
 * of a double click (as a quick click after a short drag is).
 */
async function dragThenClick(page: Page, from: [number, number], to: [number, number]) {
  const a = await at(page, ...from), b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.evaluate(() => window.__photopane.settle());
}

test.describe('Perspective Crop: double click', () => {
  test('inside the frame it applies the crop, with the same result as the Apply button', async ({ app }) => {
    await start(app);
    await doubleClick(app, 80, 60);
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    expect(await size(app)).toEqual([128, 96]);
    expect(await corners(app), 'the frame goes once the crop is made').toBeNull();
    const byDoubleClick = await pixels(app);

    // the same crop by the button, from the same picture and frame
    await app.keyboard.press('Control+z');
    await expect.poll(() => size(app)).toEqual([160, 120]);
    await app.evaluate(async () => { await window.__photopane.setTool('move'); await window.__photopane.setTool('perspCrop'); });
    expect(await corners(app)).toEqual(FRAME);
    await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => size(app)).toEqual([128, 96]);
    expect(difference(await pixels(app), byDoubleClick).max).toBe(0);
  });

  test('inside a frame whose corners were moved it applies that frame', async ({ app }) => {
    await start(app);
    // (View > Snap has no say here: the corners go where they are dragged)
    await drag(app, [16, 12], [40, 24]);
    await drag(app, [144, 12], [120, 24]);
    // (some time after the drags: a double click of its own)
    await app.waitForTimeout(600);
    await doubleClick(app, 80, 70);
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    const [w, h] = await size(app);
    // the frame's top is 80 wide and its bottom 128: 104 between them; its sides are about 87 long
    expect(Math.abs(w - 104) <= 2 && Math.abs(h - 87) <= 2, `${w} × ${h}`).toBe(true);
  });

  test('on a corner, outside the frame, and with no frame it does nothing', async ({ app }) => {
    await start(app);
    await doubleClick(app, 16, 12);
    await doubleClick(app, 144, 108);
    expect(await doubleClicks(app)).toBe(2);
    // outside the frame, in the picture and beside it
    await doubleClick(app, 6, 60);
    await doubleClick(app, -20, 60);
    expect(await doubleClicks(app)).toBe(4);
    expect(await steps(app)).toEqual(['h.open']);
    expect(await size(app)).toEqual([160, 120]);
    expect(await corners(app)).toEqual(FRAME);

    // Esc takes the frame away: a double click neither puts one nor crops
    await app.keyboard.press('Escape');
    expect(await corners(app)).toBeNull();
    await doubleClick(app, 80, 60);
    expect(await doubleClicks(app)).toBe(5);
    expect(await steps(app)).toEqual(['h.open']);
    expect(await size(app)).toEqual([160, 120]);
    expect(await corners(app)).toBeNull();
  });

  test('right after a drag (a frame dragged out, moved, a corner moved) the click that follows does not apply it', async ({ app }) => {
    await start(app);
    // a new frame dragged out, and a click inside it at once
    await app.keyboard.press('Escape');
    await dragThenClick(app, [30, 20], [110, 90]);
    expect(await doubleClicks(app), 'the browser took the click for a double click').toBe(1);
    expect(await steps(app)).toEqual(['h.open']);
    let q = (await corners(app))!;
    expect(q.length).toBe(4);
    expect(Math.abs(q[2].x - 110) <= 1 && Math.abs(q[2].y - 90) <= 1, JSON.stringify(q)).toBe(true);

    // the frame moved by its inside, and a click at once
    await app.waitForTimeout(600);
    await dragThenClick(app, [70, 55], [80, 62]);
    expect(await doubleClicks(app)).toBe(2);
    expect(await steps(app)).toEqual(['h.open']);
    q = (await corners(app))!;
    expect(Math.abs(q[2].x - 120) <= 2 && Math.abs(q[2].y - 97) <= 2, JSON.stringify(q)).toBe(true);

    // a corner moved a little, and a click at once (on the corner still)
    await app.waitForTimeout(600);
    await dragThenClick(app, [q[2].x, q[2].y], [q[2].x + 3, q[2].y + 2]);
    expect(await doubleClicks(app)).toBe(3);
    expect(await steps(app)).toEqual(['h.open']);
    expect(await size(app)).toEqual([160, 120]);

    // a double click of its own inside the frame then applies it
    await app.waitForTimeout(600);
    await doubleClick(app, 80, 60);
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    const [w, h] = await size(app);
    expect(w < 160 && h < 120, `${w} × ${h}`).toBe(true);
  });

  test('the hint in the options bar and the status bar says so', async ({ app }) => {
    await start(app);
    await expect(app.locator('.optionsbar')).toContainText('press Enter or double-click inside the frame');
    await expect(app.locator('.statusbar')).toContainText('press Enter or double-click inside the frame');
  });
});
