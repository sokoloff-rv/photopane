import { test, expect, dialog, memoryFile, decode, expectColor } from './helpers';
import type { Page } from '@playwright/test';

const original = [96, 144, 208, 255];
// A black input point of 64 maps each channel through (value - 64) × 255 / (255 - 64).
const leveled = [43, 107, 192, 255];
const inverted = [159, 111, 47, 255];
const chained = [212, 148, 63, 255];

async function canvasShows(page: Page, x: number, expected: number[]) {
  // Read the viewport canvas because a live adjustment may use a separate preview from the saved layer.
  await expect.poll(() => page.evaluate(([x, expected]) => {
    const view = window.__photopane.app.viewport;
    const point = view.toScreen(x, 30);
    const data = view.main.getContext('2d')!.getImageData(
      Math.floor(point.x * view.dpr), Math.floor(point.y * view.dpr), 1, 1,
    ).data;
    return Math.max(...data.map((v, i) => Math.abs(v - expected[i])));
  }, [x, expected] as const)).toBeLessThanOrEqual(3);
}

/** A saved picture of the original colour, opened from its file: nothing in it is unsaved. */
async function openSaved(page: Page) {
  const bytes = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 80; c.height = 60;
    const g = c.getContext('2d')!;
    g.fillStyle = 'rgb(96, 144, 208)'; g.fillRect(0, 0, 80, 60);
    const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
    return window.__photopane.base64(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.evaluate(b => window.__photopane.openFile(b, 'photo.png'), bytes);
  expect(await page.evaluate(() => window.__photopane.document().dirty)).toBe(false);
}

/** Levels (its black point at 64) and Invert opened on a picture of the original colour (a new one by default). */
async function openChain(page: Page, start?: () => Promise<void>) {
  if (start) await start();
  else await page.evaluate(() => window.__photopane.newDocument({ width: 80, height: 60, background: 'rgb(96, 144, 208)' }));
  await page.getByRole('button', { name: 'Image', exact: true }).click();
  await page.locator('.menu.open .mi-label', { hasText: /^Levels/ }).click();
  const levels = dialog(page, 'Levels');
  const track = levels.locator('.lv-track').first();
  await expect(track).toBeVisible();
  await levels.evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
  const r = (await track.boundingBox())!;
  const y = r.y + r.height / 2;
  await page.mouse.move(r.x + 5, y);
  await page.mouse.down();
  await page.mouse.move(r.x + 5 + (r.width - 10) * 64 / 255, y);
  await page.mouse.up();
  await canvasShows(page, 20, leveled);
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.locator('.menu.open .mi-label', { hasText: /^Invert/ }).click();
  const invert = dialog(page, 'Invert');
  await expect(invert).toBeVisible();
  await expect(levels).toBeVisible();
  await canvasShows(page, 20, chained);
  return { levels, invert };
}

test('Levels and Invert preview in opening order, share Before / after, and commit as separate undo steps', async ({ app }) => {
  const { levels, invert } = await openChain(app);
  await invert.getByText('Before / after', { exact: true }).click();
  await expect(levels.locator('.check', { hasText: 'Before / after' }).locator('input')).toBeChecked();
  await canvasShows(app, 20, original);
  await canvasShows(app, 60, chained);
  await invert.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(invert).toHaveCount(0);
  await expect(levels).toBeVisible();
  expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new']);
  await levels.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(levels).toHaveCount(0);
  await canvasShows(app, 20, chained);
  expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new', 'cmd.levels', 'cmd.invert']);
  await app.keyboard.press('Control+z');
  await canvasShows(app, 20, leveled);
  await app.keyboard.press('Control+z');
  await canvasShows(app, 20, original);
});

test('when WebGL is unavailable, cancelling Levels commits the accepted Invert against the original', async ({ app }) => {
  await app.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
      return type === 'webgl2' ? null : Reflect.apply(getContext, this, [type, options]);
    } as typeof getContext;
  });
  const { levels, invert } = await openChain(app);
  await invert.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(invert).toHaveCount(0);
  await levels.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(levels).toHaveCount(0);
  await canvasShows(app, 20, inverted);
  expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new', 'cmd.invert']);
  await app.keyboard.press('Control+z');
  await canvasShows(app, 20, original);
});

test('closing the desktop app with Levels still open after Invert\'s OK: Levels is cancelled first, the file saved has Invert alone', async ({ app }) => {
  // (the correction shows its result in the layer's own pixels until OK: a picture saved meanwhile kept it)
  await app.evaluate(() => window.__photopane.savePicker('memory'));
  const { levels, invert } = await openChain(app);
  await invert.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(invert).toHaveCount(0);
  await canvasShows(app, 20, chained);
  // the app's window closed: Levels cancelled (Invert, confirmed, then written), the picture asked about and saved
  await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
  const question = dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "Untitled" before closing?' });
  await expect(question).toBeVisible();
  await expect(levels).toHaveCount(0);
  await canvasShows(app, 20, inverted);
  expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new', 'cmd.invert']);
  await question.getByRole('button', { name: 'Save', exact: true }).click();
  const save = dialog(app, 'Save As');
  await expect(save).toBeVisible();
  await save.getByRole('button', { name: 'PNG', exact: true }).click();
  await save.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
  const saved = await decode(app, (await memoryFile(app, 'Untitled.png'))!.bytes, [[20, 30]]);
  expectColor(saved.colors[0], inverted, 3, 'saved');
});

test.describe('closing the desktop app\'s window with a saved file and a correction window open', () => {
  test('Invert accepted behind Levels, not yet a change of the picture: the close goes through the questions, Levels is cancelled and Invert asked about', async ({ app }) => {
    const { levels, invert } = await openChain(app, () => openSaved(app));
    await invert.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(invert).toHaveCount(0);
    // (Invert waits behind Levels: the picture has nothing unsaved yet)
    expect(await app.evaluate(() => window.__photopane.document().dirty)).toBe(false);
    // the window's close request, through the check it goes through in the app
    await app.evaluate(() => { (window as any).__closed = window.__photopane.closeWindow(); });
    const question = dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "photo" before closing?' });
    await expect(question).toBeVisible();
    await expect(levels).toHaveCount(0);
    await canvasShows(app, 20, inverted);
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.open', 'cmd.invert']);
    await question.getByRole('button', { name: "Don't Save", exact: true }).click();
    expect(await app.evaluate(() => (window as any).__closed)).toBe(true);
  });

  test('Levels alone: it is cancelled, and the window closes without a question', async ({ app }) => {
    await openSaved(app);
    await app.getByRole('button', { name: 'Image', exact: true }).click();
    await app.locator('.menu.open .mi-label', { hasText: /^Levels/ }).click();
    await expect(dialog(app, 'Levels')).toBeVisible();
    expect(await app.evaluate(() => window.__photopane.closeWindow())).toBe(true);
    await expect(dialog(app, 'Levels')).toHaveCount(0);
    expect(await app.evaluate(() => [window.__photopane.document().dirty, window.__photopane.history().steps])).toEqual([false, ['h.open']]);
  });

  test('the desktop app is told there is something to take care of while a correction window is open (macOS asks the window before quitting)', async ({ app }) => {
    await openSaved(app);
    // the desktop app's side, as it hears it
    await app.evaluate(() => {
      const told: boolean[] = [];
      (window as any).__told = told;
      (window as any).__TAURI_INTERNALS__ = { invoke: (cmd: string, args: { unsaved?: boolean }) => { if (cmd === 'set_unsaved') told.push(!!args.unsaved); return Promise.resolve(); } };
    });
    const told = () => app.evaluate(() => (window as any).__told.at(-1) ?? false);
    const { levels, invert } = await openChain(app, async () => {});
    await expect.poll(told).toBe(true);
    await invert.getByRole('button', { name: 'Cancel', exact: true }).click();
    await levels.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(levels).toHaveCount(0);
    await expect.poll(told).toBe(false);
    // again, Invert accepted: still something to take care of while Levels is open, then the picture is changed
    const again = await openChain(app, async () => {});
    await again.invert.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(again.invert).toHaveCount(0);
    await expect.poll(told).toBe(true);
    expect(await app.evaluate(() => window.__photopane.document().dirty)).toBe(false);
    await again.levels.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(again.levels).toHaveCount(0);
    expect(await app.evaluate(() => window.__photopane.document().dirty)).toBe(true);
    expect(await told()).toBe(true);
    await app.evaluate(() => { delete (window as any).__TAURI_INTERNALS__; });
  });
});
