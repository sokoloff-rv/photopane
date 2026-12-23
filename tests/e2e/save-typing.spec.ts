import { readPsd } from 'ag-psd';
import { test, expect, memoryFile, waitForWrites, dialog, drag, quartersFile, b64 } from './helpers';
import { psdFile } from '../helpers/psd';

/**
 * Ctrl+S and Ctrl+Shift+S (⌘ on a Mac) while the keyboard is in a text being typed or in a field of the editor: what is
 * typed is applied, and the document is saved, as with File → Save; a text goes on being typed after it, and a field has
 * the keyboard still. In windows nothing is saved. The browser's own window for saving the page opens nowhere: the key is
 * taken from it.
 */
type Page = import('@playwright/test').Page;
const doc = (page: Page) => page.evaluate(() => window.__photopane.document());
const steps = (page: Page) => page.evaluate(() => window.__photopane.history().steps);
const writes = (page: Page) => page.evaluate(() => window.__photopane.file('photo.psd')!.writes);
const inFile = async (page: Page) => {
  const bytes = (await memoryFile(page, 'photo.psd'))!.bytes;
  return readPsd(bytes.buffer as ArrayBuffer, { skipCompositeImageData: true, skipLayerImageData: true, skipThumbnail: true }).children!;
};
/** A PSD of 40 × 30 with two layers, tied to its file; the presses of Ctrl+S are noted, with whether the browser gets them. */
async function open(page: Page) {
  await page.evaluate(b => window.__photopane.openFile(b, 'photo.psd'), b64(psdFile()));
  await page.evaluate(() => {
    const w = window as any;
    w.__toBrowser = [] as boolean[];
    window.addEventListener('keydown', e => { if (e.code === 'KeyS' && (e.ctrlKey || e.metaKey)) w.__toBrowser.push(!e.defaultPrevented); }, true);
  });
}
const toBrowser = (page: Page) => page.evaluate(() => (window as any).__toBrowser as boolean[]);
/** The Type tool, a text box drawn and a word typed in it. */
async function type(page: Page, text: string) {
  await page.evaluate(() => window.__photopane.setTool('text', { size: 10, font: 'Arial' }));
  await drag(page, [2, 2], [38, 28]);
  await expect(page.locator('textarea.text-input-proxy')).toBeFocused();
  await page.keyboard.type(text);
  await expect.poll(() => page.evaluate(() => window.__photopane.layer().text)).toBe(text);
  // (the options bar, drawn anew after the last key)
  await page.evaluate(() => window.__photopane.settle());
}
const proxy = (page: Page) => page.locator('textarea.text-input-proxy');
const shown = (page: Page) => page.evaluate(() => window.__photopane.layer().text);
/** The text is being typed on: the next letters go where the caret is. */
async function goesOn(page: Page, letters: string, text: string) {
  await expect(proxy(page)).toBeFocused();
  await page.keyboard.type(letters);
  await expect.poll(() => shown(page)).toBe(text);
  expect(await page.evaluate(() => window.__photopane.tool())).toMatchObject({ id: 'text', busy: true });
}
const savedOnce = async (page: Page) => {
  await waitForWrites(page, 'photo.psd');
  await expect.poll(async () => (await doc(page)).dirty).toBe(false);
  await expect(page.locator('.dlg')).toHaveCount(0);
  expect(await writes(page)).toBe(1);
  expect(await toBrowser(page)).toEqual([false]);
};

test.describe('Ctrl+S with the keyboard in the editor\'s own fields', () => {
  for (const key of ['Control', 'Meta']) {
    test(`${key}+S in a text being typed saves the text so far, as one step, and the typing goes on where the caret was`, async ({ app }) => {
      await open(app);
      await type(app, 'Hello');
      await app.keyboard.press('ArrowLeft');
      await app.keyboard.press('ArrowLeft');
      await app.keyboard.press(`${key}+s`);
      await savedOnce(app);
      expect(await steps(app)).toEqual(['h.open', 'h.text']);
      expect((await inFile(app)).map(l => l.text?.text)).toEqual([undefined, undefined, 'Hello']);
      await goesOn(app, 'p, he', 'Help, helo');
      // (Backspace takes a letter, not the layer; finished, the rest is a step of its own, and the layer is named after all of it)
      await app.keyboard.press('Backspace');
      await app.keyboard.press('Escape');
      await expect.poll(() => steps(app)).toEqual(['h.open', 'h.text', 'h.text']);
      expect(await app.evaluate(() => { const l = window.__photopane.layer(); return [l.text, l.name]; })).toEqual(['Help, hlo', 'Help, hlo']);
      expect((await doc(app)).dirty).toBe(true);
      await app.keyboard.press('Control+z');
      await expect.poll(() => shown(app)).toBe('Hello');
    });

    test(`${key}+Shift+S in a text being typed opens Save As; saved or cancelled there, the typing goes on`, async ({ app }) => {
      await app.evaluate(() => window.__photopane.savePicker('memory'));
      await open(app);
      await type(app, 'Hello');
      await app.keyboard.press('Shift+ArrowLeft');
      await app.keyboard.press(`${key}+Shift+s`);
      await expect(dialog(app, 'Save As')).toBeVisible();
      expect(await steps(app)).toEqual(['h.open', 'h.text']);
      expect(await toBrowser(app)).toEqual([false]);
      await expect(dialog(app, 'Save As').locator('input.text-input')).toBeFocused();
      await app.keyboard.press('Escape');
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await writes(app)).toBe(0);
      // (the letter selected is replaced)
      await goesOn(app, 'p', 'Hellp');
      await app.keyboard.press(`${key}+Shift+s`);
      await dialog(app, 'Save As').locator('input.text-input').fill('other');
      await app.keyboard.press('Enter');
      await waitForWrites(app, 'other.psd');
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await doc(app)).toMatchObject({ fileName: 'other.psd', dirty: false });
      await goesOn(app, '!', 'Hellp!');
    });
  }

  test('a new document: the save window opens, and the typing goes on once it is saved there', async ({ app }) => {
    await app.evaluate(() => { const pp = window.__photopane; pp.savePicker('memory'); return pp.newDocument({ width: 40, height: 30 }); });
    await type(app, 'Hello');
    await app.keyboard.press('Control+s');
    await dialog(app, 'Save As').getByRole('button', { name: 'Save', exact: true }).click();
    await waitForWrites(app, 'Untitled.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await goesOn(app, '!', 'Hello!');
    expect((await doc(app)).dirty).toBe(false);
  });

  test('a PNG: once asked whether to flatten, the typing goes on while the file is still being written', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 40, 30));
    await app.evaluate(() => {
      const h = window.__photopane.file('picture.png')!.handle, begin = h.createWritable, held = new Promise<void>(r => { (window as any).__release = r; });
      h.createWritable = async () => { const ws = await begin(); return { write: ws.write, close: async () => { await held; await ws.close(); } }; };
    });
    await type(app, 'Hello');
    await app.keyboard.press('Control+s');
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Flatten and Save', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await goesOn(app, '!', 'Hello!');
    expect(await app.evaluate(() => window.__photopane.file('picture.png')!.writes)).toBe(0);
    await app.evaluate(() => (window as any).__release());
    await waitForWrites(app, 'picture.png');
    await goesOn(app, '!', 'Hello!!');
    // (cancelled at the question, it goes on too)
    await app.evaluate(async b => { await window.__photopane.openFile(b, 'second.png'); }, await quartersFile(app, 40, 30));
    await type(app, 'Hi');
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'PhotoPane')).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await goesOn(app, '!', 'Hi!');
  });

  test('a text box with nothing typed yet: no step and no layer in the file, no question about layers, and the typing goes on', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), await quartersFile(app, 40, 30));
    await type(app, '');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png');
    await expect(app.locator('.toast', { hasText: 'Saved' })).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await steps(app)).toEqual(['h.open']);
    await goesOn(app, 'Hi', 'Hi');
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().length)).toBe(1);
    expect(await steps(app)).toEqual(['h.open']);
    expect((await doc(app)).dirty).toBe(false);
  });

  test('the same in a PSD: the empty layer is not in the file, and emptied again after a save, the layer goes as a step', async ({ app }) => {
    await open(app);
    await type(app, '');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect((await inFile(app)).map(l => l.name)).toEqual(['Background', 'Blue']);
    await goesOn(app, 'Hi', 'Hi');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.psd', 2);
    expect((await inFile(app)).map(l => l.name)).toEqual(['Background', 'Blue', 'Hi']);
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Backspace');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.psd', 3);
    expect((await inFile(app)).map(l => l.name), 'as History has it').toEqual(['Background', 'Blue', 'Hi']);
    await app.keyboard.press('Escape');
    await expect.poll(() => steps(app)).toEqual(['h.open', 'h.text', 'cmd.deleteLayer']);
  });

  test('a text box with nothing typed yet that a layer\'s eye has made a step with: not in the file, and the typing goes on', async ({ app }) => {
    await open(app);
    await type(app, '');
    await app.locator('.lrow', { hasText: 'Background' }).locator('.lrow-eye').click();
    await expect.poll(() => steps(app)).toEqual(['h.open', 'h.visibility']);
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect((await inFile(app)).map(l => [l.name, !!l.hidden])).toEqual([['Background', true], ['Blue', false]]);
    await goesOn(app, 'Hi', 'Hi');
  });

  for (const [what, field] of [['a brush\'s size', '.optionsbar .num-field:has-text("Size") input.num-input'], ['an opacity in the Layers panel', '.layers-top input.num-input']]) {
    test(`Ctrl+Shift+S from ${what}: the save window closed, saved or cancelled, the field has the keyboard again`, async ({ app }) => {
      await app.evaluate(() => window.__photopane.savePicker('memory'));
      await open(app);
      await app.evaluate(() => window.__photopane.setTool('brush', { size: 40 }));
      await app.locator(field).fill('16');
      await app.keyboard.press('Control+Shift+s');
      await expect(dialog(app, 'Save As').locator('input.text-input')).toBeFocused();
      await app.evaluate(() => window.__photopane.settle());
      await app.keyboard.press('Escape');
      await expect(app.locator('.dlg')).toHaveCount(0);
      await expect(app.locator(field)).toBeFocused();
      await expect(app.locator(field)).toHaveValue('16');
      await app.keyboard.press('Control+a');
      await app.keyboard.type('12');
      await app.keyboard.press('Control+Shift+s');
      await dialog(app, 'Save As').locator('input.text-input').fill('other');
      await app.keyboard.press('Enter');
      await waitForWrites(app, 'other.psd');
      await expect(app.locator('.dlg')).toHaveCount(0);
      await expect(app.locator(field)).toBeFocused();
      await expect(app.locator(field)).toHaveValue('12');
    });
  }

  test('a click in the Layers panel has taken the keyboard from the text: Ctrl+S gives it back, and the typing goes on', async ({ app }) => {
    await open(app);
    await type(app, 'Hello');
    await app.evaluate(() => (document.activeElement as HTMLElement).blur());
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    await goesOn(app, '!', 'Hello!');
  });

  test('saved from the menu, the text is finished', async ({ app }) => {
    await open(app);
    await type(app, 'Hello');
    await app.locator('.menu-btn', { hasText: 'File' }).click();
    await app.locator('.menu.open .mi-label', { hasText: /^Save$/ }).click();
    await waitForWrites(app, 'photo.psd');
    expect(await app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    expect((await inFile(app)).map(l => l.text?.text)).toEqual([undefined, undefined, 'Hello']);
  });

  test('a size typed in the options bar for the text being typed goes to it, and is in the file; the field has the keyboard still', async ({ app }) => {
    await open(app);
    await type(app, 'Hello');
    const size = app.locator('.optionsbar .num-field', { hasText: 'Size' }).locator('input.num-input');
    await size.fill('16');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect(await steps(app)).toEqual(['h.open', 'h.text']);
    expect((await inFile(app))[2].text!.style!.fontSize).toBeCloseTo(16, 1);
    await app.evaluate(() => window.__photopane.settle());
    await expect(size).toBeFocused();
    await app.keyboard.press('Control+a');
    await app.keyboard.type('12');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.psd', 2);
    expect((await inFile(app))[2].text!.style!.fontSize).toBeCloseTo(12, 1);
    expect(await app.evaluate(() => window.__photopane.tool().busy), 'the text is still being typed').toBe(true);
  });

  test('the search of the font list: the list closes, the text is saved, and its typing goes on', async ({ app }) => {
    await open(app);
    await type(app, 'Hello');
    await app.locator('.optionsbar .font-pick').click();
    await expect(app.locator('.menu-drop input')).toBeFocused();
    await app.keyboard.type('ge');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    await expect(app.locator('.menu-drop')).toHaveCount(0);
    expect((await inFile(app)).map(l => l.text?.text)).toEqual([undefined, undefined, 'Hello']);
    await goesOn(app, '!', 'Hello!');
  });

  test('a brush\'s size typed in the options bar: applied, the document saved, and the keyboard still in the field', async ({ app }) => {
    await open(app);
    await app.evaluate(() => window.__photopane.setTool('brush', { size: 40 }));
    const size = app.locator('.optionsbar .num-field', { hasText: 'Size' }).locator('input.num-input');
    await size.fill('16');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect(await app.evaluate(() => window.__photopane.tool().options.size)).toBe(16);
    await app.evaluate(() => window.__photopane.settle());
    await expect(size).toBeFocused();
    await expect(size).toHaveValue('16');
  });

  test('an opacity typed in the Layers panel is applied and saved', async ({ app }) => {
    await open(app);
    await app.locator('.layers-top input.num-input').fill('50');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect(await steps(app)).toEqual(['h.open', 'h.layerProps']);
    expect((await inFile(app))[1].opacity).toBeCloseTo(0.5, 2);
  });

  test('a layer\'s name being typed is taken and saved', async ({ app }) => {
    await open(app);
    // (a double click on the name, its two clicks in one go: see layers-panel.spec.ts)
    await app.locator('.lrow-name', { hasText: 'Blue' }).evaluate(e => {
      const r = e.getBoundingClientRect(), at = { clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
      for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...at, detail }));
    });
    await expect(app.locator('.lrow input.text-input')).toBeFocused();
    await app.keyboard.type('Sky');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect((await inFile(app)).map(l => l.name)).toEqual(['Background', 'Sky']);
    expect(await steps(app)).toEqual(['h.open', 'h.rename']);
    await expect(app.locator('.lrow input.text-input')).toHaveCount(0);
  });

  test('a number typed for a transform under way: the transform is applied with it, and saved', async ({ app }) => {
    await open(app);
    await app.keyboard.press('Control+t');
    // (its width, 20, and with it its height: half of it, about the middle)
    // (the label as a whole: «W» alone is in the brush's «Flow» too, shown until the transform's options are drawn)
    await app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: /^W$/ }) }).locator('input.num-input').fill('50');
    await app.keyboard.press('Control+s');
    await savedOnce(app);
    expect(await app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    const blue = (await inFile(app))[1];
    expect([blue.left, blue.right]).toEqual([10, 20]);
  });

  test('a list and a check box that keep the keyboard after a click, the zoom field and Learn\'s search do not hold it back', async ({ app }) => {
    await open(app);
    let n = 0;
    const press = async () => {
      await app.keyboard.press('Control+s');
      await waitForWrites(app, 'photo.psd', ++n);
      expect(await writes(app)).toBe(n);
    };
    await app.locator('.layers-top select.blend-select').focus();
    await press();
    await app.evaluate(() => window.__photopane.setTool('brush'));
    await app.locator('.optionsbar input[type=checkbox]').first().focus();
    await press();
    await app.locator('.zoom-input').fill('200');
    await press();
    expect((await doc(app)).zoom * await app.evaluate(() => window.__photopane.dpr())).toBeCloseTo(2, 2);
    await app.evaluate(() => window.__photopane.run('guide'));
    await dialog(app).locator('.guide-search').click();
    await app.keyboard.type('save');
    await press();
    // (a button of Learn has the keyboard)
    await dialog(app).locator('.guide-link').first().focus();
    await press();
    await expect(dialog(app).locator('.guide-search')).toBeVisible();
    expect(await toBrowser(app)).toEqual([false, false, false, false, false]);
  });

  test('keys that type a letter with AltGr, or another letter on another layout, are left to the text; the key\'s place counts', async ({ app }) => {
    await open(app);
    await type(app, 'Hello');
    /** Whether the key was taken from the text. */
    const press = (o: { code: string; key: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }) => app.evaluate(o => !document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...o })), o);
    // (AltGr on Windows is Ctrl with Alt: ś of the Polish layout; the key S of a Dvorak layout, in the place of ;)
    expect(await press({ code: 'KeyS', key: 'ś', ctrlKey: true, altKey: true })).toBe(false);
    expect(await press({ code: 'KeyS', key: 'Ś', ctrlKey: true, altKey: true, shiftKey: true })).toBe(false);
    expect(await press({ code: 'KeyS', key: 's' })).toBe(false);
    expect(await press({ code: 'Semicolon', key: 's', ctrlKey: true })).toBe(false);
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.tool().busy), 'still being typed').toBe(true);
    expect(await writes(app)).toBe(0);
    // (S in the Russian layout)
    expect(await press({ code: 'KeyS', key: 'ы', ctrlKey: true })).toBe(true);
    await waitForWrites(app, 'photo.psd');
    expect((await inFile(app)).map(l => l.text?.text)).toEqual([undefined, undefined, 'Hello']);
  });

  test('with no picture open nothing happens, the browser included', async ({ app }) => {
    await open(app);
    await app.evaluate(() => window.__photopane.closeAll());
    await app.evaluate(() => window.__photopane.run('guide'));
    await dialog(app).locator('.guide-search').click();
    await app.keyboard.press('Control+s');
    await app.keyboard.press('Control+Shift+s');
    expect(await toBrowser(app)).toEqual([false, false]);
    await expect(app.locator('.dlg')).toHaveCount(1);
  });
});

test.describe('Ctrl+S in windows', () => {
  for (const [command, title] of [['imageSize', 'Image Size'], ['gaussian', 'Gaussian Blur']] as const) {
    test(`${title}: nothing is saved, the window stays as it is, and the browser does not get the key`, async ({ app }) => {
      await open(app);
      await app.evaluate(() => window.__photopane.setLayer(undefined, { name: 'Changed' }));
      await app.evaluate(id => window.__photopane.run(id), command);
      const dlg = dialog(app, title), field = dlg.locator('input.num-input, input.slider-val').first();
      await expect(dlg).toBeVisible();
      await field.fill('7');
      await app.keyboard.press('Control+s');
      await app.keyboard.press('Control+Shift+s');
      await expect(field).toHaveValue('7');
      await expect(field).toBeFocused();
      // (and with the keyboard in no field)
      await field.blur();
      await app.keyboard.press('Control+s');
      await app.evaluate(() => window.__photopane.settle());
      expect(await toBrowser(app)).toEqual([false, false, false]);
      await expect(app.locator('.dlg')).toHaveCount(1);
      expect(await writes(app)).toBe(0);
      expect((await doc(app)).dirty).toBe(true);
    });
  }
});
