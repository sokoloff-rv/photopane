import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
const names = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => l.name));
/** The rows of the selected layers: the active one and the others selected with it. */
const selectedRows = (app: Page) => app.locator('.lrow.on, .lrow.sel').locator('.lrow-name').allTextContents();

async function threeLayers(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    await pp.addLayer({ name: 'One', fill: '#c00' });
    await pp.addLayer({ name: 'Two', fill: '#0c0' });
    await pp.addLayer({ name: 'Three', fill: '#00c' });
  });
}

test.describe('the Layers panel', () => {
  test('a right click on a row that is not selected, while others are, selects that layer alone', async ({ app }) => {
    await threeLayers(app);
    await row(app, 'One').click();
    await row(app, 'Two').click({ modifiers: ['ControlOrMeta'] });
    // (the rows are drawn again in the next frame)
    await expect.poll(async () => (await selectedRows(app)).sort()).toEqual(['One', 'Two']);
    await row(app, 'Three').click({ button: 'right' });
    await expect(app.locator('.ctx-menu')).toBeVisible();
    await expect.poll(() => selectedRows(app)).toEqual(['Three']);
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['Three']);
    await app.keyboard.press('Escape');
  });

  test('Delete Layer in the menu of one of two selected layers deletes both, as one step', async ({ app }) => {
    await threeLayers(app);
    await row(app, 'One').click();
    await row(app, 'Three').click({ modifiers: ['ControlOrMeta'] });
    const steps = await app.evaluate(() => window.__photopane.history().steps.length);
    // (on the selected layer that is not the active one)
    await row(app, 'One').click({ button: 'right' });
    await app.locator('.ctx-menu > .menu-item', { hasText: 'Delete Layer' }).click();
    await expect.poll(() => names(app)).toEqual(['Background', 'Two']);
    expect((await app.evaluate(() => window.__photopane.history().steps.length))).toBe(steps + 1);
    await app.keyboard.press('Control+z');
    await expect.poll(() => names(app)).toEqual(['Background', 'One', 'Two', 'Three']);
  });

  test('a layer renamed in its row is one History step and the picture is not drawn again', async ({ app }) => {
    await threeLayers(app);
    const drawn = await app.evaluate(() => window.__photopane.app.doc!.version);
    // a double click on the name, its two clicks in one go: the panel takes two clicks within 350 ms for one, and on a
    // busy machine more than that can pass between two clicks sent one after the other
    await row(app, 'Two').locator('.lrow-name').evaluate(e => {
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail }));
    });
    const input = app.locator('.lrow input.text-input');
    await expect(input).toBeFocused();
    // the panel drawn again (as the first click asked, making the layer the active one) keeps the field
    await app.evaluate(() => window.__photopane.settle());
    await expect(input).toBeFocused();
    await app.evaluate(() => window.__photopane.app.layersPanel.render());
    await expect(input).toBeFocused();
    await input.fill('Sky');
    await input.press('Enter');
    await expect(row(app, 'Sky')).toHaveCount(1);
    expect(await names(app)).toEqual(['Background', 'One', 'Sky', 'Three']);
    expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('h.rename');
    // (a name changes nothing in the picture: putting a large one together again took most of a second)
    expect(await app.evaluate(() => window.__photopane.app.doc!.version)).toBe(drawn);
    await app.keyboard.press('Control+z');
    await expect(row(app, 'Two')).toHaveCount(1);
  });

  // (the panel is drawn anew after each change, and the control lost the keyboard: the first arrow key changed the
  // opacity, the next ones moved the layer, a pixel and a step each)
  test('arrow keys one after another go on changing the opacity, on its slider too, and the blend mode; the layer stays where it is', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100 });
      await pp.addLayer({ name: 'Mark', x: 40, y: 20, width: 80, height: 40, fill: '#3366cc' });
      await pp.setTool('move');
    });
    const top = app.locator('.layers-top'), input = top.locator('.num-input'), range = top.locator('input.range'), blend = top.locator('.blend-select');
    const settle = () => app.evaluate(() => window.__photopane.settle());
    const state = async () => { await settle(); return app.evaluate(() => { const l = window.__photopane.layer(); return { opacity: Math.round(l.opacity * 100), blend: l.blend, at: [l.x, l.y], step: window.__photopane.history().index }; }); };
    const modes = await blend.locator('option:not(:disabled)').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
    let { step } = await state(), opacity = 100, mode = modes.indexOf('normal');
    const expectNow = async (what: string) => expect(await state(), what).toEqual({ opacity, blend: modes[mode], at: [40, 20], step });

    await input.click();
    for (let i = 0; i < 3; i++) { await app.keyboard.press('ArrowDown'); opacity--; step++; await expectNow(`down ${i}`); await expect(input).toBeFocused(); }
    // (quicker than the panel is drawn)
    await app.evaluate(() => { for (let i = 0; i < 2; i++) for (const type of ['keydown', 'keyup']) document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    opacity -= 2; step += 2;
    await expectNow('two at once');
    for (let i = 0; i < 6; i++) await app.keyboard.down('ArrowDown');
    await app.keyboard.up('ArrowDown');
    opacity -= 6; step++;
    await expectNow('held down');
    // (typing goes on at the end of the number: the caret was at its beginning, and 50 came out as 5089)
    for (let i = 0; i < 2; i++) await app.keyboard.press('Backspace');
    await app.keyboard.type('50');
    await app.keyboard.press('Enter');
    opacity = 50; step++;
    await expectNow('typed after the arrow keys');
    await input.click();

    await top.locator('.num-arrow').click();
    await input.focus();
    await app.keyboard.press('Tab');
    for (let i = 0; i < 3; i++) { await app.keyboard.press('ArrowLeft'); opacity--; step++; await expectNow(`the slider, left ${i}`); await expect(range).toBeFocused(); }
    for (let i = 0; i < 6; i++) await app.keyboard.down('ArrowRight');
    await app.keyboard.up('ArrowRight');
    opacity += 6; step++;
    await expectNow('the slider, held down');
    await expect(range).toBeFocused();

    // a number typed and left with Shift+Tab for the list: the panel is drawn anew under it, and the list has the keys
    await input.click();
    await app.keyboard.press('Control+a');
    await app.keyboard.type('70');
    await app.keyboard.press('Shift+Tab');
    opacity = 70; step++;
    await expectNow('typed, Shift+Tab');
    for (let i = 0; i < 2; i++) { await app.keyboard.press('ArrowDown'); mode++; step++; await expectNow(`the list after it, ${i}`); }
    await blend.focus();
    for (let i = 0; i < 3; i++) { await app.keyboard.press('ArrowDown'); mode++; step++; await expectNow(`blend mode ${i}`); await expect(blend).toBeFocused(); }
    for (let i = 0; i < 6; i++) await app.keyboard.down('ArrowDown');
    await app.keyboard.up('ArrowDown');
    mode++; step++;
    await expectNow('blend mode, held down');

    // (Shift+Tab held down goes on past the list)
    await input.focus();
    await app.keyboard.down('Shift');
    for (let i = 0; i < 3; i++) await app.keyboard.down('Tab');
    await app.keyboard.up('Tab');
    await app.keyboard.up('Shift');
    await expect(blend).not.toBeFocused();
    await expectNow('Shift+Tab held down');
  });

  test('the controls at its top take the keyboard back from nothing else: not from a field gone to, nor after Enter or a mode chosen with the mouse', async ({ app }) => {
    await threeLayers(app);
    await app.evaluate(() => window.__photopane.setTool('brush'));
    const input = app.locator('.layers-top .num-input'), blend = app.locator('.layers-top .blend-select'), size = app.locator('.optionsbar .num-input').first();
    const settle = () => app.evaluate(() => window.__photopane.settle());
    const step = () => app.evaluate(() => window.__photopane.history().index);
    const n = await step();
    // left for another field with the key still down: that makes the step, and the panel is drawn anew
    await input.click();
    await app.keyboard.down('ArrowDown');
    await size.click();
    await settle();
    await expect(size).toBeFocused();
    await app.keyboard.up('ArrowDown');
    expect(await step()).toBe(n + 1);
    await expect(size).toBeFocused();
    // entered
    await input.fill('50');
    await input.press('Enter');
    await settle();
    expect(await step()).toBe(n + 2);
    await app.keyboard.press('Control+z');
    await expect.poll(step).toBe(n + 1);
    // chosen with a key, then with the mouse (Esc closes the drop-down; the choice itself is made by the test)
    await blend.focus();
    await app.keyboard.press('ArrowDown');
    await settle();
    await expect(blend).toBeFocused();
    await blend.click();
    await app.keyboard.press('Escape');
    await blend.selectOption('multiply');
    await settle();
    expect(await app.evaluate(() => window.__photopane.layer().blend)).toBe('multiply');
    await expect(blend).not.toBeFocused();
    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.layer().blend)).not.toBe('multiply');
    // a change made elsewhere, by a button that leaves the keyboard where it is (Italic): the keys are the editor's then
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = new pp.internals.Layer('text', 'Words');
      l.text = { text: 'Words', font: 'Arial', size: 12, ax: 5, ay: 5, color: { r: 0, g: 0, b: 0 }, bold: false, italic: false, underline: false, align: 'left', leading: 1.2, tracking: 0, box: null };
      d.add(l);
      await pp.setTool('text');
      pp.app.commit('h.text');
      await pp.settle();
    });
    for (const control of [input, blend]) {
      await app.evaluate(() => window.__photopane.setTool('text'));
      await control.focus();
      await app.keyboard.press('ArrowDown');
      await settle();
      await expect(control).toBeFocused();
      await app.locator('.optionsbar .seg-btn').first().click();
      await settle();
      await expect(app.locator('.layers-top :focus')).toHaveCount(0);
      await app.keyboard.press('v');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('move');
    }
  });
});
