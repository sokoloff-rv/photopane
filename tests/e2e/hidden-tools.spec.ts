import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

/**
 * The toolbar as shown: each button's name, '-' for a group's separator, '•••' for the hidden tools' button,
 * '[name]' for the button of a hidden tool that is on.
 */
const toolbar = (page: Page) => page.locator('.tools > *').evaluateAll(ns => ns.map(n =>
  n.classList.contains('tool-sep') ? '-' : n.classList.contains('tool-more') ? '•••'
    : n.classList.contains('tool-temp') ? `[${n.getAttribute('aria-label')}]` : n.getAttribute('aria-label')!));
/** The toolbar with every tool on it, read once it is drawn (it is drawn on the next frame). */
async function wholeToolbar(page: Page) {
  await expect.poll(() => toolbar(page)).toContain('Paint Bucket');
  return toolbar(page);
}
/** A tool's own button in the toolbar (not the one a hidden tool that is on gets under •••). */
const button = (page: Page, name: string) => page.locator(`.tools > .tool-btn:not(.tool-temp)[aria-label="${name}"]`);
const more = (page: Page) => page.locator('.tools > .tool-more');
/** The button of a hidden tool that is on, right after •••. */
const temp = (page: Page) => page.locator('.tools > .tool-temp');
const menuItems = (page: Page) => page.locator('.ctx-menu .menu-item');
const popup = (page: Page) => page.locator('.hidden-tools');
const tool = (page: Page) => page.evaluate(() => window.__photopane.tool().id);
const remembered = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('pp.settings') || '{}').hiddenTools);

/** A right click on a tool's button, then the item of its menu. */
async function hide(page: Page, name: string) {
  await button(page, name).click({ button: 'right' });
  await page.locator('.ctx-menu .menu-item', { hasText: 'Hide from Toolbar' }).click();
  await expect(button(page, name)).toHaveCount(0);
}

test.describe('hiding tools from the toolbar', () => {
  test('a right click hides a tool; ••• at the end lists it, chooses it, and shows it again', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    const all = await wholeToolbar(app);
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

    // a click on one chooses it, and it stays hidden; it gets a button of its own right after •••, lit, while ••• stays
    // as it is (this replaced ••• showing the tool's icon itself)
    await expect(temp(app)).toHaveCount(0);
    await more(app).click();
    await popup(app).locator('.ht-item', { hasText: 'Paint Bucket' }).click();
    await expect(popup(app)).toHaveCount(0);
    expect(await tool(app)).toBe('bucket');
    await expect(button(app, 'Paint Bucket')).toHaveCount(0);
    // (the toolbar is drawn again on the next frame)
    await expect.poll(async () => (await toolbar(app)).slice(-2)).toEqual(['•••', '[Paint Bucket]']);
    await expect(temp(app)).toHaveClass(/\bon\b/);
    await expect(temp(app)).toHaveAttribute('data-icon', 'bucket');
    await expect(temp(app)).toHaveAttribute('data-tip', 'Paint Bucket');
    await expect(more(app)).not.toHaveClass(/\bon\b/);
    await expect(more(app)).toHaveAttribute('aria-label', 'Hidden tools');
    await expect(more(app)).toHaveAttribute('data-icon', 'more');
    await expect(app.locator('.tools > .tool-btn.on')).toHaveCount(1);
    // under •••, in the same column
    const [mb, tb] = [(await more(app).boundingBox())!, (await temp(app).boundingBox())!];
    expect(tb.x).toBe(mb.x);
    expect(tb.y).toBeGreaterThanOrEqual(mb.y + mb.height);
    // lit as any tool that is on: the same background as Brush's button when Brush is on
    const bg = (l: ReturnType<typeof temp>) => l.evaluate(n => getComputedStyle(n).backgroundColor);
    const litTemp = await bg(temp(app));
    // a click on it, as on the button of the tool that is on: nothing changes
    await temp(app).click();
    expect(await tool(app)).toBe('bucket');
    await expect(temp(app)).toHaveClass(/\bon\b/);

    // a shown tool chosen: the button goes
    await button(app, 'Brush').click();
    await expect(temp(app)).toHaveCount(0);
    expect((await toolbar(app)).slice(-1)).toEqual(['•••']);
    await app.mouse.move(600, 300);
    expect(await bg(button(app, 'Brush'))).toBe(litTemp);
    // a hidden tool's key still chooses it, and it gets the button, with its key in the tooltip
    await app.keyboard.press('s');
    expect(await tool(app)).toBe('stamp');
    await expect(temp(app)).toHaveAttribute('aria-label', 'Clone Stamp');
    await expect(temp(app)).toHaveAttribute('data-tip', 'Clone Stamp (S)');
    await expect(more(app)).not.toHaveClass(/\bon\b/);
    await more(app).click();
    await expect(popup(app).locator('.ht-item.on .mi-label')).toHaveText('Clone Stamp');
    await app.keyboard.press('Escape');
    await expect(popup(app)).toHaveCount(0);

    // the eye in a row returns that tool to the toolbar (the list stays open with the others)
    await more(app).click();
    await expect(popup(app).locator('.ht-show').first()).toHaveAttribute('data-tip', 'Return to Toolbar');
    await expect(popup(app).locator('.ht-show').first()).toHaveAttribute('aria-label', 'Return to Toolbar: Clone Stamp');
    await popup(app).locator('.ht-item', { hasText: 'Gradient' }).locator('.ht-show').click();
    await expect(button(app, 'Gradient')).toBeVisible();
    await expect(popup(app).locator('.ht-item .mi-label')).toHaveText(['Clone Stamp', 'Paint Bucket']);
    expect(await tool(app), 'showing a tool does not choose it').toBe('stamp');
    // a right click on a row: the same menu as the button of a hidden tool that is on, and Show All Tools
    await popup(app).locator('.ht-item', { hasText: 'Clone Stamp' }).click({ button: 'right' });
    await expect(menuItems(app)).toHaveText(['Return to Toolbar', 'Show Help', 'Return All Icons to Toolbar']);
    await menuItems(app).filter({ hasText: 'Return to Toolbar' }).click();
    await expect(button(app, 'Clone Stamp')).toBeVisible();
    // the chosen tool shown again is lit on its own button; the button under ••• goes
    await expect(button(app, 'Clone Stamp')).toHaveClass(/\bon\b/);
    await expect(temp(app)).toHaveCount(0);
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

  test('Return All Icons to Toolbar, from the list and from a button\'s menu; Move cannot be hidden', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    const all = await wholeToolbar(app);
    // the tool that is on, hidden: it stays on, its button now under •••
    await button(app, 'Eraser').click();
    await hide(app, 'Eraser');
    expect(await tool(app)).toBe('eraser');
    await expect(temp(app)).toHaveAttribute('aria-label', 'Eraser');
    await expect(more(app)).not.toHaveClass(/\bon\b/);
    // Enter on ••• opens its list and closes it again
    await more(app).focus();
    await app.keyboard.press('Enter');
    await expect(popup(app).locator('.ht-item.on .mi-label')).toHaveText('Eraser');
    await app.keyboard.press('Enter');
    await expect(popup(app)).toHaveCount(0);
    for (const name of ['Hand', 'Smudge', 'Type', 'Shape', 'Marquee']) await hide(app, name);
    // the last groups gone: no separator after Burn, ••• right after it (and the Eraser that is on after •••)
    expect((await toolbar(app)).slice(-4)).toEqual(['Dodge', 'Burn', '•••', '[Eraser]']);
    expect((await toolbar(app)).slice(0, 3)).toEqual(['Move', '-', 'Lasso']);
    await more(app).click();
    await popup(app).locator('.menu-item', { hasText: 'Return All Icons to Toolbar' }).click();
    await expect.poll(() => toolbar(app)).toEqual(all);
    await expect(more(app)).toHaveCount(0);

    await hide(app, 'Smudge');
    await hide(app, 'Eyedropper');
    await button(app, 'Brush').click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Return All Icons to Toolbar' }).click();
    await expect.poll(() => toolbar(app)).toEqual(all);

    // Move: its item is there, but not available
    await button(app, 'Move').click({ button: 'right' });
    await expect(menuItems(app)).toHaveText([/Move cannot be hidden/, 'Show Help']);
    const item = menuItems(app).first();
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

  test('Enter held down to close the list: its auto-repeats do not apply Free Transform behind it, a new press does', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: null });
      await pp.addLayer({ name: 'Box', x: 50, y: 30, width: 60, height: 40, fill: 'rgb(220,40,40)' });
      await pp.setTool('move');
    });
    await hide(app, 'Brush');
    await app.keyboard.press('Control+t');
    await expect.poll(() => tool(app)).toBe('transform');
    await app.keyboard.press('ArrowRight');
    const steps = () => app.evaluate(() => window.__photopane.history().steps);
    const before = await steps();
    await more(app).click();
    await expect(popup(app)).toBeVisible();
    // the first press closes the list; the key held, its repeats (keydown again, `repeat` set) come after it
    await app.keyboard.down('Enter');
    await expect(popup(app)).toHaveCount(0);
    for (let i = 0; i < 4; i++) await app.keyboard.down('Enter');
    await app.evaluate(() => window.__photopane.settle());
    expect(await tool(app)).toBe('transform');
    expect(await steps()).toEqual(before);
    // let go, then pressed again: Enter is the tool's
    await app.keyboard.up('Enter');
    await app.keyboard.press('Enter');
    await expect.poll(() => tool(app)).toBe('move');
    expect(await steps()).toEqual([...before, 'cmd.freeTransform']);
  });

  test('Enter or Esc held down to close the list while a text is typed: their auto-repeats type nothing and end nothing, a new press does', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 400, height: 240, background: '#ffffff' }));
    await hide(app, 'Brush');
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 48 }));
    const editing = () => app.evaluate(() => document.activeElement?.classList.contains('text-input-proxy') ?? false);
    const text = () => app.evaluate(() => window.__photopane.layer().text);
    const at = await app.evaluate(() => window.__photopane.toScreen(60, 150));
    await app.mouse.click(at.x, at.y);
    await expect.poll(editing).toBe(true);
    await app.keyboard.type('Ab');
    for (const key of ['Enter', 'Escape']) {
      await more(app).click();
      await expect(popup(app)).toBeVisible();
      // the first press closes the list and gives the text the keyboard back; the key held, its repeats come after it
      await app.keyboard.down(key);
      await expect(popup(app)).toHaveCount(0);
      await expect.poll(editing).toBe(true);
      for (let i = 0; i < 4; i++) await app.keyboard.down(key);
      await app.evaluate(() => window.__photopane.settle());
      await app.keyboard.up(key);
      expect(await text(), key).toBe('Ab');
      expect(await app.evaluate(() => window.__photopane.tool()), key).toMatchObject({ id: 'text', busy: true });
      await expect.poll(editing).toBe(true);
    }
    // let go, then pressed again: Enter is the text's (a new line)
    await app.keyboard.press('Enter');
    await expect.poll(text).toBe('Ab\n');
  });

  test('remembered after a restart (unknown tools ignored); Reset All Settings shows every tool again', async ({ app }) => {
    const all = await wholeToolbar(app);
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
    // every button inside the toolbar, none on the colours, ••• the last of them (the last of the lowest row)
    const boxes = await app.locator('.tools > .tool-btn').evaluateAll(bs => bs.map(b => { const r = b.getBoundingClientRect(); return { x: r.left, y: r.top, b: r.bottom, more: b.classList.contains('tool-more') }; }));
    const tb = (await app.locator('.toolbar').boundingBox())!, sw = (await app.locator('.toolbar .swatches').boundingBox())!;
    for (const r of boxes) { expect(r.x).toBeGreaterThanOrEqual(tb.x); expect(r.b).toBeLessThanOrEqual(sw.y); }
    const last = boxes[boxes.length - 1];
    expect(last.more).toBe(true);
    expect(boxes.every(r => r.y < last.y || (r.y === last.y && r.x <= last.x))).toBe(true);
    // the list opens beside it, inside the window
    await more(app).click();
    const p = (await popup(app).boundingBox())!;
    expect(p.y + p.height).toBeLessThanOrEqual(420);
    expect(p.x).toBeGreaterThanOrEqual(last.x + 30);
    await expect(popup(app).locator('.ht-item')).toHaveCount(names.length);
  });

  test('in a low window the button of a hidden tool that is on takes its place after •••, inside the toolbar', async ({ app }) => {
    await app.setViewportSize({ width: 1200, height: 420 });
    const boxes = () => app.locator('.tools > .tool-btn').evaluateAll(bs => bs.map(b => {
      const r = b.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), b: Math.round(r.bottom), kind: b.classList.contains('tool-temp') ? 'temp' : b.classList.contains('tool-more') ? 'more' : '' };
    }));
    const tb = (await app.locator('.toolbar').boundingBox())!, sw = (await app.locator('.toolbar .swatches').boundingBox())!;
    const columns = async () => new Set((await boxes()).map(r => r.x)).size;
    const fits = async () => (await app.locator('.tools').boundingBox())!.width === (await columns()) * 33 - 3;
    await expect.poll(columns).toBeGreaterThan(1);
    const rows = Math.max(...[...(await boxes()).reduce((m, r) => m.set(r.x, (m.get(r.x) ?? 0) + 1), new Map<number, number>()).values()]);
    // tools hidden until the buttons (••• with them) fill their last column: the button of the one on needs a new one
    const names = ['Sharpen', 'Smudge', 'Burn', 'Shape', 'Color Replacement', 'Perspective Crop', 'Magic Wand', 'Spot Healing Brush', 'Paint Bucket', 'Eyedropper'];
    let hidden = 0;
    while ((await boxes()).length % rows !== 0 || !hidden) await hide(app, names[hidden++]);
    const before = { columns: await columns(), shown: (await boxes()).length };
    expect(before.shown % rows).toBe(0);
    await app.evaluate(() => window.__photopane.setTool('sharpen'));
    await expect(temp(app)).toBeVisible();
    expect((await boxes()).length).toBe(before.shown + 1);
    // a column more, the toolbar as wide as the columns, no empty one
    await expect.poll(columns).toBe(before.columns + 1);
    expect(await fits()).toBe(true);
    // every button inside the toolbar, none on the colours or on another; the new one the last (the last of the lowest row)
    const all = await boxes();
    for (const r of all) { expect(r.x).toBeGreaterThanOrEqual(tb.x); expect(r.x + 30).toBeLessThanOrEqual(tb.x + tb.width); expect(r.b).toBeLessThanOrEqual(sw.y); }
    expect(new Set(all.map(r => `${r.x},${r.y}`)).size).toBe(all.length);
    const last = all[all.length - 1], prev = all[all.length - 2];
    expect([prev.kind, last.kind]).toEqual(['more', 'temp']);
    expect(all.every(r => r.y < last.y || (r.y === last.y && r.x <= last.x))).toBe(true);
    // another tool chosen: it goes, and the columns are as before
    await button(app, 'Brush').click();
    await expect(temp(app)).toHaveCount(0);
    expect(await columns()).toBe(before.columns);
    expect(await fits()).toBe(true);
  });

  test('in a low window, Free Transform used meanwhile keeps the hidden tool\'s button: no column goes, the picture stays put', async ({ app }) => {
    await app.setViewportSize({ width: 1200, height: 420 });
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300 });
      await pp.addLayer({ name: 'Box', x: 100, y: 100, width: 100, height: 80, fill: '#cc3333' });
    });
    const boxes = () => app.locator('.tools > .tool-btn').evaluateAll(bs => bs.map(b => Math.round(b.getBoundingClientRect().left)));
    const columns = async () => new Set(await boxes()).size;
    await expect.poll(columns).toBeGreaterThan(1);
    const rows = Math.max(...[...(await boxes()).reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<number, number>()).values()]);
    // tools hidden until the buttons (••• with them) fill their last column: the button of the one on opens a new one
    const names = ['Sharpen', 'Smudge', 'Burn', 'Shape', 'Color Replacement', 'Perspective Crop', 'Magic Wand', 'Spot Healing Brush', 'Paint Bucket', 'Eyedropper'];
    let hidden = 0;
    while ((await boxes()).length % rows !== 0 || !hidden) await hide(app, names[hidden++]);
    const before = await columns();
    await app.evaluate(() => window.__photopane.setTool('sharpen'));
    await expect.poll(columns).toBe(before + 1);
    const corner = () => app.evaluate(() => { const p = window.__photopane.toScreen(0, 0); return [Math.round(p.x), Math.round(p.y)]; });
    const at = await corner();
    const lit = () => temp(app).evaluate(b => b.classList.contains('on'));
    expect(await lit()).toBe(true);

    await app.keyboard.press('ControlOrMeta+t');
    await expect.poll(() => tool(app)).toBe('transform');
    await app.waitForTimeout(200);
    // the button stays (not lit while the transform is in hand, as the other tools' buttons), the columns and the picture as they were
    await expect(temp(app)).toHaveAttribute('aria-label', 'Sharpen');
    expect(await lit()).toBe(false);
    expect(await columns()).toBe(before + 1);
    expect(await corner()).toEqual(at);

    await app.keyboard.press('Escape');
    await expect.poll(() => tool(app)).toBe('sharpen');
    // (the toolbar is drawn anew a frame after the tool changes)
    await expect.poll(lit).toBe(true);
    expect(await columns()).toBe(before + 1);
    expect(await corner()).toEqual(at);
  });

  test('a tool\'s menu: Hide from Toolbar and Show Help, which opens Learn at its description (or goes there in the open window)', async ({ app }) => {
    const learn = () => dialog(app, 'Learn PhotoPane');
    const target = () => learn().locator('.guide-item.target');
    /** The marked item's top, from the top of the text it is scrolled in. */
    const fromTop = () => target().evaluate(n => n.getBoundingClientRect().top - n.parentElement!.getBoundingClientRect().top);
    const help = async (name: string) => {
      await button(app, name).click({ button: 'right' });
      await menuItems(app).filter({ hasText: 'Show Help' }).click();
      await expect(learn()).toBeVisible();
    };

    // nothing hidden: the two items, nothing more
    await button(app, 'Brush').click({ button: 'right' });
    await expect(menuItems(app)).toHaveText(['Hide from Toolbar', 'Show Help']);
    await app.keyboard.press('Escape');

    // closed: it opens on Tools, at the item, scrolled to its top and marked
    await help('Clone Stamp');
    await expect(learn().locator('.guide-link.on')).toHaveText('Tools');
    await expect(target()).toHaveCount(1);
    await expect(target()).toHaveAttribute('data-id', 'tool.stamp');
    await expect(target().locator('h4')).toHaveText('Clone Stamp');
    await expect.poll(fromTop).toBeLessThan(2);
    await expect.poll(fromTop).toBeGreaterThan(-2);

    // open, on another section and searching: it goes to the tool, the search cleared, still one window
    await learn().locator('.guide-link', { hasText: 'Layers' }).click();
    await expect(target()).toHaveCount(0);
    await learn().locator('.guide-search').fill('mask');
    await expect(learn().locator('.guide-found-in').first()).toBeVisible();
    await help('Smudge');
    await expect(app.locator('.dlg', { has: app.locator('.dlg-title', { hasText: 'Learn PhotoPane' }) })).toHaveCount(1);
    await expect(learn().locator('.guide-search')).toHaveValue('');
    await expect(learn().locator('.guide-found-in')).toHaveCount(0);
    await expect(learn().locator('.guide-link.on')).toHaveText('Tools');
    // (described together with Blur and Sharpen)
    await expect(target()).toHaveAttribute('data-id', 'tool.blur');
    await expect(target().locator('h4')).toHaveText('Blur, Sharpen, and Smudge');
    await expect.poll(fromTop).toBeLessThan(2);

    // the last item (Hand) cannot reach the top: it is in view, the text scrolled to its end
    await help('Hand');
    await expect(target().locator('h4')).toHaveText('Hand');
    const body = learn().locator('.guide-body');
    await expect.poll(() => body.evaluate(n => n.scrollHeight - n.clientHeight - n.scrollTop)).toBeLessThan(2);
    const [bb, hb] = [(await body.boundingBox())!, (await target().boundingBox())!];
    expect(hb.y).toBeGreaterThanOrEqual(bb.y);
    expect(hb.y + hb.height).toBeLessThanOrEqual(bb.y + bb.height + 1);

    // Move's help too; choosing a section by hand takes the mark away, searching too
    await help('Move');
    await expect(target()).toHaveAttribute('data-id', 'tool.move');
    await learn().locator('.guide-search').fill('move');
    await expect(target()).toHaveCount(0);
    await learn().locator('.guide-search').fill('');
    await expect(learn().locator('.guide-link.on')).toHaveText('Tools');
    await expect(target()).toHaveCount(0);

    // with a tool hidden, Show All Tools follows them
    await hide(app, 'Eraser');
    await button(app, 'Brush').click({ button: 'right' });
    await expect(menuItems(app)).toHaveText(['Hide from Toolbar', 'Show Help', 'Return All Icons to Toolbar']);
    await app.keyboard.press('Escape');
  });

  test('the button of a hidden tool that is on: Return to Toolbar and Show Help', async ({ app }) => {
    await hide(app, 'Gradient');
    await hide(app, 'Lasso');
    await app.keyboard.press('g');
    await expect(temp(app)).toHaveAttribute('aria-label', 'Gradient');

    // Show Help: Learn at the Gradient
    await temp(app).click({ button: 'right' });
    await expect(menuItems(app)).toHaveText(['Return to Toolbar', 'Show Help']);
    await menuItems(app).filter({ hasText: 'Show Help' }).click();
    await expect(dialog(app, 'Learn PhotoPane').locator('.guide-item.target h4')).toHaveText('Gradient');
    await dialog(app, 'Learn PhotoPane').locator('.dlg-x').click();

    // Return to Toolbar: in its place again and still on, lit there; the button under ••• goes, ••• stays for Lasso
    await temp(app).click({ button: 'right' });
    await menuItems(app).filter({ hasText: 'Return to Toolbar' }).click();
    await expect(temp(app)).toHaveCount(0);
    expect(await tool(app)).toBe('gradient');
    await expect(button(app, 'Gradient')).toHaveClass(/\bon\b/);
    expect((await toolbar(app)).join('|')).toContain('Eraser|-|Gradient|Paint Bucket');
    expect((await toolbar(app)).slice(-1)).toEqual(['•••']);
    expect(await remembered(app)).toEqual(['lasso']);
  });

  test('Show Help from a row of the ••• list: Learn at that tool', async ({ app }) => {
    await hide(app, 'Eraser');
    await more(app).click();
    await popup(app).locator('.ht-item', { hasText: 'Eraser' }).click({ button: 'right' });
    await menuItems(app).filter({ hasText: 'Show Help' }).click();
    await expect(dialog(app, 'Learn PhotoPane').locator('.guide-item.target h4')).toHaveText('Eraser');
    expect(await remembered(app), 'still hidden').toEqual(['eraser']);
  });

  test('after a language switch, Learn stays at the item Show Help went to', async ({ app }) => {
    const learn = () => app.locator('.dlg', { has: app.locator('.guide-body') });
    const target = () => learn().locator('.guide-item.target');
    const fromTop = () => target().evaluate(n => n.getBoundingClientRect().top - n.parentElement!.getBoundingClientRect().top);
    await button(app, 'Crop').click({ button: 'right' });
    await menuItems(app).filter({ hasText: 'Show Help' }).click();
    await expect(target().locator('h4')).toHaveText('Crop');
    await expect.poll(fromTop).toBeLessThan(2);
    // the language switched in Settings (the Russian texts above it are longer)
    await app.keyboard.press('Control+k');
    await app.locator('.dlg select', { has: app.locator('option[value="ru"]') }).selectOption('ru');
    await expect(learn().locator('.dlg-title')).toHaveText('Обучение');
    await expect(target().locator('h4')).toHaveText('Кадрирование');
    await expect.poll(fromTop).toBeLessThan(2);
    await expect.poll(fromTop).toBeGreaterThan(-2);
    // and back
    await app.locator('.dlg select', { has: app.locator('option[value="ru"]') }).selectOption('en');
    await expect(target().locator('h4')).toHaveText('Crop');
    await expect.poll(fromTop).toBeLessThan(2);
    await expect.poll(fromTop).toBeGreaterThan(-2);
  });

  test('Show Help brings Learn above Metadata, the other floating window; a click on one brings it up', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    const learn = dialog(app, 'Learn PhotoPane'), meta = dialog(app, 'Metadata');
    /** Which of the two windows is on top at the middle of Metadata's (both open in the middle of the page). */
    const onTop = async () => {
      const b = (await meta.boundingBox())!;
      return app.evaluate(([x, y]) => {
        const n = document.elementFromPoint(x, y)?.closest('.dlg');
        return n?.querySelector('.dlg-title')?.textContent ?? null;
      }, [b.x + b.width / 2, b.y + 20]);
    };
    await button(app, 'Brush').click({ button: 'right' });
    await menuItems(app).filter({ hasText: 'Show Help' }).click();
    await expect(learn).toBeVisible();
    // Metadata opened after it: on top
    await app.evaluate(() => window.__photopane.run('metadata'));
    await expect(meta).toBeVisible();
    await expect.poll(onTop).toBe('Metadata');
    // Show Help again: Learn on top, at the tool
    await button(app, 'Gradient').click({ button: 'right' });
    await menuItems(app).filter({ hasText: 'Show Help' }).click();
    await expect.poll(onTop).toBe('Learn PhotoPane');
    await expect(learn.locator('.guide-item.target h4')).toHaveText('Gradient');
    // a press on Metadata (it lies under Learn: the press is sent to it) brings it up; a click on Learn's own part
    // beside it (its list of sections) brings Learn up
    await meta.dispatchEvent('pointerdown');
    await expect.poll(onTop).toBe('Metadata');
    await learn.locator('.guide-link', { hasText: 'Layers' }).click();
    await expect.poll(onTop).toBe('Learn PhotoPane');
    await expect(learn.locator('.guide-link.on')).toHaveText('Layers');
    // a modal window still comes above both
    await app.evaluate(() => window.__photopane.run('settings'));
    await expect(dialog(app, 'Settings')).toBeVisible();
    const z = await app.locator('.dlg-overlay').evaluateAll(os => os.map(o => +getComputedStyle(o).zIndex));
    expect(Math.max(...z)).toBeGreaterThanOrEqual(300);
    expect(z.filter(v => v < 300).every(v => v === 290 || v === 291)).toBe(true);
  });
});
