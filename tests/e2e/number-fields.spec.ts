import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Numeric fields (ui/controls.ts → numberField): the slider or list under a field's arrow is always seen whole, and
 * a field in a window has its unit written after it, a field in the options bar inside its box.
 */

/**
 * The open pop-up: inside the page, seen (on top) near its corners (within the rounding) and in its middle, and above
 * or below its field.
 */
const popup = (page: Page) => page.evaluate(() => {
  const pop = document.querySelector('.num-field.open .num-pop');
  if (!pop) return null;
  const r = pop.getBoundingClientRect(), box = pop.closest('.num-field')!.querySelector('.num-box')!.getBoundingClientRect();
  const pts = [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6], [r.left + 6, r.bottom - 6], [r.right - 6, r.bottom - 6], [(r.left + r.right) / 2, (r.top + r.bottom) / 2]];
  return {
    inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
    seen: pts.every(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && pop.contains(e); }),
    above: r.bottom <= box.top, below: r.top >= box.bottom,
  };
});
const row = (page: Page, title: string, label: string) => dialog(page, title).locator('.form-row', { has: page.locator('label', { hasText: new RegExp(`^${label}$`) }) });
/**
 * The window (by its title) standing still: its opening animation over (a pop-up opened before the animation has
 * started is closed again when it starts) and, where the window gives one of its fields the focus a moment after it
 * opens, that field focused (the focus coming to it scrolls the window's body back to it).
 */
async function opened(page: Page, title: string, focus = true) {
  const dlg = dialog(page, title);
  await expect(dlg).toBeVisible();
  await dlg.evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
  if (focus) await expect(dlg.locator('input:focus')).toHaveCount(1);
  return dlg;
}

test.describe('numeric fields', () => {
  test('a pop-up opened at the bottom of a scrolled window is seen whole, above the field; a scroll closes it', async ({ app }) => {
    // (a low page: Image Size is taller than it, and its body scrolls)
    await app.setViewportSize({ width: 1200, height: 320 });
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    await app.evaluate(() => window.__photopane.run('imageSize'));
    const body = (await opened(app, 'Image Size')).locator('.dlg-body');
    expect(await body.evaluate(e => e.scrollHeight > e.clientHeight)).toBe(true);
    /** The window's body scrolled to its end or back to the top, once its scroll event (which comes with the next frame) is in. */
    const scroll = (to: 'end' | 'top') => body.evaluate((e, to) => new Promise<void>(res => {
      e.addEventListener('scroll', () => res(), { once: true });
      e.scrollTop = to === 'end' ? e.scrollHeight : 0;
    }), to);
    await scroll('end');
    const res = row(app, 'Image Size', 'Resolution');
    await res.locator('.num-arrow').click();
    await expect(res.locator('.num-pop')).toBeVisible();
    expect(await popup(app)).toEqual({ inside: true, seen: true, above: true, below: false });
    expect(await body.evaluate(e => e.scrollTop + e.clientHeight >= e.scrollHeight - 1), 'the window body is still scrolled to its end').toBe(true);

    // the window body scrolled: the pop-up, placed in the page, would stay behind, so it closes
    // (scrolled by the page rather than the wheel, whose smooth scrolling sends scroll events for a while yet, one of
    // which would close the next pop-up)
    await scroll('top');
    await expect(app.locator('.num-field.open')).toHaveCount(0);
    expect(await body.evaluate(e => e.scrollTop)).toBe(0);

    // a field at the top: its slider opens under it
    const scale = row(app, 'Image Size', 'Scale');
    await scale.locator('.num-arrow').click();
    await expect(scale.locator('.num-pop')).toBeVisible();
    expect(await popup(app)).toEqual({ inside: true, seen: true, above: false, below: true });
  });

  test('a list is scrolled without closing, and a value picked from it closes it', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    await app.evaluate(() => window.__photopane.run('imageSize'));
    await opened(app, 'Image Size');
    const res = row(app, 'Image Size', 'Resolution');
    await res.locator('.num-arrow').click();
    await expect(res.locator('.num-pop')).toBeVisible();
    await res.locator('.num-presets').evaluate(e => { e.style.maxHeight = '40px'; });
    const list = (await res.locator('.num-presets').boundingBox())!;
    await app.mouse.move(list.x + list.width / 2, list.y + 10);
    await app.mouse.wheel(0, 40);
    await expect.poll(() => res.locator('.num-presets').evaluate(e => e.scrollTop)).toBeGreaterThan(0);
    await expect(res.locator('.num-pop')).toBeVisible();
    await res.locator('.num-preset', { hasText: /^150 / }).click();
    await expect(app.locator('.num-field.open')).toHaveCount(0);
    await expect(res.locator('input.num-input')).toHaveValue('150');
  });

  test('a window writes the units after its fields; the options bar keeps them inside, and its pop-ups open under the field', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    await app.evaluate(() => window.__photopane.setTool('brush'));
    await expect(app.locator('.optionsbar .num-field > .num-unit')).toHaveCount(0);
    expect(await app.locator('.optionsbar .num-box > .num-unit').allTextContents()).toContain('%');
    await app.locator('.optionsbar .num-arrow').first().click();
    expect(await popup(app)).toEqual({ inside: true, seen: true, above: false, below: true });
    // (the arrow again closes it)
    await app.locator('.optionsbar .num-arrow').first().click();
    await expect(app.locator('.num-field.open')).toHaveCount(0);

    await app.evaluate(() => window.__photopane.run('imageSize'));
    const dlg = dialog(app, 'Image Size');
    expect(await dlg.locator('.num-field > .num-unit').allTextContents()).toEqual(['%', 'px', 'px', 'px/in']);
    await expect(dlg.locator('.num-box > .num-unit')).toHaveCount(0);
    // (the unit right after the box, on the same line)
    const [box, unit] = await row(app, 'Image Size', 'Width').evaluate(r => [r.querySelector('.num-box')!.getBoundingClientRect().toJSON(), r.querySelector('.num-field > .num-unit')!.getBoundingClientRect().toJSON()]);
    expect(unit.left).toBeGreaterThanOrEqual(box.right);
    expect(Math.abs((unit.top + unit.bottom) / 2 - (box.top + box.bottom) / 2)).toBeLessThan(3);
    await dlg.locator('.btn', { hasText: 'Cancel' }).click();

    await app.evaluate(() => window.__photopane.run('new'));
    expect(await dialog(app, 'New Document').locator('.num-field > .num-unit').allTextContents()).toEqual(['px', 'px']);
  });

  test('Canvas Size, Arbitrary rotation, Fill, Stroke and Export As write their units after their fields too', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    // (Stroke needs a selection)
    await app.evaluate(() => window.__photopane.select({ rect: [10, 10, 50, 40] }));
    for (const [id, title, units] of [
      ['canvasSize', 'Canvas Size', ['%', 'px', 'px']], ['rotArbitrary', 'Arbitrary', ['°']], ['fillDialog', 'Fill', ['%']],
      ['strokeSel', 'Stroke', ['px', '%']],
      // (the quality of the format it starts with, and the size in percent)
      ['export', 'Export As', ['%', '%']],
    ] as const) {
      await app.evaluate(id => window.__photopane.run(id), id);
      const dlg = dialog(app, title);
      await expect(dlg).toBeVisible();
      expect(await dlg.locator('.num-field > .num-unit').allTextContents(), title).toEqual(units);
      await expect(dlg.locator('.num-box > .num-unit')).toHaveCount(0);
      await dlg.locator('.btn', { hasText: 'Cancel' }).click();
      await expect(dlg).toHaveCount(0);
    }
  });

  test('a pop-up opened while its window is still opening shows under the field once the window stands still', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    // (the window's opening animation held at its start: the window is drawn a little smaller, as it comes up)
    await app.evaluate(async () => {
      // (a held animation still sends its start, with the next frame: waited for, as it would close a pop-up opened
      // before it)
      const names = new Set<string>();
      const started = new Promise<void>(res => {
        const on = (e: AnimationEvent) => { names.add(e.animationName); if (names.has('dlg') && names.has('fade')) { document.removeEventListener('animationstart', on, true); res(); } };
        document.addEventListener('animationstart', on, true);
      });
      const opened = window.__photopane.run('imageSize');
      const card = document.querySelector('.dlg')!;
      for (const a of [card, card.parentElement!].flatMap(e => e.getAnimations())) { a.pause(); a.currentTime = 0; }
      await Promise.all([opened, started]);
    });
    const scale = row(app, 'Image Size', 'Scale');
    await scale.locator('.num-arrow').click();
    await expect(scale.locator('.num-field')).toHaveClass(/open/);
    // (the moving window would hold the pop-up as its own and show it away from the field)
    await expect(scale.locator('.num-pop')).toBeHidden();
    await app.evaluate(() => { const card = document.querySelector('.dlg')!; for (const a of [card, card.parentElement!].flatMap(e => e.getAnimations())) a.finish(); });
    await expect(scale.locator('.num-pop')).toBeVisible();
    expect(await popup(app)).toEqual({ inside: true, seen: true, above: false, below: true });
    const [box, pop] = await scale.evaluate(r => [r.querySelector('.num-box')!.getBoundingClientRect().toJSON(), r.querySelector('.num-pop')!.getBoundingClientRect().toJSON()]);
    expect(Math.abs(pop.right - box.right) < 1 || Math.abs(pop.left - box.left) < 1, 'lined up with the field').toBe(true);
    expect(pop.top - box.bottom).toBeLessThan(10);
  });

  test('a side window shaken by a click outside it closes its pop-up', async ({ app }) => {
    await app.evaluate(async () => {
      await window.__photopane.newDocument({ width: 200, height: 100 });
      await window.__photopane.addLayer({ name: 'Mark', fill: '#3366cc' });
      await window.__photopane.run('layerStyle');
    });
    const dlg = await opened(app, 'Layer Style', false);
    await dlg.locator('.ls-item', { hasText: 'Gradient Overlay' }).click();
    const location = dlg.locator('.num-field', { has: app.locator('.num-label', { hasText: /^Location$/ }) });
    await location.locator('.num-arrow').click();
    await expect(location.locator('.num-pop')).toBeVisible();
    // the toolbar takes no click while the window is open: the window shakes instead
    await app.locator('.toolbar button').first().click();
    await expect(dlg).toHaveClass(/nudge/);
    await expect(app.locator('.num-field.open')).toHaveCount(0);
    await expect(location.locator('.num-pop')).toBeHidden();
    // (after the shake its arrow opens it again, under the field)
    await expect.poll(() => dlg.evaluate(e => e.getAnimations().filter(a => a.playState !== 'finished').length)).toBe(0);
    await location.locator('.num-arrow').click();
    expect(await popup(app)).toMatchObject({ inside: true, seen: true });
  });
});
