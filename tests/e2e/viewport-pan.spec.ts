import type { Page } from '@playwright/test';
import { test, expect } from './helpers';

/*
 * How far the picture can be moved in the view, by real input: the Hand tool, Space + drag and the mouse wheel.
 * One rule: as soon as the picture does not fit entirely in the view, it goes past any edge until a 64-pixel strip of
 * it is left in sight, whatever Settings → Workspace scrolling says; Workspace scrolling only lets a picture that fits
 * entirely be moved too, by the same rule.
 */

const KEEP = 64;
// the band the rulers take at the top and left of the view (RULER_BAND in src/ui/viewport.ts)
const RULER = 18;

type Side = 'right' | 'left' | 'down' | 'up';
const SIDES: Side[] = ['right', 'left', 'down', 'up'];

/**
 * Opens a plain picture at a zoom (device pixels, 1 = 100 %) with Workspace scrolling and the rulers as given, the Hand
 * chosen.
 */
async function open(page: Page, o: { width: number; height: number; zoom?: number; overscroll?: boolean; rulers?: boolean }) {
  await page.evaluate(async o => {
    const pp = window.__photopane;
    pp.app.settings.overscroll = !!o.overscroll;
    if (!!o.rulers !== !!pp.app.settings.rulers) pp.app.run('rulers');
    await pp.newDocument({ width: o.width, height: o.height, background: '#2050c0' });
    if (o.zoom) pp.app.viewport.setDeviceZoom(o.zoom);
    await pp.setTool('hand');
  }, o);
}

/** Where the picture is in the view: its edges in CSS pixels of the view, and the part of it not under a ruler. */
const view = (page: Page) => page.evaluate(ruler => {
  const app = window.__photopane.app, vp = app.viewport, d = app.doc!;
  const r = app.settings.rulers ? ruler : 0;
  const rect = vp.el.getBoundingClientRect();
  return {
    x: d.panX, y: d.panY, w: d.width * d.zoom, h: d.height * d.zoom,
    area: { x: r, y: r, w: vp.w - r, h: vp.h - r },
    screen: { left: rect.left, top: rect.top, w: vp.w, h: vp.h },
  };
}, RULER);
type View = Awaited<ReturnType<typeof view>>;

/** How much of the picture is in sight (CSS pixels) on the side it was pushed towards. */
function inSight(v: View, side: Side) {
  const a = v.area;
  return side === 'right' ? a.x + a.w - v.x : side === 'left' ? v.x + v.w - a.x : side === 'down' ? a.y + a.h - v.y : v.y + v.h - a.y;
}

const dir = (side: Side) => ({ dx: side === 'right' ? 1 : side === 'left' ? -1 : 0, dy: side === 'down' ? 1 : side === 'up' ? -1 : 0 });

/**
 * Drags the picture towards a side with real mouse input until it moves no more (Space held: the temporary Hand). Each
 * drag goes across most of the view, so that a few reach any edge.
 */
async function dragTo(page: Page, side: Side, space = false) {
  const { dx, dy } = dir(side);
  let last = '';
  for (let i = 0; i < 30; i++) {
    const v = await view(page);
    const now = `${v.x},${v.y}`;
    if (now === last) return;
    last = now;
    const cx = v.screen.left + v.screen.w / 2, cy = v.screen.top + v.screen.h / 2;
    const sx = dx * v.screen.w * 0.8, sy = dy * v.screen.h * 0.8;
    if (space) await page.keyboard.down('Space');
    await page.mouse.move(cx - sx / 2, cy - sy / 2);
    await page.mouse.down();
    await page.mouse.move(cx + sx / 2, cy + sy / 2, { steps: 2 });
    await page.mouse.up();
    if (space) await page.keyboard.up('Space');
  }
}

/** Puts the pointer in the middle of the view (where the wheel is turned). */
async function pointToMiddle(page: Page) {
  const v = await view(page);
  await page.mouse.move(v.screen.left + v.screen.w / 2, v.screen.top + v.screen.h / 2);
}

/**
 * Scrolls the picture towards a side with the mouse wheel (Shift + wheel for sideways), in steps longer than the
 * picture and the view together, so that the first one overshoots any limit and the next shows it moves no further:
 * two wheel events in all (a turn of the wheel waits for the page in WebKit, slowly on Linux).
 */
async function wheelTo(page: Page, side: Side, o: { shift?: boolean } = {}) {
  const { dx, dy } = dir(side);
  await pointToMiddle(page);
  if (o.shift) await page.keyboard.down('Shift');
  let last = '';
  for (let i = 0; i < 6; i++) {
    const v = await view(page);
    const now = `${v.x},${v.y}`;
    if (now === last) break;
    last = now;
    const d = Math.ceil(v.w + v.h + v.area.w + v.area.h);
    // (the wheel scrolls the content: a wheel turned down moves the picture up)
    if (o.shift) await page.mouse.wheel(0, -dx * d);
    else await page.mouse.wheel(-dx * d, -dy * d);
    await page.evaluate(() => window.__photopane.settle());
  }
  if (o.shift) await page.keyboard.up('Shift');
}

const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: ${a} instead of ${b}`).toBeLessThanOrEqual(1);

test.describe('moving the picture in the view', () => {
  for (const overscroll of [false, true]) {
    test(`a picture larger than the view goes past every edge until 64 px of it are left, Workspace scrolling ${overscroll ? 'on' : 'off'}`, async ({ app }) => {
      await open(app, { width: 3000, height: 2000, zoom: 1, overscroll });
      for (const side of SIDES) {
        await dragTo(app, side);
        near(inSight(await view(app), side), KEEP, `the Hand towards the ${side}`);
      }
      for (const side of SIDES) {
        await dragTo(app, side === 'right' ? 'left' : side === 'left' ? 'right' : side === 'down' ? 'up' : 'down');
        await wheelTo(app, side);
        near(inSight(await view(app), side), KEEP, `the wheel towards the ${side}`);
      }
      for (const side of ['right', 'left'] as const) {
        await wheelTo(app, side, { shift: true });
        near(inSight(await view(app), side), KEEP, `Shift + wheel towards the ${side}`);
      }
      // small steps along both axes at once, as a touchpad gives them: from the bottom left corner 3 steps of 12 px away
      // from it, then 4 of 10 px back, the last of which stops at the limit (64 px in sight, not 60: so the poll below
      // is met only once the last step has come and been held)
      await wheelTo(app, 'left');
      await wheelTo(app, 'down');
      await pointToMiddle(app);
      // (how far, at most, the picture is from having `n` px in sight at the left and at the bottom)
      const offBy = async (n: number) => { const v = await view(app); return Math.max(Math.abs(inSight(v, 'left') - n), Math.abs(inSight(v, 'down') - n)); };
      for (let i = 0; i < 3; i++) await app.mouse.wheel(-12, 12);
      await expect.poll(() => offBy(KEEP + 36), 'small steps away from the corner').toBeLessThanOrEqual(1);
      for (let i = 0; i < 4; i++) await app.mouse.wheel(10, -10);
      await expect.poll(() => offBy(KEEP), 'small steps back to the corner').toBeLessThanOrEqual(1);
      // the temporary Hand, at 33 % and 400 %
      for (const zoom of [0.3333, 4]) {
        await app.evaluate(z => window.__photopane.app.viewport.setDeviceZoom(z), zoom);
        for (const side of ['left', 'up'] as const) {
          await dragTo(app, side, true);
          const v = await view(app);
          // (at 33 % the picture, 1000 × 667 px on the screen, may fit entirely: then it stays centred)
          const fits = v.w <= v.area.w && v.h <= v.area.h;
          if (fits && !overscroll) near(side === 'left' ? v.x : v.y, side === 'left' ? v.area.x + (v.area.w - v.w) / 2 : v.area.y + (v.area.h - v.h) / 2, `centred at ${zoom}`);
          else near(inSight(v, side), KEEP, `Space + drag towards the ${side} at ${zoom}`);
        }
      }
    });
  }

  test('a picture that fits stays put with Workspace scrolling off, and moves by the same 64-pixel rule with it on', async ({ app }) => {
    await open(app, { width: 300, height: 200, zoom: 1 });
    const v0 = await view(app);
    near(v0.x, v0.area.x + (v0.area.w - v0.w) / 2, 'centred across');
    near(v0.y, v0.area.y + (v0.area.h - v0.h) / 2, 'centred down');
    for (const side of SIDES) {
      await dragTo(app, side);
      await wheelTo(app, side);
      const v = await view(app);
      expect([v.x, v.y], `towards the ${side}`).toEqual([v0.x, v0.y]);
    }

    await app.evaluate(() => { window.__photopane.app.settings.overscroll = true; });
    for (const side of SIDES) {
      await dragTo(app, side);
      near(inSight(await view(app), side), KEEP, `the Hand towards the ${side}`);
      await wheelTo(app, side === 'right' ? 'left' : side === 'left' ? 'right' : side === 'down' ? 'up' : 'down');
      near(inSight(await view(app), side === 'right' ? 'left' : side === 'left' ? 'right' : side === 'down' ? 'up' : 'down'), KEEP, `the wheel away from the ${side}`);
    }
  });

  for (const overscroll of [false, true]) {
    test(`a picture hidden along one side only goes past every edge by the same rule, Workspace scrolling ${overscroll ? 'on' : 'off'}`, async ({ app }) => {
      // wide and low: wider than the view, far lower
      await open(app, { width: 4000, height: 150, zoom: 1, overscroll });
      for (const side of SIDES) {
        await dragTo(app, side);
        near(inSight(await view(app), side), KEEP, `wide: the Hand towards the ${side}`);
      }
      for (const side of ['up', 'down'] as const) {
        await wheelTo(app, side);
        near(inSight(await view(app), side), KEEP, `wide: the wheel towards the ${side}`);
      }
      // tall and narrow, the other way round
      await open(app, { width: 150, height: 4000, zoom: 1, overscroll });
      for (const side of SIDES) {
        await dragTo(app, side, true);
        near(inSight(await view(app), side), KEEP, `tall: Space + drag towards the ${side}`);
      }
      for (const side of ['right', 'left'] as const) {
        await wheelTo(app, side, { shift: true });
        near(inSight(await view(app), side), KEEP, `tall: Shift + wheel towards the ${side}`);
      }
    });
  }

  test('with the rulers shown, the 64 px are counted in the part of the view they leave free', async ({ app }) => {
    await open(app, { width: 3000, height: 2000, zoom: 1, rulers: true });
    const a = (await view(app)).area;
    expect([a.x, a.y]).toEqual([RULER, RULER]);
    for (const side of SIDES) {
      await dragTo(app, side);
      near(inSight(await view(app), side), KEEP, `towards the ${side}`);
    }
    // pushed left and up, 64 px of the picture are beside the rulers, not under them
    await dragTo(app, 'up');
    const v = await view(app);
    near(v.x + v.w, RULER + KEEP, 'right edge');
    near(v.y + v.h, RULER + KEEP, 'bottom edge');

    // a picture that fits is centred in the free part
    await open(app, { width: 300, height: 200, zoom: 1, rulers: true });
    await dragTo(app, 'right');
    const s = await view(app);
    near(s.x, RULER + (s.area.w - s.w) / 2, 'centred across');
    near(s.y, RULER + (s.area.h - s.h) / 2, 'centred down');
  });

  for (const overscroll of [false, true]) {
    test(`Fit on Screen still centres the whole picture, Workspace scrolling ${overscroll ? 'on' : 'off'}`, async ({ app }) => {
      await open(app, { width: 3000, height: 2000, zoom: 4, overscroll });
      await dragTo(app, 'left');
      await app.keyboard.press('Control+0');
      await app.evaluate(() => window.__photopane.settle());
      const v = await view(app);
      const z = Math.min((v.area.w - 48) / 3000, (v.area.h - 48) / 2000);
      near(v.w, 3000 * z, 'width on the screen');
      near(v.x, v.area.x + (v.area.w - v.w) / 2, 'centred across');
      near(v.y, v.area.y + (v.area.h - v.h) / 2, 'centred down');
    });
  }

  test('zooming with Ctrl + wheel keeps the point under the pointer', async ({ app }) => {
    await open(app, { width: 3000, height: 2000, zoom: 1 });
    const v = await view(app);
    const sx = v.screen.left + v.screen.w * 0.8, sy = v.screen.top + v.screen.h * 0.3;
    const at = () => app.evaluate(([sx, sy]) => {
      const vp = window.__photopane.app.viewport, r = vp.el.getBoundingClientRect();
      return vp.toDoc(sx - r.left, sy - r.top);
    }, [sx, sy] as const);
    const before = await at();
    const zoom = () => app.evaluate(() => window.__photopane.app.doc!.zoom);
    const z0 = await zoom();
    await app.mouse.move(sx, sy);
    await app.keyboard.down('Control');
    await app.mouse.wheel(0, -100);
    await app.keyboard.up('Control');
    await app.evaluate(() => window.__photopane.settle());
    expect(await zoom()).toBeGreaterThan(z0 * 1.05);
    const after = await at();
    expect(Math.abs(after.x - before.x) <= 1 && Math.abs(after.y - before.y) <= 1, `${JSON.stringify(before)} → ${JSON.stringify(after)}`).toBe(true);
  });

  test('a smaller window keeps the picture within the same limits', async ({ app }) => {
    await open(app, { width: 3000, height: 2000, zoom: 1 });
    await dragTo(app, 'right');
    await dragTo(app, 'down');
    await app.setViewportSize({ width: 1100, height: 700 });
    await expect.poll(async () => (await view(app)).screen.w < 1000).toBe(true);
    await app.evaluate(() => window.__photopane.settle());
    const v = await view(app);
    near(inSight(v, 'right'), KEEP, 'right');
    near(inSight(v, 'down'), KEEP, 'down');
  });
});
