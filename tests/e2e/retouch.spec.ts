import { test, expect, expectColor, clickAt, drag, pixel, pixels } from './helpers';

for (const lockAlpha of [false, true]) {
  test(`a hard Spot Healing stroke removes a blemish at a transparent edge (alpha lock ${lockAlpha ? 'on' : 'off'})`, async ({ app }) => {
    await app.evaluate(async lockAlpha => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 88, height: 68, background: null });
      await pp.fillRect(undefined, { x: 24, y: 0, w: 64, h: 68 }, '#e08040');
      await pp.fillRect(undefined, { x: 25, y: 30, w: 3, h: 5 }, '#382040');
      await pp.setLayer(undefined, { lockAlpha });
      await pp.setTool('heal', { size: 18, hardness: 100 });
    }, lockAlpha);
    expectColor(await pixel(app, 26, 32), [56, 32, 64, 255]);
    const before = await pixels(app);
    await drag(app, [26, 25], [26, 41]);
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.heal');
    const healed = await pixel(app, 26, 32);
    expect(healed[3]).toBeGreaterThan(100);
    expectColor(healed, [224, 128, 64, healed[3]], 6);
    expectColor(await pixel(app, 44, 32), [224, 128, 64, 255]);
    const after = await pixels(app);
    if (lockAlpha) {
      const alphas = (data: ArrayLike<number>) => Array.from(data).filter((_v, i) => i % 4 === 3);
      expect(alphas(after.data)).toEqual(alphas(before.data));
    }
  });
}

for (const { tool, center } of [
  { tool: 'dodge', center: [226, 155, 117, 255] },
  { tool: 'burn', center: [179, 86, 34, 255] },
]) {
  test(`${tool} follows the tone curve across a soft stroke without changing pixels outside it`, async ({ app }) => {
    const original = [200, 112, 64, 255];
    await app.evaluate(async tool => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 96, background: '#c87040' });
      await pp.setTool(tool, { size: 60, hardness: 0, strength: 100, range: 'midtones' });
    }, tool);
    await drag(app, [22, 48], [98, 48], 14);
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe(`tool.${tool}`);
    expectColor(await pixel(app, 60, 48), center, 4);
    const centerDelta = center[0] - original[0];
    const edgeDelta = ((await pixel(app, 60, 70))[0] - original[0]) * Math.sign(centerDelta);
    expect(edgeDelta).toBeGreaterThan(5);
    expect(edgeDelta).toBeLessThan(Math.abs(centerDelta));
    expectColor(await pixel(app, 60, 80), original);

    // The selected range has a stronger effect at its own end of a grey scale.
    await app.evaluate(async tool => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 100, background: '#303030' });
      await pp.fillRect(undefined, { x: 50, y: 0, w: 50, h: 100 }, '#d0d0d0');
      await pp.setTool(tool, { size: 24, hardness: 100, strength: 100, range: 'shadows' });
    }, tool);
    await clickAt(app, 25, 25);
    await clickAt(app, 75, 25);
    await app.evaluate(tool => window.__photopane.setTool(tool, { range: 'highlights' }), tool);
    await clickAt(app, 25, 75);
    await clickAt(app, 75, 75);
    await app.evaluate(() => window.__photopane.settle());
    const delta = async (x: number, y: number, gray: number) => {
      const [red, green, blue, alpha] = await pixel(app, x, y);
      expectColor([red, green, blue, alpha], [red, red, red, 255]);
      return tool === 'dodge' ? red - gray : gray - red;
    };
    expect(await delta(25, 25, 48)).toBeGreaterThan(await delta(25, 75, 48) + 5);
    expect(await delta(75, 75, 208)).toBeGreaterThan(await delta(75, 25, 208) + 5);
  });
}
