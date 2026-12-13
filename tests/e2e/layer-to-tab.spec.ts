import { test, expect, dialog, pixel, expectColor, toastText, clickAt } from './helpers';
import type { Page, Locator } from '@playwright/test';

/*
 * Layers dragged onto the tab bar (tools/layerdrag.ts), with the Move tool from the canvas or as rows out of the Layers
 * panel: let go on another document's tab, they are copied into that document at once, in its middle (the tab is ready
 * as soon as it is marked; resting on it still shows its document first); let go on «+» or the empty tab, they make a
 * new document as large as what they show. The rest of the bar's empty part takes nothing. The source stays as it was.
 */

const tab = (page: Page, name: string) => page.locator('.tab', { has: page.locator('.tab-name', { hasText: new RegExp(`^${name}( •)?$`) }) });
/** The tabs' names in their order (without the mark of unsaved changes). */
const tabNames = async (page: Page) => (await page.locator('.tabs-list .tab-name').allTextContents()).map(n => n.replace(/ •$/, ''));
const plus = (page: Page) => page.locator('.tab-add');
const row = (page: Page, n: string) => page.locator('.layers-list .lrow .lrow-name', { hasText: new RegExp(`^${n}$`) });
const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());
const docs = (page: Page) => page.evaluate(() => window.__photopane.documents().map(d => ({ id: d.id, name: d.name, size: [d.width, d.height], active: d.active, dirty: d.dirty, hasFile: d.hasFile, ppi: d.ppi })));
const steps = (page: Page, doc?: number) => page.evaluate(doc => window.__photopane.history(doc).steps, doc);
/** The layers of a document, bottom to top: name (indented in a group), kind, place and size of its own pixels. */
const layers = (page: Page, doc?: number) => page.evaluate(doc => window.__photopane.layers(doc).map(l => ['  '.repeat(l.depth) + l.name, l.kind, l.x, l.y, l.width, l.height]), doc);
const center = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

const RED = [220, 40, 40, 255], BLUE = [40, 60, 200, 255], WHITE = [255, 255, 255, 255];

/**
 * Source (200 × 150, white) with the layer Box (a red 40 × 30 at 20, 20), and Target (120 × 80, blue) after it; Source
 * shown, the Move tool chosen. Returns their ids.
 */
async function twoDocs(page: Page) {
  return page.evaluate(async () => {
    const pp = window.__photopane;
    const a = await pp.newDocument({ width: 200, height: 150, name: 'Source' });
    await pp.addLayer({ name: 'Box', x: 20, y: 20, width: 40, height: 30, fill: 'rgb(220,40,40)' });
    const b = await pp.newDocument({ width: 120, height: 80, name: 'Target', background: 'rgb(40,60,200)' });
    await pp.activate(a.id);
    await pp.setTool('move');
    return { src: a.id, target: b.id };
  });
}
/** The Move tool's press on a document point and a first move away from it: the drag is under way. */
async function grab(page: Page, x: number, y: number) {
  const from = await page.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y - 6, { steps: 3 });
}
/** A drag with the Move tool from a document point to a point of the window, let go there at once. */
async function dragTo(page: Page, from: [number, number], to: { x: number; y: number }) {
  await grab(page, from[0], from[1]);
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await settle(page);
}
/** What Source is before anything is dragged out of it: compared with after. */
const sourceState = async (page: Page, id: number) => ({ layers: await layers(page, id), steps: await steps(page, id), dirty: (await docs(page)).find(d => d.id === id)!.dirty });

test.describe('a layer dragged with the Move tool onto another document\'s tab', () => {
  test('is copied into that document the moment it is let go on the marked tab, without waiting for the tab to open', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    const before = await sourceState(app, src);
    await grab(app, 40, 35);
    const to = center((await tab(app, 'Target').boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    // the tab is marked at once, and its document is not shown yet
    await expect(tab(app, 'Target')).toHaveClass(/drop-target/);
    expect((await docs(app)).find(d => d.active)!.id).toBe(src);
    await app.mouse.up();
    await settle(app);
    // the copy is there, in the middle of Target, as one step; Target is shown
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80], ['Box', 'raster', 40, 25, 40, 30]]);
    expect(await steps(app, target)).toEqual(['h.new', 'cmd.duplicate']);
    expect((await docs(app)).find(d => d.active)!.id).toBe(target);
    expectColor(await pixel(app, 60, 40), RED);
    expectColor(await pixel(app, 41, 26), RED);
    expectColor(await pixel(app, 78, 53), RED);
    expectColor(await pixel(app, 38, 40), BLUE);
    expectColor(await pixel(app, 82, 40), BLUE);
    // the source is as it was: the layer at its place, no step, not changed
    expect(await sourceState(app, src)).toEqual(before);
    // and nothing is left marked
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    await expect(app.locator('html.layer-drop')).toHaveCount(0);
    // undone in Target, the copy is gone
    await app.keyboard.press('Control+z');
    await expect.poll(() => layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80]]);
  });

  test('with Shift lands at the same place as in its own document', async ({ app }) => {
    const { target } = await twoDocs(app);
    await grab(app, 40, 35);
    const to = center((await tab(app, 'Target').boundingBox())!);
    await app.keyboard.down('Shift');
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await app.mouse.up();
    await app.keyboard.up('Shift');
    await settle(app);
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80], ['Box', 'raster', 20, 20, 40, 30]]);
  });

  test('resting on the tab still shows its document, and the layer let go over its canvas lands in the middle', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    const before = await sourceState(app, src);
    await grab(app, 40, 35);
    const to = center((await tab(app, 'Target').boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await app.mouse.move(to.x + 2, to.y);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().id), { timeout: 5000 }).toBe(target);
    // (nothing is copied until it is let go)
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80]]);
    const over = await app.evaluate(() => window.__photopane.toScreen(20, 60));
    await app.mouse.move(over.x, over.y, { steps: 5 });
    await app.mouse.up();
    await settle(app);
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80], ['Box', 'raster', 40, 25, 40, 30]]);
    expect(await steps(app, target)).toEqual(['h.new', 'cmd.duplicate']);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('let go without moving after resting on a tab at the end of a full bar, it goes to that tab, not the one scrolled under the pointer', async ({ app }) => {
    const { src } = await twoDocs(app);
    // enough documents for the tabs to overflow the bar; Source shown
    const ids = await app.evaluate(async src => {
      const pp = window.__photopane, out: number[] = [];
      for (let i = 1; i <= 10; i++) out.push((await pp.newDocument({ width: 60, height: 40, name: `Picture number ${i}`, background: 'rgb(40,60,200)' })).id);
      await pp.activate(src);
      await pp.setTool('move');
      return out;
    }, src);
    // a tab sticking out at the bar's right end by 20 px, a tab after it: the pointer rests 2 px inside the end, on it
    const spot = await app.evaluate(() => {
      const L = document.querySelector('.tabs-list') as HTMLElement, lr = L.getBoundingClientRect();
      const tabs = [...L.querySelectorAll('.tab')] as HTMLElement[];
      const i = tabs.findIndex((t, k) => k > 0 && t.getBoundingClientRect().right > lr.right);
      L.scrollLeft += tabs[i].getBoundingClientRect().right - (lr.right + 20);
      const r = tabs[i].getBoundingClientRect();
      return { x: lr.right - 2, y: r.top + r.height / 2, name: tabs[i].querySelector('.tab-name')!.textContent!, next: tabs[i + 1].querySelector('.tab-name')!.textContent! };
    });
    const nameOf = (name: string) => ids[Number(name.replace(/\D+/g, '')) - 1];
    const b = nameOf(spot.name), c = nameOf(spot.next);
    await grab(app, 40, 35);
    await app.mouse.move(spot.x, spot.y, { steps: 6 });
    await expect(tab(app, spot.name)).toHaveClass(/drop-target/);
    // resting there, its document is shown and its tab scrolled into view: the next one is under the pointer now
    await expect.poll(() => app.evaluate(() => window.__photopane.document().id), { timeout: 5000 }).toBe(b);
    await settle(app);
    expect(await app.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.tab')?.querySelector('.tab-name')?.textContent, [spot.x, spot.y])).toBe(spot.next);
    await expect(tab(app, spot.name)).toHaveClass(/drop-target/);
    await app.mouse.up();
    await settle(app);
    expect((await layers(app, b)).map(l => l[0])).toEqual(['Background', 'Box']);
    expect((await layers(app, c)).map(l => l[0])).toEqual(['Background']);
    expect((await docs(app)).find(d => d.active)!.id).toBe(b);
  });

  test('takes the other selected layers along, in their order', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Dot', x: 100, y: 20, width: 20, height: 30, fill: 'rgb(40,180,40)' }));
    await row(app, 'Box').click();
    await row(app, 'Dot').click({ modifiers: ['ControlOrMeta'] });
    const before = await sourceState(app, src);
    await dragTo(app, [40, 35], center((await tab(app, 'Target').boundingBox())!));
    // together they show 100 × 30 at (20, 20): in the middle of 120 × 80 that is (10, 25)
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80], ['Box', 'raster', 10, 25, 40, 30], ['Dot', 'raster', 90, 25, 20, 30]]);
    expect(await steps(app, target)).toEqual(['h.new', 'cmd.duplicate']);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('let go on its own document\'s tab copies nothing and makes no document', async ({ app }) => {
    const { target } = await twoDocs(app);
    await grab(app, 40, 35);
    const own = center((await tab(app, 'Source').boundingBox())!);
    await app.mouse.move(own.x, own.y, { steps: 6 });
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    await expect(app.locator('.tabs.drop-new')).toHaveCount(0);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80]]);
  });

  test('Esc during the drag puts the layer back and copies nothing', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    const before = await sourceState(app, src);
    await grab(app, 40, 35);
    const to = center((await tab(app, 'Target').boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await expect(tab(app, 'Target')).toHaveClass(/drop-target/);
    await app.keyboard.press('Escape');
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    await app.mouse.up();
    await settle(app);
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80]]);
    expect(await sourceState(app, src)).toEqual(before);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
  });
});

test.describe('a layer dragged with the Move tool onto the tab bar where there is no tab', () => {
  /**
   * Source at 300 ppi in Display P3, with the layer «Logo: v/1»: a red 60 × 40 that starts 20 px left of the picture
   * (at -20, 10), with a transparent 10 × 10 hole in it.
   */
  async function logo(page: Page) {
    const ids = await page.evaluate(async () => {
      const pp = window.__photopane;
      const a = await pp.newDocument({ width: 200, height: 150, name: 'Source', ppi: 300 });
      const px = new Uint8ClampedArray(60 * 40 * 4);
      for (let y = 0; y < 40; y++) for (let x = 0; x < 60; x++) {
        if (x >= 25 && x < 35 && y >= 15 && y < 25) continue;
        px.set([220, 40, 40, 255], (y * 60 + x) * 4);
      }
      await pp.addLayer({ name: 'Logo: v/1', x: -20, y: 10, width: 60, height: 40, pixels: px });
      const b = await pp.newDocument({ width: 120, height: 80, name: 'Target', background: 'rgb(40,60,200)' });
      await pp.activate(a.id);
      await pp.run('colorProfile');
      return { src: a.id, target: b.id };
    });
    const profile = dialog(page, 'Color Profile');
    await profile.getByRole('button', { name: 'Display P3', exact: true }).last().click();
    await page.keyboard.press('Escape');
    await expect(profile).toHaveCount(0);
    await page.evaluate(() => window.__photopane.setTool('move'));
    return ids;
  }
  const profileOf = (page: Page, id?: number) => page.evaluate(id => {
    const d = id === undefined ? window.__photopane.app.doc! : window.__photopane.app.docs.find(x => x.id === id)!;
    return { name: d.colorProfile?.name ?? null, bytes: d.iccProfile?.length ?? 0 };
  }, id);

  test('«+» is marked, and the layer let go on what it says becomes a new document as large as what it shows', async ({ app }) => {
    const { src, target } = await logo(app);
    const before = await sourceState(app, src);
    const srcProfile = await profileOf(app, src);
    expect(srcProfile.name).toMatch(/P3/);
    await grab(app, 10, 30);
    const to = center((await plus(app).boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    // «+» is marked and says what will be made; no tab is
    await expect(app.locator('.tabs')).toHaveClass(/drop-new/);
    await expect(app.locator('.tabs-drop-hint')).toBeVisible();
    await expect(app.locator('.tabs-drop-hint')).toHaveText('New document from the layer');
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    // on along what it says: still marked
    const hint = (await app.locator('.tabs-drop-hint').boundingBox())!;
    await app.mouse.move(hint.x + hint.width - 10, to.y, { steps: 4 });
    await expect(app.locator('.tabs')).toHaveClass(/drop-new/);
    await app.mouse.up();
    await settle(app);
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await expect(app.locator('.tabs-drop-hint')).toBeHidden();

    // a new tab after the others, shown: named after the layer without what a file's name cannot have, not saved
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Logo v 1']);
    const made = (await docs(app))[2];
    expect(made).toMatchObject({ name: 'Logo v 1', size: [60, 40], active: true, dirty: true, hasFile: false, ppi: 300 });
    expect(await profileOf(app)).toEqual(srcProfile);
    expect(await steps(app)).toEqual(['h.new']);
    // the layer alone, as it was, filling the picture exactly; no background under it (the hole is transparent)
    expect(await layers(app)).toEqual([['Logo: v/1', 'raster', 0, 0, 60, 40]]);
    expectColor(await pixel(app, 0, 0), RED);
    expectColor(await pixel(app, 59, 39), RED);
    expectColor(await pixel(app, 24, 20), RED);
    expectColor(await pixel(app, 30, 20), [0, 0, 0, 0]);
    expectColor(await pixel(app, 35, 20), RED);
    // the source and the other document as they were
    expect(await sourceState(app, src)).toEqual(before);
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80]]);
  });

  test('«+» takes it', async ({ app }) => {
    const { src } = await twoDocs(app);
    const before = await sourceState(app, src);
    await grab(app, 40, 35);
    const to = center((await plus(app).boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await expect(app.locator('.tabs')).toHaveClass(/drop-new/);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Box']);
    expect((await docs(app))[2]).toMatchObject({ name: 'Box', size: [40, 30], active: true, dirty: true, ppi: 72 });
    expect(await layers(app)).toEqual([['Box', 'raster', 0, 0, 40, 30]]);
    expectColor(await pixel(app, 20, 15), RED);
    expect(await sourceState(app, src)).toEqual(before);
    // «+» itself still opens the empty tab
    await plus(app).click();
    await expect.poll(() => tabNames(app)).toEqual(['Source', 'Target', 'Box', 'New Tab']);
  });

  test('several selected layers make one document, each at its place in their common box', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Dot', x: 100, y: 60, width: 20, height: 30, fill: 'rgb(40,180,40)' }));
    await row(app, 'Box').click();
    await row(app, 'Dot').click({ modifiers: ['ControlOrMeta'] });
    const before = await sourceState(app, src);
    // «+» says they are several
    await grab(app, 40, 35);
    const to = center((await plus(app).boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await expect(app.locator('.tabs-drop-hint')).toHaveText('New document from the layers');
    await app.mouse.up();
    await settle(app);
    // Box at (20, 20) and Dot at (100, 60) show 100 × 70 together
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Untitled']);
    expect((await docs(app))[2]).toMatchObject({ name: 'Untitled', size: [100, 70], active: true });
    expect(await layers(app)).toEqual([['Box', 'raster', 0, 0, 40, 30], ['Dot', 'raster', 80, 40, 20, 30]]);
    expectColor(await pixel(app, 20, 15), RED);
    expectColor(await pixel(app, 90, 55), [40, 180, 40, 255]);
    expectColor(await pixel(app, 60, 35), [0, 0, 0, 0]);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('a type layer stays type', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.setTool('text'));
    await clickAt(app, 60, 100);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Hi');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    await app.evaluate(() => window.__photopane.setTool('move'));
    const text = await app.evaluate(() => {
      const pp = window.__photopane, l = pp.layers().find(l => l.kind === 'text')!;
      // (the box around the letters)
      const p = pp.pixels({ layer: l.id }), d = p.data;
      let x0 = p.width, y0 = p.height, x1 = -1, y1 = -1;
      for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (d[(y * p.width + x) * 4 + 3]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return { name: l.name, text: l.text, w: x1 - x0 + 1, h: y1 - y0 + 1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
    });
    expect(text.text).toBe('Hi');
    expect(text.w).toBeGreaterThan(10);
    const before = await sourceState(app, src);
    // grab the type layer itself (Auto-Select is on by default)
    await dragTo(app, [text.cx, text.cy], center((await plus(app).boundingBox())!));
    expect(await tabNames(app)).toHaveLength(3);
    const made = (await docs(app))[2];
    expect(made).toMatchObject({ name: text.name, size: [text.w, text.h], active: true });
    const there = await app.evaluate(() => window.__photopane.layers().map(l => ({ kind: l.kind, text: l.text, name: l.name })));
    expect(there).toEqual([{ kind: 'text', text: 'Hi', name: text.name }]);
    // its letters fill the picture: something is drawn at each edge
    const edges = await app.evaluate(() => {
      const p = window.__photopane.pixels(), a = (x: number, y: number) => p.data[(y * p.width + x) * 4 + 3];
      const col = (x: number) => Array.from({ length: p.height }, (_, y) => a(x, y)).some(Boolean), line = (y: number) => Array.from({ length: p.width }, (_, x) => a(x, y)).some(Boolean);
      return [col(0), col(p.width - 1), line(0), line(p.height - 1)];
    });
    expect(edges).toEqual([true, true, true, true]);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('an empty layer makes no document: a short message says so, and the layer stays where it was', async ({ app }) => {
    const { src } = await twoDocs(app);
    // (an empty layer has no pixels to hit under Auto-Select: drag the active empty layer with Auto-Select off)
    await app.evaluate(async () => { const pp = window.__photopane; await pp.addLayer({ name: 'Nothing' }); await pp.setTool('move', { autoSelect: false }); });
    const before = await sourceState(app, src);
    await dragTo(app, [40, 35], center((await plus(app).boundingBox())!));
    expect(await toastText(app)).toEqual(['The layer is empty — no document was made of it']);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    expect(await sourceState(app, src)).toEqual(before);
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
  });

  test('Esc during the drag makes no document and puts the layer back', async ({ app }) => {
    const { src } = await twoDocs(app);
    const before = await sourceState(app, src);
    await grab(app, 40, 35);
    const to = center((await plus(app).boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await expect(app.locator('.tabs')).toHaveClass(/drop-new/);
    await app.keyboard.press('Escape');
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('carried on from «+» back over its own picture, the layer is only moved', async ({ app }) => {
    const { src } = await twoDocs(app);
    await grab(app, 40, 35);
    const bar = center((await plus(app).boundingBox())!);
    await app.mouse.move(bar.x, bar.y, { steps: 6 });
    await expect(app.locator('.tabs')).toHaveClass(/drop-new/);
    const back = await app.evaluate(() => window.__photopane.toScreen(140, 95));
    await app.mouse.move(back.x, back.y, { steps: 6 });
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    // (about a hundred pixels right and down of where it was, give or take what it stuck to on the way)
    const [, box] = await layers(app, src);
    expect(box.slice(0, 2).concat(box.slice(4))).toEqual(['Box', 'raster', 40, 30]);
    expect(Math.abs((box[2] as number) - 120)).toBeLessThanOrEqual(12);
    expect(Math.abs((box[3] as number) - 80)).toBeLessThanOrEqual(12);
    expect(await steps(app, src)).toEqual(['h.new', 'cmd.newLayer', 'h.move']);
  });

  test('pixels of a selection dragged there make a document of that piece', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.select({ rect: [30, 25, 20, 10] }));
    const before = await sourceState(app, src);
    await dragTo(app, [40, 30], center((await plus(app).boundingBox())!));
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Box']);
    expect((await docs(app))[2]).toMatchObject({ name: 'Box', size: [20, 10] });
    expectColor(await pixel(app, 10, 5), RED);
    // the source keeps its layer whole
    expect(await sourceState(app, src)).toEqual(before);
    expect(await app.evaluate(id => window.__photopane.pixel(40, 30, { doc: id, layer: window.__photopane.layers(id)[1].id }), src)).toEqual(RED);
  });
});

test.describe('a layer dragged with the Move tool onto the tab bar: what else', () => {
  test('let go on the empty part of the bar (a move a little too far up), it is only moved: no document, nothing marked', async ({ app }) => {
    const { src } = await twoDocs(app);
    await grab(app, 40, 35);
    // just above the top of the picture's view, on the bar's empty part, well past «+»
    const bar = (await app.locator('.tabs').boundingBox())!;
    const to = { x: bar.x + bar.width / 2, y: bar.y + bar.height - 6 };
    expect(to.x).toBeGreaterThan(((await plus(app).boundingBox())!).x + 60);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    await expect(app.locator('html.layer-drop')).toHaveCount(0);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    // moved: a step of its own in the source, the layer up from where it was
    expect(await steps(app, src)).toEqual(['h.new', 'cmd.newLayer', 'h.move']);
    const [, box] = await layers(app, src);
    expect(box[3] as number).toBeLessThan(20);
  });

  test('let go on the empty tab, the new document takes its place', async ({ app }) => {
    const { src } = await twoDocs(app);
    await plus(app).click();
    await expect.poll(() => tabNames(app)).toEqual(['Source', 'Target', 'New Tab']);
    await app.evaluate(id => window.__photopane.activate(id), src);
    await app.evaluate(() => window.__photopane.setTool('move'));
    await grab(app, 40, 35);
    const to = center((await tab(app, 'New Tab').boundingBox())!);
    await app.mouse.move(to.x, to.y, { steps: 6 });
    // the empty tab is marked, not «+»
    await expect(tab(app, 'New Tab')).toHaveClass(/drop-target/);
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Box']);
    expect((await docs(app))[2]).toMatchObject({ name: 'Box', size: [40, 30], active: true });
  });

  test('the new document is as large as what is seen: a layer style past the pixels, a mask', async ({ app }) => {
    const { src } = await twoDocs(app);
    // a 40 × 30 box with a 6 px green stroke outside it
    await app.evaluate(id => window.__photopane.setLayer(window.__photopane.layers(id)[1].id, { effects: { stroke: [{ enabled: true, size: 6, position: 'outside', color: { r: 0, g: 200, b: 0 } }] } }), src);
    await dragTo(app, [40, 35], center((await plus(app).boundingBox())!));
    const made = (await docs(app))[2];
    expect(made.name).toBe('Box');
    expect(Math.abs(made.size[0] - 52)).toBeLessThanOrEqual(2);
    expect(Math.abs(made.size[1] - 42)).toBeLessThanOrEqual(2);
    // the stroke at the edges, the box in the middle; the style stays the layer's
    expectColor(await pixel(app, Math.round(made.size[0] / 2), 2), [0, 200, 0, 255], 40);
    expectColor(await pixel(app, 2, Math.round(made.size[1] / 2)), [0, 200, 0, 255], 40);
    expectColor(await pixel(app, Math.round(made.size[0] / 2), Math.round(made.size[1] / 2)), RED);
    expect(await app.evaluate(() => window.__photopane.layers()[0].effects.stroke[0].enabled)).toBe(true);

    // a box with its right half masked out: as large as its left half, its pixels all kept
    await app.evaluate(async id => {
      const pp = window.__photopane;
      await pp.activate(id);
      const l = await pp.addLayer({ name: 'Half', x: 100, y: 60, width: 40, height: 20, fill: 'rgb(220,40,40)' });
      await pp.run('maskReveal');
      const d = pp.app.doc!, layer = d.find(l.id)!, m = layer.mask!;
      m.ctx.clearRect(120 - m.x, 0, 40, m.h);
      layer.touch();
      d.invalidate();
      pp.app.commit('h.layerProps');
      await pp.setTool('move');
    }, src);
    await dragTo(app, [110, 70], center((await plus(app).boundingBox())!));
    const half = (await docs(app))[3];
    expect(half).toMatchObject({ name: 'Half', size: [20, 20] });
    expectColor(await pixel(app, 10, 10), RED);
    expect((await layers(app))[0]).toEqual(['Half', 'raster', 0, 0, 40, 20]);
  });

  test('a hidden layer makes a document as large as its pixels, the layer still hidden', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(id => window.__photopane.setLayer(window.__photopane.layers(id)[1].id, { visible: false }), src);
    // (dragged out of the panel)
    await row(app, 'Box').dragTo(plus(app));
    await settle(app);
    expect((await docs(app))[2]).toMatchObject({ name: 'Box', size: [40, 30], active: true });
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.visible))).toEqual([false]);
    expect(await toastText(app)).toEqual([]);
  });
});

test.describe('a row dragged out of the Layers panel onto the tab bar', () => {
  /** A row's name dragged (the browser's drag and drop, as the mouse does it) onto `to`, at a point of it when given. */
  async function dragRow(page: Page, name: string, to: Locator, at?: { x: number; y: number }) {
    await row(page, name).dragTo(to, at ? { targetPosition: at } : {});
    await settle(page);
  }
  /** The empty part of the bar, as a place in `.tabs`. */
  async function barSpot(page: Page) {
    const b = (await page.locator('.tabs').boundingBox())!;
    return { x: b.width - 80, y: b.height / 2 };
  }

  test('onto another document\'s tab: the layer is copied into the middle of that document, which is shown', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    const before = await sourceState(app, src);
    await dragRow(app, 'Box', tab(app, 'Target'));
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80], ['Box', 'raster', 40, 25, 40, 30]]);
    expect(await steps(app, target)).toEqual(['h.new', 'cmd.duplicate']);
    expect((await docs(app)).find(d => d.active)!.id).toBe(target);
    expectColor(await pixel(app, 60, 40), RED);
    expectColor(await pixel(app, 30, 40), BLUE);
    expect(await sourceState(app, src)).toEqual(before);
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    // the panel shows Target's layers, and its rows can be dragged again
    await expect(app.locator('.layers-list .lrow .lrow-name')).toHaveText(['Box', 'Background']);
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.dragging)).toBe(false);
  });

  test('the tab and «+» are marked while the row is over them, and not its own document\'s tab', async ({ app }) => {
    const { src } = await twoDocs(app);
    const before = await sourceState(app, src);
    const from = center((await row(app, 'Box').boundingBox())!);
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(from.x - 30, from.y - 30, { steps: 4 });
    const other = center((await tab(app, 'Target').boundingBox())!);
    await app.mouse.move(other.x, other.y, { steps: 8 });
    await app.mouse.move(other.x + 2, other.y);
    await expect(tab(app, 'Target')).toHaveClass(/drop-target/);
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    const add = center((await plus(app).boundingBox())!);
    await app.mouse.move(add.x, add.y, { steps: 4 });
    await app.mouse.move(add.x + 2, add.y);
    await expect(app.locator('.tabs')).toHaveClass(/drop-new/);
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    const own = center((await tab(app, 'Source').boundingBox())!);
    await app.mouse.move(own.x, own.y, { steps: 4 });
    await app.mouse.move(own.x + 2, own.y);
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    // let go on its own tab: nothing happens
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    expect(await sourceState(app, src)).toEqual(before);
    expect(await app.evaluate(() => window.__photopane.app.layersPanel.dragging)).toBe(false);
  });

  test('onto «+»: a new document of that layer, its style\'s stroke in it; the layer comes with its mask, style and opacity, a clipped one unclipped', async ({ app }) => {
    const { src } = await twoDocs(app);
    const made = await app.evaluate(async () => {
      const pp = window.__photopane;
      const l = await pp.addLayer({ name: 'Fancy', x: 100, y: 60, width: 50, height: 40, fill: 'rgb(40,180,40)', opacity: 0.6, blend: 'multiply', clipped: true, effects: { stroke: [{ enabled: true, size: 4 }] } });
      await pp.run('maskReveal');
      return pp.layer(l.id);
    });
    expect(made.mask).not.toBeNull();
    expect(made.clipped).toBe(true);
    const before = await sourceState(app, src);
    await dragRow(app, 'Fancy', plus(app));
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Fancy']);
    // (the 4 px stroke outside it too)
    expect((await docs(app))[2]).toMatchObject({ name: 'Fancy', size: [58, 48], active: true, dirty: true, hasFile: false });
    expect(await steps(app)).toEqual(['h.new']);
    const there = await app.evaluate(() => window.__photopane.layers());
    expect(there).toHaveLength(1);
    expect(there[0]).toMatchObject({ name: 'Fancy', kind: 'raster', x: 4, y: 4, width: 50, height: 40, opacity: 0.6, blend: 'multiply', clipped: false, effects: made.effects });
    expect(there[0].mask).toMatchObject({ enabled: true });
    // (the mask shows the layer, as it did)
    expect(await app.evaluate(() => window.__photopane.maskValue(29, 24))).toBe(255);
    expect(await sourceState(app, src)).toEqual(before);
    expect((await app.evaluate(id => window.__photopane.layers(id).find(l => l.name === 'Fancy')!, src)).clipped).toBe(true);
  });

  test('onto the empty tab: a group comes with its layers, in a new document in that tab\'s place', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Dot', x: 100, y: 60, width: 20, height: 30, fill: 'rgb(40,180,40)' }));
    await row(app, 'Box').click();
    await row(app, 'Dot').click({ modifiers: ['ControlOrMeta'] });
    await app.keyboard.press('Control+g');
    await expect.poll(() => layers(app, src)).toEqual([['Background', 'raster', 0, 0, 200, 150], ['Group 1', 'group', 0, 0, 1, 1], ['  Box', 'raster', 20, 20, 40, 30], ['  Dot', 'raster', 100, 60, 20, 30]]);
    await plus(app).click();
    await app.evaluate(id => window.__photopane.activate(id), src);
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'New Tab']);
    const before = await sourceState(app, src);
    await dragRow(app, 'Group 1', tab(app, 'New Tab'));
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Group 1']);
    expect((await docs(app))[2]).toMatchObject({ name: 'Group 1', size: [100, 70], active: true });
    expect((await layers(app)).map(l => [l[0], l[1], l[2], l[3]])).toEqual([['Group 1', 'group', 0, 0], ['  Box', 'raster', 0, 0], ['  Dot', 'raster', 80, 40]]);
    expectColor(await pixel(app, 20, 15), RED);
    expectColor(await pixel(app, 90, 55), [40, 180, 40, 255]);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('a selected row takes the other selected ones along, a row that is not selected goes alone', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Dot', x: 100, y: 20, width: 20, height: 30, fill: 'rgb(40,180,40)' });
      await pp.addLayer({ name: 'Bar', x: 0, y: 100, width: 200, height: 10, fill: 'rgb(20,20,20)' });
    });
    await row(app, 'Box').click();
    await row(app, 'Dot').click({ modifiers: ['ControlOrMeta'] });
    const before = await sourceState(app, src);
    // Bar is not one of the selected: it alone
    await dragRow(app, 'Bar', plus(app));
    expect((await docs(app))[2]).toMatchObject({ name: 'Bar', size: [200, 10] });
    await app.evaluate(id => window.__photopane.activate(id), src);
    // Box, one of the two selected: both, into Target as one step
    await dragRow(app, 'Box', tab(app, 'Target'));
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80], ['Box', 'raster', 10, 25, 40, 30], ['Dot', 'raster', 90, 25, 20, 30]]);
    expect(await steps(app, target)).toEqual(['h.new', 'cmd.duplicate']);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('onto the empty part of the bar: nothing, nothing marked', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    const before = await sourceState(app, src);
    const from = center((await row(app, 'Box').boundingBox())!);
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(from.x - 30, from.y - 30, { steps: 4 });
    const spot = await barSpot(app), bar = (await app.locator('.tabs').boundingBox())!;
    await app.mouse.move(bar.x + spot.x, bar.y + spot.y, { steps: 8 });
    await app.mouse.move(bar.x + spot.x + 2, bar.y + spot.y);
    await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
    await expect(app.locator('.tab.drop-target')).toHaveCount(0);
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    expect(await sourceState(app, src)).toEqual(before);
    expect(await layers(app, target)).toEqual([['Background', 'raster', 0, 0, 120, 80]]);
  });

  test('a group says «+» makes a document of the layers', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.keyboard.press('Control+g');
    await expect.poll(async () => (await layers(app, src)).map(l => l[0])).toEqual(['Background', 'Group 1', '  Box']);
    const from = center((await row(app, 'Group 1').boundingBox())!);
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(from.x - 30, from.y - 30, { steps: 4 });
    const add = center((await plus(app).boundingBox())!);
    await app.mouse.move(add.x, add.y, { steps: 8 });
    await app.mouse.move(add.x + 2, add.y);
    await expect(app.locator('.tabs-drop-hint')).toHaveText('New document from the layers');
    await app.mouse.up();
    await settle(app);
    expect(await tabNames(app)).toEqual(['Source', 'Target', 'Group 1']);
  });

  test('an empty layer makes no document', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Nothing' }));
    const before = await sourceState(app, src);
    await dragRow(app, 'Nothing', plus(app));
    expect(await toastText(app)).toEqual(['The layer is empty — no document was made of it']);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
    expect(await sourceState(app, src)).toEqual(before);
  });

  test('a row dragged within the panel still only changes the order of the layers', async ({ app }) => {
    const { src } = await twoDocs(app);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Dot', x: 100, y: 20, width: 20, height: 30, fill: 'rgb(40,180,40)' }));
    const boxRow = app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: /^Box$/ }) });
    const box = (await boxRow.boundingBox())!;
    await row(app, 'Dot').dragTo(boxRow, { targetPosition: { x: box.width / 2, y: box.height * 0.8 } });
    await settle(app);
    expect((await layers(app, src)).map(l => l[0])).toEqual(['Background', 'Dot', 'Box']);
    expect(await tabNames(app)).toEqual(['Source', 'Target']);
  });
});

test.describe('layers copied into another document: what they look like there', () => {
  const GREEN = [40, 180, 40, 255], YELLOW = [250, 200, 0, 255];
  /**
   * twoDocs, and in Target a green 30 × 30 Frame at (10, 10) with a yellow layer clipped to it above, Frame the active
   * layer there; Source shown.
   */
  async function clippedTarget(page: Page) {
    const ids = await twoDocs(page);
    await page.evaluate(async ({ src, target }) => {
      const pp = window.__photopane;
      await pp.activate(target);
      const frame = await pp.addLayer({ name: 'Frame', x: 10, y: 10, width: 30, height: 30, fill: 'rgb(40,180,40)' });
      await pp.addLayer({ name: 'Paint', fill: 'rgb(250,200,0)', clipped: true });
      await pp.setActiveLayer(frame.id);
      await pp.activate(src);
      await pp.setTool('move');
    }, ids);
    return ids;
  }
  const expectClippingKept = async (page: Page, target: number) => {
    expect((await layers(page, target)).map(l => l[0])).toEqual(['Background', 'Frame', 'Paint', 'Box']);
    expect(await page.evaluate(id => window.__photopane.layers(id).map(l => l.clipped), target)).toEqual([false, false, true, false]);
    // the yellow still within the frame, the copy over the middle, blue around
    expectColor(await pixel(page, 20, 20), YELLOW);
    expectColor(await pixel(page, 60, 40), RED);
    expectColor(await pixel(page, 100, 10), BLUE);
  };

  test('a row let go on the tab goes above the layers clipped to the active layer there, which stay clipped to it', async ({ app }) => {
    const { target } = await clippedTarget(app);
    await row(app, 'Box').dragTo(tab(app, 'Target'));
    await settle(app);
    await expectClippingKept(app, target);
  });

  test('a layer dragged with the Move tool does the same', async ({ app }) => {
    const { target } = await clippedTarget(app);
    await dragTo(app, [40, 35], center((await tab(app, 'Target').boundingBox())!));
    await expectClippingKept(app, target);
  });

  test('a masked layer lands with what its mask shows in the middle, not off the canvas', async ({ app }) => {
    const { target } = await twoDocs(app);
    // an 800 × 40 green layer whose mask shows only its leftmost 40 pixels
    await app.evaluate(async () => {
      const pp = window.__photopane;
      const l = await pp.addLayer({ name: 'Wide', x: 0, y: 100, width: 800, height: 40, fill: 'rgb(40,180,40)' });
      await pp.run('maskHide');
      const d = pp.app.doc!, m = d.find(l.id)!.mask!;
      m.ctx.fillStyle = '#fff';
      m.ctx.fillRect(-m.x, 100 - m.y, 40, 40);
      d.find(l.id)!.touch();
      d.invalidate();
      pp.app.commit('h.layerProps');
    });
    await row(app, 'Wide').dragTo(tab(app, 'Target'));
    await settle(app);
    // the strip seen, 40 × 40, in the middle of 120 × 80: at (40, 20)
    expect((await layers(app, target))[1]).toEqual(['Wide', 'raster', 40, 20, 800, 40]);
    expectColor(await pixel(app, 60, 40), GREEN);
    expectColor(await pixel(app, 41, 21), GREEN);
    expectColor(await pixel(app, 82, 40), BLUE);
  });

  test('a masked group lands with what its mask shows in the middle, a layer it hides all of not counted', async ({ app }) => {
    // a wide picture with a red square at the left and a green one at the right, grouped; the group's mask reveals the
    // red square and an empty strip right of the green one, which it hides all of
    const target = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1000, height: 200, name: 'Source' });
      await pp.addLayer({ name: 'Left', x: 20, y: 80, width: 40, height: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'Right', x: 900, y: 80, width: 40, height: 40, fill: 'rgb(40,180,40)' });
      const b = await pp.newDocument({ width: 100, height: 100, name: 'Target', background: 'rgb(40,60,200)' });
      return b.id;
    });
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.activate(pp.documents()[0].id);
      await pp.setTool('move');
    });
    await row(app, 'Left').click();
    await row(app, 'Right').click({ modifiers: ['ControlOrMeta'] });
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.run('groupLayers');
      await pp.run('maskHide');
      const d = pp.app.doc!, m = d.active!.mask!;
      m.ctx.fillStyle = '#fff';
      m.ctx.fillRect(10 - m.x, 70 - m.y, 60, 60);
      m.ctx.fillRect(965 - m.x, 70 - m.y, 25, 60);
      d.active!.touch();
      d.invalidate();
      pp.app.commit('h.layerProps');
    });
    expect((await layers(app)).map(l => l[0])).toEqual(['Background', 'Group 1', '  Left', '  Right']);
    expectColor(await pixel(app, 40, 100), RED);
    expectColor(await pixel(app, 920, 100), WHITE);
    await row(app, 'Group 1').dragTo(tab(app, 'Target'));
    await settle(app);
    // the red square, all that shows, in the middle of 100 × 100: at (30, 30)
    expect((await layers(app, target)).slice(2)).toEqual([['  Left', 'raster', 30, 30, 40, 40], ['  Right', 'raster', 910, 30, 40, 40]]);
    expectColor(await pixel(app, 50, 50), RED);
    expectColor(await pixel(app, 31, 31), RED);
    expectColor(await pixel(app, 20, 50), BLUE);
    expectColor(await pixel(app, 80, 50), BLUE);
  });

  test('a masked layer whose style draws all it shows (its fill at 0 %) lands with what its mask shows in the middle', async ({ app }) => {
    const { target } = await twoDocs(app);
    // a 400 × 40 layer whose mask shows only its rightmost 30 pixels, its fill transparent, a 5 px black stroke outside
    await app.evaluate(async () => {
      const pp = window.__photopane;
      const l = await pp.addLayer({ name: 'Wide', x: 0, y: 100, width: 400, height: 40, fill: 'rgb(40,180,40)' });
      await pp.run('maskHide');
      const d = pp.app.doc!, m = d.find(l.id)!.mask!;
      m.ctx.fillStyle = '#fff';
      m.ctx.fillRect(370 - m.x, 100 - m.y, 30, 40);
      d.find(l.id)!.touch();
      d.invalidate();
      pp.app.commit('h.layerProps');
      await pp.setLayer(l.id, { fillOpacity: 0, effects: { stroke: [{ enabled: true, size: 5, position: 'outside', color: { r: 0, g: 0, b: 0 } }] } });
    });
    await row(app, 'Wide').dragTo(tab(app, 'Target'));
    await settle(app);
    // the strip seen, 30 × 40, in the middle of 120 × 80: at (45, 20), its stroke around it
    expect((await layers(app, target))[1]).toEqual(['Wide', 'raster', -325, 20, 400, 40]);
    expectColor(await pixel(app, 42, 40), [0, 0, 0, 255], 40);
    expectColor(await pixel(app, 77, 40), [0, 0, 0, 255], 40);
    expectColor(await pixel(app, 60, 40), BLUE);
    expectColor(await pixel(app, 20, 40), BLUE);
  });

  test('a layer whose style alone shows (its fill at 0 %), its shadow cast far to a side, lands with that shadow on the canvas', async ({ app }) => {
    const { target } = await twoDocs(app);
    // a 20 × 20 square at (20, 100) with a transparent fill and a hard black shadow 80 px to its right: what shows is
    // the shadow alone, at (100, 100)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      const l = await pp.addLayer({ name: 'Ghost', x: 20, y: 100, width: 20, height: 20, fill: 'rgb(40,180,40)' });
      await pp.setLayer(l.id, { fillOpacity: 0, effects: { dropShadow: [{ enabled: true, angle: 180, distance: 80, size: 0, spread: 0, opacity: 1, blend: 'normal', color: { r: 0, g: 0, b: 0 } }] } });
    });
    expectColor(await pixel(app, 110, 110), [0, 0, 0, 255], 2, 'the shadow in the source');
    expectColor(await pixel(app, 30, 110), WHITE, 2, 'the transparent square in the source');
    await row(app, 'Ghost').dragTo(tab(app, 'Target'));
    await settle(app);
    // the square and its shadow, 100 × 20 together, in the middle of 120 × 80: the square at (10, 30), on the canvas
    // (what lies past its edge casts no shadow), the shadow at (90, 30)
    expect((await layers(app, target))[1]).toEqual(['Ghost', 'raster', 10, 30, 20, 20]);
    expectColor(await pixel(app, 100, 40), [0, 0, 0, 255], 2, 'the shadow');
    expectColor(await pixel(app, 91, 31), [0, 0, 0, 255], 2, 'the shadow\'s corner');
    expectColor(await pixel(app, 20, 40), BLUE, 2, 'the transparent square');
    expectColor(await pixel(app, 85, 40), BLUE, 2, 'left of the shadow');
    expectColor(await pixel(app, 115, 40), BLUE, 2, 'right of the shadow');
  });

  test('layers taken with a layer of a clipped group, but not the group, look as they did: clipped to what the group was clipped to', async ({ app }) => {
    const RED_ = [220, 40, 40, 255], NONE = [0, 0, 0, 0];
    // a blue square at the left; a group clipped to it holding a green square at the right; a red layer over the
    // whole picture clipped to the blue square above the group: red shows within the blue square only
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 150, name: 'Source', background: null });
      await pp.addLayer({ name: 'Blue', x: 20, y: 90, width: 40, height: 40, fill: 'rgb(40,60,200)' });
      const green = await pp.addLayer({ name: 'Green', x: 140, y: 90, width: 40, height: 40, fill: 'rgb(40,180,40)' });
      await pp.addLayer({ name: 'Red', fill: 'rgb(220,40,40)', clipped: true });
      await pp.setActiveLayer(green.id);
      await pp.run('groupLayers');
      await pp.setLayer(undefined, { clipped: true });
    });
    expect((await layers(app)).map(l => l[0])).toEqual(['Layer 1', 'Blue', 'Group 1', '  Green', 'Red']);
    expectColor(await pixel(app, 40, 110), RED_);
    expectColor(await pixel(app, 160, 110), NONE);
    // Blue, Green and Red selected (not the group), Red's row dragged onto «+»
    await row(app, 'Blue').click();
    await row(app, 'Green').click({ modifiers: ['ControlOrMeta'] });
    await row(app, 'Red').click({ modifiers: ['ControlOrMeta'] });
    await row(app, 'Red').dragTo(plus(app));
    await settle(app);
    // the new document is what was seen: the red square where the blue one was, nothing of the green one
    const made = (await docs(app))[1];
    expect(made).toMatchObject({ name: 'Untitled', size: [40, 40], active: true });
    expect(await app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.clipped]))).toEqual([['Blue', false], ['Green', true], ['Red', true]]);
    expectColor(await pixel(app, 2, 2), RED_);
    expectColor(await pixel(app, 20, 20), RED_);
    expectColor(await pixel(app, 37, 37), RED_);
  });

  test('a layer from a document in another colour profile keeps its colour: its pixels are converted', async ({ app }) => {
    const { src, target } = await twoDocs(app);
    await app.evaluate(id => {
      const pp = window.__photopane, d = pp.app.docs.find(x => x.id === id)!;
      d.setIccProfile(pp.internals.colorspace.makeIcc('adobe'));
      pp.app.commit('cmd.colorProfile');
    }, src);
    // the red's numbers in sRGB, the profile of Target
    const want = await app.evaluate(id => {
      const pp = window.__photopane, d = pp.app.docs.find(x => x.id === id)!;
      const px = new Uint8ClampedArray([220, 40, 40, 255]);
      pp.internals.colorspace.convertPixels(px, d.colorProfile, null);
      return [...px];
    }, src);
    // (another colour than the numbers read in sRGB)
    expect(Math.max(...want.slice(0, 3).map((v, i) => Math.abs(v - RED[i])))).toBeGreaterThan(10);
    await row(app, 'Box').dragTo(tab(app, 'Target'));
    await settle(app);
    expect((await layers(app, target))[1]).toEqual(['Box', 'raster', 40, 25, 40, 30]);
    expectColor(await pixel(app, 60, 40), want, 2);
    // (the source's layer keeps its own numbers)
    expectColor(await app.evaluate(id => window.__photopane.pixel(40, 35, { doc: id }), src), RED);
  });

  test('a group dropped on «+» keeps all of its style and its layers\' style around it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 256, height: 256, name: 'Source', background: null });
      const sq = await pp.addLayer({ name: 'Square', x: 108, y: 108, width: 40, height: 40, fill: 'rgb(220,40,40)' });
      await pp.setLayer(sq.id, { effects: { stroke: [{ enabled: true, size: 40, position: 'outside', color: { r: 40, g: 180, b: 40 } }] } });
      await pp.setTool('move');
    });
    await app.keyboard.press('Control+g');
    await expect.poll(async () => (await layers(app)).map(l => l[0])).toEqual(['Layer 1', 'Group 1', '  Square']);
    await app.evaluate(() => {
      const pp = window.__photopane, g = pp.layers().find(l => l.name === 'Group 1')!;
      return pp.setLayer(g.id, { effects: { stroke: [{ enabled: true, size: 40, position: 'outside', color: { r: 40, g: 60, b: 200 } }] } });
    });
    await row(app, 'Group 1').dragTo(plus(app));
    await settle(app);
    const made = (await docs(app))[1];
    expect(made.name).toBe('Group 1');
    // the square, its 40 px green stroke, the group's 40 px blue stroke around that: 200 × 200 (rounded corners aside)
    expect(Math.abs(made.size[0] - 200)).toBeLessThanOrEqual(4);
    expect(Math.abs(made.size[1] - 200)).toBeLessThanOrEqual(4);
    const mid = Math.round(made.size[0] / 2);
    expectColor(await pixel(app, mid, 3), BLUE, 40);
    expectColor(await pixel(app, mid, made.size[1] - 4), BLUE, 40);
    expectColor(await pixel(app, 3, mid), BLUE, 40);
    expectColor(await pixel(app, mid, 60), GREEN, 40);
    expectColor(await pixel(app, mid, mid), RED);
  });
});

test('a tab dragged along the bar is not taken for a layer: the tabs only change places', async ({ app }) => {
  await twoDocs(app);
  const first = (await tab(app, 'Source').locator('.tab-name').boundingBox())!, last = (await tab(app, 'Target').boundingBox())!;
  const y = first.y + first.height / 2;
  await app.mouse.move(first.x + first.width / 2, y);
  await app.mouse.down();
  await app.mouse.move(last.x + last.width - 4, y, { steps: 12 });
  await expect(app.locator('.tabs')).not.toHaveClass(/drop-new/);
  await expect(app.locator('.tab.drop-target')).toHaveCount(0);
  await app.mouse.up();
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Target', 'Source •']);
  expectColor(await pixel(app, 5, 5), WHITE);
});
