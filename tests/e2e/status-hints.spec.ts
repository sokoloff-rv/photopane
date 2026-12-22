import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect, clickAt, dialog, drag, startInDesktopApp } from './helpers';

/**
 * The hint at the right of the status bar (Tool.hintKey, ui/statusbar.ts) follows the tool in hand: its kind chosen in
 * the options bar, and what is under way in the picture. The texts are read from src/i18n.ts, so that a hint can be
 * reworded without changing these tests; that they differ from each other is checked in tests/unit/toolhints.test.ts.
 */
const TEXT = Object.fromEntries([...readFileSync('src/i18n.ts', 'utf8').matchAll(/^ {2}'(hint\.[^']+)': \['((?:[^'\\]|\\.)*)', '((?:[^'\\]|\\.)*)'\],$/gm)]
  .map(([, key, ru, en]) => [key.slice(5), { ru: ru.replace(/\\(.)/g, '$1'), en: en.replace(/\\(.)/g, '$1') }]));

const hint = (page: Page) => page.locator('.statusbar .st-hint');
/** The status bar shows the hint of this key (without «hint.»). */
const expectHint = (page: Page, key: string, lang: 'ru' | 'en' = 'en') => {
  expect(TEXT[key], `a hint named ${key}`).toBeTruthy();
  return expect(hint(page), key).toHaveText(TEXT[key][lang]);
};
/** A button of the options bar, by its tooltip or its text. */
const option = (page: Page, name: string) => page.locator('.optionsbar').getByRole('button', { name, exact: true });
const picture = (page: Page, tool: string) => page.evaluate(async tool => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 400, height: 300, background: '#808080' });
  await pp.setTool(tool);
  pp.app.viewport.setZoom(1);
  await pp.settle();
}, tool);

test.describe('the status bar\'s hint', () => {
  test('each lasso has its own, and one more while its outline is open', async ({ app }) => {
    await picture(app, 'lasso');
    await expectHint(app, 'lasso.free');
    await option(app, 'Magnetic lasso').click();
    await expectHint(app, 'lasso.magnetic');
    await option(app, 'Polygonal lasso').click();
    await expectHint(app, 'lasso.poly');

    // the first point put: how to close the outline, no longer how to begin one
    await clickAt(app, 60, 40);
    await expectHint(app, 'lasso.poly.open');
    await clickAt(app, 220, 50);
    await clickAt(app, 200, 150);
    await expectHint(app, 'lasso.poly.open');
    // closed: Ctrl+Z opens it again, and the hint says so until something else is begun
    await app.keyboard.press('Enter');
    await expectHint(app, 'lasso.reopen');
    await app.keyboard.press('Control+z');
    await expectHint(app, 'lasso.poly.open');
    await app.keyboard.press('Escape');
    await expectHint(app, 'lasso.poly');

    await option(app, 'Magnetic lasso').click();
    await clickAt(app, 60, 40);
    await expectHint(app, 'lasso.magnetic.open');
    // the last point taken back: nothing is open
    await app.keyboard.press('Backspace');
    await expectHint(app, 'lasso.magnetic');
    await option(app, 'Freehand lasso').click();
    await expectHint(app, 'lasso.free');
  });

  test('Marquee: a rectangle or an ellipse, and with a selection there what becomes of it', async ({ app }) => {
    await picture(app, 'marquee');
    await expectHint(app, 'marquee.rect');
    await option(app, 'Ellipse').click();
    await expectHint(app, 'marquee.ellipse');
    await drag(app, [60, 40], [160, 140]);
    await expectHint(app, 'marquee.ellipse.more');
    await option(app, 'Rectangle').click();
    await expectHint(app, 'marquee.rect.more');
    // adding to the selection, a new rectangle does not replace it
    await option(app, 'Add to selection (Shift)').click();
    await expectHint(app, 'marquee.rect');
    await option(app, 'New selection').click();
    await expectHint(app, 'marquee.rect.more');
    await app.keyboard.press('Control+d');
    await expectHint(app, 'marquee.rect');
  });

  test('the kinds of a shape and of a gradient, and Auto-Select of Move', async ({ app }) => {
    await picture(app, 'shape');
    await expectHint(app, 'shape.rect');
    for (const [name, key] of [['Ellipse', 'ellipse'], ['Triangle', 'triangle'], ['Line', 'line'], ['Rectangle', 'rect']]) {
      await option(app, name).click();
      await expectHint(app, 'shape.' + key);
    }
    await app.keyboard.press('g');
    await expectHint(app, 'gradient.linear');
    await option(app, 'Radial').click();
    await expectHint(app, 'gradient.radial');
    await app.keyboard.press('v');
    await expectHint(app, 'move');
    await app.locator('.optionsbar').getByText('Auto-Select').click();
    await expectHint(app, 'move.selected');
  });

  test('Crop and Perspective Crop: with a frame, and with none after Esc', async ({ app }) => {
    await picture(app, 'crop');
    await expectHint(app, 'crop');
    await app.keyboard.press('Escape');
    await expectHint(app, 'crop.none');
    await drag(app, [50, 40], [250, 200]);
    await expectHint(app, 'crop');
    await app.keyboard.press('Enter');
    await expectHint(app, 'crop.none');

    await app.evaluate(() => window.__photopane.setTool('perspCrop'));
    await expectHint(app, 'perspCrop');
    await app.keyboard.press('Escape');
    await expectHint(app, 'perspCrop.none');
    await drag(app, [50, 40], [150, 120]);
    await expectHint(app, 'perspCrop');
  });

  for (const size of ['normal', 'large', 'xlarge']) {
    test(`Perspective Crop in a narrow Russian window, the text ${size}: the options bar is as high with a frame as without one`, async ({ app }) => {
      await app.addInitScript(s => { try { localStorage.setItem('pp.lang', 'ru'); localStorage.setItem('pp.textSize', s); } catch { /* no storage */ } }, size);
      await app.setViewportSize({ width: 960, height: 640 });
      await app.reload();
      await app.waitForFunction(() => !!window.__photopane);
      await picture(app, 'brush');
      const height = () => app.locator('.optionsbar').evaluate(e => e.getBoundingClientRect().height);
      await app.evaluate(() => window.__photopane.setTool('perspCrop'));
      await expectHint(app, 'perspCrop', 'ru');
      const framed = await height();
      expect(framed, 'one row').toBeLessThan(60);
      await app.keyboard.press('Escape');
      await expectHint(app, 'perspCrop.none', 'ru');
      expect(await height(), 'with no frame').toBe(framed);
      await drag(app, [50, 40], [150, 120]);
      await expectHint(app, 'perspCrop', 'ru');
      expect(await height(), 'with a new frame').toBe(framed);
    });
  }

  test('Move with a selection: the piece moves, but type whole, as the layer under the pointer goes', async ({ app }) => {
    await picture(app, 'text');
    await clickAt(app, 40, 60);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('MMMM');
    await app.keyboard.press('Escape');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Red', x: 200, y: 150, width: 100, height: 80, fill: '#cc3333' });
      await pp.setTool('move', { autoSelect: true });
    });
    const over = async (x: number, y: number) => { const p = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y]); await app.mouse.move(p.x, p.y, { steps: 3 }); await app.evaluate(() => window.__photopane.settle()); };
    const text = await app.evaluate(() => { const l = window.__photopane.layers().find(l => l.kind === 'text')!; return { x: l.x + l.width / 2, y: l.y + l.height / 2 }; });
    await over(250, 190);
    await expectHint(app, 'move');
    await app.keyboard.press('Control+a');
    await expectHint(app, 'move.piece');
    // a point of a letter (the box around the type is not all ink)
    await expect.poll(async () => {
      for (let dx = -30; dx <= 30; dx += 3) { await over(text.x + dx, text.y); if (await hint(app).textContent() === TEXT['move'].en) return true; }
      return false;
    }, 'type under the pointer').toBe(true);
    // from there straight onto a guide, which a press would take: no layer is under the pointer any more (once the frame
    // of the layer pointed at is drawn, so that no redraw of its own is still to come)
    const guide = await app.evaluate(() => { const pp = window.__photopane; pp.app.doc!.addGuide('v', 340); return pp.toScreen(340, 280); });
    await expect.poll(() => app.evaluate(() => { const a = window.__photopane.app; return (a.tool as any).hoverLayers(a.doc)?.length ?? 0; })).toBe(1);
    await app.evaluate(() => window.__photopane.settle());
    await app.mouse.move(guide.x, guide.y);
    await expectHint(app, 'move.piece');
    await over(250, 190);
    await expectHint(app, 'move.piece');
    // without Auto-Select the pointer decides nothing
    await app.locator('.optionsbar').getByText('Auto-Select').click();
    await over(250, 190);
    await expectHint(app, 'move.piece');
    await app.locator('.lrow', { hasText: 'MMMM' }).locator('.lrow-name').click();
    await expectHint(app, 'move.selected');
    await app.locator('.lrow', { hasText: 'Red' }).locator('.lrow-name').click();
    await expectHint(app, 'move.piece');
    await app.keyboard.press('Control+d');
    await expectHint(app, 'move.selected');
  });

  test('a correction window holds the canvas: no hint of a tool then, the line of Before / after has its own', async ({ app }) => {
    await picture(app, 'brush');
    await expectHint(app, 'brush');
    await app.keyboard.press('Control+l');
    const levels = dialog(app, 'Levels');
    await expect(levels).toBeVisible();
    await expect(hint(app)).toHaveText('');
    await levels.getByText('Before / after').click();
    await expectHint(app, 'splitCompare');
    await levels.getByText('Before / after').click();
    await expect(hint(app)).toHaveText('');
    await levels.getByRole('button', { name: 'Cancel' }).click();
    await expectHint(app, 'brush');
    // a window that draws nothing as it opens
    await app.evaluate(() => { window.__photopane.app.run('colorProfile'); });
    await expect(hint(app)).toHaveText('');
    await dialog(app, 'Color Profile').locator('.dlg-x').click();
    await expectHint(app, 'brush');
    // the blurs with handles work on the canvas while their window is open
    await app.evaluate(() => { window.__photopane.app.run('tiltShift'); });
    await expectHint(app, 'blur.tilt');
    await app.keyboard.press('Escape');
    await expectHint(app, 'brush');
  });

  test('with no picture open, the hint is to open or create one', async ({ app }) => {
    await expect(hint(app)).toHaveText('Open or create a document');
    await picture(app, 'crop');
    await expectHint(app, 'crop');
    await app.locator('.tab-add').click();
    await expect(hint(app), 'the start screen in a new tab').toHaveText('Open or create a document');
    await app.locator('.tab').first().locator('.tab-name').click();
    await expectHint(app, 'crop');
    await app.evaluate(() => window.__photopane.closeAll());
    await expect(hint(app)).toHaveText('Open or create a document');
  });

  test('Type while a text is edited, and the Clone Stamp once it knows where to copy from', async ({ app }) => {
    await picture(app, 'text');
    await expectHint(app, 'text');
    await clickAt(app, 60, 60);
    await expectHint(app, 'text.edit');
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Hi');
    await expectHint(app, 'text.edit');
    await app.keyboard.press('Escape');
    await expectHint(app, 'text');

    await app.evaluate(() => window.__photopane.setTool('stamp'));
    await expectHint(app, 'stamp');
    await app.keyboard.down('Alt');
    await clickAt(app, 200, 150);
    await app.keyboard.up('Alt');
    await expectHint(app, 'stamp.ready');
  });

  test('Free Transform: scaling, Keep proportions, Distort, Perspective, and back to the tool before', async ({ app }) => {
    await picture(app, 'brush');
    await expectHint(app, 'brush');
    await app.keyboard.press('Control+t');
    await expectHint(app, 'transform');
    await option(app, 'Keep proportions').click();
    await expectHint(app, 'transform.ratio');
    await option(app, 'Distort (Ctrl+corner)').click();
    await expectHint(app, 'transform.distort');
    await option(app, 'Perspective (Ctrl+Alt+Shift+corner)').click();
    await expectHint(app, 'transform.perspective');
    await option(app, 'Perspective (Ctrl+Alt+Shift+corner)').click();
    await expectHint(app, 'transform.ratio');
    await app.keyboard.press('Escape');
    await expectHint(app, 'brush');
  });

  test('in Russian, and on a Mac with its keys', async ({ app }) => {
    await app.addInitScript(() => { try { localStorage.setItem('pp.lang', 'ru'); } catch { /* no storage */ } });
    await startInDesktopApp(app, 'macOS');
    await picture(app, 'lasso');
    await expect(hint(app)).toHaveText(TEXT['lasso.free'].ru.replace('Shift', '⇧').replace('Alt', '⌥'));
    await option(app, 'Прямолинейное лассо').click();
    await clickAt(app, 60, 40);
    await clickAt(app, 220, 50);
    await clickAt(app, 200, 150);
    await expect(hint(app)).toHaveText(TEXT['lasso.poly.open'].ru.replace('Ctrl', '⌘'));
    await app.keyboard.press('Enter');
    await expect(hint(app)).toHaveText(TEXT['lasso.reopen'].ru.replace('Ctrl+Z', '⌘Z'));
  });

  /** The bar with each hint put in turn: those cut short, and whether the bar held (its height, nothing pushed out). */
  const measure = (page: Page) => page.evaluate(texts => {
    const bar = document.querySelector<HTMLElement>('.statusbar')!, el = bar.querySelector<HTMLElement>('.st-hint')!;
    const was = el.textContent, height = bar.getBoundingClientRect().height, out = { cut: [] as string[], broken: [] as string[] };
    for (const s of texts) {
      el.textContent = s;
      if (el.scrollWidth > el.clientWidth) out.cut.push(`${el.scrollWidth} > ${el.clientWidth}: ${s}`);
      if (bar.scrollWidth > bar.clientWidth || bar.getBoundingClientRect().height !== height || el.getBoundingClientRect().right > innerWidth) out.broken.push(s);
    }
    el.textContent = was;
    return out;
  }, Object.values(TEXT).flatMap(t => [t.ru, t.en]));

  test('each one fits whole in a window 1440 wide, beside a large picture\'s size and the pointer\'s place', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 6000, height: 4000 }));
    await app.mouse.move(700, 500);
    await expect(app.locator('.statusbar .mono')).toContainText('X ');
    expect(await measure(app)).toEqual({ cut: [], broken: [] });
  });

  for (const size of ['normal', 'large', 'xlarge']) {
    test(`in a window 960 wide a long one ends with an ellipsis and the bar holds, the text ${size}`, async ({ app }) => {
      await app.addInitScript(s => { try { localStorage.setItem('pp.textSize', s); } catch { /* no storage */ } }, size);
      await app.setViewportSize({ width: 960, height: 640 });
      await app.reload();
      await app.waitForFunction(() => !!window.__photopane);
      await app.evaluate(() => window.__photopane.newDocument({ width: 6000, height: 4000 }));
      expect((await measure(app)).broken).toEqual([]);
      expect(await hint(app).evaluate(e => getComputedStyle(e).textOverflow)).toBe('ellipsis');
    });
  }
});
