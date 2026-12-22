import { test, expect, pixel, difference, expectColor } from './helpers';
import type { Page } from '@playwright/test';

// Copy Layer Style and Paste Layer Style in a layer's right-click menu (core/stylecopy.ts): Copy keeps the style of
// the layer (its effects and fill opacity, not its blend mode or opacity), unavailable on a layer without one; Paste
// puts it on every layer selected in place of theirs, as one History step, in any tab, unavailable until something is
// copied. (A click reaches the page a moment after it is sent: what it changes is waited for with expect.poll.)

/** A layer's name in the Layers panel. */
const row = (app: Page, name: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${name}$`) });
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const layer = (app: Page, name: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!, name);
const selectedNames = (app: Page) => app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name));
/** The layers with all their properties (but which one is active), and the picture. */
const state = (app: Page) => app.evaluate(async () => {
  const pp = window.__photopane;
  await pp.settle();
  const p = pp.pixels();
  return { layers: pp.layers().map(l => ({ ...l, active: false })), picture: { width: p.width, height: p.height, data: p.data } };
});
async function expectState(app: Page, want: Awaited<ReturnType<typeof state>>) {
  await expect.poll(async () => (await state(app)).layers).toEqual(want.layers);
  expect(difference((await state(app)).picture, want.picture).max).toBe(0);
}
/** These layers selected with clicks on their names: the first one, the others with Ctrl. */
async function choose(app: Page, ...list: string[]) {
  await row(app, list[0]).click();
  for (const n of list.slice(1)) await row(app, n).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(async () => (await selectedNames(app)).sort()).toEqual([...list].sort());
}
async function openMenu(app: Page, name: string) {
  await row(app, name).click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
}
const menuItem = (app: Page, label: string) => app.locator('.ctx-menu > .menu-item', { has: app.locator('.mi-label', { hasText: new RegExp(`^${label}$`) }) });
/** A command from the right-click menu of a layer's row. */
async function fromMenu(app: Page, name: string, label: string) {
  await openMenu(app, name);
  await expect(menuItem(app, label)).not.toHaveClass(/disabled/);
  await menuItem(app, label).click();
  await expect(app.locator('.ctx-menu')).toHaveCount(0);
}
/** Whether an item of a layer's right-click menu is available; the menu is closed again. */
async function available(app: Page, name: string, label: string) {
  await openMenu(app, name);
  await expect(menuItem(app, label)).toHaveCount(1);
  const on = !(await menuItem(app, label).getAttribute('class'))!.includes('disabled');
  await app.keyboard.press('Escape');
  await expect(app.locator('.ctx-menu')).toHaveCount(0);
  return on;
}

const BLACK = [0, 0, 0, 255], YELLOW = [255, 220, 0, 255];
/** The gradient a glow keeps from a PSD (plain data). */
const KEPT = { gradient: { name: 'From the file', stops: [1, 2, 3] }, method: 'perceptual', shown: { r: 250, g: 250, b: 200 } };

/**
 * A white 120 × 40 picture with three 40 × 40 squares: A red, B green, C blue. A has a style: two strokes inside (black
 * 4 px over yellow 8 px), an inner glow keeping a PSD gradient, half its fill; and its own blend mode and opacity.
 * C has a blend mode and opacity of its own.
 */
async function squares(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 120, height: 40, name: 'One' });
    await pp.addLayer({ name: 'A', x: 0, width: 40, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'B', x: 40, width: 40, fill: 'rgb(40,180,40)' });
    await pp.addLayer({ name: 'C', x: 80, width: 40, fill: 'rgb(40,40,220)', blend: 'multiply', opacity: 0.8 });
  });
  await app.evaluate(async kept => {
    const pp = window.__photopane, id = pp.layers().find(l => l.name === 'A')!.id;
    await pp.setLayer(id, {
      fillOpacity: 0.5, blend: 'darken', opacity: 0.9,
      effects: {
        stroke: [
          { enabled: true, size: 4, position: 'inside', color: { r: 0, g: 0, b: 0 } },
          { enabled: true, size: 8, position: 'inside', color: { r: 255, g: 220, b: 0 } },
        ],
        innerGlow: { enabled: true, size: 2, color: { r: 250, g: 250, b: 200 }, fileGradient: kept },
      },
    });
  }, KEPT);
}

test.describe('Copy Layer Style and Paste Layer Style', () => {
  test('Copy is unavailable on a layer without a style, Paste until a style is copied', async ({ app }) => {
    await squares(app);
    expect(await available(app, 'B', 'Copy Layer Style')).toBe(false);
    expect(await available(app, 'B', 'Paste Layer Style')).toBe(false);
    expect(await available(app, 'A', 'Copy Layer Style')).toBe(true);
    expect(await available(app, 'A', 'Paste Layer Style')).toBe(false);
    const steps = (await history(app)).index;
    await fromMenu(app, 'A', 'Copy Layer Style');
    // (copying changes nothing: no step)
    expect((await history(app)).index).toBe(steps);
    expect(await available(app, 'B', 'Paste Layer Style')).toBe(true);
    // a fill less than full is a style too, an effect hidden with its eye too
    await app.evaluate(async () => {
      const pp = window.__photopane, id = (n: string) => pp.layers().find(l => l.name === n)!.id;
      await pp.setLayer(id('B'), { fillOpacity: 0.8 });
      await pp.setLayer(id('C'), { effects: { satin: { enabled: false, _hidden: true } } });
    });
    expect(await available(app, 'B', 'Copy Layer Style')).toBe(true);
    expect(await available(app, 'C', 'Copy Layer Style')).toBe(true);
  });

  test('Clear Layer Style takes the same view of a style: effects hidden with their eye are cleared too, and undone', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(pp.layers().find(l => l.name === 'C')!.id, { effects: { satin: { enabled: false, _hidden: true } } });
    });
    const before = await layer(app, 'C');
    expect(await available(app, 'C', 'Copy Layer Style')).toBe(true);
    expect(await available(app, 'C', 'Clear Layer Style')).toBe(true);
    const steps = (await history(app)).index;
    await fromMenu(app, 'C', 'Clear Layer Style');
    await expect.poll(async () => (await layer(app, 'C')).effects.satin._hidden ?? false).toBe(false);
    expect(await available(app, 'C', 'Copy Layer Style')).toBe(false);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    await app.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await layer(app, 'C')).effects).toEqual(before.effects);
  });

  test('pasted on another layer it replaces that layer\'s style, its blend mode and opacity stay; one step, undone and redone exactly', async ({ app }) => {
    await squares(app);
    // B has a style of its own, which goes
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(pp.layers().find(l => l.name === 'B')!.id, { blend: 'screen', opacity: 0.95, effects: { colorOverlay: [{ enabled: true, color: { r: 0, g: 0, b: 255 } }] } });
    });
    const before = await state(app);
    const steps = (await history(app)).index;
    const a = await layer(app, 'A');

    await fromMenu(app, 'A', 'Copy Layer Style');
    await fromMenu(app, 'B', 'Paste Layer Style');
    await expect.poll(async () => (await layer(app, 'B')).effects).toEqual(a.effects);
    const b = await layer(app, 'B');
    expect(b.effects.stroke).toHaveLength(2);
    expect(b.effects.innerGlow.fileGradient).toEqual(KEPT);
    expect(b.effects.colorOverlay.some(f => f.enabled)).toBe(false);
    expect(b).toMatchObject({ fillOpacity: 0.5, blend: 'screen', opacity: 0.95 });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.pasteStyle');
    // A as it was
    expect(await layer(app, 'A')).toEqual({ ...a });
    const pasted = await state(app);

    await app.keyboard.press('Control+z');
    await expectState(app, before);
    await app.keyboard.press('Control+Shift+z');
    await expectState(app, pasted);
  });

  test('the style pasted is drawn as the source\'s: its strokes and its fill', async ({ app }) => {
    await squares(app);
    // A and B the same mode and opacity, so that their pixels compare
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(pp.layers().find(l => l.name === 'A')!.id, { blend: 'normal', opacity: 1 });
    });
    await fromMenu(app, 'A', 'Copy Layer Style');
    await fromMenu(app, 'B', 'Paste Layer Style');
    // (an edge of the picture is not an edge of the shape: A's strokes are along its right side, B's along all four)
    await expect.poll(() => pixel(app, 78, 20)).toEqual(await pixel(app, 38, 20));
    expectColor(await pixel(app, 41, 20), BLACK, 2, 'the black stroke');
    expectColor(await pixel(app, 46, 20), YELLOW, 2, 'the yellow stroke under it');
    expectColor(await pixel(app, 60, 20), [148, 218, 148, 255], 3, 'B at half its fill');
    for (const [x, y] of [[38, 20], [33, 20], [38, 30]]) expectColor(await pixel(app, x + 40, y), await pixel(app, x, y), 2, `${x}, ${y}`);
    expectColor(await pixel(app, 20, 20), [238, 148, 148, 255], 3, 'A at half its fill');
  });

  test('pasted on several layers selected, each gets it, as one step', async ({ app }) => {
    await squares(app);
    const before = await state(app);
    const steps = (await history(app)).index;
    const a = await layer(app, 'A');
    await fromMenu(app, 'A', 'Copy Layer Style');
    await choose(app, 'B', 'C', 'Background');
    await fromMenu(app, 'C', 'Paste Layer Style');
    await expect.poll(async () => (await layer(app, 'C')).effects).toEqual(a.effects);
    for (const n of ['B', 'Background']) expect((await layer(app, n)).effects).toEqual(a.effects);
    expect(await layer(app, 'C')).toMatchObject({ fillOpacity: 0.5, blend: 'multiply', opacity: 0.8 });
    expect(await layer(app, 'B')).toMatchObject({ fillOpacity: 0.5, blend: 'normal', opacity: 1 });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.pasteStyle');
    await app.keyboard.press('Control+z');
    await expectState(app, before);
  });

  test('pasted in another tab, after the picture it came from is closed', async ({ app }) => {
    await squares(app);
    const a = await layer(app, 'A');
    await fromMenu(app, 'A', 'Copy Layer Style');
    const one = await app.evaluate(() => window.__photopane.document().id);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 60, height: 60, name: 'Two' });
      await pp.addLayer({ name: 'D', x: 10, y: 10, width: 40, height: 40, fill: 'rgb(40,40,40)', blend: 'overlay' });
    });
    await app.evaluate(id => window.__photopane.closeDocument(id), one);
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().map(d => d.name))).toEqual(['Two']);
    const steps = (await history(app)).index;
    await fromMenu(app, 'D', 'Paste Layer Style');
    await expect.poll(async () => (await layer(app, 'D')).effects).toEqual(a.effects);
    expect(await layer(app, 'D')).toMatchObject({ fillOpacity: 0.5, blend: 'overlay', opacity: 1 });
    expect(await history(app)).toMatchObject({ index: steps + 1 });
  });

  test('the style copied is the one the layer had then: changing it afterwards does not change what is pasted', async ({ app }) => {
    await squares(app);
    const a = await layer(app, 'A');
    await fromMenu(app, 'A', 'Copy Layer Style');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(pp.layers().find(l => l.name === 'A')!.id, {
        fillOpacity: 1,
        effects: { stroke: [{ size: 1, color: { r: 0, g: 0, b: 255 } }], innerGlow: { fileGradient: { gradient: {}, shown: { r: 1, g: 1, b: 1 } } } },
      });
    });
    await fromMenu(app, 'B', 'Paste Layer Style');
    await expect.poll(async () => (await layer(app, 'B')).effects).toEqual(a.effects);
    expect((await layer(app, 'B')).fillOpacity).toBe(0.5);
    // pasted again on C: B and C share nothing
    await fromMenu(app, 'C', 'Paste Layer Style');
    await expect.poll(async () => (await layer(app, 'C')).effects).toEqual(a.effects);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setLayer(pp.layers().find(l => l.name === 'B')!.id, { effects: { stroke: [{ size: 2 }] } });
    });
    expect((await layer(app, 'C')).effects).toEqual(a.effects);
  });
});
