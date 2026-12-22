import { test, expect, startInDesktopApp } from './helpers';
import type { Locator, Page } from '@playwright/test';
import { cursorCss, eyedropper } from '../../src/ui/cursors';
import { arrowBadgeCursor } from '../../src/ui/icons';

/**
 * The pointers in the desktop app on a scaled screen (ui/cursors.ts): the web views of the macOS and Linux apps may
 * draw them blurred there. What the page asks for is checked; the picture itself is the system's, on a real screen.
 */

const canvas = (page: Page) => page.locator('.vp-overlay').first();
const cursor = (at: Locator) => at.evaluate(el => getComputedStyle(el).cursor);
const start = (page: Page, tool: string) => page.evaluate(async tool => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 900, height: 480, background: '#2468ac' });
  await pp.setTool(tool);
  await pp.settle();
}, tool);
const over = async (page: Page) => { const b = (await canvas(page).boundingBox())!; await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); };

/** The pictures of a pointer that has one for each kind of screen, its hotspot and keyword. */
const TWO = /image-set\(url\("(data:image\/svg[^"]+)"\) 1(?:x|dppx), url\("(data:image\/png[^"]+)"\) 2(?:x|dppx)\) (\d+ \d+, [a-z-]+)$/;

test('macOS: every pointer has a picture of twice the size, drawn sharp, for a Retina screen', async ({ app }) => {
  await startInDesktopApp(app, 'macOS');
  await start(app, 'move');
  await over(app);
  const pointers: [string, Locator, string][] = [
    ['the interface\'s arrow', app.locator('body'), cursorCss('default')],
    ['Move\'s badge', canvas(app), arrowBadgeCursor('move')],
  ];
  for (const [what, at, plain] of pointers) {
    await expect.poll(() => cursor(at), what).toMatch(TWO);
    const [, svg, png, rest] = TWO.exec(await cursor(at))!;
    // the picture for an ordinary screen, the hotspot and the keyword are those of the web version
    expect(`url("${svg}") ${rest}`, what).toBe(plain);
    const r = await app.evaluate(async ([svg, png]) => {
      const load = async (src: string) => { const i = new Image(); i.src = src; await i.decode(); return i; };
      const small = await load(svg), large = await load(png);
      const w = large.naturalWidth, h = large.naturalHeight;
      const pixels = (draw: (g: CanvasRenderingContext2D) => void) => {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d')!; draw(g);
        return g.getImageData(0, 0, w, h).data;
      };
      // the same drawing made at that size, and the small picture enlarged to it, as the system does it
      const markup = decodeURIComponent(svg.slice(svg.indexOf(',') + 1)).replace(/ width="\d+" height="\d+"/, ` width="${w}" height="${h}"`);
      const sharp = await load('data:image/svg+xml,' + encodeURIComponent(markup));
      const c1 = document.createElement('canvas'); c1.width = small.naturalWidth; c1.height = small.naturalHeight;
      c1.getContext('2d')!.drawImage(small, 0, 0);
      const it = pixels(g => g.drawImage(large, 0, 0)), other = [pixels(g => g.drawImage(sharp, 0, 0)), pixels(g => g.drawImage(c1, 0, 0, w, h))];
      const off = other.map(o => { let n = 0; for (let i = 0; i < it.length; i++) n += Math.abs(it[i] - o[i]); return n / it.length; });
      return { size: [w, h], small: [small.naturalWidth, small.naturalHeight], fromSharp: off[0], fromEnlarged: off[1] };
    }, [svg, png]);
    expect(r.size, what).toEqual(r.small.map(n => n * 2));
    expect(r.fromSharp, what).toBeLessThan(1);
    expect(r.fromEnlarged, what).toBeGreaterThan(4);
  }
  // the brush still hides the pointer
  await app.evaluate(() => window.__photopane.setTool('brush'));
  await over(app);
  await expect(canvas(app)).toHaveCSS('cursor', 'none');
});

test('macOS: the picker\'s eyedropper over a picture under Fill is sharp too', async ({ app }) => {
  await startInDesktopApp(app, 'macOS');
  await start(app, 'marquee');
  await app.evaluate(async () => { await window.__photopane.select({ rect: [100, 200, 40, 40] }); await window.__photopane.run('fillDialog'); });
  await app.locator('.dlg .opt-swatch').click();
  const p = await app.evaluate(() => window.__photopane.toScreen(40, 230));
  await expect.poll(() => app.evaluate(p => getComputedStyle(document.elementFromPoint(p.x, p.y)!).cursor, p)).toMatch(TWO);
});

test.describe('Linux, a screen scaled to 200%', () => {
  test.use({ deviceScaleFactor: 2 });

  test('a WebKitGTK that enlarges the pointers\' pictures gets the system\'s own pointers, but for the rotation arrow', async ({ app }) => {
    await startInDesktopApp(app, 'Linux', '2.52.6');
    await start(app, 'move');
    await over(app);
    await expect(app.locator('body')).toHaveCSS('cursor', 'default');
    await expect(canvas(app)).toHaveCSS('cursor', 'default');
    await app.evaluate(() => window.__photopane.setTool('marquee'));
    await expect(canvas(app)).toHaveCSS('cursor', 'crosshair');
    await app.evaluate(() => window.__photopane.setTool('hand'));
    await expect(canvas(app)).toHaveCSS('cursor', 'grab');
    await app.evaluate(() => window.__photopane.setTool('eyedropper'));
    await expect(canvas(app)).toHaveCSS('cursor', 'crosshair');
    await app.evaluate(async () => { await window.__photopane.setTool('move'); await window.__photopane.addLayer({ x: 300, y: 180, width: 240, height: 120, fill: '#fff' }); });
    await app.keyboard.press('Control+t');
    const p = await app.evaluate(() => window.__photopane.toScreen(200, 240));
    await app.mouse.move(p.x, p.y);
    await expect(canvas(app)).toHaveCSS('cursor', cursorCss('rotate'));
  });

  test('a WebKitGTK that draws them sharp keeps PhotoPane\'s pointers', async ({ app }) => {
    await startInDesktopApp(app, 'Linux', '2.54.3');
    await start(app, 'move');
    await over(app);
    await expect(app.locator('body')).toHaveCSS('cursor', cursorCss('default'));
    await expect(canvas(app)).toHaveCSS('cursor', arrowBadgeCursor('move'));
    await app.evaluate(() => window.__photopane.setTool('eyedropper'));
    await expect(canvas(app)).toHaveCSS('cursor', eyedropper);
  });
});

test.describe('Linux, a screen at 100%', () => {
  test.use({ deviceScaleFactor: 1 });

  test('keeps PhotoPane\'s pointers with any WebKitGTK', async ({ app }) => {
    await startInDesktopApp(app, 'Linux', '2.52.6');
    await start(app, 'move');
    await over(app);
    await expect(app.locator('body')).toHaveCSS('cursor', cursorCss('default'));
    await expect(canvas(app)).toHaveCSS('cursor', arrowBadgeCursor('move'));
  });
});

test.describe('on a scaled screen', () => {
  test.use({ deviceScaleFactor: 2 });

  test('the Windows app and the web version keep the pointers as they are', async ({ app }) => {
    for (const desktop of [false, true]) {
      if (desktop) await startInDesktopApp(app, 'Windows');
      await start(app, 'move');
      await over(app);
      await expect(app.locator('body')).toHaveCSS('cursor', cursorCss('default'));
      await expect(canvas(app)).toHaveCSS('cursor', arrowBadgeCursor('move'));
    }
  });
});
