import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// The order of the tools on the toolbar, by where the buttons lie on the screen: one column when the window is tall
// enough, and in a lower one two or more, filled row by row, so that tools that belong together stay side by side.

/** The tools as pairs, the way two columns show them. */
const PAIRS = [
  ['Move', 'Marquee'], ['Lasso', 'Magic Wand'], ['Crop', 'Perspective Crop'], ['Eyedropper', 'Spot Healing Brush'],
  ['Brush', 'Color Replacement'], ['Clone Stamp', 'Eraser'], ['Gradient', 'Paint Bucket'], ['Blur', 'Sharpen'],
  ['Dodge', 'Burn'], ['Type', 'Shape'], ['Smudge', 'Hand'],
];
const ORDER = PAIRS.flat();

/** The toolbar as seen: its rows from the top, each with the names of its buttons from the left. */
const rows = (page: Page) => page.locator('.tools > .tool-btn').evaluateAll(bs => {
  const byTop = new Map<number, { x: number; name: string }[]>();
  for (const b of bs) {
    const r = b.getBoundingClientRect(), y = Math.round(r.top);
    byTop.set(y, [...(byTop.get(y) ?? []), { x: r.left, name: b.getAttribute('aria-label')! }]);
  }
  return [...byTop].sort((a, b) => a[0] - b[0]).map(([, row]) => row.sort((a, b) => a.x - b.x).map(b => b.name));
});
/** The buttons lie in straight columns, 33 pixels apart, inside the toolbar and above the colours. */
async function expectTidy(page: Page, columns: number) {
  const at = await page.locator('.tools > .tool-btn').evaluateAll(bs => bs.map(b => { const r = b.getBoundingClientRect(); return { x: r.left, bottom: r.bottom }; }));
  const bar = (await page.locator('.toolbar').boundingBox())!, colors = (await page.locator('.toolbar .swatches').boundingBox())!;
  const xs = [...new Set(at.map(b => Math.round(b.x)))].sort((a, b) => a - b);
  expect(xs).toEqual(Array.from({ length: columns }, (_, i) => xs[0] + i * 33));
  expect(xs[0]).toBeGreaterThanOrEqual(bar.x);
  expect(xs[columns - 1] + 30).toBeLessThanOrEqual(bar.x + bar.width);
  for (const b of at) expect(b.bottom).toBeLessThanOrEqual(colors.y);
}

test.describe('the order of the tools on the toolbar', () => {
  test('in a tall window: one column, Smudge after Shape', async ({ app }) => {
    await expect.poll(() => rows(app)).toEqual(ORDER.map(name => [name]));
    await expectTidy(app, 1);
  });

  test('in a lower window: two columns filled row by row, the pairs side by side; one column again in a tall one', async ({ app }) => {
    // (620: the lowest the desktop app's window goes)
    await app.setViewportSize({ width: 1200, height: 620 });
    await expect.poll(() => rows(app)).toEqual(PAIRS);
    await expectTidy(app, 2);
    await app.setViewportSize({ width: 1200, height: 900 });
    await expect.poll(() => rows(app)).toEqual(ORDER.map(name => [name]));
  });

  test('in a very low window: three columns, row by row too', async ({ app }) => {
    await app.setViewportSize({ width: 1200, height: 420 });
    await expect.poll(() => rows(app)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map(i => ORDER.slice(i * 3, i * 3 + 3)));
    await expectTidy(app, 3);
  });

  test('in two columns with tools hidden: the rest close up, then ••• and beside it the hidden tool that is on', async ({ app }) => {
    await app.setViewportSize({ width: 1200, height: 620 });
    await expect.poll(() => rows(app)).toEqual(PAIRS);
    for (const name of ['Clone Stamp', 'Eraser']) {
      await app.locator(`.tools > .tool-btn[aria-label="${name}"]`).click({ button: 'right' });
      await app.locator('.ctx-menu .menu-item', { hasText: 'Hide from Toolbar' }).click();
    }
    const left = PAIRS.filter(p => p[0] !== 'Clone Stamp');
    await expect.poll(() => rows(app)).toEqual([...left, ['Hidden tools']]);
    await app.keyboard.press('e');
    await expect.poll(() => rows(app)).toEqual([...left, ['Hidden tools', 'Eraser']]);
    await expectTidy(app, 2);
  });
});
