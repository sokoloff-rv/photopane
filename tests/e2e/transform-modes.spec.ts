import { test, expect, pixel, pixels, difference, layerContent, clickAt, dialog, expectColor, type Pixels } from './helpers';
import type { Page } from '@playwright/test';

// Free Transform: Shift+Alt on its handles, its right-click menu (flips, Distort, Perspective) and the two mode
// buttons of the options bar. Real mouse and keys; the box is read from the tool itself.

const RED = [220, 40, 40, 255], BLUE = [40, 40, 220, 255], CLEAR = [0, 0, 0, 0];
type Pt = [number, number];

/** The transform under way: its mode, its box as scale and turn (null once distorted) and its four corners. */
const box = (app: Page) => app.evaluate(() => window.__photopane.transform()!);
const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const at = (app: Page, [x, y]: Pt) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const hint = (app: Page) => app.locator('.st-hint');
const bar = (app: Page) => app.locator('.optionsbar');
/** Free Transform's field in the options bar, by its label. */
const field = (app: Page, label: string) => bar(app).locator('.num-field', { has: app.locator('.num-label', { hasText: label }) }).locator('input.num-input');
const modeButton = (app: Page, mode: 'distort' | 'perspective') => bar(app).locator(`button[data-mode="${mode}"]`);
const menu = (app: Page) => app.locator('.ctx-menu');
const item = (app: Page, label: string) => menu(app).locator('.menu-item', { has: app.locator('.mi-label', { hasText: new RegExp(`^${label}$`) }) });
const near = (got: number, want: number, tol = 2, what = '') => expect(Math.abs(got - want), `${what} expected about ${want} (±${tol}), got ${got}`).toBeLessThanOrEqual(tol);
const nearPt = (got: Pt, want: Pt, tol = 2, what = '') => { near(got[0], want[0], tol, `${what} x`); near(got[1], want[1], tol, `${what} y`); };

/**
 * A transparent 400 × 300 picture with the layer Shape, 100 × 60 at (150, 120): red on its left half, blue on its
 * right one. A picture pixel is a CSS pixel on the screen in both browsers; View → Snap is off (the box would stick to
 * the picture's middle and edges on its way).
 */
async function shapeDoc(app: Page, o: { full?: boolean } = {}) {
  await app.evaluate(async full => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: null });
    // (`full`: the layer's canvas is the size of the picture, far larger than what is drawn on it)
    const l = full ? await pp.addLayer({ name: 'Shape' }) : await pp.addLayer({ name: 'Shape', x: 150, y: 120, width: 100, height: 60 });
    await pp.fillRect(l.id, { x: 150, y: 120, w: 50, h: 60 }, 'rgb(220,40,40)');
    await pp.fillRect(l.id, { x: 200, y: 120, w: 50, h: 60 }, 'rgb(40,40,220)');
    await pp.run('snap');
    await pp.setTool('move');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  }, !!o.full);
}
async function startTransform(app: Page, command = 'Control+t') {
  if (command.includes('+')) await app.keyboard.press(command); else await app.evaluate(c => window.__photopane.run(c), command);
  await expect.poll(() => toolId(app)).toBe('transform');
  await settle(app);
}
async function apply(app: Page) {
  await app.keyboard.press('Enter');
  await expect.poll(() => toolId(app)).not.toBe('transform');
  await settle(app);
}
async function cancel(app: Page) {
  await app.keyboard.press('Escape');
  await expect.poll(() => toolId(app)).not.toBe('transform');
  await settle(app);
}
/** A real drag between picture points with keys held (pressed before the button, let go after it). */
async function drag(app: Page, from: Pt, to: Pt, keys: string[] = []) {
  for (const k of keys) await app.keyboard.down(k);
  const a = await at(app, from), b = await at(app, to);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
  await app.mouse.move(b.x, b.y, { steps: 6 });
  await app.mouse.up();
  for (const k of [...keys].reverse()) await app.keyboard.up(k);
  await settle(app);
}
async function rightClick(app: Page, p: Pt) {
  const s = await at(app, p);
  await app.mouse.click(s.x, s.y, { button: 'right' });
}
/** The right-click menu opened inside the box, and one of its items chosen. */
async function choose(app: Page, label: string, p: Pt = [200, 150]) {
  await rightClick(app, p);
  await item(app, label).click();
  await expect(menu(app)).toHaveCount(0);
  await settle(app);
}
/** The menu's rows: [label, checked, available]. */
const menuRows = (app: Page) => menu(app).locator('.menu-item').evaluateAll(rows => rows.map(r => [r.querySelector('.mi-label')!.textContent, r.querySelector('.mi-check')!.textContent === '✓', !r.classList.contains('disabled')]));
/** A type layer made as the Type tool makes one; its name. */
async function typeLayer(app: Page, p: Pt) {
  await app.evaluate(() => window.__photopane.setTool('text'));
  await clickAt(app, p[0], p[1]);
  await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
  await app.keyboard.type('Hi');
  await app.keyboard.press('Escape');
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  await app.evaluate(() => window.__photopane.setTool('move'));
  return app.evaluate(() => window.__photopane.layers().find(l => l.kind === 'text')!.name);
}

// the box around Shape: its corners, the middle of its right side and its centre
const TL: Pt = [150, 120], TR: Pt = [250, 120], BR: Pt = [250, 180], BL: Pt = [150, 180], R: Pt = [250, 150];

test.describe('Free Transform: Shift+Alt on a handle', () => {
  test('with «Keep proportions» off, a corner and a side scale in proportion about the centre', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await expect(hint(app)).toContainText('Drag a corner to resize, a side to stretch');
    // a corner, pulled out to one and a half of its distance from the centre
    await drag(app, BR, [275, 195], ['Shift', 'Alt']);
    let b = await box(app);
    expect([b.aff!.cx, b.aff!.cy]).toEqual([200, 150]);
    expect(b.aff!.sx).toBeCloseTo(b.aff!.sy, 9);
    near(b.aff!.sx, 1.5, 0.05, 'scale');
    await cancel(app);

    // a side: it too, though without the keys a side changes only the width, from the opposite side
    await startTransform(app);
    await drag(app, R, [275, 150]);
    b = await box(app);
    near(b.aff!.sx, 1.25, 0.03, 'a side alone, width');
    expect(b.aff!.sy).toBe(1);
    near(b.aff!.cx, 212.5, 1.5, 'a side alone, centre');
    await cancel(app);
    await startTransform(app);
    await drag(app, R, [275, 162], ['Shift', 'Alt']);
    b = await box(app);
    expect([b.aff!.cx, b.aff!.cy]).toEqual([200, 150]);
    expect(b.aff!.sx).toBeCloseTo(b.aff!.sy, 9);
    near(b.aff!.sx, 1.5, 0.05, 'scale');
    // applied: the layer is one and a half times as large around the same centre
    const steps = (await history(app)).index;
    await apply(app);
    const c = await layerContent(app);
    nearPt([c.x, c.y], [125, 105], 2, 'the layer');
    nearPt([c.w, c.h], [150, 90], 3, 'its size');
    expect(await history(app)).toMatchObject({ index: steps + 1 });
  });

  test('with «Keep proportions» on, a corner and a side scale about the centre without keeping the proportions', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await bar(app).locator('button[data-tip="Keep proportions"]').click();
    await expect(bar(app).locator('button[data-tip="Keep proportions"]')).toHaveClass(/\bon\b/);
    await expect(hint(app)).toContainText('Drag a corner or a side to resize in proportion, or freely with Shift');
    // a corner: the width grows by half, the height halves
    await drag(app, BR, [275, 165], ['Shift', 'Alt']);
    let b = await box(app);
    expect([b.aff!.cx, b.aff!.cy]).toEqual([200, 150]);
    near(b.aff!.sx, 1.5, 0.05, 'width');
    near(b.aff!.sy, 0.5, 0.08, 'height');
    await cancel(app);
    // a side: the width only (without the keys, with the chain, a side keeps the proportions)
    await startTransform(app);
    await drag(app, R, [275, 170], ['Shift', 'Alt']);
    b = await box(app);
    expect([b.aff!.cx, b.aff!.cy, b.aff!.sy]).toEqual([200, 150, 1]);
    near(b.aff!.sx, 1.5, 0.05, 'width');
    await cancel(app);
    await startTransform(app);
    await drag(app, R, [275, 150]);
    b = await box(app);
    expect(b.aff!.sx).toBeCloseTo(b.aff!.sy, 9);
    near(b.aff!.sx, 1.25, 0.03, 'a side with the chain');
    await cancel(app);
  });

  test('the keys pressed and let go in the middle of a drag change the box at once, without the mouse moving', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    const a = await at(app, R), to = await at(app, [275, 150]);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(to.x, to.y, { steps: 5 });
    const plain = await box(app);
    near(plain.aff!.sx, 1.25, 0.03, 'a side alone');
    expect(plain.aff!.sy).toBe(1);
    await app.keyboard.down('Shift');
    await app.keyboard.down('Alt');
    await expect.poll(async () => (await box(app)).aff!.sy).toBeGreaterThan(1.4);
    let b = await box(app);
    expect([b.aff!.cx, b.aff!.cy]).toEqual([200, 150]);
    expect(b.aff!.sx).toBeCloseTo(b.aff!.sy, 9);
    // Shift let go: Alt alone, the width about the centre
    await app.keyboard.up('Shift');
    await expect.poll(async () => (await box(app)).aff!.sy).toBe(1);
    b = await box(app);
    expect([b.aff!.cx, b.aff!.cy]).toEqual([200, 150]);
    near(b.aff!.sx, 1.5, 0.05, 'Alt alone');
    await app.keyboard.up('Alt');
    await expect.poll(async () => (await box(app)).aff).toEqual(plain.aff);
    await app.mouse.up();
    expect((await box(app)).aff).toEqual(plain.aff);
    await cancel(app);
  });

  // (a key pressed worked the drag out again at the press, up to 8 screen pixels off the handle: the side jumped there)
  test('a key pressed and let go while a handle is only held, the mouse not moved, leaves the box as it was', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    const before = await box(app);
    // 2 px inside the right side's handle
    const a = await at(app, [248, 150]);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    for (const k of ['Shift', 'Alt']) {
      await app.keyboard.down(k);
      await settle(app);
      expect((await box(app)).quad, `${k} held`).toEqual(before.quad);
      await app.keyboard.up(k);
      await settle(app);
    }
    await app.mouse.up();
    await settle(app);
    expect(await box(app)).toEqual(before);
    // moved afterwards, the drag goes on as usual, from the press
    await drag(app, [248, 150], [273, 150]);
    near((await box(app)).aff!.sx, 1.25, 0.03, 'a side dragged');
    await cancel(app);
  });

  test('the other keys do what they did: a corner in proportion from the opposite corner, Shift freely, Alt about the centre', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await drag(app, BR, [300, 210]);
    let b = await box(app);
    nearPt(b.quad[0], TL, 0.001, 'the opposite corner');
    expect(b.aff!.sx).toBeCloseTo(b.aff!.sy, 9);
    near(b.aff!.sx, 1.5, 0.05, 'no keys');
    await cancel(app);
    await startTransform(app);
    await drag(app, BR, [300, 180], ['Shift']);
    b = await box(app);
    nearPt(b.quad[0], TL, 0.001, 'the opposite corner');
    near(b.aff!.sx, 1.5, 0.03, 'Shift, width');
    near(b.aff!.sy, 1, 0.04, 'Shift, height');
    await cancel(app);
    await startTransform(app);
    await drag(app, BR, [275, 195], ['Alt']);
    b = await box(app);
    expect([b.aff!.cx, b.aff!.cy]).toEqual([200, 150]);
    expect(b.aff!.sx).toBeCloseTo(b.aff!.sy, 9);
    near(b.aff!.sx, 1.5, 0.05, 'Alt');
    await cancel(app);
  });
});

test.describe('Free Transform: the right-click menu', () => {
  test('offers the two flips and the two modes; a flip mirrors the layer exactly, as the options bar\'s button does', async ({ app }) => {
    await shapeDoc(app);
    const before = await layerContent(app);
    await startTransform(app);
    // the options bar: the flip buttons stay, the two mode buttons carry the keys in their tooltips, no line of keys
    await expect(bar(app).locator('button[data-tip="Flip Horizontal"]')).toBeVisible();
    await expect(bar(app).locator('button[data-tip="Flip Vertical"]')).toBeVisible();
    await expect(modeButton(app, 'distort')).toHaveAttribute('data-tip', 'Distort (Ctrl+corner)');
    await expect(modeButton(app, 'perspective')).toHaveAttribute('data-tip', 'Perspective (Ctrl+Alt+Shift+corner)');
    await expect(bar(app)).not.toContainText('Ctrl');
    // the menu, inside the box and outside it
    for (const p of [[200, 150], [60, 60]] as Pt[]) {
      await rightClick(app, p);
      expect(await menuRows(app)).toEqual([['Flip Horizontal', false, true], ['Flip Vertical', false, true], ['Distort', false, true], ['Perspective', false, true]]);
      // Esc closes the menu, not the transform
      await app.keyboard.press('Escape');
      await expect(menu(app)).toHaveCount(0);
      expect(await toolId(app)).toBe('transform');
    }
    await choose(app, 'Flip Horizontal');
    expect((await box(app)).aff).toMatchObject({ sx: -1, sy: 1, cx: 200, cy: 150 });
    await apply(app);
    let after = await layerContent(app);
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    expect(after.rows).toEqual(before.rows.map(r => [...r].reverse()));
    expect((await history(app)).steps.at(-1)).toBe('cmd.freeTransform');

    // the button: the same flip, back to what it was
    await startTransform(app);
    await bar(app).locator('button[data-tip="Flip Horizontal"]').click();
    await expect.poll(async () => (await box(app)).aff!.sx).toBe(-1);
    await apply(app);
    after = await layerContent(app);
    expect(after.rows).toEqual(before.rows);

    // top to bottom: the rows in the opposite order (they are all alike here: checked on the box)
    await startTransform(app);
    await choose(app, 'Flip Vertical');
    expect((await box(app)).aff).toMatchObject({ sx: 1, sy: -1 });
    await apply(app);
    await expect(menu(app)).toHaveCount(0);
  });

  test('with the menu open, Enter and the arrow keys belong to it, and it goes with the tool', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await drag(app, [200, 150], [220, 160]);
    const was = (await box(app)).aff;
    // Enter closes the menu: the transform is not applied by it
    await rightClick(app, [220, 160]);
    await expect(menu(app)).toBeVisible();
    await app.keyboard.press('Enter');
    await expect(menu(app)).toHaveCount(0);
    expect(await toolId(app)).toBe('transform');
    // the arrows do not move the box behind the menu
    await rightClick(app, [220, 160]);
    await expect(menu(app)).toBeVisible();
    for (const k of ['ArrowRight', 'ArrowDown', 'Shift+ArrowLeft']) await app.keyboard.press(k);
    await settle(app);
    await expect(menu(app)).toBeVisible();
    expect((await box(app)).aff).toEqual(was);
    // a tool's key applies the transform and the menu goes with it
    await app.keyboard.press('v');
    await expect.poll(() => toolId(app)).toBe('move');
    await expect(menu(app)).toHaveCount(0);
    // (without the menu, the keys are the tool's as before)
    await startTransform(app);
    const b0 = (await box(app)).aff!;
    await app.keyboard.press('ArrowRight');
    await expect.poll(async () => (await box(app)).aff!.cx).toBe(b0.cx + 1);
    await apply(app);
    // elsewhere too: the Move tool's menu keeps the arrows from nudging the layer
    const x0 = (await app.evaluate(() => window.__photopane.layer())).x;
    await rightClick(app, [221, 160]);
    await expect(menu(app)).toBeVisible();
    await app.keyboard.press('ArrowRight');
    await settle(app);
    expect((await app.evaluate(() => window.__photopane.layer())).x).toBe(x0);
    await app.keyboard.press('Escape');
    await expect(menu(app)).toHaveCount(0);
  });

  test('no menu in the middle of a drag; a press that has not moved (a Mac\'s click with Ctrl) gives the menu', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    const ask = (p: { x: number; y: number }, ctrl: boolean) => app.evaluate(([x, y, ctrl]) => {
      document.elementFromPoint(x as number, y as number)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x as number, clientY: y as number, button: ctrl ? 0 : 2, ctrlKey: !!ctrl }));
    }, [p.x, p.y, ctrl] as const);
    // a corner being dragged: a right click (and the menu asked for any other way) is ignored, the drag goes on
    const a = await at(app, BR), b = await at(app, [270, 192]), c = await at(app, [300, 210]);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 4 });
    await app.mouse.down({ button: 'right' });
    await app.mouse.up({ button: 'right' });
    await ask(b, false);
    await settle(app);
    await expect(menu(app)).toHaveCount(0);
    expect((await box(app)).dragging).toBe(true);
    await app.mouse.move(c.x, c.y, { steps: 4 });
    await app.mouse.up();
    let st = await box(app);
    expect(st.dragging).toBe(false);
    near(st.aff!.sx, 1.5, 0.05, 'the drag went on');
    await cancel(app);

    // the button pressed with Ctrl and the menu asked for before the pointer has moved: the menu, and no drag
    await startTransform(app);
    const m = await at(app, [200, 150]);
    await app.keyboard.down('Control');
    await app.mouse.move(m.x, m.y);
    await app.mouse.down();
    await ask(m, true);
    await expect(menu(app)).toBeVisible();
    expect((await box(app)).dragging).toBe(false);
    await app.mouse.move(m.x + 30, m.y + 20, { steps: 3 });
    await app.mouse.up();
    await app.keyboard.up('Control');
    await expect(menu(app)).toBeVisible();
    st = await box(app);
    expect(st.aff).toMatchObject({ cx: 200, cy: 150, sx: 1, sy: 1 });
    await item(app, 'Flip Horizontal').click();
    await expect.poll(async () => (await box(app)).aff!.sx).toBe(-1);
    await cancel(app);
  });

  test('the usual right-click menus stay as they were: the Move tool\'s before and after, a layer\'s row during the transform', async ({ app }) => {
    await shapeDoc(app);
    // the Move tool: the layers under the pointer and Free Transform, which begins it
    await rightClick(app, [170, 150]);
    await expect(item(app, 'Shape')).toBeVisible();
    await expect(item(app, 'Flip Horizontal')).toHaveCount(0);
    await item(app, 'Free Transform').click();
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await rightClick(app, [170, 150]);
    await expect(item(app, 'Flip Horizontal')).toBeVisible();
    await expect(item(app, 'Shape')).toHaveCount(0);
    // a layer's row keeps its own menu
    await app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Shape$/ }) }).click({ button: 'right' });
    await expect(item(app, 'Flip Horizontal')).toHaveCount(0);
    await expect(menu(app)).toBeVisible();
    await app.keyboard.press('Escape');
    await expect(menu(app)).toHaveCount(0);
    // the transform over (the row's click applied it or it is cancelled here): the Move tool's menu again
    if (await toolId(app) === 'transform') await cancel(app);
    await rightClick(app, [170, 150]);
    await expect(item(app, 'Shape')).toBeVisible();
    await expect(item(app, 'Flip Horizontal')).toHaveCount(0);
  });

  test('a piece cut out by a selection is flipped in its place', async ({ app }) => {
    await shapeDoc(app);
    // the left 60 pixels of Shape: 50 red and 10 blue
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [150, 120, 60, 60] }); pp.app.commit('h.select'); });
    await startTransform(app);
    expect((await box(app)).quad).toEqual([[150, 120], [210, 120], [210, 180], [150, 180]]);
    await choose(app, 'Flip Horizontal', [180, 150]);
    await apply(app);
    const id = await app.evaluate(() => window.__photopane.layer().id);
    expect(await pixel(app, 155, 150, id)).toEqual(BLUE);
    expect(await pixel(app, 165, 150, id)).toEqual(RED);
    expect(await pixel(app, 205, 150, id)).toEqual(RED);
    // what was not selected stays
    expect(await pixel(app, 215, 150, id)).toEqual(BLUE);
    expect(await app.evaluate(() => window.__photopane.document().selection)).toEqual({ x: 150, y: 120, w: 60, h: 60 });
  });
});

test.describe('Free Transform: Distort and Perspective', () => {
  test('Distort, chosen with its button: a corner dragged moves alone; chosen again, the distorted box is scaled', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await expect(modeButton(app, 'distort')).not.toHaveClass(/\bon\b/);
    await modeButton(app, 'distort').click();
    await expect(modeButton(app, 'distort')).toHaveClass(/\bon\b/);
    await expect(modeButton(app, 'perspective')).not.toHaveClass(/\bon\b/);
    await expect(hint(app)).toContainText('Drag the corners and sides of the box one by one');
    expect((await box(app)).mode).toBe('distort');
    // the menu shows it checked
    await rightClick(app, [200, 150]);
    expect(await menuRows(app)).toEqual([['Flip Horizontal', false, true], ['Flip Vertical', false, true], ['Distort', true, true], ['Perspective', false, true]]);
    await app.keyboard.press('Escape');
    // a corner, no keys: it goes with the pointer, the other three stay
    await drag(app, BR, [290, 210]);
    let b = await box(app);
    expect(b.aff).toBeNull();
    expect(b.quad.slice(0, 2)).toEqual([TL, TR]);
    expect(b.quad[3]).toEqual(BL);
    nearPt(b.quad[2], [290, 210], 1.5, 'the corner dragged');
    // no width, height or angle to show; the flips and the modes stay
    await expect(bar(app)).toContainText('Box distorted');
    await expect(bar(app).locator('.num-field')).toHaveCount(0);
    await expect(bar(app).locator('button[data-tip="Flip Horizontal"]')).toBeVisible();
    await expect(modeButton(app, 'distort')).toHaveClass(/\bon\b/);
    // a side: it too moves on its own, both its corners with it
    await drag(app, [200, 120], [210, 100]);
    b = await box(app);
    nearPt(b.quad[0], [160, 100], 1.5, 'top left');
    nearPt(b.quad[1], [260, 100], 1.5, 'top right');
    expect(b.quad[3]).toEqual(BL);

    // the button again: back to the ordinary transform, where a corner scales the box as it is
    await modeButton(app, 'distort').click();
    await expect(modeButton(app, 'distort')).not.toHaveClass(/\bon\b/);
    await expect(hint(app)).toContainText('Drag a corner to resize, a side to stretch');
    const was = b.quad;
    await drag(app, was[2], [was[2][0] + 30, was[2][1] + 25], ['Shift']);
    b = await box(app);
    expect(b.aff).toBeNull();
    nearPt(b.quad[0], was[0], 0.001, 'the opposite corner stays');
    nearPt(b.quad[2], [was[2][0] + 30, was[2][1] + 25], 1.5, 'the corner dragged');
    // (the two other corners moved along their sides: the box was scaled, not one corner moved)
    expect(Math.hypot(b.quad[1][0] - was[1][0], b.quad[1][1] - was[1][1])).toBeGreaterThan(3);
    expect(Math.hypot(b.quad[3][0] - was[3][0], b.quad[3][1] - was[3][1])).toBeGreaterThan(3);

    const steps = (await history(app)).index, q = b.quad;
    await apply(app);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await history(app)).steps.at(-1)).toBe('cmd.freeTransform');
    // the layer fills the distorted box: red near its top left corner, blue near its bottom right one, nothing beyond
    const id = await app.evaluate(() => window.__photopane.layer().id);
    expect(await pixel(app, q[0][0] + 6, q[0][1] + 6, id)).toEqual(RED);
    expect(await pixel(app, q[2][0] - 8, q[2][1] - 8, id)).toEqual(BLUE);
    expect(await pixel(app, q[2][0] + 4, q[2][1] + 4, id)).toEqual(CLEAR);
    expect(await pixel(app, q[3][0] + 40, q[3][1] + 12, id)).toEqual(CLEAR);
  });

  test('Perspective, chosen in the menu: a corner dragged along a side moves the corner at its other end the opposite way', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await choose(app, 'Perspective');
    await expect(modeButton(app, 'perspective')).toHaveClass(/\bon\b/);
    await expect(modeButton(app, 'distort')).not.toHaveClass(/\bon\b/);
    await expect(hint(app)).toContainText('Drag a corner along a side of the box');
    await drag(app, TL, [170, 123]);
    let b = await box(app);
    expect(b.aff).toBeNull();
    nearPt(b.quad[0], [170, 120], 1.5, 'the corner dragged, along the top side only');
    nearPt(b.quad[1], [230, 120], 1.5, 'the other end of the top side');
    expect(b.quad.slice(2)).toEqual([BR, BL]);
    expect(b.quad[0][1]).toBe(120);
    // a side: it moves on its own, as in Distort, both its corners with it
    // (the right side now runs from (230, 120) to (250, 180): its handle is at (240, 150))
    const before = b.quad;
    await drag(app, [240, 150], [255, 160]);
    b = await box(app);
    nearPt(b.quad[1], [before[1][0] + 15, 130], 1.5, 'top right');
    nearPt(b.quad[2], [265, 190], 1.5, 'bottom right');
    expect([b.quad[0], b.quad[3]]).toEqual([before[0], before[3]]);
    await drag(app, [255, 160], [240, 150]);
    nearPt((await box(app)).quad[1], before[1], 1.5, 'the side put back');
    // the modes exclude each other, in the menu and on the bar
    await rightClick(app, [200, 150]);
    expect((await menuRows(app)).map(r => r[1])).toEqual([false, false, false, true]);
    await item(app, 'Distort').click();
    await expect(modeButton(app, 'distort')).toHaveClass(/\bon\b/);
    await expect(modeButton(app, 'perspective')).not.toHaveClass(/\bon\b/);
    await rightClick(app, [200, 150]);
    expect((await menuRows(app)).map(r => r[1])).toEqual([false, false, true, false]);
    // chosen again in the menu: the ordinary transform
    await item(app, 'Distort').click();
    await expect(modeButton(app, 'distort')).not.toHaveClass(/\bon\b/);
    expect((await box(app)).mode).toBe('free');
    b = await box(app);
    await apply(app);
    // a trapezoid: the top corners of the old box are empty now, the bottom ones are not
    const id = await app.evaluate(() => window.__photopane.layer().id);
    expect(await pixel(app, 153, 123, id)).toEqual(CLEAR);
    expect(await pixel(app, 246, 123, id)).toEqual(CLEAR);
    expect(await pixel(app, 153, 176, id)).toEqual(RED);
    expect(await pixel(app, 246, 176, id)).toEqual(BLUE);
    expect(await pixel(app, 178, 124, id)).toEqual(RED);
  });

  test('the keys work in every mode, and a mode lasts for one transform', async ({ app }) => {
    await shapeDoc(app);
    // the ordinary mode: Ctrl moves one corner, and the mode stays ordinary (the next drag scales)
    await startTransform(app);
    await drag(app, BR, [280, 200], ['Control']);
    let b = await box(app);
    expect(b.mode).toBe('free');
    expect(b.aff).toBeNull();
    expect([b.quad[0], b.quad[1], b.quad[3]]).toEqual([TL, TR, BL]);
    nearPt(b.quad[2], [280, 200], 1.5, 'Ctrl + corner');
    await expect(modeButton(app, 'distort')).not.toHaveClass(/\bon\b/);
    await drag(app, TL, [140, 114]);
    b = await box(app);
    nearPt(b.quad[2], [280, 200], 0.001, 'the opposite corner stays when the box is scaled');
    expect(b.quad[1]).not.toEqual(TR);
    await cancel(app);
    // Ctrl+Alt+Shift: perspective
    await startTransform(app);
    await drag(app, TL, [165, 122], ['Control', 'Alt', 'Shift']);
    b = await box(app);
    nearPt(b.quad[0], [165, 120], 1.5, 'Ctrl+Alt+Shift + corner');
    nearPt(b.quad[1], [235, 120], 1.5, 'its neighbour');
    await cancel(app);
    // in Perspective, Ctrl still moves one corner; in Distort, Ctrl+Alt+Shift still changes the perspective
    await startTransform(app);
    expect((await box(app)).mode).toBe('free');
    await modeButton(app, 'perspective').click();
    await drag(app, TL, [165, 110], ['Control']);
    b = await box(app);
    nearPt(b.quad[0], [165, 110], 1.5, 'Ctrl + corner in Perspective');
    expect(b.quad.slice(1)).toEqual([TR, BR, BL]);
    await modeButton(app, 'distort').click();
    await drag(app, BL, [130, 182], ['Control', 'Alt', 'Shift']);
    b = await box(app);
    nearPt(b.quad[3], [130, 180], 1.5, 'Ctrl+Alt+Shift + corner in Distort');
    nearPt(b.quad[2], [270, 180], 1.5, 'its neighbour');
    expect(b.mode).toBe('distort');
    // cancelled and begun again: the ordinary mode, and so after a transform applied
    await cancel(app);
    await startTransform(app);
    expect((await box(app)).mode).toBe('free');
    await expect(modeButton(app, 'distort')).not.toHaveClass(/\bon\b/);
    await modeButton(app, 'perspective').click();
    await drag(app, TL, [160, 120]);
    await apply(app);
    await startTransform(app);
    expect((await box(app)).mode).toBe('free');
    await expect(modeButton(app, 'perspective')).not.toHaveClass(/\bon\b/);
    await cancel(app);
  });

  test('a distorted box is flipped in its place: the outline stays, the picture in it is mirrored', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await modeButton(app, 'distort').click();
    await drag(app, BR, [280, 210]);
    const was = (await box(app)).quad;
    await choose(app, 'Flip Horizontal', [200, 150]);
    const b = await box(app);
    expect(b.quad).toEqual([was[1], was[0], was[3], was[2]]);
    await apply(app);
    const id = await app.evaluate(() => window.__photopane.layer().id);
    expect(await pixel(app, 160, 150, id)).toEqual(BLUE);
    expect(await pixel(app, 250, 170, id)).toEqual(RED);
    expect(await pixel(app, 270, 198, id)).toEqual(RED);
  });

  test('a type layer on its own: the modes are unavailable, the flips keep it type', async ({ app }) => {
    await shapeDoc(app);
    const text = await typeLayer(app, [60, 60]);
    await startTransform(app);
    await expect(modeButton(app, 'distort')).toBeDisabled();
    await expect(modeButton(app, 'perspective')).toBeDisabled();
    // the hint does not offer what a type layer cannot take, and the greyed buttons say why
    await expect(hint(app)).toContainText('Drag a corner to resize, a side to stretch');
    await expect(hint(app)).not.toContainText(/distort/i);
    await expect(hint(app)).not.toContainText(/perspective/i);
    // (and keep their names for screen readers: the tooltip went to what holds them)
    await expect(modeButton(app, 'distort')).toHaveAccessibleName('Distort (Ctrl+corner)');
    await expect(modeButton(app, 'perspective')).toHaveAccessibleName('Perspective (Ctrl+Alt+Shift+corner)');
    for (const mode of ['distort', 'perspective'] as const) {
      const holder = bar(app).locator('.opt-off', { has: app.locator(`button[data-mode="${mode}"]`) });
      await expect(holder).toHaveAttribute('data-tip', 'A type layer cannot be distorted until it is rasterized');
      await holder.hover();
      await expect(app.locator('.pp-tip')).toHaveText('A type layer cannot be distorted until it is rasterized');
    }
    const q = (await box(app)).quad, mid: Pt = [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2];
    await rightClick(app, mid);
    expect(await menuRows(app)).toEqual([['Flip Horizontal', false, true], ['Flip Vertical', false, true], ['Distort', false, false], ['Perspective', false, false]]);
    // an unavailable item does nothing
    await item(app, 'Distort').click();
    expect((await box(app)).mode).toBe('free');
    await app.keyboard.press('Escape');
    await expect(menu(app)).toHaveCount(0);
    await choose(app, 'Flip Vertical', mid);
    expect((await box(app)).aff).toMatchObject({ sy: -1 });
    await apply(app);
    expect(await app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!.kind, text)).toBe('text');
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
  });

  test('a type layer skewed with Ctrl on a side is then scaled by its handles as it is, and stays type', async ({ app }) => {
    await shapeDoc(app);
    const text = await typeLayer(app, [60, 80]);
    await startTransform(app);
    // (large enough for its handles to be apart)
    for (const label of ['W', 'H']) {
      await field(app, label).fill('300');
      await field(app, label).press('Enter');
      await settle(app);
    }
    expect((await box(app)).aff).toMatchObject({ sx: 3, sy: 3 });
    const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
    /** how far from parallel two directions are (0: parallel) */
    const cross = (a: Pt, b: Pt) => Math.abs(a[0] * b[1] - a[1] * b[0]) / (Math.hypot(...a) * Math.hypot(...b));
    const parallelogram = (q: Pt[]) => { near(q[0][0] + q[2][0], q[1][0] + q[3][0], 0.01, 'a parallelogram, x'); near(q[0][1] + q[2][1], q[1][1] + q[3][1], 0.01, 'a parallelogram, y'); };
    let q = (await box(app)).quad;
    expect(q[1][0] - q[0][0], 'the box is wide enough to drag its handles').toBeGreaterThan(40);
    // the top side pulled to the right with Ctrl: a skew
    const top = mid(q[0], q[1]);
    await drag(app, top, [top[0] + 20, top[1]], ['Control']);
    let b = await box(app);
    expect(b.aff).toBeNull();
    nearPt(b.quad[0], [q[0][0] + 20, q[0][1]], 1.5, 'top left');
    expect(b.quad.slice(2)).toEqual(q.slice(2));
    // a corner, no keys: in proportion from the opposite corner, the skew kept
    q = b.quad;
    await drag(app, q[2], [q[2][0] + 30, q[2][1] + 20]);
    b = await box(app);
    nearPt(b.quad[0], q[0], 0.001, 'the opposite corner');
    parallelogram(b.quad);
    expect(cross(sub(b.quad[3], b.quad[0]), sub(q[3], q[0]))).toBeLessThan(1e-6);
    const k = (b.quad[1][0] - b.quad[0][0]) / (q[1][0] - q[0][0]);
    expect(k).toBeGreaterThan(1.1);
    near(Math.hypot(...sub(b.quad[3], b.quad[0])) / Math.hypot(...sub(q[3], q[0])), k, 0.001, 'both ways by the same factor');
    // Shift+Alt on a side: in proportion about the centre
    q = b.quad;
    const right = mid(q[1], q[2]), centre = mid(q[0], q[2]);
    await drag(app, right, [right[0] + 20, right[1]], ['Shift', 'Alt']);
    b = await box(app);
    nearPt(mid(b.quad[0], b.quad[2]), centre, 0.001, 'the centre');
    parallelogram(b.quad);
    expect(b.quad[1][0] - b.quad[0][0]).toBeGreaterThan(q[1][0] - q[0][0] + 20);
    expect(b.quad[3][1] - b.quad[0][1]).toBeGreaterThan(q[3][1] - q[0][1] + 2);
    await apply(app);
    expect(await app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!.kind, text)).toBe('text');
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
  });

  test('type among several layers is distorted with them, and asked about when applied', async ({ app }) => {
    await shapeDoc(app);
    const text = await typeLayer(app, [60, 60]);
    const name = (n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
    await name('Shape').click();
    await name(text).click({ modifiers: ['ControlOrMeta'] });
    await startTransform(app);
    await expect(modeButton(app, 'distort')).toBeEnabled();
    await modeButton(app, 'distort').click();
    const q = (await box(app)).quad;
    await drag(app, q[2], [q[2][0] + 20, q[2][1] + 15]);
    expect((await box(app)).aff).toBeNull();
    const steps = (await history(app)).index;
    await app.keyboard.press('Enter');
    await expect(dialog(app, 'PhotoPane')).toContainText('This text layer needs to be rasterized first');
    await dialog(app, 'PhotoPane').locator('.btn.primary').click();
    await expect.poll(() => toolId(app)).not.toBe('transform');
    expect(await app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!.kind, text)).toBe('raster');
    expect(await history(app)).toMatchObject({ index: steps + 1 });
  });

  test('several layers are distorted together, as one step', async ({ app }) => {
    await shapeDoc(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.addLayer({ name: 'Other', x: 150, y: 200, width: 100, height: 40, fill: 'rgb(40,180,40)' }); });
    const name = (n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
    await name('Shape').click();
    await name('Other').click({ modifiers: ['ControlOrMeta'] });
    await startTransform(app);
    expect((await box(app)).quad).toEqual([[150, 120], [250, 120], [250, 240], [150, 240]]);
    await choose(app, 'Perspective', [200, 190]);
    await drag(app, [150, 240], [120, 240]);
    const b = await box(app);
    nearPt(b.quad[3], [120, 240], 1.5, 'bottom left');
    nearPt(b.quad[2], [280, 240], 1.5, 'bottom right');
    const steps = (await history(app)).index;
    await apply(app);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    const ids = await app.evaluate(() => Object.fromEntries(window.__photopane.layers().map(l => [l.name, l.id])));
    // Other, at the bottom, is wider now; Shape, at the top, has hardly changed
    expect(await pixel(app, 132, 232, ids.Other)).toEqual([40, 180, 40, 255]);
    expect(await pixel(app, 268, 232, ids.Other)).toEqual([40, 180, 40, 255]);
    expect(await pixel(app, 140, 125, ids.Shape)).toEqual(CLEAR);
    expect(await pixel(app, 160, 125, ids.Shape)).toEqual(RED);
  });

  test('Transform Selection: the selection\'s outline takes the flips and the modes, the pixels stay', async ({ app }) => {
    await shapeDoc(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [150, 120, 100, 60] }); pp.app.commit('h.select'); });
    const before = await pixels(app);
    await startTransform(app, 'transformSel');
    await rightClick(app, [200, 150]);
    expect(await menuRows(app)).toEqual([['Flip Horizontal', false, true], ['Flip Vertical', false, true], ['Distort', false, true], ['Perspective', false, true]]);
    await item(app, 'Distort').click();
    await expect(modeButton(app, 'distort')).toHaveClass(/\bon\b/);
    await drag(app, BR, [290, 220]);
    expect((await box(app)).aff).toBeNull();
    await choose(app, 'Flip Vertical');
    await apply(app);
    expect((await history(app)).steps.at(-1)).toBe('cmd.transformSel');
    const sel = await app.evaluate(() => window.__photopane.document().selection!);
    near(sel.x, 150, 1, 'selection x'); near(sel.y, 120, 1, 'selection y');
    near(sel.w, 140, 2, 'selection width'); near(sel.h, 100, 2, 'selection height');
    expect(difference(await pixels(app), before).max).toBe(0);
  });

  test('a mask chosen: Distort moves a corner of what the mask holds, the layer\'s pixels stay', async ({ app }) => {
    // a mask that shows the layer but for a black square at (160, 130), 40 × 40
    await shapeDoc(app);
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.run('maskReveal');
      const l = a.doc!.active!, m = l.mask!;
      m.ensureCovers({ x: 0, y: 0, w: 400, h: 300 });
      m.ctx.globalCompositeOperation = 'destination-out';
      m.ctx.fillRect(160 - m.x, 130 - m.y, 40, 40);
      m.ctx.globalCompositeOperation = 'source-over';
      m.markDirty(); l.touch();
      a.commit('h.layerProps');
      await pp.settle();
    });
    await app.locator('.layers-list .lrow .lthumb.mask').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.document().editMask)).toBe(true);
    const id = await app.evaluate(() => window.__photopane.layer().id), before = await pixels(app, id);
    await startTransform(app);
    expect((await box(app)).quad).toEqual([[160, 130], [200, 130], [200, 170], [160, 170]]);
    await modeButton(app, 'distort').click();
    await drag(app, [200, 170], [230, 176]);
    const b = await box(app);
    expect(b.aff).toBeNull();
    expect(b.quad.slice(0, 2)).toEqual([[160, 130], [200, 130]]);
    await choose(app, 'Flip Horizontal', [180, 150]);
    await apply(app);
    const mask = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.maskValue(x, y), [x, y] as const);
    // hidden inside the distorted square, towards the corner pulled out too; shown beyond it
    expect(await mask(170, 140)).toBe(0);
    expect(await mask(218, 170)).toBe(0);
    expect(await mask(222, 140)).toBe(255);
    expect(await mask(170, 176)).toBe(255);
    expect(difference(await pixels(app, id), before).max).toBe(0);
  });

  // (the preview was drawn by a mesh whose cells have straight edges: in strong perspective a stripe near the wide side
  // was shown 20 px below where Enter put it)
  test('strong perspective: once the handle is let go the preview puts the picture where Enter puts it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 400, background: null });
      const l = await pp.addLayer({ name: 'Stripe', x: 0, y: 0, width: 400, height: 400, fill: 'rgb(255,255,255)' });
      await pp.fillRect(l.id, { x: 0, y: 380, w: 400, h: 8 }, 'rgb(220,40,40)');
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    /** The middle of the red stripe down the picture's middle column, as shown. */
    const stripe = () => app.evaluate(() => {
      const d = window.__photopane.pixels({ x: 200, y: 0, w: 1, h: 400 }).data;
      let s = 0, n = 0;
      for (let y = 0; y < 400; y++) if (d[y * 4 + 3] > 128 && d[y * 4] > 150 && d[y * 4 + 1] < 120) { s += y; n++; }
      return n ? s / n : -1;
    });
    expect(await stripe()).toBe(383.5);
    await startTransform(app);
    await modeButton(app, 'perspective').click();
    // the top left corner 180 px right: the top side 40 px wide
    await drag(app, [0, 0], [180, 0]);
    expect((await box(app)).quad).toEqual([[180, 0], [220, 0], [400, 400], [0, 400]]);
    const shown = await stripe();
    await apply(app);
    const made = await stripe();
    near(made, 282.5, 3, 'the stripe applied');
    near(shown, made, 1, 'the stripe shown');
  });
});

test.describe('Free Transform: a distorted box in the ordinary mode', () => {
  const len = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const sides = (q: Pt[]) => [len(q[0], q[1]), len(q[1], q[2]), len(q[2], q[3]), len(q[3], q[0])];

  test('a box in perspective is scaled as it looks: every side by the same factor, however far the corner goes', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await modeButton(app, 'perspective').click();
    await drag(app, TL, [170, 120]);
    await modeButton(app, 'perspective').click();
    const was = (await box(app)).quad;
    nearPt(was[1], [230, 120], 1.5, 'the top side is 60 of the bottom side\'s 100');
    // the top left corner pulled up and to the left, in proportion from the bottom right one
    await drag(app, was[0], [150, 100]);
    let q = (await box(app)).quad;
    nearPt(q[2], was[2], 0.001, 'the opposite corner');
    let f = sides(q).map((v, i) => v / sides(was)[i]);
    for (const v of f) near(v, f[0], 1e-6, 'one factor for every side');
    expect(f[0]).toBeGreaterThan(1.15);
    expect(f[0]).toBeLessThan(1.5);
    // (scaled along the plane it seems to lie on, the bottom side grew far more than the top one)
    expect(q[3][0]).toBeGreaterThan(105);
    // much further, and with Alt by another corner: the box stays the size the pointer asks for
    await drag(app, q[0], [q[0][0] - 20, q[0][1] - 50]);
    await drag(app, (await box(app)).quad[1], [(await box(app)).quad[1][0] + 10, 20], ['Alt']);
    q = (await box(app)).quad;
    f = sides(q).map((v, i) => v / sides(was)[i]);
    for (const v of f) near(v, f[0], 1e-6, 'one factor for every side');
    const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(400);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(300);
    await apply(app);
    const c = await layerContent(app);
    expect(c.w).toBeGreaterThan(150);
    expect(c.w).toBeLessThan(400);
  });

  test('a box with a corner pushed inwards still answers a plain drag of its handles', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    // the bottom right corner taken inside the box with Ctrl: the box is concave there
    await drag(app, BR, [185, 138], ['Control']);
    const was = (await box(app)).quad;
    nearPt(was[2], [185, 138], 1.5, 'the corner pushed in');
    await drag(app, TL, [130, 108], ['Shift']);
    let q = (await box(app)).quad;
    nearPt(q[0], [130, 108], 1.5, 'the corner dragged');
    nearPt(q[2], was[2], 0.001, 'the opposite corner');
    // a side too
    const top: Pt = [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2];
    await drag(app, top, [top[0], top[1] - 15]);
    const q2 = (await box(app)).quad;
    expect(q2[0][1]).toBeLessThan(q[0][1] - 5);
    expect(q2[1][1]).toBeLessThan(q[1][1] - 5);
    // (the middle of the opposite side is what stays)
    nearPt([(q2[2][0] + q2[3][0]) / 2, (q2[2][1] + q2[3][1]) / 2], [(q[2][0] + q[3][0]) / 2, (q[2][1] + q[3][1]) / 2], 0.001, 'the middle of the bottom side');
    await cancel(app);
  });
});

test.describe('Free Transform: the fields of the options bar', () => {
  test('W typed, then H clicked and typed: both are taken, and what is typed stays in the field', async ({ app }) => {
    await shapeDoc(app);
    await startTransform(app);
    await field(app, 'W').selectText();
    await app.keyboard.type('150');
    // the click takes W's value and puts the caret into H: H is still there, with the keys
    await field(app, 'H').click();
    await expect(field(app, 'H')).toBeFocused();
    await app.keyboard.press('ControlOrMeta+a');
    await app.keyboard.type('120');
    await expect(field(app, 'H')).toBeFocused();
    await expect(field(app, 'H')).toHaveValue('120');
    expect(await toolId(app)).toBe('transform');
    expect(await app.evaluate(() => window.__photopane.document().selection)).toBeNull();
    await app.keyboard.press('Enter');
    await expect.poll(async () => (await box(app)).aff!.sy).toBe(1.2);
    expect((await box(app)).aff).toMatchObject({ sx: 1.5, sy: 1.2 });
    await expect(field(app, 'W')).toHaveValue('150.0');
    await expect(field(app, 'H')).toHaveValue('120.0');
    // Tab from W: over the chain button to H, then to the angle, each with the keys
    await field(app, 'W').selectText();
    await app.keyboard.type('200');
    await app.keyboard.press('Tab');
    await expect.poll(async () => (await box(app)).aff!.sx).toBe(2);
    expect(await app.evaluate(() => !!document.activeElement?.closest('.optionsbar'))).toBe(true);
    await app.keyboard.press('Tab');
    await expect(field(app, 'H')).toBeFocused();
    await app.keyboard.press('ControlOrMeta+a');
    await app.keyboard.type('80');
    await app.keyboard.press('Tab');
    await expect(field(app, 'Angle')).toBeFocused();
    await expect.poll(async () => (await box(app)).aff!.sy).toBe(0.8);
    await app.keyboard.press('ControlOrMeta+a');
    await app.keyboard.type('30');
    await expect(field(app, 'Angle')).toHaveValue('30');
    // W clicked from the angle: the angle is taken and W is there
    await field(app, 'W').click();
    await expect(field(app, 'W')).toBeFocused();
    await expect.poll(async () => (await box(app)).aff!.rot).toBeCloseTo(Math.PI / 6, 9);
    expect((await box(app)).aff).toMatchObject({ sx: 2, sy: 0.8 });
    expect(await toolId(app)).toBe('transform');
    expect(await app.evaluate(() => window.__photopane.document().selection)).toBeNull();
    await field(app, 'Angle').selectText();
    await app.keyboard.type('0');
    await app.keyboard.press('Enter');
    await expect.poll(async () => (await box(app)).aff!.rot).toBe(0);
    // with «Keep proportions» the other field follows in place, and a value out of range shows as it was taken
    await bar(app).locator('button[data-tip="Keep proportions"]').click();
    await field(app, 'H').selectText();
    await app.keyboard.type('60');
    await field(app, 'W').click();
    await expect(field(app, 'W')).toBeFocused();
    // (H went from 80 to 60 %: W, at 200 %, by the same three quarters)
    await expect(field(app, 'W')).toHaveValue('150.0');
    await app.keyboard.press('ControlOrMeta+a');
    await app.keyboard.type('0');
    await app.keyboard.press('Enter');
    await expect(field(app, 'W')).toHaveValue('0.1');
    expect(await toolId(app)).toBe('transform');
    await cancel(app);
  });
});

test.describe('Free Transform: a layer whose canvas is larger than what is drawn on it', () => {
  /** How many of a layer's pixels are there (`over`: at least that opaque). */
  const opaque = (app: Page, id: number, over = 200) => app.evaluate(([id, over]) => { const d = window.__photopane.pixels({ layer: id }).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > over) n++; return n; }, [id, over] as const);
  /**
   * A pixel of the wide end of a picture in very strong perspective: of its colour, and at least half there. (That end
   * is the picture's last row of pixels drawn many times larger, with it the soft half pixel every edge has.)
   */
  const there = async (app: Page, x: number, y: number, id: number, color: number[]) => {
    const p = await pixel(app, x, y, id);
    expectColor(p.slice(0, 3), color.slice(0, 3), 3, `colour at ${x}, ${y}`);
    expect(p[3], `opacity at ${x}, ${y}`).toBeGreaterThan(110);
  };

  for (const by of [42, 30, 15]) {
    test(`perspective with the top side narrowed by ${2 * by} of 100: the layer keeps its pixels, in the preview and applied`, async ({ app }) => {
      await shapeDoc(app, { full: true });
      const id = await app.evaluate(() => window.__photopane.layer().id);
      await startTransform(app);
      expect((await box(app)).quad).toEqual([TL, TR, BR, BL]);
      await drag(app, TL, [150 + by, 121], ['Control', 'Alt', 'Shift']);
      const q = (await box(app)).quad;
      nearPt(q[1], [250 - by, 120], 1.5, 'top right');
      // the preview: the picture as shown has the layer inside the box and nothing beside its narrow top
      // (the quick preview is put together of pieces: not quite opaque where they meet)
      expect((await pixel(app, 200, 170))[3]).toBeGreaterThan(230);
      expect((await pixel(app, 160, 176))[3]).toBeGreaterThan(230);
      expect((await pixel(app, 153, 124))[3]).toBe(0);
      const steps = (await history(app)).index;
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
      expect(await history(app)).toMatchObject({ index: steps + 1 });
      // a trapezoid of about (100 + 100 − 2 × by) / 2 × 60 pixels: red on the left, blue on the right
      const area = (200 - 2 * by) / 2 * 60;
      const n = await opaque(app, id);
      expect(n, `opaque pixels of about ${area}`).toBeGreaterThan(area * 0.85);
      expect(n).toBeLessThan(area * 1.15);
      expect(await pixel(app, 160, 176, id)).toEqual(RED);
      expect(await pixel(app, 240, 176, id)).toEqual(BLUE);
      expect(await pixel(app, 153, 124, id)).toEqual(CLEAR);
      const c = await layerContent(app, id);
      nearPt([c.x, c.y], [150, 120], 1.5, 'where it is');
      nearPt([c.w, c.h], [100, 60], 2, 'its size');
    });
  }

  /** The picture shown four times larger, Shape in the middle of the view: a quarter of a picture pixel can be pointed at. */
  const closeUp = (app: Page) => app.evaluate(async () => { const pp = window.__photopane, v = pp.app.viewport; v.setZoom(4); v.centerOn({ x: 200, y: 150 }); pp.app.update('view'); await pp.settle(); });
  const shownOpaque = (app: Page) => app.evaluate(() => { const d = window.__photopane.pixels().data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 110) n++; return n; });
  const errors = (app: Page) => app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text));

  // (the near, wide end of a picture in very strong perspective is close to the line where the perspective turns over:
  // cut away as «beyond» it, Enter left a strip at the narrow end while the preview showed the picture whole)
  for (const top of [1, 0.5]) for (const full of [false, true]) {
    test(`the top side squeezed to ${top} of the bottom side's 100${full ? ', on a canvas the size of the picture' : ''}: Enter keeps what the preview shows`, async ({ app }) => {
      await shapeDoc(app, { full });
      const id = await app.evaluate(() => window.__photopane.layer().id);
      await closeUp(app);
      await startTransform(app);
      await drag(app, TL, [200 - top / 2, 120.25], ['Control', 'Alt', 'Shift']);
      const q = (await box(app)).quad;
      near(q[1][0] - q[0][0], top, 0.05, 'the top side');
      expect(q.slice(2)).toEqual([BR, BL]);
      const shown = await shownOpaque(app), steps = (await history(app)).index;
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      expect(await errors(app)).toEqual([]);
      expect(await history(app)).toMatchObject({ index: steps + 1 });
      // a triangle of about (100 + top) / 2 × 60 pixels, as many as the preview showed, down to the bottom corners
      const area = (100 + top) / 2 * 60, n = await opaque(app, id, 110);
      expect(n, `pixels of about ${area}`).toBeGreaterThan(area * 0.9);
      expect(n).toBeLessThan(area * 1.1);
      expect(Math.abs(n - shown) / shown, `applied ${n}, shown ${shown}`).toBeLessThan(0.1);
      await there(app, 153, 178, id, RED);
      await there(app, 247, 178, id, BLUE);
      await there(app, 175, 150, id, RED);
      await there(app, 201, 179, id, BLUE);
      expect(await pixel(app, 160, 140, id)).toEqual(CLEAR);
      const c = await layerContent(app, id);
      near(c.x, 150, 1.5, 'left'); near(c.y + c.h, 180, 1.5, 'bottom'); near(c.w, 100, 2, 'width');
    });
  }

  test('very strong perspective takes the mask and a wide selection along whole too', async ({ app }) => {
    await shapeDoc(app, { full: true });
    const id = await app.evaluate(() => window.__photopane.layer().id);
    // a mask the size of the picture that hides everything left of the box's middle
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.run('maskReveal');
      const l = a.doc!.active!, m = l.mask!;
      m.ensureCovers({ x: 0, y: 0, w: 400, h: 300 });
      m.ctx.globalCompositeOperation = 'destination-out';
      m.ctx.fillRect(0 - m.x, 0 - m.y, 200, 300);
      m.ctx.globalCompositeOperation = 'source-over';
      m.markDirty(); l.touch();
      a.commit('h.layerProps');
      a.doc!.editMask = false;
      a.update('all');
      await pp.settle();
    });
    await closeUp(app);
    await startTransform(app);
    await drag(app, TL, [199.75, 120.25], ['Control', 'Alt', 'Shift']);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    expect(await errors(app)).toEqual([]);
    const mask = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.maskValue(x, y), [x, y] as const);
    // at the wide end too the mask still hides the left half and shows the right one
    expect(await mask(170, 177)).toBe(0);
    expect(await mask(230, 177)).toBe(255);
    expect((await pixel(app, 170, 177))[3]).toBe(0);
    expect((await pixel(app, 230, 177))[3]).toBeGreaterThan(110);
    await there(app, 170, 177, id, RED);

    // the selected pixels, in a selection far wider than they are
    await app.evaluate(async () => { const pp = window.__photopane; await pp.undo(); pp.app.doc!.editMask = false; await pp.select({ rect: [20, 20, 360, 260] }); pp.app.commit('h.select'); await pp.settle(); });
    await startTransform(app);
    expect((await box(app)).quad).toEqual([TL, TR, BR, BL]);
    await drag(app, TL, [199.75, 120.25], ['Control', 'Alt', 'Shift']);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    expect(await errors(app)).toEqual([]);
    const n = await opaque(app, id, 110);
    expect(n).toBeGreaterThan(3015 * 0.9);
    expect(n).toBeLessThan(3015 * 1.1);
    await there(app, 153, 178, id, RED);
    await there(app, 247, 178, id, BLUE);
    // the selection is around them, down to the picture's bottom and out to its sides
    const sel = await app.evaluate(() => window.__photopane.document().selection!);
    expect(sel.x).toBeLessThanOrEqual(1);
    expect(sel.x + sel.w).toBeGreaterThanOrEqual(399);
    expect(sel.y + sel.h).toBeGreaterThanOrEqual(299);
    expect(sel.y).toBeGreaterThan(100);
  });

  test('a box with no area (opposite corners together or a flat line) is refused in plain words, and nothing changes', async ({ app }) => {
    const REFUSED = 'A box of this shape cannot be applied: change it or cancel the transform';
    for (const [what, from, to, corners] of [
      ['the top left corner on the bottom right one', TL, BR, [BR, TR, BR, BL]],
      ['the top side on the bottom side', [200, 120], [200, 180], [BL, BR, BR, BL]],
    ] as [string, Pt, Pt, Pt[]][]) {
      await shapeDoc(app);
      const id = await app.evaluate(() => window.__photopane.layer().id), before = await layerContent(app, id);
      await startTransform(app);
      await drag(app, from, to, ['Control']);
      const q = (await box(app)).quad;
      expect(q, what).toEqual(corners);
      const steps = (await history(app)).index;
      await app.keyboard.press('Enter');
      await expect.poll(() => errors(app), what).toContain(REFUSED);
      // (no «NaN» or endless numbers said)
      for (const text of await errors(app)) expect(text).not.toMatch(/NaN|∞|Infinity/);
      expect(await toolId(app)).toBe('transform');
      expect((await box(app)).quad).toEqual(q);
      expect(await history(app)).toMatchObject({ index: steps });
      // left by a tool's key with such a box: dropped, as by Esc
      await app.keyboard.press('v');
      await expect.poll(() => toolId(app)).toBe('move');
      await settle(app);
      expect(await history(app)).toMatchObject({ index: steps });
      expect(await layerContent(app, id)).toEqual(before);
    }
  });

  // A single collapsed side leaves a triangle. Beyond it the two triangles of the crossed box still have area.
  for (const [what, to, keys, inside] of [
    ['a side squeezed to a point', [200, 120], ['Control', 'Alt', 'Shift'], [[175, 165], [225, 165]]],
    ['the top left corner taken across, level with the top right one', [350, 120], ['Control'], [[300, 127], [200, 173]]],
  ] as [string, Pt, string[], Pt[]][]) {
    test(`${what} keeps the visible triangles after Enter`, async ({ app }) => {
      await shapeDoc(app);
      const id = await app.evaluate(() => window.__photopane.layer().id);
      await startTransform(app);
      await drag(app, TL, to, keys);
      nearPt((await box(app)).quad[0], to, 0.001);
      for (const [x, y] of inside) expect((await pixel(app, x, y))[3]).toBeGreaterThan(200);
      await apply(app);
      expect(await errors(app)).toEqual([]);
      for (const [x, y] of inside) expect((await pixel(app, x, y, id))[3]).toBeGreaterThan(200);
      // Either outline covers half the original 100 × 60 rectangle.
      near(await opaque(app, id, 127), 3000, 100, 'area');
    });
  }

  test('a corner dragged past the opposite side in Distort keeps both wings, and Undo restores the rectangle', async ({ app }) => {
    await shapeDoc(app);
    const id = await app.evaluate(() => window.__photopane.layer().id), before = await layerContent(app, id);
    await startTransform(app);
    await modeButton(app, 'distort').click();
    await expect(modeButton(app, 'distort')).toHaveClass(/\bon\b/);
    // the bottom right corner taken past the left side, lower than the top
    await drag(app, BR, [110, 138]);
    const q = (await box(app)).quad;
    nearPt(q[2], [110, 138], 0.001, 'the corner dragged');
    const steps = (await history(app)).index;
    await apply(app);
    expect(await errors(app)).toEqual([]);
    expect((await pixel(app, 191, 123, id))[3]).toBeGreaterThan(200);
    expect((await pixel(app, 132, 145, id))[3]).toBeGreaterThan(200);
    expect(await pixel(app, 180, 150, id)).toEqual(CLEAR);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    expect((await layerContent(app, id)).w).toBeGreaterThan(50);
    await app.keyboard.press('Control+z');
    await settle(app);
    expect(await layerContent(app, id)).toEqual(before);
  });

  for (const full of [false, true]) {
    test(`a box with a corner pushed inwards stays within its own bounds when applied${full ? ', on a canvas the size of the picture' : ''}`, async ({ app }) => {
      await shapeDoc(app, { full });
      const id = await app.evaluate(() => window.__photopane.layer().id);
      await startTransform(app);
      await drag(app, BR, [185, 138], ['Control']);
      await app.keyboard.press('Enter');
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      expect(await errors(app)).toEqual([]);
      const c = await layerContent(app, id);
      expect(c.w).toBeGreaterThan(20);
      expect(c.x).toBeGreaterThanOrEqual(149);
      expect(c.y).toBeGreaterThanOrEqual(119);
      expect(c.x + c.w).toBeLessThanOrEqual(251);
      expect(c.y + c.h).toBeLessThanOrEqual(181);
    });
  }

  for (const [what, from, to, keys] of [
    ['mild perspective', TL, [165, 121], ['Control', 'Alt', 'Shift']],
    ['strong perspective', TL, [195, 121], ['Control', 'Alt', 'Shift']],
    ['perspective sideways', TR, [251, 145], ['Control', 'Alt', 'Shift']],
    ['a corner pulled out', BR, [290, 215], ['Control']],
    ['a corner pulled past the picture\'s edge', BL, [-40, 330], ['Control']],
  ] as [string, Pt, Pt, string[]][]) {
    test(`${what}: a canvas the size of the picture gives the same pixels as one trimmed to what is drawn`, async ({ app }) => {
      // (the layer's own pixels over the picture, kept in the page from the first run and compared there with the second)
      let diff = -1;
      for (const full of [false, true]) {
        await shapeDoc(app, { full });
        const id = await app.evaluate(() => window.__photopane.layer().id);
        await startTransform(app);
        await drag(app, from, to, keys);
        await app.keyboard.press('Enter');
        await expect.poll(() => toolId(app)).not.toBe('transform');
        await settle(app);
        expect(await errors(app)).toEqual([]);
        expect(await opaque(app, id)).toBeGreaterThan(500);
        diff = await app.evaluate(id => {
          const d = window.__photopane.pixels({ layer: id }).data, w = window as unknown as { kept?: Uint8ClampedArray };
          if (!w.kept) { w.kept = d.slice(); return -1; }
          let max = 0;
          for (let i = 0; i < d.length; i++) max = Math.max(max, Math.abs(d[i] - w.kept[i]));
          return max;
        }, id);
      }
      expect(diff).toBeGreaterThanOrEqual(0);
      expect(diff).toBeLessThanOrEqual(1);
    });
  }

  test('with a mask the size of the picture and a wide selection: the mask and the selection go along, neither «too large»', async ({ app }) => {
    await shapeDoc(app, { full: true });
    const id = await app.evaluate(() => window.__photopane.layer().id);
    // a mask that shows the layer everywhere but hides its bottom strip (y from 170)
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.run('maskReveal');
      const l = a.doc!.active!, m = l.mask!;
      m.ensureCovers({ x: 0, y: 0, w: 400, h: 300 });
      m.ctx.globalCompositeOperation = 'destination-out';
      m.ctx.fillRect(0 - m.x, 170 - m.y, 400, 130);
      m.ctx.globalCompositeOperation = 'source-over';
      m.markDirty(); l.touch();
      a.commit('h.layerProps');
      a.doc!.editMask = false;
      a.update('all');
      await pp.settle();
    });
    await startTransform(app);
    await drag(app, TL, [190, 121], ['Control', 'Alt', 'Shift']);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
    // the layer is there, and the mask went along with it: the strip it hides, which began five sixths of the way
    // down the box, now begins halfway down it (the top is five times narrower: what is near it is drawn smaller)
    expect(await pixel(app, 195, 165, id)).toEqual(RED);
    expect((await pixel(app, 200, 138))[3]).toBe(255);
    expect((await pixel(app, 200, 162))[3]).toBe(0);
    const mask = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.maskValue(x, y), [x, y] as const);
    expect(await mask(200, 138)).toBe(255);
    expect(await mask(200, 162)).toBe(0);
    // beside the box the mask is as it was: showing above the strip, hiding in it
    expect(await mask(60, 100)).toBe(255);
    expect(await mask(60, 200)).toBe(0);

    // the selected pixels of it, in a selection far wider than they are
    await app.evaluate(async () => { const pp = window.__photopane; await pp.undo(); pp.app.doc!.editMask = false; await pp.select({ rect: [20, 20, 360, 260] }); pp.app.commit('h.select'); await pp.settle(); });
    await startTransform(app);
    expect((await box(app)).quad).toEqual([TL, TR, BR, BL]);
    await drag(app, TL, [190, 121], ['Control', 'Alt', 'Shift']);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
    expect(await opaque(app, id)).toBeGreaterThan(2500);
    const sel = await app.evaluate(() => window.__photopane.document().selection!);
    expect(sel).not.toBeNull();
    expect(sel.w).toBeLessThanOrEqual(400);
    expect(sel.h).toBeLessThanOrEqual(300);
    expect(sel.w).toBeGreaterThan(100);
  });

  // (the mask was cut to the picture and the box when applied: what it holds that lands past the picture's edge was lost)
  test('perspective keeps what the mask holds that lands past the picture\'s edge', async ({ app }) => {
    await shapeDoc(app, { full: true });
    // a mask that shows everything but a hole near the picture's right edge
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.run('maskReveal');
      const l = a.doc!.active!, m = l.mask!;
      m.ensureCovers({ x: 0, y: 0, w: 400, h: 300 });
      m.ctx.globalCompositeOperation = 'destination-out';
      m.ctx.fillRect(380 - m.x, 200 - m.y, 16, 40);
      m.ctx.globalCompositeOperation = 'source-over';
      m.markDirty(); l.touch();
      a.commit('h.layerProps');
      a.doc!.editMask = false;
      a.update('all');
      await pp.settle();
    });
    await startTransform(app);
    // the bottom side widened about its middle: the box grows wider downwards, so does all below it
    await drag(app, BR, [262, 180], ['Control', 'Alt', 'Shift']);
    const q = (await box(app)).quad;
    near(q[2][0] - q[3][0], 124, 1, 'the bottom side');
    await apply(app);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
    // where the hole's middle (388, 220) lands: the trapezoid's perspective, k the bottom side to the top one
    const k = (q[2][0] - q[3][0]) / 100, s = (220 - 120) / 60, w = 1 + (1 / k - 1) * s;
    const hx = 200 + (388 - 200) / w, hy = 120 + 60 * (s / k) / w;
    expect(hx).toBeGreaterThan(440);
    const mask = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.maskValue(x, y), [x, y] as const);
    expect(await mask(hx, hy), `the hole at ${hx}, ${hy}`).toBe(0);
    // around it, and over the picture, the mask shows the layer as before
    expect(await mask(hx - 30, hy)).toBe(255);
    expect(await mask(hx, hy - 60)).toBe(255);
    expect(await mask(300, 150)).toBe(255);
    expect(await pixel(app, 160, 176)).toEqual(RED);
  });

  // (the mask's value all around it crossed the line where the perspective turns over, so the mask was cut to the
  // picture and the box, and the hole it held, landing past the picture's edge, was lost)
  test('strong perspective keeps a hole that Hide Selection made in the mask, landing past the picture\'s edge', async ({ app }) => {
    await shapeDoc(app);
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.select({ rect: [380, 200, 16, 40] });
      await pp.run('maskHideSel');
      await pp.select(null);
      a.doc!.editMask = false;
      a.update('all');
      await pp.settle();
    });
    const mask = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.maskValue(x, y), [x, y] as const);
    expect(await mask(388, 220)).toBe(0);
    await startTransform(app);
    // the bottom side widened about its middle to 160: the line where the perspective turns over is at y = 280
    await drag(app, BR, [280, 180], ['Control', 'Alt', 'Shift']);
    const q = (await box(app)).quad;
    near(q[2][0] - q[3][0], 160, 1, 'the bottom side');
    await apply(app);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
    // where the hole's middle (388, 220) lands: about (701, 287)
    const k = (q[2][0] - q[3][0]) / 100, s = (220 - 120) / 60, w = 1 + (1 / k - 1) * s;
    const hx = 200 + (388 - 200) / w, hy = 120 + 60 * (s / k) / w;
    near(hx, 701, 8, 'the hole, x'); near(hy, 287, 4, 'the hole, y');
    expect(await mask(hx, hy), `the hole at ${hx}, ${hy}`).toBe(0);
    // around it, and over the picture, the mask shows the layer as before
    expect(await mask(hx - 80, hy)).toBe(255);
    expect(await mask(hx, hy - 50)).toBe(255);
    expect(await mask(300, 150)).toBe(255);
    expect(await pixel(app, 160, 176)).toEqual(RED);
  });

  // (a corner pushed in: the preview drew pieces of the picture far below the box, which Enter left out)
  test('a corner pushed far inwards: Enter makes what the preview shows', async ({ app }) => {
    await shapeDoc(app, { full: true });
    const id = await app.evaluate(() => window.__photopane.layer().id);
    await startTransform(app);
    await drag(app, BR, [190, 144], ['Control']);
    const opaqueOf = (p: Pixels) => { const o: number[] = []; for (let i = 3; i < p.data.length; i += 4) if (p.data[i] > 110) o.push((i - 3) / 4); return o; };
    const shown = opaqueOf(await pixels(app));
    // The indent itself stays empty. The two diagonals run through (190, 144), one to (250, 120)
    // and one to (150, 180), so the picture stops at the larger of their y values in the canvas.
    const outside = shown.filter(i => {
      const x = i % 400, y = Math.floor(i / 400);
      return x < 148 || x > 252 || y < 118 || y > Math.max(120 + (250 - x) * 0.4, 180 - (x - 150) * 0.9) + 2;
    });
    expect(outside.length, 'pixels shown outside the box').toBe(0);
    await apply(app);
    expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
    const made = new Set(opaqueOf(await pixels(app, id)));
    near(made.size, 100 * 24 / 2 + 60 * 40 / 2, 100, 'area inside the concave outline');
    const only = shown.filter(i => !made.has(i)).length, more = made.size - (shown.length - only);
    expect(only, `${only} pixels shown and not made, of ${shown.length}`).toBeLessThan(shown.length * 0.03);
    expect(more, `${more} pixels made and not shown, of ${made.size}`).toBeLessThan(made.size * 0.03);
  });

  // The old projection sent the little layer outside the box, leaving nothing of it to apply.
  test('a corner pushed far inwards over two layers keeps the little layer where the preview showed it', async ({ app }) => {
    await shapeDoc(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.addLayer({ name: 'Dot', x: 170, y: 132, width: 4, height: 2, fill: 'rgb(40,220,40)' }); await pp.settle(); });
    const name = (n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
    await name('Shape').click();
    await name('Dot').click({ modifiers: ['ControlOrMeta'] });
    const dot = await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Dot')!.id), before = await layerContent(app, dot);
    await startTransform(app);
    await drag(app, BR, [190, 144], ['Control']);
    // nothing shown below or beside the box
    const shown = await pixels(app);
    const outside: number[] = [], green: Pt[] = [];
    for (let i = 3; i < shown.data.length; i += 4) {
      const x = ((i - 3) / 4) % 400, y = Math.floor((i - 3) / 4 / 400);
      if (shown.data[i] > 0 && (x < 148 || x > 252 || y < 118 || y > 182)) outside.push(x, y);
      // Only Dot adds green to the red and blue rectangle.
      if (shown.data[i] > 64 && shown.data[i - 2] > 50) green.push([x, y]);
    }
    expect(outside.length, `pixels shown outside the box, at ${outside.slice(0, 8)}`).toBe(0);
    expect(green.length).toBeGreaterThan(0);
    const steps = (await history(app)).index;
    await apply(app);
    expect(await errors(app)).toEqual([]);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    const made = await layerContent(app, dot);
    expect(made.w * made.h).toBeGreaterThan(0);
    const middle = (k: number) => green.reduce((sum, p) => sum + p[k] + 0.5, 0) / green.length;
    nearPt([made.x + made.w / 2, made.y + made.h / 2], [middle(0), middle(1)], 2, 'little layer');
    await app.keyboard.press('Control+z');
    await settle(app);
    expect(await layerContent(app, dot)).toEqual(before);
  });

  // (a large box: the preview is made at a reduced size, which samples other points than Enter does. It showed a pixel
  // of a small square that Enter, one sample per pixel, left out, and the check, looking at the preview only, let Enter
  // erase the layer. Squeezed this strongly, the square is now averaged in, in the preview and by Enter alike: faint,
  // and kept where the preview has it)
  test('a corner pushed far inwards over a large picture: a small layer the preview shows faintly is kept by Enter where the preview has it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 800, height: 800 });
      const l = await pp.addLayer({ name: 'Dot' });
      await pp.fillRect(l.id, { x: 186, y: 10, w: 6, h: 6 }, 'rgb(220,40,40)');
      await pp.run('snap');
      await pp.setTool('move');
      pp.app.viewport.setZoom(0.5);
      await pp.settle();
    });
    const name = (n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
    await name('Dot').click();
    await name('Background').click({ modifiers: ['ControlOrMeta'] });
    const dot = await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Dot')!.id);
    expect(await opaque(app, dot, 0)).toBe(36);
    /** The red of the square in the picture as shown (over white, which has red and green equal): how much, and its middle. */
    const red = () => app.evaluate(() => {
      const p = window.__photopane.pixels(), d = p.data;
      let n = 0, x = 0, y = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] - d[i + 1] > 8) { n++; x += (i / 4) % p.width; y += Math.floor(i / 4 / p.width); }
      return { n, x: n ? x / n : -1, y: n ? y / n : -1 };
    });
    await startTransform(app);
    await modeButton(app, 'distort').click();
    await drag(app, [0, 0], [700, 700]);
    expect((await box(app)).quad[0]).toEqual([700, 700]);
    // the preview shows something of the square, faint (drawn from a reduced result)
    const shown = await red();
    expect(shown.n).toBeGreaterThan(0);
    const steps = (await history(app)).index;
    await apply(app);
    expect(await errors(app)).toEqual([]);
    expect(await history(app)).toMatchObject({ index: steps + 1 });
    // Enter keeps it, where the preview has it
    const made = await red();
    expect(made.n).toBeGreaterThan(0);
    near(made.x, shown.x, 2, 'the square applied, x');
    near(made.y, shown.y, 2, 'the square applied, y');
    expect(await opaque(app, dot, 0)).toBeGreaterThan(0);
    // one step: Undo gives the square back as it was
    await app.keyboard.press('Control+z');
    await settle(app);
    expect(await opaque(app, dot, 0)).toBe(36);
  });

  // (on the near side of the line where the perspective turns over, a box pushed in lands on an endless area: the
  // selection was cut only at the picture's edges, and after Enter reached from the box to the picture's corner)
  test('a corner pushed in: the selection goes where the pixels go, with them and with Transform Selection', async ({ app }) => {
    await shapeDoc(app, { full: true });
    const id = await app.evaluate(() => window.__photopane.layer().id);
    const select = () => app.evaluate(async () => { const pp = window.__photopane; await pp.select({ rect: [150, 120, 100, 60] }); pp.app.commit('h.select'); await pp.settle(); });
    /** Where the selection is (at least half selected): its pixels, as indices over the picture. */
    const selected = () => app.evaluate(() => {
      const s = window.__photopane.app.doc!.selection!, a = s.mask.getContext('2d')!.getImageData(0, 0, s.width, s.height).data, o: number[] = [];
      for (let i = 3; i < a.length; i += 4) if (a[i] > 127) o.push((i - 3) / 4);
      return o;
    });
    const opaqueAt = async () => { const p = await pixels(app, id), o: number[] = []; for (let i = 3; i < p.data.length; i += 4) if (p.data[i] > 127) o.push((i - 3) / 4); return o; };
    const within = (o: number[]) => o.filter(i => { const x = i % 400, y = Math.floor(i / 400); return x < 149 || x > 251 || y < 119 || y > 181; }).length;
    // the selected pixels, the bottom right corner pushed in past the line from the top right one to the bottom left one
    await select();
    await startTransform(app);
    await drag(app, BR, [190, 144], ['Control']);
    await apply(app);
    expect(await errors(app)).toEqual([]);
    const made = await opaqueAt(), sel = await selected();
    expect(made.length).toBeGreaterThan(1500);
    expect(within(sel), 'selected outside the box').toBe(0);
    const set = new Set(made), miss = sel.filter(i => !set.has(i)).length;
    near(sel.length, made.length, made.length * 0.02, 'selected pixels');
    expect(miss, `${miss} selected where no pixel went`).toBeLessThan(made.length * 0.02);
    // Transform Selection with the same box: the same place
    await app.evaluate(async () => { const pp = window.__photopane; await pp.undo(); await pp.settle(); });
    await select();
    await startTransform(app, 'transformSel');
    await drag(app, BR, [190, 144], ['Control']);
    await apply(app);
    expect(await errors(app)).toEqual([]);
    const sel2 = await selected(), set2 = new Set(sel), miss2 = sel2.filter(i => !set2.has(i)).length;
    expect(within(sel2), 'selected outside the box').toBe(0);
    near(sel2.length, sel.length, sel.length * 0.02, 'selected pixels');
    expect(miss2).toBeLessThan(sel.length * 0.02);
  });

  // (a mark the mask holds beyond the line where the perspective turns over made it cut all it holds at the picture's
  // edges, and the hole, which lands past them, was lost)
  test('perspective keeps a hole of the mask landing past the picture\'s edge, though the mask holds something beyond the line where it turns over', async ({ app }) => {
    await shapeDoc(app, { full: true });
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.run('maskReveal');
      const l = a.doc!.active!, m = l.mask!;
      m.ensureCovers({ x: 0, y: 0, w: 400, h: 300 });
      // the hole near the right edge, and a mark in the bottom left corner
      m.ctx.clearRect(380 - m.x, 200 - m.y, 16, 40);
      m.ctx.clearRect(0 - m.x, 294 - m.y, 6, 6);
      m.markDirty(); l.touch();
      a.commit('h.layerProps');
      a.doc!.editMask = false;
      a.update('all');
      await pp.settle();
    });
    await startTransform(app);
    await drag(app, BR, [280, 180], ['Control', 'Alt', 'Shift']);
    const q = (await box(app)).quad;
    near(q[2][0] - q[3][0], 160, 1, 'the bottom side');
    await apply(app);
    expect(await errors(app)).toEqual([]);
    const k = (q[2][0] - q[3][0]) / 100, s = (220 - 120) / 60, w = 1 + (1 / k - 1) * s;
    const hx = 200 + (388 - 200) / w, hy = 120 + 60 * (s / k) / w;
    near(hx, 701, 8, 'the hole, x'); near(hy, 287, 4, 'the hole, y');
    const mask = (x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.maskValue(x, y), [x, y] as const);
    expect(await mask(hx, hy), `the hole at ${hx}, ${hy}`).toBe(0);
    expect(await mask(hx - 80, hy)).toBe(255);
    expect(await mask(300, 150)).toBe(255);
    expect(await pixel(app, 160, 176)).toEqual(RED);
  });

  // (the preview warped the mask's piece over the box and 2 px around it, on both sides of the line where the
  // perspective turns over, and hid a band around the box that Enter did not)
  test('the mask chosen, a corner pushed in: the mask shown while the box is changed is what Enter makes', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.newDocument({ width: 400, height: 300, background: null });
      const l = await pp.addLayer({ name: 'Shape' });
      await pp.fillRect(l.id, { x: 100, y: 100, w: 100, h: 100 }, 'rgb(220,40,40)');
      await pp.run('snap');
      await pp.run('maskReveal');
      const m = a.doc!.active!.mask!;
      m.ensureCovers({ x: 0, y: 0, w: 400, h: 300 });
      m.ctx.clearRect(100 - m.x, 100 - m.y, 100, 100);
      m.markDirty(); a.doc!.active!.touch();
      a.commit('h.layerProps');
      a.doc!.editMask = true;
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      a.update('all');
      await pp.settle();
    });
    await startTransform(app);
    expect((await box(app)).quad).toEqual([[100, 100], [200, 100], [200, 200], [100, 200]]);
    await modeButton(app, 'distort').click();
    await drag(app, [200, 200], [140, 140]);
    const read = () => app.evaluate(() => window.__photopane.maskValues({ x: 0, y: 0, w: 400, h: 300 })!.data);
    const shown = await read();
    await apply(app);
    expect(await errors(app)).toEqual([]);
    const made = await read();
    let hidden = 0, differ = 0;
    for (let i = 0; i < made.length; i++) { if (made[i] < 128) hidden++; if (Math.abs(made[i] - shown[i]) > 40) differ++; }
    expect(hidden).toBeGreaterThan(3000);
    expect(differ, 'mask pixels shown otherwise than made').toBeLessThan(hidden * 0.01);
  });
});

// #1149985: while a transform is under way the selection's outline is not drawn (the box is there in its place);
// it is back, as the selection then is, when the transform ends, whichever way it ends.
test.describe('Free Transform: the selection\'s outline', () => {
  /** Is anything drawn over the picture at this point? (The outline's white line lies under its moving dashes.) */
  const drawn = (app: Page, [x, y]: Pt, other = false) => app.evaluate(([x, y, other]) => {
    const pp = window.__photopane;
    let a = 0;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) a = Math.max(a, pp.overlayPixel(x as number, y as number, dx, dy, other as boolean)[3]);
    return a > 0;
  }, [x, y, other] as const);
  const selection = (app: Page) => app.evaluate(() => window.__photopane.document().selection);
  const hidden = (app: Page) => app.evaluate(() => window.__photopane.app.hideSelection !== null);
  /** A selection wider than Shape (150…250 × 120…180): 130…270 × 100…200, so its outline is clear of the box. */
  const SEL = { x: 130, y: 100, w: 140, h: 100 };
  const select = (app: Page, r = SEL) => app.evaluate(async r => { const pp = window.__photopane; await pp.select({ rect: [r.x, r.y, r.w, r.h] }); pp.app.commit('h.select'); await pp.settle(); }, r);
  // points on the outline: its left side and its top side
  const LEFT: Pt = [130, 150], TOP: Pt = [200, 100];

  test('is not drawn while the selected pixels are transformed; applied, it is around their new place and works as a selection', async ({ app }) => {
    await shapeDoc(app);
    await select(app);
    await expect.poll(() => drawn(app, LEFT)).toBe(true);
    expect(await drawn(app, TOP)).toBe(true);
    await startTransform(app);
    expect((await box(app)).quad).toEqual([TL, TR, BR, BL]);
    await expect.poll(() => drawn(app, LEFT)).toBe(false);
    expect(await drawn(app, TOP)).toBe(false);
    // in Distort and Perspective too
    for (const mode of ['distort', 'perspective'] as const) {
      await modeButton(app, mode).click();
      await settle(app);
      expect(await drawn(app, LEFT), mode).toBe(false);
      await modeButton(app, mode).click();
    }
    // moved by 40, 20: not where it was, not where it will be
    await drag(app, [200, 150], [240, 170]);
    expect(await drawn(app, LEFT)).toBe(false);
    expect(await drawn(app, [170, 170])).toBe(false);
    await apply(app);
    expect(await selection(app)).toEqual({ x: 170, y: 120, w: 140, h: 100 });
    await expect.poll(() => drawn(app, [170, 170])).toBe(true);
    expect(await drawn(app, [240, 120])).toBe(true);
    expect(await drawn(app, LEFT)).toBe(false);
    expect(await hidden(app)).toBe(false);

    // an ordinary selection: Delete clears the piece where it now is, and nothing else is there to clear
    const id = await app.evaluate(() => window.__photopane.layer().id);
    expect(await pixel(app, 200, 150, id)).toEqual(RED);
    await app.keyboard.press('Delete');
    await expect.poll(async () => (await layerContent(app, id)).w).toBe(0);
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await layerContent(app, id)).w).toBe(100);
    // and a second transform begins from it
    await startTransform(app);
    expect((await box(app)).quad).toEqual([[190, 140], [290, 140], [290, 200], [190, 200]]);
    expect(await drawn(app, [170, 170])).toBe(false);
    await cancel(app);
    await expect.poll(() => drawn(app, [170, 170])).toBe(true);
    expect(await selection(app)).toEqual({ x: 170, y: 120, w: 140, h: 100 });
  });

  for (const how of ['Escape', 'the Cancel button', 'the Apply button', 'Enter'] as const) {
    test(`${how}: the outline is drawn again, ${how === 'Escape' || how === 'the Cancel button' ? 'where the selection was' : 'where the selection now is'}`, async ({ app }) => {
      await shapeDoc(app);
      await select(app);
      await startTransform(app);
      await drag(app, [200, 150], [240, 170]);
      await expect.poll(() => drawn(app, LEFT)).toBe(false);
      if (how === 'Escape' || how === 'Enter') await app.keyboard.press(how);
      else await bar(app).locator('.opt-end .btn', { hasText: how === 'the Cancel button' ? 'Cancel' : 'Apply' }).click();
      await expect.poll(() => toolId(app)).not.toBe('transform');
      await settle(app);
      const back = how === 'Escape' || how === 'the Cancel button';
      expect(await selection(app)).toEqual(back ? SEL : { x: 170, y: 120, w: 140, h: 100 });
      await expect.poll(() => drawn(app, back ? LEFT : [170, 170])).toBe(true);
      expect(await drawn(app, back ? [170, 170] : LEFT)).toBe(false);
      expect(await hidden(app)).toBe(false);
    });
  }

  test('scaled, turned, flipped, distorted, in perspective: the selection goes with the pixels each time', async ({ app }) => {
    /** the selection's box after the transform, and that its outline is drawn on its left and right sides */
    const after = async (what: string) => {
      await apply(app);
      const s = (await selection(app))!;
      expect(s, what).not.toBeNull();
      const y = s.y + s.h / 2;
      // (somewhere along the row through its middle the outline crosses, on the way in and on the way out)
      const cuts = await app.evaluate(([x0, x1, y]) => {
        const pp = window.__photopane;
        let n = 0, was = false;
        for (let x = x0 - 4; x <= x1 + 4; x++) { const on = pp.overlayPixel(x, y)[3] > 0; if (on && !was) n++; was = on; }
        return n;
      }, [s.x, s.x + s.w, y] as const);
      expect(cuts, `${what}: the outline crosses the row through its middle`).toBeGreaterThanOrEqual(2);
      expect(await hidden(app)).toBe(false);
      return s;
    };
    const fresh = async () => { await shapeDoc(app); await select(app); await startTransform(app); };

    // scaled by one and a half about the centre
    await fresh();
    await drag(app, BR, [275, 195], ['Alt']);
    let s = await after('scaled');
    near(s.x, 95, 3, 'scaled, x'); near(s.y, 75, 3, 'scaled, y'); near(s.w, 210, 5, 'scaled, width'); near(s.h, 150, 5, 'scaled, height');
    // turned a quarter
    await fresh();
    await field(app, 'Angle').fill('90');
    await field(app, 'Angle').press('Enter');
    s = await after('turned');
    expect(s).toEqual({ x: 150, y: 80, w: 100, h: 140 });
    // flipped: in place
    await fresh();
    await choose(app, 'Flip Horizontal');
    s = await after('flipped');
    expect(s).toEqual(SEL);
    const id = await app.evaluate(() => window.__photopane.layer().id);
    expect(await pixel(app, 160, 150, id)).toEqual(BLUE);
    // distorted: the bottom right corner pulled out
    await fresh();
    await drag(app, BR, [290, 210], ['Control']);
    s = await after('distorted');
    near(s.x, 130, 3, 'distorted, x'); near(s.y, 100, 3, 'distorted, y');
    expect(s.w).toBeGreaterThan(160);
    expect(s.h).toBeGreaterThan(115);
    expect(s.w).toBeLessThan(400);
    // in perspective: the top side narrowed
    await fresh();
    await drag(app, TL, [175, 121], ['Control', 'Alt', 'Shift']);
    s = await after('in perspective');
    expect(s.w).toBeGreaterThan(100);
    expect(s.w).toBeLessThanOrEqual(400);
    expect(s.y).toBeGreaterThan(100);
    near(s.x + s.w / 2, 200, 3, 'in perspective, its middle');
  });

  test('whichever way the transform ends, the outline is not left hidden: a tool\'s key, Undo, another tab, the picture closed', async ({ app }) => {
    await shapeDoc(app);
    await select(app);
    // a tool's key applies it
    await startTransform(app);
    await drag(app, [200, 150], [240, 170]);
    await app.keyboard.press('m');
    await expect.poll(() => toolId(app)).toBe('marquee');
    await expect.poll(() => drawn(app, [170, 170])).toBe(true);
    expect(await hidden(app)).toBe(false);
    // Undo in the middle of one drops it
    await startTransform(app);
    await drag(app, [240, 170], [230, 180]);
    await expect.poll(() => drawn(app, [170, 170])).toBe(false);
    await app.keyboard.press('Control+z');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await expect.poll(() => drawn(app, [170, 170])).toBe(true);
    expect(await selection(app)).toEqual({ x: 170, y: 120, w: 140, h: 100 });
    expect(await hidden(app)).toBe(false);

    // a second picture with a selection of its own, in another tab
    const first = await app.evaluate(() => window.__photopane.document().id);
    const second = await app.evaluate(async () => {
      const pp = window.__photopane;
      const d = await pp.newDocument({ width: 400, height: 300 });
      await pp.select({ rect: [60, 60, 100, 100] });
      pp.app.commit('h.select');
      pp.app.viewport.setZoom(1);
      await pp.settle();
      return d.id;
    });
    await expect.poll(() => drawn(app, [60, 110])).toBe(true);
    await app.evaluate(id => window.__photopane.activate(id), first);
    await startTransform(app);
    await drag(app, [240, 170], [230, 160]);
    await expect.poll(() => drawn(app, [170, 170])).toBe(false);
    // the other tab chosen with the transform under way: it is applied, and that picture's outline is drawn
    await app.evaluate(id => window.__photopane.activate(id), second);
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await expect.poll(() => drawn(app, [60, 110])).toBe(true);
    expect(await hidden(app)).toBe(false);
    await app.evaluate(id => window.__photopane.activate(id), first);
    expect(await selection(app)).toEqual({ x: 160, y: 110, w: 140, h: 100 });
    await expect.poll(() => drawn(app, [160, 160])).toBe(true);
    // the picture closed with a transform under way (nothing changed in it: no question about saving): the one shown
    // next has its outline
    await startTransform(app);
    await expect.poll(() => drawn(app, [160, 160])).toBe(false);
    expect(await hidden(app)).toBe(true);
    await app.evaluate(() => window.__photopane.closeDocument());
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().length)).toBe(1);
    await expect.poll(() => drawn(app, [60, 110])).toBe(true);
    expect(await hidden(app)).toBe(false);
  });

  test('the mask chosen, several layers, a type layer and Transform Selection: hidden during each, back after it', async ({ app }) => {
    const name = (n: string) => app.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
    // Transform Selection: the box is the selection's own frame
    await shapeDoc(app);
    await select(app);
    await startTransform(app, 'transformSel');
    expect((await box(app)).quad).toEqual([[130, 100], [270, 100], [270, 200], [130, 200]]);
    await drag(app, [200, 150], [220, 150]);
    // (the box's own line is at 150 now; nothing is left at 130)
    await expect.poll(() => drawn(app, LEFT)).toBe(false);
    await apply(app);
    expect(await selection(app)).toEqual({ ...SEL, x: 150 });
    await expect.poll(() => drawn(app, [150, 150])).toBe(true);
    expect(await drawn(app, LEFT)).toBe(false);
    await app.evaluate(() => window.__photopane.undo());

    // several layers, their selected pixels
    await app.evaluate(async () => { const pp = window.__photopane; await pp.addLayer({ name: 'Other', x: 150, y: 185, width: 100, height: 10, fill: 'rgb(40,180,40)' }); });
    await select(app);
    await name('Shape').click();
    await name('Other').click({ modifiers: ['ControlOrMeta'] });
    await startTransform(app);
    expect((await box(app)).quad).toEqual([[150, 120], [250, 120], [250, 195], [150, 195]]);
    await expect.poll(() => drawn(app, LEFT)).toBe(false);
    await cancel(app);
    await expect.poll(() => drawn(app, LEFT)).toBe(true);

    // the mask chosen: its selected part
    await name('Shape').click();
    await app.evaluate(async () => { const pp = window.__photopane; await pp.run('maskReveal'); await pp.settle(); });
    await select(app);
    await app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Shape$/ }) }).locator('.lthumb.mask').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.document().editMask)).toBe(true);
    await startTransform(app);
    // (the box goes around the selected part of the mask, on the outline itself: moved aside, nothing is left there)
    await app.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => drawn(app, LEFT)).toBe(false);
    await drag(app, [200, 150], [220, 150]);
    await apply(app);
    expect(await selection(app)).toEqual({ ...SEL, x: 160 });
    await expect.poll(() => drawn(app, [160, 150])).toBe(true);
    expect(await drawn(app, LEFT)).toBe(false);

    // a type layer with a selection around: it is transformed whole and the selection stays where it is
    await shapeDoc(app);
    await typeLayer(app, [60, 220]);
    await select(app);
    await startTransform(app);
    await expect.poll(() => drawn(app, LEFT)).toBe(false);
    await app.keyboard.press('Shift+ArrowRight');
    await apply(app);
    expect(await selection(app)).toEqual(SEL);
    await expect.poll(() => drawn(app, LEFT)).toBe(true);
    expect(await hidden(app)).toBe(false);
  });

  test('in Compare the other pane keeps its picture\'s outline while this one\'s is transformed', async ({ app }) => {
    await shapeDoc(app);
    await select(app);
    await app.evaluate(async () => { const pp = window.__photopane; await pp.run('compare'); await pp.settle(); });
    // (the copy in the other pane has the same selection)
    await app.evaluate(async r => {
      const pp = window.__photopane, b = pp.app.split!.b;
      if (!b.selection) b.selection = pp.internals.Selection.fromDraw(b.width, b.height, g => g.fillRect(r.x, r.y, r.w, r.h));
      await pp.settle();
    }, SEL);
    await expect.poll(() => drawn(app, LEFT)).toBe(true);
    await expect.poll(() => drawn(app, LEFT, true)).toBe(true);
    for (const cmd of ['Control+t', 'transformSel']) {
      await startTransform(app, cmd);
      // (Transform Selection's box is on the outline itself: moved aside, nothing is left there)
      await app.keyboard.press('Shift+ArrowRight');
      await expect.poll(() => drawn(app, LEFT)).toBe(false);
      // (the outline there is drawn anew several times a second: looked at over a few of its steps)
      for (let i = 0; i < 3; i++) { await app.waitForTimeout(120); expect(await drawn(app, LEFT, true), `the other pane during ${cmd}`).toBe(true); }
      await cancel(app);
      await expect.poll(() => drawn(app, LEFT)).toBe(true);
    }
  });
});

test.describe('Distort of a layer with a style', () => {
  test('its shadow follows the corner dragged, and the canvas the layer is drawn on is not read back', async ({ app }) => {
    await shapeDoc(app);
    // a hard black shadow 20 px to the right
    await app.evaluate(async () => {
      const pp = window.__photopane, l = pp.layers().find(l => l.name === 'Shape')!;
      pp.setLayer(l.id, { effects: { dropShadow: [{ enabled: true, distance: 20, size: 0, angle: 180, opacity: 1, color: { r: 0, g: 0, b: 0 } }] } });
      await pp.settle();
      // (the layer is drawn in tiles, each a pattern; with a video card, a canvas read is brought to the computer's own
      // memory, and the whole of a large layer with it for each step)
      const P = CanvasRenderingContext2D.prototype, { createPattern, getImageData } = P, drawn = new WeakSet<HTMLCanvasElement>();
      const seen = Object.assign(window, { seen: { drawn: 0, read: 0 } }).seen;
      P.createPattern = function (...a) { if (!drawn.has(this.canvas) && this.canvas !== pp.app.viewport.main) { drawn.add(this.canvas); seen.drawn++; } return createPattern.apply(this, a); };
      P.getImageData = function (...a: unknown[]) { if (drawn.has(this.canvas)) seen.read++; return (getImageData as (...a: unknown[]) => ImageData).apply(this, a); };
    });
    await startTransform(app);
    await modeButton(app, 'distort').click();
    const a = await at(app, TR), b = await at(app, [290, 80]);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 5 });
    await settle(app);
    // (just right of the box's new right side, from (290, 80) to (250, 180): the shadow, on the screen's quick preview)
    const p = await at(app, [285, 120]);
    const [colour, live] = await app.evaluate(([x, y]) => {
      const v = window.__photopane.app.viewport, r = v.main.getBoundingClientRect(), s = window.__photopane.screenPixels(), k = s.width / r.width;
      const i = (Math.round((y - r.top) * k) * s.width + Math.round((x - r.left) * k)) * 4;
      return [Array.from(s.data.slice(i, i + 4)), s.live] as [number[], boolean];
    }, [p.x, p.y] as const);
    expectColor(colour, [0, 0, 0, 255], 4, 'the shadow while the corner is dragged');
    expect(live).toBe(true);
    const seen = await app.evaluate(() => (window as unknown as { seen: { drawn: number; read: number } }).seen);
    expect(seen.drawn).toBeGreaterThan(0);
    expect(seen.read).toBe(0);
    await app.mouse.up();
    await apply(app);
    expectColor(await pixel(app, 285, 120), [0, 0, 0, 255], 2, 'the shadow after Enter');
    expectColor(await pixel(app, 262, 120), BLUE, 2, 'the layer after Enter');
  });
});
