import { test, expect, dialog, quartersFile } from './helpers';
import type { Page } from '@playwright/test';

/*
 * The numbers of the Type tool's options (size, leading, tracking): a size dragged on the slider under the field is
 * always taken, by the whole text layer or by the letters selected, and the text follows the drag.
 */

type Text = { name: string; text: string; size: number; y: number; box?: { w: number; h: number }; sizes?: [number, number][] };
const TWO: Text[] = [{ name: 'First', text: 'First text', size: 48, y: 60 }, { name: 'Second', text: 'Second text', size: 30, y: 260 }];

/** A picture with these text layers, the last one chosen, the Type tool in hand, nothing edited. */
const build = (app: Page, texts: Text[] = TWO) => app.evaluate(async texts => {
  const pp = window.__photopane, { Layer } = pp.internals;
  await pp.newDocument({ width: 800, height: 460, background: '#e8e0d0' });
  await pp.setTool('text');
  const tool = pp.app.tool as unknown as { edit: (l: unknown) => void };
  const d = pp.app.doc!;
  for (const t of texts) {
    const l = new Layer('text', t.name);
    const s = { font: 'Arial', size: t.size, color: { r: 20, g: 30, b: 120 }, bold: false, italic: false, underline: false, leading: 1.2, tracking: 0 };
    l.text = { ...s, text: t.text, ax: 40, ay: t.y, align: 'left', box: t.box ?? null };
    if (t.sizes) l.text.runs = t.sizes.map(([len, size]) => ({ len, s: { ...s, vScale: 1, size } }));
    d.add(l);
    // (edited and finished: drawn)
    tool.edit(l);
    pp.app.tool.cancel();
  }
  pp.app.commit('h.text');
  pp.app.update('all');
  await pp.settle();
}, texts);

const field = (app: Page, label = 'Size') => app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: new RegExp(`^${label}$`) }) });
const shown = async (app: Page) => +(await field(app).locator('.num-input').inputValue());
/** The size of each letter of a text layer (the chosen one if not named). */
const sizes = (app: Page, name?: string) => app.evaluate(name => {
  const d = window.__photopane.app.doc!, td = d.layers.find(l => (name ? l.name === name : l.id === d.activeId))!.text!;
  return (td.runs?.length ? td.runs : [{ len: td.text.length, s: { size: td.size } }]).flatMap(r => Array.from({ length: r.len }, () => r.s.size));
}, name);
const steps = (app: Page) => app.evaluate(() => window.__photopane.history().index);
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const inText = (app: Page) => expect(app.locator('.text-input-proxy')).toBeFocused();

/**
 * The thumb of the Size slider (opened if it is not) taken with the mouse; `to`: moved on to this share of the track.
 * `share`: taken where a drag to this share of the track left it. The mouse goes to whole pixels there (WebKit on Linux
 * tells no parts of one), so that `back` comes to the very same place, and the same size.
 */
async function take(app: Page, share?: number) {
  const f = field(app), track = f.locator('input.range');
  if (!(await track.isVisible())) await f.locator('.num-arrow').click();
  const b = (await track.boundingBox())!, at = await track.evaluate(e => +(e as HTMLInputElement).value / 1000), y = b.y + b.height / 2;
  const place = (share: number) => Math.round(b.x + share * b.width), x = share === undefined ? b.x + 7 + at * (b.width - 14) : place(share);
  await app.mouse.move(x, y);
  await app.mouse.down();
  return { x, to: async (share: number) => { await app.mouse.move(place(share), y, { steps: 5 }); await settle(app); }, back: async () => { await app.mouse.move(x, y, { steps: 5 }); await settle(app); } };
}
const undo = async (app: Page) => { await app.keyboard.press('Control+z'); await settle(app); };
async function letGo(app: Page) { await app.mouse.up(); await settle(app); }
async function slideTo(app: Page, share: number) { const s = await take(app); await s.to(share); await letGo(app); }

/** The picture, drawn part by part during the drags, is the one drawn anew as a whole. */
async function expectWhole(app: Page) {
  const max = await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.settle();
    const a = pp.pixels().data.slice();
    pp.app.doc!.invalidate();
    const b = pp.pixels().data;
    let max = 0;
    for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]));
    return max;
  });
  expect(max).toBeLessThanOrEqual(3);
}
/** Where the slider is dragged to, one drag after another (shares of its track). */
const DRAGS = [0.2, 0.55, 0.31, 0.62, 0.13, 0.44, 0.71, 0.26, 0.38, 0.59];

test.describe('the Size slider of the Type tool', () => {
  // (WebKit: about every second drag was not taken, whenever the size did not fall right on a position of the slider)
  for (const [what, box] of [['a line of text', undefined], ['a text box', { w: 600, h: 150 }]] as const) {
    test(`every drag sets the size of the whole layer chosen (${what}), each one Undo step, with the slider still open`, async ({ app }) => {
      await build(app, [TWO[0], { ...TWO[1], box }]);
      const n = await steps(app), had: number[] = [30];
      for (const [i, share] of DRAGS.entries()) {
        await slideTo(app, share);
        const size = await shown(app);
        expect(size, `drag ${i + 1}`).not.toBe(had[had.length - 1]);
        expect(new Set(await sizes(app)), `drag ${i + 1}`).toEqual(new Set([size]));
        expect(await steps(app)).toBe(n + i + 1);
        await expect(field(app).locator('input.range')).toBeVisible();
        had.push(size);
      }
      expect(new Set(await sizes(app, 'First'))).toEqual(new Set([48]));
      await expectWhole(app);
      // (the keyboard is the editor's right after a drag) Undo step by step; the field shows the text's size
      for (const size of had.slice(0, -1).reverse()) {
        await undo(app);
        expect((await sizes(app))[0]).toBe(size);
        expect(await shown(app)).toBe(size);
      }
    });
  }

  test('with a caret in the text and no letters selected it is the whole text too, and the next letter is typed in it', async ({ app }) => {
    await build(app);
    const n = await steps(app);
    await app.keyboard.press('Enter');   // (edits the text layer chosen, the caret at its end)
    await inText(app);
    for (const share of DRAGS.slice(0, 6)) {
      await slideTo(app, share);
      expect(new Set(await sizes(app))).toEqual(new Set([await shown(app)]));
      await inText(app);
    }
    const size = await shown(app);
    await app.keyboard.type('!?');
    await app.keyboard.press('Escape');
    expect(await app.evaluate(() => window.__photopane.layer().text)).toBe('Second text!?');
    expect(new Set(await sizes(app))).toEqual(new Set([size]));
    // the whole edit is one step
    expect(await steps(app)).toBe(n + 1);
    await undo(app);
    expect(await sizes(app)).toEqual(Array(11).fill(30));
  });

  test('with letters selected only they change, drag after drag, and they stay selected as they were', async ({ app }) => {
    await build(app);
    await app.keyboard.press('Enter');
    await inText(app);
    // «text», from the end back
    for (let i = 0; i < 4; i++) await app.keyboard.press('Shift+ArrowLeft');
    for (const share of DRAGS.slice(0, 6)) {
      await slideTo(app, share);
      const size = await shown(app);
      expect(await sizes(app)).toEqual([...Array(7).fill(30), ...Array(4).fill(size)]);
      await inText(app);
      expect(await app.evaluate(() => { const ta = document.activeElement as HTMLTextAreaElement; return [ta.selectionStart, ta.selectionEnd, ta.selectionDirection]; })).toEqual([7, 11, 'backward']);
    }
    await expectWhole(app);
  });

  test('the text follows the drag, with no Undo step until it is let go; let go where it was taken there is none', async ({ app }) => {
    await build(app);
    await slideTo(app, 0.2);
    const size = await shown(app), n = await steps(app), height = () => app.evaluate(() => window.__photopane.layer().height), h0 = await height();
    const s = await take(app, 0.2);
    await s.to(0.5);
    const h1 = await height();
    expect(h1).toBeGreaterThan(h0 * 1.5);
    expect(new Set(await sizes(app))).toEqual(new Set([await shown(app)]));
    await s.to(0.75);
    expect(await height()).toBeGreaterThan(h1 * 1.2);
    await s.to(0.5);
    expect(await height()).toBe(h1);
    expect(await steps(app)).toBe(n);
    await expectWhole(app);
    await s.back();
    expect(await sizes(app)).toEqual(Array(11).fill(size));
    await letGo(app);
    expect(await steps(app)).toBe(n);
    // the next one counts
    await slideTo(app, 0.5);
    expect(await steps(app)).toBe(n + 1);
    expect(await sizes(app)).toEqual(Array(11).fill(await shown(app)));
  });

  test('letters of several sizes all take the size of the slider, let go where it was taken too; Undo gives them back', async ({ app }) => {
    // (the first letters of the size the slider has at a whole pixel: see take)
    await build(app);
    await slideTo(app, 0.2);
    const first = await shown(app), was = [...Array(6).fill(first), ...Array(5).fill(64)];
    await build(app, [{ ...TWO[1], size: first, sizes: [[6, first], [5, 64]] }]);
    const n = await steps(app);
    expect(await shown(app)).toBe(first);
    await slideTo(app, 0.5);
    expect(await sizes(app)).toEqual(Array(11).fill(await shown(app)));
    await undo(app);
    expect(await sizes(app)).toEqual(was);
    const s = await take(app, 0.2);
    await s.to(0.5);
    await s.back();
    await letGo(app);
    expect(await sizes(app)).toEqual(Array(11).fill(first));
    expect(await steps(app)).toBe(n + 1);
    await undo(app);
    expect(await sizes(app)).toEqual(was);
  });

  // (the bar was made anew under the pointer: the rest of the drag was lost, in WebKit all of it)
  test('a drag goes on when the options have something new to show meanwhile (a font that has loaded)', async ({ app }) => {
    await build(app);
    const s = await take(app);
    await s.to(0.4);
    await app.evaluate(() => window.__photopane.app.update('options'));
    await settle(app);
    await s.to(0.7);
    const size = await shown(app);
    // (about 170 px there)
    expect(size).toBeGreaterThan(140);
    await letGo(app);
    expect(await sizes(app)).toEqual(Array(11).fill(size));
    // (and the bar is made anew then: a new one has its slider closed)
    await expect(field(app).locator('input.range')).toBeHidden();
    expect(await shown(app)).toBe(size);
  });

  test('the options wait for a slider no longer than it is held: a drag cut short (a finger\'s, taken to scroll with) shows them anew too', async ({ app }) => {
    await build(app);
    const s = await take(app);
    await s.to(0.4);
    await app.evaluate(() => window.__photopane.app.update('options'));
    await settle(app);
    await expect(field(app).locator('input.range')).toBeVisible();
    await app.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')));
    await settle(app);
    await expect(field(app).locator('input.range')).toBeHidden();
    await letGo(app);
  });

  // (it was the text being edited that changed, not the one chosen)
  test('another text layer chosen in the Layers panel while a text is edited: the edit is finished, and the slider is for the one chosen', async ({ app }) => {
    await build(app);
    const n = await steps(app);
    await app.keyboard.press('Enter');
    await inText(app);
    await app.keyboard.type('!');
    await app.locator('.lrow-name', { hasText: /^First$/ }).click();
    await expect(app.locator('.text-input-proxy')).toHaveCount(0);
    expect(await steps(app)).toBe(n + 1);
    await expect.poll(() => shown(app)).toBe(48);
    await slideTo(app, 0.6);
    expect(await sizes(app, 'First')).toEqual(Array(10).fill(await shown(app)));
    expect(await sizes(app, 'Second')).toEqual(Array(12).fill(30));
    expect(await steps(app)).toBe(n + 2);
  });

  test('another picture brought to the front during a drag: the size stays with the text it was begun on, as its step', async ({ app }) => {
    await build(app);
    await build(app);
    const n = await steps(app);
    const s = await take(app);
    await s.to(0.5);
    const size = await shown(app);
    await app.evaluate(async () => { const a = window.__photopane.app; a.setDoc(a.docs[0]); a.update('all'); await window.__photopane.settle(); });
    await s.to(0.7);
    await letGo(app);
    expect(await sizes(app)).toEqual(Array(11).fill(30));
    await expect.poll(() => shown(app)).toBe(30);
    await app.evaluate(async () => { const a = window.__photopane.app; a.setDoc(a.docs[1]); a.update('all'); await window.__photopane.settle(); });
    expect(await sizes(app)).toEqual(Array(11).fill(size));
    expect(await steps(app)).toBe(n + 1);
  });
});

test.describe('the number fields of the Type tool', () => {
  // (the field went on showing the size undone, and that size typed again was not taken)
  test('after Undo and Redo the field shows the size the text has, and the size undone can be typed again', async ({ app }) => {
    await build(app);
    const input = field(app).locator('.num-input');
    const type = async () => { await input.fill('80'); await input.press('Enter'); await expect.poll(() => sizes(app)).toEqual(Array(11).fill(80)); };
    await type();
    await undo(app);
    expect(await sizes(app)).toEqual(Array(11).fill(30));
    expect(await shown(app)).toBe(30);
    await app.keyboard.press('Control+Shift+z');
    await settle(app);
    expect(await shown(app)).toBe(80);
    await undo(app);
    expect(await shown(app)).toBe(30);
    await type();
  });

  // (it went to the text of the picture shown next, and that one was marked as changed; an opacity was lost)
  for (const edited of [false, true]) test(`a number typed and not entered yet goes to the picture it was typed in, whatever brings another one to the front${edited ? ', the text being edited too' : ''}`, async ({ app }) => {
    test.setTimeout(120_000);   // (twelve goes)
    const file = await quartersFile(app, 40, 30);
    const [size, leading, opacity] = [field(app), field(app, 'Leading'), app.locator('.layers-top .num-field')].map(f => f.locator('.num-input'));
    const ways: [string, () => Promise<unknown>][] = [
      ['a click on another tab', () => app.locator('.tab').nth(1).click({ position: { x: 12, y: 12 } })],
      ['the empty tab', () => app.locator('.tab-add').click()],
      ['a file opened by the system', () => app.evaluate(b => window.__photopane.openFile(b, 'photo.png'), file)],
      ['the other pane of Compare', async () => {
        const b = (await app.locator('.viewport:not(.pane-active)').boundingBox())!;
        await app.mouse.click(b.x + b.width - 30, b.y + b.height - 30);
      }],
    ];
    for (const [what, go] of ways) {
      await app.evaluate(() => window.__photopane.closeAll());
      await build(app);
      if (what.includes('Compare')) await app.evaluate(async () => { await window.__photopane.run('compare'); await window.__photopane.settle(); });
      else { await build(app); await app.evaluate(async () => { const a = window.__photopane.app; a.setDoc(a.docs[0]); await window.__photopane.settle(); }); }
      await app.evaluate(() => { for (const d of window.__photopane.app.docs) d.dirty = false; });
      const n = await steps(app), had = { size: 30, leading: 1.2, opacity: 1 };
      const state = () => app.evaluate(() => window.__photopane.app.docs.slice(0, 2).map(d => {
        const l = d.layers.find(l => l.name === 'Second')!;
        return { size: l.text!.size, leading: l.text!.leading, opacity: l.opacity, dirty: d.dirty, step: d.history.index };
      }));
      for (const [i, [input, typed, now]] of ([[size, '90', { size: 90 }], [leading, '200', { leading: 2 }], [opacity, '40', { opacity: 0.4 }]] as const).entries()) {
        if (edited) { await app.keyboard.press('Enter'); await inText(app); }
        await input.click();
        await input.fill(typed);
        await go();
        await settle(app);
        expect(await app.evaluate(() => { const a = window.__photopane.app; return a.doc === a.docs[0]; }), what).toBe(false);
        Object.assign(had, now);
        expect(await state(), `${what}, ${typed}`).toEqual([{ ...had, dirty: true, step: n + i + 1 }, { size: 30, leading: 1.2, opacity: 1, dirty: false, step: n }]);
        await app.evaluate(async () => { const a = window.__photopane.app; a.setDoc(a.docs[0]); await window.__photopane.settle(); });
        await expect(input).not.toBeFocused();
      }
    }
  });

  // (the first click gave the number, the tabs were drawn anew for it, and the click was lost with its tab)
  test('a number typed, then the cross of a tab: one click gives the number and closes that tab', async ({ app }) => {
    const crosses = app.locator('.tab .tab-x');
    for (const other of [true, false]) {
      await app.evaluate(() => window.__photopane.closeAll());
      await build(app);
      await build(app);
      await app.evaluate(() => { for (const d of window.__photopane.app.docs) d.dirty = false; });
      await field(app).locator('.num-input').click();
      await field(app).locator('.num-input').fill('72');
      const b = (await crosses.nth(other ? 0 : 1).boundingBox())!;
      await app.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await app.mouse.down();
      await settle(app);
      // (a slow press is a click too)
      if (other) await app.waitForTimeout(1200);
      await app.mouse.up();
      // (its own tab has a change to save by then: it is asked about)
      if (!other) await dialog(app, 'PhotoPane').getByRole('button', { name: 'Don\'t Save', exact: true }).click();
      await expect(app.locator('.tab')).toHaveCount(1);
      expect(await sizes(app)).toEqual(Array(11).fill(other ? 72 : 30));
      expect(await app.evaluate(() => window.__photopane.app.doc!.dirty)).toBe(other);
      await expect(app.locator('.tab .tab-dirty')).toHaveCount(other ? 1 : 0);
    }
  });

  // (WebKit lost the number: a clicked button takes no keyboard there, and the field went with the options drawn anew)
  for (const edited of [false, true]) test(`a size typed, then a button of the text's style or alignment clicked${edited ? ' while the text is edited' : ''}: both are taken`, async ({ app }) => {
    await build(app);
    if (edited) { await app.keyboard.press('Enter'); await inText(app); }
    const style = () => app.evaluate(() => { const t = window.__photopane.app.doc!.active!.text!; return { italic: !!t.italic, underline: !!t.underline, strike: !!t.strike, align: t.align }; });
    const now = { italic: false, underline: false, strike: false, align: 'left' };
    for (const [i, [title, set]] of ([
      ['Italic', { italic: true }], ['Underline', { underline: true }], ['Strikethrough', { strike: true }], ['Italic', { italic: false }], ['Center', { align: 'center' }], ['Align right', { align: 'right' }],
    ] as const).entries()) {
      const size = 50 + i * 4, input = field(app).locator('.num-input'), n = await steps(app);
      await input.click();
      await input.fill(String(size));
      const b = (await app.locator(`.optionsbar .seg-btn[title="${title}"], .optionsbar .seg-btn[data-tip="${title}"]`).boundingBox())!;
      await app.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await app.mouse.down();
      await settle(app);
      await app.mouse.up();
      await settle(app);
      Object.assign(now, set);
      expect(await sizes(app), title).toEqual(Array(11).fill(size));
      expect(await style(), title).toEqual(now);
      expect(await shown(app), title).toBe(size);
      if (edited) await inText(app); else expect(await steps(app), title).toBe(n + 2);
    }
  });

  // (it went on showing the size before, and an arrow key went on from that)
  test('after Image Size the field shows the size the text has then', async ({ app }) => {
    await build(app);
    expect(await shown(app)).toBe(30);
    await app.evaluate(() => { void window.__photopane.run('imageSize'); });
    const dlg = app.locator('.dlg', { has: app.locator('.dlg-title', { hasText: 'Image Size' }) });
    const scale = dlg.locator('.form-row', { has: app.locator('label', { hasText: /^Scale$/ }) }).locator('.num-input');
    await scale.fill('50');
    await app.keyboard.press('Enter');
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).toBe(400);
    await settle(app);
    expect(await sizes(app)).toEqual(Array(11).fill(15));
    expect(await shown(app)).toBe(15);
    await undo(app);
    expect(await shown(app)).toBe(30);
    await app.keyboard.press('Control+Shift+z');
    await settle(app);
    expect(await shown(app)).toBe(15);
    await field(app).locator('.num-input').click();
    await app.keyboard.press('ArrowUp');
    await settle(app);
    expect(await sizes(app)).toEqual(Array(11).fill(15.5));
  });

  // (the field lost the keyboard with the first one)
  test('each arrow key in the field counts, with a text edited too', async ({ app }) => {
    await build(app);
    const input = field(app).locator('.num-input');
    for (const edited of [false, true]) {
      if (edited) { await input.blur(); await app.keyboard.press('Enter'); await inText(app); }
      const from = await shown(app);
      await input.click();
      for (let i = 1; i <= 3; i++) {
        await app.keyboard.press('ArrowUp');
        await expect.poll(() => sizes(app)).toEqual(Array(11).fill(from + i * 0.5));
        await settle(app);
      }
      await expect(input).toBeFocused();
      if (!edited) continue;
      // (the slider dragged right after; and the field left with Enter: the text being edited has the keyboard back)
      await slideTo(app, 0.6);
      expect(await sizes(app)).toEqual(Array(11).fill(await shown(app)));
      await inText(app);
      await input.click();
      await app.keyboard.press('Enter');
      await inText(app);
    }
  });

  test('Ctrl+Z straight after an arrow key undoes it, and the field, drawn anew, shows the size there is and keeps the keyboard; on its slider too', async ({ app }) => {
    await build(app);
    const n = await steps(app), f = field(app), input = f.locator('.num-input'), range = f.locator('input.range');
    await input.click();
    for (const [part, key] of [[input, 'ArrowUp'], [range, 'ArrowRight']] as const) {
      if (part === range) { await f.locator('.num-arrow').click(); await input.focus(); await app.keyboard.press('Tab'); }
      await app.keyboard.press(key);
      await settle(app);
      const one = await shown(app);
      await app.keyboard.press(key);
      await settle(app);
      expect(await steps(app)).toBe(n + 2);
      await undo(app);
      expect(await steps(app)).toBe(n + 1);
      expect(await sizes(app)).toEqual(Array(11).fill(one));
      expect(await shown(app)).toBe(one);
      await expect(part).toBeFocused();
      // (the next arrow key goes on from there)
      await app.keyboard.press(key);
      await settle(app);
      expect(await shown(app)).toBeGreaterThan(one);
      await undo(app);
      await undo(app);
      expect(await sizes(app)).toEqual(Array(11).fill(30));
      expect(await shown(app)).toBe(30);
      await expect(part).toBeFocused();
      await app.keyboard.press('Control+Shift+z');
      await settle(app);
      expect(await shown(app)).toBe(one);
      await undo(app);
      expect(await steps(app)).toBe(n);
    }
    // (what is typed next goes where it would have: at the end after an arrow key, in place of what is selected)
    for (const keys of [['ArrowUp', 'Control+z', 'Backspace', 'Backspace', 'Backspace', 'Backspace'], ['Control+a', 'Control+Shift+z', 'Control+z']]) {
      await input.click();
      for (const k of keys) { await app.keyboard.press(k); await settle(app); }
      await app.keyboard.type('72');
      await expect(input).toHaveValue('72');
      await app.keyboard.press('Enter');
      expect(await sizes(app)).toEqual(Array(11).fill(72));
      await undo(app);
      expect(await steps(app)).toBe(n);
    }
    // (pressed elsewhere, the keyboard does not go to a field)
    await input.blur();
    await app.keyboard.press('Control+Shift+z');
    await settle(app);
    expect(await steps(app)).toBe(n + 1);
    await expect(f.locator('input:focus')).toHaveCount(0);
    // (nor when the options are drawn anew for something else: after a click on Italic the keys are the editor's)
    await input.click();
    await app.locator('.optionsbar .seg-btn').first().click();
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.italic)).toBe(true);
    await expect(f.locator('input:focus')).toHaveCount(0);
    await app.keyboard.press('v');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('move');
  });

  // (each repeat of the key was a step, and a few seconds of it pushed everything else out of History)
  test('an arrow key held down in the field or on its slider is one Undo step, and the text follows it', async ({ app }) => {
    await build(app);
    const f = field(app);
    await f.locator('.num-arrow').click();
    for (const [what, key] of [['.num-input', 'ArrowUp'], ['input.range', 'ArrowRight']] as const) {
      const n = await steps(app), from = await shown(app);
      await f.locator('.num-input').focus();
      if (what === 'input.range') await app.keyboard.press('Tab');
      await expect(f.locator(what)).toBeFocused();
      let last = from;
      for (let i = 0; i < 12; i++) {
        await app.keyboard.down(key);
        const size = await shown(app);
        expect(size, `${what}, repeat ${i}`).toBeGreaterThan(last);
        expect(await sizes(app), `${what}, repeat ${i}`).toEqual(Array(11).fill(size));
        last = size;
      }
      expect(await steps(app), what).toBe(n);
      await app.keyboard.up(key);
      expect(await steps(app), what).toBe(n + 1);
      await expect(f.locator(what)).toBeFocused();
      // (left with the key still down)
      await app.keyboard.down(key);
      await f.locator(what).evaluate(e => (e as HTMLElement).blur());
      expect(await steps(app), what).toBe(n + 2);
      await app.keyboard.up(key);
      expect(await steps(app), what).toBe(n + 2);
      // (the options drawn anew with the key down, as by a font that has loaded)
      await f.locator('.num-input').focus();
      if (what === 'input.range') await app.keyboard.press('Tab');
      await app.keyboard.down(key);
      const size = await shown(app);
      await app.evaluate(() => window.__photopane.app.update('options'));
      await settle(app);
      await app.keyboard.up(key);
      expect(await steps(app), what).toBe(n + 3);
      expect(await sizes(app), what).toEqual(Array(11).fill(size));
      await f.locator('.num-arrow').click();
    }
    await expectWhole(app);
  });

  // (the text took the keyboard from whatever Tab had reached, and Space replaced the letters selected)
  test('while a text is edited, Tab goes on from the Size field to the next control; a value picked from a list gives the text the keyboard back', async ({ app }) => {
    await build(app);
    await app.keyboard.press('Enter');
    await inText(app);
    const input = field(app).locator('.num-input'), next = app.locator('.optionsbar .opt-swatch');
    for (const typed of [null, '64']) {
      await input.click();
      if (typed) await input.fill(typed);
      await app.keyboard.press('Tab');
      await settle(app);
      await app.waitForTimeout(100);
      await expect(next).toBeFocused();
    }
    expect(await sizes(app)).toEqual(Array(11).fill(64));
    const leading = field(app, 'Leading');
    await leading.locator('.num-arrow').click();
    await leading.locator('.num-preset', { hasText: /^150 / }).click();
    await inText(app);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.leading)).toBe(1.5);
  });

  // (some of the letters: the number went to none of them in WebKit)
  test('a size typed for the letters selected, then Italic clicked: they get both, the others neither', async ({ app }) => {
    await build(app);
    await app.keyboard.press('Enter');
    await inText(app);
    await app.keyboard.press('Home');
    for (let i = 0; i < 3; i++) await app.keyboard.press('Shift+ArrowRight');
    await field(app).locator('.num-input').click();
    await field(app).locator('.num-input').fill('77');
    await app.locator('.optionsbar .seg-btn[title="Italic"], .optionsbar .seg-btn[data-tip="Italic"]').click();
    await settle(app);
    expect(await sizes(app)).toEqual([...Array(3).fill(77), ...Array(8).fill(30)]);
    expect(await app.evaluate(() => window.__photopane.app.doc!.active!.text!.runs!.map(r => [r.len, !!r.s.italic]))).toEqual([[3, true], [8, false]]);
    await inText(app);
  });

  // (it was closed at once, the number lost with it: there was nothing to save yet)
  test('a number typed, then the picture closed with a middle click on its tab: it is asked about, the number in it', async ({ app }) => {
    await build(app);
    await app.evaluate(() => { window.__photopane.app.doc!.dirty = false; });
    await field(app).locator('.num-input').click();
    await field(app).locator('.num-input').fill('72');
    await app.locator('.tab').first().click({ button: 'middle' });
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await sizes(app)).toEqual(Array(11).fill(72));
    expect(await app.evaluate(() => window.__photopane.app.doc!.dirty)).toBe(true);
  });

  // (the letters went to the list, each changed the weight, and none came to the text)
  for (const [how, key] of [['Esc', 'Escape'], ['the same weight chosen again', 'Enter']] as const) test(`the list of weights opened with the mouse and closed with nothing changed (${how}): what is typed next goes to the text`, async ({ app }) => {
    await build(app);
    await app.keyboard.press('Enter');
    await inText(app);
    const list = app.locator('.optionsbar .weight-select');
    const text = () => app.evaluate(() => { const t = window.__photopane.app.doc!.active!.text!; return [t.text, t.weight ?? 400]; });
    const [was, weight] = await text();
    await list.click();
    await app.waitForTimeout(300);
    await app.keyboard.press(key);
    await app.waitForTimeout(300);
    await app.keyboard.type(' best');
    await settle(app);
    expect(await text()).toEqual([was + ' best', weight]);
    await inText(app);
    await app.keyboard.press('Escape');
    expect(await app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  });

  // (the list lost the keyboard with the first one)
  for (const edited of [false, true]) test(`each arrow key in the list of weights reached with Tab picks the next one${edited ? ', with a text edited too' : ''}; Ctrl+Z there undoes it, and after a choice with the mouse the list lets the keys go`, async ({ app }) => {
    await build(app);
    if (edited) { await app.keyboard.press('Enter'); await inText(app); }
    const list = app.locator('.optionsbar .weight-select');
    const weights = () => app.evaluate(() => { const t = window.__photopane.app.doc!.active!.text!; return [t.weight ?? 400, t.bold]; });
    const n = await steps(app);
    await field(app).locator('.num-input').click();
    await app.keyboard.press('Shift+Tab');
    await expect(list).toBeFocused();
    for (const [i, w] of [500, 600, 700].entries()) {
      // (held down it chooses once)
      for (let k = 0; k <= i; k++) await app.keyboard.down('ArrowDown');
      await app.keyboard.up('ArrowDown');
      await settle(app);
      await app.waitForTimeout(50);
      expect(await weights()).toEqual([w, w >= 600]);
      await expect(list).toHaveValue(String(w));
      await expect(list).toBeFocused();
      expect(await steps(app)).toBe(edited ? n : n + i + 1);
    }
    await expectWhole(app);
    if (edited) {
      // (the text goes on from there, and the whole edit is one step)
      await field(app).locator('.num-input').click();
      await app.keyboard.press('Enter');
      await inText(app);
    } else {
      await undo(app);
      expect(await weights()).toEqual([600, true]);
      await expect(list).toHaveValue('600');
      expect(await steps(app)).toBe(n + 2);
    }
    // (opened with a click; what is chosen in a native list is told by its `change` alone)
    await list.click();
    await list.selectOption('300');
    await settle(app);
    expect(await weights()).toEqual([300, false]);
    await expect(list).not.toBeFocused();
    if (edited) {
      await inText(app);
      await app.keyboard.press('Escape');
      expect(await steps(app)).toBe(n + 1);
    } else {
      expect(await steps(app)).toBe(n + 3);
      await app.keyboard.press('v');
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('move');
    }
  });

  // (a finger's drag that the browser takes to scroll with ends so)
  test('a drag on a label cut short is one Undo step as far as it came, and the next change counts', async ({ app }) => {
    await build(app);
    const n = await steps(app), b = (await field(app).locator('.num-label').boundingBox())!;
    await app.mouse.move(b.x + 5, b.y + b.height / 2);
    await app.mouse.down();
    await app.mouse.move(b.x + 45, b.y + b.height / 2, { steps: 4 });
    await settle(app);
    const size = await shown(app);
    expect(size).toBeGreaterThan(30);
    await app.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')));
    expect(await steps(app)).toBe(n + 1);
    await letGo(app);
    expect(await sizes(app)).toEqual(Array(11).fill(size));
    expect(await steps(app)).toBe(n + 1);
    await slideTo(app, 0.2);
    expect(await sizes(app)).toEqual(Array(11).fill(await shown(app)));
    expect(await steps(app)).toBe(n + 2);
  });

  test('leading and tracking dragged on their labels show at once, one Undo step each', async ({ app }) => {
    await build(app, [{ ...TWO[1], text: 'Two\nlines' }]);
    const n = await steps(app);
    const text = () => app.evaluate(() => { const l = window.__photopane.app.doc!.active!; return { leading: l.text!.leading, tracking: l.text!.tracking, w: l.content.w, h: l.content.h }; });
    let done = 0;
    for (const [label, key, side] of [['Leading', 'leading', 'h'], ['Tracking', 'tracking', 'w']] as const) {
      const b = (await field(app, label).locator('.num-label').boundingBox())!, was = await text();
      await app.mouse.move(b.x + 5, b.y + b.height / 2);
      await app.mouse.down();
      await app.mouse.move(b.x + 65, b.y + b.height / 2, { steps: 5 });
      await settle(app);
      const during = await text();
      expect(during[key], label).toBeGreaterThan(was[key]);
      expect(during[side], label).toBeGreaterThan(was[side]);
      expect(await steps(app)).toBe(n + done);
      await letGo(app);
      expect(await text()).toEqual(during);
      expect(await steps(app)).toBe(n + ++done);
    }
    await expectWhole(app);
  });
});
