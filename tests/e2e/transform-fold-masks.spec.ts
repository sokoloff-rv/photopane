import { test, expect, expectColor, drag, pixel, QUARTERS } from './helpers';

for (const hide of [false, true]) {
  test(`folding a selection on the mask itself protects the last ${hide ? 'hidden' : 'revealed'} area`, async ({ app }) => {
    await app.evaluate(async hide => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 700, height: 400, background: null });
      await pp.addLayer({ name: 'Photo', fill: '#2180d6' });
      await pp.select({ rect: [200, 20, 100, 60] });
      await pp.run(hide ? 'maskHideSel' : 'maskFromSel');
      await pp.setTool('move');
      await pp.run('snap');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    }, hide);
    await app.keyboard.press('Control+a');
    await app.evaluate(() => window.__photopane.settle());
    const before = await app.evaluate(() => {
      const pp = window.__photopane;
      return { editingMask: pp.document().editMask, step: pp.history().index };
    });
    expect(before.editingMask).toBe(true);
    await app.keyboard.press('Control+t');
    await app.keyboard.down('Control');
    await drag(app, [700, 400], [300, -10]);
    await app.keyboard.up('Control');
    await app.keyboard.press('Enter');
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.transform()?.quad[2])).toEqual([300, -10]);
    expect(await app.evaluate(() => window.__photopane.toasts().some(t => t.error && /mask/i.test(t.text)))).toBe(true);
    // The live preview may be empty. Escape must still bring the original mask back intact.
    await app.keyboard.press('Escape');
    await app.evaluate(() => window.__photopane.settle());
    const after = await app.evaluate(hide => {
      const pp = window.__photopane;
      return { step: pp.history().index, values: pp.maskValues()!.data.filter(v => v !== (hide ? 255 : 0)).length };
    }, hide);
    expect(after).toEqual({ step: before.step, values: 6000 });
  });
}

for (const hide of [false, true]) {
  test(`a fold cannot silently erase the only ${hide ? 'hole in' : 'visible part of'} a mask`, async ({ app }) => {
    await app.evaluate(async hide => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 800, height: 500, background: null });
      await pp.addLayer({ name: 'Photo', x: 50, y: 50, width: 700, height: 400, fill: '#2180d6' });
      await pp.select({ rect: [250, 70, 100, 60] });
      await pp.run(hide ? 'maskHideSel' : 'maskFromSel');
      pp.app.doc!.editMask = false;
      await pp.setTool('move');
      await pp.run('snap');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    }, hide);
    const state = () => app.evaluate(hide => {
      const pp = window.__photopane;
      return {
        count: pp.maskValues()!.data.filter(v => v !== (hide ? 255 : 0)).length,
        value: pp.maskValue(300, 100), step: pp.history().index,
      };
    }, hide);
    const initial = await state();
    expect(initial.count).toBe(6000);
    await app.keyboard.press('Control+t');
    await app.keyboard.down('Control');
    await drag(app, [750, 450], [350, 40]);
    await app.keyboard.up('Control');
    await app.keyboard.press('Enter');
    await app.evaluate(() => window.__photopane.settle());
    expect(await state()).toEqual(initial);
    expect(await app.evaluate(() => window.__photopane.transform()?.quad[2])).toEqual([350, 40]);
    expect(await app.evaluate(() => window.__photopane.toasts().some(t => t.error && /mask/i.test(t.text)))).toBe(true);
    // The same transform can still be adjusted and applied in a single History step.
    await app.keyboard.down('Control');
    await drag(app, [350, 40], [710, 420]);
    await app.keyboard.up('Control');
    await app.keyboard.press('Enter');
    await app.evaluate(() => window.__photopane.settle());
    const fixed = await state();
    expect(fixed.step).toBe(initial.step + 1);
    expect(fixed.count).toBeGreaterThan(0);
    await app.keyboard.press('Control+z');
    await app.evaluate(() => window.__photopane.settle());
    expect(await state()).toEqual(initial);
  });
}

for (const mask of [true, false]) {
  test(`a continuous ${mask ? 'mask' : 'selection'} across both edges stays connected under strong perspective`, async ({ app }) => {
    await app.evaluate(async mask => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 500, height: 500, background: null });
      await pp.addLayer({ name: 'Strip', x: 50, y: 150, width: 400, height: 200, fill: '#e02020' });
      await pp.select({ rect: [310, 0, 60, 500] });
      if (mask) { await pp.run('maskFromSel'); pp.app.doc!.editMask = false; }
      await pp.setTool(mask ? 'move' : 'marquee');
      await pp.run('snap');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    }, mask);
    if (!mask) {
      await app.keyboard.down('Shift');
      await drag(app, [50, 225], [450, 275]);
      await app.keyboard.up('Shift');
    }
    await app.keyboard.press('Control+t');
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await drag(app, [50, 150], [50, 248]);
    await app.keyboard.press('Enter');
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    const parts = await app.evaluate(mask => {
      const pp = window.__photopane, s = pp.app.doc!.selection;
      const alpha = mask ? pp.maskValues()!.data : s!.mask.getContext('2d')!.getImageData(0, 0, 500, 500).data.filter((_, i) => i % 4 === 3);
      const parts: { top: number; bottom: number }[] = [];
      for (let i = 0; i < alpha.length; i++) {
        if (alpha[i] < 128) continue;
        const queue = [i], top = Math.floor(i / 500);
        let bottom = top;
        alpha[i] = 0;
        for (const p of queue) {
          bottom = Math.max(bottom, Math.floor(p / 500));
          for (const n of [p - 500, p + 500, p - 1, p + 1]) if (alpha[n] >= 128) {
            alpha[n] = 0;
            queue.push(n);
          }
        }
        parts.push({ top, bottom });
      }
      return parts;
    }, mask);
    expect(parts).toHaveLength(1);
    // Both ends of the vertical strip, well outside the pixels being transformed, have survived.
    expect(parts[0].top).toBeLessThan(220);
    expect(parts[0].bottom).toBeGreaterThan(280);
  });
}

// The two strips share one perspective. The first strip's mask is narrower than their
// combined box, but taller. Its interior and its margins must meet at the transformed edge.
for (const hide of [true, false]) {
  test(`strong perspective keeps a partial mask made by ${hide ? 'Hide' : 'Reveal'} Selection`, async ({ app }) => {
    const layer = await app.evaluate(async hide => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 400, background: null });
      await pp.addLayer({ name: 'Right strip', x: 400, y: 100, width: 400, height: 200, fill: '#20c040' });
      const l = await pp.addLayer({ name: 'Left strip', x: 0, y: 100, width: 400, height: 200, fill: '#e02020' });
      await pp.select({ rect: [200, 140, 190, 120] });
      await pp.run(hide ? 'maskHideSel' : 'maskFromSel');
      pp.app.doc!.editMask = false;
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
      return l.id;
    }, hide);
    const mask = (x: number) => app.evaluate(([layer, x]) => window.__photopane.maskValue(x, 200, { layer }), [layer, x] as const);
    expect(await mask(322)).toBe(hide ? 0 : 255);
    const row = (name: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: name });
    await row('Left strip').click();
    await row('Right strip').click({ modifiers: ['ControlOrMeta'] });
    await app.keyboard.press('Control+t');
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await drag(app, [0, 100], [0, 198]);
    expect(await app.evaluate(() => window.__photopane.transform()!.quad)).toEqual([[0, 198], [800, 100], [800, 300], [0, 202]]);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    await app.evaluate(() => window.__photopane.settle());
    // At (50, 200) the result samples the red strip near (322, 206), inside the selection.
    expect(await mask(50)).toBe(hide ? 0 : 255);
    expectColor(await pixel(app, 50, 200), hide ? [0, 0, 0, 0] : QUARTERS.red, 3);
    expectColor(await pixel(app, 100, 200), QUARTERS.green, 3);
  });
}

/** Where a point of a box (u, v: 0…1 across and down it) is taken when its corners go to those of a quad. */
function within(q: [number, number][], u: number, v: number): [number, number] {
  const [a, b, c, d] = q, sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1];
  const x1 = b[0] - c[0], y1 = b[1] - c[1], x2 = d[0] - c[0], y2 = d[1] - c[1], det = x1 * y2 - y1 * x2;
  const g = (sx * y2 - sy * x2) / det, h = (x1 * sy - y1 * sx) / det, w = g * u + h * v + 1;
  const at = (i: 0 | 1) => ((b[i] - a[i] + g * b[i]) * u + (d[i] - a[i] + h * d[i]) * v + a[i]) / w;
  return [at(0), at(1)];
}

for (const mode of ['distort', 'rotate'] as const) {
  test(`convex ${mode} leaves no faint seam along a partial white mask's stored border`, async ({ app }) => {
    const layer = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 240, height: 240, background: null });
      const added = await pp.addLayer({ name: 'Photo', x: 0, y: 0, width: 240, height: 240, fill: '#e02020' });
      await pp.run('maskReveal');
      const l = pp.app.doc!.find(added.id)!;
      // A small white mask whose stored canvas ends inside the layer, with a hole near one of its corners.
      const small = document.createElement('canvas');
      small.width = small.height = 80;
      const g = small.getContext('2d')!;
      g.fillStyle = '#fff'; g.fillRect(0, 0, 80, 80);
      g.clearRect(56, 12, 12, 12);
      l.mask!.replace(small, 80, 80);
      l.touch();
      pp.app.doc!.editMask = false;
      pp.app.viewport.setZoom(1);
      await pp.settle();
      return added.id;
    });
    await app.keyboard.press('Control+t');
    if (mode === 'distort') {
      await app.locator('.optionsbar button[data-mode="distort"]').click();
      await drag(app, [240, 0], [170, 60]);
    } else {
      await drag(app, [270, 120], [250, 200]);
    }
    // (where the middle of the hole, at 142, 98 of the 240 × 240 box, is taken)
    const to = within((await app.evaluate(() => window.__photopane.transform()!)).quad, 142 / 240, 98 / 240);
    expect(Math.hypot(to[0] - 142, to[1] - 98), 'the hole goes away from where it was').toBeGreaterThan(10);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    const result = await app.evaluate(async ({ id, to }) => {
      const pp = window.__photopane;
      await pp.settle();
      const l = pp.app.doc!.find(id)!;
      // The hole is taken along (its middle was at 142, 98), and everywhere else, the transformed stored border
      // included and the place the hole was in, the mask is white.
      let around = 255, hole = 255;
      const values = pp.maskValues({ x: 40, y: 40, w: 160, h: 160, layer: id })!.data;
      for (let y = 40; y < 200; y++) for (let x = 40; x < 200; x++) {
        const v = values[(y - 40) * 160 + x - 40], off = Math.hypot(x + 0.5 - to[0], y + 0.5 - to[1]);
        if (off < 2) hole = Math.min(hole, 255 - v); else if (off > 12) around = Math.min(around, v);
      }
      return { around, hole, fill: l.mask!.fill };
    }, { id: layer, to });
    expect(result).toEqual({ around: 255, hole: 255, fill: 255 });
  });
}
