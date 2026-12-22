import { test, expect, expectColor, pixel, dialog } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Image → Image Size and Image → Canvas Size: both have the current size, Units (pixels at first, or centimetres),
 * Scale in percent, Width and Height and Constrain proportions (on in Image Size, off in Canvas Size); Canvas Size then the anchor and the colour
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
  test('has Units (pixels), Scale, Width and Height and Constrain proportions off; no relative choice', async ({ app }) => {
    // (percent, a unit remembered by an earlier version, is not one of these units)
    await app.evaluate(() => localStorage.setItem('pp.settings', JSON.stringify({ canvasUnit: 'pct' })));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app);
    const dlg = await canvasSize(app);
    const labels = await dlg.locator('.form-row > label').allTextContents();
    expect(labels.slice(0, 5)).toEqual(['Current', 'Units', 'Scale', 'Width', 'Height']);
    await expect(dlg.locator('.seg-btn')).toHaveText(['px', 'cm']);
    await expect(dlg.locator('.seg-btn.on')).toHaveText('px');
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
    expect((await dlg.locator('.form-row > label').allTextContents()).slice(0, 5)).toEqual(['Current', 'Units', 'Scale', 'Width', 'Height']);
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

  test('Resolution offers the usual densities in a list, and any other can be typed; the pixels stay as they are (in pixels)', async ({ app }) => {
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

test.describe('Image Size and Canvas Size in centimetres', () => {
  const open = async (page: Page, id: 'imageSize' | 'canvasSize', title: string) => {
    await page.evaluate(id => window.__photopane.run(id), id);
    return opened(page, title);
  };
  const unit = (page: Page, u: string) => page.locator('.dlg .seg-btn', { hasText: new RegExp(`^${u}$`) }).click();
  /** A row of the window by its label. */
  const row = (page: Page, label: string) => page.locator('.dlg .form-row', { has: page.locator('label', { hasText: new RegExp(`^${label}$`) }) });
  /** What Width and Height show in centimetres, and the pixels beside them. */
  async function expectSides(page: Page, title: string, w: [cm: string, px: number], h: [cm: string, px: number]) {
    for (const [label, [cm, px]] of [['Width', w], ['Height', h]] as const) {
      await expect(field(page, label, title)).toHaveValue(cm);
      await expect(row(page, label)).toContainText('cm');
      await expect(row(page, label)).toContainText(`${px} px`);
    }
  }
  const steps = (page: Page) => page.evaluate(() => window.__photopane.history().steps.length);

  test('Image Size: the same size in centimetres at the resolution, and back; a side typed in them gives whole pixels, shown beside', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 1500, height: 1000, ppi: 300 }));
    const dlg = await open(app, 'imageSize', 'Image Size');
    const before = await steps(app);
    // there and back several times: nothing is rounded away
    for (let i = 0; i < 3; i++) {
      await unit(app, 'cm');
      await expectSides(app, 'Image Size', ['12.70', 1500], ['8.47', 1000]);
      await expect(row(app, 'Current')).toContainText('12.7 × 8.47 cm · 300 px/in');
      await unit(app, 'px');
      await expect(field(app, 'Width', 'Image Size')).toHaveValue('1500');
      await expect(field(app, 'Height', 'Image Size')).toHaveValue('1000');
      await expect(row(app, 'Width')).not.toContainText('1500');
      await expect(row(app, 'Current')).toContainText('1500 × 1000 px');
    }
    await unit(app, 'cm');
    await ok(app, 'Image Size');
    await expect(dlg).toHaveCount(0);
    expect([await size(app), await steps(app)]).toEqual([[1500, 1000], before]);

    // 10 cm at 300 px/in are 1181.1 px, the height follows
    await open(app, 'imageSize', 'Image Size');
    await type(app, 'Width', '10', 'Image Size');
    await expectSides(app, 'Image Size', ['10.00', 1181], ['6.67', 787]);
    await expect(field(app, 'Scale', 'Image Size')).toHaveValue('78.7');
    await ok(app, 'Image Size');
    await expect.poll(() => size(app)).toEqual([1181, 787]);
  });

  test('Image Size: centimetres typed stay through another resolution and the pixels follow; with pixels shown, the pixels stay', async ({ app }) => {
    // (200 × 100 px at 72 px/in)
    await picture(app);
    const dlg = await open(app, 'imageSize', 'Image Size');
    await unit(app, 'cm');
    await type(app, 'Width', '10', 'Image Size');
    await expectSides(app, 'Image Size', ['10.00', 283], ['5.00', 142]);
    await type(app, 'Resolution', '300', 'Image Size');
    await expectSides(app, 'Image Size', ['10.00', 1181], ['5.00', 591]);
    await expect(field(app, 'Scale', 'Image Size')).toHaveValue('590.5');
    await expect(dlg).toContainText('590.5% × 591% · 0.7 MP');
    // (Current is the picture as it still is)
    await expect(row(app, 'Current')).toContainText('7.06 × 3.53 cm · 72 px/in');
    await type(app, 'Resolution', '72', 'Image Size');
    await expectSides(app, 'Image Size', ['10.00', 283], ['5.00', 142]);
    // in pixels and back, the centimetres typed are still there
    await unit(app, 'px');
    await unit(app, 'cm');
    await expectSides(app, 'Image Size', ['10.00', 283], ['5.00', 142]);
    // pixels shown: they stay at another resolution, and are other centimetres then
    await unit(app, 'px');
    await type(app, 'Resolution', '144', 'Image Size');
    await expect(field(app, 'Width', 'Image Size')).toHaveValue('283');
    await expect(field(app, 'Height', 'Image Size')).toHaveValue('142');
    await unit(app, 'cm');
    await expectSides(app, 'Image Size', ['4.99', 283], ['2.50', 142]);
    // the resolution typed last, Enter right after it: the print is as typed
    await type(app, 'Width', '10', 'Image Size');
    await field(app, 'Resolution', 'Image Size').fill('300');
    await field(app, 'Resolution', 'Image Size').press('Enter');
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => size(app)).toEqual([1181, 591]);
    expect(await app.evaluate(() => window.__photopane.document().ppi)).toBe(300);
  });

  test('Image Size: with nothing typed, another resolution and back is exactly the picture\'s own size', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 1501, height: 997, ppi: 72 }));
    const dlg = await open(app, 'imageSize', 'Image Size');
    const before = await steps(app);
    await unit(app, 'cm');
    await expectSides(app, 'Image Size', ['52.95', 1501], ['35.17', 997]);
    for (const [ppi, w, h] of [['300', 6254, 4154], ['7', 146, 97], ['72', 1501, 997]] as const) {
      await type(app, 'Resolution', ppi, 'Image Size');
      await expectSides(app, 'Image Size', ['52.95', w], ['35.17', h]);
    }
    await expect(field(app, 'Scale', 'Image Size')).toHaveValue('100.0');
    await ok(app, 'Image Size');
    await expect(dlg).toHaveCount(0);
    expect([await size(app), await steps(app)]).toEqual([[1501, 997], before]);
  });

  test('Image Size: a resolution that takes the centimetres past the limits is refused on OK, the centimetres stay', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 1500, ppi: 72 }));
    const dlg = await open(app, 'imageSize', 'Image Size');
    await unit(app, 'cm');
    await type(app, 'Resolution', '1200', 'Image Size');
    await expectSides(app, 'Image Size', ['105.83', 50000], ['52.92', 25000]);
    await ok(app, 'Image Size');
    await expect.poll(() => app.evaluate(() => window.__photopane.toasts().some(t => t.error && t.text.includes('50,000 × 25,000')))).toBe(true);
    await expect(dlg).toBeVisible();
    await expectSides(app, 'Image Size', ['105.83', 50000], ['52.92', 25000]);
    expect(await size(app)).toEqual([3000, 1500]);
    // a side typed is held to the limit at that resolution, as in pixels (30000 px are 63.5 cm)
    await type(app, 'Width', '100', 'Image Size');
    await expectSides(app, 'Image Size', ['63.50', 30000], ['31.75', 15000]);
    await dlg.locator('.btn', { hasText: 'Cancel' }).click();
    await expect(dlg).toHaveCount(0);
    expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height, d.ppi]; })).toEqual([3000, 1500, 72]);
  });

  test('Canvas Size: a sum, Scale and Constrain proportions work in centimetres', async ({ app }) => {
    // (200 × 100 px at 72 px/in)
    await picture(app);
    const dlg = await open(app, 'canvasSize', 'Canvas Size');
    await unit(app, 'cm');
    await expectSides(app, 'Canvas Size', ['7.06', 200], ['3.53', 100]);
    await type(app, 'Scale', '150');
    await expectSides(app, 'Canvas Size', ['10.58', 300], ['5.29', 150]);
    await type(app, 'Width', '7.06+1');
    await expectSides(app, 'Canvas Size', ['8.06', 228], ['5.29', 150]);
    await dlg.locator('label.check', { hasText: 'Constrain proportions' }).click();
    await type(app, 'Height', '5 cm');
    await expectSides(app, 'Canvas Size', ['10.00', 283], ['5.00', 142]);
    await ok(app);
    await expect.poll(() => size(app)).toEqual([283, 142]);
    // the picture is not scaled: its mark is as large as it was, in the middle's place
    expect(await pixel(app, 41, 21)).toEqual([255, 0, 0, 255]);
    expect(await pixel(app, 60, 30)).toEqual([255, 0, 0, 255]);
    expect(await pixel(app, 61, 31)).toEqual([255, 255, 255, 255]);
  });

  test('after a click on a unit, a number typed goes into Width and Enter applies the window', async ({ app }) => {
    await picture(app);
    // (200 × 100 px at 72 px/in: 10 cm are 283 px)
    const dlg = await open(app, 'canvasSize', 'Canvas Size');
    await unit(app, 'cm');
    await expect(field(app, 'Width')).toBeFocused();
    await app.keyboard.type('10');
    await app.keyboard.press('Enter');
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => size(app)).toEqual([283, 100]);
  });

  test('the limits hold, and the picture\'s own size typed back is exactly that size', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 1178, height: 600, ppi: 1200 }));
    await open(app, 'canvasSize', 'Canvas Size');
    await unit(app, 'cm');
    // (30000 px at 1200 px/in; one pixel is 0.002 cm)
    await type(app, 'Width', '9999');
    await expectSides(app, 'Canvas Size', ['63.50', 30000], ['1.27', 600]);
    await type(app, 'Width', '0');
    await expect(field(app, 'Width')).toHaveValue('0.01');
    await type(app, 'Width', '-5');
    await expect(field(app, 'Width')).toHaveValue('0.01');
    // (2.49 cm are 1176.4 px, but it is how the picture's 1178 px read)
    await type(app, 'Width', '2.49');
    await expectSides(app, 'Canvas Size', ['2.49', 1178], ['1.27', 600]);
    const before = await steps(app);
    await ok(app);
    await expect(dialog(app, 'Canvas Size')).toHaveCount(0);
    expect([await size(app), await steps(app)]).toEqual([[1178, 600], before]);
  });

  test('the unit is remembered for both windows, through a restart too, also when the window is cancelled; a number typed at once is in it', async ({ app }) => {
    await picture(app);
    await open(app, 'imageSize', 'Image Size');
    await unit(app, 'cm');
    await dialog(app, 'Image Size').locator('.btn', { hasText: 'Cancel' }).click();
    await expect(dialog(app, 'Image Size')).toHaveCount(0);
    await open(app, 'canvasSize', 'Canvas Size');
    await expect(dialog(app, 'Canvas Size').locator('.seg-btn.on')).toHaveText('cm');
    await expectSides(app, 'Canvas Size', ['7.06', 200], ['3.53', 100]);

    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app);
    const dlg = await open(app, 'canvasSize', 'Размер холста');
    await expect(dlg.locator('.seg-btn')).toHaveText(['пикс.', 'см']);
    await expect(dlg.locator('.seg-btn.on')).toHaveText('см');
    await expect(row(app, 'Сейчас')).toContainText('7,06 × 3,53 см · 72 пикс./дюйм');
    await expect(row(app, 'Ширина')).toContainText('200 пикс.');
    await app.keyboard.type('10');
    await app.keyboard.press('Enter');
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => size(app)).toEqual([283, 100]);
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
