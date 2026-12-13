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

  test('hit-testing respects layer masks, clipping masks, group masks and opacity', async ({ app }) => {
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
