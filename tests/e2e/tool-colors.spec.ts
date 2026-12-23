import { test, expect, expectColor, clickAt, drag, pixel, dialog } from './helpers';
import type { Page } from '@playwright/test';

type RGB3 = [number, number, number];

/**
 * The colours of the swatches in the options bar, as [r, g, b] (their own style: the bar may be drawn anew, and a
 * swatch just taken out of the page has no computed style in WebKit).
 */
const optionSwatches = (app: Page) => app.locator('.opt-swatch').evaluateAll(bs => bs.map(b => {
  const m = (b as HTMLElement).style.backgroundColor.match(/\d+/g)!;
  return [+m[0], +m[1], +m[2]];
}));
/** The colour of a square of the toolbar, as [r, g, b]. */
const square = (app: Page, which: 'fg' | 'bg') => app.locator(`.swatch.${which}`).evaluate(b => {
  const m = getComputedStyle(b).backgroundColor.match(/\d+/g)!;
  return [+m[0], +m[1], +m[2]];
});
const colors = (app: Page) => app.evaluate(() => window.__photopane.colors());
const hex = (c: RGB3) => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');

/** A colour typed into the colour picker opened by clicking `swatch`, and OK. */
async function pick(app: Page, swatch: ReturnType<Page['locator']>, c: RGB3) {
  await swatch.click();
  const field = app.locator('.dlg .cp input[maxlength="7"]');
  await field.fill(hex(c));
  await field.press('Tab');
  await app.locator('.dlg', { has: app.locator('.cp') }).locator('.btn.primary').click();
  await expect(app.locator('.dlg .cp')).toHaveCount(0);
}

/** The colours of a text layer's letters, one per letter. */
const letterColors = (app: Page) => app.evaluate(() => {
  const td = window.__photopane.app.doc!.active!.text!;
  const runs = td.runs?.length ? td.runs : [{ len: td.text.length, s: { color: td.color } }];
  return runs.flatMap(r => Array.from({ length: r.len }, () => [Math.round(r.s.color.r), Math.round(r.s.color.g), Math.round(r.s.color.b)]));
});

/** How many pixels of the picture are close to `c`. */
const countNear = (app: Page, c: RGB3, tol = 40) => app.evaluate(([c, tol]) => {
  const d = window.__photopane.pixels().data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - c[0]) <= tol && Math.abs(d[i + 1] - c[1]) <= tol && Math.abs(d[i + 2] - c[2]) <= tol) n++;
  return n;
}, [c, tol] as const);

const RED: RGB3 = [220, 20, 20], GREEN: RGB3 = [20, 170, 40], BLUE: RGB3 = [20, 40, 220];

/** A white document and a text typed at (60, 150) (its baseline) in `color`, finished: the Type tool stays chosen. */
async function typed(app: Page, text: string, color: RGB3) {
  await app.evaluate(async c => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 240, background: '#ffffff' });
    await pp.setColors({ fg: c, bg: [255, 255, 255] });
    await pp.setTool('text', { font: 'Arial', size: 48 });
  }, color);
  await clickAt(app, 60, 150);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await app.keyboard.type(text);
  await app.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(() => window.__photopane.layer().kind)).toBe('text');
}

/** A click into the text typed by `typed`, on its first letter: the text is edited. */
async function editAtStart(app: Page) {
  await clickAt(app, 64, 135);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
}
const editing = () => document.activeElement?.classList.contains('text-input-proxy');
/**
 * After a change of the text's style (a colour picked): the text has the keyboard and its caret back, as the change
 * gives them a moment later.
 */
async function textBack(app: Page) {
  await app.waitForFunction(editing);
  await app.evaluate(() => new Promise(r => setTimeout(r, 50)));
}

test.describe('Shape: the fill is the foreground colour, the stroke the background colour', () => {
  test('the options show the toolbar\'s two colours and follow X, D, the toolbar\'s buttons and picker, and the Eyedropper', async ({ app }) => {
    await app.evaluate(async ([r, b]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200, background: '#ffffff' });
      await pp.fillRect(undefined, { x: 0, y: 0, w: 100, h: 100 }, 'rgb(20,170,40)');
      await pp.setColors({ fg: r, bg: b });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 4, radius: 0, layer: 'new' });
    }, [RED, BLUE]);
    expect(await optionSwatches(app)).toEqual([RED, BLUE]);

    await app.keyboard.press('x');
    await expect.poll(() => optionSwatches(app)).toEqual([BLUE, RED]);
    expect(await colors(app)).toEqual({ fg: BLUE, bg: RED });
    await app.keyboard.press('d');
    await expect.poll(() => optionSwatches(app)).toEqual([[0, 0, 0], [255, 255, 255]]);

    // the toolbar's arrows and its picker
    await app.locator('.mini-btn.swap').click();
    await expect.poll(() => optionSwatches(app)).toEqual([[255, 255, 255], [0, 0, 0]]);
    await pick(app, app.locator('.swatch.fg'), GREEN);
    await expect.poll(() => optionSwatches(app)).toEqual([GREEN, [0, 0, 0]]);
    await app.locator('.mini-btn.reset').click();
    await expect.poll(() => optionSwatches(app)).toEqual([[0, 0, 0], [255, 255, 255]]);

    // the Eyedropper (Alt: the background colour)
    await app.evaluate(() => window.__photopane.setTool('eyedropper', { sample: 1, allLayers: true }));
    await clickAt(app, 50, 50);
    await app.evaluate(() => window.__photopane.setTool('shape'));
    expect(await optionSwatches(app)).toEqual([GREEN, [255, 255, 255]]);
  });

  test('a colour picked in the options is the foreground or the background colour', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      await pp.setColors({ fg: [0, 0, 0], bg: [255, 255, 255] });
      await pp.setTool('shape', { kind: 'ellipse', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await pick(app, app.locator('.opt-swatch').first(), RED);
    expect(await colors(app)).toEqual({ fg: RED, bg: [255, 255, 255] });
    await expect.poll(() => square(app, 'fg')).toEqual(RED);
    await pick(app, app.locator('.opt-swatch').nth(1), BLUE);
    expect(await colors(app)).toEqual({ fg: RED, bg: BLUE });
    await expect.poll(() => square(app, 'bg')).toEqual(BLUE);
    await expect.poll(() => optionSwatches(app)).toEqual([RED, BLUE]);
  });

  test('a shape is drawn in the two colours, a line in the foreground colour', async ({ app }) => {
    await app.evaluate(async ([r, b]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200, background: '#ffffff' });
      await pp.setColors({ fg: r, bg: b });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 8, radius: 0, layer: 'new' });
    }, [RED, BLUE]);
    await drag(app, [40, 40], [160, 120]);
    expectColor((await pixel(app, 100, 80)).slice(0, 3), RED, 2, 'the fill');
    expectColor((await pixel(app, 40, 80)).slice(0, 3), BLUE, 2, 'the stroke');
    // (a line has one colour: the foreground's, with a width set too; no stroke swatch)
    await app.evaluate(() => window.__photopane.setTool('shape', { kind: 'line', strokeWidth: 6 }));
    expect(await optionSwatches(app)).toEqual([RED]);
    await drag(app, [200, 30], [200, 180]);
    expectColor((await pixel(app, 200, 100)).slice(0, 3), RED, 2, 'the line');
  });

  test('the shape colours an earlier version kept are dropped, and the shape takes the toolbar\'s', async ({ app }) => {
    await app.evaluate(() => localStorage.setItem('pp.settings', JSON.stringify({
      fg: { r: 20, g: 170, b: 40 }, bg: { r: 20, g: 40, b: 220 },
      tools: { shape: { kind: 'ellipse', fill: true, fillColor: { r: 10, g: 132, b: 255 }, strokeWidth: 3, strokeColor: { r: 0, g: 0, b: 0 }, radius: 0, layer: 'new' } },
    })));
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    const o = await app.evaluate(() => ({ ...window.__photopane.app.tools.find(t => t.id === 'shape')!.o }));
    expect(o).toEqual({ kind: 'ellipse', fill: true, strokeWidth: 3, radius: 0, layer: 'new' });
    await app.evaluate(async () => {
      await window.__photopane.newDocument({ width: 200, height: 160, background: '#ffffff' });
      await window.__photopane.setTool('shape');
    });
    expect(await optionSwatches(app)).toEqual([GREEN, BLUE]);
    // (and they are not written back)
    const kept = await app.evaluate(() => JSON.parse(localStorage.getItem('pp.settings')!).tools.shape);
    expect(kept).not.toHaveProperty('fillColor');
    expect(kept).not.toHaveProperty('strokeColor');
    await drag(app, [40, 40], [160, 120]);
    expectColor((await pixel(app, 100, 80)).slice(0, 3), GREEN, 2, 'the fill');
  });
});

test.describe('Type: the text colour is the foreground colour', () => {
  test('a foreground colour picked while letters are selected recolours them, one Undo step with the editing', async ({ app }) => {
    await typed(app, 'Hello', RED);
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    await editAtStart(app);
    // «el» selected
    await app.keyboard.press('Home');
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Shift+ArrowRight');
    await app.keyboard.press('Shift+ArrowRight');
    expect(await countNear(app, GREEN)).toBe(0);
    await pick(app, app.locator('.swatch.fg'), GREEN);
    expect(await letterColors(app)).toEqual([RED, GREEN, GREEN, RED, RED]);
    // (the options show the colour, the text is still being edited)
    await expect.poll(() => optionSwatches(app)).toEqual([GREEN]);
    expect(await app.evaluate(() => window.__photopane.app.tool.busy())).toBe(true);
    expect(await countNear(app, GREEN)).toBeGreaterThan(20);

    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps + 1);
    await app.evaluate(() => window.__photopane.undo());
    expect(await letterColors(app)).toEqual([RED, RED, RED, RED, RED]);
    expect(await countNear(app, GREEN)).toBe(0);
  });

  // (the selection came back the other way round: a Shift-click then kept its far end, not where it was begun)
  test('letters selected from right to left keep their direction when a foreground colour is picked: a Shift-click extends from where it began', async ({ app }) => {
    await typed(app, 'ABCDEF', RED);
    await editAtStart(app);
    // «CDE» selected from after E back to before C
    await app.keyboard.press('End');
    await app.keyboard.press('ArrowLeft');
    for (let i = 0; i < 3; i++) await app.keyboard.press('Shift+ArrowLeft');
    const sel = () => app.evaluate(() => { const ta = document.activeElement as HTMLTextAreaElement; return [ta.selectionStart, ta.selectionEnd, ta.selectionDirection]; });
    expect(await sel()).toEqual([2, 5, 'backward']);
    await pick(app, app.locator('.swatch.fg'), GREEN);
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN, GREEN, RED]);
    await textBack(app);
    expect(await sel()).toEqual([2, 5, 'backward']);
    // a Shift-click before B: from after E, «BCDE»
    await app.keyboard.down('Shift');
    await clickAt(app, 93, 135);
    await app.keyboard.up('Shift');
    await expect.poll(sel).toEqual([1, 5, 'backward']);
    await pick(app, app.locator('.swatch.fg'), BLUE);
    expect(await letterColors(app)).toEqual([RED, BLUE, BLUE, BLUE, BLUE, RED]);
  });

  test('the toolbar\'s arrows and D recolour the text being edited; the background colour and the layer\'s stroke stay apart', async ({ app }) => {
    await typed(app, 'Hey', RED);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(undefined, { effects: { stroke: [{ enabled: true, size: 3, color: { r: 200, g: 0, b: 200 } }] } });
    });
    await editAtStart(app);
    // a new background colour: the text stays as it is
    await pick(app, app.locator('.swatch.bg'), BLUE);
    expect(await letterColors(app)).toEqual([RED, RED, RED]);
    // swapped: the text takes what was the background colour (with only a caret in it, all of it, as the options do)
    await app.locator('.mini-btn.swap').click();
    await expect.poll(() => letterColors(app)).toEqual([BLUE, BLUE, BLUE]);
    expect(await colors(app)).toEqual({ fg: BLUE, bg: RED });
    await app.locator('.mini-btn.reset').click();
    await expect.poll(() => letterColors(app)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    // D and X typed into the text are letters, not colour keys
    // (once the text has the keyboard and its caret back, as a change of its style gives them a moment later)
    await textBack(app);
    await app.keyboard.press('End');
    await app.keyboard.type('xd');
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.text)).toBe('Heyxd');
    expect(await colors(app)).toEqual({ fg: [0, 0, 0], bg: [255, 255, 255] });
    await app.keyboard.press('Escape');
    // the layer's stroke is its own colour
    const fx = await app.evaluate(() => window.__photopane.app.doc!.active!.effects!.stroke[0].color);
    expect(fx).toEqual({ r: 200, g: 0, b: 200 });
  });

  test('a background colour picked while a text is edited gives the text the keyboard back: X typed next is a letter', async ({ app }) => {
    await typed(app, 'Hello', RED);
    await editAtStart(app);
    await app.keyboard.press('End');
    await pick(app, app.locator('.swatch.bg'), BLUE);
    // (a moment for the keyboard to come back)
    await app.waitForTimeout(150);
    await app.keyboard.type('x');
    await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.active!.text!.text)).toBe('Hellox');
    expect(await colors(app)).toEqual({ fg: RED, bg: BLUE });
    expect(await letterColors(app)).toEqual([RED, RED, RED, RED, RED, RED]);
  });

  test('the colour picker closed with no colour picked (Cancel, Esc, its ×) while a text is edited gives the text the keyboard back: X typed next is a letter', async ({ app }) => {
    await typed(app, 'Hello', RED);
    await editAtStart(app);
    await app.keyboard.press('End');
    const picker = app.locator('.dlg', { has: app.locator('.cp') });
    // the toolbar's foreground square closed with Cancel, its background square with Esc (pressed at once, before the
    // picker's field takes the focus, and a moment later), the Type options' swatch with the window's ×; an X typed
    // after each
    for (const [swatch, close] of [['.swatch.fg', 'cancel'], ['.swatch.bg', 'esc'], ['.swatch.bg', 'esc later'], ['.opt-swatch', 'x']] as const) {
      await app.locator(swatch).first().click();
      await expect(picker).toHaveCount(1);
      if (close === 'esc later') await expect(picker.locator('input').first()).toBeFocused();
      if (close.startsWith('esc')) await app.keyboard.press('Escape');
      else await picker.locator(close === 'cancel' ? '.dlg-foot .btn:not(.primary)' : '.dlg-x').click();
      await expect(picker).toHaveCount(0);
      // (a moment for the keyboard to come back)
      await app.waitForTimeout(150);
      await app.keyboard.type('x');
    }
    await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.active!.text!.text)).toBe('Helloxxxx');
    expect(await colors(app)).toEqual({ fg: RED, bg: [255, 255, 255] });
    expect(await letterColors(app)).toEqual(Array(9).fill(RED));
  });

  test('a menu or list closed with nothing picked while a text is edited gives the text the keyboard back: X typed next is a letter', async ({ app }) => {
    await typed(app, 'Hello', RED);
    await editAtStart(app);
    await app.keyboard.press('End');
    const fontMenu = app.locator('.font-pop'), fontButton = app.locator('.optionsbar .font-pick');
    const menu = app.locator('.ctx-menu'), list = app.locator('.hidden-tools'), more = app.locator('.tools > .tool-more');
    const typeButton = app.locator('.tools > .tool-btn[aria-label="Type"]');
    const item = (label: string) => menu.locator('.menu-item', { hasText: label });
    // (a moment for the keyboard to come back)
    const x = async () => { await app.waitForTimeout(150); await app.keyboard.type('x'); };

    // the Type options' font menu (its search field takes the keyboard): closed with Esc, then with its button
    await fontButton.click();
    await expect(fontMenu.locator('.font-q')).toBeFocused();
    await app.keyboard.press('Escape');
    await expect(fontMenu).toHaveCount(0);
    await x();
    await fontButton.click();
    await expect(fontMenu.locator('.font-q')).toBeFocused();
    await fontButton.click();
    await expect(fontMenu).toHaveCount(0);
    await x();
    // Show Help from the Type button's menu: Learn opens, and takes no keyboard (as with F1)
    await typeButton.click({ button: 'right' });
    await item('Show Help').click();
    await expect(dialog(app, 'Learn PhotoPane')).toBeVisible();
    await x();
    // Hide from Toolbar: the Type tool, still on, gets the button under •••
    await typeButton.click({ button: 'right' });
    await item('Hide from Toolbar').click();
    await expect(app.locator('.tools > .tool-temp')).toHaveCount(1);
    await x();
    // the list of the hidden tools, closed with Esc, then with •••
    await more.click();
    await expect(list).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await x();
    await more.click();
    await expect(list).toBeVisible();
    await more.click();
    await expect(list).toHaveCount(0);
    await x();
    // the menu of the button under •••: Return to Toolbar
    await app.locator('.tools > .tool-temp').click({ button: 'right' });
    await item('Return to Toolbar').click();
    await expect(app.locator('.tools > .tool-temp')).toHaveCount(0);
    await x();

    await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.active!.text!.text)).toBe('Hello' + 'x'.repeat(7));
    expect(await colors(app)).toEqual({ fg: RED, bg: [255, 255, 255] });
    expect(await letterColors(app)).toEqual(Array(12).fill(RED));
    expect(await app.evaluate(() => window.__photopane.app.tool.busy())).toBe(true);
  });

  test('the font menu closed by a click into a field of the options: the field keeps the keyboard', async ({ app }) => {
    await typed(app, 'Hello', RED);
    await editAtStart(app);
    await app.locator('.optionsbar .font-pick').click();
    await expect(app.locator('.font-pop .font-q')).toBeFocused();
    const size = app.locator('.optionsbar .num-input').first();
    await size.click();
    await expect(app.locator('.font-pop')).toHaveCount(0);
    await app.waitForTimeout(150);
    await expect(size).toBeFocused();
  });

  test('clicking into a text of another colour, or moving the caret, makes the colour there the foreground colour', async ({ app }) => {
    await typed(app, 'abcd', RED);
    await editAtStart(app);
    // «cd» green: a text of two colours
    await app.keyboard.press('End');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.locator('.opt-swatch').first().click();
    await app.locator('.dlg .cp input[maxlength="7"]').fill(hex(GREEN));
    await app.locator('.dlg .cp input[maxlength="7"]').press('Tab');
    await app.locator('.dlg', { has: app.locator('.cp') }).locator('.btn.primary').click();
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);
    // (a colour picked in the Type options is the foreground colour)
    expect((await colors(app)).fg).toEqual(GREEN);
    await expect.poll(() => square(app, 'fg')).toEqual(GREEN);

    // the caret after «a»: red, the colour typing there gives
    await textBack(app);
    await app.keyboard.press('Home');
    await app.keyboard.press('ArrowRight');
    await expect.poll(async () => (await colors(app)).fg).toEqual(RED);
    await expect.poll(() => optionSwatches(app)).toEqual([RED]);
    await app.keyboard.press('End');
    await expect.poll(async () => (await colors(app)).fg).toEqual(GREEN);
    await expect.poll(() => square(app, 'fg')).toEqual(GREEN);
    // (no History step for that, and the text as it was)
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);
    await app.keyboard.press('Escape');
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);

    // finished, another foreground colour; a click into the red letters makes it red again
    await app.evaluate(() => window.__photopane.setColors({ fg: [20, 40, 220] }));
    await editAtStart(app);
    await expect.poll(async () => (await colors(app)).fg).toEqual(RED);
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);
    await app.keyboard.press('Escape');
    expect(await app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps);
  });

  test('with no text edited the options show the foreground colour, the colour of the next text: a finished text keeps its own', async ({ app }) => {
    await typed(app, 'Hey', RED);
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    // finished (the text layer is still the one chosen): the swatch is the foreground colour
    expect(await app.evaluate(() => window.__photopane.layer().kind)).toBe('text');
    expect(await optionSwatches(app)).toEqual([RED]);
    // a new foreground colour from the toolbar: shown in the options, the finished text untouched
    await pick(app, app.locator('.swatch.fg'), BLUE);
    await expect.poll(() => optionSwatches(app)).toEqual([BLUE]);
    expect(await letterColors(app)).toEqual([RED, RED, RED]);
    // picked in the options: the foreground colour only
    await pick(app, app.locator('.opt-swatch').first(), GREEN);
    expect((await colors(app)).fg).toEqual(GREEN);
    await expect.poll(() => square(app, 'fg')).toEqual(GREEN);
    expect(await letterColors(app)).toEqual([RED, RED, RED]);
    expect(await app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps);
    expect(await countNear(app, GREEN)).toBe(0);

    // clicking into the text: it is edited, the swatch and the foreground show its colour
    await editAtStart(app);
    await expect.poll(() => optionSwatches(app)).toEqual([RED]);
    expect((await colors(app)).fg).toEqual(RED);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.app.tool.busy())).toBe(false);
    // (done: the foreground colour again, which is the text's now)
    expect(await optionSwatches(app)).toEqual([RED]);

    // another tool and back, with another foreground colour meanwhile: the swatch shows it, the text keeps red
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setTool('move');
      await pp.setColors({ fg: [20, 40, 220] });
      await pp.setTool('text');
    });
    expect(await optionSwatches(app)).toEqual([BLUE]);
    expect(await letterColors(app)).toEqual([RED, RED, RED]);
    // and the next text is in it
    await clickAt(app, 60, 220);
    await app.waitForFunction(editing);
    await app.keyboard.type('Yo');
    expect(await letterColors(app)).toEqual([BLUE, BLUE]);
    await app.keyboard.press('Escape');
  });

  test('letters of two colours selected: the first one\'s colour is shown, and a colour picked in the options paints them all', async ({ app }) => {
    await typed(app, 'abcd', RED);
    await editAtStart(app);
    await app.keyboard.press('End');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.keyboard.press('Shift+ArrowLeft');
    await pick(app, app.locator('.swatch.fg'), GREEN);
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);

    // «bcd» selected, from the red «b»
    await textBack(app);
    await app.keyboard.press('Home');
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Shift+End');
    await expect.poll(async () => (await colors(app)).fg).toEqual(RED);
    await expect.poll(() => optionSwatches(app)).toEqual([RED]);
    // from the green «d» backwards to «c»: the first selected letter is «c»
    await app.keyboard.press('End');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.keyboard.press('Shift+ArrowLeft');
    await expect.poll(async () => (await colors(app)).fg).toEqual(GREEN);

    // «bcd» again: blue picked in the options paints all three, and is the foreground colour
    await app.keyboard.press('Home');
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Shift+End');
    await pick(app, app.locator('.opt-swatch').first(), BLUE);
    expect(await letterColors(app)).toEqual([RED, BLUE, BLUE, BLUE]);
    expect((await colors(app)).fg).toEqual(BLUE);
    await expect.poll(() => square(app, 'fg')).toEqual(BLUE);
    expect(await app.evaluate(editing)).toBe(true);
  });

  test('the colour the selection already shows, picked again, paints all the letters selected; the caret moving adds no History step', async ({ app }) => {
    await typed(app, 'abcd', RED);
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    // moving the caret around a text of one colour (the foreground follows it): nothing to keep in History
    await editAtStart(app);
    await app.keyboard.press('End');
    await app.keyboard.press('Home');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.app.tool.busy())).toBe(false);
    expect(await app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps);
    // nor picking the colour it already has (with only a caret: all of it, as it is)
    await editAtStart(app);
    await pick(app, app.locator('.swatch.fg'), RED);
    await textBack(app);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.app.tool.busy())).toBe(false);
    expect(await app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps);

    // «cd» green, then «bcd» selected from the red «b»: the foreground is red
    await editAtStart(app);
    await app.keyboard.press('End');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.keyboard.press('Shift+ArrowLeft');
    await pick(app, app.locator('.swatch.fg'), GREEN);
    await textBack(app);
    await app.keyboard.press('Home');
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('Shift+End');
    await expect.poll(async () => (await colors(app)).fg).toEqual(RED);
    // red picked in the toolbar: all three red
    await pick(app, app.locator('.swatch.fg'), RED);
    expect(await letterColors(app)).toEqual([RED, RED, RED, RED]);

    // «cd» green again, only the caret after the red «a»: red picked recolours the whole text, as the options do
    await textBack(app);
    await app.keyboard.press('End');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.keyboard.press('Shift+ArrowLeft');
    await pick(app, app.locator('.swatch.fg'), GREEN);
    await textBack(app);
    await app.keyboard.press('Home');
    await app.keyboard.press('ArrowRight');
    await expect.poll(async () => (await colors(app)).fg).toEqual(RED);
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);
    await pick(app, app.locator('.opt-swatch').first(), RED);
    expect(await letterColors(app)).toEqual([RED, RED, RED, RED]);

    // again with «cd» green, all selected (the foreground red): a new background colour changes no letter, the reset
    // button paints them all black
    await textBack(app);
    await app.keyboard.press('End');
    await app.keyboard.press('Shift+ArrowLeft');
    await app.keyboard.press('Shift+ArrowLeft');
    await pick(app, app.locator('.swatch.fg'), GREEN);
    await textBack(app);
    await app.keyboard.press('Home');
    await app.keyboard.press('Shift+End');
    await expect.poll(async () => (await colors(app)).fg).toEqual(RED);
    await app.evaluate(() => window.__photopane.setColors({ bg: [0, 0, 0] }));
    expect(await letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);
    await app.locator('.mini-btn.reset').click();
    await expect.poll(() => letterColors(app)).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]);
    // the whole editing, one step
    await textBack(app);
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps + 1);
  });

  // (the letters selected as the picker opened were bound to it: other letters selected meanwhile in the same edit were
  // not recoloured on OK, and the foreground colour went back to theirs in Chromium)
  for (const swatch of ['.swatch.fg', '.opt-swatch']) {
    test(`a colour picker opened (${swatch === '.opt-swatch' ? 'the Type options\' swatch' : 'the toolbar\'s square'}) while a text is edited recolours the letters selected in that edit at the time of OK`, async ({ app }) => {
      await typed(app, 'ABCD', RED);
      // «AB» selected, the picker opened
      await editAtStart(app);
      await app.keyboard.press('Home');
      await app.keyboard.press('Shift+ArrowRight');
      await app.keyboard.press('Shift+ArrowRight');
      await app.locator(swatch).first().click();
      const picker = app.locator('.dlg', { has: app.locator('.cp') });
      await expect(picker).toHaveCount(1);
      // (the picker takes the keyboard a moment after it opens: on a busy machine that came after the next click)
      await expect.poll(() => picker.evaluate(p => p.contains(document.activeElement))).toBe(true);
      // the text given the keyboard back through the options (the picker stays open), «CD» selected instead
      await app.locator('.optionsbar [title="Align left"], .optionsbar [data-tip="Align left"]').first().click();
      await textBack(app);
      await app.keyboard.press('End');
      await app.keyboard.press('Shift+ArrowLeft');
      await app.keyboard.press('Shift+ArrowLeft');
      const field = picker.locator('input[maxlength="7"]');
      await field.fill(hex(GREEN));
      await field.press('Tab');
      await picker.locator('.btn.primary').click();
      await expect(picker).toHaveCount(0);
      // «CD» green, «AB» red; the foreground colour is the one picked, and stays so
      await expect.poll(() => letterColors(app)).toEqual([RED, RED, GREEN, GREEN]);
      await textBack(app);
      expect((await colors(app)).fg).toEqual(GREEN);
      await expect.poll(() => square(app, 'fg')).toEqual(GREEN);
      // (the same edit goes on: «CD» still selected)
      expect(await app.evaluate(() => { const ta = document.activeElement as HTMLTextAreaElement; return [ta.selectionStart, ta.selectionEnd]; })).toEqual([2, 4]);
    });
  }

  // (the picker lets clicks through to the tabs and the Layers panel: OK recoloured the text edited by then, in another
  // picture, and finishing that edit left a step there)
  for (const swatch of ['.swatch.fg', '.opt-swatch']) {
    test(`a colour picker opened (${swatch === '.opt-swatch' ? 'the Type options\' swatch' : 'the toolbar\'s square'}) while a text is edited does not recolour a text edited in another picture by the time of OK`, async ({ app }) => {
      const tab = (n: string) => app.locator('.tab', { has: app.locator('.tab-name', { hasText: new RegExp(`^${n}( •)?$`) }) }).locator('.tab-name');
      const textColors = () => app.evaluate(() => Object.fromEntries(window.__photopane.app.docs.map(d => {
        const td = d.layers.find(l => l.kind === 'text')!.text!, runs = td.runs?.length ? td.runs : [{ len: td.text.length, s: { color: td.color } }];
        return [d.name, runs.flatMap(r => Array.from({ length: r.len }, () => [Math.round(r.s.color.r), Math.round(r.s.color.g), Math.round(r.s.color.b)]))];
      })));
      for (const [name, text] of [['A', 'Hello'], ['B', 'Hi']]) {
        await typed(app, text, RED);
        await app.evaluate(n => { window.__photopane.app.doc!.name = n; window.__photopane.app.update('all'); }, name);
      }
      await expect(tab('A')).toHaveCount(1);
      await tab('A').click();
      await expect.poll(() => app.evaluate(() => window.__photopane.document().name)).toBe('A');
      // «el» of A selected, the picker opened
      await editAtStart(app);
      await app.keyboard.press('Home');
      await app.keyboard.press('ArrowRight');
      await app.keyboard.press('Shift+ArrowRight');
      await app.keyboard.press('Shift+ArrowRight');
      await app.locator(swatch).first().click();
      const picker = app.locator('.dlg', { has: app.locator('.cp') });
      await expect(picker).toHaveCount(1);
      // B shown, its text edited (a double click on its thumbnail), the picker still open
      await tab('B').click();
      await expect.poll(() => app.evaluate(() => window.__photopane.document().name)).toBe('B');
      const thumb = app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Hi$/ }) }).locator('.lthumb');
      // (one command: two clicks of their own came more than the panel's 350 ms apart on a busy machine)
      await thumb.dblclick();
      await expect.poll(() => app.evaluate(() => window.__photopane.app.tool.busy())).toBe(true);
      const steps = await app.evaluate(() => window.__photopane.history().steps.length);
      const field = picker.locator('input[maxlength="7"]');
      await field.fill(hex(GREEN));
      await field.press('Tab');
      await picker.locator('.btn.primary').click();
      await expect(picker).toHaveCount(0);
      // neither text recoloured; finishing B's edit makes no step
      expect(await textColors()).toEqual({ A: Array(5).fill(RED), B: Array(2).fill(RED) });
      await textBack(app);
      await app.keyboard.press('Escape');
      await expect.poll(() => app.evaluate(() => window.__photopane.app.tool.busy())).toBe(false);
      expect(await app.evaluate(() => window.__photopane.history().steps.length)).toBe(steps);
      expect(await countNear(app, GREEN)).toBe(0);
    });
  }
});
