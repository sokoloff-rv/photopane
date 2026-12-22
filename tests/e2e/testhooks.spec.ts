import { test, expect, pixels, difference } from './helpers';

// The test access itself (src/testhooks.ts): what the other tests rely on.

test.describe('the test access', () => {
  test('a method that changes the picture returns with everything drawn, even when frames come late', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 80, background: null });
      // (two colours side by side: a flip swaps them)
      await pp.addLayer({ name: 'Shape' });
      await pp.fillRect(undefined, { x: 10, y: 10, w: 30, h: 20 }, '#c03030');
      await pp.fillRect(undefined, { x: 40, y: 10, w: 30, h: 20 }, '#3030c0');
    });
    const before = await pixels(app);
    await app.evaluate(() => window.__photopane.run('flipLayerH'));
    expect(difference(await pixels(app), before).max).toBeGreaterThan(0);
    // no frame comes from now on (a busy machine, or a window out of sight): Undo is drawn all the same
    await app.evaluate(() => {
      (window as any).__raf = window.requestAnimationFrame;
      let id = 1e6;
      window.requestAnimationFrame = () => ++id;
    });
    await app.evaluate(() => window.__photopane.undo());
    // (read as it is: `pixels` would draw it first)
    const now = await app.evaluate(() => { const p = window.__photopane.pixels(); return { width: p.width, height: p.height, data: p.data }; });
    expect(difference(now, before).max, 'the picture right after undo()').toBe(0);
    // and so are the panels
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Late' }));
    expect(await app.locator('.lrow-name', { hasText: /^Late$/ }).count()).toBe(1);
    await app.evaluate(() => { window.requestAnimationFrame = (window as any).__raf; });
  });
});
