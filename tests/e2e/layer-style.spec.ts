import { test, expect, dialog } from './helpers';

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
});
