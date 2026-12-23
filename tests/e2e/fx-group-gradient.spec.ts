import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// A gradient in a group's style (Gradient Overlay, a stroke filled with a gradient) goes over the bounds of all the
// group holds. While something is dragged the picture is drawn only where it is in view (Doc.previewComposite), and the
// gradient there is the one of the whole group too, not of the part of it in view.

/**
 * An 800 × 600 picture with a group: a red square at the left (Left, 60, 200, 100 × 100) and a blue one far at the right
 * (Right, 620, 260, 120 × 100), and the group's style: a gradient over it from left to right, black to white.
 */
const picture = (app: Page) => app.evaluate(async () => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 800, height: 600 });
  await pp.addLayer({ name: 'Left', x: 60, y: 200, width: 100, height: 100, fill: 'rgb(220,40,40)' });
  await pp.run('groupLayers');
  await pp.setLayer(undefined, { name: 'Both', effects: { gradientOverlay: [{ enabled: true, angle: 0 }] } });
  await pp.addLayer({ name: 'Right', x: 620, y: 260, width: 120, height: 100, fill: 'rgb(40,40,220)' });
  const d = pp.app.doc!, g = d.layers.find(l => l.name === 'Both')!, r = d.layers.find(l => l.name === 'Right')!;
  if (r.parent !== g) d.move(r, g, g.children.length);
  await pp.settle();
});

test('the preview of a part of the picture has the gradient of the whole group, whatever it holds', async ({ app }) => {
  await picture(app);
  const off = await app.evaluate(() => {
    const pp = window.__photopane, d = pp.app.doc!, by = (n: string) => d.layers.find(l => l.name === n)!;
    const left = by('Left'), right = by('Right'), both = by('Both');
    /** The most levels between the picture and a preview of the part x, y, w, h of it, at scale k. */
    const compare = (x: number, y: number, w: number, h: number, k: number) => {
      for (const l of d.layers) l.touch();
      d.invalidate();
      const live = d.previewComposite({ w: w * k, h: h * k, sx: k, sy: k, ox: -x * k, oy: -y * k });
      const small = document.createElement('canvas');
      small.width = w * k; small.height = h * k;
      const g = small.getContext('2d')!;
      g.drawImage(d.composite(), x, y, w, h, 0, 0, w * k, h * k);
      const a = g.getImageData(0, 0, w * k, h * k).data, b = live.getContext('2d')!.getImageData(0, 0, w * k, h * k).data;
      let max = 0;
      // (inside the left square: a scaled edge is not the same in both)
      for (let j = Math.ceil((210 - y) * k); j < (290 - y) * k; j++) for (let i = Math.max(0, Math.ceil((70 - x) * k)); i < Math.min(w, 150 - x) * k; i++) for (let c = 0; c < 4; c++) {
        const n = 4 * (j * Math.round(w * k) + i) + c;
        max = Math.max(max, Math.abs(a[n] - b[n]));
      }
      return max;
    };
    const all: Record<string, number[]> = {};
    const see = (what: string) => { all[what] = [compare(40, 180, 200, 160, 1), compare(100, 180, 200, 160, 1), compare(40, 180, 400, 160, 0.5)]; };
    see('two squares');
    right.content.x -= 200;
    see('one of them moved');
    right.content.x += 200;
    Object.assign(right.effects.stroke[0], { enabled: true, size: 30, position: 'outside', fill: 'color' });
    see('one of them with a stroke around it');
    right.effects.stroke[0].enabled = false;
    both.addMask(800, 600, 255);
    both.mask!.ctx.clearRect(660, 0, 140, 600);
    see('a mask over a part of it');
    both.mask = null;
    right.clipped = true;
    see('one of them clipped to the other, and hidden so');
    right.clipped = false;
    right.visible = false;
    see('one of them hidden');
    right.visible = true;
    both.effects.gradientOverlay[0].enabled = false;
    Object.assign(both.effects.stroke[0], { enabled: true, size: 100, position: 'inside', fill: 'gradient', angle: 0 });
    see('a stroke filled with a gradient');
    return all;
  });
  for (const [what, levels] of Object.entries(off)) for (const n of levels) expect.soft(n, `${what}: ${levels}`).toBeLessThanOrEqual(3);
});

test('zoomed in, a layer of the group dragged: the gradient is the same before, with the button held and after', async ({ app }) => {
  await picture(app);
  await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc!, v = pp.app.viewport;
    await pp.setTool('move', { autoSelect: false });
    await pp.setActiveLayer(d.layers.find(l => l.name === 'Left')!.id);
    v.setDeviceZoom(4);
    v.centerOn({ x: 110, y: 250 });
    await pp.settle();
  });
  /** The colours on the screen at three places of the left square, at its left, in the middle and at its right. */
  const colours = () => app.evaluate(() => {
    const pp = window.__photopane, v = pp.app.viewport, g = v.main.getContext('2d')!;
    return { live: v.previewing, at: [80, 110, 140].map(x => { const p = v.toScreen(x, 250); return g.getImageData(Math.round((x - 110) * 4 + v.main.width / 2), Math.round(p.y * v.dpr), 1, 1).data[0]; }) };
  });
  const rest = async () => { await expect.poll(async () => (await colours()).live).toBe(false); return (await colours()).at; };
  const before = await rest();
  // (the square is a small part of the gradient, at its dark end)
  expect(before[2]).toBeLessThan(60);

  let held: Awaited<ReturnType<typeof colours>> | null = null;
  const [a, b] = await app.evaluate(() => {
    const r = window.__photopane.app.viewport.overlay.getBoundingClientRect(), v = window.__photopane.app.viewport;
    return [[110, 250], [110, 262]].map(([x, y]) => { const p = v.toScreen(x, y); return { x: r.left + p.x, y: r.top + p.y }; });
  });
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 5 });
  await expect.poll(async () => (held = await colours()).live).toBe(true);
  await app.mouse.up();
  const after = await rest();
  for (const [what, got] of [['held', held!.at], ['after', after]] as const) got.forEach((c, i) => expect.soft(Math.abs(c - before[i]), `${what}: ${got}, before: ${before}`).toBeLessThanOrEqual(3));
});
