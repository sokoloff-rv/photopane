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

  test('duplicating an enabled effect with + leaves the original enabled in its place and puts the enabled copy right below it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 120 });
      await pp.addLayer({ name: 'Box', x: 20, y: 20, width: 80, height: 80, fill: '#cccccc' });
      const fx = pp.app.doc!.active!.effects;
      fx.colorOverlay[0].enabled = true;
      fx.colorOverlay[0].color = { r: 220, g: 30, b: 30 };
      fx.colorOverlay[0].opacity = 0.75;
      await pp.run('layerStyle');
    });

    const dlg = dialog(app, 'Layer Style — Box');
    const overlays = dlg.locator('.ls-item', { has: app.locator('.ls-name', { hasText: /^Color Overlay$/ }) });
    await overlays.nth(0).locator('button[aria-label="Add another effect of this kind"]').click();
    await expect(overlays).toHaveCount(2);
    // the original keeps its row and its state; the copy is right below it, enabled and chosen
    await expect(overlays.nth(0).locator('input[type="checkbox"]')).toBeChecked();
    await expect(overlays.nth(0)).not.toHaveClass(/\bon\b/);
    await expect(overlays.nth(1).locator('input[type="checkbox"]')).toBeChecked();
    await expect(overlays.nth(1)).toHaveClass(/\bon\b/);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.effects.colorOverlay.map(o => [o.enabled, o.opacity, o.color.r]))).toEqual([
      [true, 0.75, 220],
      [true, 0.75, 220],
    ]);
    await dlg.locator('.btn.primary').click();
    await expect(dlg).toHaveCount(0);
  });

  test('the window opens where it was last moved to, whichever layer or picture it is for, after a restart too, and on screen in a smaller window', async ({ app }) => {
    /** Layer Style for the layer of that name, its window standing still (its opening animation over), and where it is. */
    const open = async (layer: string) => {
      await app.evaluate(async name => {
        const pp = window.__photopane;
        await pp.setActiveLayer(pp.layers().find(l => l.name === name)!.id);
        await pp.run('layerStyle');
      }, layer);
      const dlg = dialog(app, `Layer Style — ${layer}`);
      await expect(dlg).toBeVisible();
      await dlg.evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
      const at = await dlg.evaluate((c: HTMLElement) => ({ left: parseFloat(c.style.left), top: parseFloat(c.style.top), w: c.offsetWidth }));
      return { dlg, at };
    };
    const close = async (dlg: ReturnType<typeof dialog>) => { await dlg.locator('.dlg-x').click(); await expect(dlg).toHaveCount(0); };
    const picture = (layers: string[]) => app.evaluate(async layers => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 100 });
      for (const name of layers) await pp.addLayer({ name, x: 10, y: 10, width: 50, height: 50, fill: '#4466cc' });
    }, layers);

    await picture(['A', 'B']);
    const a = await open('A');
    // moved by its title bar, to the left and down (the pointer on the title once the window stands still)
    const title = a.dlg.locator('.dlg-title');
    await title.hover();
    const box = (await title.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await app.mouse.down();
    await app.mouse.move(x - 180, y + 80, { steps: 4 });
    await app.mouse.up();
    // (kept as the drag ends, in whole pixels)
    await expect.poll(() => app.evaluate(() => JSON.parse(localStorage.getItem('pp.dialogPos') || '{}').layerStyle ?? null)).not.toBeNull();
    const moved = await a.dlg.evaluate((c: HTMLElement) => ({ left: parseFloat(c.style.left), top: parseFloat(c.style.top) }));
    const near = (p: { left: number; top: number }, what: string) => {
      expect(Math.abs(p.left - moved.left), what).toBeLessThanOrEqual(1);
      expect(Math.abs(p.top - moved.top), what).toBeLessThanOrEqual(1);
    };
    await close(a.dlg);

    const b = await open('B');
    near(b.at, 'for another layer');
    await close(b.dlg);

    // (a new start, and another picture)
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(['C']);
    const c = await open('C');
    near(c.at, 'after a restart, in another picture');
    await close(c.dlg);

    // a window too narrow for that place: the Layer Style window is moved in to be wholly on screen
    const width = Math.round(moved.left + c.at.w - 100);
    expect(moved.left).toBeGreaterThan(100);
    await app.setViewportSize({ width, height: 900 });
    const d = await open('C');
    expect(d.at.left).toBeGreaterThanOrEqual(0);
    expect(d.at.left + d.at.w).toBeLessThanOrEqual(width);
    expect(Math.abs(d.at.top - moved.top)).toBeLessThanOrEqual(1);
  });
});
