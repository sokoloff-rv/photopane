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
    // the picture's last pixels painted white: the brush's update has to draw them
    const l = d.active!, g = l.content.ctx;
    const corner = (color: string) => {
      g.fillStyle = color; g.fillRect(193, 253, 10, 10);
      l.content.markDirty({ x: 193, y: 253, w: 10, h: 10 }); l.touch();
      d.invalidateRect({ x: 193, y: 253, w: 10, h: 10 });
      v.renderPaint({ x: 193, y: 253, w: 10, h: 10 });
      return last();
    };
    const white = corner('#ffffff'), paint = corner('#080808');
    d.holdPreview = () => true;
    d.invalidate();
    v.render();
    d.holdPreview = null;
    return { full, white, paint, preview: last(), live: v.previewing };
  });
  expect(samples.live).toBe(true);
  for (const v of samples.white) expect(v, 'painted white').toBeGreaterThanOrEqual(251);
  for (const sample of [samples.full, samples.paint, samples.preview]) {
    expect(sample[0]).toBeLessThanOrEqual(12);
    expect(sample[3]).toBe(255);
  }
});

test('the window on a screen of another scale, its size the same: the canvas has that screen\'s own pixels at once, and again on the way back', async ({ app }) => {
  // (no browser here changes the scale of its screen as it runs: the page is told so. As in Safari, the canvas's size in
  // the screen's own pixels is not known to it)
  await app.addInitScript(() => {
    const real = window.matchMedia.bind(window), asked: EventTarget[] = [];
    delete (ResizeObserverEntry.prototype as { devicePixelContentBoxSize?: unknown }).devicePixelContentBoxSize;
    window.matchMedia = q => {
      if (!q.startsWith('(-webkit-device-pixel-ratio:')) return real(q);
      const m = new EventTarget();
      asked.push(m);
      return m as MediaQueryList;
    };
    (window as unknown as { scale: (k: number) => void }).scale = k => {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: k });
      for (const m of asked.splice(0)) m.dispatchEvent(new Event('change'));
    };
  });
  await app.goto('/');
  await app.waitForFunction(() => !!window.__photopane);
  await app.evaluate(() => window.__photopane.newDocument({ width: 300, height: 200, background: '#080808' }));
  for (const k of [1, 2, 1, 2]) {
    const got = await app.evaluate(k => {
      (window as unknown as { scale: (k: number) => void }).scale(k);
      const v = window.__photopane.app.viewport;
      return [v.main.width - Math.round(v.w * k), v.main.height - Math.round(v.h * k), v.overlay.width - Math.round(v.w * k)];
    }, k);
    expect(got, `at ${k * 100} %`).toEqual([0, 0, 0]);
  }
});

test.describe('the browser\'s own zoom at 90 %', () => {
  test.use({ deviceScaleFactor: 0.9 });
  test('at 200 % the picture\'s pixels are square: drawn whole, where a brush changed it, and in the preview', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 60, height: 40, background: '#000000' }));
    await app.locator('.zoom-input').fill('200');
    await app.locator('.zoom-input').press('Enter');
    const soft = await app.evaluate(async () => {
      const pp = window.__photopane, v = pp.app.viewport, d = pp.app.doc!, l = d.active!;
      // every second column white
      const stripes = () => { l.content.ctx.fillStyle = '#ffffff'; for (let x = 0; x < 60; x += 2) l.content.ctx.fillRect(x, 0, 1, 40); };
      stripes();
      l.content.markDirty(); l.touch(); d.invalidate();
      await pp.settle();
      /** How many screen pixels of the picture are neither black nor white. */
      const greys = () => {
        const p = v.main.getContext('2d')!.getImageData(Math.round(d.panX * v.dpr), Math.round(d.panY * v.dpr), 120, 80).data;
        let n = 0;
        for (let i = 0; i < p.length; i += 4) if (p[i] > 8 && p[i] < 247) n++;
        return n;
      };
      d.displayComposite();
      v.render();
      const whole = greys(), zoom = v.deviceZoom();
      v.renderPaint({ x: 10, y: 10, w: 30, h: 20 });
      const painted = greys();
      d.holdPreview = () => true;
      d.invalidate();
      v.render();
      d.holdPreview = null;
      return { zoom: Math.round(zoom * 1000) / 1000, whole, painted, preview: greys(), live: v.previewing };
    });
    expect(soft).toEqual({ zoom: 2, whole: 0, painted: 0, preview: 0, live: true });
  });
});
