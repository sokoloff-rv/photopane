import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

/**
 * The right column (ui/panels/panel.ts, styles.css): Navigator, History and Layers, one under the other. On a short
 * window, or with a larger text size, the Navigator and History give up height so that the Layers panel keeps room for
 * its rows and stays above the status bar; a folded panel is its head alone; the splitters stop where the panels' own
 * minimums are, and moving one changes only the panel above it and the Layers panel.
 */

type Size = 'normal' | 'xlarge';
async function start(page: Page, size: Size, width = 1024, height = 640) {
  await page.setViewportSize({ width, height });
  await page.addInitScript(s => { try { if (s === 'normal') localStorage.removeItem('pp.textSize'); else localStorage.setItem('pp.textSize', s); } catch { /* no storage */ } }, size);
  await page.reload();
  await page.waitForFunction(() => !!window.__photopane);
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300 });
    for (let i = 0; i < 12; i++) await pp.addLayer({ name: `Layer ${i}` });
  });
}
/** Top and bottom of a part of the window, in CSS pixels. */
const span = (page: Page, selector: string) => page.locator(selector).first().evaluate(e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; });
const minHeight = (page: Page, selector: string) => page.locator(selector).first().evaluate(e => parseFloat(getComputedStyle(e).minHeight) || 0);
/**
 * A mouse drag of the splitter under a panel, by dy pixels; `held`: called before the button is let go, with the
 * splitter where it was dragged to.
 */
async function dragSplitter(page: Page, panel: 'nav' | 'hist', dy: number, held?: () => Promise<void>) {
  const b = (await page.locator(`.panel.${panel} + .panel-resizer`).boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy / 2, { steps: 4 });
  await page.mouse.move(x, y + dy, { steps: 4 });
  await held?.();
  await page.mouse.up();
}
const height = async (page: Page, panel: string) => (await span(page, `.panel.${panel}`)).height;

test.describe('the panel column', () => {
  for (const size of ['normal', 'xlarge'] as Size[]) {
    test(`at ${size}, on a short window the Layers panel stays above the status bar, with room for its rows`, async ({ app }) => {
      await start(app, size);
      const layers = await span(app, '.panel.layers'), bottom = await span(app, '.layers-bottom'), status = await span(app, '.statusbar');
      expect(bottom.bottom, 'the Layers panel\'s buttons above the status bar').toBeLessThanOrEqual(status.top + 0.5);
      expect(layers.height).toBeGreaterThanOrEqual(await minHeight(app, '.panel.layers') - 0.5);
      // (the Navigator and History gave up height, down to no less than their minimums)
      for (const p of ['.panel.nav', '.panel.hist']) expect((await span(app, p)).height).toBeGreaterThanOrEqual(await minHeight(app, p) - 0.5);
      expect((await span(app, '.panel.nav')).height).toBeLessThan(230);
    });

    test(`at ${size}, a folded panel is as tall as its head, and unfolded it comes back`, async ({ app }) => {
      await start(app, size, 1440, 900);
      for (const p of ['nav', 'hist', 'layers']) {
        const before = await span(app, `.panel.${p}`);
        await app.locator(`.panel.${p} .panel-title`).click();
        await expect(app.locator(`.panel.${p}`)).toHaveClass(/collapsed/);
        const head = await span(app, `.panel.${p} .panel-head`);
        // (its head and the line under it)
        expect((await span(app, `.panel.${p}`)).height, `folded ${p}`).toBeLessThanOrEqual(head.height + 1.5);
        await app.locator(`.panel.${p} .panel-title`).click();
        await expect(app.locator(`.panel.${p}`)).not.toHaveClass(/collapsed/);
        expect((await span(app, `.panel.${p}`)).height, `unfolded ${p}`).toBeCloseTo(before.height, 0);
      }
    });
  }

  test('on a short window a splitter moves only its panel and the Layers panel, and stops at the panels\' minimums', async ({ app }) => {
    await start(app, 'normal');
    const navMin = await minHeight(app, '.panel.nav'), histMin = await minHeight(app, '.panel.hist');
    // (the Navigator and History shrunk to fit, the Layers panel at its minimum)
    expect(await height(app, 'layers')).toBeCloseTo(await minHeight(app, '.panel.layers'), 0);
    const nav = await height(app, 'nav'), hist = await height(app, 'hist');
    expect(nav).toBeLessThan(230);
    // down: no room for the Navigator to take, and History keeps its height; let go, all is as it was, nothing kept
    await dragSplitter(app, 'nav', 120, async () => {
      expect(await height(app, 'nav')).toBeCloseTo(nav, 0);
      expect(await height(app, 'hist')).toBeCloseTo(hist, 0);
    });
    expect(await height(app, 'nav')).toBeCloseTo(nav, 0);
    expect(await height(app, 'hist')).toBeCloseTo(hist, 0);
    expect(await app.evaluate(() => localStorage.getItem('pp.panelH.nav'))).toBeNull();
    // up by 40: the Navigator follows the mouse, History stays, the Layers panel takes the room
    await dragSplitter(app, 'nav', -40, async () => {
      expect(await height(app, 'nav')).toBeCloseTo(nav - 40, 0);
      expect(await height(app, 'hist')).toBeCloseTo(hist, 0);
    });
    expect(await app.evaluate(() => Number(localStorage.getItem('pp.panelH.nav')))).toBeCloseTo(nav - 40, 0);
    expect((await span(app, '.layers-bottom')).bottom).toBeLessThanOrEqual((await span(app, '.statusbar')).top + 0.5);
    // far up: each stops at its minimum, and that is what is kept
    await dragSplitter(app, 'nav', -400, async () => expect(await height(app, 'nav')).toBeCloseTo(navMin, 0));
    expect(await app.evaluate(() => Number(localStorage.getItem('pp.panelH.nav')))).toBeCloseTo(navMin, 0);
    await dragSplitter(app, 'hist', -400, async () => expect(await height(app, 'hist')).toBeCloseTo(histMin, 0));
    expect(await app.evaluate(() => Number(localStorage.getItem('pp.panelH.hist')))).toBeCloseTo(histMin, 0);
  });

  test('the panel held still while another one\'s splitter moved follows the window again once it is let go', async ({ app }) => {
    // (short: the Navigator and History are shown shrunk, as no height was ever set)
    await start(app, 'normal');
    const hist = await height(app, 'hist');
    await dragSplitter(app, 'hist', -10);
    expect(await app.evaluate(() => Number(localStorage.getItem('pp.panelH.hist')))).toBeCloseTo(hist - 10, 0);
    // a larger window: the Navigator is back at its usual height without a restart, History at the one it was given
    await app.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(() => height(app, 'nav')).toBeCloseTo(230, 0);
    expect(await height(app, 'hist')).toBeCloseTo(hist - 10, 0);
  });
});
