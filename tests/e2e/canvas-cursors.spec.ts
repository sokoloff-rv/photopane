import { test, expect, clickAt } from './helpers';
import type { Locator, Page } from '@playwright/test';
import { cursorCss, eyedropper as eye } from '../../src/ui/cursors';

const canvas = (page: Page) => page.locator('.vp-overlay').first();
const cursor = (page: Page) => canvas(page).evaluate(el => getComputedStyle(el).cursor);
const move = cursorCss('move');
const hex = (page: Page) => page.locator('.cp input').last();

async function point(page: Page, x: number, y: number) {
  const p = await page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y]);
  await page.mouse.move(p.x, p.y);
  return p;
}

// The patch at the left is clear of both the picker and the Layer Style window.
async function picture(page: Page, tool = 'move') {
  await page.evaluate(async id => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 900, height: 480, background: '#2468ac' });
    await pp.fillRect(undefined, { x: 0, y: 200, w: 100, h: 60 }, '#28b040');
    await pp.setTool(id);
    pp.app.viewport.setZoom(1);
    await pp.settle();
  }, tool);
}

test('the selection move cursor has four arrowheads and a contrasting outline at both display scales', async ({ app }) => {
  await picture(app, 'marquee');
  await app.evaluate(() => window.__photopane.select({ rect: [30, 40, 120, 100] }));
  await point(app, 70, 80);
  const shapes = await canvas(app).evaluate(async el => {
    const image = new Image();
    image.src = /url\("([^"]+)"\)/.exec(getComputedStyle(el).cursor)![1];
    await image.decode();
    return [1, 2].flatMap(k => {
      const c = document.createElement('canvas');
      c.width = c.height = 24 * k;
      const g = c.getContext('2d')!;
      g.scale(k, k);
      g.translate(12, 12);
      // Turn each of the four arms to face up. The head must be wider than the shaft.
      return [0, 1, 2, 3].map(() => {
        g.clearRect(-12, -12, 24, 24);
        g.rotate(Math.PI / 2);
        g.drawImage(image, -12, -12, 24, 24);
        const width = (y: number, light = false) => {
          const row = g.getImageData(0, y * k, 24 * k, 1).data;
          let coverage = 0;
          for (let i = 0; i < row.length; i += 4) {
            const brightness = row[i] / 255;
            coverage += row[i + 3] / 255 * (light ? brightness : 1 - brightness);
          }
          return coverage / k;
        };
        return { head: width(4), shaft: width(7), outline: width(7, true) };
      });
    });
  });
  for (const arm of shapes) {
    expect(arm.head).toBeGreaterThan(arm.shaft + 1);
    expect(arm.shaft).toBeGreaterThan(1);
    expect(arm.outline).toBeGreaterThan(1);
  }
});

test('the selection crosshair is slim, has a centred dot and keeps a clear gap around it', async ({ app }) => {
  await picture(app, 'marquee');
  await point(app, 70, 80);
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('crosshair'));
  const metrics = await canvas(app).evaluate(async el => {
    const image = new Image();
    image.src = /url\("([^"]+)"\)/.exec(getComputedStyle(el).cursor)![1];
    await image.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 48;
    const g = c.getContext('2d')!;
    g.drawImage(image, 0, 0, 48, 48);
    const px = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data];
    const row = g.getImageData(0, 12, 48, 1).data;
    let total = 0, dark = 0, light = 0;
    for (let i = 0; i < row.length; i += 4) {
      const a = row[i + 3] / 255;
      total += a;
      if (a > 0.5 && row[i] < 60) dark++;
      if (a > 0.5 && row[i] > 200) light++;
    }
    return {
      center: px(24, 24),
      gapTop: px(24, 19)[3],
      gapLeft: px(19, 24)[3],
      armWidth: total / 2,
      dark,
      light,
    };
  });
  expect(Math.max(...metrics.center.slice(0, 3))).toBeLessThan(40);
  expect(metrics.center[3]).toBeGreaterThan(240);
  expect(metrics.gapTop).toBe(0);
  expect(metrics.gapLeft).toBe(0);
  expect(metrics.armWidth).toBeLessThan(3.8);
  expect(metrics.dark).toBeGreaterThanOrEqual(2);
  expect(metrics.light).toBeGreaterThanOrEqual(2);
});

test('Color Overlay keeps the eyedropper over the picture and guides with Move selected', async ({ app }) => {
  await picture(app);
  await app.evaluate(async () => {
    const pp = window.__photopane;
    pp.app.doc!.guides.v.push(64);
    await pp.addLayer({ x: 400, y: 240, width: 40, height: 40, fill: '#ffffff' });
    await pp.run('layerStyle');
  });
  await app.locator('.ls-name', { hasText: 'Color Overlay' }).click();
  await app.locator('.ls-pane .opt-swatch').click();
  await expect(hex(app)).toBeVisible();
  await expect(app.locator('.cp-sv')).toHaveCSS('cursor', cursorCss('crosshair'));
  await expect(hex(app)).toHaveCSS('cursor', cursorCss('text'));
  await point(app, 40, 150);
  await expect(canvas(app)).toHaveCSS('cursor', eye);
  await app.mouse.down();
  await expect(hex(app)).toHaveValue('#2468ac');
  await point(app, 64, 230);
  await expect(hex(app)).toHaveValue('#28b040');
  await app.mouse.up();
  await point(app, 64, 235);
  await expect(canvas(app)).toHaveCSS('cursor', eye);
  await app.keyboard.press('Enter');
  await expect(app.locator('.ls-pane .opt-swatch')).toHaveCSS('background-color', 'rgb(40, 176, 64)');
  await app.keyboard.press('Escape');
  await point(app, 64, 236);
  await expect(canvas(app)).toHaveCSS('cursor', /, ew-resize$/);
  expect(await app.evaluate(() => window.__photopane.app.doc!.guides.v)).toEqual([64]);
});

test('the open hand, dragging hand and link pointer have a dark palm with a white outline', async ({ app }) => {
  const checkHand = async (target: Locator, name: string) => {
    await expect(target).toHaveCSS('cursor', cursorCss(name));
    const colors = await target.evaluate(async el => {
      const image = new Image();
      image.src = /url\("([^"]+)"\)/.exec(getComputedStyle(el).cursor)![1];
      await image.decode();
      const c = document.createElement('canvas');
      c.width = c.height = 48;
      const g = c.getContext('2d')!;
      g.drawImage(image, 0, 0, 48, 48);
      const row = g.getImageData(0, 28, 48, 1).data;
      const white = row.some((v, i) => i % 4 === 0 && v > 220 && row[i + 3] > 200);
      return { palm: [...row.slice(24 * 4, 25 * 4)], white };
    });
    expect(Math.max(...colors.palm.slice(0, 3))).toBeLessThan(40);
    expect(colors.palm[3]).toBeGreaterThan(240);
    expect(colors.white).toBe(true);
  };
  await picture(app, 'hand');
  await point(app, 450, 240);
  await checkHand(canvas(app), 'grab');
  await app.mouse.down();
  await point(app, 500, 260);
  await checkHand(canvas(app), 'grabbing');
  await app.mouse.up();
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('grab'));
  await app.evaluate(() => window.__photopane.run('about'));
  const link = app.locator('.about a, .about-link').first();
  await link.hover();
  await checkHand(link, 'pointer');
});

test('a picker opened with Hand selected samples the picture instead of panning it', async ({ app }) => {
  await picture(app, 'hand');
  await app.locator('.swatch.fg').click();
  await clickAt(app, 40, 230);
  await expect(hex(app)).toHaveValue('#28b040');
  await expect(canvas(app)).toHaveCSS('cursor', eye);
  await app.keyboard.press('Escape');
  await expect(canvas(app)).toHaveCSS('cursor', /, grab$/);
});

for (const command of ['fillDialog', 'strokeSel']) {
  test(command + ' lets its picker sample the picture while the editor remains inert', async ({ app }) => {
    await picture(app);
    await app.evaluate(async command => {
      await window.__photopane.select({ rect: [100, 200, 40, 40] });
      await window.__photopane.run(command);
    }, command);
    await app.locator('.dlg .opt-swatch').click();
    const p = await point(app, 40, 230);
    const shown = await app.evaluate(p => getComputedStyle(document.elementFromPoint(p.x, p.y)!).cursor, p);
    expect(shown).toBe(eye);
    await app.mouse.click(p.x, p.y);
    await expect(hex(app)).toHaveValue('#28b040');
    await app.keyboard.press('Escape');
    await expect(app.locator('.cp')).toHaveCount(0);
    await expect(app.locator('.dlg .opt-swatch')).toBeVisible();
    expect(await canvas(app).evaluate(el => !!el.closest('[inert]'))).toBe(true);
    expect(await app.evaluate(p => getComputedStyle(document.elementFromPoint(p.x, p.y)!).cursor, p)).not.toBe(eye);
  });
}

test('Free Transform follows the frame under a still pointer, including when restarted', async ({ app }) => {
  await picture(app);
  await app.evaluate(() => window.__photopane.addLayer({ x: 300, y: 180, width: 240, height: 120, fill: '#fff' }));
  await app.keyboard.press('Control+t');
  await point(app, 200, 240);
  const rotation = await cursor(app);
  expect(rotation).toMatch(/^url\(.*\) 12 12, crosshair$/);
  expect(rotation).toBe(cursorCss('rotate'));
  await point(app, 420, 240);
  await expect(canvas(app)).toHaveCSS('cursor', move);
  await point(app, 540, 240);
  await expect(canvas(app)).toHaveCSS('cursor', /, ew-resize$/);
  await point(app, 552, 240);
  expect(await cursor(app)).toBe(rotation);
  await app.keyboard.press('Shift+ArrowRight');
  await expect(canvas(app)).toHaveCSS('cursor', /, ew-resize$/);
  await app.keyboard.press('Shift+ArrowRight');
  await expect(canvas(app)).toHaveCSS('cursor', move);
  await app.keyboard.press('Escape');
  await app.keyboard.press('Control+t');
  await expect.poll(() => cursor(app)).toBe(rotation);
});

test('Field Blur distinguishes placing a pin, moving it and turning its ring', async ({ app }) => {
  await picture(app);
  await app.evaluate(() => window.__photopane.run('fieldBlur'));
  await point(app, 120, 200);
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('copy'));
  await app.mouse.down();
  await app.mouse.up();
  await expect(canvas(app)).toHaveCSS('cursor', move);
  await point(app, 134, 200);
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('grab'));
  await app.mouse.down();
  await point(app, 160, 210);
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('grabbing'));
  await app.mouse.up();
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('copy'));
});

test('a ruler takes a guide even with a brush, and the inactive Compare pane always has an arrow', async ({ app }) => {
  await picture(app, 'brush');
  await app.evaluate(() => { window.__photopane.app.settings.rulers = true; });
  const r = (await canvas(app).boundingBox())!;
  await app.mouse.move(r.x + 150, r.y + 8);
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('ns-resize'));
  await app.mouse.down();
  await app.mouse.move(r.x + 150, r.y + 110);
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('ns-resize'));
  await app.mouse.up();
  await expect(canvas(app)).toHaveCSS('cursor', 'none');
  await app.evaluate(() => window.__photopane.run('compare'));
  const other = app.locator('.vp-overlay').nth(1);
  await other.hover();
  await expect(other).toHaveCSS('cursor', cursorCss('default'));
  await app.mouse.down();
  await app.mouse.up();
  await expect(other).toHaveCSS('cursor', 'none');
  await expect(canvas(app)).toHaveCSS('cursor', cursorCss('default'));
});

for (const tool of ['crop', 'perspCrop']) {
  test(tool + ' drops the move cursor when Escape removes the frame', async ({ app }) => {
    await picture(app, tool);
    await point(app, 450, 240);
    await expect(canvas(app)).toHaveCSS('cursor', move);
    await app.keyboard.press('Escape');
    await expect(canvas(app)).toHaveCSS('cursor', /^url\(.*\) 1 1, default$/);
  });
}

test('Brush shows the eyedropper while sampling with Alt and a hand while panning with the wheel', async ({ app }) => {
  await picture(app, 'brush');
  await point(app, 40, 230);
  await expect(canvas(app)).toHaveCSS('cursor', 'none');
  await app.keyboard.down('Alt');
  await expect(canvas(app)).toHaveCSS('cursor', eye);
  await app.mouse.down();
  await app.keyboard.up('Alt');
  await expect(canvas(app)).toHaveCSS('cursor', eye);
  await app.mouse.up();
  expect(await app.evaluate(() => window.__photopane.app.fg)).toEqual({ r: 40, g: 176, b: 64 });
  await expect(canvas(app)).toHaveCSS('cursor', 'none');
  await app.mouse.down({ button: 'middle' });
  await expect(canvas(app)).toHaveCSS('cursor', /, grabbing$/);
  await app.mouse.up({ button: 'middle' });
  await expect(canvas(app)).toHaveCSS('cursor', 'none');
});

test('checkboxes, labels and other interface controls keep custom cursors instead of system ones', async ({ app }) => {
  await picture(app, 'move');
  const def = cursorCss('default');
  const check = app.locator('.optionsbar .check').first();
  await expect(check).toBeVisible();
  await expect(check).toHaveCSS('cursor', def);
  await expect(check.locator('.check-box')).toHaveCSS('cursor', def);
  await expect(check.locator('span').last()).toHaveCSS('cursor', def);
  await expect(check.locator('input[type="checkbox"]')).toHaveCSS('cursor', def);

  await app.evaluate(() => window.__photopane.run('settings'));
  const dlg = app.locator('.dlg');
  await expect(dlg).toBeVisible();
  for (const sel of ['.check', '.check .check-box', '.check span:last-child', '.form-row > label', 'select', 'button']) {
    const loc = dlg.locator(sel).first();
    if (await loc.count()) await expect(loc, sel).toHaveCSS('cursor', def);
  }
  await app.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);

  await app.evaluate(() => window.__photopane.run('about'));
  const about = app.locator('.dlg');
  await expect(about).toBeVisible();
  await expect(about.locator('a:not(.btn)').first()).toHaveCSS('cursor', cursorCss('pointer'));
  await expect(about.locator('a.btn').first()).toHaveCSS('cursor', def);
  await app.keyboard.press('Escape');
});
