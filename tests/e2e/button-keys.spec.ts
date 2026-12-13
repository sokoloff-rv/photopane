import { test, expect, drag } from './helpers';
import type { Locator, Page } from '@playwright/test';

// Enter and Space on a button of the layers list (an effect's cross or eye, the «Effects» eye, the fold arrow) reached
// with the keyboard (Tab) press that button, as the browser does, rather than run the editor's shortcuts (app.ts
// onKeyDown): Enter there does not apply a crop under way, Space does not take the Hand. A button clicked with the mouse
// takes no keys (Chromium leaves it focused): Enter after it still applies the crop, Space still takes the Hand. Nor
// does one the user has left for the pointer (a press anywhere, the pointer moved over the canvas) or for the editor's
// keys (a tool's key, a command, an arrow nudging), though it keeps the focus; and Space with the pointer over the
// canvas always takes the Hand. Every other button (the toolbar, the Navigator, History) leaves Enter and Space to the
// editor even when reached with Tab: Enter applies a crop or a transform under way and presses the button only when
// nothing else takes it; Space takes the Hand.

const frame = (app: Page) => app.evaluate(() => window.__photopane.cropFrame());
const size = (app: Page) => app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
const box = (app: Page) => app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Box')!);
const effectRow = (app: Page, label: string) => app.locator('.layers-list .lfx-row:not(.head)', { has: app.locator('.lfx-label', { hasText: new RegExp(`^${label}$`) }) });
const masterEye = (app: Page) => app.locator('.layers-list .lfx-row.head .lrow-eye');

/** A 300 × 200 picture with a styled box (a stroke and a drop shadow), the Crop tool with its frame made narrower. */
async function cropping(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200 });
    const l = await pp.addLayer({ name: 'Box', x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
    await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true, size: 8 }], dropShadow: [{ enabled: true }] } });
    await pp.setTool('crop');
    await pp.settle();
  });
  // (the frame starts as the whole picture: its left edge dragged in)
  await drag(app, [0, 100], [40, 100]);
  await expect.poll(() => frame(app).then(f => f && f.w < 300)).toBe(true);
  return (await frame(app))!;
}

test.describe('Enter and Space on a button', () => {
  test('reached with the keyboard, Space presses it: the master eye turns the effects off, the Hand is not taken', async ({ app }) => {
    const f = await cropping(app);
    // (the pointer away from the canvas, where Space would take the Hand)
    await app.mouse.move(0, 0);
    // (Tab order: the master eye, the fold arrow, the first effect's eye)
    await effectRow(app, 'Stroke').locator('.lrow-eye').focus();
    await app.keyboard.press('Shift+Tab');
    await app.keyboard.press('Shift+Tab');
    await expect(masterEye(app)).toBeFocused();
    await app.keyboard.down('Space');
    expect(await app.evaluate(() => window.__photopane.app.spaceDown)).toBe(false);
    await app.keyboard.up('Space');
    await expect.poll(async () => !!(await box(app)).effects.disabled).toBe(true);
    // the crop is still under way, as it was
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('crop');
    expect(await frame(app)).toEqual(f);
    expect(await size(app)).toEqual([300, 200]);
  });

  test('reached with the keyboard, Enter presses it: a cross deletes its effect, the crop under way is not applied', async ({ app }) => {
    // (the pointer left resting over the canvas, unmoved: the user is still on the keyboard)
    const f = await cropping(app);
    await effectRow(app, 'Stroke').locator('.lrow-eye').focus();
    await app.keyboard.press('Tab');
    await expect(effectRow(app, 'Stroke').locator('.lfx-del')).toBeFocused();
    await app.keyboard.press('Enter');
    await expect(effectRow(app, 'Stroke')).toHaveCount(0);
    expect((await box(app)).effects.stroke[0].enabled).toBe(false);
    expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('h.deleteFx');
    expect(await frame(app)).toEqual(f);
    expect(await size(app)).toEqual([300, 200]);
  });

  test('reached with the keyboard, Enter held down presses it once: its repeats do not apply the crop; the next Enter does', async ({ app }) => {
    const f = await cropping(app);
    await effectRow(app, 'Stroke').locator('.lrow-eye').focus();
    await app.keyboard.press('Shift+Tab');
    await app.keyboard.press('Shift+Tab');
    await expect(masterEye(app)).toBeFocused();
    await app.keyboard.down('Enter');
    // (pressed: the list is drawn again, and the focus falls to the page)
    await expect.poll(async () => !!(await box(app)).effects.disabled).toBe(true);
    await expect(masterEye(app)).not.toBeFocused();
    // the key's auto-repeats (Playwright sends a key already down as a repeat)
    for (let i = 0; i < 4; i++) await app.keyboard.down('Enter');
    await app.keyboard.up('Enter');
    await app.waitForTimeout(200);
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('crop');
    expect(await frame(app)).toEqual(f);
    expect(await size(app)).toEqual([300, 200]);
    expect(!!(await box(app)).effects.disabled).toBe(true);
    // let go and pressed again: the editor's Enter, which applies the crop
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([Math.round(f.w), Math.round(f.h)]);
  });

  test('reached with the keyboard, then left for the editor\'s keys (an arrow nudging the frame): Enter applies the crop, the effect stays', async ({ app }) => {
    await cropping(app);
    await effectRow(app, 'Stroke').locator('.lrow-eye').focus();
    await app.keyboard.press('Tab');
    const cross = effectRow(app, 'Stroke').locator('.lfx-del');
    await expect(cross).toBeFocused();
    await app.keyboard.press('ArrowRight');
    const f = (await frame(app))!;
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([Math.round(f.w), Math.round(f.h)]);
    expect((await box(app)).effects.stroke[0].enabled).toBe(true);
    expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).not.toBe('h.deleteFx');
  });

  test('clicked with the mouse, it takes no keys: Space still takes the Hand, Enter still applies the crop', async ({ app }) => {
    const f = await cropping(app);
    await app.locator('.tools > .tool-btn[aria-label="Crop"]').click();
    await app.keyboard.down('Space');
    expect(await app.evaluate(() => window.__photopane.app.spaceDown)).toBe(true);
    await app.keyboard.up('Space');
    expect(await app.evaluate(() => window.__photopane.app.spaceDown)).toBe(false);
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([Math.round(f.w), Math.round(f.h)]);
  });
});

/** A button pressed with the keyboard: reached with Tab (from the control before it), then Enter. */
async function keyPress(app: Page, b: Locator) {
  await b.focus();
  await app.keyboard.press('Shift+Tab');
  await app.keyboard.press('Tab');
  await expect(b).toBeFocused();
  await app.keyboard.press('Enter');
}
/** The pointer brought over the canvas, onto a point of the picture. */
async function overCanvas(app: Page, x = 150, y = 100) {
  const p = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
  await app.mouse.move(p.x - 20, p.y - 20);
  await app.mouse.move(p.x, p.y, { steps: 4 });
}
const pan = (app: Page) => app.evaluate(() => { const d = window.__photopane.app.doc!; return [d.panX, d.panY]; });
const spaceDown = (app: Page) => app.evaluate(() => window.__photopane.app.spaceDown);
const steps = (app: Page) => app.evaluate(() => window.__photopane.history().index);
const zoom = (app: Page) => app.evaluate(() => window.__photopane.app.doc!.zoom);

/** A 300 × 200 picture with a box, shown at 400 % (Workspace scrolling on: it can be moved), the tool given. */
async function picture(app: Page, tool: string) {
  await app.evaluate(async tool => {
    const pp = window.__photopane;
    pp.app.settings.overscroll = true;
    await pp.newDocument({ width: 300, height: 200, background: '#ffffff' });
    await pp.addLayer({ name: 'Box', x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
    pp.app.viewport.setDeviceZoom(4);
    await pp.setTool(tool);
    await pp.settle();
  }, tool);
  await app.mouse.move(0, 0);
}

// A button pressed with Tab and Enter that keeps the focus afterwards (a tool's button, the Navigator's zoom buttons,
// History's Undo): Space is the editor's (the Hand) and so is Enter whenever the editor takes it, the pointer over the
// canvas or not.
test.describe('a button pressed with the keyboard, the pointer then over the canvas', () => {
  test('a tool\'s button: Space + drag moves the picture (no stroke), a Space tap presses nothing', async ({ app }) => {
    await picture(app, 'brush');
    const marquee = app.locator('.tools > .tool-btn[aria-label="Marquee"]');
    await keyPress(app, marquee);
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('marquee');
    // B: back to the Brush, the Marquee's button still focused
    await app.keyboard.press('b');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
    await expect(marquee).toBeFocused();
    const n = await steps(app), p = await pan(app);
    await overCanvas(app);
    await app.keyboard.down('Space');
    expect(await spaceDown(app)).toBe(true);
    await drag(app, [150, 100], [180, 120]);
    await app.keyboard.up('Space');
    expect(await pan(app)).not.toEqual(p);
    expect(await steps(app)).toBe(n);
    // (a tap of Space: the Marquee's button is not pressed again)
    await app.keyboard.press('Space');
    await app.waitForTimeout(100);
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
  });

  test('with the pointer resting over the canvas, Space takes the Hand rather than press the button again; Enter, which no tool takes here, presses it', async ({ app }) => {
    await picture(app, 'brush');
    await overCanvas(app);
    const zoomIn = app.locator('.panel.nav button[aria-label="Zoom In"]');
    const z = await zoom(app);
    await keyPress(app, zoomIn);
    await expect.poll(() => zoom(app)).toBeGreaterThan(z);
    const z1 = await zoom(app);
    // (the pointer not moved since: Space over the canvas)
    await app.keyboard.down('Space');
    expect(await spaceDown(app)).toBe(true);
    await app.keyboard.up('Space');
    await app.waitForTimeout(100);
    expect(await zoom(app)).toBe(z1);
    await expect(zoomIn).toBeFocused();
    // Enter: the user is still on the keyboard, and it presses the button
    await app.keyboard.press('Enter');
    await expect.poll(() => zoom(app)).toBeGreaterThan(z1);
  });

  test('History\'s Undo: a Space tap over the canvas undoes nothing more', async ({ app }) => {
    await picture(app, 'brush');
    await drag(app, [100, 50], [200, 50]);
    await drag(app, [100, 150], [200, 150]);
    await app.mouse.move(0, 0);
    const n = await steps(app);
    const undo = app.locator('.panel.hist button[aria-label="Undo"]');
    await keyPress(app, undo);
    await expect.poll(() => steps(app)).toBe(n - 1);
    await overCanvas(app);
    await app.keyboard.press('Space');
    await app.waitForTimeout(150);
    expect(await steps(app)).toBe(n - 1);
    await expect(undo).toBeFocused();
  });

  test('a Navigator zoom button: Enter applies the Free Transform nudged with the arrows, rather than zoom again', async ({ app }) => {
    await picture(app, 'move');
    const zoomOut = app.locator('.panel.nav button[aria-label="Zoom Out"]');
    const z = await zoom(app);
    await keyPress(app, zoomOut);
    await expect.poll(() => zoom(app)).toBeLessThan(z);
    const z1 = await zoom(app);
    await app.keyboard.press('Control+t');
    await expect.poll(() => app.evaluate(() => window.__photopane.transform()?.active ?? false)).toBe(true);
    await overCanvas(app);
    for (let i = 0; i < 5; i++) await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.transform()?.active ?? false)).toBe(false);
    expect(await box(app)).toMatchObject({ x: 85, y: 60 });
    expect(await zoom(app)).toBe(z1);
  });
});

// Keyboard only, the pointer left resting where it was: a button of the toolbar or the Navigator reached with Tab
// does not keep Enter from the Crop tool and Free Transform.
test.describe('a button outside the layers list reached with Tab, the pointer not moved', () => {
  const transforming = (app: Page) => app.evaluate(() => window.__photopane.transform()?.active ?? false);

  test('the Navigator\'s Zoom Out pressed with Enter, then Ctrl+T and arrows: Enter applies the transform, not zoom out again', async ({ app }) => {
    await picture(app, 'move');
    const zoomOut = app.locator('.panel.nav button[aria-label="Zoom Out"]');
    const z = await zoom(app);
    await keyPress(app, zoomOut);
    await expect.poll(() => zoom(app)).toBeLessThan(z);
    const z1 = await zoom(app);
    await app.keyboard.press('Control+t');
    await expect.poll(() => transforming(app)).toBe(true);
    for (let i = 0; i < 5; i++) await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Enter');
    await expect.poll(() => transforming(app)).toBe(false);
    expect(await box(app)).toMatchObject({ x: 85, y: 60 });
    expect(await zoom(app)).toBe(z1);
  });

  test('a stray Tab while a crop is under way: Enter still applies the crop', async ({ app }) => {
    const f = await cropping(app);
    const z = await zoom(app);
    // (Tab onto the Navigator's Zoom Out, from the button before it)
    const zoomOut = app.locator('.panel.nav button[aria-label="Zoom Out"]');
    await zoomOut.focus();
    await app.keyboard.press('Shift+Tab');
    await app.keyboard.press('Tab');
    await expect(zoomOut).toBeFocused();
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([Math.round(f.w), Math.round(f.h)]);
    expect(await zoom(app)).toBe(z);
  });

  test('a stray Tab during Free Transform: Enter still applies the transform', async ({ app }) => {
    await picture(app, 'move');
    const z = await zoom(app);
    await app.keyboard.press('Control+t');
    await expect.poll(() => transforming(app)).toBe(true);
    for (let i = 0; i < 5; i++) await app.keyboard.press('ArrowRight');
    const zoomOut = app.locator('.panel.nav button[aria-label="Zoom Out"]');
    await zoomOut.focus();
    await app.keyboard.press('Shift+Tab');
    await app.keyboard.press('Tab');
    await expect(zoomOut).toBeFocused();
    await app.keyboard.press('Enter');
    await expect.poll(() => transforming(app)).toBe(false);
    expect(await box(app)).toMatchObject({ x: 85, y: 60 });
    expect(await zoom(app)).toBe(z);
  });

  test('a tool\'s button reached with Tab: Space takes the Hand rather than press it', async ({ app }) => {
    await picture(app, 'brush');
    const marquee = app.locator('.tools > .tool-btn[aria-label="Marquee"]');
    await marquee.focus();
    await app.keyboard.press('Shift+Tab');
    await app.keyboard.press('Tab');
    await expect(marquee).toBeFocused();
    // (the pointer away from the canvas)
    await app.keyboard.down('Space');
    expect(await spaceDown(app)).toBe(true);
    await app.keyboard.up('Space');
    await app.waitForTimeout(100);
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
  });
});
