import type { Page } from '@playwright/test';
import { test, expect } from './helpers';

/*
 * The Navigator's zoom slider (ui/panels/navigator.ts). A double click on it gives the picture the zoom it gets as it
 * is opened, for the view as it is now, not a number remembered from the opening: a picture larger than the view is
 * fitted into it, a smaller one is shown at 100 %, and the zoom follows the window's size again until it is changed
 * by hand. A single click and a drag set the zoom as before.
 */

const slider = (page: Page) => page.locator('.nav-zoom input[type=range]');

/** The zoom as the app has it and as the window shows it: the slider's thumb, the Navigator's field, the status bar's. */
const state = (page: Page) => page.evaluate(() => {
  const app = window.__photopane.app, d = app.doc;
  return {
    zoom: d ? app.viewport.deviceZoom() : null,
    autoFit: d ? d.autoFit : null,
    slider: +(document.querySelector('.nav-zoom input[type=range]') as HTMLInputElement).value,
    field: (document.querySelector('.nav-pct') as HTMLInputElement).value,
    status: (document.querySelector('.zoom-input') as HTMLInputElement).value,
  };
});
type State = Awaited<ReturnType<typeof state>>;

/** The slider's thumb and the two zoom fields say the zoom the picture has. */
function expectInStep(s: State, what: string) {
  const z = s.zoom!;
  expect(s.slider, `the slider's thumb ${what}`).toBe(Math.round(Math.log2(z) * 100));
  expect(s.field, `the Navigator's zoom field ${what}`).toBe(Math.round(z * 1000) / 10 + '%');
  expect(s.status, `the status bar's zoom ${what}`).toBe(+(z * 100).toFixed(z < 0.1 ? 2 : 1) + '%');
}

/** The zoom a picture of this size gets when it is opened in the window as it is now (opened beside, and closed). */
const openedZoom = (page: Page, width: number, height: number) => page.evaluate(async ([width, height]) => {
  const pp = window.__photopane;
  const back = pp.document().id;
  const fresh = await pp.newDocument({ width, height, name: 'Fresh' });
  const zoom = pp.app.viewport.deviceZoom();
  await pp.closeDocument(fresh.id);
  await pp.activate(back);
  return zoom;
}, [width, height] as const);

/** A point of the slider, `at` of the way along it (0…1). */
async function sliderPoint(page: Page, at: number) {
  const b = (await slider(page).boundingBox())!;
  return { x: b.x + b.width * at, y: b.y + b.height / 2 };
}
const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());
/** The window resized, and the picture's view with it. */
async function resize(page: Page, width: number, height: number) {
  const was = await page.evaluate(() => window.__photopane.app.viewport.w);
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => window.__photopane.app.viewport.w), 'the view takes the window\'s new size').not.toBe(was);
  await settle(page);
}

test.describe('a double click on the Navigator\'s zoom slider', () => {
  test('gives the zoom of a picture just opened in the window as it is now, and the zoom follows the window again', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 2000, name: 'Large' }));
    const opened = await state(app);
    expect(opened.autoFit).toBe(true);
    expect(opened.zoom!).toBeLessThan(1);

    // a smaller window, and the zoom changed by hand: it no longer follows the window
    await resize(app, 1100, 700);
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setDeviceZoom(2); await pp.settle(); });
    expect((await state(app)).autoFit).toBe(false);
    await resize(app, 1000, 640);
    expect((await state(app)).zoom).toBe(2);

    const p = await sliderPoint(app, 0.8);
    await app.mouse.dblclick(p.x, p.y);
    await settle(app);
    const reset = await state(app);
    const fresh = await openedZoom(app, 3000, 2000);
    expect(reset.zoom!, 'the zoom of the same picture opened in this window').toBeCloseTo(fresh, 6);
    expect(reset.zoom!, 'not the zoom it was opened with in the larger window').toBeLessThan(opened.zoom! * 0.8);
    expect(reset.autoFit).toBe(true);
    // (the two presses of the double click moved the thumb towards 0.8 of the slider on the way)
    expectInStep(reset, 'after the double click');

    // the window resized again: the zoom follows it, as after opening, and so do the thumb and the fields
    await resize(app, 1400, 880);
    const followed = await state(app);
    expect(followed.zoom!).toBeGreaterThan(reset.zoom! * 1.2);
    expect(followed.zoom!, 'the zoom of the same picture opened in the larger window').toBeCloseTo(await openedZoom(app, 3000, 2000), 6);
    expect(followed.autoFit).toBe(true);
    await expect.poll(async () => (await state(app)).slider, 'the thumb follows the zoom').toBe(Math.round(Math.log2(followed.zoom!) * 100));
    expectInStep(await state(app), 'after the window was resized');
  });

  test('follows the picture\'s view when the right column is made narrower or wider, too', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 4000, height: 1200, name: 'Wide' }));
    // the column of panels dragged wider by its left edge: the view is narrower now
    const edge = (await app.locator('.panels-splitter').boundingBox())!;
    const viewWidth = () => app.evaluate(() => window.__photopane.app.viewport.w);
    const before = await viewWidth();
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setDeviceZoom(3); await pp.settle(); });
    await app.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
    await app.mouse.down();
    await app.mouse.move(edge.x + edge.width / 2 - 120, edge.y + edge.height / 2, { steps: 6 });
    await app.mouse.up();
    await expect.poll(viewWidth, 'the view is narrower by what the column took').toBeLessThan(before - 60);
    await settle(app);

    const p = await sliderPoint(app, 0.1);
    await app.mouse.dblclick(p.x, p.y);
    await settle(app);
    const reset = await state(app);
    expect(reset.zoom!).toBeCloseTo(await openedZoom(app, 4000, 1200), 6);
    expect(reset.autoFit).toBe(true);
    expectInStep(reset, 'after the double click');
  });

  test('shows a picture smaller than the view at 100 %', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 320, height: 200, name: 'Small' }));
    expect((await state(app)).zoom).toBe(1);
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setDeviceZoom(0.25); await pp.settle(); });
    const p = await sliderPoint(app, 0.9);
    await app.mouse.dblclick(p.x, p.y);
    await settle(app);
    const reset = await state(app);
    expect(reset.zoom).toBe(1);
    expect(reset.autoFit).toBe(true);
    expectInStep(reset, 'after the double click');
    // it is centred in the view, as a picture just opened
    const middle = await app.evaluate(() => { const v = window.__photopane.app.viewport, d = v.doc!; return { x: d.panX + d.width * d.zoom / 2 - v.w / 2, y: d.panY + d.height * d.zoom / 2 - v.h / 2 }; });
    expect(Math.abs(middle.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(middle.y)).toBeLessThanOrEqual(1);
  });

  test('acts on the active pane in Compare', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 3000, height: 2000, name: 'Large' });
      await pp.run('compare');
    });
    await settle(app);
    // the right pane made the active one by a click in it
    const paneB = (await app.locator('.viewport').nth(1).boundingBox())!;
    await app.mouse.click(paneB.x + paneB.width / 2, paneB.y + paneB.height / 2);
    await settle(app);
    expect(await app.evaluate(() => { const a = window.__photopane.app; return a.viewport === a.viewportB; })).toBe(true);
    const fitted = await state(app);
    expect(fitted.autoFit).toBe(true);
    await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setDeviceZoom(2); await pp.settle(); });

    const p = await sliderPoint(app, 0.7);
    await app.mouse.dblclick(p.x, p.y);
    await settle(app);
    const reset = await state(app);
    expect(reset.zoom!, 'the pane\'s picture fitted into the pane').toBeCloseTo(fitted.zoom!, 6);
    expect(reset.autoFit).toBe(true);
    expectInStep(reset, 'after the double click');
    expect(await app.evaluate(() => { const a = window.__photopane.app; return a.viewport === a.viewportB; }), 'the right pane is still the active one').toBe(true);
  });

  test('does nothing without a picture', async ({ app }) => {
    const p = await sliderPoint(app, 0.5);
    await app.mouse.dblclick(p.x, p.y);
    await settle(app);
    expect(await app.evaluate(() => window.__photopane.documents().length)).toBe(0);
    expect((await state(app)).field).toBe('');
  });

  test('is told in the slider\'s tooltip', async ({ app }) => {
    const p = await sliderPoint(app, 0.5);
    await app.mouse.move(p.x, p.y);
    await expect(app.locator('.pp-tip.on')).toHaveText('Double-click to reset the zoom, as when a file is opened');
  });
});

test.describe('a single click and a drag of the zoom slider', () => {
  test('set the zoom the thumb is at, and the zoom no longer follows the window', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 2000, name: 'Large' }));
    const opened = await state(app);

    // one click, far to the right of the thumb
    const p = await sliderPoint(app, 0.85);
    await app.mouse.click(p.x, p.y);
    await settle(app);
    const clicked = await state(app);
    expect(clicked.zoom!).toBeGreaterThan(opened.zoom! * 4);
    expect(clicked.zoom!, 'the zoom the thumb says').toBeCloseTo(Math.pow(2, clicked.slider / 100), 6);
    expect(clicked.autoFit).toBe(false);
    expectInStep(clicked, 'after a click');

    // a second click later, elsewhere on the slider, is a click of its own: no reset
    const q = await sliderPoint(app, 0.6);
    await app.mouse.click(q.x, q.y);
    await settle(app);
    const again = await state(app);
    expect(again.zoom!).toBeLessThan(clicked.zoom!);
    expect(again.zoom!).toBeGreaterThan(opened.zoom! * 2);
    expect(again.autoFit).toBe(false);

    // the thumb dragged to the left
    await app.mouse.move(q.x, q.y);
    await app.mouse.down();
    const r = await sliderPoint(app, 0.3);
    await app.mouse.move(r.x, r.y, { steps: 6 });
    const dragging = await state(app);
    await app.mouse.up();
    await settle(app);
    const dragged = await state(app);
    expect(dragging.zoom!, 'the zoom changes while the thumb is dragged').toBeLessThan(again.zoom! / 2);
    expect(dragged.zoom!).toBeCloseTo(Math.pow(2, dragged.slider / 100), 6);
    expect(dragged.zoom!).toBeCloseTo(dragging.zoom!, 6);
    expect(dragged.autoFit).toBe(false);
    expectInStep(dragged, 'after a drag');

    // the window resized: the zoom set by hand stays
    await resize(app, 1100, 700);
    expect((await state(app)).zoom!).toBeCloseTo(dragged.zoom!, 6);
  });

  test('a click and at once a drag from the same spot keep the zoom dragged to (the release comes as a double click)', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 2000, name: 'Large' }));
    const p = await sliderPoint(app, 0.7);
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    await app.mouse.up();
    await settle(app);
    const clicked = await state(app);
    // the second press, within the double-click time and at the same place, drags the thumb to the left
    await app.evaluate(() => { (window as any).__doubleClicks = 0; document.querySelector('.nav-zoom input[type=range]')!.addEventListener('dblclick', () => { (window as any).__doubleClicks++; }); });
    await app.mouse.down({ clickCount: 2 });
    const q = await sliderPoint(app, 0.4);
    await app.mouse.move(q.x, q.y, { steps: 8 });
    const dragging = await state(app);
    await app.mouse.up({ clickCount: 2 });
    await settle(app);
    expect(await app.evaluate(() => (window as any).__doubleClicks), 'the browser took the release for a double click').toBe(1);
    const dragged = await state(app);
    expect(dragging.zoom!).toBeLessThan(clicked.zoom! / 2);
    expect(dragged.zoom!, 'the zoom the thumb was dragged to').toBeCloseTo(dragging.zoom!, 6);
    expect(dragged.autoFit).toBe(false);
    expectInStep(dragged, 'after the drag');
  });

  // (Chromium leaves a slider pressed with the mouse focused, and the editor takes no keys from a field)
  test('leave the keys to the editor: Ctrl+Z undoes right after them; reached with Tab, the slider keeps its arrow keys', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 3000, height: 2000, name: 'Large' });
      await pp.addLayer({ name: 'One', fill: '#3366cc' });
      await pp.addLayer({ name: 'Two', fill: '#cc3333' });
    });
    const step = () => app.evaluate(() => window.__photopane.history().index);
    const n = await step();
    const p = await sliderPoint(app, 0.85), q = await sliderPoint(app, 0.5);
    await app.mouse.click(p.x, p.y);
    await app.keyboard.press('Control+z');
    await expect.poll(step, 'after a click').toBe(n - 1);
    // (let go away from the slider too)
    await app.mouse.move(p.x, p.y);
    await app.mouse.down();
    await app.mouse.move(q.x, q.y + 60, { steps: 5 });
    await app.mouse.up();
    await settle(app);
    const dragged = await state(app);
    await app.keyboard.press('Control+z');
    await expect.poll(step, 'after a drag').toBe(n - 2);

    await app.locator('.nav-zoom button').first().focus();
    await app.keyboard.press('Tab');
    await expect(slider(app)).toBeFocused();
    for (let i = 0; i < 3; i++) await app.keyboard.press('ArrowRight');
    await settle(app);
    await expect(slider(app)).toBeFocused();
    expect((await state(app)).slider).toBe(dragged.slider + 3);
  });

  test('leave the thumb following the zoom set elsewhere', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 2000, name: 'Large' }));
    const p = await sliderPoint(app, 0.85);
    await app.mouse.click(p.x, p.y);
    await settle(app);
    for (const command of ['zoomOut', 'actual', 'fit']) {
      await app.evaluate(c => window.__photopane.run(c), command);
      expectInStep(await state(app), `after ${command}`);
    }
  });
});

test('a click into the Navigator\'s zoom field leaves its number selected: what is typed replaces it', async ({ app }) => {
  await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 2000, name: 'Large' }));
  const field = app.locator('.nav-pct');
  const b = (await field.boundingBox())!;
  // (a click in the middle of the number, where the caret would go)
  await app.mouse.click(b.x + b.width - 20, b.y + b.height / 2);
  expect(await field.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd, e.value.length]), 'the whole number is selected').toEqual([0, (await field.inputValue()).length, (await field.inputValue()).length]);
  await app.keyboard.type('33');
  await app.keyboard.press('Enter');
  await settle(app);
  const typed = await state(app);
  expect(typed.zoom!).toBeCloseTo(0.33, 6);
  expect(typed.field).toBe('33%');
  expect(typed.autoFit).toBe(false);

  // in the field already, a click puts the caret into the number, to change a part of it
  await app.mouse.click(b.x + b.width - 20, b.y + b.height / 2);
  await app.mouse.click(b.x + b.width - 20, b.y + b.height / 2, { delay: 20 });
  const sel = await field.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd]);
  expect(sel[0], 'a caret, no selection').toBe(sel[1]);
  await app.keyboard.press('Escape');
});

test('the zoom slider is named Zoom for a screen reader; the sentence about the double click is its tooltip only', async ({ app }) => {
  await expect(slider(app)).toHaveAttribute('aria-label', 'Zoom');
  await expect(slider(app)).toHaveAttribute('data-tip', 'Double-click to reset the zoom, as when a file is opened');
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test('two taps on the zoom slider reset the zoom as a double click does, one tap sets it', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 3000, height: 2000, name: 'Large' }));
    const opened = await state(app);
    const p = await sliderPoint(app, 0.85);
    await app.touchscreen.tap(p.x, p.y);
    await settle(app);
    const tapped = await state(app);
    expect(tapped.zoom!).toBeGreaterThan(opened.zoom! * 4);
    expect(tapped.autoFit).toBe(false);
    // (a tap long after the first is a tap of its own)
    await app.waitForTimeout(600);
    const q = await sliderPoint(app, 0.7);
    await app.touchscreen.tap(q.x, q.y);
    await app.touchscreen.tap(q.x, q.y);
    await expect.poll(async () => (await state(app)).autoFit).toBe(true);
    await settle(app);
    const reset = await state(app);
    expect(reset.zoom!).toBeCloseTo(opened.zoom!, 6);
    expectInStep(reset, 'after two taps');
  });

  /**
   * A finger on the slider, as the pointer events the slider gets of it: pressed at `from` of the way along it (or
   * `px` pixels further), let go at `to` after `held` ms.
   */
  const finger = (page: Page, o: { from: number; to?: number; fromPx?: number; toPx?: number; held?: number }) => page.evaluate(async o => {
    const s = document.querySelector('.nav-zoom input[type=range]') as HTMLInputElement, r = s.getBoundingClientRect();
    const at = (k: number, px = 0) => ({ clientX: r.left + r.width * k + px, clientY: r.top + r.height / 2 });
    const send = (type: string, p: { clientX: number; clientY: number }) => s.dispatchEvent(new PointerEvent(type, { ...p, pointerType: 'touch', pointerId: 7, isPrimary: true, bubbles: true }));
    send('pointerdown', at(o.from, o.fromPx));
    await new Promise(res => setTimeout(res, o.held ?? 40));
    send('pointerup', at(o.to ?? o.from, o.toPx ?? o.fromPx));
  }, o);
  const pause = (page: Page, ms: number) => page.waitForTimeout(ms);

  test('the end of a drag is no tap: a drag and a nudge after it, a drag and a tap, two taps apart do not reset the zoom', async ({ app }) => {
    await app.evaluate(async () => { const pp = window.__photopane; await pp.newDocument({ width: 3000, height: 2000, name: 'Large' }); pp.app.viewport.setDeviceZoom(2); await pp.settle(); });
    const kept = async (what: string) => {
      await pause(app, 60);
      await settle(app);
      const s = await state(app);
      expect(s.autoFit, what).toBe(false);
      expect(s.zoom, what).toBe(2);
      // (long enough for the next touches to be told from these)
      await pause(app, 500);
    };
    // the thumb dragged, then at once nudged a little from where it was left
    await finger(app, { from: 0.3, to: 0.6, held: 150 });
    await pause(app, 100);
    await finger(app, { from: 0.6, to: 0.6, toPx: 15, held: 120 });
    await kept('a drag, then a short nudge');
    // the thumb dragged, then a tap where it was left
    await finger(app, { from: 0.3, to: 0.6, held: 150 });
    await pause(app, 100);
    await finger(app, { from: 0.6 });
    await kept('a drag, then a tap where it ended');
    // two quick taps at two places 20 pixels apart: two settings
    await finger(app, { from: 0.5 });
    await pause(app, 80);
    await finger(app, { from: 0.5, fromPx: 20 });
    await kept('two taps 20 pixels apart');
    // a finger held in place for a while is no tap either
    await finger(app, { from: 0.5, held: 450 });
    await finger(app, { from: 0.5 });
    await kept('a long press, then a tap');

    // and the same pointer events as two taps in one place do reset it
    await finger(app, { from: 0.5 });
    await pause(app, 80);
    await finger(app, { from: 0.5, fromPx: 3 });
    await expect.poll(async () => (await state(app)).autoFit, 'two taps in one place').toBe(true);
  });
});

test('a zoom typed in the Navigator and not entered is given to the picture it was typed for, not to the tab clicked next', async ({ app }) => {
  const zooms = () => app.evaluate(() => { const v = window.__photopane.app.viewport as unknown as { dpr: number }; return window.__photopane.app.docs.map(d => +(d.zoom * v.dpr).toFixed(3)); });
  await app.evaluate(async () => { await window.__photopane.newDocument({ width: 300, height: 200, name: 'A' }); await window.__photopane.newDocument({ width: 300, height: 200, name: 'B' }); });
  await app.locator('.nav-pct').click();
  await app.locator('.nav-pct').fill('150');
  await app.locator('.tab').first().click({ position: { x: 12, y: 12 } });
  await app.evaluate(() => window.__photopane.settle());
  expect(await app.evaluate(() => window.__photopane.document().name)).toBe('A');
  expect(await zooms()).toEqual([1, 1.5]);
});
