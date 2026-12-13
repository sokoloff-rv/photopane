import { test, expect, pixel, difference, clickAt, dialog } from './helpers';
import type { Page } from '@playwright/test';

// Several layers selected in the Layers panel: Free Transform (Ctrl+T), the Move tool's rotate and flip buttons and
// Ctrl+], Ctrl+[, Ctrl+Shift+], Ctrl+Shift+[ take all of them, each as one History step; what works on one layer's
// pixels or its mask (filters, corrections, Fill, Cut, Layer Style, the mask commands) is unavailable, and its keys
// do nothing. (A click or a key reaches the page a moment after it is sent: what it changes is waited for.)

const name = (app: Page, n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
const tree = (app: Page) => app.evaluate(() => window.__photopane.layers().map(l => '  '.repeat(l.depth) + l.name));
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const chosen = (app: Page) => app.evaluate(() => window.__photopane.app.layersPanel.chosen(window.__photopane.app.doc).map(l => l.name));
const layer = (app: Page, n: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!, n);
/** Where a layer's pixels are: its canvas's corner, in the picture. */
const at = async (app: Page, n: string) => { const l = await layer(app, n); return [l.x, l.y]; };
/** The picture's pixels (all of them), to compare: as drawn once what waits for the next frame is done. */
const picture = (app: Page) => app.evaluate(async () => {
  await window.__photopane.settle();
  const p = window.__photopane.pixels();
  return { width: p.width, height: p.height, data: Array.from(p.data) };
});
/** A layer's own pixel. */
const own = async (app: Page, n: string, x: number, y: number) => pixel(app, x, y, (await layer(app, n)).id);
const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const CLEAR = [0, 0, 0, 0];
const RED = [220, 40, 40, 255], BLUE = [40, 40, 220, 255];

async function choose(app: Page, ...list: string[]) {
  await name(app, list[0]).click();
  for (const n of list.slice(1)) await name(app, n).click({ modifiers: ['ControlOrMeta'] });
  await expect.poll(async () => (await chosen(app)).sort()).toEqual([...list].sort());
}
async function only(app: Page, n: string) {
  await app.evaluate(n => window.__photopane.setActiveLayer(window.__photopane.layers().find(l => l.name === n)!.id), n);
  await expect.poll(() => chosen(app)).toEqual([n]);
}
async function oneStep(app: Page, steps: number, label: string) {
  await expect.poll(async () => (await history(app)).index).toBe(steps + 1);
  expect((await history(app)).steps.at(-1)).toBe(label);
}

/** A white 200 × 40 picture with four 40 × 40 squares side by side, bottom to top: A red, B green, C blue, D yellow. */
async function squares(app: Page) {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 200, height: 40 });
    await pp.addLayer({ name: 'A', x: 0, width: 40, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'B', x: 50, width: 40, fill: 'rgb(40,180,40)' });
    await pp.addLayer({ name: 'C', x: 100, width: 40, fill: 'rgb(40,40,220)' });
    await pp.addLayer({ name: 'D', x: 150, width: 40, fill: 'rgb(220,220,40)' });
    await pp.setTool('move');
  });
}

/** Free Transform begun with Ctrl+T. */
async function transform(app: Page) {
  await app.keyboard.press('Control+t');
  await expect.poll(() => toolId(app)).toBe('transform');
  await app.evaluate(() => window.__photopane.settle());
}
/** The transform's width typed in the options bar (-100: flipped across). */
async function width(app: Page, v: string) {
  const w = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'W' }) }).locator('input.num-input');
  await w.fill(v);
  await w.press('Enter');
}
/** The transform applied with the options bar's Apply button. */
async function applied(app: Page) {
  await app.locator('.optionsbar .opt-end .btn.primary').click();
  await expect.poll(() => toolId(app)).not.toBe('transform');
}

test.describe('Free Transform with several layers selected', () => {
  test('takes them all, with the layers linked with each, in one box; as one step', async ({ app }) => {
    await squares(app);
    // D linked with C
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      for (const l of d.layers) if (l.name === 'C' || l.name === 'D') l.link = 501;
      pp.app.commit('cmd.linkLayers');
      await pp.settle();
      await pp.run('layerEdges');
    });
    await choose(app, 'A', 'C');
    const steps = (await history(app)).index, before = await picture(app);
    await transform(app);
    // flipped across the box from A to D (0…190): A goes where D was, D where A was, C where B is
    await width(app, '-100');
    // the frames of the selected layers follow the preview, each layer's own
    await expect.poll(() => app.evaluate(() => window.__photopane.layerEdges())).toEqual([
      { x: 150, y: 0, w: 40, h: 40, hover: false }, { x: 50, y: 0, w: 40, h: 40, hover: false },
    ]);
    await applied(app);
    await expect.poll(() => at(app, 'A')).toEqual([150, 0]);
    expect(await at(app, 'C')).toEqual([50, 0]);
    expect(await at(app, 'D')).toEqual([0, 0]);
    expect(await at(app, 'B')).toEqual([50, 0]);
    await expect.poll(() => pixel(app, 170, 20)).toEqual(RED);
    await oneStep(app, steps, 'cmd.freeTransform');
    await app.keyboard.press('Control+z');
    await expect.poll(() => at(app, 'A')).toEqual([0, 0]);
    expect(difference(await picture(app), before).max).toBe(0);
  });

  test('with a selection, lifts the selected pixels of each of them; Esc puts them back exactly, Enter puts them down', async ({ app }) => {
    await squares(app);
    await app.evaluate(async () => { await window.__photopane.run('layerEdges'); await window.__photopane.select({ rect: [20, 0, 100, 40] }); });
    await choose(app, 'A', 'C');
    const steps = (await history(app)).index, before = await picture(app);
    await transform(app);
    // moved 10 pixels to the right: the box goes around the two pieces (A's 20…40, C's 100…120)
    await app.keyboard.press('Shift+ArrowRight');
    // each one's frame: what is left of it and its piece where it is now
    await expect.poll(() => app.evaluate(() => window.__photopane.layerEdges())).toEqual([
      { x: 0, y: 0, w: 50, h: 40, hover: false }, { x: 110, y: 0, w: 30, h: 40, hover: false },
    ]);
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    expect(difference(await picture(app), before).max).toBe(0);
    expect((await history(app)).index).toBe(steps);

    await transform(app);
    await app.keyboard.press('Shift+ArrowRight');
    await applied(app);
    await oneStep(app, steps, 'cmd.freeTransform');
    expect(await own(app, 'A', 25, 20)).toEqual(CLEAR);
    expect(await own(app, 'A', 45, 20)).toEqual(RED);
    expect(await own(app, 'C', 105, 20)).toEqual(CLEAR);
    expect(await own(app, 'C', 125, 20)).toEqual(BLUE);
    // B, not selected, is as it was; the selection went with the pixels
    expect(await own(app, 'B', 60, 20)).toEqual([40, 180, 40, 255]);
    expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 30, y: 0, w: 100, h: 40 });
    await app.keyboard.press('Control+z');
    await expect.poll(async () => difference(await picture(app), before).max).toBe(0);
  });

  test('a type layer among them stays type when flipped; a distortion asks to rasterize them (in the plural for two), then applies as one step', async ({ app }) => {
    await squares(app);
    // a type layer made as the Type tool makes one
    await app.evaluate(() => window.__photopane.setTool('text'));
    await clickAt(app, 60, 30);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Hi');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    await app.evaluate(() => window.__photopane.setTool('move'));
    const text = (await app.evaluate(() => window.__photopane.layers().find(l => l.kind === 'text')!.name));

    await choose(app, 'A', text);
    await transform(app);
    await width(app, '-100');
    await applied(app);
    await expect.poll(async () => (await layer(app, text)).kind).toBe('text');
    expect((await layer(app, 'A')).x).toBeGreaterThan(0);

    // a second type layer (a copy of the first, Ctrl+J), the three of them selected
    await only(app, text);
    await app.keyboard.press('Control+j');
    await expect.poll(async () => (await tree(app)).includes(`${text} copy`)).toBe(true);
    await app.evaluate(() => window.__photopane.settle());
    await choose(app, 'A', text, `${text} copy`);
    // a corner dragged with Ctrl: a distortion, which type cannot take
    const steps = (await history(app)).index;
    await transform(app);
    const box = await app.evaluate(() => (window.__photopane.app.tool as any).quad as { x: number; y: number }[]);
    const p = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [box[2].x, box[2].y] as const);
    await app.keyboard.down('Control');
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    await app.mouse.move(p.x + 15, p.y - 4, { steps: 4 });
    await app.mouse.up();
    await app.keyboard.up('Control');
    await app.keyboard.press('Enter');
    await expect(dialog(app, 'PhotoPane')).toContainText('These text layers need to be rasterized first');
    await dialog(app, 'PhotoPane').locator('.btn.primary').click();
    await expect.poll(() => toolId(app)).not.toBe('transform');
    expect((await layer(app, text)).kind).toBe('raster');
    expect((await layer(app, `${text} copy`)).kind).toBe('raster');
    await oneStep(app, steps, 'cmd.freeTransform');
  });

  test('a type layer and an empty layer, with a selection around the type: the type layer is transformed, the selection stays', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 80 });
    });
    await app.evaluate(() => window.__photopane.setTool('text'));
    await clickAt(app, 40, 40);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Hi');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.addLayer({ name: 'Empty' }); await pp.setTool('move'); });
    const text = (await app.evaluate(() => window.__photopane.layers().find(l => l.kind === 'text')!.name));
    await choose(app, 'Empty', text);
    await app.evaluate(() => window.__photopane.select({ rect: [10, 5, 120, 70] }));
    const steps = (await history(app)).index, x0 = (await layer(app, text)).x;
    await transform(app);
    expect(await app.evaluate(() => window.__photopane.toasts().map(t => t.text))).not.toContain('Selected area is empty');
    for (let i = 0; i < 3; i++) await app.keyboard.press('Shift+ArrowRight');
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await oneStep(app, steps, 'cmd.freeTransform');
    expect((await layer(app, text)).kind).toBe('text');
    // (a type layer's position is that of its pixels, drawn anew for the text moved)
    await expect.poll(async () => (await layer(app, text)).x - x0).toBe(30);
    expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 10, y: 5, w: 120, h: 70 });
  });

  test('with a mask chosen and several layers selected, takes the layers, not the mask', async ({ app }) => {
    await squares(app);
    // C's mask chosen while A and C are selected (a state the panel itself hardly makes)
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      const a = d.layers.find(l => l.name === 'A')!, c = d.layers.find(l => l.name === 'C')!;
      d.setActive(c);
      await pp.run('maskReveal');
      d.editMask = true;
      pp.app.layersPanel.setSelected(d, [a, c]);
      pp.app.update('layers');
      await pp.settle();
    });
    await transform(app);
    await width(app, '-100');
    await applied(app);
    await expect.poll(() => at(app, 'A')).toEqual([100, 0]);
    expect(await at(app, 'C')).toEqual([0, 0]);
  });
});

test.describe('the Move tool\'s rotate and flip buttons with several layers selected', () => {
  const button = (app: Page, title: string) => app.locator('.optionsbar').getByRole('button', { name: title, exact: true });

  test('turn them all about the middle of them all, as one step', async ({ app }) => {
    // A and C at the middle of a picture 200 × 200
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 200 });
      await pp.addLayer({ name: 'A', x: 0, y: 80, width: 40, height: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', x: 50, y: 80, width: 40, height: 40, fill: 'rgb(40,180,40)' });
      await pp.addLayer({ name: 'C', x: 100, y: 80, width: 40, height: 40, fill: 'rgb(40,40,220)' });
      await pp.setTool('move');
    });
    await choose(app, 'A', 'C');
    let steps = (await history(app)).index;
    await button(app, 'Flip Horizontal').click();
    // across the box from A to C (0…140): A where C was, C where A was, B as it was
    await expect.poll(() => own(app, 'A', 120, 100)).toEqual(RED);
    expect(await own(app, 'A', 20, 100)).toEqual(CLEAR);
    expect(await own(app, 'C', 20, 100)).toEqual(BLUE);
    expect(await own(app, 'B', 70, 100)).toEqual([40, 180, 40, 255]);
    await oneStep(app, steps, 'cmd.flipLayerH');
    await app.keyboard.press('Control+z');
    await expect.poll(() => own(app, 'A', 20, 100)).toEqual(RED);

    // a quarter turn about the middle of A and C (70, 100): A goes above it (50…90, 30…70), C below (50…90, 130…170)
    steps = (await history(app)).index;
    await button(app, 'Rotate 90° Clockwise').click();
    await expect.poll(() => own(app, 'A', 70, 50)).toEqual(RED);
    expect(await own(app, 'A', 20, 100)).toEqual(CLEAR);
    expect(await own(app, 'C', 70, 150)).toEqual(BLUE);
    expect(await own(app, 'C', 120, 100)).toEqual(CLEAR);
    await oneStep(app, steps, 'cmd.rotateLayerCW');
  });
});

test.describe('Ctrl+] and Ctrl+[ with several layers selected', () => {
  test('move them all up or down their stack, keeping their order, each press one step; none when nothing moves', async ({ app }) => {
    await squares(app);
    await choose(app, 'A', 'C');
    const press = async (key: string, want: string[], step = true) => {
      const steps = (await history(app)).index;
      await app.keyboard.press(key);
      await expect.poll(() => tree(app)).toEqual(want);
      if (step) await oneStep(app, steps, 'h.reorder');
      else { await app.evaluate(() => window.__photopane.settle()); expect((await history(app)).index).toBe(steps); }
    };
    await press('Control+BracketRight', ['Background', 'B', 'A', 'D', 'C']);
    // C at the top stays, A goes on up to it
    await press('Control+BracketRight', ['Background', 'B', 'D', 'A', 'C']);
    // both at the top: nothing moves, no step
    await press('Control+BracketRight', ['Background', 'B', 'D', 'A', 'C'], false);
    await press('Control+BracketLeft', ['Background', 'B', 'A', 'C', 'D']);
    await press('Control+Shift+BracketLeft', ['A', 'C', 'Background', 'B', 'D']);
    await press('Control+Shift+BracketRight', ['Background', 'B', 'D', 'A', 'C']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(['A', 'C', 'Background', 'B', 'D']);
  });

  test('a clipped layer sent to the bottom of its stack is not clipped any more, nor one left there when its base goes up', async ({ app }) => {
    await squares(app);
    // C clipped to B, D to C
    await app.evaluate(async () => {
      const pp = window.__photopane;
      for (const n of ['C', 'D']) await pp.setLayer(pp.layers().find(l => l.name === n)!.id, { clipped: true });
    });
    await only(app, 'C');
    await app.keyboard.press('Control+Shift+BracketLeft');
    await expect.poll(() => tree(app)).toEqual(['C', 'Background', 'A', 'B', 'D']);
    expect((await layer(app, 'C')).clipped).toBe(false);
    // up again: on the background, not clipped to it
    await app.keyboard.press('Control+BracketRight');
    await expect.poll(() => tree(app)).toEqual(['Background', 'C', 'A', 'B', 'D']);
    expect((await layer(app, 'C')).clipped).toBe(false);
    // C clipped to the background, which is then sent to the top: C, left at the bottom, is not clipped any more;
    // D stays clipped to B
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setLayer(pp.layers().find(l => l.name === 'C')!.id, { clipped: true }); });
    await only(app, 'Background');
    await app.keyboard.press('Control+Shift+BracketRight');
    await expect.poll(() => tree(app)).toEqual(['C', 'A', 'B', 'D', 'Background']);
    expect((await layer(app, 'C')).clipped).toBe(false);
    expect((await layer(app, 'D')).clipped).toBe(true);
  });

  test('each moves among the layers of its own group', async ({ app }) => {
    await squares(app);
    await choose(app, 'B', 'C');
    await app.keyboard.press('Control+g');
    await expect.poll(() => tree(app)).toEqual(['Background', 'A', 'Group 1', '  B', '  C', 'D']);
    await app.evaluate(() => window.__photopane.settle());
    await choose(app, 'B', 'A');
    await app.keyboard.press('Control+BracketRight');
    // B goes up within its group, A up past the group, not into it
    await expect.poll(() => tree(app)).toEqual(['Background', 'Group 1', '  C', '  B', 'A', 'D']);
  });
});

test.describe('with several layers selected, what works on one layer is unavailable', () => {
  const FILTERS = ['gaussian', 'motionBlur', 'radialBlur', 'surfaceBlur', 'fieldBlur', 'irisBlur', 'tiltShift', 'unsharp', 'highPass',
    'dehaze', 'denoise', 'noise', 'glow', 'chromatic', 'emboss', 'findEdges', 'pixelate', 'halftone', 'desaturate', 'sepia', 'invert',
    'posterize', 'threshold', 'gradientMap', 'lut', 'invertNow', 'desaturateNow'];
  const IMAGE = ['enhance', 'levels', 'curves', 'hslMixer', 'toning', 'applyImage'];
  const EDIT = ['cut', 'clear', 'fill', 'fillBg', 'fillDialog', 'strokeSel', 'layerViaCut', 'layerViaCopy'];
  const LAYER = ['layerStyle', 'maskReveal', 'maskHide', 'maskFromSel', 'maskHideSel'];
  const enabled = (app: Page, ids: string[]) => app.evaluate(ids => window.__photopane.commands().filter(c => ids.includes(c.id)).map(c => [c.id, c.enabled]), ids);
  const all = (ids: string[], on: boolean) => ids.map(id => [id, on]);

  test('filters, corrections, Fill, Cut, Layer Style and the masks: grey in the menus, their keys do nothing; one layer: available again', async ({ app }) => {
    await squares(app);
    await app.evaluate(() => window.__photopane.select({ rect: [10, 10, 120, 20] }));
    await choose(app, 'A', 'C');
    const ids = [...FILTERS, ...IMAGE, ...EDIT, ...LAYER];
    expect((await enabled(app, ids)).sort()).toEqual(all(ids, false).sort());
    // Copy, Select Layer Pixels and multi-layer AI commands stay
    expect((await enabled(app, ['copy', 'selectLayerPixels', 'enhanceQuality', 'removeBg', 'selectSubject'])).sort()).toEqual([
      ['copy', true], ['enhanceQuality', true], ['removeBg', true], ['selectLayerPixels', true], ['selectSubject', true],
    ]);

    // the Filters menu: every item grey
    await app.locator('.menu-btn', { hasText: 'Filters' }).click();
    const items = app.locator('.menu.open .menu-drop > .menu-item');
    await expect(items.first()).toBeVisible();
    expect(await items.count()).toBeGreaterThan(20);
    expect(await app.locator('.menu.open .menu-drop > .menu-item:not(.disabled)').count()).toBe(0);
    await app.keyboard.press('Escape');

    // their keys, and Delete, Alt+Backspace, Ctrl+X, Ctrl+J with the selection: nothing happens
    const steps = (await history(app)).index, before = await picture(app), layers = await tree(app);
    for (const key of ['Control+l', 'Control+m', 'Control+u', 'Control+i', 'Control+Shift+u', 'Delete', 'Alt+Backspace', 'Control+x', 'Control+j', 'Control+Shift+j']) await app.keyboard.press(key);
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    expect((await history(app)).index).toBe(steps);
    expect(await tree(app)).toEqual(layers);
    expect(difference(await picture(app), before).max).toBe(0);

    // the layer menu: Layer Style and Add mask grey; the panel's Layer Style and mask buttons too, a layer dragged
    // onto them is not taken
    await name(app, 'C').click({ button: 'right' });
    for (const label of ['Layer Style', 'Add mask']) {
      await expect(app.locator('.ctx-menu > .menu-item', { has: app.locator('.mi-label', { hasText: new RegExp(`^${label}$`) }) })).toHaveClass(/disabled/);
    }
    await app.keyboard.press('Escape');
    const fx = app.locator('.layers-bottom button[data-tip="Layer style"]'), mask = app.locator('.layers-bottom button[data-tip="Add mask"]');
    await expect(fx).toBeDisabled();
    await expect(mask).toBeDisabled();
    await app.evaluate(() => window.__photopane.settle());
    await name(app, 'A').dragTo(fx, { force: true });
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    expect((await chosen(app)).sort()).toEqual(['A', 'C']);

    // without the selection, Delete still deletes the selected layers
    await app.evaluate(() => window.__photopane.select(null));
    await app.keyboard.press('Delete');
    await expect.poll(() => tree(app)).toEqual(['Background', 'B', 'D']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => tree(app)).toEqual(layers);

    // one layer selected: all available again, and Ctrl+L opens Levels
    await only(app, 'C');
    await app.evaluate(() => window.__photopane.select({ rect: [10, 10, 120, 20] }));
    expect((await enabled(app, ids)).sort()).toEqual(all(ids, true).sort());
    await expect(fx).toBeEnabled();
    await app.keyboard.press('Control+l');
    await expect.poll(() => app.evaluate(() => window.__photopane.dialogs())).toEqual(['Levels']);
  });
});
