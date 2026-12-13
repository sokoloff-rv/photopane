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
    // (its state said to screen readers too: pressed while the effects are shown)
    await expect(masterEye(app)).toHaveAttribute('aria-pressed', 'true');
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
    await expect(masterEye(app)).toHaveAttribute('aria-pressed', 'false');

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

// The effects' rows stand one step in from the «Effects» row, nested in it, and the arrow after its label folds them
// (the «Effects» row with its eye stays) and unfolds them again: the panel's state, no History step, no double click of
// the row; the fx button still folds the whole list and keeps the arrow's state. The «Effects» row's eye and the arrow
// are the colour of its label.

const fold = (app: Page) => head(app).locator('.lfx-fold');
const effectRows = (app: Page) => app.locator('.layers-list .lfx-row:not(.head)');
const left = (loc: ReturnType<Page['locator']>) => loc.evaluate(e => e.getBoundingClientRect().left);
/** The left edges of the eyes and labels of the «Effects» row and of the effects' rows after it (up to the next layer). */
async function columns(app: Page, layer: string) {
  return app.evaluate(name => {
    const rows = [...document.querySelectorAll('.layers-list > *')];
    const at = rows.findIndex(r => r.classList.contains('lrow') && r.querySelector('.lrow-name')?.textContent === name);
    const x = (r: Element, s: string) => r.querySelector(s)!.getBoundingClientRect().left;
    const head = rows[at + 1], fx = [];
    for (let i = at + 2; i < rows.length && rows[i].classList.contains('lfx-row'); i++) fx.push({ eye: x(rows[i], '.lrow-eye'), label: x(rows[i], '.lfx-label') });
    return { head: { eye: x(head, '.lrow-eye'), label: x(head, '.lfx-label') }, fx };
  }, layer);
}
async function nested(app: Page, layer: string, effects: number) {
  const { head, fx } = await columns(app, layer);
  expect(fx).toHaveLength(effects);
  for (const r of fx) {
    // one step in (about the eye's width), every effect's eye in one column
    expect(r.eye - head.eye).toBeGreaterThanOrEqual(10);
    expect(r.eye - head.eye).toBeLessThanOrEqual(30);
    expect(r.label - head.label).toBeCloseTo(r.eye - head.eye, 0);
    expect(r.eye).toBeCloseTo(fx[0].eye, 1);
  }
  return fx[0].eye - head.eye;
}
/** The colour an element is seen in: its colour and the opacity of it and of what holds it, up to its row. */
const look = (loc: ReturnType<Page['locator']>) => loc.evaluate(e => {
  let o = 1;
  for (let x: Element | null = e; x && !x.classList.contains('layers-list'); x = x.parentElement) o *= parseFloat(getComputedStyle(x).opacity);
  return { color: getComputedStyle(e).color, opacity: Math.round(o * 100) / 100 };
});

test.describe('the effects nested under a layer\'s Effects row', () => {
  test('stand one step in from the Effects row, at the top and in a group, at every text size', async ({ app }) => {
    await styled(app);
    const step = await nested(app, 'Box', 3);
    // the same layer in a group: the whole block one group step in, the effects still nested
    const before = await left(masterEye(app));
    await app.evaluate(() => window.__photopane.run('groupLayers'));
    await expect(app.locator('.layers-list .lrow.group')).toHaveCount(1);
    await expect.poll(() => left(masterEye(app))).toBeGreaterThan(before + 10);
    expect(await nested(app, 'Box', 3)).toBeCloseTo(step, 1);

    // the largest text size
    await app.addInitScript(() => { try { localStorage.setItem('pp.textSize', 'xlarge'); } catch { /* no storage */ } });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    expect(await app.evaluate(() => document.documentElement.dataset.textSize)).toBe('xlarge');
    await styled(app);
    await nested(app, 'Box', 3);
    await app.evaluate(() => window.__photopane.run('groupLayers'));
    await expect(app.locator('.layers-list .lrow.group')).toHaveCount(1);
    await nested(app, 'Box', 3);
  });

  test('the arrow folds them under the Effects row and unfolds them; no step, Layer Style does not open', async ({ app }) => {
    await styled(app);
    const steps = await history(app);
    await expect(effectRows(app)).toHaveCount(3);
    // (unfolded: the chevron of the open list, as on the fx button)
    const badge = app.locator('.layers-list .lrow-fx .ico');
    expect(await fold(app).locator('.ico').innerHTML()).toBe(await badge.innerHTML());
    const open = await fold(app).innerHTML();
    await expect(fold(app)).toHaveAttribute('aria-label', 'Fold or unfold the list of effects');
    // (its state said to screen readers too)
    await expect(fold(app)).toHaveAttribute('aria-expanded', 'true');

    await fold(app).click();
    await expect(effectRows(app)).toHaveCount(0);
    await expect(head(app)).toHaveCount(1);
    await expect(masterEye(app)).toBeVisible();
    await expect(head(app)).toHaveClass(/\bend\b/);
    expect(await fold(app).innerHTML()).not.toBe(open);
    await expect(fold(app)).toHaveAttribute('aria-expanded', 'false');
    expect(await history(app)).toEqual(steps);
    await drawn(app);

    await fold(app).click();
    await expect(effectRows(app)).toHaveCount(3);
    expect(await fold(app).innerHTML()).toBe(open);
    expect(await history(app)).toEqual(steps);

    // two quick clicks on it: no Layer Style, no step
    await fold(app).dblclick();
    await app.waitForTimeout(500);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    expect(await history(app)).toEqual(steps);
    // (each click that reaches it folds or unfolds: open again after two)
    if (await effectRows(app).count() === 0) await fold(app).click();
    await expect(effectRows(app)).toHaveCount(3);

    // folded, a double click on the Effects row still opens Layer Style
    await fold(app).click();
    await expect(effectRows(app)).toHaveCount(0);
    await head(app).locator('.lfx-label').dblclick();
    const dlg = dialog(app, 'Layer Style — Box');
    await expect(dlg).toBeVisible();
    await dlg.locator('.btn', { hasText: /^Cancel$/ }).click();
    await expect(dlg).toHaveCount(0);
    await expect(effectRows(app)).toHaveCount(0);
  });

  test('the fx button folds the whole list and keeps the arrow\'s state; the eye of the Effects row works while folded', async ({ app }) => {
    const plain = await styled(app);
    const badge = app.locator('.layers-list .lrow-fx');
    await fold(app).click();
    await expect(effectRows(app)).toHaveCount(0);

    await badge.click();
    await expect(head(app)).toHaveCount(0);
    // (a moment between, so that the two clicks are not one double click opening Layer Style)
    await app.waitForTimeout(400);
    await badge.click();
    await expect(head(app)).toHaveCount(1);
    await expect(effectRows(app)).toHaveCount(0);

    // the eye of the Effects row, folded: all hidden, one step, still folded
    const steps = (await history(app)).index, shown = await masterEye(app).innerHTML();
    await masterEye(app).click();
    await plainAs(app, plain);
    expect((await box(app)).effects.disabled).toBe(true);
    expect((await history(app)).index).toBe(steps + 1);
    await expect.poll(() => masterEye(app).innerHTML()).not.toBe(shown);
    await expect(effectRows(app)).toHaveCount(0);

    // unfolded: the rows dimmed, the Color Overlay hidden with its own eye
    await fold(app).click();
    await expect.poll(() => offRows(app)).toEqual(['Stroke', 'Color Overlay', 'Drop Shadow']);
    expect(await shut(app, masterEye(app))).toBe(true);
    await masterEye(app).click();
    await drawn(app);
    await expect.poll(() => offRows(app)).toEqual(['Color Overlay']);
  });

  test('the eye of the Effects row and the arrow are the colour of its label: as it is, pointed at, with the effects off, in every theme', async ({ app }) => {
    await styled(app);
    const label = head(app).locator('.lfx-label');
    const eye = masterEye(app).locator('svg'), arrow = fold(app).locator('svg');
    const same = async (what: string) => {
      const want = await look(label);
      expect(await look(eye), `the eye, ${what}`).toEqual(want);
      expect(await look(arrow), `the arrow, ${what}`).toEqual(want);
      return want.color;
    };
    for (const theme of ['dark', 'grey', 'light']) {
      await app.evaluate(t => { if (t === 'dark') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t; }, theme);
      await app.mouse.move(2, 2);
      const color = await same(`${theme}, as it is`);
      // muted, as the label: not the colour of an effect's eye
      expect(await look(fxEye(app, 'Stroke').locator('svg'))).not.toEqual(await look(label));
      await label.hover();
      await same(`${theme}, the row pointed at`);
      await masterEye(app).hover();
      expect(await same(`${theme}, the eye pointed at`)).toBe(color);
      await fold(app).hover();
      expect(await same(`${theme}, the arrow pointed at`)).toBe(color);
    }
    await masterEye(app).click();
    await expect.poll(() => shut(app, masterEye(app))).toBe(true);
    await app.mouse.move(2, 2);
    await same('with the effects off');
  });

  test('in the narrowest panel, at Extra large text in Russian, every name keeps to its one line and the eyes to their column', async ({ app }) => {
    await app.addInitScript(() => { try { localStorage.setItem('pp.textSize', 'xlarge'); localStorage.setItem('pp.lang', 'ru'); } catch { /* no storage */ } });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200 });
      const long = { stroke: [{ enabled: true }], innerGlow: { enabled: true }, gradientOverlay: [{ enabled: false, _hidden: true }], outerGlow: { enabled: true } };
      for (const name of ['Inner', 'Top']) {
        const l = await pp.addLayer({ name, x: 40, y: 40, width: 100, height: 60, fill: '#3366cc' });
        await pp.setLayer(l.id, { effects: long });
        // (the first one into a group)
        if (name === 'Inner') await pp.run('groupLayers');
      }
      await pp.settle();
    });
    // the right column dragged to its narrowest
    const split = (await app.locator('.panels-splitter').boundingBox())!;
    const right = async () => (await app.locator('.panel.layers').boundingBox())!.width;
    await app.mouse.move(split.x + split.width / 2, split.y + 200);
    await app.mouse.down();
    await app.mouse.move(split.x + 400, split.y + 200, { steps: 6 });
    await app.mouse.move(split.x + 900, split.y + 200, { steps: 6 });
    await app.mouse.up();
    await expect.poll(right).toBeLessThan(240);
    await expect(app.locator('.layers-list .lfx-row:not(.head)')).toHaveCount(8);

    for (const [layer, depth] of [['Top', 0], ['Inner', 1]] as const) {
      const { head, fx } = await columns(app, layer);
      expect(fx, `${layer}: four effects`).toHaveLength(4);
      for (const r of fx) {
        expect(r.eye - head.eye, `${layer} (depth ${depth}): nested`).toBeGreaterThanOrEqual(10);
        expect(r.eye, `${layer}: one column`).toBeCloseTo(fx[0].eye, 1);
      }
    }
    // each name on one line, inside its row, no row over another
    const rows = await app.locator('.layers-list .lfx-row').evaluateAll(rs => rs.map(r => {
      const b = r.getBoundingClientRect(), lb = r.querySelector('.lfx-label')!, l = lb.getBoundingClientRect();
      return { text: lb.textContent, top: b.top, bottom: b.bottom, right: b.right, label: { top: l.top, bottom: l.bottom, right: l.right, height: l.height, font: parseFloat(getComputedStyle(lb).fontSize) } };
    }));
    expect(rows.map(r => r.text)).toContain('Внутреннее свечение');
    for (const [i, r] of rows.entries()) {
      expect(r.label.height, `${r.text}: one line`).toBeLessThan(r.label.font * 1.6);
      expect(r.label.top, `${r.text}: inside its row`).toBeGreaterThanOrEqual(r.top - 0.5);
      expect(r.label.bottom, `${r.text}: inside its row`).toBeLessThanOrEqual(r.bottom + 0.5);
      expect(r.label.right, `${r.text}: inside its row`).toBeLessThanOrEqual(r.right + 0.5);
      if (i && rows[i - 1].bottom <= r.top + 30) expect(r.top, `${r.text}: below the row above`).toBeGreaterThanOrEqual(rows[i - 1].bottom - 0.5);
    }
    // a name cut short shows whole in its tooltip
    const cut = app.locator('.layers-list .lfx-label', { hasText: /^Внутреннее свечение$/ }).first();
    if (await cut.evaluate(e => e.scrollWidth > e.clientWidth)) {
      await cut.hover();
      await expect(cut).toHaveAttribute('data-tip', 'Внутреннее свечение');
    }
  });
});

test.describe('the effects\' eyes and crosses, clicked while new text is typed', () => {
  const controls: [string, (app: Page) => ReturnType<Page['locator']>, string][] = [
    ['the eye of the Effects row', app => masterEye(app), 'h.layerProps'],
    ['an effect\'s eye', app => fxEye(app, 'Stroke'), 'h.layerProps'],
    ['an effect\'s cross', app => fxRow(app, 'Stroke').locator('.lfx-del'), 'h.deleteFx'],
  ];
  for (const [what, control, step] of controls) {
    test(`${what}: the text is finished first, so no undone and redone step brings back text erased after it`, async ({ app }) => {
      await styled(app);
      await app.evaluate(() => window.__photopane.setTool('text'));
      const at = await app.evaluate(() => window.__photopane.toScreen(30, 30));
      await app.mouse.click(at.x, at.y);
      await app.waitForFunction(() => window.__photopane.tool().busy && document.activeElement?.tagName === 'TEXTAREA');
      await app.keyboard.type('draft');
      const texts = () => app.evaluate(() => window.__photopane.layers().filter(l => l.kind === 'text').map(l => l.text));
      await expect.poll(texts).toEqual(['draft']);
      await control(app).click();
      // the text is a step of its own before the effects' one, and no longer being typed
      await expect.poll(async () => (await history(app)).steps.slice(-2)).toEqual(['h.text', step]);
      expect(await app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
      // (the effects' step undone and redone: the text as it was finished, which stays)
      await app.keyboard.press('Control+z');
      await expect.poll(async () => (await history(app)).steps[(await history(app)).index]).toBe('h.text');
      await app.keyboard.press('Control+Shift+z');
      await expect.poll(async () => (await history(app)).canRedo).toBe(false);
      expect(await texts()).toEqual(['draft']);
    });
  }
});
