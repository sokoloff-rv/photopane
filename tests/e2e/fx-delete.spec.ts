import { test, expect, expectColor, pixel, pixels, difference, dialog } from './helpers';
import type { Page } from '@playwright/test';

// The cross at the end of an effect's row in the Layers panel (ui/panels/layers.ts, removeEffect): shown on the row
// pointed at (and when reached with the keyboard), never on the «Effects» row; a click deletes that effect as unchecking
// it in Layer Style would (one of several of a kind goes from the list), as one History step that Undo takes back with
// the effect's settings and its own hidden state. With the last effect gone, the «Effects» row goes and the switch
// turning them all off together is cleared. Clicks on crosses are never a double click of a row.
// (A click reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const box = (app: Page) => app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Box')!);
const head = (app: Page) => app.locator('.layers-list .lfx-row.head');
const masterEye = (app: Page) => head(app).locator('.lrow-eye');
const effectRows = (app: Page) => app.locator('.layers-list .lfx-row:not(.head)');
const fxRow = (app: Page, label: string) => app.locator('.layers-list .lfx-row:not(.head)', { has: app.locator('.lfx-label', { hasText: new RegExp(`^${label}$`) }) });
const cross = (app: Page, label: string, i = 0) => fxRow(app, label).nth(i).locator('.lfx-del');
const labels = (app: Page) => effectRows(app).locator('.lfx-label').allTextContents();
const offRows = (app: Page) => effectRows(app).evaluateAll(rs => rs.filter(r => r.classList.contains('off')).map(r => r.querySelector('.lfx-label')!.textContent));
/** The crosses seen, by the label of their row. */
const shownCrosses = (app: Page) => effectRows(app).evaluateAll(rs => rs.filter(r => getComputedStyle(r.querySelector('.lfx-del')!).opacity === '1').map(r => r.querySelector('.lfx-label')!.textContent));

const WHITE = [255, 255, 255, 255], RED = [230, 30, 30, 255], BLUE = [51, 102, 204, 255];
const from = async (app: Page, at: [number, number], c: number[]) => Math.max(...(await pixel(app, ...at)).map((v, i) => Math.abs(v - c[i])));
/** On the stroke (outside the box, at its left), in the shadow (below right of it), inside the box. */
const ON_STROKE: [number, number] = [76, 100], IN_SHADOW: [number, number] = [200, 150], INSIDE: [number, number] = [150, 100];

/**
 * A white 300 × 200 picture with a blue box 140 × 80 at (80, 60): a red stroke outside and a drop shadow shown, a green
 * color overlay hidden with its own eye (or the effects given). The picture with no style: returned.
 */
async function styled(app: Page, effects?: object) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200 });
    await pp.addLayer({ name: 'Box', x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
  });
  const plain = await pixels(app);
  await app.evaluate(async effects => {
    const pp = window.__photopane;
    await pp.setLayer(pp.layers().find(l => l.name === 'Box')!.id, {
      effects: effects ?? {
        stroke: [{ enabled: true, size: 8, position: 'outside', color: { r: 230, g: 30, b: 30 } }],
        dropShadow: [{ enabled: true, distance: 14, size: 4, opacity: 1 }],
        colorOverlay: [{ enabled: false, _hidden: true, color: { r: 0, g: 200, b: 0 } }],
      },
    });
    await pp.settle();
  }, effects);
  await expect(effectRows(app)).not.toHaveCount(0);
  return plain;
}
async function plainAs(app: Page, plain: Awaited<ReturnType<typeof pixels>>) {
  await expect.poll(async () => difference(await pixels(app), plain).max).toBeLessThanOrEqual(2);
}
/** A double click as the mouse makes it: a click, a moment, a second click at the same point counted as the second. */
async function doubleClick(app: Page, b: { x: number; y: number; width: number; height: number }) {
  await app.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await app.mouse.down({ clickCount: 1 }); await app.mouse.up({ clickCount: 1 });
  await app.waitForTimeout(130);
  await app.mouse.down({ clickCount: 2 }); await app.mouse.up({ clickCount: 2 });
}
const noDialog = async (app: Page) => {
  await app.waitForTimeout(500);
  expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
};

test.describe('the cross of an effect\'s row', () => {
  test('shows on the effect row pointed at, never on the Effects row; a button named Delete Effect, shown when reached with the keyboard', async ({ app }) => {
    await styled(app);
    await expect(head(app).locator('.lfx-del')).toHaveCount(0);
    await expect(app.locator('.layers-list .lfx-del')).toHaveCount(3);
    await app.mouse.move(2, 2);
    expect(await shownCrosses(app)).toEqual([]);
    // (the row and its eye stay where they were when it shows)
    const at = await fxRow(app, 'Drop Shadow').evaluate(r => [r.querySelector('.lrow-eye')!, r.querySelector('.lfx-label')!].map(e => e.getBoundingClientRect().left));
    await fxRow(app, 'Drop Shadow').locator('.lfx-label').hover();
    await expect.poll(() => shownCrosses(app)).toEqual(['Drop Shadow']);
    expect(await fxRow(app, 'Drop Shadow').evaluate(r => [r.querySelector('.lrow-eye')!, r.querySelector('.lfx-label')!].map(e => e.getBoundingClientRect().left))).toEqual(at);
    await head(app).locator('.lfx-label').hover();
    await expect.poll(() => shownCrosses(app)).toEqual([]);
    await expect(cross(app, 'Stroke')).toHaveAttribute('aria-label', 'Delete Effect');
    expect(await cross(app, 'Stroke').evaluate(e => e.tagName)).toBe('BUTTON');

    // reached with the keyboard: seen, and Enter deletes
    await app.mouse.move(2, 2);
    await app.keyboard.press('Shift');
    await cross(app, 'Stroke').focus();
    await expect.poll(() => shownCrosses(app)).toEqual(['Stroke']);
    const steps = (await history(app)).index;
    await app.keyboard.press('Enter');
    await expect.poll(() => labels(app)).toEqual(['Color Overlay', 'Drop Shadow']);
    expect((await history(app)).index).toBe(steps + 1);
  });

  test('deletes the effect: its row goes, the layer is drawn without it; one step, which Undo takes back with its settings', async ({ app }) => {
    await styled(app);
    const own = (await box(app)).effects;
    await expect.poll(() => from(app, ON_STROKE, RED)).toBeLessThanOrEqual(2);
    const steps = (await history(app)).index;

    await fxRow(app, 'Stroke').hover();
    await cross(app, 'Stroke').click();
    await expect.poll(() => labels(app)).toEqual(['Color Overlay', 'Drop Shadow']);
    await expect.poll(() => from(app, ON_STROKE, WHITE)).toBeLessThanOrEqual(2);
    expect((await pixel(app, ...IN_SHADOW))[0]).toBeLessThan(120);
    expectColor(await pixel(app, ...INSIDE), BLUE, 3, 'inside');
    // as unchecked in Layer Style: off, with its settings
    expect((await box(app)).effects.stroke).toEqual([{ ...own.stroke[0], enabled: false }]);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.deleteFx');
    await expect(app.locator('.hist-row', { hasText: /^Delete Effect$/ })).toHaveCount(1);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);

    await app.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => from(app, ON_STROKE, RED)).toBeLessThanOrEqual(2);
    expect((await box(app)).effects).toEqual(own);
    await expect.poll(() => labels(app)).toEqual(['Stroke', 'Color Overlay', 'Drop Shadow']);
    await app.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => from(app, ON_STROKE, WHITE)).toBeLessThanOrEqual(2);

    // one hidden with its own eye: deleted, and back hidden with Undo
    await app.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => labels(app)).toEqual(['Stroke', 'Color Overlay', 'Drop Shadow']);
    await fxRow(app, 'Color Overlay').hover();
    await cross(app, 'Color Overlay').click();
    await expect.poll(() => labels(app)).toEqual(['Stroke', 'Drop Shadow']);
    expect((await box(app)).effects.colorOverlay[0]).toMatchObject({ enabled: false });
    expect((await box(app)).effects.colorOverlay[0]._hidden).toBeUndefined();
    await app.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => offRows(app)).toEqual(['Color Overlay']);
    expect((await box(app)).effects).toEqual(own);
  });

  test('of two strokes, the second one deleted leaves the first', async ({ app }) => {
    await styled(app, {
      stroke: [
        { enabled: true, size: 4, position: 'outside', color: { r: 230, g: 30, b: 30 } },
        { enabled: true, size: 14, position: 'outside', color: { r: 0, g: 160, b: 0 } },
      ],
    });
    const own = (await box(app)).effects;
    // (the first stroke over the second: red next to the box, green further out)
    const NEAR: [number, number] = [78, 100], FAR: [number, number] = [70, 100];
    await expect.poll(() => from(app, NEAR, RED)).toBeLessThanOrEqual(2);
    await expect.poll(() => from(app, FAR, [0, 160, 0, 255])).toBeLessThanOrEqual(2);
    await expect(fxRow(app, 'Stroke')).toHaveCount(2);

    await fxRow(app, 'Stroke').nth(1).hover();
    await expect.poll(() => shownCrosses(app)).toEqual(['Stroke']);
    await cross(app, 'Stroke', 1).click();
    await expect(fxRow(app, 'Stroke')).toHaveCount(1);
    await expect.poll(() => from(app, FAR, WHITE)).toBeLessThanOrEqual(2);
    expect(await from(app, NEAR, RED)).toBeLessThanOrEqual(2);
    expect((await box(app)).effects.stroke).toEqual([own.stroke[0]]);

    await app.keyboard.press('ControlOrMeta+z');
    await expect(fxRow(app, 'Stroke')).toHaveCount(2);
    expect((await box(app)).effects).toEqual(own);
    await expect.poll(() => from(app, FAR, [0, 160, 0, 255])).toBeLessThanOrEqual(2);
  });

  test('the last effect deleted takes the Effects row away and clears the switch turning them all off', async ({ app }) => {
    const plain = await styled(app, { stroke: [{ enabled: true, size: 8, position: 'outside', color: { r: 230, g: 30, b: 30 } }] });
    await masterEye(app).click();
    await expect.poll(async () => (await box(app)).effects.disabled).toBe(true);
    await plainAs(app, plain);
    const own = (await box(app)).effects;

    await fxRow(app, 'Stroke').hover();
    await cross(app, 'Stroke').click();
    await expect(head(app)).toHaveCount(0);
    await expect(effectRows(app)).toHaveCount(0);
    await expect(app.locator('.layers-list .lrow-fx')).toHaveCount(0);
    const fx = (await box(app)).effects;
    expect(fx.disabled).toBeUndefined();
    expect(fx.stroke[0].enabled).toBe(false);
    await plainAs(app, plain);

    await app.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await box(app)).effects).toEqual(own);
    await expect(head(app)).toHaveCount(1);
    await expect.poll(() => offRows(app)).toEqual(['Stroke']);
    await plainAs(app, plain);
    await app.keyboard.press('ControlOrMeta+Shift+z');
    await expect(head(app)).toHaveCount(0);

    // an effect added afterwards is drawn (not off together)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(pp.layers().find(l => l.name === 'Box')!.id, { effects: { stroke: [{ enabled: true }] } });
      await pp.settle();
    });
    await expect.poll(() => from(app, ON_STROKE, RED)).toBeLessThanOrEqual(2);
  });

  test('with all the effects turned off, one is deleted and the others stay off', async ({ app }) => {
    const plain = await styled(app);
    await masterEye(app).click();
    await plainAs(app, plain);
    const steps = (await history(app)).index;

    await fxRow(app, 'Drop Shadow').hover();
    await cross(app, 'Drop Shadow').click();
    await expect.poll(() => labels(app)).toEqual(['Stroke', 'Color Overlay']);
    expect((await box(app)).effects.disabled).toBe(true);
    await expect.poll(() => offRows(app)).toEqual(['Stroke', 'Color Overlay']);
    await plainAs(app, plain);
    expect((await history(app)).index).toBe(steps + 1);

    // shown again: the stroke, without the shadow
    await masterEye(app).click();
    await expect.poll(() => from(app, ON_STROKE, RED)).toBeLessThanOrEqual(2);
    expect(await from(app, IN_SHADOW, WHITE)).toBeLessThanOrEqual(2);
  });

  test('a double click on an effect\'s row still opens Layer Style; quick clicks on crosses open nothing', async ({ app }) => {
    await styled(app);
    await fxRow(app, 'Stroke').locator('.lfx-label').dblclick();
    const dlg = dialog(app, 'Layer Style — Box');
    await expect(dlg).toBeVisible();
    await dlg.locator('.btn', { hasText: /^Cancel$/ }).click();
    await expect(dlg).toHaveCount(0);

    // the cross of one row, then at once the cross of another
    const steps = (await history(app)).index;
    const a = (await cross(app, 'Drop Shadow').boundingBox())!, b = (await cross(app, 'Stroke').boundingBox())!;
    await app.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await app.mouse.down(); await app.mouse.up();
    await app.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await app.mouse.down(); await app.mouse.up();
    await expect.poll(() => labels(app)).toEqual(['Color Overlay']);
    await noDialog(app);
    expect((await history(app)).index).toBe(steps + 2);
  });

  test('a double click on a cross deletes that effect alone (the next one moved under the pointer stays)', async ({ app }) => {
    await styled(app);
    const own = (await box(app)).effects;
    const steps = (await history(app)).index;
    await fxRow(app, 'Stroke').hover();
    await expect.poll(() => shownCrosses(app)).toEqual(['Stroke']);
    await doubleClick(app, (await cross(app, 'Stroke').boundingBox())!);
    await expect.poll(() => labels(app)).toEqual(['Color Overlay', 'Drop Shadow']);
    await noDialog(app);
    expect((await history(app)).index).toBe(steps + 1);
    expect((await box(app)).effects).toEqual({ ...own, stroke: [{ ...own.stroke[0], enabled: false }] });

    // a single click right after a deletion still works
    await fxRow(app, 'Drop Shadow').hover();
    await cross(app, 'Drop Shadow').click();
    await expect.poll(() => labels(app)).toEqual(['Color Overlay']);
    expect((await history(app)).index).toBe(steps + 2);
  });

  test('a double click on the cross of a layer\'s last effect does not select the layer that moved under the pointer', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      await pp.addLayer({ name: 'Under', x: 10, y: 10, width: 40, height: 40, fill: '#808080' });
      const l = await pp.addLayer({ name: 'Box', x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
      await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true }] } });
      await pp.settle();
    });
    await expect(effectRows(app)).toHaveCount(1);
    expect((await box(app)).active).toBe(true);
    const steps = (await history(app)).index;
    await fxRow(app, 'Stroke').hover();
    const at = (await cross(app, 'Stroke').boundingBox())!;
    await doubleClick(app, at);
    await expect(head(app)).toHaveCount(0);
    // (the row under the pointer now is the other layer's)
    expect(await app.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.lrow')?.querySelector('.lrow-name')?.textContent, [at.x + at.width / 2, at.y + at.height / 2])).toBe('Under');
    await app.waitForTimeout(300);
    expect((await box(app)).active).toBe(true);
    expect(await app.locator('.layers-list .lrow.sel, .layers-list .lrow.on').locator('.lrow-name').allTextContents()).toEqual(['Box']);
    expect((await history(app)).index).toBe(steps + 1);
    await noDialog(app);

    // a single click on that row right after selects it
    await app.locator('.layers-list .lrow .lrow-name', { hasText: /^Under$/ }).click();
    await expect.poll(async () => (await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Under')!.active))).toBe(true);
  });

  test('a triple click on the cross of a layer\'s last effect does not select the layer that moved under the pointer either', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      await pp.addLayer({ name: 'Under', x: 10, y: 10, width: 40, height: 40, fill: '#808080' });
      const l = await pp.addLayer({ name: 'Box', x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
      await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true }] } });
      await pp.settle();
    });
    await expect(effectRows(app)).toHaveCount(1);
    const steps = (await history(app)).index;
    await fxRow(app, 'Stroke').hover();
    const at = (await cross(app, 'Stroke').boundingBox())!;
    await doubleClick(app, at);
    await expect(head(app)).toHaveCount(0);
    // the third click, on the other layer's row now under the pointer
    await app.waitForTimeout(130);
    await app.mouse.down({ clickCount: 3 }); await app.mouse.up({ clickCount: 3 });
    await app.waitForTimeout(300);
    expect((await box(app)).active).toBe(true);
    expect(await app.locator('.layers-list .lrow.sel, .layers-list .lrow.on').locator('.lrow-name').allTextContents()).toEqual(['Box']);
    expect((await history(app)).index).toBe(steps + 1);
    await noDialog(app);
  });

  test('in the narrowest panel at Extra large text, a long name keeps to one line and ends before the cross; the eyes in one column', async ({ app }) => {
    await app.addInitScript(() => { try { localStorage.setItem('pp.textSize', 'xlarge'); localStorage.setItem('pp.lang', 'ru'); } catch { /* no storage */ } });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await styled(app, { stroke: [{ enabled: true }], innerGlow: { enabled: true }, gradientOverlay: [{ enabled: false, _hidden: true }], outerGlow: { enabled: true } });
    const split = (await app.locator('.panels-splitter').boundingBox())!;
    await app.mouse.move(split.x + split.width / 2, split.y + 200);
    await app.mouse.down();
    await app.mouse.move(split.x + 400, split.y + 200, { steps: 6 });
    await app.mouse.move(split.x + 900, split.y + 200, { steps: 6 });
    await app.mouse.up();
    await expect.poll(async () => (await app.locator('.panel.layers').boundingBox())!.width).toBeLessThan(240);

    const long = fxRow(app, 'Внутреннее свечение');
    await long.locator('.lfx-label').hover();
    await expect.poll(() => shownCrosses(app)).toEqual(['Внутреннее свечение']);
    const rows = await effectRows(app).evaluateAll(rs => rs.map(r => {
      const lb = r.querySelector('.lfx-label')!, l = lb.getBoundingClientRect(), x = r.querySelector('.lfx-del')!.getBoundingClientRect(), b = r.getBoundingClientRect();
      return { text: lb.textContent, eye: r.querySelector('.lrow-eye')!.getBoundingClientRect().left, label: { right: l.right, height: l.height, font: parseFloat(getComputedStyle(lb).fontSize) }, cross: x, row: { right: b.right, top: b.top, bottom: b.bottom } };
    }));
    expect(rows).toHaveLength(4);
    expect(await long.locator('.lfx-label').evaluate(e => e.scrollWidth > e.clientWidth), 'the long name is cut short').toBe(true);
    for (const r of rows) {
      expect(r.label.height, `${r.text}: one line`).toBeLessThan(r.label.font * 1.6);
      expect(r.label.right, `${r.text}: ends before the cross`).toBeLessThanOrEqual(r.cross.left + 0.5);
      expect(r.cross.right, `${r.text}: the cross inside its row`).toBeLessThanOrEqual(r.row.right + 0.5);
      expect(r.cross.top, `${r.text}: the cross inside its row`).toBeGreaterThanOrEqual(r.row.top - 0.5);
      expect(r.eye, `${r.text}: one column`).toBeCloseTo(rows[0].eye, 1);
    }
    await expect(cross(app, 'Внутреннее свечение')).toHaveAttribute('aria-label', 'Удалить эффект');
  });

  test('Delete or Backspace on a cross reached with the keyboard deletes its effect, not the layer', async ({ app }) => {
    await styled(app);
    const layerCount = () => app.evaluate(() => window.__photopane.layers().length);
    const n = await layerCount();
    const steps = (await history(app)).index;
    // (Tab from the row's eye: its cross)
    await fxRow(app, 'Drop Shadow').locator('.lrow-eye').focus();
    await app.keyboard.press('Tab');
    await expect(cross(app, 'Drop Shadow')).toBeFocused();
    await app.keyboard.press('Delete');
    await expect.poll(() => labels(app)).toEqual(['Stroke', 'Color Overlay']);
    expect(await layerCount()).toBe(n);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.deleteFx');

    await fxRow(app, 'Stroke').locator('.lrow-eye').focus();
    await app.keyboard.press('Tab');
    await expect(cross(app, 'Stroke')).toBeFocused();
    await app.keyboard.press('Backspace');
    await expect.poll(() => labels(app)).toEqual(['Color Overlay']);
    expect(await layerCount()).toBe(n);
    expect(await history(app)).toMatchObject({ index: steps + 2 });
  });

  test('Delete held down on a cross reached with the keyboard, with a selection: the effect goes, the selected pixels stay', async ({ app }) => {
    await styled(app);
    await app.evaluate(() => window.__photopane.app.run('selectAll'));
    await expect.poll(() => app.evaluate(() => !!window.__photopane.app.doc!.selection)).toBe(true);
    const steps = (await history(app)).index;
    // (again if the list is drawn anew under the focus after Select All)
    await expect(async () => {
      await fxRow(app, 'Stroke').locator('.lrow-eye').focus();
      await app.keyboard.press('Tab');
      await expect(cross(app, 'Stroke')).toBeFocused({ timeout: 1000 });
    }).toPass();
    // the first press, then the key's own repeats (the list is drawn again in between, and the cross is gone)
    await app.keyboard.down('Delete');
    await expect.poll(() => labels(app)).toEqual(['Color Overlay', 'Drop Shadow']);
    for (let i = 0; i < 3; i++) await app.keyboard.down('Delete');
    await app.keyboard.up('Delete');
    await app.waitForTimeout(200);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.deleteFx');
    expect(await from(app, INSIDE, BLUE)).toBeLessThanOrEqual(2);
  });

  test('a touch on a laptop that has a pointer too: the unseen cross of another layer\'s effect deletes nothing, the selected layer\'s deletes; a pen deletes on any layer\'s row', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      for (const name of ['Under', 'Box']) {
        const l = await pp.addLayer({ name, x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
        await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true }], dropShadow: [{ enabled: true }] } });
      }
      await pp.settle();
    });
    await expect(effectRows(app)).toHaveCount(4);
    /** A press and a click on the cross of the `i`-th effect row, from a finger, a pen or the mouse. */
    const press = (i: number, pointerType: string) => effectRows(app).nth(i).locator('.lfx-del').evaluate((b, pointerType) => {
      const o = { pointerType, bubbles: true, cancelable: true, isPrimary: true, pointerId: 7 };
      b.dispatchEvent(new PointerEvent('pointerdown', o));
      b.dispatchEvent(new PointerEvent('pointerup', o));
      (b as HTMLElement).click();
    }, pointerType);
    const steps = (await history(app)).index;
    const under = () => app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Under')!.effects);

    // (Box, the selected layer, on top: its rows first) Under's stroke tapped with a finger: nothing goes (a tap of the
    // row: no window opens, the layer selected stays)
    await press(2, 'touch');
    await app.waitForTimeout(300);
    await expect(effectRows(app)).toHaveCount(4);
    expect((await history(app)).index).toBe(steps);
    expect(await under()).toMatchObject({ stroke: [{ enabled: true }], dropShadow: [{ enabled: true }] });
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    expect(await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Box')!.active)).toBe(true);
    // the selected layer's: a finger deletes
    await press(0, 'touch');
    await expect(effectRows(app)).toHaveCount(3);
    expect((await box(app)).effects.stroke[0].enabled).toBe(false);
    expect((await history(app)).index).toBe(steps + 1);
    // a pen (it hovers over the row first, showing the cross, as the mouse does) deletes on another layer's row: Under's
    // drop shadow
    await press(2, 'pen');
    await expect(effectRows(app)).toHaveCount(2);
    expect((await under()).dropShadow[0].enabled).toBe(false);
    expect((await history(app)).index).toBe(steps + 2);
    // and so does the mouse: Under's stroke
    await press(1, 'mouse');
    await expect(effectRows(app)).toHaveCount(1);
    expect((await under()).stroke[0].enabled).toBe(false);
    expect((await history(app)).index).toBe(steps + 3);
    expect(await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Box')!.active)).toBe(true);
  });

  test('with a touch screen beside a mouse or a touchpad, the selected layer\'s crosses are shown', async ({ app }) => {
    // (no browser here emulates a pointer that hovers together with a coarse one: the rules for any coarse pointer
    // are applied as they would be on such a laptop, on a screen that hovers)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      for (const name of ['Under', 'Box']) {
        const l = await pp.addLayer({ name, x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
        await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true }], dropShadow: [{ enabled: true }] } });
      }
      await pp.settle();
    });
    await expect(effectRows(app)).toHaveCount(4);
    await app.mouse.move(0, 0);
    const seen = () => effectRows(app).evaluateAll(rs => rs.map(r => { const s = getComputedStyle(r.querySelector('.lfx-del')!); return s.visibility === 'visible' && s.opacity === '1'; }));
    expect(await seen()).toEqual([false, false, false, false]);
    const coarse = await app.evaluate(() => {
      const rules: string[] = [];
      const walk = (list: CSSRuleList) => {
        for (const r of list) {
          if (r instanceof CSSMediaRule && /any-pointer:\s*coarse/.test(r.conditionText)) rules.push(...[...r.cssRules].map(x => x.cssText));
          else if (r instanceof CSSGroupingRule) walk(r.cssRules);
        }
      };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules); } catch { /* another origin's */ } }
      const st = document.createElement('style');
      st.textContent = rules.join('\n');
      document.head.append(st);
      return rules.length;
    });
    expect(coarse).toBeGreaterThan(0);
    // (Box, the selected layer, on top: its rows first)
    await expect.poll(seen).toEqual([true, true, false, false]);
  });
});

// A screen without a pointer to hover (a phone or a tablet): the crosses are shown on the selected layer's effect rows
// and can be tapped; on another layer's rows they are neither seen nor tapped by chance.
test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('the crosses show on the selected layer\'s effects only, and a tap deletes', async ({ app, browserName }) => {
    test.skip(!(await app.evaluate(() => matchMedia('(hover: none)').matches)), `${browserName} here does not emulate a screen without hover`);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      for (const name of ['Under', 'Box']) {
        const l = await pp.addLayer({ name, x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
        await pp.setLayer(l.id, { effects: { stroke: [{ enabled: true }], dropShadow: [{ enabled: true }] } });
      }
      await pp.settle();
    });
    await expect(effectRows(app)).toHaveCount(4);
    // (Box, the active layer, on top: its rows first)
    const seen = () => effectRows(app).evaluateAll(rs => rs.map(r => { const s = getComputedStyle(r.querySelector('.lfx-del')!); return s.visibility === 'visible' && s.opacity === '1'; }));
    expect(await seen()).toEqual([true, true, false, false]);

    // the hidden cross of the other layer's stroke: tapped, nothing goes
    const steps = (await history(app)).index;
    const hidden = (await effectRows(app).nth(2).locator('.lfx-del').boundingBox())!;
    await app.touchscreen.tap(hidden.x + hidden.width / 2, hidden.y + hidden.height / 2);
    await app.waitForTimeout(300);
    await expect(effectRows(app)).toHaveCount(4);
    expect((await history(app)).index).toBe(steps);

    const shown = (await effectRows(app).nth(0).locator('.lfx-del').boundingBox())!;
    await app.touchscreen.tap(shown.x + shown.width / 2, shown.y + shown.height / 2);
    await expect(effectRows(app)).toHaveCount(3);
    expect((await box(app)).effects.stroke[0].enabled).toBe(false);
    expect((await history(app)).index).toBe(steps + 1);
  });
});
