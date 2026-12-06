import { test, expect, expectColor, pixel, dialog } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Image → Image Size and Image → Canvas Size: both have the current size, Scale in percent, Width and Height in
 * pixels and Constrain proportions (on in Image Size, off in Canvas Size); Canvas Size then the anchor and the colour
 * of the new border.
 */

/** A white 200 × 100 picture with a red 20 × 10 mark in its top left corner. */
async function picture(page: Page) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 200, height: 100 });
    await pp.fillRect(undefined, { x: 0, y: 0, w: 20, h: 10 }, '#ff0000');
  });
}
const size = (page: Page) => page.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
/**
 * The window (by its title) open and standing still: its opening animation over and its field focused, both of which
 * the window does a moment after it opens. Before that, a pop-up opened under a field is closed again when the
 * animation starts late, and text typed into a field can go to Width when the focus comes to it.
 */
async function opened(page: Page, title: string) {
  const dlg = dialog(page, title);
  await expect(dlg).toBeVisible();
  await dlg.evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
  await expect(dlg.locator('input:focus')).toHaveCount(1);
  return dlg;
}
const canvasSize = async (page: Page) => {
  await page.evaluate(() => window.__photopane.run('canvasSize'));
  return opened(page, 'Canvas Size');
};
/** A field of the window by the label of its row, its value typed as the user does (Tab to the next one). */
const field = (page: Page, label: string, title = 'Canvas Size') => dialog(page, title).locator('.form-row', { has: page.locator('label', { hasText: new RegExp(`^${label}$`) }) }).locator('input.num-input');
async function type(page: Page, label: string, value: string, title = 'Canvas Size') {
  await field(page, label, title).fill(value);
  await field(page, label, title).press('Tab');
}
const ok = (page: Page, title = 'Canvas Size') => dialog(page, title).locator('.btn.primary').click();

test.describe('Canvas Size', () => {
  test('has Scale, Width and Height in pixels and Constrain proportions off; no units or relative choice', async ({ app }) => {
    // (a unit remembered by an earlier version is left alone)
    await app.evaluate(() => localStorage.setItem('pp.settings', JSON.stringify({ canvasUnit: 'pct' })));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app);
    const dlg = await canvasSize(app);
    const labels = await dlg.locator('.form-row > label').allTextContents();
    expect(labels.slice(0, 4)).toEqual(['Current', 'Scale', 'Width', 'Height']);
    expect(labels).not.toContain('Units');
    await expect(dlg.locator('.form-row').first()).toContainText('200 × 100 px');
    await expect(field(app, 'Scale')).toHaveValue('100.0');
    await expect(field(app, 'Width')).toHaveValue('200');
    await expect(field(app, 'Height')).toHaveValue('100');
    await expect(dlg.locator('label.check', { hasText: 'Constrain proportions' }).locator('input')).not.toBeChecked();
    await expect(dlg.locator('label.check')).toHaveCount(1);
    await expect(dlg.locator('.align-grid button')).toHaveCount(9);
    await expect(dlg.locator('select')).toHaveCount(1);
  });

  test('Scale 150 % makes a 200 × 100 canvas 300 × 150 around the picture; Undo brings it back', async ({ app }) => {
    await picture(app);
    await canvasSize(app);
    await type(app, 'Scale', '150');
    await expect(field(app, 'Width')).toHaveValue('300');
    await expect(field(app, 'Height')).toHaveValue('150');
    await ok(app);
    await expect.poll(() => size(app)).toEqual([300, 150]);
    // the anchor in the middle: 50 px added on the left and right, 25 at the top and bottom, transparent
    expect(await pixel(app, 49, 24)).toEqual([0, 0, 0, 0]);
    expect(await pixel(app, 50, 25)).toEqual([255, 0, 0, 255]);
    expect(await pixel(app, 69, 34)).toEqual([255, 0, 0, 255]);
    expect(await pixel(app, 70, 35)).toEqual([255, 255, 255, 255]);
    expect(await pixel(app, 249, 124)).toEqual([255, 255, 255, 255]);
    expect(await pixel(app, 250, 125)).toEqual([0, 0, 0, 0]);
    expect((await app.evaluate(() => window.__photopane.history().steps)).at(-1)).toBe('cmd.canvasSize');

    await app.evaluate(() => window.__photopane.undo());
    await expect.poll(() => size(app)).toEqual([200, 100]);
    expect(await pixel(app, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(await pixel(app, 20, 10)).toEqual([255, 255, 255, 255]);
  });

  test('a width typed with proportions off changes only the width', async ({ app }) => {
    await picture(app);
    await canvasSize(app);
    await type(app, 'Width', '260');
    await expect(field(app, 'Height')).toHaveValue('100');
    await expect(field(app, 'Scale')).toHaveValue('130.0');
    await ok(app);
    await expect.poll(() => size(app)).toEqual([260, 100]);
    expect(await pixel(app, 30, 0)).toEqual([255, 0, 0, 255]);
  });

  test('a sum typed in a field adds to the side', async ({ app }) => {
    await picture(app);
    await canvasSize(app);
    await type(app, 'Width', '200+50');
    await expect(field(app, 'Width')).toHaveValue('250');
    await type(app, 'Height', '100+20*2');
    await expect(field(app, 'Height')).toHaveValue('140');
    await ok(app);
    await expect.poll(() => size(app)).toEqual([250, 140]);
  });

  test('with Constrain proportions on, a side typed sets the other one', async ({ app }) => {
    await picture(app);
    const dlg = await canvasSize(app);
    await dlg.locator('label.check', { hasText: 'Constrain proportions' }).click();
    await type(app, 'Width', '400');
    await expect(field(app, 'Height')).toHaveValue('200');
    await type(app, 'Height', '60');
    await expect(field(app, 'Width')).toHaveValue('120');
    await ok(app);
    // (smaller than the picture: the canvas is cut around the middle)
    await expect.poll(() => size(app)).toEqual([120, 60]);
  });

  test('a canvas larger than the limits is refused, the window stays open with the values', async ({ app }) => {
    await picture(app);
    await canvasSize(app);
    await type(app, 'Width', '30000');
    await type(app, 'Height', '20000');
    await ok(app);
    await expect.poll(() => app.evaluate(() => window.__photopane.toasts().some(t => t.error && t.text.includes('30,000 × 20,000')))).toBe(true);
    await expect(dialog(app, 'Canvas Size')).toBeVisible();
    await expect(field(app, 'Width')).toHaveValue('30000');
    expect(await size(app)).toEqual([200, 100]);
    // a side set by the other one past what the fields allow (30000 px high is 60000 px wide here)
    await dialog(app, 'Canvas Size').locator('label.check', { hasText: 'Constrain proportions' }).click();
    await type(app, 'Height', '30000');
    await expect(field(app, 'Width')).toHaveValue('60000');
    await ok(app);
    await expect.poll(() => app.evaluate(() => window.__photopane.toasts().some(t => t.error && t.text.includes('60,000 × 30,000')))).toBe(true);
    await expect(dialog(app, 'Canvas Size')).toBeVisible();
    expect(await size(app)).toEqual([200, 100]);
    await dialog(app, 'Canvas Size').locator('.btn', { hasText: 'Cancel' }).click();
    await expect(dialog(app, 'Canvas Size')).toHaveCount(0);
    expect(await size(app)).toEqual([200, 100]);
    expect((await app.evaluate(() => window.__photopane.history().steps)).at(-1)).not.toBe('cmd.canvasSize');
  });

  test('a picture already wider than the limit keeps its width when only its height changes, and can be made a little narrower', async ({ app }) => {
    // (as one opened from a file: a new picture cannot have a side over 30000 px)
    await app.evaluate(() => window.__photopane.newDocument({ width: 31000, height: 60 }));
    await canvasSize(app);
    await expect(field(app, 'Width')).toHaveValue('31000');
    await type(app, 'Height', '80');
    await ok(app);
    await expect.poll(() => size(app)).toEqual([31000, 80]);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);

    // a side can be typed up to the picture's longest side, no more
    await canvasSize(app);
    await type(app, 'Width', '40000');
    await expect(field(app, 'Width')).toHaveValue('31000');
    await type(app, 'Width', '30500');
    await expect(field(app, 'Width')).toHaveValue('30500');
    await ok(app);
    await expect.poll(() => size(app)).toEqual([30500, 80]);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);

    // (Image Size has the same fields)
    await app.evaluate(() => window.__photopane.run('imageSize'));
    await opened(app, 'Image Size');
    await type(app, 'Width', '30200', 'Image Size');
    await expect(field(app, 'Width', 'Image Size')).toHaveValue('30200');
    await ok(app, 'Image Size');
    await expect.poll(() => size(app)).toEqual([30200, 79]);
  });
});

test.describe('Image Size', () => {
  test('keeps proportions at first; Scale and a typed side resize the picture', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => window.__photopane.run('imageSize'));
    const dlg = await opened(app, 'Image Size');
    expect((await dlg.locator('.form-row > label').allTextContents()).slice(0, 4)).toEqual(['Current', 'Scale', 'Width', 'Height']);
    await expect(dlg.locator('label.check', { hasText: 'Constrain proportions' }).locator('input')).toBeChecked();
    await type(app, 'Scale', '50', 'Image Size');
    await expect(field(app, 'Width', 'Image Size')).toHaveValue('100');
    await expect(field(app, 'Height', 'Image Size')).toHaveValue('50');
    await type(app, 'Width', '300', 'Image Size');
    await expect(field(app, 'Height', 'Image Size')).toHaveValue('150');
    await expect(field(app, 'Scale', 'Image Size')).toHaveValue('150.0');
    await expect(dlg).toContainText('150% × 150%');
    await ok(app, 'Image Size');
    await expect.poll(() => size(app)).toEqual([300, 150]);
    // scaled, not extended: the mark is half as large again (30 × 15 px), from the corner
    expectColor(await pixel(app, 24, 10), [255, 0, 0, 255], 2, 'inside the mark');
    expectColor(await pixel(app, 36, 20), [255, 255, 255, 255], 2, 'past the mark');
    expect((await app.evaluate(() => window.__photopane.history().steps)).at(-1)).toBe('cmd.imageSize');
  });

  test('Resolution offers the usual densities in a list, and any other can be typed; the pixels stay as they are', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => window.__photopane.run('imageSize'));
    const res = (await opened(app, 'Image Size')).locator('.form-row', { has: app.locator('label', { hasText: /^Resolution$/ }) });
    await res.locator('.num-arrow').click();
    await expect(res.locator('.num-pop')).toBeVisible();
    await expect(res.locator('.num-preset')).toHaveText(['72 px/in', '96 px/in', '150 px/in', '300 px/in']);
    await expect(res.locator('input[type=range]')).toHaveCount(0);
    await res.locator('.num-preset', { hasText: /^300 / }).click();
    await expect(res.locator('.num-pop')).toBeHidden();
    await expect(field(app, 'Resolution', 'Image Size')).toHaveValue('300');
    await ok(app, 'Image Size');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().ppi)).toBe(300);
    expect(await size(app)).toEqual([200, 100]);
    expect((await app.evaluate(() => window.__photopane.history().steps)).at(-1)).toBe('cmd.imageSize');

    await app.evaluate(() => window.__photopane.run('imageSize'));
    await opened(app, 'Image Size');
    await type(app, 'Resolution', '240', 'Image Size');
    await ok(app, 'Image Size');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().ppi)).toBe(240);
  });
});

test.describe('Image Size and Canvas Size', () => {
  test('a number typed as soon as the window opens is the width in pixels, and Enter applies it', async ({ app }) => {
    await picture(app);
    for (const [id, title, typed, expected] of [['canvasSize', 'Canvas Size', '1200', [1200, 100]], ['imageSize', 'Image Size', '600', [600, 50]]] as const) {
      await app.evaluate(id => window.__photopane.run(id), id);
      const dlg = dialog(app, title);
      // (the window gives one of its fields the focus just after it opens)
      await expect(dlg.locator('input:focus')).toHaveCount(1);
      await app.keyboard.type(typed);
      await app.keyboard.press('Enter');
      await expect(dlg).toHaveCount(0);
      await expect.poll(() => size(app)).toEqual(expected);
    }
  });

  test('in Russian, the line under the fields has a decimal comma and counts megapixels in «Мп»', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await app.evaluate(() => window.__photopane.newDocument({ width: 1000, height: 600 }));
    // (Image Size keeps the proportions: 333 × 200 px; Canvas Size does not: 333 × 600 px)
    for (const [id, title, after] of [['imageSize', 'Размер изображения', '33,3% × 33,3% · 0,1 Мп'], ['canvasSize', 'Размер холста', '33,3% × 100% · 0,2 Мп']]) {
      await app.evaluate(id => window.__photopane.run(id), id);
      const line = (await opened(app, title)).locator('.form-row .muted.mono');
      await expect(line).toHaveText('100% × 100% · 0,6 Мп');
      await type(app, 'Ширина', '333', title);
      await expect(line).toHaveText(after);
      await dialog(app, title).locator('.btn', { hasText: 'Отмена' }).click();
      await expect(dialog(app, title)).toHaveCount(0);
    }
  });
});
