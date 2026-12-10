import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

// The presets of Image → Adjust (saved sets of its sliders, in the options bar while the window is open).
// (A click or a key reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

const saved = (app: Page) => app.evaluate(() => ((window.__photopane.app.settings.adjustPresets ?? []) as { name: string }[]).map(p => p.name));
const presetMenu = (app: Page) => app.locator('.preset-menu');

/** Save current settings… chosen in the presets menu: the name the window offers. */
async function offered(app: Page) {
  await app.locator('.preset-pick').click();
  await presetMenu(app).locator('.menu-item', { hasText: 'Save current settings…' }).click();
  const input = dialog(app, 'New preset').locator('input.text-input');
  await expect(input).toBeFocused();
  return input.inputValue();
}

test.describe('Adjust presets', () => {
  test('the name offered for a new preset follows the highest number saved, so Enter never replaces a preset', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 80 }));
    await app.keyboard.press('Control+u');
    await expect(dialog(app, 'Adjust')).toBeVisible();

    expect(await offered(app)).toBe('Preset 1');
    await app.keyboard.press('Enter');
    await expect.poll(() => saved(app)).toEqual(['Preset 1']);
    expect(await offered(app)).toBe('Preset 2');
    await app.keyboard.press('Enter');
    await expect.poll(() => saved(app)).toEqual(['Preset 1', 'Preset 2']);

    // «Preset 1» deleted: one preset is left, «Preset 2», and the next one offered is «Preset 3»
    await app.locator('.preset-pick').click();
    await presetMenu(app).locator('.preset-item', { hasText: 'Preset 1' }).locator('.preset-del').click();
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Delete' }).click();
    await expect.poll(() => saved(app)).toEqual(['Preset 2']);
    expect(await offered(app)).toBe('Preset 3');
    await app.keyboard.press('Enter');
    await expect.poll(() => saved(app)).toEqual(['Preset 2', 'Preset 3']);
  });
});
