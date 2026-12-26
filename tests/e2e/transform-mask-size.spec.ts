import { test, expect, expectColor, clickAt, drag, pixel } from './helpers';
import type { Page } from '@playwright/test';

// A layer's mask is as large as the picture, and all of one value around what it holds. Under a perspective its corners
// can land many pictures away: taken along whole, a plain white mask grew to hundreds of megapixels, or Enter refused
// an ordinary box as too large. A selection larger than the pixels lifted with it grew the same way.

type Box = [x: number, y: number, w: number, h: number];
const BLUE = [33, 128, 214, 255], EMPTY = [0, 0, 0, 0];

/**
 * A picture with one solid layer and a mask on it (inverted if asked, then with a hole made in it, or a mark on a mask
 * that hides; or a gradient from white at the left to black at the right), Free Transform open. `moved`: the layer is first moved 10 px to the right, its mask with it.
 */
async function open(app: Page, o: { doc: [number, number]; layer: Box; mask?: 'maskReveal' | 'maskHide'; invert?: boolean; gradient?: boolean; hole?: Box; moved?: boolean; selectAll?: boolean; zoom: number; mode?: 'perspective' | 'distort'; group?: boolean; shadow?: number }) {
  const id = await app.evaluate(async o => {
    const pp = window.__photopane;
    await pp.newDocument({ width: o.doc[0], height: o.doc[1], background: null });
    const [x, y, width, height] = o.layer;
    const photo = await pp.addLayer({ name: 'Photo', x, y, width, height, fill: '#2180d6' });
    if (o.shadow) await pp.setLayer(photo.id, { effects: { dropShadow: [{ enabled: true, color: { r: 0, g: 0, b: 0 }, angle: 90, distance: o.shadow, size: 0, spread: 0, opacity: 1 }] } });
    if (o.group) await pp.run('groupLayers');
    const l = pp.app.doc!.active!;
    if (o.mask) {
      await pp.run(o.mask);
      if (o.invert) await pp.run('invertNow');
      if (o.gradient) {
        const g = l.mask!.ctx, across = g.createLinearGradient(0, 0, o.doc[0], 0);
        across.addColorStop(0, 'rgba(255,255,255,1)'); across.addColorStop(1, 'rgba(255,255,255,0)');
        g.globalCompositeOperation = 'copy'; g.fillStyle = across; g.fillRect(0, 0, o.doc[0], o.doc[1]); g.globalCompositeOperation = 'source-over';
        l.mask!.markDirty(); l.touch();
      }
      if (o.hole) {
        const m = l.mask!, [x, y, w, h] = o.hole;
        if ((o.mask === 'maskReveal') !== !!o.invert) m.ctx.clearRect(x - m.x, y - m.y, w, h);
        else { m.ctx.fillStyle = '#fff'; m.ctx.fillRect(x - m.x, y - m.y, w, h); }
        m.markDirty(); l.touch();
      }
    }
    pp.app.doc!.editMask = false;
    pp.app.commit('h.layerProps');
    await pp.setTool('move');
    await pp.run('snap');
    if (o.selectAll) await pp.select({ rect: [0, 0, o.doc[0], o.doc[1]] });
    pp.app.viewport.setZoom(o.zoom);
    await pp.settle();
    return l.id;
  }, o);
  if (o.moved) await app.keyboard.press('Shift+ArrowRight');
  await app.keyboard.press('Control+t');
  if (o.mode) await app.locator(`.optionsbar button[data-mode="${o.mode}"]`).click();
  return id;
}

/** Enter: applied, in one step, with nothing refused. */
async function apply(app: Page) {
  const step = await app.evaluate(() => window.__photopane.history().index);
  await app.keyboard.press('Enter');
  await app.evaluate(() => window.__photopane.settle());
  expect(await app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text))).toEqual([]);
  expect(await app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  expect(await app.evaluate(() => window.__photopane.history().index)).toBe(step + 1);
}

/** Where a point of the box [440, 440, 320, 320] lands once its top side is narrowed to 0.6 about its middle. */
const land = (x: number, y: number) => { const s = (y - 440) / 320, k = 1 - 0.4 * s; return [600 + (x - 600) * 0.6 / k, 440 + 320 * (s * 0.6) / k]; };
const quad = (app: Page) => app.evaluate(() => window.__photopane.transform()!.quad);
const surface = (app: Page, layer: number) => app.evaluate(layer => { const m = window.__photopane.layer(layer).mask!; return [m.x, m.y, m.width, m.height]; }, layer);
const value = (app: Page, layer: number, x: number, y: number) => app.evaluate(([layer, x, y]) => window.__photopane.maskValue(x, y, { layer }), [layer, x, y] as const);

for (const mask of ['maskReveal', 'maskHide'] as const) {
  const shown = mask === 'maskReveal' ? 255 : 0;

  test(`Perspective of a layer much smaller than the picture leaves its plain ${shown ? 'white' : 'black'} mask as large as it was`, async ({ app }) => {
    const id = await open(app, { doc: [3000, 2000], layer: [1100, 700, 800, 600], mask, zoom: 0.25, mode: 'perspective' });
    // a corner moved by a fifth of the width
    await drag(app, [1100, 700], [1260, 700]);
    expect(await quad(app)).toEqual([[1260, 700], [1740, 700], [1900, 1300], [1100, 1300]]);
    await apply(app);
    expect(await surface(app, id)).toEqual([0, 0, 3000, 2000]);
    for (const [x, y] of [[1500, 1000], [20, 20], [2980, 1980], [-4000, 3000]]) expect(await value(app, id, x, y)).toBe(shown);
    // the layer is in the frame, and shown as far as the mask shows it
    expectColor(await pixel(app, 1500, 720), shown ? BLUE : EMPTY);
    expectColor(await pixel(app, 1110, 1290), shown ? BLUE : EMPTY);
    expectColor(await pixel(app, 1200, 720), EMPTY);
    expectColor(await pixel(app, 1500, 720, id), BLUE);
  });

  test(`a stronger perspective is not refused as too large because of a plain ${shown ? 'white' : 'black'} mask`, async ({ app }) => {
    const id = await open(app, { doc: [1200, 1200], layer: [440, 440, 320, 320], mask, zoom: 1, mode: 'perspective' });
    // (to the pixel: one further, and the mask's corners land beyond the line where the perspective turns over)
    await drag(app, [440, 440], [505, 440]);
    expect(await quad(app)).toEqual([[505, 440], [695, 440], [760, 760], [440, 760]]);
    await apply(app);
    expect(await surface(app, id)).toEqual([0, 0, 1200, 1200]);
    expectColor(await pixel(app, 600, 460), shown ? BLUE : EMPTY);
    expectColor(await pixel(app, 460, 460), EMPTY);
  });

  test(`Distort, a crossed frame and a large scale leave a plain ${shown ? 'white' : 'black'} mask as large as it was`, async ({ app }) => {
    const o = { doc: [1200, 1200] as [number, number], layer: [440, 440, 320, 320] as Box, mask, zoom: 0.5 };
    // one corner moved, then the top left corner taken past the top right one
    for (const [to, inside] of [[[500, 470], [700, 600]], [[840, 440], [700, 700]]] as [[number, number], [number, number]][]) {
      const id = await open(app, { ...o, mode: 'distort' });
      await drag(app, [440, 440], to);
      expect((await quad(app))[0]).toEqual(to);
      await apply(app);
      expect(await surface(app, id)).toEqual([0, 0, 1200, 1200]);
      expectColor(await pixel(app, ...inside), shown ? BLUE : EMPTY);
      expectColor(await pixel(app, ...inside, id), BLUE);
    }
    // a small layer scaled until it fills the picture (the mask, scaled as many times, was larger than a canvas holds)
    const id = await open(app, { ...o, layer: [100, 100, 60, 60] });
    await drag(app, [160, 160], [1100, 1100]);
    expect((await quad(app))[2]).toEqual([1100, 1100]);
    await apply(app);
    expect(await surface(app, id)).toEqual([0, 0, 1200, 1200]);
    expectColor(await pixel(app, 1000, 1000), shown ? BLUE : EMPTY);
    expectColor(await pixel(app, 1150, 1150, id), EMPTY);
  });

  test(`a mask holding a ${shown ? 'hole' : 'mark'} within the frame grows no further than the picture, and takes it along`, async ({ app }) => {
    const id = await open(app, { doc: [1200, 1200], layer: [440, 440, 320, 320], mask, hole: [560, 560, 40, 40], zoom: 0.5, mode: 'perspective' });
    await drag(app, [440, 440], [504, 440]);
    expect(await quad(app)).toEqual([[504, 440], [696, 440], [760, 760], [440, 760]]);
    await apply(app);
    const [x, y, w, h] = await surface(app, id);
    expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
    expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(1200);
    const [hx, hy] = land(580, 580);
    expect(await value(app, id, hx, hy)).toBe(255 - shown);
    expectColor(await pixel(app, Math.floor(hx), Math.floor(hy)), shown ? EMPTY : BLUE);
    for (const [x, y] of [[hx - 40, hy], [hx + 40, hy], [hx, hy - 40], [hx, hy + 40]]) {
      expect(await value(app, id, x, y)).toBe(shown);
      expectColor(await pixel(app, Math.floor(x), Math.floor(y)), shown ? BLUE : EMPTY);
    }
  });

  // (what the mask holds is followed past the picture's edge, but not the plain rest of it, 2800 x 1380 here)
  test(`a ${shown ? 'hole' : 'mark'} landing past the picture is kept with its soft edge, without the rest of the mask`, async ({ app }) => {
    const id = await open(app, { doc: [400, 300], layer: [150, 120, 100, 60], mask, hole: [376, 220, 16, 24], zoom: 1, mode: 'perspective' });
    await drag(app, [150, 120], [165, 120]);
    expect(await quad(app)).toEqual([[165, 120], [235, 120], [250, 180], [150, 180]]);
    await apply(app);
    const [x, y, w, h] = await surface(app, id);
    // where the hole's middle (384, 232) and its bottom right corner (392, 244) land
    const land = (px: number, py: number) => { const s = (py - 120) / 60, k = 1 - 0.3 * s; return [200 + (px - 200) * 0.7 / k, 120 + 60 * (s * 0.7) / k]; };
    const [hx, hy] = land(384, 232), [rx, by] = land(392, 244);
    expect(hx).toBeGreaterThan(450);
    expect(await value(app, id, hx, hy)).toBe(255 - shown);
    expect(await value(app, id, hx, hy - 40)).toBe(shown);
    expect(await value(app, id, hx - 40, hy)).toBe(shown);
    expect(x + w).toBeGreaterThan(rx);
    expect(y + h).toBeGreaterThan(by);
    expect(w * h).toBeLessThan(300_000);
    // its edge fades out within the mask's own area, not cut off half way: the last column and row hold nothing of it
    const last = await app.evaluate(([layer, x, y, w, h]) => {
      const pp = window.__photopane;
      return [...pp.maskValues({ layer, x: x + w - 1, y, w: 1, h })!.data, ...pp.maskValues({ layer, x, y: y + h - 1, w, h: 1 })!.data];
    }, [id, x, y, w, h] as const);
    expect(Math.max(...last.map(v => Math.abs(v - shown)))).toBeLessThanOrEqual(2);
  });
}

// (Ctrl+I turns a mask's values over within its own area only, not the value beyond it: a mask plain once more, or
// painted over the layer, counted as holding the whole picture)
for (const mask of ['maskReveal', 'maskHide'] as const) {
  const plain = mask === 'maskReveal' ? 0 : 255, name = `a ${plain ? 'black mask inverted to white' : 'white mask inverted to black'}`;
  const o = { doc: [1200, 1200] as [number, number], mask, invert: true, zoom: 0.5, mode: 'perspective' as const };
  const within = async (app: Page, id: number) => {
    const [x, y, w, h] = await surface(app, id);
    expect(Math.min(x, y), `the mask, ${w} × ${h} at ${x}, ${y}`).toBeGreaterThanOrEqual(0);
    expect(Math.max(x + w, y + h), `the mask, ${w} × ${h} at ${x}, ${y}`).toBeLessThanOrEqual(1200);
  };

  test(`${name} grows no further than the picture, and still ${plain ? 'shows' : 'hides'} the layer`, async ({ app }) => {
    const id = await open(app, { ...o, layer: [440, 440, 320, 320] });
    expect(await value(app, id, 600, 600)).toBe(plain);
    // (a mild one: in a strong perspective all of the mask is past four pictures, and is cut for that alone)
    await drag(app, [440, 440], [472, 440]);
    expect(await quad(app)).toEqual([[472, 440], [728, 440], [760, 760], [440, 760]]);
    await apply(app);
    await within(app, id);
    for (const [x, y] of [[600, 442], [600, 600], [444, 758], [756, 758]]) {
      expect(await value(app, id, x, y)).toBe(plain);
      expectColor(await pixel(app, x, y), plain ? BLUE : EMPTY);
      expectColor(await pixel(app, x, y, id), BLUE);
    }
  });

  // (the first transform leaves the value beyond the mask's own area along its edge, so the second one takes nearly all of
  // the mask for what it holds, and that landed as far as 14402 × 9561)
  test(`${name} and painted over the layer, transformed twice, grows no further than the picture, and is right over the layer`, async ({ app }) => {
    const id = await open(app, { ...o, layer: [440, 440, 320, 320], hole: [560, 560, 40, 40] });
    let at = [580, 580];
    for (let i = 0; i < 2; i++) {
      if (i) {
        await app.keyboard.press('Control+t');
        await app.locator('.optionsbar button[data-mode="perspective"]').click();
      }
      await drag(app, [440, 440], [504, 440]);
      expect(await quad(app)).toEqual([[504, 440], [696, 440], [760, 760], [440, 760]]);
      await apply(app);
      at = land(at[0], at[1]);
    }
    await within(app, id);
    const [hx, hy] = at;
    expect(await value(app, id, hx, hy)).toBe(255 - plain);
    expectColor(await pixel(app, Math.floor(hx), Math.floor(hy)), plain ? EMPTY : BLUE);
    // around the painted part, and at the corners of the layer as it now is
    for (const [x, y] of [[hx - 30, hy], [hx + 30, hy], [hx, hy - 30], [hx, hy + 40], [600, 442], [450, 757], [750, 757]]) {
      expect(await value(app, id, x, y), `at ${x}, ${y}`).toBe(plain);
      expectColor(await pixel(app, Math.floor(x), Math.floor(y), id), BLUE);
      expectColor(await pixel(app, Math.floor(x), Math.floor(y)), plain ? BLUE : EMPTY);
    }
  });

  // (plain, but not of the value beyond its own area: left as it was, the mask would not reach the part of the layer that
  // lands past the picture's edge)
  test(`${name} still ${plain ? 'shows' : 'hides'} the part of the layer that lands past the picture`, async ({ app }) => {
    const id = await open(app, { ...o, layer: [840, 440, 320, 320] });
    await drag(app, [1160, 440], [1230, 440]);
    expect((await quad(app))[1]).toEqual([1230, 440]);
    await apply(app);
    for (const [x, y] of [[1000, 600], [1190, 450], [1205, 445], [1220, 445]]) expect(await value(app, id, x, y), `at ${x}, ${y}`).toBe(plain);
    const [x, y, w, h] = await surface(app, id);
    // (the frame, with some room around it)
    expect(Math.max(x + w, y + h)).toBeLessThanOrEqual(1231 + 32);
    expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
  });

  if (!plain) test(`${name} hides the edges of a layer reaching past the picture when transformed again too`, async ({ app }) => {
    const id = await open(app, { doc: [1200, 800], layer: [400, 300, 400, 400], mask, invert: true, zoom: 0.5 });
    // made larger, past the picture's bottom edge, then put in perspective
    await drag(app, [800, 700], [1000, 900]);
    await app.locator('.optionsbar button[data-mode="perspective"]').click();
    await drag(app, [400, 300], [480, 300]);
    expect(await quad(app)).toEqual([[480, 300], [920, 300], [1000, 900], [400, 900]]);
    await apply(app);
    // made smaller, to a fifth and to two thirds, and turned a little: all of the layer is back over the picture
    for (const size of [120, 400]) {
      await app.keyboard.press('Control+t');
      await drag(app, [1000, 900], [400 + size, 300 + size]);
      // (the options bar drawn anew after the drag, so that its field is not replaced while it is typed in)
      await app.evaluate(() => window.__photopane.settle());
      const angle = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'Angle' }) }).locator('input.num-input');
      await angle.fill('5');
      await angle.press('Enter');
      await apply(app);
      const shown = await app.evaluate(() => { const a = window.__photopane.pixels().data; let most = 0; for (let i = 3; i < a.length; i += 4) most = Math.max(most, a[i]); return most; });
      expect(shown, `the hidden layer shows through, made ${size} px`).toBeLessThanOrEqual(3);
      expect(await app.evaluate(id => { const l = window.__photopane.layer(id); return l.y + l.height; }, id)).toBeLessThan(800);
      await app.keyboard.press('Control+z');
      await app.evaluate(() => window.__photopane.settle());
    }
  });

  for (const moved of [false, true]) test(`${name} and painted over the layer${moved ? ', then moved with it,' : ''} grows no further than the picture, and takes the painted part along`, async ({ app }) => {
    // (moved, the layer is where it is in the other test)
    const dx = moved ? 10 : 0;
    const id = await open(app, { ...o, layer: [440 - dx, 440, 320, 320], hole: [560 - dx, 560, 40, 40], moved });
    await drag(app, [440, 440], [504, 440]);
    expect(await quad(app)).toEqual([[504, 440], [696, 440], [760, 760], [440, 760]]);
    await apply(app);
    await within(app, id);
    const [hx, hy] = land(580, 580);
    expect(await value(app, id, hx, hy)).toBe(255 - plain);
    expectColor(await pixel(app, Math.floor(hx), Math.floor(hy)), plain ? EMPTY : BLUE);
    for (const [x, y] of [[hx - 40, hy], [hx + 40, hy], [hx, hy - 40], [hx, hy + 40]]) {
      expect(await value(app, id, x, y)).toBe(plain);
      expectColor(await pixel(app, Math.floor(x), Math.floor(y)), plain ? BLUE : EMPTY);
    }
  });
}

// (a gradient holds something all over the picture: followed wherever it landed, it took nine pictures' worth of memory)
test('a mask with a gradient over the whole picture grows no further than the picture, and keeps the gradient over it', async ({ app }) => {
  const id = await open(app, { doc: [1200, 1200], layer: [440, 440, 320, 320], mask: 'maskReveal', gradient: true, zoom: 0.5, mode: 'perspective' });
  await drag(app, [440, 440], [504, 440]);
  expect(await quad(app)).toEqual([[504, 440], [696, 440], [760, 760], [440, 760]]);
  await apply(app);
  const [x, y, w, h] = await surface(app, id);
  expect([Math.min(x, y) >= 0, Math.max(x + w, y + h) <= 1200], `the mask, ${w} × ${h} at ${x}, ${y}`).toEqual([true, true]);
  // over the layer and beside it the gradient went along with the pixels
  for (const [px, py] of [[460, 460], [600, 600], [740, 740], [450, 750], [300, 700], [900, 500]]) {
    const [lx, ly] = land(px, py), v = await value(app, id, lx, ly);
    expect(Math.abs(v! - 255 * (1 - px / 1200)), `at ${lx}, ${ly}: ${v}`).toBeLessThanOrEqual(4);
  }
  const [cx, cy] = land(600, 600);
  expectColor(await pixel(app, Math.floor(cx), Math.floor(cy)), [...BLUE.slice(0, 3), 127], 4);
});

// (a stroke crossing the line where the perspective turns over lands without end: only its part near the picture counts)
test('a hole landing past the picture is kept though a stroke of the mask crosses the line where the perspective turns over', async ({ app }) => {
  const id = await open(app, { doc: [400, 300], layer: [150, 120, 100, 60], mask: 'maskReveal', hole: [380, 200, 16, 40], zoom: 1 });
  await app.evaluate(() => { const m = window.__photopane.app.doc!.active!.mask!; m.ctx.clearRect(300, 250, 20, 50); m.markDirty(); });
  // the bottom side widened about its middle to 160: the line is at y = 280
  for (const k of ['Control', 'Alt', 'Shift']) await app.keyboard.down(k);
  await drag(app, [250, 180], [280, 180]);
  for (const k of ['Shift', 'Alt', 'Control']) await app.keyboard.up(k);
  expect(await quad(app)).toEqual([[150, 120], [250, 120], [280, 180], [120, 180]]);
  await apply(app);
  // the hole's middle (388, 220) lands at about (701, 287)
  expect(await value(app, id, 701, 287)).toBe(0);
  expect(await value(app, id, 701, 240)).toBe(255);
});

// (four times a very wide picture can be more than a canvas holds: then too the mask is cut, the transform not refused)
test('Perspective in a very wide picture is not refused because of a hole far off in the mask', async ({ app }) => {
  const id = await open(app, { doc: [20000, 200], layer: [9800, 50, 400, 100], mask: 'maskReveal', hole: [19880, 180, 16, 4], zoom: 1, mode: 'perspective' });
  await drag(app, [9800, 50], [9930, 50]);
  expect(await quad(app)).toEqual([[9930, 50], [10070, 50], [10200, 150], [9800, 150]]);
  await apply(app);
  expect(await surface(app, id)).toEqual([0, 0, 20000, 200]);
  expectColor(await pixel(app, 10000, 60), BLUE);
});

test('a hidden group\'s shadow stays hidden when the group, put in perspective past the picture\'s edge, is moved back', async ({ app }) => {
  await open(app, { doc: [1200, 800], layer: [400, 300, 400, 400], shadow: 120, mask: 'maskReveal', invert: true, group: true, zoom: 0.5 });
  await drag(app, [800, 700], [1000, 900]);
  await app.locator('.optionsbar button[data-mode="perspective"]').click();
  await drag(app, [400, 300], [480, 300]);
  expect(await quad(app)).toEqual([[480, 300], [920, 300], [1000, 900], [400, 900]]);
  await apply(app);
  // the shadow falls 120 px below the frame, wholly past the picture; 300 px up, all of it is over the picture
  for (let i = 0; i < 30; i++) await app.keyboard.press('Shift+ArrowUp');
  await app.evaluate(() => window.__photopane.settle());
  const most = () => app.evaluate(() => { const a = window.__photopane.pixels().data; let most = 0; for (let i = 3; i < a.length; i += 4) most = Math.max(most, a[i]); return most; });
  expect(await most()).toBe(0);
  // (it is there: without the mask it shows)
  await app.evaluate(async () => { const pp = window.__photopane; await pp.run('maskToggle'); await pp.settle(); });
  expectColor(await pixel(app, 700, 660), [0, 0, 0, 255], 8);
});

test('Ctrl+A, then Perspective of a layer much smaller than the picture: the selection grows no further than the picture and the frame, and holds all the pixels', async ({ app }) => {
  const piece = () => app.evaluate(() => { const p = window.__photopane.app.doc!.selection!.piece(); return [p.x, p.y, p.x + p.mask.width, p.y + p.mask.height]; });
  /** The pixels of the layer (the whole of it, past the picture's edges too) that are not selected, and how many there are. */
  const left = (id: number) => app.evaluate(id => {
    const l = window.__photopane.app.doc!.find(id)!, p = window.__photopane.app.doc!.selection!.piece(), { w, h } = l.content;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d')!;
    const count = () => { let n = 0; const a = g.getImageData(0, 0, w, h).data; for (let i = 3; i < a.length; i += 4) if (a[i] > 127) n++; return n; };
    g.drawImage(l.canvas, 0, 0);
    const all = count();
    g.globalCompositeOperation = 'destination-out';
    g.drawImage(p.mask, p.x - l.x, p.y - l.y);
    return { all, left: count() };
  }, id);
  const id = await open(app, { doc: [1200, 1200], layer: [440, 440, 320, 320], selectAll: true, zoom: 0.5, mode: 'perspective' });
  await drag(app, [440, 440], [504, 440]);
  expect(await quad(app)).toEqual([[504, 440], [696, 440], [760, 760], [440, 760]]);
  await apply(app);
  const a = await piece();
  expect(Math.min(a[0], a[1])).toBeGreaterThanOrEqual(0);
  expect(Math.max(a[2], a[3])).toBeLessThanOrEqual(1200);
  const inside = await left(id);
  expect(inside.all).toBeGreaterThan(320 * 256 * 0.98);
  expect(inside.left).toBe(0);
  // a frame reaching past the picture's edge: the pixels that land there stay selected, and nothing much farther off
  const edge = await open(app, { doc: [1200, 1200], layer: [840, 440, 320, 320], selectAll: true, zoom: 0.5, mode: 'perspective' });
  await drag(app, [1160, 440], [1230, 440]);
  const q = await quad(app);
  expect(q[1]).toEqual([1230, 440]);
  await apply(app);
  const b = await piece();
  expect(b[2]).toBeGreaterThanOrEqual(1229);
  expect(b[2]).toBeLessThanOrEqual(1231);
  expect(Math.max(b[3] - b[1], b[2] - b[0])).toBeLessThanOrEqual(1231);
  const past = await left(edge);
  expect(past.all).toBeGreaterThan(320 * 320);
  expect(past.left).toBe(0);
});

test('a group\'s plain mask is left as it was too, and hides the group again after Enter', async ({ app }) => {
  const id = await open(app, { doc: [1200, 1200], layer: [440, 440, 320, 320], mask: 'maskHide', zoom: 0.5, mode: 'perspective', group: true });
  await drag(app, [440, 440], [504, 440]);
  await apply(app);
  expect(await surface(app, id)).toEqual([0, 0, 1200, 1200]);
  expect(await app.evaluate(id => window.__photopane.layer(id).mask!.enabled, id)).toBe(true);
  expectColor(await pixel(app, 600, 600), EMPTY);
  const photo = await app.evaluate(() => window.__photopane.layers().find(l => l.name === 'Photo')!.id);
  expectColor(await pixel(app, 600, 460, photo), BLUE);
  expectColor(await pixel(app, 460, 460, photo), EMPTY);
});

/* ---------- not distorted: a small layer made many times larger ---------- */

/** W (and H with it) and Angle typed. */
async function typed(app: Page, percent: number, angle: number) {
  await app.evaluate(() => { window.__photopane.app.settings.transformKeepRatio = true; });
  for (const [name, v] of [['W', percent], ['Angle', angle]] as const) {
    const f = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: new RegExp(`^${name}$`) }) }).locator('input.num-input');
    await f.fill(String(v)); await f.press('Enter');
  }
}
/** The same, then Enter. */
async function enlarge(app: Page, percent: number, angle: number) {
  await typed(app, percent, angle);
  await apply(app);
}
/** Where a point lands, made k times larger about (510, 410), the middle of the layer, and turned. */
const about = (k: number, angle: number) => (x: number, y: number): [number, number] => {
  const a = angle * Math.PI / 180, u = (x - 510) * k, v = (y - 410) * k;
  return [510 + u * Math.cos(a) - v * Math.sin(a), 410 + u * Math.sin(a) + v * Math.cos(a)];
};

// (the mask is as large as the picture: whole, it came to 70,536 × 60,577 px, and Enter refused it)
for (const mask of ['maskReveal', 'maskHide'] as const) for (const what of ['layer', 'layer painted in the whole picture\'s area', 'group']) {
  test(`a small ${what} with ${mask === 'maskReveal' ? 'a part hidden' : 'only a part shown'} by its mask is made 50 times larger and turned; Undo gives the mask back`, async ({ app }) => {
    const id = await open(app, { doc: [1200, 900], layer: [500, 400, 20, 20], mask, hole: [500, 400, 10, 20], group: what === 'group', zoom: 0.5 });
    if (/painted/.test(what)) {
      await app.keyboard.press('Escape');
      await app.evaluate(() => { const l = window.__photopane.app.doc!.active!; l.content.ensureCovers({ x: 0, y: 0, w: 1200, h: 900 }); l.touch(); window.__photopane.app.commit('h.brush'); });
      await app.keyboard.press('Control+t');
    }
    await enlarge(app, 5000, 17);
    const to = about(50, 17), left = mask === 'maskReveal' ? EMPTY : BLUE, right = mask === 'maskReveal' ? BLUE : EMPTY;
    for (const [x, y] of [[509, 410], [502, 412], [508, 403], [505, 416]]) expectColor(await pixel(app, ...to(x, y).map(Math.floor) as [number, number]), left, 2, `${x}, ${y}`);
    for (const [x, y] of [[511, 410], [518, 408], [512, 417], [515, 404]]) expectColor(await pixel(app, ...to(x, y).map(Math.floor) as [number, number]), right, 2, `${x}, ${y}`);
    // past the picture too, as far as the layer reaches, but not all of the mask
    const shown = mask === 'maskReveal' ? 255 : 0;
    for (const [x, y] of [[502, 402], [502, 418]]) expect(await value(app, id, ...to(x, y)), `the mask at ${x}, ${y}`).toBe(255 - shown);
    for (const [x, y] of [[518, 402], [518, 418]]) expect(await value(app, id, ...to(x, y)), `the mask at ${x}, ${y}`).toBe(shown);
    const [, , w, h] = await surface(app, id);
    expect(w * h, `the mask, ${w} × ${h}`).toBeLessThan(4e6);
    await app.keyboard.press('Control+z');
    await app.evaluate(() => window.__photopane.settle());
    expect(await surface(app, id)).toEqual([0, 0, 1200, 900]);
    expectColor(await pixel(app, 505, 410), left);
    expectColor(await pixel(app, 515, 410), right);
  });
}

test('two linked layers, each with a mask of its own, are made 50 times larger together', async ({ app }) => {
  await open(app, { doc: [1200, 900], layer: [500, 400, 10, 20], mask: 'maskReveal', hole: [500, 400, 10, 10], zoom: 0.5 });
  await app.keyboard.press('Escape');
  await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc!, first = d.active!;
    await pp.addLayer({ name: 'Second', x: 510, y: 400, width: 10, height: 20, fill: '#2180d6' });
    await pp.run('maskHide');
    const l = d.active!, m = l.mask!;
    m.ctx.fillStyle = '#fff'; m.ctx.fillRect(510, 400, 10, 10); m.markDirty(); l.touch();
    d.editMask = false; first.link = l.link = 1;
    pp.app.commit('h.layerProps');
  });
  await app.keyboard.press('Control+t');
  await enlarge(app, 5000, 17);
  const to = about(50, 17);
  // the first shows its lower half, the second its upper one
  for (const [x, y, c] of [[505, 407, EMPTY], [505, 413, BLUE], [515, 407, BLUE], [515, 413, EMPTY]] as const) expectColor(await pixel(app, ...to(x, y).map(Math.floor) as [number, number]), [...c], 2, `${x}, ${y}`);
});

test('a type layer with a part hidden by its mask is made 60 times larger, and stays type', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 1200, height: 900, background: null });
    pp.app.fg = { r: 33, g: 128, b: 214 };
    await pp.setTool('text', { font: 'Arial', size: 20 });
    pp.app.viewport.setZoom(1);
    await pp.settle();
  });
  await clickAt(app, 505, 415);
  await app.keyboard.type('H');
  await app.keyboard.press('Control+Enter');
  const id = await app.evaluate(async () => {
    const pp = window.__photopane, l = pp.app.doc!.active!;
    await pp.run('maskReveal');
    // (the left half of the picture hidden, the letter's left half with it)
    const b = l.content, m = l.mask!, x = Math.round(b.x + b.w / 2);
    m.ctx.clearRect(0, 0, x, 900); m.markDirty(); l.touch();
    pp.app.doc!.editMask = false; pp.app.commit('h.layerProps');
    await pp.setTool('move');
    return l.id;
  });
  await app.keyboard.press('Control+t');
  const [x, y] = await app.evaluate(() => { const q = window.__photopane.transform()!.quad; return [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2]; });
  await enlarge(app, 6000, 0);
  expect(await app.evaluate(id => window.__photopane.layer(id).kind, id)).toBe('text');
  // the letter's bar on both sides of its middle: hidden, and shown
  expect((await pixel(app, Math.floor(x) - 100, Math.floor(y), id))[3]).toBe(255);
  expectColor(await pixel(app, Math.floor(x) - 100, Math.floor(y)), EMPTY);
  expectColor(await pixel(app, Math.floor(x) + 100, Math.floor(y)), BLUE);
});

/**
 * A picture of 1200 × 900 with a type layer: a box dragged out (or a click, with no size) at (100, 60), `text` typed in
 * it. Its canvas is as large as all of the box with a margin around it, however little of it the letters take.
 */
async function type(app: Page, text: string, size: number, box?: [number, number]) {
  await app.evaluate(async size => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 1200, height: 900, background: null });
    pp.app.fg = { r: 33, g: 128, b: 214 };
    await pp.setTool('text', { font: 'Arial', size });
    pp.app.viewport.setZoom(0.75);
    await pp.settle();
  }, size);
  if (box) await drag(app, [100, 60], [100 + box[0], 60 + box[1]]); else await clickAt(app, 500, 400);
  await app.keyboard.type(text);
  await app.keyboard.press('Control+Enter');
  await app.evaluate(async () => { const pp = window.__photopane; await pp.setTool('move'); await pp.run('snap'); await pp.settle(); });
}
/** The type layer's canvas, how many of its pixels are opaque, and those of the picture shown. */
const letters = (app: Page) => app.evaluate(async () => {
  const pp = window.__photopane;
  await pp.settle();
  const l = [...pp.app.doc!.root.descendants()].find(l => l.kind === 'text')!;
  const count = (d: ArrayLike<number>) => { let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] === 255) n++; return n; };
  return { canvas: [l.content.w, l.content.h], shown: count(pp.pixels().data) };
});

// (type is drawn anew, not resampled: on a canvas larger than a browser holds it came out empty, without a word, though
// its letters alone would have fitted)
for (const [what, percent] of [['in a box', 2000], ['at a point', 10000], ['in a box in a group', 2000], ['in a box with a mask', 2000], ['in a box, linked with a layer', 2000], ['in a box, turned', 2000], ['in a box from a PSD', 2000]] as const) {
  test(`type ${what}, made so large that a canvas cannot hold it though it holds the letters, is refused: the box stays, nothing changes`, async ({ app }) => {
    await type(app, what === 'at a point' ? 'Hello Hello' : 'Sale', 48, what === 'at a point' ? undefined : [1000, 800]);
    await app.evaluate(async what => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.active!;
      if (/group/.test(what)) await pp.run('groupLayers');
      if (/mask/.test(what)) { await pp.run('maskReveal'); l.mask!.ctx.clearRect(0, 0, 130, 900); l.mask!.markDirty(); d.editMask = false; pp.app.commit('h.layerProps'); }
      if (/linked/.test(what)) { await pp.addLayer({ name: 'Photo', x: 200, y: 100, width: 10, height: 10, fill: '#2180d6' }); l.link = d.active!.link = 1; pp.app.commit('h.layerProps'); }
      if (/PSD/.test(what)) {
        await pp.openFile(pp.base64(await pp.exportBytes('psd')), 'type.psd');
        // (other programs keep only the letters' pixels in the file: the canvas is small until the type is drawn anew)
        const c = pp.app.doc!.active!.content, small = document.createElement('canvas');
        small.width = 200; small.height = 100;
        small.getContext('2d')!.drawImage(c.canvas, c.x - 90, c.y - 50);
        c.replace(small, 90, 50); pp.app.doc!.active!.touch();
      }
      await pp.setTool('move');
    }, what);
    if (/turned/.test(what)) { await app.keyboard.press('Control+t'); await enlarge(app, 100, 20); }
    const before = await letters(app), step = await app.evaluate(() => window.__photopane.history().index);
    expect(before.shown).toBeGreaterThan(300);
    await app.keyboard.press('Control+t');
    await typed(app, percent, 0);
    const box = await quad(app);
    // (the letters themselves are far from the limit)
    expect((box[2][0] - box[0][0]) * (box[2][1] - box[0][1])).toBeLessThan(120e6);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.toasts().filter(t => t.error).map(t => t.text).join())).toMatch(/too large/);
    expect(await app.evaluate(() => [window.__photopane.tool().id, window.__photopane.history().index])).toEqual(['transform', step]);
    expect(await quad(app)).toEqual(box);
    await app.keyboard.press('Escape');
    expect(await letters(app)).toEqual(before);
  });
}

for (const what of ['a layer', 'a layer from a PSD', 'a group'] as const) test(`type in a box, of ${what} with a mask, is made 20 times larger where a canvas holds all of the box: it is not empty, and stays type`, async ({ app }) => {
  await type(app, 'Sale', 40, [300, 200]);
  await app.evaluate(async what => {
    const pp = window.__photopane;
    if (what === 'a group') await pp.run('groupLayers');
    await pp.run('maskReveal');
    // (something hidden far from the letters: all of the mask is 24000 × 18000)
    const l = pp.app.doc!.active!, m = l.mask!;
    m.ctx.clearRect(900, 700, 100, 100); m.markDirty(); l.touch(); pp.app.doc!.editMask = false; pp.app.commit('h.layerProps');
    if (/PSD/.test(what)) await pp.openFile(pp.base64(await pp.exportBytes('psd')), 'type.psd');
    await pp.setTool('move');
  }, what);
  await app.keyboard.press('Control+t');
  await enlarge(app, 2000, 0);
  const now = await letters(app);
  // (all of the box, with a margin of 0.6 of the size of the letters, twenty times larger)
  expect(Math.abs(now.canvas[0] - 348 * 20) + Math.abs(now.canvas[1] - 248 * 20), String(now.canvas)).toBeLessThan(20);
  expect(now.shown).toBeGreaterThan(50_000);
});

test('a mask that a canvas holds whole is kept whole, however far off the layer', async ({ app }) => {
  const id = await open(app, { doc: [1200, 900], layer: [500, 400, 20, 20], mask: 'maskReveal', hole: [1100, 800, 40, 40], zoom: 0.5 });
  await enlarge(app, 500, 0);
  expect(await surface(app, id)).toEqual([510 - 2550, 410 - 2050, 6000, 4500]);
  expect(await value(app, id, ...about(5, 0)(1120, 820))).toBe(0);
});
