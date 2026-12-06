import { test, expect, expectColor, pixel, quartersFile, QUARTERS } from './helpers';

test('dropping a file on the tab strip opens it with its own canvas', async ({ app }) => {
  await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 100, name: 'Original', background: '#ffffff' }));
  const buffer = Buffer.from(await quartersFile(app, 64, 48), 'base64');
  await app.locator('.tabs').drop({ files: { name: 'Dropped.png', mimeType: 'image/png', buffer } });

  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Original', 'Dropped']);
  await expect(app.locator('.tab.on .tab-name')).toHaveText('Dropped');
  expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 64, height: 48, layerCount: 1 });
  expectColor(await pixel(app, 8, 8), QUARTERS.red);
  await app.locator('.tab-name', { hasText: 'Original' }).click();
  await expect(app.locator('.tab.on .tab-name')).toHaveText('Original');
  expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 120, height: 100, layerCount: 1 });
  expectColor(await pixel(app, 8, 8), [255, 255, 255, 255]);
});

test('dropping a file on the canvas adds a centred layer to the active document', async ({ app }) => {
  await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 100, name: 'Original', background: '#ffffff' }));
  const buffer = Buffer.from(await quartersFile(app, 64, 48), 'base64');
  await app.locator('.viewport:not(.hidden) .vp-overlay').drop({ files: { name: 'Dropped.png', mimeType: 'image/png', buffer } });

  await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'Dropped']);
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Original •']);
  expect(await app.evaluate(() => window.__photopane.layer())).toMatchObject({ x: 28, y: 26, width: 64, height: 48 });
  expectColor(await pixel(app, 36, 34), QUARTERS.red);
  expectColor(await pixel(app, 8, 8), [255, 255, 255, 255]);
  await app.keyboard.press('Control+z');
  await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background']);
  await expect.poll(() => pixel(app, 36, 34)).toEqual([255, 255, 255, 255]);
});
