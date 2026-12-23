import { test, expect, quartersFile, waitForWrites } from './helpers';
import type { Page } from '@playwright/test';

/*
 * The width and height fields of the Crop tool: both numbers typed one after the other are taken whole, and what is
 * clicked right after a number is typed gets its click.
 */

const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const input = (app: Page, i: 0 | 1) => app.locator('.optionsbar .crop-num input').nth(i);
const shown = async (app: Page) => [await input(app, 0).inputValue(), await input(app, 1).inputValue()];
const frame = (app: Page) => app.evaluate(() => { const r = window.__photopane.cropFrame(); return r && [r.w, r.h]; });
const size = (app: Page) => app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
const presets = (app: Page) => app.locator('.optionsbar select.crop-preset');
const button = (app: Page, name: string) => app.locator('.optionsbar button', { hasText: new RegExp(`^${name}$`) });

/** A picture of 700 × 460 with the Crop tool in hand. */
async function crop(app: Page, options: Record<string, unknown> = { ratio: 'free', portrait: false }) {
  await app.evaluate(async options => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 700, height: 460, background: '#4070b0' });
    await pp.setTool('crop', options);
    await pp.settle();
  }, options);
}
/** A number typed in the field that has the keyboard, in place of the one there. */
async function type(app: Page, text: string) { await app.keyboard.press('Control+a'); await app.keyboard.type(text); }
/** A click whose press is held for as long as the editor needs to draw what it changed. */
async function slowClick(app: Page, target: ReturnType<Page['locator']>) {
  const b = (await target.boundingBox())!;
  await app.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await app.mouse.down();
  await settle(app);
  await app.mouse.up();
  await settle(app);
}

test.describe('the width and height fields of the Crop tool', () => {
  for (const [how, next] of [
    ['with Tab', (app: Page) => app.keyboard.press('Tab')],
    ['with a click', (app: Page) => slowClick(app, input(app, 1))],
  ] as const) {
    test(`a width typed, the height gone to ${how} and typed: both are taken, and the crop has that size`, async ({ app }) => {
      await crop(app);
      await input(app, 0).click();
      await type(app, '500');
      await next(app);
      // (drawn anew meanwhile, or not yet)
      await expect(input(app, 1)).toBeFocused();
      await settle(app);
      await expect(input(app, 1)).toBeFocused();
      expect(await frame(app)).toEqual([500, 460]);
      await expect(presets(app)).toHaveValue('custom');
      await type(app, '300');
      await app.keyboard.press('Enter');
      expect(await shown(app)).toEqual(['500', '300']);
      expect(await frame(app)).toEqual([500, 300]);
      await app.keyboard.press('Enter');
      await expect.poll(() => size(app)).toEqual([500, 300]);
    });
  }

  test('typed without a pause after Tab, the height is taken too', async ({ app }) => {
    await crop(app);
    await input(app, 0).click();
    await type(app, '500');
    // (Tab and the digits in one go, the frame drawn after them)
    await app.evaluate(() => { const w = window as unknown as { __raf: typeof requestAnimationFrame; __held: FrameRequestCallback[] }; w.__held = []; w.__raf = window.requestAnimationFrame; window.requestAnimationFrame = f => w.__held.push(f); });
    await app.keyboard.press('Tab');
    await app.keyboard.type('30');
    await app.evaluate(() => { const w = window as unknown as { __raf: typeof requestAnimationFrame; __held: FrameRequestCallback[] }; window.requestAnimationFrame = w.__raf; for (const f of w.__held) f(performance.now()); });
    await settle(app);
    await app.keyboard.type('0');
    await app.keyboard.press('Enter');
    expect(await shown(app)).toEqual(['500', '300']);
    expect(await frame(app)).toEqual([500, 300]);
  });

  test('Apply, clicked right after a number is typed, crops to it at the first click', async ({ app }) => {
    await crop(app);
    await input(app, 1).click();
    await type(app, '200');
    await slowClick(app, button(app, 'Apply'));
    await expect.poll(() => size(app)).toEqual([700, 200]);
    expect(await frame(app)).toBeNull();
  });

  test('so do the other buttons and lists of the bar: Swap orientation turns the numbers, a list stays to be chosen from', async ({ app }) => {
    await crop(app);
    await input(app, 1).click();
    await type(app, '200');
    await slowClick(app, app.locator('.optionsbar button[aria-label="Swap orientation"]'));
    expect(await frame(app)).toEqual([200, 700]);
    expect(await shown(app)).toEqual(['200', '700']);
    await input(app, 1).click();
    await type(app, '400');
    const list = await presets(app).elementHandle();
    await presets(app).focus();
    await settle(app);
    expect(await list!.evaluate(e => e.isConnected)).toBe(true);
    await expect(presets(app)).toBeFocused();
    expect(await frame(app)).toEqual([200, 400]);
    await presets(app).selectOption('1:1');
    await settle(app);
    expect(await frame(app)).toEqual([460, 460]);
  });

  test('a ratio typed over a preset of one\'s own: the frame follows, its size in pixels is shown, the preset\'s buttons go', async ({ app }) => {
    await app.evaluate(() => { window.__photopane.app.settings.cropPresets = [{ kind: 'ratio', w: 3, h: 2, name: 'Mine' }]; });
    await crop(app, { ratio: 'cr:3:2:Mine', portrait: false });
    const bar = app.locator('.optionsbar'), pencil = bar.locator('button[aria-label="Edit Presets"]');
    await expect(pencil).toHaveCount(1);
    await expect(bar).toContainText('690 × 460 px');
    await input(app, 0).click();
    await type(app, '5');
    await app.keyboard.press('Tab');
    await expect(presets(app)).toHaveValue('custom');
    await expect(presets(app).locator('option:checked')).toHaveText('Custom values');
    await expect(bar).toContainText('700 × 280 px');
    await expect(pencil).toHaveCount(0);
    // (arithmetic; not a number: the one there was)
    await type(app, '2+2');
    await app.keyboard.press('Enter');
    expect(await shown(app)).toEqual(['5', '4']);
    await expect(bar).toContainText('575 × 460 px');
    await input(app, 0).click();
    await type(app, 'wide');
    await app.keyboard.press('Enter');
    expect(await shown(app)).toEqual(['5', '4']);
    expect(await frame(app)).toEqual([575, 460]);
  });

  test('Ctrl+Z in them, with nothing typed since a number was taken, is the editor\'s, and they keep the keyboard', async ({ app }) => {
    await crop(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', fill: '#ff0000', width: 50, height: 50 }));
    const n = await app.evaluate(() => window.__photopane.history().index);
    await input(app, 0).click();
    await type(app, '500');
    await app.keyboard.press('Tab');
    await app.keyboard.press('Control+z');
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.history().index)).toBe(n - 1);
    await expect(input(app, 1)).toBeFocused();
    await type(app, '300');
    await app.keyboard.press('Enter');
    expect(await frame(app)).toEqual([500, 300]);
  });

  test('Ctrl+S after a number is typed takes it, saves the document, and the field has the keyboard still', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'photo.png'), await quartersFile(app, 200, 120));
    await app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'free', portrait: false }));
    await input(app, 0).click();
    await type(app, '90');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.png');
    await settle(app);
    await expect(input(app, 0)).toBeFocused();
    expect(await frame(app)).toEqual([90, 120]);
    await app.keyboard.press('Tab');
    await type(app, '60');
    await app.keyboard.press('Enter');
    expect(await frame(app)).toEqual([90, 60]);
    // (the frame is not applied: the file has the whole picture)
    expect(await size(app)).toEqual([200, 120]);
  });

  // (they went on showing the size before)
  test('with no frame they show the size the picture has, after Undo and Redo of a crop and after Image Size too', async ({ app }) => {
    await crop(app);
    const both = async (w: number, h: number) => { await expect.poll(() => size(app)).toEqual([w, h]); await settle(app); expect(await shown(app)).toEqual([String(w), String(h)]); };
    await app.evaluate(async () => { const pp = window.__photopane; await pp.run('imageSize'); });
    await app.locator('.dlg .form-row', { has: app.locator('label', { hasText: /^Scale$/ }) }).locator('.num-input').fill('50');
    // (the frame there was goes with Esc)
    await app.keyboard.press('Enter');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await app.keyboard.press('Escape');
    await both(350, 230);
    await app.keyboard.press('Control+z');
    await both(700, 460);
    await app.keyboard.press('Control+Shift+z');
    await both(350, 230);
    // from the field itself, which goes on having the keyboard
    await input(app, 0).click();
    await app.keyboard.press('Control+z');
    await both(700, 460);
    await expect(input(app, 0)).toBeFocused();
    await type(app, '200');
    await app.keyboard.press('Enter');
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([200, 460]);
    await presets(app).selectOption('free');
    await app.keyboard.press('Escape');
    await app.evaluate(() => (document.activeElement as HTMLElement).blur());
    await both(200, 460);
    await app.keyboard.press('Control+z');
    await both(700, 460);
    await app.keyboard.press('Control+Shift+z');
    await both(200, 460);
  });
});

test.describe('the picture brought to another size by something else while the Crop tool has its frame on it (Solo #13061)', () => {
  const at = (app: Page) => app.evaluate(() => { const r = window.__photopane.cropFrame(); return r && [r.x, r.y, r.w, r.h]; });
  /** The size typed in Image Size or Canvas Size, as a width (Image Size keeps the proportions). */
  async function resize(app: Page, command: 'imageSize' | 'canvasSize', w: number) {
    await app.evaluate(command => window.__photopane.run(command), command);
    await app.locator('.dlg .form-row', { has: app.locator('label', { hasText: /^Width$/ }) }).locator('.num-input').fill(String(w));
    await app.keyboard.press('Tab');
    await app.locator('.dlg .btn.primary').click();
    await expect(app.locator('.dlg')).toHaveCount(0);
  }

  test('the frame stands along the picture\'s edges again: Image Size, Canvas Size, a turn, Undo and Redo; Enter then leaves no empty margins', async ({ app }) => {
    await crop(app);
    const whole = async (w: number, h: number) => {
      await expect.poll(() => size(app)).toEqual([w, h]);
      await expect.poll(() => at(app)).toEqual([0, 0, w, h]);
      await settle(app);
      expect(await shown(app)).toEqual([String(w), String(h)]);
    };
    await whole(700, 460);
    await resize(app, 'imageSize', 350);
    await whole(350, 230);
    await resize(app, 'canvasSize', 400);
    await whole(400, 230);
    await app.evaluate(() => window.__photopane.run('rotCW'));
    await whole(230, 400);
    await app.keyboard.press('Control+z');
    await whole(400, 230);
    // (from a field of the bar, which goes on having the keyboard)
    await input(app, 0).click();
    await app.keyboard.press('Control+z');
    await whole(350, 230);
    await app.keyboard.press('Control+z');
    await whole(700, 460);
    await expect(input(app, 0)).toBeFocused();
    await app.keyboard.press('Control+Shift+z');
    await whole(350, 230);
    await app.evaluate(() => (document.activeElement as HTMLElement).blur());
    await app.keyboard.press('Enter');
    await expect.poll(() => at(app)).toBeNull();
    expect(await size(app)).toEqual([350, 230]);
    // with no frame none comes
    await resize(app, 'imageSize', 700);
    await expect.poll(() => size(app)).toEqual([700, 460]);
    await settle(app);
    expect(await at(app)).toBeNull();
  });

  test('the frame of Perspective Crop is made anew for the new size; with no frame none comes', async ({ app }) => {
    await crop(app);
    await app.evaluate(() => window.__photopane.setTool('perspCrop'));
    const corners = () => app.evaluate(() => window.__photopane.perspCropCorners()?.map(p => [Math.round(p.x), Math.round(p.y)]) ?? null);
    await expect.poll(corners).toEqual([[70, 46], [630, 46], [630, 414], [70, 414]]);
    await resize(app, 'imageSize', 350);
    await expect.poll(corners).toEqual([[35, 23], [315, 23], [315, 207], [35, 207]]);
    await app.keyboard.press('Control+z');
    await expect.poll(corners).toEqual([[70, 46], [630, 46], [630, 414], [70, 414]]);
    await app.keyboard.press('Escape');
    await expect.poll(corners).toBeNull();
    await resize(app, 'imageSize', 350);
    await expect.poll(() => size(app)).toEqual([350, 230]);
    await settle(app);
    expect(await corners()).toBeNull();
  });

  test('the preset chosen and the numbers typed stay: the largest frame of them, and the crop has the size typed', async ({ app }) => {
    await crop(app, { ratio: '1:1', portrait: false });
    await resize(app, 'imageSize', 350);
    await expect.poll(() => at(app)).toEqual([60, 0, 230, 230]);
    await expect(presets(app)).toHaveValue('1:1');
    await input(app, 0).click();
    await type(app, '3');
    await app.keyboard.press('Tab');
    await type(app, '2');
    await app.keyboard.press('Enter');
    await resize(app, 'imageSize', 700);
    await expect.poll(() => at(app)).toEqual([5, 0, 690, 460]);
    expect(await shown(app)).toEqual(['3', '2']);
    await app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'custom', customKind: 'px', customW: 300, customH: 100 }));
    await resize(app, 'imageSize', 350);
    await expect.poll(() => at(app)).toEqual([0, 57, 350, 116]);
    expect(await shown(app)).toEqual(['300', '100']);
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([300, 100]);
  });
});
