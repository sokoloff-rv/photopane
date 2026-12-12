import { test, expect, drag } from './helpers';
import type { Page } from '@playwright/test';

// Enter and Space on a button reached with the keyboard (Tab) press that button, as the browser does, rather than run
// the editor's shortcuts (app.ts onKeyDown): Enter there does not apply a crop under way, Space does not take the Hand.
// A button clicked with the mouse takes no keys (Chromium leaves it focused): Enter after it still applies the crop,
// Space still takes the Hand.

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
