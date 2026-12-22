import { test, expect, expectColor } from './helpers';
import type { Page } from '@playwright/test';

const SELECTED = [10, 132, 255, 255];
const HOVERED = [140, 198, 255, 255];
const CLEAR = [0, 0, 0, 0];

const edges = (app: Page) => app.evaluate(() => window.__photopane.layerEdges());
const over = (app: Page, x: number, y: number, dx = 0, dy = 0) =>
  app.evaluate(([x, y, dx, dy]) => window.__photopane.overlayPixel(x, y, dx, dy), [x, y, dx, dy] as const);
const at = (app: Page, x: number, y: number) =>
  app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
const activeName = (app: Page) => app.evaluate(() => window.__photopane.app.doc!.active?.name ?? null);
const layerPos = (app: Page, name: string) =>
  app.evaluate(n => { const l = window.__photopane.layers().find(x => x.name === n)!; return [l.x, l.y]; }, name);
const row = (app: Page, name: string) =>
  app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });

async function moveTo(app: Page, x: number, y: number) {
  const p = await at(app, x, y);
  await app.mouse.move(p.x, p.y);
  await app.evaluate(() => window.__photopane.settle());
  return p;
}

async function twoBoxes(app: Page, background: string | null = null) {
  await app.evaluate(async bg => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200, background: bg });
    pp.app.settings.snap = false;
    const a = await pp.addLayer({ name: 'A', x: 30, y: 30, width: 60, height: 50, fill: '#cc3333' });
    await pp.addLayer({ name: 'B', x: 170, y: 80, width: 70, height: 60, fill: '#33aa55' });
    await pp.setActiveLayer(a.id);
    pp.app.viewport.setZoom(1);
    await pp.setTool('move');
    await pp.settle();
  }, background);
}

test.describe('Move tool: Auto-Select default, hover layer highlight and accurate hit-testing', () => {
  test('Auto-Select is enabled by default, highlights hovered layer edges, and hides the frame while dragging', async ({ app }) => {
    await twoBoxes(app);
    // Auto-Select checkbox is checked by default
    const chk = app.locator('.optionsbar .check input[type="checkbox"]').first();
    await expect(chk).toBeChecked();
    expect(await app.evaluate(() => window.__photopane.tool().options.autoSelect)).toBe(true);
    expect(await activeName(app)).toBe('A');

    // Hover over B: highlights B's boundary in crisp blue after the brief initial pause
    await moveTo(app, 200, 110);
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await over(app, 170, 110, -1, 0), SELECTED, 2, 'hovered B left edge');
    expectColor(await over(app, 240, 110, 0, 0), SELECTED, 2, 'hovered B right edge');

    // Hover over A: once the first boundary has appeared, switching to A is immediate
    await moveTo(app, 60, 55);
    expect(await edges(app)).toEqual([{ x: 30, y: 30, w: 60, h: 50, hover: true }]);

    // Hover over transparent space: frame disappears
    await moveTo(app, 130, 50);
    expect(await edges(app)).toEqual([]);

    // Hover B again, then press and drag: B becomes active, frame disappears immediately and stays hidden during drag
    const p = await moveTo(app, 200, 110);
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);
    await app.mouse.down();
    await app.evaluate(() => window.__photopane.settle());
    expect(await activeName(app)).toBe('B');
    expect(await edges(app)).toEqual([]);
    expectColor(await over(app, 170, 110, -1, 0), CLEAR, 0, 'frame hidden on mousedown');

    await app.mouse.move(p.x - 40, p.y - 20, { steps: 5 });
    await app.evaluate(() => window.__photopane.settle());
    expect(await edges(app)).toEqual([]);
    expectColor(await over(app, 130, 90, -1, 0), CLEAR, 0, 'frame stays hidden during drag');

    await app.mouse.up();
    await app.evaluate(() => window.__photopane.settle());
    expect(await layerPos(app, 'B')).toEqual([130, 60]);
    expect(await layerPos(app, 'A')).toEqual([30, 30]);
    // Still hidden immediately after release so user sees the final composition cleanly
    expect(await edges(app)).toEqual([]);
  });

  test('hit-testing respects layer masks, clipping masks and opacity', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 320, height: 220, background: null });
      pp.app.settings.snap = false;
      // Bottom layer covering the left side
      await pp.addLayer({ name: 'Under', x: 20, y: 20, width: 120, height: 80, fill: '#2244aa' });
      // Masked layer over Under: left half hidden by mask, right half revealed
      const m = await pp.addLayer({ name: 'Masked', x: 20, y: 20, width: 120, height: 80, fill: '#dd3333' });
      await pp.select({ rect: [80, 20, 60, 80] });
      await pp.run('maskFromSel');
      await pp.select(null);
      // Zero-opacity layer covering everything: must be ignored
      const ghost = await pp.addLayer({ name: 'Ghost', x: 0, y: 0, width: 320, height: 220, fill: '#ffffff' });
      await pp.setLayer(ghost.id, { opacity: 0 });
      // Clipped photo larger than its frame on the right side
      await pp.addLayer({ name: 'Frame', x: 180, y: 60, width: 60, height: 60, fill: '#000000' });
      await pp.addLayer({ name: 'Photo', x: 160, y: 40, width: 120, height: 120, fill: '#33aa55', clipped: true });
      await pp.setActiveLayer(m.id);
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });

    // Left half of Masked is hidden by its mask -> hovering picks Under, not Masked
    await moveTo(app, 50, 60);
    await expect.poll(() => edges(app)).toEqual([{ x: 20, y: 20, w: 120, h: 80, hover: true }]);
    await app.mouse.down();
    await app.mouse.up();
    expect(await activeName(app)).toBe('Under');

    // Right half of Masked is revealed -> hovering picks Masked (bounds of revealed pixels: x=80..140)
    await moveTo(app, 110, 60);
    await expect.poll(() => edges(app)).toEqual([{ x: 80, y: 20, w: 60, h: 80, hover: true }]);
    await app.mouse.down();
    await app.mouse.up();
    expect(await activeName(app)).toBe('Masked');

    // Outside Frame where Photo has clipped (invisible) pixels -> must NOT pick Photo
    await moveTo(app, 260, 140);
    await expect.poll(() => edges(app)).toEqual([]);

    // Inside Frame -> picks Photo
    await moveTo(app, 210, 90);
    await expect.poll(() => edges(app)).toEqual([{ x: 160, y: 40, w: 120, h: 120, hover: true }]);
    await app.mouse.down();
    await app.mouse.up();
    expect(await activeName(app)).toBe('Photo');
  });

  /**
   * The layer Auto-Select takes with a click at a point (Back, active before each, covers the picture). The mouse
   * moves off between, so that a click is never taken for a double one.
   */
  async function taken(app: Page, x: number, y: number) {
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setActiveLayer(pp.layers().find(l => l.name === 'Back')!.id); });
    const p = await moveTo(app, x, y);
    await app.mouse.down();
    await app.mouse.up();
    await app.mouse.move(p.x + 3, p.y + 3);
    return activeName(app);
  }

  /**
   * On Back, which covers a picture of 400 × 220: a group G of Left (20…100), Middle (140…220) and Right (260…380), all
   * 60…120 high, and Wide (20…380, 150…200) with Photo (150…210) clipped to it. The group's mask hides 120…300, so
   * Middle and Photo, and the left third of Right, while it shows something on both sides of them.
   */
  async function maskedGroup(app: Page) {
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.newDocument({ width: 400, height: 220, background: null });
      a.settings.snap = false;
      await pp.addLayer({ name: 'Back', x: 0, y: 0, width: 400, height: 220, fill: '#2244aa' });
      const kids = [
        await pp.addLayer({ name: 'Left', x: 20, y: 60, width: 80, height: 60, fill: '#cc3333' }),
        await pp.addLayer({ name: 'Middle', x: 140, y: 60, width: 80, height: 60, fill: '#33aa55' }),
        await pp.addLayer({ name: 'Right', x: 260, y: 60, width: 120, height: 60, fill: '#ddaa33' }),
        await pp.addLayer({ name: 'Wide', x: 20, y: 150, width: 360, height: 50, fill: '#888888' }),
        await pp.addLayer({ name: 'Photo', x: 150, y: 150, width: 60, height: 50, fill: '#ffffff', clipped: true }),
      ];
      a.layersPanel.setSelected(a.doc!, kids.map(k => a.doc!.find(k.id)!));
      await pp.run('groupLayers');
      await pp.select({ rect: [120, 0, 180, 220] });
      await pp.run('maskHideSel');
      await pp.select(null);
      a.doc!.editMask = false;
      a.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });
  }

  test('a layer the mask of its group hides is not taken: what is seen there is, though the mask shows layers on both sides of it', async ({ app }) => {
    await maskedGroup(app);
    expect(await taken(app, 60, 90)).toBe('Left');
    expect(await taken(app, 180, 90), 'where Middle is hidden').toBe('Back');
    expect(await taken(app, 280, 90), 'the hidden part of Right').toBe('Back');
    expect(await taken(app, 340, 90), 'the part of Right that shows').toBe('Right');
    expect(await taken(app, 60, 175)).toBe('Wide');
    expect(await taken(app, 180, 175), 'where Photo is hidden: the box around what shows of Wide').toBe('Wide');

    // hovered, the frame says so too, and a drag there moves Back, not the hidden layer
    await app.evaluate(async () => { const pp = window.__photopane; await pp.setActiveLayer(pp.layers().find(l => l.name === 'Left')!.id); });
    const p = await moveTo(app, 180, 90);
    await expect.poll(() => edges(app)).toEqual([{ x: 0, y: 0, w: 400, h: 220, hover: true }]);
    await app.mouse.down();
    await app.mouse.move(p.x + 30, p.y + 10, { steps: 4 });
    await app.mouse.up();
    expect(await activeName(app)).toBe('Back');
    expect(await layerPos(app, 'Back')).toEqual([30, 10]);
    expect(await layerPos(app, 'Middle')).toEqual([140, 60]);

    // the mask turned off: the layers are seen, and taken
    await app.evaluate(async () => {
      const pp = window.__photopane, g = pp.app.doc!.layers.find(l => l.isGroup)!;
      g.mask!.enabled = false; g.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    });
    expect(await taken(app, 180, 90)).toBe('Middle');
    expect(await taken(app, 180, 175)).toBe('Photo');
  });

  test('a layer hidden by the mask of an outer group is not taken either; the mask changed, it is', async ({ app }) => {
    await maskedGroup(app);
    // (the layers in a group of their own within the masked one)
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app, d = a.doc!;
      const g = d.layers.find(l => l.isGroup)!;
      const kids = ['Left', 'Middle', 'Right'].map(n => d.layers.find(l => l.name === n)!);
      d.setActive(kids[0]);
      a.layersPanel.setSelected(d, kids);
      await pp.run('groupLayers');
      if (d.active!.parent !== g) throw new Error('the inner group is not in the masked one');
      await pp.settle();
    });
    expect(await taken(app, 60, 90)).toBe('Left');
    expect(await taken(app, 180, 90)).toBe('Back');
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, g = d.layers.find(l => l.isGroup && l.mask)!, m = g.mask!;
      m.ctx.fillStyle = '#fff'; m.ctx.fillRect(120 - m.x, 0 - m.y, 180, 130);
      m.markDirty(); g.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    });
    expect(await taken(app, 180, 90), 'the mask painted over there').toBe('Middle');
    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.layers.find(l => l.isGroup && l.mask)!.mask!.ctx.getImageData(180, 90, 1, 1).data[3])).toBe(0);
    expect(await taken(app, 180, 90), 'undone').toBe('Back');
  });

  test('moving over a large masked group reads its mask once, not at every move of the pointer', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1600, height: 1200, background: '#ffffff' });
      pp.app.settings.snap = false;
      await pp.addLayer({ name: 'Photo', x: 0, y: 0, width: 1600, height: 1200, fill: '#33aa55' });
      await pp.run('groupLayers');
      await pp.select({ ellipse: [40, 40, 1520, 1120] });
      await pp.run('maskFromSel');
      await pp.select(null);
      pp.app.doc!.editMask = false;
      await pp.setTool('move');
      await pp.settle();
      // how many pixels are read back from now on
      const proto = CanvasRenderingContext2D.prototype, get = proto.getImageData;
      (window as any).read = 0;
      proto.getImageData = function (this: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, ...o: any[]) {
        (window as any).read += Math.abs(w * h);
        return (get as any).call(this, x, y, w, h, ...o);
      } as typeof get;
    });
    const read = () => app.evaluate(() => (window as any).read as number);
    await moveTo(app, 700, 600);
    await expect.poll(() => edges(app)).toMatchObject([{ hover: true }]);
    const first = await read();
    for (let i = 1; i <= 10; i++) await moveTo(app, 700 + 20 * i, 600 + 10 * i);
    expect(await edges(app)).toMatchObject([{ hover: true }]);
    expect(await read() - first, 'pixels read by ten more moves').toBeLessThan(1000);
  });

  test('the picture scrolled or zoomed under a still pointer: the frame is around the layer a drag then moves', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 3000, background: null });
      pp.app.settings.snap = false;
      for (let i = 0; i < 6; i++) await pp.addLayer({ name: `L${i}`, x: 40, y: 100 + 480 * i, width: 320, height: 300, fill: '#33aa55' });
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });
    const box = (i: number) => [{ x: 40, y: 100 + 480 * i, w: 320, h: 300, hover: true }];
    /** What lies under the pointer now: the layer's number, or -1. */
    let p = { x: 0, y: 0 };
    const under = () => app.evaluate(([x, y]) => {
      const v = window.__photopane.app.viewport, r = v.el.getBoundingClientRect(), q = v.toDoc(x - r.left, y - r.top), i = Math.floor((q.y - 100) / 480);
      return q.x >= 40 && q.x < 360 && i >= 0 && i < 6 && q.y - 100 - 480 * i < 300 ? i : -1;
    }, [p.x, p.y] as const);
    const wheel = async (dy: number) => { await app.mouse.wheel(0, dy); await app.evaluate(() => window.__photopane.settle()); };
    const view = await app.evaluate(() => window.__photopane.toScreen(200, 0).x);
    const mid = await app.evaluate(() => { const r = window.__photopane.app.viewport.el.getBoundingClientRect(); return r.top + r.height / 2; });
    p = { x: view, y: mid };
    await app.mouse.move(p.x, p.y);
    // (brought onto a layer, whichever the picture's middle is)
    for (let i = 0; i < 12 && (await under()) < 0; i++) await wheel(60);
    const a = await under();
    expect(a).toBeGreaterThanOrEqual(0);
    await app.mouse.move(p.x + 1, p.y);
    p.x += 1;
    await expect.poll(() => edges(app)).toEqual(box(a));

    // scrolled onto the gap below it: no frame; and on to the next layer: its frame
    for (let i = 0; i < 12 && (await under()) === a; i++) await wheel(60);
    expect(await under()).toBe(-1);
    await expect.poll(() => edges(app)).toEqual([]);
    for (let i = 0; i < 12 && (await under()) < 0; i++) await wheel(60);
    const b = await under();
    expect(b).toBe(a + 1);
    await expect.poll(() => edges(app)).toEqual(box(b));

    // zoomed out from the keyboard, around the middle of the view: the layer under the pointer then, if any
    for (let i = 0; i < 3; i++) {
      await app.keyboard.press('Control+-');
      await app.evaluate(() => window.__photopane.settle());
      const n = await under();
      await expect.poll(() => edges(app)).toEqual(n < 0 ? [] : box(n));
    }
    for (let i = 0; i < 12 && (await under()) < 0; i++) await wheel(30);
    const c = await under();
    await expect.poll(() => edges(app)).toEqual(box(c));
    await app.mouse.down();
    await app.mouse.move(p.x + 20, p.y, { steps: 4 });
    await app.mouse.up();
    expect(await activeName(app)).toBe(`L${c}`);
  });

  test('scrolled after a drag, before the pointer moves again, the picture shows no frame', async ({ app }) => {
    await twoBoxes(app);
    const p = await moveTo(app, 200, 110);
    await expect.poll(() => edges(app)).toHaveLength(1);
    await app.mouse.down();
    await app.mouse.move(p.x + 10, p.y, { steps: 3 });
    await app.mouse.up();
    await app.mouse.wheel(0, 20);
    await app.waitForTimeout(400);
    expect(await edges(app)).toEqual([]);
  });

  test('undone and redone under a still pointer: the frame is around the layer a drag then moves', async ({ app }) => {
    await twoBoxes(app, '#ffffff');
    const box = (x: number, y: number) => [{ x, y, w: 70, h: 60, hover: true }], back = [{ x: 0, y: 0, w: 300, h: 200, hover: true }];
    // B dragged 100 px to the left; the pointer, moved a little, is over it
    const p = await moveTo(app, 200, 110);
    await app.mouse.down();
    await app.mouse.move(p.x - 100, p.y, { steps: 5 });
    await app.mouse.up();
    await app.mouse.move(p.x - 101, p.y);
    await expect.poll(() => edges(app)).toEqual(box(70, 80));
    // undone, B is back in its place: the background is under the pointer
    await app.keyboard.press('Control+z');
    await expect.poll(() => layerPos(app, 'B')).toEqual([170, 80]);
    await expect.poll(() => edges(app)).toEqual(back);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => layerPos(app, 'B')).toEqual([70, 80]);
    await expect.poll(() => edges(app)).toEqual(box(70, 80));
    await app.keyboard.press('Control+z');
    await expect.poll(() => edges(app)).toEqual(back);
    // and that is what a drag from there moves
    await app.mouse.down();
    await app.mouse.move(p.x - 91, p.y + 5, { steps: 4 });
    await app.mouse.up();
    expect(await activeName(app)).toBe('Background');
    expect(await layerPos(app, 'Background')).toEqual([10, 5]);
    expect(await layerPos(app, 'B')).toEqual([170, 80]);
  });

  test('a step made under a still pointer with History full (its number stays the same): the frame is around the layer now on top', async ({ app }) => {
    await twoBoxes(app, '#ffffff');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      // C, larger than B and under it; then as many steps as History keeps
      const c = await pp.addLayer({ name: 'C', x: 150, y: 60, width: 110, height: 100, fill: '#3355aa' });
      await pp.setActiveLayer(c.id);
      for (let last = -1; pp.history().index !== last;) { last = pp.history().index; pp.app.commit('h.layerProps'); }
      await pp.settle();
    });
    const names = () => app.evaluate(() => window.__photopane.layers().map(l => l.name)), index = () => app.evaluate(() => window.__photopane.history().index);
    expect(await names()).toEqual(['Background', 'A', 'C', 'B']);
    await moveTo(app, 200, 110);
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);
    const full = await index();
    await app.keyboard.press('Control+]');
    await expect.poll(names).toEqual(['Background', 'A', 'B', 'C']);
    expect(await index()).toBe(full);
    await expect.poll(() => edges(app)).toEqual([{ x: 150, y: 60, w: 110, h: 100, hover: true }]);
  });

  test('Auto-Select off disables hover highlight; holding Ctrl temporarily enables it under a stationary pointer', async ({ app }) => {
    await twoBoxes(app);
    await app.locator('.optionsbar .check').first().click();
    expect(await app.evaluate(() => window.__photopane.tool().options.autoSelect)).toBe(false);

    // Hover over B with Auto-Select off: no highlight
    await moveTo(app, 200, 110);
    expect(await edges(app)).toEqual([]);

    // Hold Ctrl without moving the mouse: B highlights at once; release Ctrl: disappears
    await app.keyboard.down('Control');
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);
    await app.keyboard.up('Control');
    await expect.poll(() => edges(app)).toEqual([]);

    // Dragging over B with Auto-Select off moves selected layer A, not B
    const p = await at(app, 200, 110);
    await app.mouse.down();
    await app.mouse.move(p.x + 20, p.y, { steps: 4 });
    await app.mouse.up();
    expect(await activeName(app)).toBe('A');
    expect(await layerPos(app, 'A')).toEqual([50, 30]);
    expect(await layerPos(app, 'B')).toEqual([170, 80]);
  });

  test('coexists with View → Show Layer Edges and hides hover over guides, Space-pan, pointer leave and tool switch', async ({ app }) => {
    await twoBoxes(app);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.app.doc!.guides.v.push(200);
      await pp.run('layerEdges');
      await pp.settle();
    });
    // View → Show Layer Edges ON: A is selected (primary blue), hovering B adds B in lighter blue
    await moveTo(app, 220, 110);
    await expect.poll(() => edges(app)).toEqual([
      { x: 170, y: 80, w: 70, h: 60, hover: true },
      { x: 30, y: 30, w: 60, h: 50, hover: false },
    ]);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await over(app, 170, 110, -1, 0), HOVERED, 2, 'hovered B with layerEdges on');
    expectColor(await over(app, 30, 55, -1, 0), SELECTED, 2, 'selected A with layerEdges on');

    // Hover over the guide at x=200: Move hover disappears (clicking drags the guide, not B)
    await moveTo(app, 200, 110);
    await expect.poll(() => edges(app)).toEqual([{ x: 30, y: 30, w: 60, h: 50, hover: false }]);

    // Turn View → Show Layer Edges off, verify Space-pan, pointer leave and tool switch hide hover
    await app.evaluate(() => window.__photopane.run('layerEdges'));
    await moveTo(app, 220, 110);
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);

    await app.keyboard.down('Space');
    await expect.poll(() => edges(app)).toEqual([]);
    await app.keyboard.up('Space');
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);

    // Leaving canvas (moving onto Layers panel row) clears canvas hover
    await row(app, 'A').hover();
    await expect.poll(() => edges(app)).toEqual([]);

    // Switching tool clears hover
    await moveTo(app, 220, 110);
    await expect.poll(() => edges(app)).toEqual([{ x: 170, y: 80, w: 70, h: 60, hover: true }]);
    await app.evaluate(() => window.__photopane.setTool('marquee'));
    await expect.poll(() => edges(app)).toEqual([]);
  });

  test('hovering one of several selected or linked layers highlights every layer that will move', async ({ app }) => {
    await twoBoxes(app);
    // Multi-select A and B in the Layers panel
    await row(app, 'A').click();
    await row(app, 'B').click({ modifiers: ['ControlOrMeta'] });
    await moveTo(app, 60, 55);
    await expect.poll(() => edges(app)).toEqual([
      { x: 30, y: 30, w: 60, h: 50, hover: true },
      { x: 170, y: 80, w: 70, h: 60, hover: true },
    ]);

    // linked, with only B selected: the one hovered brings the other along
    await app.evaluate(() => window.__photopane.run('linkLayers'));
    await row(app, 'B').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name))).toEqual(['B']);
    const both = [{ x: 30, y: 30, w: 60, h: 50, hover: true }, { x: 170, y: 80, w: 70, h: 60, hover: true }];
    const sorted = async () => (await edges(app)).sort((a, b) => a.x - b.x);
    await moveTo(app, 60, 55);
    await expect.poll(sorted, { message: 'A hovered' }).toEqual(both);
    await moveTo(app, 200, 110);
    await expect.poll(sorted, { message: 'B hovered' }).toEqual(both);
    // the link taken off: each alone
    await app.evaluate(() => window.__photopane.run('linkLayers'));
    await moveTo(app, 60, 55);
    await expect.poll(sorted).toEqual([both[0]]);
  });

  test('hover uses layer bounds (transparent interior and text gaps) and delays only the first boundary', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 340, height: 220, background: null });
      pp.app.settings.snap = false;
      // Hollow frame: only a 10 px border is painted, centre (50..110, 50..110) is transparent
      const hollow = await pp.addLayer({ name: 'Hollow', x: 30, y: 30, width: 100, height: 100 });
      await pp.fillRect(hollow.id, { x: 30, y: 30, w: 100, h: 10 }, '#cc3333');
      await pp.fillRect(hollow.id, { x: 30, y: 120, w: 100, h: 10 }, '#cc3333');
      await pp.fillRect(hollow.id, { x: 30, y: 30, w: 10, h: 100 }, '#cc3333');
      await pp.fillRect(hollow.id, { x: 120, y: 30, w: 10, h: 100 }, '#cc3333');
      await pp.addLayer({ name: 'Right', x: 200, y: 40, width: 80, height: 80, fill: '#33aa55' });
      pp.app.viewport.setZoom(1);
      await pp.setTool('text');
      await pp.settle();
    });
    // Add a text layer with a wide space in the middle
    const tp = await at(app, 160, 175);
    await app.mouse.click(tp.x, tp.y);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('H   I');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);

    const textInfo = await app.evaluate(async () => {
      const pp = window.__photopane;
      const tl = pp.app.doc!.layers.find(l => l.kind === 'text')!;
      const r = pp.layers().find(l => l.name === 'Right')!;
      await pp.setActiveLayer(r.id);
      await pp.setTool('move');
      await pp.settle();
      // Read the text layer's own bounding box via Show Layer Edges logic
      await pp.run('layerEdges');
      await pp.setActiveLayer(tl.id);
      const b = pp.layerEdges()[0];
      await pp.run('layerEdges');
      await pp.setActiveLayer(r.id);
      await pp.settle();
      return { name: tl.name, box: b };
    });

    // Moving straight onto Hollow does NOT flash a boundary immediately (initial delay suppresses noise)
    const pHollow = await at(app, 80, 80); // transparent centre inside Hollow's 30..130 bounds!
    await app.mouse.move(pHollow.x, pHollow.y);
    expect(await edges(app)).toEqual([]);

    // After pausing briefly, Hollow's boundary appears even though (80, 80) has transparent pixels
    await expect.poll(() => edges(app)).toEqual([{ x: 30, y: 30, w: 100, h: 100, hover: true }]);

    // Once shown, moving over Right switches immediately without waiting for the initial delay
    await moveTo(app, 240, 80);
    expect(await edges(app)).toEqual([{ x: 200, y: 40, w: 80, h: 80, hover: true }]);

    // Moving into the empty gap in the middle of the text layer still hits and highlights the text layer
    const tb = textInfo.box;
    await moveTo(app, tb.x + tb.w / 2, tb.y + tb.h / 2);
    expect(await edges(app)).toEqual([{ x: tb.x, y: tb.y, w: tb.w, h: tb.h, hover: true }]);
    await app.mouse.down();
    await app.mouse.up();
    expect(await activeName(app)).toBe(textInfo.name);
  });
});
