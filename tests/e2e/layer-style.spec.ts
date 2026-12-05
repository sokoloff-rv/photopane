import { test, expect, dialog, pixel, expectColor } from './helpers';

test.describe('Layer Style', () => {
  test('duplicating an unchecked effect with + leaves the original unchecked and creates the copy enabled', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 120 });
      await pp.addLayer({ name: 'Box', x: 20, y: 20, width: 80, height: 80, fill: '#cc4444' });
      // customize Stroke and Color Overlay while both remain unchecked
      const fx = pp.app.doc!.active!.effects;
      fx.stroke[0].size = 7;
      fx.stroke[0].enabled = false;
      fx.colorOverlay[0].opacity = 0.5;
      fx.colorOverlay[0].enabled = false;
      await pp.run('layerStyle');
    });

    const dlg = dialog(app, 'Layer Style — Box');
    const rowsOf = (name: string) => dlg.locator('.ls-item', { has: app.locator('.ls-name', { hasText: new RegExp(`^${name}$`) }) });

    // click + on the unchecked Stroke: row 0 (original) stays unchecked, row 1 (new copy) is checked and selected
    const strokes = rowsOf('Stroke');
    await expect(strokes).toHaveCount(1);
    await expect(strokes.nth(0).locator('input[type="checkbox"]')).not.toBeChecked();
    await strokes.nth(0).locator('button[aria-label="Add another effect of this kind"]').click();
    await expect(strokes).toHaveCount(2);
    await expect(strokes.nth(0).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(strokes.nth(1).locator('input[type="checkbox"]')).toBeChecked();
    await expect(strokes.nth(1)).toHaveClass(/\bon\b/);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.effects.stroke.map(s => [s.enabled, s.size]))).toEqual([
      [false, 7],
      [true, 7],
    ]);

    // same for Color Overlay, and duplicating an enabled copy keeps the enabled source enabled too
    const overlays = rowsOf('Color Overlay');
    await expect(overlays).toHaveCount(1);
    await overlays.nth(0).locator('button[aria-label="Add another effect of this kind"]').click();
    await expect(overlays).toHaveCount(2);
    await expect(overlays.nth(0).locator('input[type="checkbox"]')).not.toBeChecked();
    await expect(overlays.nth(1).locator('input[type="checkbox"]')).toBeChecked();
    await expect(overlays.nth(1)).toHaveClass(/\bon\b/);

    await overlays.nth(1).locator('button[aria-label="Add another effect of this kind"]').click();
    await expect(overlays).toHaveCount(3);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.effects.colorOverlay.map(o => [o.enabled, o.opacity]))).toEqual([
      [false, 0.5],
      [true, 0.5],
      [true, 0.5],
    ]);
  });

  test('duplicating an enabled 100% Color Overlay puts the new copy on top so changing its colour shows on the canvas', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 120 });
      await pp.addLayer({ name: 'Box', x: 20, y: 20, width: 80, height: 80, fill: '#cccccc' });
      const fx = pp.app.doc!.active!.effects;
      fx.colorOverlay[0].enabled = true;
      fx.colorOverlay[0].color = { r: 220, g: 30, b: 30 };
      fx.colorOverlay[0].opacity = 1;
      pp.app.doc!.active!.touch();
      pp.app.update('canvas');
      await pp.settle();
      await pp.run('layerStyle');
    });

    // before duplicating, the layer shows the red overlay
    expectColor(await pixel(app, 60, 60), [220, 30, 30, 255], 3, 'initial red overlay');

    const dlg = dialog(app, 'Layer Style — Box');
    const overlays = dlg.locator('.ls-item', { has: app.locator('.ls-name', { hasText: /^Color Overlay$/ }) });
    await overlays.nth(0).locator('button[aria-label="Add another effect of this kind"]').click();
    await expect(overlays).toHaveCount(2);
    // the new copy is on top (row 0) and selected; the original red overlay stays enabled below it
    await expect(overlays.nth(0)).toHaveClass(/\bon\b/);
    await expect(overlays.nth(0).locator('input[type="checkbox"]')).toBeChecked();
    await expect(overlays.nth(1).locator('input[type="checkbox"]')).toBeChecked();

    // change the duplicate's colour to blue through the colour picker
    await dlg.locator('.ls-pane .opt-swatch').click();
    const picker = dialog(app, 'Color');
    const hex = picker.locator('label.cp-field', { has: app.locator('span', { hasText: '#' }) }).locator('input.text-input');
    await hex.fill('#2040e0');
    await hex.press('Tab');
    await picker.locator('.btn.primary').click();
    await expect(picker).toHaveCount(0);
    await app.evaluate(() => window.__photopane.settle());

    // the new blue copy is drawn over the 100% red original
    expectColor(await pixel(app, 60, 60), [32, 64, 224, 255], 3, 'blue duplicate on top');
    await dlg.locator('.btn.primary').click();
    await expect(dlg).toHaveCount(0);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await pixel(app, 60, 60), [32, 64, 224, 255], 3, 'blue duplicate after OK');
  });
});
