import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

/*
 * While a text is edited the keys are typed in it, whatever was clicked meanwhile that is no field (a slider's arrow, a
 * ruler, a layer's eye) and whatever field was left: a letter chooses no tool, D and X change no colours, Esc and
 * Ctrl+Enter finish the edit. A field, a control reached with Tab and an open window keep their keys.
 */

const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const field = (app: Page, label: string) => app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: new RegExp(`^${label}$`) }) });
const inText = (app: Page) => expect(app.locator('.text-input-proxy')).toBeFocused();
/** The text, whether it is still being edited, the tool in hand and the two colours. */
const state = (app: Page) => app.evaluate(async () => {
  const pp = window.__photopane, hex = (c: { r: number; g: number; b: number }) => [c.r, c.g, c.b].join();
  await pp.settle();
  return { text: pp.layer().text, edited: pp.tool().busy, tool: pp.tool().id, colors: [hex(pp.app.fg), hex(pp.app.bg)] };
});

/** A picture with a layer «A», the rulers on, and a text typed on it, still being edited. */
async function typing(app: Page, text = 'Hello') {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
    const a = await pp.addLayer({ name: 'A', x: 300, y: 20, width: 60, height: 60, fill: '#30a050' });
    await pp.setLayer(a.id, { effects: { stroke: [{ enabled: true, size: 4 }] } });
    if (!pp.app.settings.rulers) await pp.run('rulers');
    pp.app.setColor('fg', { r: 200, g: 40, b: 40 });
    pp.app.setColor('bg', { r: 30, g: 60, b: 90 });
    await pp.setTool('text', { size: 40, font: 'Arial' });
  });
  const p = await app.evaluate(() => window.__photopane.toScreen(60, 150));
  await app.mouse.click(p.x, p.y);
  await inText(app);
  await app.keyboard.type(text);
  await expect.poll(async () => (await state(app)).text).toBe(text);
}

/** What takes the keyboard from the text and is no field, or is a field left since. */
const CLICKS: [string, (app: Page) => Promise<unknown>][] = [
  ['the slider of the Size field opened', app => field(app, 'Size').locator('.num-arrow').click()],
  ['the slider opened, dragged, and closed by its arrow', async app => {
    await field(app, 'Size').locator('.num-arrow').click();
    const b = (await field(app, 'Size').locator('input.range').boundingBox())!;
    await app.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await app.mouse.down();
    await app.mouse.move(b.x + b.width * 0.4, b.y + b.height / 2, { steps: 3 });
    await app.mouse.up();
    await field(app, 'Size').locator('.num-arrow').click();
    await expect(app.locator('.num-field.open')).toHaveCount(0);
  }],
  ['the list of Leading opened and closed', async app => { for (let i = 0; i < 2; i++) await field(app, 'Leading').locator('.num-arrow').click(); }],
  ['a guide drawn from a ruler', async app => {
    const b = (await app.evaluate(() => { const r = window.__photopane.app.viewport.el.getBoundingClientRect(); return { x: r.x, y: r.y }; }));
    const to = await app.evaluate(() => window.__photopane.toScreen(200, 40));
    await app.mouse.move(b.x + 8, to.y);
    await app.mouse.down();
    await app.mouse.move(to.x, to.y, { steps: 4 });
    await app.mouse.up();
    expect((await app.evaluate(() => window.__photopane.document())).guides.v).toHaveLength(1);
  }],
  ['the eye of another layer', app => app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^A$/ }) }).locator('.lrow-eye').click()],
  ['its own layer\'s row', app => app.locator('.layers-list .lrow.active .lrow-name, .layers-list .lrow.on .lrow-name').first().click()],
  ['the head of a panel', app => app.locator('.panel.hist .panel-head').click({ position: { x: 20, y: 10 } })],
  ['an opacity typed in the Layers panel, and Enter', async app => { await app.locator('.layers-top .num-input').fill('60'); await app.keyboard.press('Enter'); }],
  // (a native list: chosen in it as the mouse does, its press seen by the page and its choice)
  ['a blend mode chosen with the mouse', async app => {
    const list = app.locator('.layers-top .blend-select');
    await list.dispatchEvent('pointerdown');
    await list.focus();
    await list.selectOption('multiply');
  }],
  ['a zoom typed, and Enter', async app => { await app.locator('.zoom-input').fill('90'); await app.keyboard.press('Enter'); }],
];

test.describe('the keyboard while a text is edited', () => {
  test('whatever is clicked that is no field, or left, the next letters are typed in the text', async ({ app }) => {
    await typing(app);
    const { colors } = await state(app);
    let text = 'Hello';
    for (const [what, go] of CLICKS) {
      await go(app);
      await settle(app);
      await inText(app);
      await app.keyboard.type('Dx b');
      text += 'Dx b';
      expect(await state(app), what).toEqual({ text, edited: true, tool: 'text', colors });
    }
    // (the keys of a text being typed: Backspace, an arrow, its own Undo)
    const press = async (...keys: string[]) => { await field(app, 'Size').locator('.num-arrow').click(); await inText(app); for (const key of keys) await app.keyboard.press(key); };
    await press('Backspace');
    await press('ArrowLeft', '!');
    text = text.slice(0, -2) + '! ';
    expect((await state(app)).text).toBe(text);
    await press('Control+z');
    expect(await state(app)).toMatchObject({ edited: true, tool: 'text' });
    expect((await state(app)).text).not.toBe(text);
  });

  // (not with the next letter, nor with the next frame drawn: an input method composes the very first letter then)
  test('the text has the keyboard back at once after a click elsewhere, with nothing drawn since', async ({ app }) => {
    await typing(app);
    const b = (await field(app, 'Size').locator('.num-arrow').boundingBox())!;
    await settle(app);
    await app.evaluate(() => { window.requestAnimationFrame = () => 0; });
    await app.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    const back = await app.evaluate(() => new Promise<boolean>(res => setTimeout(() => res(!!document.activeElement?.matches('.text-input-proxy')), 50)));
    await expect(field(app, 'Size').locator('.num-pop')).toBeVisible();
    expect(back).toBe(true);
  });

  for (const key of ['Escape', 'Control+Enter']) {
    test(`${key} after a click elsewhere finishes the edit`, async ({ app }) => {
      await typing(app);
      const { index } = await app.evaluate(() => window.__photopane.history());
      await field(app, 'Size').locator('.num-arrow').click();
      await inText(app);
      await app.keyboard.press(key);
      expect(await state(app)).toMatchObject({ text: 'Hello', edited: false, tool: 'text' });
      expect(await app.evaluate(() => window.__photopane.history())).toMatchObject({ index: index + 1 });
      // (no text is edited any more: the keys are the editor's again)
      await field(app, 'Size').locator('.num-arrow').click();
      await app.keyboard.press('b');
      expect((await state(app)).tool).toBe('brush');
    });
  }

  test('a control reached with Tab keeps the keyboard and is pressed with Enter; a letter goes to the text, and Esc finishes it', async ({ app }) => {
    await typing(app);
    const { colors } = await state(app), size = field(app, 'Size').locator('.num-input'), swatch = app.locator('.optionsbar .opt-swatch');
    // (a size typed and left with Tab, as fields are)
    await size.click();
    await size.fill('30');
    await app.keyboard.press('Tab');
    await settle(app);
    await expect(swatch).toBeFocused();
    // (the space first: it was the Hand's)
    await app.keyboard.type(' Dx b');
    expect(await state(app)).toEqual({ text: 'Hello Dx b', edited: true, tool: 'text', colors });
    expect(await app.evaluate(() => window.__photopane.app.spaceDown)).toBe(false);
    await inText(app);
    await size.click();
    for (let i = 0; i < 2; i++) await app.keyboard.press('Tab');
    await expect(app.locator('.optionsbar button[aria-label="Italic"], .optionsbar button[title="Italic"]')).toBeFocused();
    await app.keyboard.press('Enter');
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.italic)).toBe(true);
    await inText(app);
    await size.click();
    await app.keyboard.press('Tab');
    await expect(swatch).toBeFocused();
    await app.keyboard.press('Escape');
    expect(await state(app)).toMatchObject({ text: 'Hello Dx b', edited: false, tool: 'text' });
  });

  test('Enter held down on a button reached with Tab, which gives the text the keyboard back, types no line breaks in it; held in the text, it does', async ({ app }) => {
    await typing(app);
    const hold = async () => { for (let i = 0; i < 4; i++) { await app.keyboard.down('Enter'); await settle(app); await app.waitForTimeout(20); } await app.keyboard.up('Enter'); };
    // (a layer's button, taken out of the page with the list drawn anew; one of the options)
    for (const [from, key, button] of [
      [app.locator('.layers-list .lfx-row .lrow-eye').last(), 'Shift+Tab', app.locator('.layers-list button:focus')],
      [app.locator('.optionsbar .opt-swatch'), 'Tab', app.locator('.optionsbar .seg-btn:focus')],
    ] as const) {
      await from.focus();
      await app.keyboard.press(key);
      await expect(button).toHaveCount(1);
      await hold();
      await inText(app);
      expect(await state(app)).toMatchObject({ text: 'Hello', edited: true, tool: 'text' });
    }
    await hold();
    expect(await state(app)).toMatchObject({ text: 'Hello\n\n\n\n' });
  });

  test('an open window keeps its keys: a click in the colour picker beside its fields leaves them to it, and Learn\'s search is typed in', async ({ app }) => {
    await typing(app);
    await app.locator('.optionsbar .opt-swatch').click();
    const picker = dialog(app);
    await expect(picker.locator('.cp-sv')).toBeVisible();
    await expect(picker.locator('input:focus')).toHaveCount(1);
    await picker.locator('.cp-sv').click({ position: { x: 200, y: 40 } });
    await settle(app);
    await app.waitForTimeout(50);
    await expect(app.locator('.text-input-proxy')).not.toBeFocused();
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await inText(app);
    await app.evaluate(() => window.__photopane.run('guide'));
    await dialog(app).locator('.guide-search').click();
    await app.keyboard.type('Dx');
    await expect(dialog(app).locator('.guide-search')).toHaveValue('Dx');
    expect(await state(app)).toMatchObject({ text: 'Hello', edited: true, tool: 'text' });
  });

  // (the edit was begun anew over the one under way: its caret at the end, and what was typed before made no step)
  for (const begun of [true, false]) test(`a double click on the thumbnail of the ${begun ? 'new text' : 'text'} being edited leaves the typing as it is, and it is one step in the end`, async ({ app }) => {
    await typing(app);
    if (!begun) {
      await app.keyboard.press('Escape');
      await app.keyboard.press('Enter');
      await inText(app);
      await app.keyboard.type('!');
    }
    const { index } = await app.evaluate(() => window.__photopane.history()), text = begun ? 'Hello' : 'Hello!';
    await app.keyboard.press('ArrowLeft');
    await app.locator('.layers-list .lrow.on canvas.lthumb').dblclick();
    await settle(app);
    await inText(app);
    await app.keyboard.type('?');
    expect(await state(app)).toMatchObject({ text: text.slice(0, -1) + '?' + text.slice(-1), edited: true, tool: 'text' });
    await expect(app.locator('.text-input-proxy')).toHaveCount(1);
    await app.keyboard.press('Escape');
    expect(await state(app)).toMatchObject({ edited: false });
    expect(await app.evaluate(() => window.__photopane.history())).toMatchObject({ index: index + 1 });
    await app.keyboard.press('Control+z');
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.app.doc!.layers.filter(l => l.text).map(l => l.text!.text))).toEqual(begun ? [] : ['Hello']);
  });

  // (Chromium took the button for one reached with Tab then, and the text did not get the keyboard back)
  test('a key pressed on a button that was clicked, before the text has the keyboard back, does not keep it from the text', async ({ app }) => {
    await typing(app);
    // (the page busy after the click: what waits for a moment comes after the key)
    await app.evaluate(() => { const later = window.setTimeout; window.setTimeout = ((f: () => void, ms = 0) => later(f, ms + 300)) as typeof setTimeout; });
    await field(app, 'Size').locator('.num-arrow').click();
    await app.keyboard.press('Shift');
    await app.keyboard.press('ArrowRight');
    await inText(app);
    await app.keyboard.type('!');
    expect(await state(app)).toMatchObject({ text: 'Hello!', edited: true, tool: 'text' });
  });

  // (a name typed after a click on a tab went into the text, in place of the letters selected)
  test('the open font menu keeps its keys: a name typed after a click on its tab or beside its fields goes into the search, never into the text', async ({ app }) => {
    await typing(app);
    await app.keyboard.press('Shift+Home');
    await app.locator('.optionsbar .font-pick').click();
    const menu = app.locator('.font-pop'), search = menu.locator('.font-q');
    await expect(search).toBeFocused();
    const beside = async () => { const b = (await menu.boundingBox())!; await app.mouse.click(b.x + 3, b.y + b.height / 2); };
    const system = () => menu.locator('.seg-btn', { hasText: 'System' }).click();
    for (const [what, click] of [['the tab', system], ['the edge of the menu', beside]] as const) {
      await click();
      await settle(app);
      await expect(search, what).toBeFocused();
      await app.keyboard.press('Control+a');
      await app.keyboard.type('Verdana');
      await expect(search, what).toHaveValue('Verdana');
    }
    // (from the list of categories, which goes with the other tab)
    await menu.locator('.seg-btn', { hasText: 'Google' }).click();
    await menu.locator('.font-cat').focus();
    await system();
    await settle(app);
    await expect(search).toBeFocused();
    // (a tab reached with the keyboard: a letter goes nowhere)
    await app.keyboard.press('Shift+Tab');
    await expect(menu.locator('.seg-btn:focus')).toHaveCount(1);
    await app.keyboard.type('x b');
    await expect(menu).toBeVisible();
    expect(await state(app)).toMatchObject({ text: 'Hello', edited: true, tool: 'text' });
    await app.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await inText(app);
    expect(await state(app)).toMatchObject({ text: 'Hello', edited: true, tool: 'text' });
  });

  // (the text took the keyboard back: End and the arrows moved its caret, the words selected were not any more)
  test('the text of Learn and Metadata, clicked, has the keyboard: it is scrolled with the keys, its words stay selected; a letter goes to the text', async ({ app }) => {
    await typing(app);
    /** A window standing still, its opening animation over. */
    const still = () => dialog(app).evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
    await app.evaluate(() => window.__photopane.run('guide'));
    const learn = app.locator('.guide-body');
    await expect(learn).toBeVisible();
    await still();
    await learn.locator('p').first().click();
    await settle(app);
    await app.waitForTimeout(700);   // (longer than the caret takes to blink, which draws anew)
    await expect(app.locator('.text-input-proxy')).not.toBeFocused();
    const from = await learn.evaluate(e => e.scrollTop);
    await app.keyboard.press('End');
    await expect.poll(() => learn.evaluate(e => e.scrollTop)).toBeGreaterThan(from + 50);
    await app.keyboard.press('Space');
    expect((await state(app)).text).toBe('Hello');
    await app.keyboard.type('b');
    expect(await state(app)).toMatchObject({ text: 'Hellob', edited: true, tool: 'text' });
    await inText(app);
    await dialog(app).locator('.dlg-x').click();
    await expect(app.locator('.dlg')).toHaveCount(0);

    await app.evaluate(() => window.__photopane.run('metadata'));
    await expect(app.locator('.meta-table')).toBeVisible();
    await still();
    const b = (await app.locator('.meta-val').first().boundingBox())!;
    await app.mouse.move(b.x + 1, b.y + b.height / 2);
    await app.mouse.down();
    await app.mouse.move(b.x + 200, b.y + b.height / 2, { steps: 4 });
    await app.mouse.up();
    await app.waitForTimeout(700);
    expect(await app.evaluate(() => String(getSelection()))).toBe('Untitled');
    await app.keyboard.press('Escape');
    expect(await state(app)).toMatchObject({ text: 'Hellob', edited: false, tool: 'text' });
  });

  test('with no text edited, the editor\'s keys work after a click in Learn\'s text, and do not close it', async ({ app }) => {
    await app.evaluate(async () => { const pp = window.__photopane; await pp.newDocument({ width: 200, height: 100 }); await pp.setTool('crop'); await pp.run('guide'); });
    await app.locator('.guide-body p').first().click();
    await app.keyboard.press('Escape');
    expect(await app.evaluate(() => window.__photopane.cropFrame())).toBeNull();
    await app.keyboard.press('b');
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
    await expect(app.locator('.guide-body')).toBeVisible();
  });
});
