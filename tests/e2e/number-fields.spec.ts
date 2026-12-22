import { test, expect, dialog } from './helpers';
import type { Locator, Page } from '@playwright/test';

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

  /** The slider under a field opened if it is not, its thumb taken with the mouse, moved by `dx` pixels and let go. */
  async function slide(page: Page, field: Locator, ...dx: number[]) {
    const track = field.locator('input.range');
    if (!(await track.isVisible())) await field.locator('.num-arrow').click();
    const b = (await track.boundingBox())!, y = b.y + b.height / 2;
    const at = await track.evaluate(e => { const r = e as HTMLInputElement; return (+r.value - +r.min) / (+r.max - +r.min); });
    const x = b.x + 7 + at * (b.width - 14);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const d of dx) await page.mouse.move(x + d, y, { steps: 4 });
    await page.mouse.up();
    await page.evaluate(() => window.__photopane.settle());
  }
  const optionsField = (page: Page, label: string) => page.locator('.optionsbar .num-field', { has: page.locator('.num-label', { hasText: new RegExp(`^${label}$`) }) });
  const layersOpacity = (page: Page) => page.locator('.layers-top .num-field');

  // (one of the two ends of a drag it waited for never came, and what waited held the field, and with it a picture
  // closed since and its History)
  test('a slider or a label dragged and let go, or an arrow key, leaves nothing on the page waiting for the end of it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100 });
      await pp.addLayer({ name: 'Mark', fill: '#3366cc' });
      await pp.setTool('brush');
      const w = window as unknown as { __waiting: Set<unknown> }, waiting = w.__waiting = new Set<unknown>();
      const add = window.addEventListener, remove = window.removeEventListener, ends = ['pointerup', 'pointercancel', 'keyup'], ids = new Map<unknown, Record<string, object>>();
      const id = (type: string, f: unknown) => { if (!ids.has(f)) ids.set(f, {}); return (ids.get(f)![type] ??= { type }); };
      window.addEventListener = function (this: Window, type: string, f: EventListener, o?: AddEventListenerOptions) {
        if (ends.includes(type)) { waiting.add(id(type, f)); if (typeof o === 'object' && o.once) add.call(window, type, () => waiting.delete(id(type, f)), { once: true }); }
        add.call(window, type, f, o);
      } as typeof window.addEventListener;
      window.removeEventListener = function (this: Window, type: string, f: EventListener, o?: EventListenerOptions) { waiting.delete(id(type, f)); remove.call(window, type, f, o); } as typeof window.removeEventListener;
    });
    const waiting = () => app.evaluate(() => (window as unknown as { __waiting: Set<unknown> }).__waiting.size);
    await slide(app, layersOpacity(app), -30);
    expect((await app.evaluate(() => window.__photopane.layer())).opacity).toBeLessThan(1);
    expect(await waiting()).toBe(0);
    await slide(app, optionsField(app, 'Size'), 20);
    expect(await waiting()).toBe(0);
    const b = (await optionsField(app, 'Size').locator('.num-label').boundingBox())!;
    await app.mouse.move(b.x + 5, b.y + 5);
    await app.mouse.down();
    expect(await waiting()).toBe(2);
    await app.mouse.move(b.x + 30, b.y + 5, { steps: 3 });
    await app.mouse.up();
    expect(await waiting()).toBe(0);
    const input = optionsField(app, 'Size').locator('.num-input');
    await input.focus();
    await app.keyboard.down('ArrowUp');
    expect(await waiting()).toBe(1);
    await app.keyboard.up('ArrowUp');
    expect(await waiting()).toBe(0);
    await app.keyboard.down('ArrowUp');
    await input.blur();
    expect(await waiting()).toBe(0);
    await app.keyboard.up('ArrowUp');
  });

  // (WebKit tells a field taken out of the page neither that the key was let go nor that it was left: the opacity
  // changed with no step of its own, and Undo took it back together with the transform)
  test('an arrow key whose field is drawn anew while it is down still makes its step', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100 });
      await pp.addLayer({ name: 'Mark', x: 40, y: 20, width: 80, height: 40, fill: '#3366cc' });
      await pp.setTool('move');
    });
    const state = () => app.evaluate(() => { const l = window.__photopane.layer(); return { width: l.width, opacity: l.opacity }; });
    await app.keyboard.press('Control+t');
    await optionsField(app, 'W').locator('.num-input').fill('50');
    // (the transform is applied before the opacity changes, and the panel shows it)
    await layersOpacity(app).locator('.num-input').click();
    await app.keyboard.down('ArrowDown');
    await app.evaluate(() => window.__photopane.settle());
    await app.keyboard.up('ArrowDown');
    await app.evaluate(() => window.__photopane.settle());
    expect(await state()).toEqual({ width: 40, opacity: 0.99 });
    expect(await app.evaluate(() => window.__photopane.history().steps.slice(-2))).toEqual(['cmd.freeTransform', 'h.layerProps']);
    await app.keyboard.press('Control+z');
    await expect.poll(state).toEqual({ width: 40, opacity: 1 });
  });

  // (Chromium leaves a slider dragged with the mouse focused, and the editor takes no keys from a field)
  test('after a slider in the options or in the Layers panel was dragged the keys are the editor\'s: Ctrl+Z undoes, and the slider stays open', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100 });
      await pp.addLayer({ name: 'Mark', fill: '#3366cc' });
      await pp.setTool('brush');
    });
    const step = () => app.evaluate(() => window.__photopane.history().index);
    const n = await step(), size = optionsField(app, 'Size');
    await slide(app, size, 25);
    await app.keyboard.press('Control+z');
    await expect.poll(step).toBe(n - 1);
    await app.evaluate(() => window.__photopane.settle());
    await expect(size.locator('input.range')).toBeVisible();
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(step).toBe(n);
    await slide(app, layersOpacity(app), -30);
    await expect.poll(step).toBe(n + 1);
    await app.keyboard.press('Control+z');
    await expect.poll(step).toBe(n);
    // reached with the keyboard it keeps it: each arrow key moves it
    await size.locator('.num-arrow').click();
    await size.locator('.num-input').focus();
    await app.keyboard.press('Tab');
    const range = size.locator('input.range');
    await expect(range).toBeFocused();
    for (let i = 0; i < 3; i++) {
      const was = +(await range.inputValue());
      await app.keyboard.press('ArrowRight');
      expect(+(await range.inputValue())).toBeGreaterThan(was);
    }
    await expect(range).toBeFocused();
  });

  test('Enter is still OK, and Esc Cancel, right after a slider of a window was dragged', async ({ app }) => {
    await app.evaluate(async () => {
      await window.__photopane.newDocument({ width: 200, height: 100 });
      await window.__photopane.addLayer({ name: 'Mark', fill: '#3366cc' });
    });
    const size = () => app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
    for (const [key, changed] of [['Escape', false], ['Enter', true]] as const) {
      await app.evaluate(() => { void window.__photopane.run('imageSize'); });
      const dlg = await opened(app, 'Image Size');
      await slide(app, row(app, 'Image Size', 'Scale').locator('.num-field'), 30);
      await app.keyboard.press(key);
      await expect(dlg).toHaveCount(0);
      if (changed) await expect.poll(async () => (await size())[0]).toBeGreaterThan(200); else expect(await size()).toEqual([200, 100]);
    }
    // a side window
    await app.evaluate(() => { void window.__photopane.run('layerStyle'); });
    const style = await opened(app, 'Layer Style', false);
    await style.locator('.ls-item', { hasText: 'Gradient Overlay' }).click();
    await slide(app, style.locator('.num-field', { has: app.locator('.num-label', { hasText: /^Location$/ }) }), 30);
    await app.keyboard.press('Enter');
    await expect(style).toHaveCount(0);
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.layerStyle');
  });

  /** A picture of one layer, with three steps to undo: made, its opacity set to 80 % and to 60 %. The Brush in hand. */
  async function steps(page: Page) {
    await page.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100 });
      const l = await pp.addLayer({ name: 'Mark', x: 40, y: 20, width: 80, height: 40, fill: '#3366cc' });
      for (const opacity of [0.8, 0.6]) await pp.setLayer(l.id, { opacity });
      await pp.setTool('brush');
    });
  }
  /** Where History is, and the layer's opacity (in percent) and blend mode, once drawn. */
  const at = (page: Page) => page.evaluate(async () => { const pp = window.__photopane; await pp.settle(); const l = pp.layer(); return { step: pp.history().index, opacity: Math.round(l.opacity * 100), blend: l.blend }; });

  // (the editor took no keys from a field at all: Ctrl+Z after an arrow key, or a click into a field, did nothing)
  test('Undo and Redo pressed in a field in which nothing is typed are the editor\'s; the field shows what there is then and goes on taking the arrow keys', async ({ app }) => {
    await steps(app);
    const { step: n } = await at(app);
    // of the options bar: only clicked into, and after an arrow key
    const size = optionsField(app, 'Size').locator('.num-input'), was = +(await size.inputValue());
    await size.click();
    await app.keyboard.press('Control+z');
    expect(await at(app)).toEqual({ step: n - 1, opacity: 80, blend: 'normal' });
    await app.keyboard.press('Control+Shift+z');
    expect((await at(app)).step).toBe(n);
    await app.keyboard.press('Meta+z');
    expect((await at(app)).step).toBe(n - 1);
    await app.keyboard.press('ArrowUp');
    await expect(size).toHaveValue(String(was + 1));
    await app.keyboard.press('Control+y');
    expect((await at(app)).step).toBe(n);
    await expect(size).toBeFocused();
    await expect(size).toHaveValue(String(was + 1));

    // of the Layers panel: straight after arrow keys, in the field and on its slider
    const field = layersOpacity(app), input = field.locator('.num-input'), range = field.locator('input.range');
    await input.click();
    for (const part of [input, range]) {
      if (part === range) { await field.locator('.num-arrow').click(); await input.focus(); await app.keyboard.press('Tab'); }
      await app.keyboard.press('ArrowDown');
      await app.keyboard.press('ArrowDown');
      expect(await at(app)).toMatchObject({ step: n + 2, opacity: 58 });
      await app.keyboard.press('Control+z');
      expect(await at(app)).toMatchObject({ step: n + 1, opacity: 59 });
      await expect(input).toHaveValue('59');
      await expect(part).toBeFocused();
      await app.keyboard.press('Control+z');
      await app.keyboard.press('ArrowUp');
      expect(await at(app)).toMatchObject({ step: n + 1, opacity: 61 });
      await app.keyboard.press('Control+z');
      // (held down: what it has changed so far is a step, and that is undone)
      for (let i = 0; i < 4; i++) await app.keyboard.down('ArrowDown');
      expect(await at(app)).toMatchObject({ step: n, opacity: 56 });
      await app.keyboard.press('Control+z');
      expect(await at(app)).toMatchObject({ step: n, opacity: 60 });
      await app.keyboard.up('ArrowDown');
      expect(await at(app)).toMatchObject({ step: n, opacity: 60 });
      await app.keyboard.press('Control+y');
      expect(await at(app)).toMatchObject({ step: n + 1, opacity: 56 });
      await app.keyboard.press('Control+z');
      await expect(part).toBeFocused();
    }

    // the key held down is not drawn for each of its repeats, which takes a while each on a large picture
    await input.click();
    const drawn = await app.evaluate(() => {
      const v = window.__photopane.app.viewport, render = v.render;
      let n = 0;
      v.render = function (...a) { n++; return render.apply(this, a); };
      try { for (const repeat of [false, true, true]) document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, repeat, bubbles: true, cancelable: true })); } finally { v.render = render; }
      return n;
    });
    expect(drawn).toBe(1);
    expect((await at(app)).step).toBe(n - 3);
    for (let i = 0; i < 3; i++) await app.keyboard.press('Control+y');
    expect((await at(app)).step).toBe(n);

    // the Crop tool's own two fields
    await app.evaluate(() => window.__photopane.setTool('crop'));
    await app.locator('.optionsbar .crop-num input').first().click();
    await app.keyboard.press('Control+z');
    expect((await at(app)).step).toBe(n - 1);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.redo(); await pp.setTool('brush'); });

    // and in its blend list, closed
    const blend = app.locator('.layers-top .blend-select');
    await blend.focus();
    await app.keyboard.press('ArrowDown');
    const first = (await at(app)).blend;
    expect(first).not.toBe('normal');
    await app.keyboard.press('ArrowDown');
    await app.keyboard.press('Control+z');
    expect(await at(app)).toMatchObject({ step: n + 1, blend: first });
    await expect(blend).toBeFocused();
    await app.keyboard.press('Control+z');
    expect(await at(app)).toMatchObject({ step: n, blend: 'normal' });
    await app.keyboard.press('ArrowDown');
    expect(await at(app)).toMatchObject({ step: n + 1, blend: first });
  });

  for (const [tool, label] of [['brush', 'Size'], ['marquee', 'Feather']] as const) {
    test(`Undo in a field of Free Transform ends it, and the keys are the editor's then, not those of the ${label} field that comes in its place`, async ({ app }) => {
      await app.evaluate(async tool => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 200, height: 150 });
        await pp.addLayer({ name: 'A', x: 40, y: 40, width: 80, height: 60, fill: '#c04040' });
        await pp.setTool(tool);
      }, tool);
      const now = () => app.evaluate(async () => { const pp = window.__photopane; await pp.settle(); return [pp.tool().id, document.querySelectorAll('.optionsbar input:focus').length]; });
      const field = optionsField(app, label).locator('.num-input'), was = await field.inputValue();
      await app.keyboard.press('ControlOrMeta+t');
      await optionsField(app, 'W').locator('.num-input').click();
      await app.keyboard.press('ArrowDown');
      expect(await now()).toEqual(['transform', 1]);
      await app.keyboard.press('ControlOrMeta+z');
      expect(await now()).toEqual([tool, 0]);
      await app.keyboard.press('5');
      await expect(field).toHaveValue(was);
      await app.keyboard.press('ControlOrMeta+t');
      expect(await now()).toEqual(['transform', 0]);
      await app.keyboard.press('Escape');
      await app.keyboard.press('v');
      expect(await now()).toEqual(['move', 0]);
    });
  }

  // (it went on from the value before, and what was typed was lost: 60 typed over 30 became 31)
  test('an arrow key goes on from the number typed and not entered yet, as one step with it', async ({ app }) => {
    await steps(app);
    const size = optionsField(app, 'Size').locator('.num-input'), opacity = layersOpacity(app).locator('.num-input');
    await size.fill('30');
    await app.keyboard.press('Enter');
    for (const [typed, key, gives] of [['60', 'ArrowUp', '61'], ['60', 'Shift+ArrowDown', '50'], ['20*2', 'ArrowDown', '39'], ['none', 'ArrowUp', '40']] as const) {
      await size.fill(typed);
      await app.keyboard.press(key);
      await expect(size, `${typed}, ${key}`).toHaveValue(gives);
    }
    await app.keyboard.press('Enter');
    expect(await app.evaluate(() => window.__photopane.tool().options)).toMatchObject({ size: 40 });
    const { step: n } = await at(app);
    await opacity.fill('90');
    await app.keyboard.press('ArrowDown');
    expect(await at(app)).toMatchObject({ step: n + 1, opacity: 89 });
    await app.keyboard.press('Control+z');
    expect(await at(app)).toMatchObject({ step: n, opacity: 60 });
    // of a window (the height follows the width)
    await app.evaluate(() => { void window.__photopane.run('imageSize'); });
    await opened(app, 'Image Size');
    const width = row(app, 'Image Size', 'Width').locator('.num-input');
    await width.fill('350');
    await app.keyboard.press('ArrowUp');
    await expect(width).toHaveValue('351');
    await expect(row(app, 'Image Size', 'Height').locator('.num-input')).toHaveValue('176');
  });

  test('with something typed they are the text\'s, in a window they undo nothing in the picture, and no other of the editor\'s keys comes through', async ({ app }) => {
    await steps(app);
    const { step: n } = await at(app);
    // (whether the page left the key to the browser)
    await app.evaluate(() => { const w = window as unknown as { __left: boolean | null }; w.__left = null; window.addEventListener('keydown', e => { if (e.code === 'KeyZ' || e.code === 'KeyY') setTimeout(() => { w.__left = !e.defaultPrevented; }, 0); }, true); });
    const left = async () => { await app.evaluate(() => window.__photopane.settle()); return app.evaluate(() => (window as unknown as { __left: boolean | null }).__left); };
    for (const input of [optionsField(app, 'Size').locator('.num-input'), layersOpacity(app).locator('.num-input')]) {
      const was = await input.inputValue();
      await input.click();
      await app.keyboard.press('Control+a');
      await app.keyboard.type('33');
      for (const key of ['Control+z', 'Control+Shift+z', 'Control+y']) {
        await app.keyboard.press(key);
        expect((await at(app)).step, key).toBe(n);
        // (once the browser has given the old number back, nothing is typed any more, and the next key is the editor's)
        if (await input.inputValue() === was) break;
        expect(await left(), key).toBe(true);
      }
      await input.fill('33');
      await app.keyboard.press('Control+j');
      await app.keyboard.press('Enter');
      await input.click();
      const before = await at(app), layers = () => app.evaluate(() => window.__photopane.layers().length);
      for (const key of ['Control+j', 'Control+Shift+n', 'Delete', 'b', 'v']) await app.keyboard.press(key);
      expect((await at(app)).step).toBe(before.step);
      expect(await layers()).toBe(2);
      expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
      await app.evaluate(async n => { const pp = window.__photopane; (document.activeElement as HTMLElement).blur(); while (pp.history().index > n) await pp.undo(); await pp.settle(); }, n);
    }
    // another list than the blend modes'
    await app.evaluate(() => window.__photopane.setTool('text'));
    await app.locator('.optionsbar .weight-select').focus();
    await app.keyboard.press('Control+z');
    expect((await at(app)).step).toBe(n);
    // a window's field
    await app.evaluate(() => { void window.__photopane.run('imageSize'); });
    const dlg = await opened(app, 'Image Size');
    await row(app, 'Image Size', 'Width').locator('.num-input').click();
    await app.keyboard.press('ArrowUp');
    await app.keyboard.press('Control+z');
    expect((await at(app)).step).toBe(n);
    await expect(row(app, 'Image Size', 'Width').locator('.num-input')).toHaveValue('201');
    await dlg.locator('.btn', { hasText: 'Cancel' }).click();
  });
});
