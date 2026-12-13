import { test, expect, pixels, layerContent } from './helpers';
import type { Page } from '@playwright/test';

// Follow a handle continuously across the other handles and back, using real mouse and keyboard events.
type Pt = [number, number];
const near = (got: number, want: number, tol: number, what = '') => expect(Math.abs(got - want), `${what} expected about ${want} (±${tol}), got ${got}`).toBeLessThanOrEqual(tol);
const nearPt = (got: Pt, want: Pt, tol: number, what = '') => { near(got[0], want[0], tol, `${what} x`); near(got[1], want[1], tol, `${what} y`); };
const at = (app: Page, [x, y]: Pt) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const errors = (app: Page) => app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text));
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const box = async (app: Page) => (await app.evaluate(() => window.__photopane.transform()!)).quad;

async function press(app: Page, from: Pt) {
  const a = await at(app, from);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
}
async function moveTo(app: Page, to: Pt, steps = 6) {
  const b = await at(app, to);
  await app.mouse.move(b.x, b.y, { steps });
  await settle(app);
}
async function drag(app: Page, from: Pt, to: Pt, keys: string[] = []) {
  for (const k of keys) await app.keyboard.down(k);
  await press(app, from);
  await moveTo(app, to);
  await app.mouse.up();
  for (const k of [...keys].reverse()) await app.keyboard.up(k);
  await settle(app);
}
/**
 * The pointer taken from `from` to `to` (the button already held) `px` screen pixels at a time, the frame read after
 * every step: a steady movement.
 */
async function steadily(app: Page, from: Pt, to: Pt, px = 1) {
  const a = await at(app, from), b = await at(app, to), n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / px);
  const seen: Pt[][] = [];
  for (let i = 1; i <= n; i++) {
    const x = a.x + (b.x - a.x) * i / n, y = a.y + (b.y - a.y) * i / n;
    await app.mouse.move(x, y);
    seen.push(await box(app));
  }
  return seen;
}
/**
 * Along a steady movement, the handle `k` never went back against the pointer's way and never moved further at once
 * than the pointer did (no jump).
 */
function smooth(seen: Pt[][], k: number, from: Pt, to: Pt, what: string) {
  const len = Math.hypot(to[0] - from[0], to[1] - from[1]), u = [(to[0] - from[0]) / len, (to[1] - from[1]) / len];
  const step = len / seen.length;
  for (let i = 1; i < seen.length; i++) {
    const a = seen[i - 1][k], b = seen[i][k], d = [b[0] - a[0], b[1] - a[1]];
    expect(d[0] * u[0] + d[1] * u[1], `${what}: step ${i} backwards`).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.hypot(d[0], d[1]), `${what}: step ${i} a jump`).toBeLessThanOrEqual(step * 1.5 + 0.01);
  }
}

/** Is p inside the polygon, or within `tol` of its outline? */
function within(p: Pt, poly: Pt[], tol: number) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside) return true;
  return poly.some((a, i) => {
    const b = poly[(i + 1) % poly.length], ux = b[0] - a[0], uy = b[1] - a[1], l = ux * ux + uy * uy;
    const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ux + (p[1] - a[1]) * uy) / l)) : 0;
    return Math.hypot(p[0] - a[0] - ux * t, p[1] - a[1] - uy * t) <= tol;
  });
}
/**
 * The pixels the picture shows (the preview while transforming) more than `tol` px beyond the frame's lines: none, so
 * no streaks or smears outside. (At strong perspectives, the soft edge that any resampling has
 * on the near, wide side spreads a few pixels past the line, faintly: `tol` takes that in where it is said.)
 */
async function shownOutside(app: Page, quad: Pt[], tol = 3) {
  const p = await pixels(app), out: Pt[] = [];
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    if (p.data[(y * p.width + x) * 4 + 3] > 8 && !within([x + 0.5, y + 0.5], quad, tol)) {
      out.push([x, y]);
      if (out.length === 10) return out;
    }
  }
  return out;
}

test.describe('Free Transform: dragging handles across the frame', () => {
  const TL: Pt = [150, 120], TR: Pt = [250, 120], BR: Pt = [250, 180], BL: Pt = [150, 180];
  /** A transparent picture (400 × 300) with the layer Shape (100 × 60 at (150, 120)), red and blue, at 100 %; no Snap. */
  async function shapeDoc(app: Page, o: { w?: number; h?: number; layer?: { x: number; y: number; w: number; h: number }; snap?: boolean } = {}) {
    await app.evaluate(async ([W, H, r, snap]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: W, height: H, background: null });
      const l = await pp.addLayer({ name: 'Shape', x: r.x, y: r.y, width: r.w, height: r.h });
      await pp.fillRect(l.id, { x: r.x, y: r.y, w: r.w / 2, h: r.h }, 'rgb(220,40,40)');
      await pp.fillRect(l.id, { x: r.x + r.w / 2, y: r.y, w: r.w / 2, h: r.h }, 'rgb(40,40,220)');
      if (!snap) await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    }, [o.w ?? 400, o.h ?? 300, o.layer ?? { x: 150, y: 120, w: 100, h: 60 }, !!o.snap] as const);
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
  }
  /** Enter applies the box: a History step, no message, the layer's pixels within the box. */
  async function applies(app: Page, what: string, tol = 3) {
    const quad = await box(app), steps = (await history(app)).index;
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app), what).not.toBe('transform');
    await settle(app);
    expect(await errors(app), what).toEqual([]);
    expect(await history(app), what).toMatchObject({ index: steps + 1 });
    const id = await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Shape')!.id);
    expect((await layerContent(app, id)).w, what).toBeGreaterThan(10);
    expect(await shownOutside(app, quad, tol), `${what}: pixels beyond the box once applied`).toEqual([]);
  }

  test('Perspective: a side narrows to a point, reverses and opens again in a single smooth drag', async ({ app }) => {
    await shapeDoc(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await press(app, TL);
    const seen = await steadily(app, TL, [150, 290]);
    smooth(seen, 0, TL, [150, 290], 'squeezed');
    // it follows the pointer, the bottom left corner the opposite way
    expect(seen[19]).toEqual([[150, 140], TR, BR, [150, 160]]);
    expect(seen[28]).toEqual([[150, 149], TR, BR, [150, 151]]);
    expect(seen[29]).toEqual([[150, 150], TR, BR, [150, 150]]);
    expect(seen[30]).toEqual([[150, 151], TR, BR, [150, 149]]);
    const q = seen.at(-1)!;
    expect(q).toEqual([[150, 290], TR, BR, [150, 10]]);
    // the preview shows nothing beyond the box
    expect(await shownOutside(app, q)).toEqual([]);
    // back: it catches up with the pointer at once
    await moveTo(app, [150, 135]);
    expect(await box(app)).toEqual([[150, 135], TR, BR, [150, 165]]);
    await moveTo(app, [150, 260]);
    await app.mouse.up();
    await settle(app);
    const folded = await box(app);
    expect(folded).toEqual([[150, 260], TR, BR, [150, 40]]);
    // the arrow keys move the box whole: it keeps its shape
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Shift+ArrowDown');
    await settle(app);
    (await box(app)).forEach((p, i) => nearPt(p, [folded[i][0] + 1, folded[i][1] + 10], 1e-9, `corner ${i} nudged`));
    await applies(app, 'a crossed box');
  });

  test('Perspective by Ctrl+Alt+Shift: the top side dragged past its middle folds over', async ({ app }) => {
    await shapeDoc(app);
    for (const k of ['Control', 'Alt', 'Shift']) await app.keyboard.down(k);
    await press(app, TL);
    const seen = await steadily(app, TL, [350, 120]);
    await app.mouse.up();
    for (const k of ['Shift', 'Alt', 'Control']) await app.keyboard.up(k);
    await settle(app);
    smooth(seen, 0, TL, [350, 120], 'Ctrl+Alt+Shift');
    const q = await box(app);
    expect(q).toEqual([[350, 120], [50, 120], BR, BL]);
    expect(await shownOutside(app, q)).toEqual([]);
    await applies(app, 'Ctrl+Alt+Shift');
  });

  test('Distort and Ctrl: a corner or a side follows the pointer even past the opposite side', async ({ app }) => {
    test.setTimeout(120000);
    for (const [what, from, to, keys, k] of [
      ['Distort: a corner past the opposite side', BR, [110, 138], 'distort', 2],
      ['Ctrl: a corner onto the one across', TL, BR, ['Control'], 0],
      ['Ctrl: a corner pushed in', BR, [185, 138], ['Control'], 2],
      ['Ctrl: a side past the opposite one', [200, 120], [215, 260], ['Control'], 0],
    ] as [string, Pt, Pt, string[] | 'distort', number][]) {
      await shapeDoc(app);
      if (keys === 'distort') await app.locator('.optionsbar button[data-mode="distort"]').click();
      else for (const key of keys) await app.keyboard.down(key);
      await press(app, from);
      const seen = await steadily(app, from, to, 2);
      await app.mouse.up();
      if (keys !== 'distort') for (const key of keys) await app.keyboard.up(key);
      await settle(app);
      smooth(seen, k, from, to, what);
      const q = await box(app);
      const start = [TL, TR, BR, BL][k];
      nearPt(q[k], [start[0] + to[0] - from[0], start[1] + to[1] - from[1]], 0.01, what);
      if (to === BR) {
        // On its opposite corner the box has no area. It can be pulled open again before applying.
        await drag(app, BR, [195, 138], ['Control']);
        nearPt((await box(app))[0], [195, 138], 0.01);
      }
      expect(await shownOutside(app, await box(app)), what).toEqual([]);
      await applies(app, what);
    }
  });

  // (the owner's three frames, as on the screen, at 0.4 of their size: the top right and bottom left corners where the
  // owner put them, then the top left one dragged onto, or nearly onto, the line between its neighbours, in Distort
  // and with Ctrl. The boxes applied, and the picture came out a grey smear, partly beyond the frame's sides.)
  const OWNER: [string, number[], Pt, Pt, Pt][] = [
    ['a corner nearly on the line between its neighbours', [713, 168, 755, 617], [713, 477], [1696, 75], [485, 568]],
    ['a corner on the line between its neighbours', [641, 100, 809, 660], [872, 328], [1219, 191], [617, 430]],
    ['a corner on the line between its neighbours, second', [641, 100, 809, 660], [836, 346], [1262, 173], [641, 428]],
  ];
  const K = 0.4, scaled = (p: Pt): Pt => [p[0] * K, p[1] * K];
  for (const [what, rect, tl, tr, bl] of OWNER) {
    test(`the owner's frame, ${what}: reached in Distort and with Ctrl without smearing outside the frame`, async ({ app }) => {
      test.setTimeout(120000);
      const [x, y, w, h] = rect.map(v => v * K);
      for (const keys of [[], ['Control']]) {
        await shapeDoc(app, { w: 800, h: 460, layer: { x, y, w, h } });
        if (!keys.length) await app.locator('.optionsbar button[data-mode="distort"]').click();
        await drag(app, [x + w, y], scaled(tr), keys);
        await drag(app, [x, y + h], scaled(bl), keys);
        let q = await box(app);
        nearPt(q[1], scaled(tr), 1, 'the top right corner, where the owner put it');
        nearPt(q[3], scaled(bl), 1, 'the bottom left corner, where the owner put it');
        for (const k of keys) await app.keyboard.down(k);
        await press(app, [x, y]);
        const seen = await steadily(app, [x, y], scaled(tl), 2);
        await app.mouse.up();
        for (const k of keys) await app.keyboard.up(k);
        await settle(app);
        smooth(seen, 0, [x, y], scaled(tl), what);
        q = await box(app);
        nearPt(q[0], scaled(tl), 1.5, what);
        expect(await shownOutside(app, q, 6), what).toEqual([]);
        await applies(app, what, 6);
      }
    });
  }

  test('Distort can snap past a fold, but skips a snap that would put opposite corners together', async ({ app }) => {
    await shapeDoc(app, { snap: true });
    await app.locator('.optionsbar button[data-mode="distort"]').click();
    await app.evaluate(() => {
      const pp = window.__photopane;
      pp.app.doc!.guides.h.push(120, 135);
      pp.app.doc!.guides.v.push(150, 185);
      pp.app.update('view');
    });
    await press(app, BR);
    await moveTo(app, [152, 122]);
    expect((await box(app))[2]).toEqual([152, 122]);
    expect(await app.evaluate(() => window.__photopane.snapLines())).toEqual([]);
    await moveTo(app, [187, 137]);
    expect((await box(app))[2]).toEqual([185, 135]);
    expect((await app.evaluate(() => window.__photopane.snapLines())).some(l => l.y === 135)).toBe(true);
    await app.keyboard.down('Control');
    expect((await box(app))[2]).toEqual([187, 137]);
    await app.keyboard.up('Control');
    expect((await box(app))[2]).toEqual([185, 135]);
    await app.mouse.up();
  });

  test('Ctrl+Shift skews a side along itself, Alt also moves its opposite, even without another pointer event', async ({ app }) => {
    await shapeDoc(app);
    await app.keyboard.down('Control');
    await press(app, [200, 120]);
    await moveTo(app, [222, 103]);
    expect(await box(app)).toEqual([[172, 103], [272, 103], BR, BL]);
    await app.keyboard.down('Shift');
    expect(await box(app)).toEqual([[172, 120], [272, 120], BR, BL]);
    await app.keyboard.down('Alt');
    expect(await box(app)).toEqual([[172, 120], [272, 120], [228, 180], [128, 180]]);
    await app.keyboard.up('Shift');
    expect(await box(app)).toEqual([[172, 103], [272, 103], [228, 197], [128, 197]]);
    await app.mouse.up();
    await app.keyboard.up('Alt');
    await app.keyboard.up('Control');
    await drag(app, [172, 103], [192, 113], ['Control', 'Alt']);
    expect(await box(app)).toEqual([[192, 113], [272, 103], [208, 187], [128, 197]]);
    await applies(app, 'centred distortion');
  });

  test('Perspective keeps the chosen side through the drag and can reopen it after releasing at a point', async ({ app }) => {
    await shapeDoc(app);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await press(app, TL);
    await moveTo(app, [150, 136]);
    await moveTo(app, [205, 150]);
    expect(await box(app)).toEqual([[150, 150], TR, BR, [150, 150]]);
    await moveTo(app, [150, 150]);
    await app.mouse.up();
    await drag(app, [150, 150], BL);
    expect(await box(app)).toEqual([BL, TR, BR, TL]);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    // A slightly off-centre grab of a folded corner keeps its offset when scaling from the visually opposite one.
    await drag(app, [154, 179], [104, 209]);
    expect(await box(app)).toEqual([[100, 210], TR, [250, 210], [100, 120]]);
    await applies(app, 'a scaled fold');
  });

  test('two corners brought close together are each taken where they are', async ({ app }) => {
    await shapeDoc(app);
    await app.locator('.optionsbar button[data-mode="distort"]').click();
    // the bottom left corner dragged to within a few pixels of the top left one
    await press(app, BL);
    await steadily(app, BL, [150, 124]);
    await app.mouse.up();
    await settle(app);
    const q = await box(app);
    expect(q[3][0]).toBe(150);
    expect(q[3][1] - 120).toBeLessThan(8);
    expect(q[3][1] - 120).toBeGreaterThan(0);
    // pressed where it is (within reach of the top left corner too), it is the one that moves
    await drag(app, q[3] as Pt, [150, 170]);
    const r = await box(app);
    expect(r[0]).toEqual(TL);
    nearPt(r[3], [150, 170], 0.6, 'the bottom left corner');
    // Pulled onto the top one, the bottom one is the last one touched and can be picked up there.
    await drag(app, [150, 170], TL);
    expect(await box(app)).toEqual([TL, TR, BR, TL]);
    await drag(app, TL, [150, 80]);
    expect(await box(app)).toEqual([TL, TR, BR, [150, 80]]);
  });
});
