import { test, expect } from './helpers';

// On a dark, opaque picture the light transparency grid showed through along the right and bottom
// edges. Check both the last picture pixel and the first pixel of the shadow, whichever way the size rounds.
for (const [width, height, zooms] of [
  [802, 1202, [20, 25, 50]],
  [203, 263, [100, 125, 150, 175, 250]],
] as const) {
  test(`no bright rim at fractional zooms on a dark picture (${width} × ${height})`, async ({ app }) => {
    await app.evaluate(([width, height]) => window.__photopane.newDocument({ width, height, background: '#080808' }), [width, height]);
    const zoom = app.locator('.zoom-input');
    for (const percent of zooms) {
      await zoom.fill(String(percent));
      await zoom.press('Enter');
      const edges = await app.evaluate(async () => {
        const pp = window.__photopane, v = pp.app.viewport, d = pp.app.doc!;
        await pp.settle();
        const z = v.deviceZoom(), x = Math.round(d.panX * v.dpr), y = Math.round(d.panY * v.dpr);
        const w = Math.round(d.width * z), h = Math.round(d.height * z);
        const p = v.main.getContext('2d')!.getImageData(x - 1, y - 1, w + 2, h + 2).data;
        let inside = 0, outside = 0;
        for (let j = 0; j <= h + 1; j++) for (let i = 0; i <= w + 1; i++) {
          const k = 4 * (j * (w + 2) + i);
          const edge = Math.min(i, j, w + 1 - i, h + 1 - j);
          if (edge === 0) outside = Math.max(outside, p[k] * p[k + 3] / 255);
          if (edge === 1) inside = Math.max(inside, Math.abs(p[k] - 8), 255 - p[k + 3]);
        }
        return { z, inside, outside };
      });
      expect(edges.z).toBeCloseTo(percent / 100);
      expect.soft(edges.inside, `picture edge at ${percent}%`).toBeLessThanOrEqual(8);
      expect.soft(edges.outside, `shadow at ${percent}%`).toBeLessThanOrEqual(2);
    }
  });
}

test('a brush update and a live preview cover the same last pixel as the full picture', async ({ app }) => {
  const samples = await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 203, height: 263, background: '#080808' });
    const v = pp.app.viewport, d = pp.app.doc!;
    v.setDeviceZoom(1.5);
    await pp.settle();
    const x = Math.round(d.panX * v.dpr) + 304, y = Math.round(d.panY * v.dpr) + 394;
    const last = () => [...v.main.getContext('2d')!.getImageData(x, y, 1, 1).data];
    d.displayComposite();
    v.render();
    const full = last();
    v.renderPaint({ x: 193, y: 253, w: 10, h: 10 });
    const paint = last();
    d.holdPreview = () => true;
    d.invalidate();
    v.render();
    d.holdPreview = null;
    return { full, paint, preview: last(), live: v.previewing };
  });
  expect(samples.live).toBe(true);
  for (const sample of [samples.full, samples.paint, samples.preview]) {
    expect(sample[0]).toBeLessThanOrEqual(12);
    expect(sample[3]).toBe(255);
  }
});
