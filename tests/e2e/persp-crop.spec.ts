import { test, expect, expectColor, pixel, pixels, difference, drag, clickAt, dialog, quartersFile } from './helpers';
import type { Page } from '@playwright/test';

test('Perspective Crop keeps a copy on the revealed side of an offset layer mask', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: null });
    await pp.addLayer({ name: 'Object', fill: '#ed652f' });
    await pp.run('maskReveal');
    pp.app.doc!.editMask = false;
    await pp.setTool('move');
    await pp.run('snap');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  });
  await drag(app, [100, 150], [250, 150]);
  await app.evaluate(() => window.__photopane.select({ rect: [200, 100, 80, 100] }));
  await app.keyboard.down('Alt');
  await drag(app, [240, 150], [100, 150]);
  await app.keyboard.up('Alt');
  await app.keyboard.press('Control+d');
  const checkCopy = async (x: number, y: number) => {
    const sample = await app.evaluate(([x, y]) => {
      const pp = window.__photopane;
      const p = pp.pixels({ x: x - 40, y: y - 50, w: 80, h: 100 });
      let opaque = 0;
      for (let i = 3; i < p.data.length; i += 4) if (p.data[i] === 255) opaque++;
      return { mask: pp.maskValue(x, y), opaque };
    }, [x, y]);
    expect(sample).toEqual({ mask: 255, opaque: 8000 });
    expectColor(await pixel(app, x, y), [237, 101, 47, 255]);
  };
  await app.evaluate(() => window.__photopane.settle());
  await checkCopy(100, 150);
  await app.evaluate(() => window.__photopane.setTool('perspCrop'));
  await app.keyboard.press('Enter');
  await expect.poll(() => size(app)).toEqual([320, 240]);
  await checkCopy(60, 120);
  await app.keyboard.press('Control+z');
  await expect.poll(() => size(app)).toEqual([400, 300]);
  await checkCopy(100, 150);
});

// Perspective Crop: a double click inside the frame applies the crop, as Enter and the Apply button do.

/** A 160 × 120 picture of four quarters with the Perspective Crop tool chosen: its frame is 16 and 12 px in from the edges. */
async function start(page: Page) {
  await page.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(page, 160, 120));
  await page.evaluate(() => window.__photopane.setTool('perspCrop'));
  expect(await corners(page)).toEqual(FRAME);
  // every double click the canvas gets is counted, to tell one that did nothing from one that never came
  await page.evaluate(() => {
    (window as any).__dbl = 0;
    document.addEventListener('dblclick', () => { (window as any).__dbl++; }, true);
  });
}
const FRAME = [{ x: 16, y: 12 }, { x: 144, y: 12 }, { x: 144, y: 108 }, { x: 16, y: 108 }];
const corners = (page: Page) => page.evaluate(() => window.__photopane.perspCropCorners());
const steps = (page: Page) => page.evaluate(() => window.__photopane.history().steps);
const size = (page: Page) => page.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
const doubleClicks = (page: Page) => page.evaluate(() => (window as any).__dbl as number);
const at = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
/** A small red square on a transparent document. Sampling only along the top edge would leave the document empty. */
async function redSquare(page: Page) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 400, background: null });
    await pp.addLayer({ name: 'Art', x: 100, y: 150, width: 200, height: 200, fill: 'rgb(220,40,40)' });
    await pp.setTool('perspCrop');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  });
  expect(await corners(page)).toEqual([{ x: 40, y: 40 }, { x: 360, y: 40 }, { x: 360, y: 360 }, { x: 40, y: 360 }]);
}
async function doubleClick(page: Page, x: number, y: number) {
  const p = await at(page, x, y);
  await page.mouse.dblclick(p.x, p.y);
  await page.evaluate(() => window.__photopane.settle());
}
/**
 * A drag between document points and, at once after it, a click where it ended that the browser counts as the second
 * of a double click (as a quick click after a short drag is).
 */
async function dragThenClick(page: Page, from: [number, number], to: [number, number]) {
  const a = await at(page, ...from), b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.mouse.up();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.evaluate(() => window.__photopane.settle());
}

test.describe('Perspective Crop: double click', () => {
  test('inside the frame it applies the crop, with the same result as the Apply button', async ({ app }) => {
    await start(app);
    await doubleClick(app, 80, 60);
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    expect(await size(app)).toEqual([128, 96]);
    expect(await corners(app), 'the frame goes once the crop is made').toBeNull();
    const byDoubleClick = await pixels(app);

    // the same crop by the button, from the same picture and frame
    await app.keyboard.press('Control+z');
    await expect.poll(() => size(app)).toEqual([160, 120]);
    await app.evaluate(async () => { await window.__photopane.setTool('move'); await window.__photopane.setTool('perspCrop'); });
    expect(await corners(app)).toEqual(FRAME);
    await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => size(app)).toEqual([128, 96]);
    expect(difference(await pixels(app), byDoubleClick).max).toBe(0);
  });

  test('inside a frame whose corners were moved it applies that frame', async ({ app }) => {
    await start(app);
    // (View > Snap has no say here: the corners go where they are dragged)
    await drag(app, [16, 12], [40, 24]);
    await drag(app, [144, 12], [120, 24]);
    // (some time after the drags: a double click of its own)
    await app.waitForTimeout(600);
    await doubleClick(app, 80, 70);
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    const [w, h] = await size(app);
    // the frame's top is 80 wide and its bottom 128: 104 between them; its sides are about 87 long
    expect(Math.abs(w - 104) <= 2 && Math.abs(h - 87) <= 2, `${w} × ${h}`).toBe(true);
  });

  test('on a corner, outside the frame, and with no frame it does nothing', async ({ app }) => {
    await start(app);
    await doubleClick(app, 16, 12);
    await doubleClick(app, 144, 108);
    expect(await doubleClicks(app)).toBe(2);
    // outside the frame, in the picture and beside it
    await doubleClick(app, 6, 60);
    await doubleClick(app, -20, 60);
    expect(await doubleClicks(app)).toBe(4);
    expect(await steps(app)).toEqual(['h.open']);
    expect(await size(app)).toEqual([160, 120]);
    expect(await corners(app)).toEqual(FRAME);

    // Esc takes the frame away: a double click neither puts one nor crops
    await app.keyboard.press('Escape');
    expect(await corners(app)).toBeNull();
    await doubleClick(app, 80, 60);
    expect(await doubleClicks(app)).toBe(5);
    expect(await steps(app)).toEqual(['h.open']);
    expect(await size(app)).toEqual([160, 120]);
    expect(await corners(app)).toBeNull();
  });

  test('once the crop is made, and once the picture was resized or turned with no frame, a click puts none and a double click does not crop', async ({ app }) => {
    await start(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => size(app)).toEqual([128, 96]);
    const nothing = async (was: string[], w: number, h: number) => {
      const p = await at(app, w / 2, h / 2);
      await app.mouse.click(p.x, p.y);
      await app.evaluate(() => window.__photopane.settle());
      expect(await corners(app), 'after a click').toBeNull();
      await app.waitForTimeout(600);   // (not the first half of the double click)
      await doubleClick(app, w / 2, h / 2);
      expect(await corners(app), 'after a double click').toBeNull();
      expect(await steps(app)).toEqual(was);
      expect(await size(app)).toEqual([w, h]);
    };
    await nothing(await steps(app), 128, 96);
    await app.evaluate(() => window.__photopane.run('rotCW'));
    await expect.poll(() => size(app)).toEqual([96, 128]);
    await nothing(await steps(app), 96, 128);
  });

  test('right after a drag (a frame dragged out, moved, a corner moved) the click that follows does not apply it', async ({ app }) => {
    await start(app);
    // a new frame dragged out, and a click inside it at once
    await app.keyboard.press('Escape');
    await dragThenClick(app, [30, 20], [110, 90]);
    expect(await doubleClicks(app), 'the browser took the click for a double click').toBe(1);
    expect(await steps(app)).toEqual(['h.open']);
    let q = (await corners(app))!;
    expect(q.length).toBe(4);
    expect(Math.abs(q[2].x - 110) <= 1 && Math.abs(q[2].y - 90) <= 1, JSON.stringify(q)).toBe(true);

    // the frame moved by its inside, and a click at once
    await app.waitForTimeout(600);
    await dragThenClick(app, [70, 55], [80, 62]);
    expect(await doubleClicks(app)).toBe(2);
    expect(await steps(app)).toEqual(['h.open']);
    q = (await corners(app))!;
    expect(Math.abs(q[2].x - 120) <= 2 && Math.abs(q[2].y - 97) <= 2, JSON.stringify(q)).toBe(true);

    // a corner moved a little, and a click at once (on the corner still)
    await app.waitForTimeout(600);
    await dragThenClick(app, [q[2].x, q[2].y], [q[2].x + 3, q[2].y + 2]);
    expect(await doubleClicks(app)).toBe(3);
    expect(await steps(app)).toEqual(['h.open']);
    expect(await size(app)).toEqual([160, 120]);

    // a double click of its own inside the frame then applies it
    await app.waitForTimeout(600);
    await doubleClick(app, 80, 60);
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    const [w, h] = await size(app);
    expect(w < 160 && h < 120, `${w} × ${h}`).toBe(true);
  });

  test('the hint in the status bar says so', async ({ app }) => {
    await start(app);
    await expect(app.locator('.statusbar')).toContainText('press Enter or double-click inside the frame');
  });
});

test.describe('Perspective Crop: reshaping the frame', () => {
  type Pt = [number, number];
  const frame = async (page: Page) => (await corners(page))!.map(p => [p.x, p.y] as Pt);
  const errors = (page: Page) => page.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text));
  async function quarters(page: Page, w = 400, h = 400) {
    await page.evaluate(b => window.__photopane.openFile(b, 'quarters.png'), await quartersFile(page, w, h));
    await page.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setTool('perspCrop');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
  }
  async function crop(page: Page) {
    const before = await steps(page);
    await page.keyboard.press('Enter');
    await expect.poll(() => steps(page)).toEqual([...before, 'tool.perspCrop']);
    expect(await errors(page)).toEqual([]);
  }
  async function press(page: Page, from: Pt) {
    const a = await at(page, ...from);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
  }
  // Follow a drag up to and past the boundary. The corner can slide along it but never jumps or goes backwards.
  async function steadily(page: Page, i: number, to: Pt) {
    const initial = await frame(page), from = initial[i];
    const a = await at(page, ...from), b = await at(page, ...to);
    const n = 36, dx = (b.x - a.x) / n, dy = (b.y - a.y) / n;
    let last = from;
    for (let j = 1; j <= n; j++) {
      await page.mouse.move(a.x + dx * j, a.y + dy * j);
      const q = await frame(page);
      const x = q[i][0] - last[0], y = q[i][1] - last[1];
      expect(Math.hypot(x, y), 'no jump').toBeLessThanOrEqual(Math.hypot(dx, dy) + 1.5);
      expect(x * dx + y * dy, 'no recoil').toBeGreaterThanOrEqual(-Math.hypot(dx, dy));
      q.forEach((p, k) => {
        if (k !== i) expect(p).toEqual(initial[k]);
        const b = q[(k + 1) % 4], c = q[(k + 2) % 4];
        expect((b[0] - p[0]) * (c[1] - p[1]) - (b[1] - p[1]) * (c[0] - p[0]), 'convex').toBeGreaterThan(0);
      });
      last = q[i];
    }
    return last;
  }

  test('a 40:1 trapezoid reaches both of its narrow corners and straightens the image', async ({ app }) => {
    await quarters(app);
    await drag(app, [40, 40], [196, 40]);
    await drag(app, [360, 40], [204, 40]);
    expect(await frame(app)).toEqual([[196, 40], [204, 40], [360, 360], [40, 360]]);
    await crop(app);
    expect(await size(app)).toEqual([164, 356]);
    // The red and green halves of the top edge and both lower quarters survive the crop.
    expectColor(await pixel(app, 41, 177), [224, 32, 32, 255]);
    expectColor(await pixel(app, 123, 177), [32, 192, 64, 255]);
    expectColor(await pixel(app, 41, 352), [32, 64, 224, 255], 10);
    expectColor(await pixel(app, 123, 352), [224, 208, 32, 255], 10);
    await app.keyboard.press('Control+z');
    await expect.poll(() => size(app)).toEqual([400, 400]);
  });

  test('past the diagonal the corner slides along it, then returns to the pointer and Enter crops', async ({ app }) => {
    await redSquare(app);
    await press(app, [360, 360]);
    const p = await steadily(app, 2, [200, 40]);
    expect(p[0]).toBeCloseTo(280 + Math.SQRT1_2, 5);
    expect(p[1]).toBeCloseTo(120 + Math.SQRT1_2, 5);
    const back = await at(app, 300, 300);
    await app.mouse.move(back.x, back.y);
    expect((await frame(app))[2]).toEqual([300, 300]);
    // The same boundary is reached even in a single pointer event.
    const across = await at(app, 100, 100);
    await app.mouse.move(across.x, across.y);
    await app.mouse.up();
    const stopped = await frame(app);
    for (const coord of stopped[2]) expect(coord).toBeCloseTo(200 + Math.SQRT1_2, 5);
    await app.keyboard.press('ArrowLeft');
    await app.keyboard.press('ArrowDown');
    expect(await frame(app)).toEqual(stopped);
    // At 1600% the handle can move still closer and slide along the diagonal without sticking.
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.app.viewport.setZoom(16);
      await pp.settle();
    });
    await drag(app, stopped[2], [205, 175]);
    const [x, y] = (await frame(app))[2];
    expect(Math.abs(x - 215)).toBeLessThan(0.2);
    expect((x + y - 400) * 16 / Math.SQRT2).toBeCloseTo(1, 5);
    await crop(app);
    const [w, h] = await size(app);
    expectColor(await pixel(app, w >> 1, h >> 1), [220, 40, 40, 255]);
  });

  test('a corner taken almost onto the diagonal of an oblique frame stays close to the pointer', async ({ app }) => {
    const scale = (p: Pt): Pt => [p[0] * 0.4, p[1] * 0.4];
    for (const [tl, tr, br, bl] of [
      [[713, 477], [1696, 75], [1468, 785], [485, 568]],
      [[872, 328], [1219, 191], [1450, 760], [617, 430]],
      [[836, 346], [1262, 173], [1450, 760], [641, 428]],
    ] as Pt[][]) {
      await quarters(app, 800, 460);
      const f = await frame(app);
      for (const [i, value] of [tr, br, bl].entries()) {
        const end = scale(value);
        await drag(app, f[i + 1], end);
        const p = (await frame(app))[i + 1];
        expect(Math.hypot(p[0] - end[0], p[1] - end[1])).toBeLessThan(1.5);
      }
      await press(app, f[0]);
      const target = scale(tl), corner = await steadily(app, 0, target);
      await app.mouse.up();
      expect(Math.hypot(corner[0] - target[0], corner[1] - target[1])).toBeLessThan(3);
      await crop(app);
    }
  });

  test('two corners brought close together can each be grabbed again', async ({ app }) => {
    await quarters(app);
    await app.keyboard.press('Escape');
    await drag(app, [40, 40], [60, 140]);
    const shape = [[40, 40], [60, 40], [60, 140], [40, 140]];
    (await frame(app)).forEach((p, i) => p.forEach((v, j) => expect(Math.abs(v - shape[i][j])).toBeLessThan(0.6)));
    await press(app, [60, 40]);
    await steadily(app, 1, [30, 40]);
    await app.mouse.up();
    const q = await frame(app);
    expect(q[1][0] - q[0][0]).toBeLessThan(10);
    expect(q[1][0] - q[0][0]).toBeGreaterThan(0);
    await drag(app, q[1], [80, 40]);
    const r = await frame(app);
    expect(r[0]).toEqual(q[0]);
    expect(Math.hypot(r[1][0] - 80, r[1][1] - 40)).toBeLessThan(1.5);
  });

  test('a frame dragged out flat as a line leaves no frame', async ({ app }) => {
    await quarters(app);
    await app.keyboard.press('Escape');
    expect(await corners(app)).toBeNull();
    await drag(app, [50, 100], [300, 100]);
    expect(await corners(app)).toBeNull();
    await app.keyboard.press('Enter');
    await app.evaluate(() => window.__photopane.settle());
    expect(await errors(app)).toEqual([]);
    expect((await steps(app)).at(-1)).not.toBe('tool.perspCrop');
  });
});

test.describe('Perspective Crop: a frame of a shape no crop gives', () => {
  /**
   * A transparent 400 × 400 picture, red only below y = 150, shown at 100 %, with the frame's bottom-right corner on
   * its top side: three corners in a line (a triangle), which made the picture a transparent 339 × 240. A drag no
   * longer makes such a frame; the refusal stays for one that comes about otherwise.
   */
  async function flatFrame(page: Page) {
    await redSquare(page);
    // (put there: a corner dragged there stops short of it, while the frame is still convex)
    await page.evaluate(q => { (window.__photopane.app.tool as unknown as { quad: typeof q }).quad = q; window.__photopane.app.update('overlay'); }, TRIANGLE);
    expect(await corners(page)).toEqual(TRIANGLE);
  }
  const TRIANGLE = [{ x: 40, y: 40 }, { x: 360, y: 40 }, { x: 200, y: 40 }, { x: 40, y: 360 }];
  const MESSAGE = 'A frame of this shape cannot be cropped to: move its corners or cancel the crop';
  const errors = (page: Page) => page.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text));
  /** Nothing cropped: the picture as it was, no History step, the frame still there to be changed, and the message. */
  async function refused(page: Page, steps0: string[]) {
    await expect.poll(() => errors(page)).toContain(MESSAGE);
    expect(await steps(page)).toEqual(steps0);
    expect(await size(page)).toEqual([400, 400]);
    expect(await corners(page)).toEqual(TRIANGLE);
    expect(await page.evaluate(() => window.__photopane.pixels().data.some((v, i) => i % 4 === 3 && v > 0)), 'the red square is still there').toBe(true);
    await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  }

  test('a double click, Enter and Apply refuse it with a message and leave the frame; mended, it crops', async ({ app }) => {
    await flatFrame(app);
    const steps0 = await steps(app);
    await doubleClick(app, 70, 100);
    await refused(app, steps0);
    await app.keyboard.press('Enter');
    await refused(app, steps0);
    await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
    await refused(app, steps0);

    // the corner put back: the frame crops as any other
    await drag(app, [200, 40], [360, 360]);
    await app.keyboard.press('Enter');
    await expect.poll(() => steps(app)).toEqual([...steps0, 'tool.perspCrop']);
    expect(await size(app)).toEqual([320, 320]);
    expect(await errors(app)).toEqual([]);
  });
});

test.describe('Perspective Crop asks before it makes type layers pixels (Solo #13018)', () => {
  const kinds = (page: Page) => page.evaluate(() => window.__photopane.layers().filter(l => l.name !== 'Background' && l.kind !== 'group').map(l => l.kind));
  const guides = (page: Page) => page.evaluate(() => window.__photopane.document().guides);
  const asked = (page: Page) => dialog(page, 'PhotoPane');

  test('No, or Esc, leaves everything as it was, the frame too; Yes crops in one step, and Undo brings the type back', async ({ app }) => {
    await start(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setTool('text'); pp.app.doc!.addGuide('v', 50); pp.app.guidesEdited(pp.app.doc!, 'h.newGuide'); });
    await clickAt(app, 60, 50);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Hi');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    await app.evaluate(() => window.__photopane.setTool('perspCrop'));
    const text = await app.evaluate(() => window.__photopane.layers().filter(l => l.kind === 'text').length);
    expect(text).toBe(1);
    await drag(app, [16, 12], [24, 20]);
    const steps0 = await steps(app), frame = await corners(app), before = await pixels(app);
    expect(frame).not.toEqual(FRAME);
    const asItWas = async () => {
      await expect(app.locator('.dlg')).toHaveCount(0);
      await app.evaluate(() => window.__photopane.settle());
      expect([await steps(app), await corners(app), await size(app), await guides(app)]).toEqual([steps0, frame, [160, 120], { h: [], v: [50] }]);
      expect(await kinds(app)).toContain('text');
      expect(difference(await pixels(app), before).max).toBe(0);
    };

    await app.keyboard.press('Enter');
    await expect(asked(app)).toContainText('This text layer needs to be rasterized first');
    await asked(app).locator('.dlg-foot').getByRole('button', { name: 'Cancel', exact: true }).click();
    await asItWas();
    await doubleClick(app, 80, 80);
    await expect(asked(app)).toContainText('This text layer needs to be rasterized first');
    await app.keyboard.press('Escape');
    await asItWas();

    // several of them: named so
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.setActive(pp.app.doc!.layers.find(l => l.kind === 'text')!); await pp.run('layerViaCopy'); await pp.settle(); });
    expect((await kinds(app)).filter(k => k === 'text')).toHaveLength(2);
    const steps1 = await steps(app);
    await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(asked(app)).toContainText('These text layers need to be rasterized first');
    await asked(app).getByRole('button', { name: 'Rasterize', exact: true }).click();
    await expect.poll(() => steps(app)).toEqual([...steps1, 'tool.perspCrop']);
    expect(await kinds(app)).not.toContain('text');
    expect(await corners(app)).toBeNull();
    expect(await size(app)).not.toEqual([160, 120]);
    await app.keyboard.press('Control+z');
    await expect.poll(() => size(app)).toEqual([160, 120]);
    expect((await kinds(app)).filter(k => k === 'text')).toHaveLength(2);
    expect(await guides(app)).toEqual({ h: [], v: [50] });
  });

  test('with no type layer nothing is asked', async ({ app }) => {
    await start(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => steps(app)).toEqual(['h.open', 'tool.perspCrop']);
    await expect(app.locator('.dlg')).toHaveCount(0);
  });
});
