import { test, expect, dialog, quartersFile, memoryFile, decode, expectColor, pixel } from './helpers';
import type { Page } from '@playwright/test';

const tab = (page: Page, name: string) =>
  page.locator('.tab', { has: page.locator('.tab-name', { hasText: new RegExp(`^${name}( •)?$`) }) });
const active = (page: Page) => page.locator('.tab.on .tab-name');

test('switching and reordering tabs keeps each document and its pixels', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 80, height: 60, name: 'First', background: '#ff0000' });
    await pp.newDocument({ width: 80, height: 60, name: 'Second', background: '#00ff00' });
    await pp.newDocument({ width: 80, height: 60, name: 'Third', background: '#0000ff' });
  });
  await expect(active(app)).toHaveText('Third');
  await tab(app, 'First').locator('.tab-name').click();
  await expect(active(app)).toHaveText('First');
  expectColor(await pixel(app, 10, 10), [255, 0, 0, 255]);
  const first = (await tab(app, 'First').locator('.tab-name').boundingBox())!;
  const third = (await tab(app, 'Third').boundingBox())!;
  const y = first.y + first.height / 2;
  await app.mouse.move(first.x + first.width / 2, y);
  await app.mouse.down();
  await app.mouse.move(third.x + third.width - 4, y, { steps: 12 });
  await app.mouse.up();
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Second', 'Third', 'First']);
  await expect(active(app)).toHaveText('First');
  expectColor(await pixel(app, 10, 10), [255, 0, 0, 255]);
  await tab(app, 'Second').locator('.tab-name').click();
  await expect(active(app)).toHaveText('Second');
  expectColor(await pixel(app, 10, 10), [0, 255, 0, 255]);
});

test.describe('closing a document with unsaved changes', () => {
  const change = [192, 42, 220, 255];
  const question = (page: Page) => dialog(page, 'PhotoPane').filter({ hasText: 'Save changes to the document "Draft" before closing?' });

  test.beforeEach(async ({ app }) => {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 80, height: 60, name: 'Other' });
      await pp.openFile(b, 'Draft.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
    }, await quartersFile(app, 64, 48));
    // Closing an inactive, changed tab names and shows that document in the question.
    await tab(app, 'Other').locator('.tab-name').click();
    await expect(active(app)).toHaveText('Other');
    await tab(app, 'Draft').getByRole('button', { name: 'Close' }).click();
    await expect(question(app)).toBeVisible();
    await expect(active(app)).toHaveText('Draft •');
  });

  test('Cancel leaves the tab and the edit intact', async ({ app }) => {
    await question(app).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    await expect(active(app)).toHaveText('Draft •');
    expectColor(await pixel(app, 12, 12), change);
    expect((await memoryFile(app, 'Draft.png'))?.writes).toBe(0);
  });

  test("Don't Save closes the tab and preserves the original file", async ({ app }) => {
    const original = await memoryFile(app, 'Draft.png');
    await question(app).getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(tab(app, 'Draft')).toHaveCount(0);
    await expect(active(app)).toHaveText('Other');
    expect(await memoryFile(app, 'Draft.png')).toEqual(original);
  });

  test('Enter chooses Save and the tab closes after the edited file is written', async ({ app }) => {
    await app.keyboard.press('Enter');
    const save = dialog(app, 'Save As');
    await expect(save).toBeVisible();
    await expect(tab(app, 'Draft')).toBeVisible();
    await save.getByRole('button', { name: 'PNG', exact: true }).click();
    await save.locator('input.text-input').fill('Saved draft');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(tab(app, 'Draft')).toHaveCount(0);
    await expect(active(app)).toHaveText('Other');
    const written = (await memoryFile(app, 'Saved draft.png'))!;
    expect(written.writes).toBe(1);
    const saved = await decode(app, written.bytes, [[12, 12]]);
    expect([saved.width, saved.height]).toEqual([64, 48]);
    expectColor(saved.colors[0], change);
    expect((await memoryFile(app, 'Draft.png'))?.writes).toBe(0);
  });
});
