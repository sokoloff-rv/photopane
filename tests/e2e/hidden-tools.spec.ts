import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

/** The toolbar as shown: each button's name, '-' for a group's separator, '•••' for the hidden tools' button. */
const toolbar = (page: Page) => page.locator('.tools > *').evaluateAll(ns => ns.map(n =>
  n.classList.contains('tool-sep') ? '-' : n.classList.contains('tool-more') ? '•••' : n.getAttribute('aria-label')!));
const button = (page: Page, name: string) => page.locator(`.tools > .tool-btn[aria-label="${name}"]`);
const more = (page: Page) => page.locator('.tools > .tool-more');
const popup = (page: Page) => page.locator('.hidden-tools');
const tool = (page: Page) => page.evaluate(() => window.__photopane.tool().id);
const remembered = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('pp.settings') || '{}').hiddenTools);

/** A right click on a tool's button, then the item of its menu. */
async function hide(page: Page, name: string) {
  await button(page, name).click({ button: 'right' });
  await page.locator('.ctx-menu .menu-item', { hasText: 'Hide Tool' }).click();
  await expect(button(page, name)).toHaveCount(0);
}

test.describe('hiding tools from the toolbar', () => {
  test('a right click hides a tool; ••• at the end lists it, chooses it, and shows it again', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    const all = await toolbar(app);
    expect(all).not.toContain('•••');
    await expect(more(app)).toHaveCount(0);

    // Clone Stamp, then the whole Gradient group: the buttons close up, no separator is left twice or at an end
    await hide(app, 'Clone Stamp');
    await hide(app, 'Gradient');
    await hide(app, 'Paint Bucket');
    const shown = await toolbar(app);
    expect(shown).toEqual([...all.filter(n => !['Clone Stamp', 'Gradient', 'Paint Bucket'].includes(n)).join('|').replace('-|-', '-').split('|'), '•••']);
    expect(shown.join('|')).toContain('Eraser|-|Blur');
    expect(shown.join('|')).not.toContain('-|-');
    // ••• is the last button, right before the colours
    await expect(more(app)).toBeVisible();
    await expect(more(app)).toHaveAttribute('aria-label', 'Hidden tools');
    const [m, sw] = [await more(app).boundingBox(), await app.locator('.toolbar .swatches').boundingBox()];
    expect(m!.y + m!.height).toBeLessThanOrEqual(sw!.y);
    expect(await remembered(app)).toEqual(['stamp', 'gradient', 'bucket']);

    // its list: the hidden tools in the toolbar's order, with their keys
    await more(app).click();
    await expect(popup(app)).toBeVisible();
    await expect(popup(app).locator('.ht-item .mi-label')).toHaveText(['Clone Stamp', 'Gradient', 'Paint Bucket']);
    await expect(popup(app).locator('.ht-item .mi-key')).toHaveText(['S', 'G', '']);
    // a second click on ••• closes it
    await more(app).click();
    await expect(popup(app)).toHaveCount(0);

    // a click on one chooses it, and it stays hidden; ••• shows it is on
    await more(app).click();
    await popup(app).locator('.ht-item', { hasText: 'Paint Bucket' }).click();
    await expect(popup(app)).toHaveCount(0);
    expect(await tool(app)).toBe('bucket');
    await expect(button(app, 'Paint Bucket')).toHaveCount(0);
    await expect(more(app)).toHaveClass(/\bon\b/);
    await expect(more(app)).toHaveAttribute('aria-label', 'Hidden tools — Paint Bucket');
    expect(await more(app).getAttribute('data-icon')).toBe('bucket');
    await expect(app.locator('.tools > .tool-btn.on')).toHaveCount(1);

    // a shown tool chosen: ••• goes back to its dots
    await button(app, 'Brush').click();
    await expect(more(app)).not.toHaveClass(/\bon\b/);
    expect(await more(app).getAttribute('data-icon')).toBe('more');
    // a hidden tool's key still chooses it
    await app.keyboard.press('s');
    expect(await tool(app)).toBe('stamp');
    await expect(more(app)).toHaveClass(/\bon\b/);
    await expect(more(app)).toHaveAttribute('aria-label', 'Hidden tools — Clone Stamp (S)');
    await more(app).click();
    await expect(popup(app).locator('.ht-item.on .mi-label')).toHaveText('Clone Stamp');
    await app.keyboard.press('Escape');
    await expect(popup(app)).toHaveCount(0);

    // the eye in a row shows that tool again (the list stays open with the others)
    await more(app).click();
    await popup(app).locator('.ht-item', { hasText: 'Gradient' }).locator('.ht-show').click();
    await expect(button(app, 'Gradient')).toBeVisible();
    await expect(popup(app).locator('.ht-item .mi-label')).toHaveText(['Clone Stamp', 'Paint Bucket']);
    expect(await tool(app), 'showing a tool does not choose it').toBe('stamp');
    // a right click on a row: Show Tool
    await popup(app).locator('.ht-item', { hasText: 'Clone Stamp' }).click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Show Tool' }).click();
    await expect(button(app, 'Clone Stamp')).toBeVisible();
    // the chosen tool shown again is lit on its own button, ••• is not
    await expect(button(app, 'Clone Stamp')).toHaveClass(/\bon\b/);
    await expect(more(app)).not.toHaveClass(/\bon\b/);
    expect(await remembered(app)).toEqual(['bucket']);

    // the last one shown: ••• goes
    await more(app).click();
    await popup(app).locator('.ht-show').click();
    await expect(more(app)).toHaveCount(0);
    await expect(popup(app)).toHaveCount(0);
    expect(await toolbar(app)).toEqual(all);
    expect(await remembered(app)).toBeUndefined();
  });

  test('Show All Tools, from the list and from a button\'s menu; Move cannot be hidden', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    const all = await toolbar(app);
    // the tool that is on, hidden: it stays on, shown by •••
    await button(app, 'Eraser').click();
    await hide(app, 'Eraser');
    expect(await tool(app)).toBe('eraser');
    await expect(more(app)).toHaveClass(/\bon\b/);
    // Enter on ••• opens its list and closes it again
    await more(app).focus();
    await app.keyboard.press('Enter');
    await expect(popup(app).locator('.ht-item.on .mi-label')).toHaveText('Eraser');
    await app.keyboard.press('Enter');
    await expect(popup(app)).toHaveCount(0);
    for (const name of ['Hand', 'Type', 'Shape', 'Marquee']) await hide(app, name);
    // the last group gone: no separator after Burn, ••• right after it
    expect((await toolbar(app)).slice(-3)).toEqual(['Dodge', 'Burn', '•••']);
    expect((await toolbar(app)).slice(0, 3)).toEqual(['Move', '-', 'Lasso']);
    await more(app).click();
    await popup(app).locator('.menu-item', { hasText: 'Show All Tools' }).click();
    expect(await toolbar(app)).toEqual(all);
    await expect(more(app)).toHaveCount(0);

    await hide(app, 'Smudge');
    await hide(app, 'Eyedropper');
    await button(app, 'Brush').click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Show All Tools' }).click();
    expect(await toolbar(app)).toEqual(all);

    // Move: its item is there, but not available
    await button(app, 'Move').click({ button: 'right' });
    const item = app.locator('.ctx-menu .menu-item').first();
    await expect(item).toHaveText(/Move cannot be hidden/);
    await expect(item).toHaveClass(/disabled/);
    await item.click();
    await app.keyboard.press('Escape');
    await expect(button(app, 'Move')).toBeVisible();
    expect(await remembered(app)).toBeUndefined();
  });

  test('with the list open, Enter and the arrow keys belong to it: Free Transform behind it is neither applied nor nudged', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: null });
      await pp.addLayer({ name: 'Box', x: 50, y: 30, width: 60, height: 40, fill: 'rgb(220,40,40)' });
      await pp.setTool('move');
    });
    await hide(app, 'Brush');
    await app.keyboard.press('Control+t');
    await expect.poll(() => tool(app)).toBe('transform');
    const box = () => app.evaluate(() => window.__photopane.transform()!.aff);
    const was = await box();
    await more(app).click();
    await expect(popup(app)).toBeVisible();
    // the arrows do nothing, the list stays
    for (const k of ['ArrowRight', 'ArrowDown']) await app.keyboard.press(k);
    await app.evaluate(() => window.__photopane.settle());
    await expect(popup(app)).toBeVisible();
    expect(await box()).toEqual(was);
    // Enter closes the list: the transform is still under way
    await app.keyboard.press('Enter');
    await expect(popup(app)).toHaveCount(0);
    await app.evaluate(() => window.__photopane.settle());
    expect(await tool(app)).toBe('transform');
    expect(await box()).toEqual(was);
    // (the list closed, Enter is the tool's again)
    await app.keyboard.press('Enter');
    await expect.poll(() => tool(app)).toBe('move');
  });

  test('remembered after a restart (unknown tools ignored); Reset All Settings shows every tool again', async ({ app }) => {
    const all = await toolbar(app);
    await hide(app, 'Sharpen');
    await hide(app, 'Perspective Crop');
    // a newer version's tool in the settings, and Move, which cannot be hidden: both ignored
    await app.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('pp.settings')!);
      s.hiddenTools.push('someFutureTool', 'move');
      localStorage.setItem('pp.settings', JSON.stringify(s));
    });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await expect(button(app, 'Sharpen')).toHaveCount(0);
    await expect(button(app, 'Perspective Crop')).toHaveCount(0);
    await expect(button(app, 'Move')).toBeVisible();
    await more(app).click();
    await expect(popup(app).locator('.ht-item .mi-label')).toHaveText(['Perspective Crop', 'Sharpen']);
    await app.keyboard.press('Escape');

    await app.evaluate(() => window.__photopane.run('settings'));
    await dialog(app, 'Settings').locator('.btn', { hasText: 'Reset All Settings' }).click();
    await dialog(app, 'PhotoPane').locator('.btn.primary').click();
    await expect(more(app)).toHaveCount(0);
    expect(await toolbar(app)).toEqual(all);
    expect(await remembered(app)).toBeUndefined();
  });

  test('in a low window the toolbar wraps by the buttons shown, ••• last', async ({ app }) => {
    await app.setViewportSize({ width: 1200, height: 420 });
    const columns = () => app.locator('.tools > .tool-btn').evaluateAll(bs => new Set(bs.map(b => Math.round(b.getBoundingClientRect().left))).size);
    await expect.poll(columns).toBeGreaterThan(1);
    const before = await columns();
    // the toolbar as wide as the columns it fills, no empty one
    const fits = async () => (await app.locator('.tools').boundingBox())!.width === (await columns()) * 33 - 3;
    expect(await fits()).toBe(true);
    // hidden until one column fewer is needed
    const names = ['Sharpen', 'Smudge', 'Burn', 'Shape', 'Color Replacement', 'Perspective Crop', 'Magic Wand', 'Spot Healing Brush', 'Paint Bucket', 'Eyedropper', 'Clone Stamp'];
    for (const name of names) await hide(app, name);
    await expect.poll(columns).toBeLessThan(before);
    expect(await fits()).toBe(true);
    // every button inside the toolbar, none on the colours, ••• the last of them (lowest of the last column)
    const boxes = await app.locator('.tools > .tool-btn').evaluateAll(bs => bs.map(b => { const r = b.getBoundingClientRect(); return { x: r.left, y: r.top, b: r.bottom, more: b.classList.contains('tool-more') }; }));
    const tb = (await app.locator('.toolbar').boundingBox())!, sw = (await app.locator('.toolbar .swatches').boundingBox())!;
    for (const r of boxes) { expect(r.x).toBeGreaterThanOrEqual(tb.x); expect(r.b).toBeLessThanOrEqual(sw.y); }
    const last = boxes[boxes.length - 1];
    expect(last.more).toBe(true);
    expect(boxes.every(r => r.x < last.x || (r.x === last.x && r.y <= last.y))).toBe(true);
    // the list opens beside it, inside the window
    await more(app).click();
    const p = (await popup(app).boundingBox())!;
    expect(p.y + p.height).toBeLessThanOrEqual(420);
    expect(p.x).toBeGreaterThanOrEqual(last.x + 30);
    await expect(popup(app).locator('.ht-item')).toHaveCount(names.length);
  });
});
