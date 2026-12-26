import { test, expect, dialog, quartersFile } from './helpers';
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

/*
 * The step made by the press itself (it leaves a field typed in) drew the list anew between the press and the release,
 * and the click was lost with the row it was on.
 */
test.describe('one click in the Layers panel, right after something typed and not entered', () => {
  /** Two text layers and a plain one, «Second» chosen, the Type tool in hand, nothing edited. */
  async function build(app: Page) {
    await app.evaluate(async () => {
      const pp = window.__photopane, { Layer } = pp.internals;
      await pp.newDocument({ width: 400, height: 240 });
      await pp.addLayer({ name: 'Plain', x: 20, y: 160, width: 60, height: 40, fill: '#3366cc' });
      const d = pp.app.doc!;
      await pp.setTool('text');
      for (const [name, ay] of [['First', 20], ['Second', 90]] as const) {
        const l = new Layer('text', name);
        l.text = { text: name, font: 'Arial', size: 30, ax: 20, ay, color: { r: 20, g: 30, b: 120 }, bold: false, italic: false, underline: false, align: 'left', leading: 1.2, tracking: 0, box: null };
        d.add(l);
        (pp.app.tool as unknown as { edit: (l: unknown) => void }).edit(l);
        pp.app.tool.cancel();
      }
      pp.app.commit('h.text');
      pp.app.update('all');
      await pp.settle();
    });
  }
  const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
  const size = (app: Page) => app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: /^Size$/ }) }).locator('.num-input');
  const opacity = (app: Page) => app.locator('.layers-top .num-input');
  const now = (app: Page) => app.evaluate(() => {
    const pp = window.__photopane, d = pp.app.doc!;
    return { chosen: d.active!.name, sizes: Object.fromEntries(d.layers.filter(l => l.text).map(l => [l.name, l.text!.size])), step: pp.history().index, names: d.layers.map(l => l.name) };
  });
  /** The mouse pressed there and held for some frames, as a hand does (what the press asked for is drawn meanwhile), and let go. */
  async function press(app: Page, at: ReturnType<Page['locator']>) {
    const b = (await at.boundingBox())!;
    await app.mouse.move(b.x + Math.min(20, b.width / 2), b.y + b.height / 2);
    await app.mouse.down();
    await settle(app);
  }
  async function click(app: Page, at: ReturnType<Page['locator']>) { await press(app, at); await app.mouse.up(); await settle(app); }

  test('on another row: the size typed is taken by the layer it was typed for, and the row\'s layer is chosen', async ({ app }) => {
    await build(app);
    const { step } = await now(app);
    await size(app).fill('64');
    await click(app, row(app, 'First').locator('.lrow-name'));
    expect(await now(app)).toMatchObject({ chosen: 'First', sizes: { First: 30, Second: 64 }, step: step + 1 });
    await expect(row(app, 'First')).toHaveClass(/\bon\b/);
    await expect(size(app)).toHaveValue('30.0');
    // the opacity typed in the panel itself
    await opacity(app).fill('40');
    await click(app, row(app, 'Plain').locator('.lthumb').first());
    expect(await now(app)).toMatchObject({ chosen: 'Plain', step: step + 2 });
    expect(await app.evaluate(() => window.__photopane.layers().map(l => `${l.name} ${l.opacity}`))).toEqual(['Background 1', 'Plain 1', 'First 0.4', 'Second 1']);
    await expect(opacity(app)).toHaveValue('100');
  });

  test('on a button under the list, an eye, or another row while a name is typed: each does what it does, with what was typed taken first', async ({ app }) => {
    await build(app);
    const { step } = await now(app);
    await size(app).fill('64');
    await click(app, app.locator('.layers-bottom button[data-tip="Duplicate layer"]'));
    expect(await now(app)).toMatchObject({ chosen: 'Second copy', sizes: { Second: 64, 'Second copy': 64 }, step: step + 2 });
    await size(app).fill('20');
    await click(app, row(app, 'Plain').locator('.lrow-eye'));
    expect(await now(app)).toMatchObject({ chosen: 'Second copy', sizes: { Second: 64, 'Second copy': 20 }, step: step + 4 });
    expect(await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Plain')!.visible)).toBe(false);
    await row(app, 'First').locator('.lrow-name').evaluate(e => {
      const r = e.getBoundingClientRect();
      for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5, detail }));
    });
    await settle(app);
    await app.locator('.lrow input.text-input').fill('Title');
    await click(app, row(app, 'Second').locator('.lrow-name'));
    expect(await now(app)).toMatchObject({ chosen: 'Second', names: ['Background', 'Plain', 'Title', 'Second', 'Second copy'], step: step + 5 });
    await expect(row(app, 'Title')).toHaveCount(1);
  });

  const layer = (app: Page) => app.evaluate(() => { const l = window.__photopane.layer(); return { name: l.name, text: l.text, opacity: l.opacity, locked: l.lockAlpha, busy: window.__photopane.tool().busy }; });
  /** Another name typed for this layer in its row, and not entered. */
  async function rename(app: Page, from: string, to: string) {
    await row(app, from).locator('.lrow-name').evaluate(e => {
      const r = e.getBoundingClientRect();
      for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5, detail }));
    });
    await settle(app);
    await app.locator('.lrow input.text-input').fill(to);
  }

  // (it went nowhere, or into the text itself)
  test('in the Opacity field: what is typed next is the opacity', async ({ app }) => {
    await build(app);
    const { step } = await now(app);
    const type = async (n: string) => { await expect(opacity(app)).toBeFocused(); await app.keyboard.press('Control+a'); await app.keyboard.type(n); await app.keyboard.press('Enter'); await settle(app); };
    await size(app).fill('64');
    await click(app, opacity(app));
    await type('50');
    expect(await layer(app)).toEqual({ name: 'Second', text: 'Second', opacity: 0.5, locked: false, busy: false });
    expect(await now(app)).toMatchObject({ sizes: { First: 30, Second: 64 }, step: step + 2 });
    await rename(app, 'Second', 'Title');
    await click(app, opacity(app));
    await type('70');
    expect(await layer(app)).toEqual({ name: 'Title', text: 'Second', opacity: 0.7, locked: false, busy: false });
    expect((await now(app)).step).toBe(step + 4);
  });

  test('on the lock, on the arrow of the opacity or on the list of blend modes: it locks, the slider opens, the list stays', async ({ app }) => {
    await build(app);
    const { step } = await now(app);
    const lock = app.locator('.layers-top button.toggle'), slider = app.locator('.layers-top input.range'), blend = app.locator('.layers-top .blend-select');
    await size(app).fill('40');
    await click(app, lock);
    expect((await layer(app)).locked).toBe(true);
    await expect(lock).toHaveClass(/\bon\b/);
    expect(await now(app)).toMatchObject({ sizes: { Second: 40 }, step: step + 2 });
    await rename(app, 'Second', 'Title');
    await click(app, lock);
    expect(await layer(app)).toMatchObject({ name: 'Title', locked: false });

    await size(app).fill('44');
    await click(app, app.locator('.layers-top .num-arrow'));
    await expect(slider).toBeVisible();
    await click(app, app.locator('.layers-top .num-arrow'));
    await expect(slider).toBeHidden();

    // (the drop-down is the browser's: gone with its list, were the list drawn anew)
    await size(app).fill('48');
    const list = (await blend.elementHandle())!;
    await click(app, blend);
    expect(await list.evaluate(e => e.isConnected && document.activeElement === e)).toBe(true);
    await app.keyboard.press('Escape');
    expect(await now(app)).toMatchObject({ sizes: { Title: 48 }, step: step + 6 });
  });

  // (the top shows the opacity itself: it was drawn anew for it under the press that left the field)
  test('after the Opacity itself: one click on the lock locks, on the arrow opens the slider, which can be dragged, on the list opens it; several layers too', async ({ app }) => {
    await build(app);
    let { step } = await now(app);
    const lock = app.locator('.layers-top button.toggle'), slider = app.locator('.layers-top input.range'), arrow = app.locator('.layers-top .num-arrow'), blend = app.locator('.layers-top .blend-select');
    const undo = async () => { await app.keyboard.press('Control+z'); await settle(app); };
    await opacity(app).fill('40');
    await click(app, lock);
    expect(await layer(app)).toMatchObject({ opacity: 0.4, locked: true });
    await expect(lock).toHaveClass(/\bon\b/);
    await expect(opacity(app)).toHaveValue('40');
    expect((await now(app)).step).toBe(step += 2);

    await opacity(app).fill('50');
    await click(app, arrow);
    await expect(slider).toBeVisible();
    await expect(slider).toHaveValue('50');
    expect((await now(app)).step).toBe(step += 1);
    // (dragged and let go, it closes)
    const b = (await slider.boundingBox())!;
    await app.mouse.move(b.x + b.width * 0.6, b.y + b.height / 2);
    await app.mouse.down();
    await settle(app);
    await expect(slider).toBeVisible();
    await app.mouse.move(b.x + b.width * 0.2, b.y + b.height / 2, { steps: 4 });
    await app.mouse.up();
    await settle(app);
    await expect(slider).toBeHidden();
    expect((await now(app)).step).toBe(step += 1);
    const slid = (await layer(app)).opacity;
    expect(slid).toBeLessThan(0.4);
    await expect(opacity(app)).toHaveValue(String(Math.round(slid * 100)));

    await opacity(app).fill('70');
    const list = (await blend.elementHandle())!;
    await click(app, blend);
    expect(await list.evaluate(e => e.isConnected && document.activeElement === e)).toBe(true);
    await app.keyboard.press('Escape');
    await blend.selectOption('multiply');
    await settle(app);
    expect(await app.evaluate(() => { const l = window.__photopane.layer(); return [l.blend, l.opacity]; })).toEqual(['multiply', 0.7]);
    expect((await now(app)).step).toBe(step += 2);
    await undo();
    await expect(blend).toHaveValue('normal');
    await expect(opacity(app)).toHaveValue('70');
    await undo();
    await expect(opacity(app)).toHaveValue(String(Math.round(slid * 100)));

    // (dragged by its label, the panel drawn anew in the middle of it: the field in its place shows what came of it)
    const from = (await app.locator('.layers-top .num-label').boundingBox())!;
    await app.mouse.move(from.x + 20, from.y + 5);
    await app.mouse.down();
    await app.mouse.move(from.x + 40, from.y + 5, { steps: 2 });
    await app.evaluate(() => window.__photopane.app.update('layers'));
    await settle(app);
    await app.mouse.move(from.x + 60, from.y + 5, { steps: 2 });
    await app.mouse.up();
    await settle(app);
    expect((await layer(app)).opacity).toBeGreaterThan(slid + 0.3);
    await expect(opacity(app)).toHaveValue(String(Math.round((await layer(app)).opacity * 100)));
    await undo();

    // two layers of different opacity («—»): what is typed goes to both, and so does the lock
    await click(app, lock);
    expect((await layer(app)).locked).toBe(false);
    await row(app, 'First').locator('.lrow-name').click({ modifiers: ['ControlOrMeta'] });
    await settle(app);
    await expect(opacity(app)).toHaveValue('');
    await expect(opacity(app)).toHaveAttribute('placeholder', '—');
    await opacity(app).fill('30');
    await click(app, lock);
    const both = () => app.evaluate(() => window.__photopane.layers().filter(l => l.name !== 'Background' && l.name !== 'Plain').map(l => [l.opacity, l.lockAlpha]));
    expect(await both()).toEqual([[0.3, true], [0.3, true]]);
    await expect(lock).toHaveClass(/\bon\b/);
    await expect(opacity(app)).toHaveValue('30');
    await undo();
    expect(await both()).toEqual([[0.3, false], [0.3, false]]);
    await expect(lock).not.toHaveClass(/\bon\b/);
    await expect(opacity(app)).toHaveValue('30');
    await undo();
    expect(await both()).toEqual([[1, false], [slid, false]]);
    await expect(opacity(app)).toHaveValue('');
    await expect(opacity(app)).toHaveAttribute('placeholder', '—');
  });

  // (the name went with its row as another document was shown, and with the window as it closed)
  test('a name typed stays with its document, as one step to be saved, whatever shows another one or closes it; Esc drops it', async ({ app }) => {
    test.setTimeout(120_000);   // (eight goes)
    const file = await quartersFile(app, 40, 30);
    const cancel = () => dialog(app, 'PhotoPane').getByRole('button', { name: 'Cancel', exact: true }).click();
    const otherTab = () => app.locator('.tab').nth(1).click({ position: { x: 12, y: 12 } });
    const ways: [string, () => Promise<unknown>][] = [
      ['a click on another tab', otherTab],
      ['the empty tab', () => app.locator('.tab-add').click()],
      ['a file opened by the system', () => app.evaluate(b => window.__photopane.openFile(b, 'photo.png'), file)],
      ['the other pane of Compare', async () => {
        const b = (await app.locator('.viewport:not(.pane-active)').boundingBox())!;
        await app.mouse.click(b.x + b.width - 30, b.y + b.height - 30);
      }],
      ['its cross', async () => { await app.locator('.tab .tab-x').first().click(); await cancel(); }],
      ['Close in the menu of a Mac', async () => { await app.evaluate(() => { void window.__photopane.run('close'); }); await cancel(); }],
      ['the window closing', async () => { await app.evaluate(() => { void window.__photopane.closeWindow(); }); await cancel(); }],
      ['the page closing', async () => { expect(await app.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(false); }],
    ];
    const state = () => app.evaluate(() => window.__photopane.app.docs.slice(0, 2).map(d => ({ names: d.layers.map(l => l.name), dirty: d.dirty, step: d.history.index, last: d.history.entries.at(-1)!.label })));
    const first = () => app.evaluate(async () => { const a = window.__photopane.app; a.setDoc(a.docs[0]); await window.__photopane.settle(); });
    for (const [what, go] of ways) {
      await app.evaluate(() => window.__photopane.closeAll());
      await build(app);
      if (what.includes('Compare')) await app.evaluate(async () => { await window.__photopane.run('compare'); await window.__photopane.settle(); });
      else { await build(app); await first(); }
      await app.evaluate(() => { for (const d of window.__photopane.app.docs) d.dirty = false; });
      const { step } = await now(app), [, other] = await state();
      await rename(app, 'Second', 'Title');
      await go();
      await settle(app);
      expect(await state(), what).toEqual([{ names: ['Background', 'Plain', 'First', 'Title'], dirty: true, step: step + 1, last: 'h.rename' }, other]);
      await first();
      await expect(row(app, 'Title'), what).toHaveCount(1);
      await expect(app.locator('.lrow input')).toHaveCount(0);
      await app.keyboard.press('Control+z');
      await expect(row(app, 'Second'), what).toHaveCount(1);
    }
    await app.evaluate(() => { window.__photopane.app.doc!.dirty = false; });
    const was = await state();
    await rename(app, 'Second', 'Other');
    await app.keyboard.press('Escape');
    await otherTab();
    await settle(app);
    expect(await state()).toEqual(was);
  });

  test('on a row that is then dragged: the layer is moved in the list, which shows it, and the size typed is taken', async ({ app }) => {
    await build(app);
    await size(app).fill('64');
    const to = (await row(app, 'Second').boundingBox())!;
    await press(app, row(app, 'Plain').locator('.lrow-name'));
    await app.mouse.move(to.x + 60, to.y + to.height - 8, { steps: 4 });
    // (longer than a press is waited for: a row being dragged stays all the same)
    await app.waitForTimeout(1300);
    await expect(row(app, 'Plain')).toHaveCount(1);
    // (onto its upper part, moved a little there: the browser takes a moment to see what the row is over)
    for (const dx of [40, 60, 64]) { await app.mouse.move(to.x + dx, to.y + to.height * 0.25); await app.waitForTimeout(50); }
    await app.mouse.up();
    await expect.poll(async () => (await now(app)).names).toEqual(['Background', 'First', 'Second', 'Plain']);
    await expect.poll(() => app.locator('.lrow-name').allTextContents()).toEqual(['Plain', 'Second', 'First', 'Background']);
    expect((await now(app)).sizes).toEqual({ First: 30, Second: 64 });
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.dragging)).toBe(false);
    await click(app, row(app, 'First').locator('.lrow-name'));
    expect((await now(app)).chosen).toBe('First');
  });
});

test.describe('a press in the Layers panel whose end does not come', () => {
  const shown = (app: Page) => app.locator('.lrow-name').allTextContents();
  /** A press on a row (its end left out), and a layer added meanwhile, which the list does not show yet. */
  async function pressed(app: Page, name: string, o: { drag?: boolean } = {}) {
    await app.evaluate(async ([name, drag]) => {
      const pp = window.__photopane, d = pp.app.doc!;
      const at = [...document.querySelectorAll('.lrow-name')].find(e => e.textContent === 'One')!;
      at.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, isPrimary: true }));
      d.add(new pp.internals.Layer('raster', name as string));
      pp.app.update('layers');
      pp.app.flushPending();
      if (drag) {
        at.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() }));
        at.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));
      }
    }, [name, !!o.drag] as const);
    expect(await shown(app)).not.toContain(name);
  }
  /** Whether the list shows it now, with nothing but frames in between. */
  const now = async (app: Page, name: string) => { await app.evaluate(() => { window.__photopane.app.flushPending(); }); return (await shown(app)).includes(name); };

  test('does not freeze it: it is drawn with the first sign that the press is over, and after a second with none', async ({ app }) => {
    await threeLayers(app);
    const signs: [string, () => Promise<unknown>][] = [
      ['taken to scroll with a finger', () => app.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')))],
      ['the window left', () => app.evaluate(() => window.dispatchEvent(new Event('blur')))],
      ['a move with no button held', () => app.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 0 })))],
      ['another press', () => app.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, buttons: 1 })))],
      ['let go elsewhere', () => app.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })))],
    ];
    for (const [what, sign] of signs) {
      await pressed(app, what);
      await sign();
      expect(await now(app, what), what).toBe(true);
    }
    // nothing at all, and the button still down for the page: not longer than a second
    await pressed(app, 'nothing');
    const t = Date.now();
    await expect.poll(() => shown(app), { timeout: 5000 }).toContain('nothing');
    test.info().annotations.push({ type: 'waited', description: `${Date.now() - t} ms` });
    await app.evaluate(() => { const pp = window.__photopane; pp.app.doc!.add(new pp.internals.Layer('raster', 'later')); pp.app.update('layers'); });
    expect(await now(app, 'later'), 'and what comes after is not waited with').toBe(true);

    // a row dragged by the browser waits for the end of the drag, however long; without one, for the next move
    await pressed(app, 'dragged', { drag: true });
    await app.waitForTimeout(1300);
    expect(await now(app, 'dragged')).toBe(false);
    await app.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 0 })));
    expect(await now(app, 'dragged')).toBe(true);
    await pressed(app, 'dragged on', { drag: true });
    await app.evaluate(() => [...document.querySelectorAll('.lrow')].at(-1)!.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
    expect(await now(app, 'dragged on')).toBe(true);

    // another picture shown during a press: its layers are there at once
    await pressed(app, 'old picture');
    await app.evaluate(() => window.__photopane.newDocument({ width: 20, height: 20 }));
    expect(await shown(app)).toEqual(['Background']);
  });
});

test.describe('the controls at the top of the Layers panel', () => {
  // (the panel went by what it had been drawn for, not by what was set in the field since)
  test('the Opacity shows what the layer has, though what was set in it came to nothing: a transform that asks first, an Undo before the next frame', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane, { Layer } = pp.internals;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      const d = pp.app.doc!, g = new Layer('group', 'G'), l = new Layer('text', 'T');
      l.text = { text: 'Word', font: 'Arial', size: 60, ax: 100, ay: 100, color: { r: 0, g: 0, b: 0 }, bold: false, italic: false, underline: false, align: 'left', leading: 1.2, tracking: 0, box: null };
      d.root.children.push(g); g.parent = d.root;
      g.children.push(l); l.parent = g;
      // (edited and finished: drawn)
      await pp.setTool('text');
      (pp.app.tool as unknown as { edit: (l: unknown) => void }).edit(l);
      await pp.setTool('move');
      d.setActive(g);
      pp.app.commit('h.newLayer');
      pp.app.update('all');
      await pp.settle();
    });
    const field = app.locator('.layers-top .num-field'), input = field.locator('.num-input');
    const opacity = () => app.evaluate(async () => { const pp = window.__photopane; await pp.settle(); return Math.round(pp.app.doc!.active!.opacity * 100); });
    const question = app.locator('.dlg', { hasText: 'rasterize' });
    for (const [answer, transforming] of [['Cancel', true], ['Rasterize', false]] as const) {
      if (answer === 'Cancel') {
        await app.keyboard.press('Control+t');
        // (a corner pulled with Ctrl: a distortion, which a text takes only as pixels)
        const c = await app.evaluate(() => { const pp = window.__photopane, q = (pp.app.tool as unknown as { quad: { x: number; y: number }[] }).quad[2]; return pp.toScreen(q.x, q.y); });
        await app.keyboard.down('Control');
        await app.mouse.move(c.x, c.y);
        await app.mouse.down();
        await app.mouse.move(c.x + 40, c.y + 25, { steps: 4 });
        await app.mouse.up();
        await app.keyboard.up('Control');
      }
      await input.click();
      await input.fill('50');
      await app.keyboard.press('Enter');
      await expect(question).toBeVisible();
      await question.getByRole('button', { name: answer, exact: true }).click();
      await expect(question).toHaveCount(0);
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id === 'transform')).toBe(transforming);
      expect(await opacity(), answer).toBe(100);
      await expect(input, answer).toHaveValue('100');
    }

    // (no frame between the slider let go and Ctrl+Z)
    await field.locator('.num-arrow').click();
    const b = (await field.locator('input.range').boundingBox())!, y = b.y + b.height / 2;
    await app.mouse.move(b.x + b.width - 7, y);
    await app.mouse.down();
    await app.mouse.move(b.x + b.width * 0.4, y, { steps: 4 });
    expect(await opacity()).toBeLessThan(60);
    await app.evaluate(() => { const w = window as unknown as { __raf: typeof requestAnimationFrame; __held: FrameRequestCallback[] }; w.__held = []; w.__raf = window.requestAnimationFrame; window.requestAnimationFrame = f => w.__held.push(f); });
    await app.mouse.up();
    await app.keyboard.press('Control+z');
    await app.evaluate(() => { const w = window as unknown as { __raf: typeof requestAnimationFrame; __held: FrameRequestCallback[] }; window.requestAnimationFrame = w.__raf; for (const f of w.__held) f(performance.now()); });
    expect(await opacity()).toBe(100);
    await expect(input).toHaveValue('100');
  });

  // (it stayed in the first picture with no step and no mark of a change)
  for (const by of ['its slider', 'its label'] as const) test(`dragged by ${by} while another file opens: what was set by then is a step of the picture it was set in, the new one is left as it is`, async ({ app }) => {
    const file = await quartersFile(app, 80, 60);
    await threeLayers(app);
    await row(app, 'Two').click({ modifiers: ['ControlOrMeta'] });
    await app.evaluate(async () => { await window.__photopane.settle(); window.__photopane.app.doc!.dirty = false; });
    const field = app.locator('.layers-top .num-field');
    const state = () => app.evaluate(async () => {
      await window.__photopane.settle();
      return window.__photopane.app.docs.map(d => ({ opacities: d.layers.map(l => Math.round(l.opacity * 100)), dirty: d.dirty, steps: d.history.entries.map(e => e.label), step: d.history.index }));
    });
    const [was] = await state();
    if (by === 'its slider') await field.locator('.num-arrow').click();
    const b = (await field.locator(by === 'its slider' ? 'input.range' : '.num-label').boundingBox())!, x = b.x + b.width - 7, y = b.y + b.height / 2;
    await app.mouse.move(x, y);
    await app.mouse.down();
    await app.mouse.move(x - 30, y, { steps: 4 });
    const set = (await state())[0].opacities[3];
    expect(set).toBeLessThan(90);
    await app.evaluate(b => window.__photopane.openFile(b, 'photo.png'), file);
    // (let go where it is, or dragged on)
    if (by === 'its slider') await app.mouse.move(x - 60, y, { steps: 4 });
    await app.mouse.up();
    const opened = { opacities: [100], dirty: false, steps: ['h.open'], step: 0 };
    expect(await state()).toEqual([{ opacities: [100, 100, set, set], dirty: true, steps: [...was.steps, 'h.layerProps'], step: was.step + 1 }, opened]);
    await expect(field.locator('.num-input')).toHaveValue('100');
    await app.locator('.tab').first().click({ position: { x: 12, y: 12 } });
    await expect(field.locator('.num-input')).toHaveValue(String(set));
    await app.keyboard.press('Control+z');
    await expect.poll(state).toEqual([{ ...was, dirty: true, steps: [...was.steps, 'h.layerProps'] }, opened]);
    await expect(field.locator('.num-input')).toHaveValue('100');
  });
});
