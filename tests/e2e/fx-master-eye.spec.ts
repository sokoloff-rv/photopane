import { readPsd } from 'ag-psd';
import { test, expect, expectColor, pixel, pixels, difference, dialog, memoryFile, waitForWrites, b64 } from './helpers';
import type { Page } from '@playwright/test';

// The eye of the «Effects» row under a layer in the Layers panel (ui/panels/layers.ts, LayerEffects.disabled): it turns
// all of the layer's effects off together and on again, each effect keeping its own state (one hidden with its own eye
// stays hidden) and settings; one History step. An effect's eye clicked while they are all off turns them on with that
// effect alone shown; Layer Style opened on such a layer turns them on, and Cancel turns them off again. The switch
// goes with Copy / Paste Layer Style, is reset by Clear Layer Style, and is kept in a PSD.
// (A click reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const box = (app: Page) => app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Box')!);
/** The rows under the layer: the «Effects» row, then one per effect (its label), and the eyes in them. */
const head = (app: Page) => app.locator('.layers-list .lfx-row.head');
const masterEye = (app: Page) => head(app).locator('.lrow-eye');
const fxRow = (app: Page, label: string) => app.locator('.layers-list .lfx-row:not(.head)', { has: app.locator('.lfx-label', { hasText: new RegExp(`^${label}$`) }) });
const fxEye = (app: Page, label: string) => fxRow(app, label).locator('.lrow-eye');
const row = (app: Page, name: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${name}$`) });
const menuItem = (app: Page, label: string) => app.locator('.ctx-menu > .menu-item', { has: app.locator('.mi-label', { hasText: new RegExp(`^${label}$`) }) });
async function fromMenu(app: Page, name: string, label: string) {
  await row(app, name).click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
  await expect(menuItem(app, label)).not.toHaveClass(/disabled/);
  await menuItem(app, label).click();
  await expect(app.locator('.ctx-menu')).toHaveCount(0);
}

const WHITE = [255, 255, 255, 255], RED = [230, 30, 30, 255], BLUE = [51, 102, 204, 255];
/** How far a pixel of the picture is from a color (the largest difference of a channel). */
const from = async (app: Page, at: [number, number], c: number[]) => Math.max(...(await pixel(app, ...at)).map((v, i) => Math.abs(v - c[i])));
/** A point on the stroke (outside the box, at its left), one in the shadow (below right of it), one inside the box. */
const ON_STROKE: [number, number] = [76, 100], IN_SHADOW: [number, number] = [200, 150], INSIDE: [number, number] = [150, 100];

/**
 * A white 300 × 200 picture with a blue box 140 × 80 at (80, 60) whose style has a red stroke outside and a drop
 * shadow, both shown, and a green color overlay hidden with its own eye. The picture with no style: returned.
 */
async function styled(app: Page, name = 'Box') {
  await app.evaluate(async name => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200 });
    await pp.addLayer({ name, x: 80, y: 60, width: 140, height: 80, fill: '#3366cc' });
  }, name);
  const plain = await pixels(app);
  await app.evaluate(async name => {
    const pp = window.__photopane;
    await pp.setLayer(pp.layers().find(l => l.name === name)!.id, {
      effects: {
        stroke: [{ enabled: true, size: 8, position: 'outside', color: { r: 230, g: 30, b: 30 } }],
        dropShadow: [{ enabled: true, distance: 14, size: 4, opacity: 1 }],
        colorOverlay: [{ enabled: false, _hidden: true, color: { r: 0, g: 200, b: 0 } }],
      },
    });
    await pp.settle();
  }, name);
  await expect(fxRow(app, 'Stroke')).toHaveCount(1);
  return plain;
}
/** The picture is the box with its stroke and shadow (the hidden overlay not drawn). */
async function drawn(app: Page) {
  await expect.poll(() => from(app, ON_STROKE, RED)).toBeLessThanOrEqual(2);
  expect((await pixel(app, ...IN_SHADOW))[0]).toBeLessThan(120);
  expectColor(await pixel(app, ...INSIDE), BLUE, 3, 'inside');
}
/** The picture is the box alone, as with no style. */
async function plainAs(app: Page, plain: Awaited<ReturnType<typeof pixels>>) {
  await expect.poll(async () => difference(await pixels(app), plain).max).toBeLessThanOrEqual(2);
}
/** Whether the eye shows the effects hidden: the same picture as the eye of the overlay hidden with its own. */
const shut = async (app: Page, eye: ReturnType<Page['locator']>) => (await eye.innerHTML()) === (await fxEye(app, 'Color Overlay').first().innerHTML());
/** The rows of the effects dimmed as off, by label. */
const offRows = (app: Page) => app.locator('.layers-list .lfx-row:not(.head)').evaluateAll(rs => rs.filter(r => r.classList.contains('off')).map(r => r.querySelector('.lfx-label')!.textContent));

test.describe('the eye of a layer\'s Effects row', () => {
  test('hides all the effects at once and shows again those that were shown, each with its settings; one step each, undone', async ({ app }) => {
    const plain = await styled(app);
    const own = (await box(app)).effects;
    await drawn(app);
    await expect.poll(() => shut(app, masterEye(app))).toBe(false);
    await expect.poll(() => offRows(app)).toEqual(['Color Overlay']);
    await expect(app.locator('.layers-list .lrow-fx')).not.toHaveClass(/\boff\b/);
    const steps = (await history(app)).index;

    await masterEye(app).click();
    await plainAs(app, plain);
    expect(await box(app)).toMatchObject({ effects: { ...own, disabled: true } });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('h.layerProps');
    // still listed, every row dimmed, the eye of the Effects row shut, the fx badge dimmed
    await expect.poll(() => shut(app, masterEye(app))).toBe(true);
    await expect.poll(() => offRows(app)).toEqual(['Stroke', 'Color Overlay', 'Drop Shadow']);
    expect(await shut(app, fxEye(app, 'Stroke'))).toBe(false);
    await expect(app.locator('.layers-list .lrow-fx')).toHaveClass(/\boff\b/);

    await masterEye(app).click();
    await drawn(app);
    expect((await box(app)).effects).toEqual(own);
    await expect.poll(() => shut(app, masterEye(app))).toBe(false);
    await expect.poll(() => offRows(app)).toEqual(['Color Overlay']);
    expect(await history(app)).toMatchObject({ index: steps + 2 });

    await app.keyboard.press('ControlOrMeta+z');
    await plainAs(app, plain);
    expect((await box(app)).effects.disabled).toBe(true);
    await app.keyboard.press('ControlOrMeta+z');
    await drawn(app);
    expect((await box(app)).effects).toEqual(own);
    await app.keyboard.press('ControlOrMeta+Shift+z');
    await plainAs(app, plain);
  });

  test('two quick clicks on it are no double click of the row: Layer Style does not open', async ({ app }) => {
    await styled(app);
    const steps = (await history(app)).index;
    await masterEye(app).dblclick();
    // (each click that reaches the eye is a step of its own; the second one can come while the list is drawn anew, as
    // with an effect's eye, and reach the list instead: it does nothing then)
    await expect.poll(async () => (await history(app)).index).toBeGreaterThan(steps);
    await app.waitForTimeout(500);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    const clicks = (await history(app)).index - steps;
    expect(clicks).toBeLessThanOrEqual(2);
    expect((await box(app)).effects.disabled).toBe(clicks === 1 ? true : undefined);
  });

  test('an effect\'s eye clicked while they are all hidden shows that effect alone, the others hidden with their own eyes; one step', async ({ app }) => {
    const plain = await styled(app);
    const own = (await box(app)).effects;
    await masterEye(app).click();
    await plainAs(app, plain);
    const steps = (await history(app)).index;

    // the shadow's eye (open, as the shadow was shown): the shadow alone
    await fxEye(app, 'Drop Shadow').click();
    await expect.poll(async () => (await box(app)).effects.disabled ?? false).toBe(false);
    const fx = (await box(app)).effects;
    expect(fx.dropShadow[0]).toMatchObject({ enabled: true });
    expect(fx.dropShadow[0]._hidden).toBeUndefined();
    expect(fx.stroke[0]).toMatchObject({ enabled: false, _hidden: true, size: 8 });
    expect(fx.colorOverlay[0]).toMatchObject({ enabled: false, _hidden: true });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    await expect.poll(() => from(app, ON_STROKE, WHITE)).toBeLessThanOrEqual(2);
    expect((await pixel(app, ...IN_SHADOW))[0]).toBeLessThan(120);
    await expect.poll(() => shut(app, masterEye(app))).toBe(false);
    await expect.poll(() => offRows(app)).toEqual(['Stroke', 'Color Overlay']);

    // undone: all hidden again, each effect in its own state as before
    await app.keyboard.press('ControlOrMeta+z');
    await plainAs(app, plain);
    expect((await box(app)).effects).toEqual({ ...own, disabled: true });

    // the overlay's eye (shut: it was hidden with its own): the overlay alone
    await fxEye(app, 'Color Overlay').click();
    await expect.poll(() => from(app, INSIDE, [0, 200, 0, 255])).toBeLessThanOrEqual(2);
    expect(await from(app, ON_STROKE, WHITE)).toBeLessThanOrEqual(2);
    await expect.poll(() => offRows(app)).toEqual(['Stroke', 'Drop Shadow']);
  });

  test('Layer Style opened on a layer with them all hidden shows them; Cancel hides them again, OK keeps them shown', async ({ app }) => {
    const plain = await styled(app);
    await masterEye(app).click();
    await plainAs(app, plain);
    const steps = (await history(app)).index;

    // a double click on the Effects row (not on its eye)
    await head(app).locator('.lfx-label').dblclick();
    const dlg = dialog(app, 'Layer Style — Box');
    await expect(dlg).toBeVisible();
    await drawn(app);
    expect((await box(app)).effects.disabled).toBeUndefined();
    await expect.poll(() => shut(app, masterEye(app))).toBe(false);
    await dlg.locator('.btn', { hasText: /^Cancel$/ }).click();
    await expect(dlg).toHaveCount(0);
    await plainAs(app, plain);
    expect((await box(app)).effects.disabled).toBe(true);
    await expect.poll(() => shut(app, masterEye(app))).toBe(true);
    expect((await history(app)).index).toBe(steps);

    // a double click on an effect's row, OK: shown, one step
    await fxRow(app, 'Stroke').locator('.lfx-label').dblclick();
    await expect(dlg).toBeVisible();
    await drawn(app);
    await dlg.locator('.btn.primary').click();
    await expect(dlg).toHaveCount(0);
    await drawn(app);
    expect((await box(app)).effects.disabled).toBeUndefined();
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.layerStyle');
    await app.keyboard.press('ControlOrMeta+z');
    await plainAs(app, plain);
  });

  test('Copy and Paste Layer Style carry them hidden; Clear Layer Style takes them away with the switch', async ({ app }) => {
    await styled(app);
    await app.evaluate(async () => window.__photopane.addLayer({ name: 'Other', x: 10, y: 10, width: 30, height: 30, fill: '#808080' }));
    await masterEye(app).click();
    await expect.poll(() => from(app, ON_STROKE, WHITE)).toBeLessThanOrEqual(2);
    const own = (await box(app)).effects;

    await fromMenu(app, 'Box', 'Copy Layer Style');
    await fromMenu(app, 'Other', 'Paste Layer Style');
    await expect.poll(async () => (await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Other')!.effects))).toEqual(own);
    // the other layer drawn without effects, its Effects row shut
    expectColor(await pixel(app, 6, 25), WHITE, 0, 'beside the other layer');
    await expect(masterEye(app)).toHaveCount(2);
    for (const eye of await masterEye(app).all()) expect(await shut(app, eye)).toBe(true);

    const steps = (await history(app)).index;
    await fromMenu(app, 'Box', 'Clear Layer Style');
    await expect.poll(async () => (await box(app)).effects.disabled ?? false).toBe(false);
    expect((await box(app)).effects.stroke[0]).toMatchObject({ enabled: false });
    expect((await box(app)).effects.stroke[0]._hidden).toBeUndefined();
    await expect(masterEye(app)).toHaveCount(1);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    await app.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await box(app)).effects).toEqual(own);
  });

  test('saved to a PSD and opened again, they are still all hidden, each effect in its own state', async ({ app }) => {
    const plain = await styled(app);
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    await masterEye(app).click();
    await plainAs(app, plain);
    const own = (await box(app)).effects;

    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PSD' }).click();
    await save.locator('input.text-input').fill('styled');
    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'styled.psd');
    const bytes = (await memoryFile(app, 'styled.psd'))!.bytes;
    const file = readPsd(bytes, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    expect(file.children!.find(c => c.name === 'Box')!.effects!.disabled).toBe(true);

    const d = await app.evaluate(b => window.__photopane.openFile(b, 'again.psd'), b64(bytes));
    expect(d.psdLosses).toEqual([]);
    const back = (await box(app)).effects;
    expect(back.disabled).toBe(true);
    expect([back.stroke[0].enabled, back.stroke[0].size, back.dropShadow[0].enabled, back.dropShadow[0].distance, back.colorOverlay[0]._hidden])
      .toEqual([own.stroke[0].enabled, own.stroke[0].size, own.dropShadow[0].enabled, own.dropShadow[0].distance, true]);
    await expect(fxRow(app, 'Stroke')).toHaveCount(1);
    await expect.poll(() => shut(app, masterEye(app))).toBe(true);
    await plainAs(app, plain);
    await masterEye(app).click();
    await drawn(app);
  });
});
