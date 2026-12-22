import { test, expect, pixel, layerContent } from './helpers';
import type { Page } from '@playwright/test';

// View → Snap while a layout is put together: what is dragged sticks to what the other layers show (not to pixels
// hidden by a clipping mask or a mask), both ways at once, and to the places where gaps are equal; the lines and the
// equal gaps are drawn meanwhile. (Pictures are shown at 100 %: a screen pixel is a picture pixel, things stick from
// 7 pixels away. Points "near" are 2 or 3 pixels off, points "away" more than 8 from everything.)

type Box = { x: number; y: number; w: number; h: number };
/** The hints' colour (see ui/snaphints.ts). */
const PINK = [255, 45, 146, 255];

const settle = (app: Page) => app.evaluate(() => window.__photopane.settle());
const at = (app: Page, x: number, y: number) => app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
const layer = (app: Page, n: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!, n);
/** Where a layer's canvas is. */
const place = async (app: Page, n: string) => { const l = await layer(app, n); return [l.x, l.y]; };
const lines = (app: Page) => app.evaluate(() => window.__photopane.snapLines());
const gaps = (app: Page) => app.evaluate(() => window.__photopane.snapGaps());
const toolId = (app: Page) => app.evaluate(() => window.__photopane.tool().id);
/** Is something pink drawn over document point (x, y), within two screen pixels of it across a line that runs `along` x or y? */
const pinkAt = (app: Page, x: number, y: number, along: 'x' | 'y') => app.evaluate(([x, y, along, want]) => {
  const pp = window.__photopane, k = Math.round(pp.dpr());
  for (let d = -2 * k; d <= 2 * k; d++) {
    const c = pp.overlayPixel(x as number, y as number, along === 'y' ? d : 0, along === 'x' ? d : 0);
    if (c.every((v, i) => Math.abs(v - (want as number[])[i]) <= 3)) return true;
  }
  return false;
}, [x, y, along, PINK] as const);

/** The mouse pressed at a document point (the button stays held). */
async function press(app: Page, x: number, y: number) {
  const a = await at(app, x, y);
  await app.mouse.move(a.x, a.y);
  await app.mouse.down();
}
/** The held mouse dragged on to a document point. */
async function dragTo(app: Page, x: number, y: number) {
  const b = await at(app, x, y);
  await app.mouse.move(b.x, b.y, { steps: 5 });
  await settle(app);
}
async function release(app: Page) {
  await app.mouse.up();
  await settle(app);
}
/** The layers with these names selected in the Layers panel (the first one active). */
async function choose(app: Page, ...names: string[]) {
  await app.evaluate(async names => {
    const pp = window.__photopane, d = pp.app.doc!;
    const ls = names.map(n => d.layers.find(l => l.name === n)!);
    d.setActive(ls[0]);
    if (ls.length > 1) pp.app.layersPanel.setSelected(d, ls); else pp.app.layersPanel.clearMulti();
    pp.app.update('all');
    await pp.settle();
  }, names);
}
async function show100(app: Page) {
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.viewport.setZoom(1); await pp.settle(); });
}

/*
 * The collage of the report this was made for, at half its size: 960 × 540, white. Three black frames, a larger
 * "photo" clipped to each (it reaches past its frame on every side) and linked with it:
 *   Big     288, 24   648 × 492   on the right
 *   Bottom   24, 280  242 × 236   at the bottom left; 22 from Big
 *   Top     242 × 214, the one being placed: level with Big's top and with Bottom's left edge it stands at 24, 24;
 *           22 above Bottom (the gap between Bottom and Big) it stands at 24, 44.
 * `top`: where the Top frame is put to begin with.
 */
const BIG: Box = { x: 288, y: 24, w: 648, h: 492 }, BOTTOM: Box = { x: 24, y: 280, w: 242, h: 236 };
const TOP = { w: 242, h: 214 };
/** How far Top's photo reaches past its frame. */
const OVER = { l: 19, t: 7, r: 11, b: 31 };
async function collage(app: Page, top: [number, number], o: { linked?: boolean; big?: Box } = {}) {
  await app.evaluate(async ([big, bottom, topSize, over, top, linked]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 960, height: 540, background: '#ffffff' });
    let link = 700;
    const pair = async (name: string, r: { x: number; y: number; w: number; h: number }, g: { l: number; t: number; r: number; b: number }, color: string) => {
      const f = await pp.addLayer({ name, x: r.x, y: r.y, width: r.w, height: r.h, fill: '#000000' });
      const p = await pp.addLayer({ name: name + ' photo', x: r.x - g.l, y: r.y - g.t, width: r.w + g.l + g.r, height: r.h + g.t + g.b, fill: color, clipped: true });
      if (linked) { link++; for (const id of [f.id, p.id]) pp.app.doc!.find(id)!.link = link; }
    };
    await pair('Big', big, { l: 30, t: 10, r: 20, b: 14 }, 'rgb(160,50,50)');
    await pair('Bottom', bottom, { l: 15, t: 12, r: 26, b: 9 }, 'rgb(200,160,90)');
    await pair('Top', { x: top[0], y: top[1], ...topSize }, over, 'rgb(120,130,150)');
    pp.app.commit('cmd.linkLayers');
    await pp.setTool('move');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  }, [o.big ?? BIG, BOTTOM, TOP, OVER, top, o.linked !== false] as const);
  await choose(app, 'Top photo');
}

test.describe('The collage: a photo clipped to a frame is placed by what is seen of it', () => {
  test('it sticks by its top to the big photo\'s top and by its left edge to the photo below, at once, with both lines shown', async ({ app }) => {
    await collage(app, [60, 70]);
    // grabbed inside the photo and dragged to 2 px right of and 3 px under its place
    await press(app, 160, 150);
    await dragTo(app, 160 - 34, 150 - 43);
    expect(await place(app, 'Top')).toEqual([24, 24]);
    // the photo went along with its frame (they are linked), still reaching past it as before
    expect(await place(app, 'Top photo')).toEqual([24 - OVER.l, 24 - OVER.t]);
    const shown = await lines(app);
    // upright along the left edges of Top and Bottom (and their right edges: they are as wide), level along the tops of Top and Big
    expect(shown).toContainEqual({ x: 24, from: 24, to: 516 });
    expect(shown).toContainEqual({ x: 266, from: 24, to: 516 });
    expect(shown).toContainEqual({ y: 24, from: 24, to: 936 });
    expect(shown).toHaveLength(3);
    expect(await pinkAt(app, 24, 270, 'y')).toBe(true);    // between Top and Bottom, on the left line
    expect(await pinkAt(app, 277, 24, 'x')).toBe(true);    // between Top and Big, on the top line
    expect(await pinkAt(app, 600, 5, 'x')).toBe(false);
    // its gap to Big is the gap Bottom has to Big: both marked (the gap to Bottom is 42 here, and not marked)
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 266, to: 288, at: 131, size: 22 },
      { axis: 'x', from: 266, to: 288, at: 398, size: 22 },
    ]);
    await release(app);
    expect(await place(app, 'Top')).toEqual([24, 24]);
    expect(await lines(app)).toEqual([]);
    expect(await gaps(app)).toEqual([]);
    expect(await pinkAt(app, 24, 270, 'y')).toBe(false);
    // what is seen: the photo within its frame, the white gap around it
    expect((await pixel(app, 24, 24)).slice(0, 3)).toEqual([120, 130, 150]);
    expect((await pixel(app, 23, 24)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await pixel(app, 24, 23)).slice(0, 3)).toEqual([255, 255, 255]);
  });

  test('where its gap to the photo below equals the gap between the other two, it sticks there, and the equal gaps are marked', async ({ app }) => {
    await collage(app, [60, 70]);
    await press(app, 160, 150);
    // 3 px right of and 2 px above the place 22 above Bottom
    await dragTo(app, 160 - 33, 150 - 28);
    expect(await place(app, 'Top')).toEqual([24, 44]);
    expect(await gaps(app)).toEqual([
      // its gap to Big, Bottom's gap to Big, its gap to Bottom: 22 each
      { axis: 'x', from: 266, to: 288, at: 151, size: 22 },
      { axis: 'x', from: 266, to: 288, at: 398, size: 22 },
      { axis: 'y', from: 258, to: 280, at: 145, size: 22 },
    ]);
    // each mark is drawn in its gap: a level one across the gap to Big, an upright one down the gap to Bottom
    expect(await pinkAt(app, 277, 151, 'x')).toBe(true);
    expect(await pinkAt(app, 277, 398, 'x')).toBe(true);
    expect(await pinkAt(app, 145, 269, 'y')).toBe(true);
    // (nothing where no gap is marked)
    expect(await pinkAt(app, 600, 269, 'y')).toBe(false);
    expect(await lines(app)).toEqual([{ x: 24, from: 44, to: 516 }, { x: 266, from: 44, to: 516 }]);
    await release(app);
    expect(await place(app, 'Top')).toEqual([24, 44]);
    expect(await gaps(app)).toEqual([]);
    expect(await pinkAt(app, 145, 269, 'y')).toBe(false);
    // one step in History, and Undo puts the pair back
    await app.evaluate(() => window.__photopane.undo());
    expect(await place(app, 'Top')).toEqual([60, 70]);
    expect(await place(app, 'Top photo')).toEqual([60 - OVER.l, 70 - OVER.t]);
  });

  test('away from everything it stays where it is dragged; with View → Snap off it sticks to nothing', async ({ app }) => {
    await collage(app, [60, 70]);
    await press(app, 160, 150);
    await dragTo(app, 160 + 10, 150 + 20);   // the frame at 70, 90: more than 8 from every line and gap
    expect(await place(app, 'Top')).toEqual([70, 90]);
    expect(await lines(app)).toEqual([]);
    expect(await gaps(app)).toEqual([]);
    await release(app);

    await app.evaluate(() => window.__photopane.run('snap'));
    await press(app, 170, 170);
    await dragTo(app, 170 - 44, 170 - 63);   // 2 and 3 px from the place it stuck to in the first test
    expect(await place(app, 'Top')).toEqual([26, 27]);
    expect(await lines(app)).toEqual([]);
    expect(await gaps(app)).toEqual([]);
    await release(app);
    expect(await place(app, 'Top')).toEqual([26, 27]);
  });

  test('Ctrl held during the drag switches sticking off for the moment; let go, it sticks again at once', async ({ app }) => {
    await collage(app, [60, 70]);
    await press(app, 160, 150);
    await dragTo(app, 160 - 34, 150 - 43);
    expect(await place(app, 'Top')).toEqual([24, 24]);
    await app.keyboard.down('Control');
    await expect.poll(() => place(app, 'Top')).toEqual([26, 27]);
    expect(await lines(app)).toEqual([]);
    await dragTo(app, 160 - 33, 150 - 43);
    expect(await place(app, 'Top')).toEqual([27, 27]);
    await app.keyboard.up('Control');
    await expect.poll(() => place(app, 'Top')).toEqual([24, 24]);
    expect((await lines(app)).length).toBe(3);
    await release(app);
    expect(await place(app, 'Top')).toEqual([24, 24]);
  });

  test('with Shift the drag is held to one direction and sticks along it only', async ({ app }) => {
    await collage(app, [60, 27]);   // 3 px under Big's top: with Shift it is not pulled up to it
    await press(app, 160, 100);
    await app.keyboard.down('Shift');
    await dragTo(app, 160 - 34, 100 + 2);
    expect(await place(app, 'Top')).toEqual([24, 27]);
    expect(await lines(app)).toEqual([{ x: 24, from: 27, to: 516 }, { x: 266, from: 27, to: 516 }]);
    await app.keyboard.up('Shift');
    await expect.poll(() => place(app, 'Top')).toEqual([24, 24]);
    await release(app);
  });

  test('Free Transform: the box moved sticks by what is seen, and a handle dragged sticks where the gap is equal', async ({ app }) => {
    await collage(app, [60, 70]);
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    // the box goes around the photo's own pixels, hidden ones too
    const box = async () => (await app.evaluate(() => window.__photopane.transform()))!.quad;
    expect((await box())[0]).toEqual([60 - OVER.l, 70 - OVER.t]);
    await press(app, 160, 150);
    await dragTo(app, 160 - 34, 150 - 43);
    // the frame's corner (inside the box) is what came to 24, 24
    expect((await box())[0]).toEqual([24 - OVER.l, 24 - OVER.t]);
    const shown = await lines(app);
    expect(shown).toContainEqual({ x: 24, from: 24, to: 516 });
    expect(shown).toContainEqual({ y: 24, from: 24, to: 936 });
    expect(await pinkAt(app, 24, 270, 'y')).toBe(true);
    await release(app);
    expect(await lines(app)).toEqual([]);

    // the box's bottom handle dragged down: what is seen ends at the frame's bottom, 31 px above the handle; it
    // sticks where that is 22 above Bottom (at 258), the gap Bottom has to Big
    const top = 24 - OVER.t, bottom = 24 + TOP.h + OVER.b, mid = 24 + TOP.w / 2;
    await press(app, mid, bottom);
    await dragTo(app, mid, bottom + 21);   // the frame's bottom would be at about 256.4
    const scale = (258 - top) / (24 + TOP.h - top);
    const state = (await app.evaluate(() => window.__photopane.transform()))!;
    expect(state.aff!.sy).toBeCloseTo(scale, 6);
    expect(state.aff!.sx).toBe(1);
    const marked = await gaps(app);
    expect(marked.map(g => [g.axis, Math.round(g.from * 100) / 100, g.to, Math.round(g.size * 100) / 100])).toContainEqual(['y', 258, 280, 22]);
    expect(await pinkAt(app, 145, 269, 'y')).toBe(true);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    // applied: the frame is 24, 24 … 266, 258
    expect((await pixel(app, 30, 256)).slice(0, 3)).toEqual([120, 130, 150]);
    expect((await pixel(app, 30, 259)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await pixel(app, 30, 25)).slice(0, 3)).toEqual([120, 130, 150]);
    expect((await pixel(app, 30, 22)).slice(0, 3)).toEqual([255, 255, 255]);
  });

  test('a photo moved alone inside its frame sticks by its own edges to the frame\'s', async ({ app }) => {
    await collage(app, [24, 24], { linked: false });
    // (the photo's left edge is 19 left of the frame's, its top 7 above)
    await press(app, 160, 150);
    await dragTo(app, 160 + 17, 150 + 5);
    expect(await place(app, 'Top photo')).toEqual([24, 24]);
    expect(await place(app, 'Top')).toEqual([24, 24]);
    const shown = await lines(app);
    expect(shown.some(l => l.x === 24)).toBe(true);
    expect(shown.some(l => l.y === 24)).toBe(true);
    await release(app);
    expect(await place(app, 'Top photo')).toEqual([24, 24]);
  });

  test('a photo slid within its frame sticks to its frame only, never by its hidden edges to the other photos', async ({ app }) => {
    await collage(app, [24, 24], { linked: false });
    // the photo (5 … 277 across) walked right a pixel at a time: its hidden right edge passes Big's left edge (288)
    const start = await place(app, 'Top photo');
    await press(app, 160, 150);
    const xs = new Set<number>(), found: number[] = [];
    for (let k = 0; k <= 30; k++) {
      await dragTo(app, 160 + k, 150);
      for (const l of await lines(app)) if (l.x !== undefined) xs.add(l.x);
      found.push((await place(app, 'Top photo'))[0]);
    }
    await release(app);
    // what it stuck to: the frame's lines (24, 145, 266) and the canvas's, never Big's edge (288)
    expect([...xs].every(x => [0, 24, 145, 266, 480].includes(x)), [...xs].join()).toBe(true);
    expect(xs.has(24)).toBe(true);
    expect(found).not.toContain(16);   // (its right edge on 288)
    expect(start).toEqual([5, 17]);
  });

  // (the group stays: what moved inside it was not looked for, and the layer stuck to nothing)
  test('a layer moved inside a group clipped to a frame sticks to a guide', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      await pp.addLayer({ name: 'Frame', x: 20, y: 20, width: 360, height: 260, fill: '#000000' });
      await pp.addLayer({ name: 'Kid', x: 80, y: 100, width: 50, height: 40, fill: 'rgb(200,160,90)' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    await choose(app, 'Kid');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.run('groupLayers');
      const g = pp.layers().find(l => l.kind === 'group')!;
      await pp.setLayer(g.id, { clipped: true });
      pp.app.doc!.guides.v = [180];
      await pp.setTool('move');
      await pp.settle();
    });
    await choose(app, 'Kid');
    expect((await layer(app, 'Kid')).parent).not.toBeNull();
    // its right edge (130) taken 47 px right, 3 px short of the guide
    await press(app, 105, 120);
    await dragTo(app, 105 + 47, 120);
    expect(await place(app, 'Kid')).toEqual([130, 100]);
    expect((await lines(app)).some(l => l.x === 180)).toBe(true);
    await release(app);
    expect(await place(app, 'Kid')).toEqual([130, 100]);
  });

  test('with margins a pixel apart from a line it ends in line, never at the margin beside it', async ({ app }) => {
    // Big one pixel wider: its right margin is 23, the left margins 24 (the owner's own file has 47 and 48). In line
    // with Bottom, Top's left margin is 24; at 23 it would equal Big's right one.
    await collage(app, [60, 150], { big: { ...BIG, w: BIG.w + 1 } });
    await press(app, 160, 250);
    // the frame walked from 17 to 31, a pixel at a time: wherever it reaches 24 it goes there (where it sticks
    // depends on where it is, not on the side it came from)
    const seen: number[] = [];
    for (let x = 17; x <= 31; x++) {
      await dragTo(app, 160 + x - 60, 250);
      seen.push((await place(app, 'Top'))[0]);
    }
    expect(seen).toEqual(Array(15).fill(24));
    expect(await lines(app)).toContainEqual({ x: 24, from: 150, to: 516 });
    expect((await gaps(app)).some(g => g.axis === 'x' && g.from === 0)).toBe(false);
    await release(app);
    expect(await place(app, 'Top')).toEqual([24, 150]);
  });
});

/*
 * A row to put things by: 660 × 420, white; A (40, 40, 100 × 100) and B (170, 40, 100 × 100), 30 apart; C, 100 × 100,
 * the one moved, at `c`.
 */
async function row(app: Page, c: [number, number], more: (Box & { name: string })[] = []) {
  await app.evaluate(async ([c, more]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 660, height: 420, background: '#ffffff' });
    await pp.addLayer({ name: 'A', x: 40, y: 40, width: 100, height: 100, fill: 'rgb(220,40,40)' });
    await pp.addLayer({ name: 'B', x: 170, y: 40, width: 100, height: 100, fill: 'rgb(40,160,40)' });
    for (const m of more) await pp.addLayer({ name: m.name, x: m.x, y: m.y, width: m.w, height: m.h, fill: 'rgb(200,180,40)' });
    await pp.addLayer({ name: 'C', x: c[0], y: c[1], width: 100, height: 100, fill: 'rgb(40,40,220)' });
    await pp.setTool('move');
    pp.app.viewport.setZoom(1);
    await pp.settle();
  }, [c, more] as const);
}
const BLUE = [40, 40, 220, 255], CLEAR = [0, 0, 0, 0];
const own = async (app: Page, n: string, x: number, y: number) => pixel(app, x, y, (await layer(app, n)).id);

test.describe('Equal gaps and lines for whatever is moved', () => {
  test('a layer at the end of a row sticks at the row\'s spacing', async ({ app }) => {
    await row(app, [400, 200]);
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);   // C at 303, 42
    expect(await place(app, 'C')).toEqual([300, 40]);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    expect(await lines(app)).toEqual([{ y: 40, from: 40, to: 400 }, { y: 140, from: 40, to: 400 }]);
    expect(await pinkAt(app, 285, 90, 'x')).toBe(true);
    expect(await pinkAt(app, 155, 90, 'x')).toBe(true);
    await release(app);
    expect(await place(app, 'C')).toEqual([300, 40]);
  });

  test('a layer between two others sticks in the middle of the room between them', async ({ app }) => {
    await row(app, [400, 200], [{ name: 'D', x: 470, y: 40, w: 100, h: 100 }]);
    // between B (ends at 270) and D (begins at 470): 50 on each side at 320
    await press(app, 450, 250);
    await dragTo(app, 450 - 77, 250 - 158);   // C at 323, 42
    expect(await place(app, 'C')).toEqual([320, 40]);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 320, at: 90, size: 50 },
      { axis: 'x', from: 420, to: 470, at: 90, size: 50 },
    ]);
    await release(app);
  });

  test('the selected piece of a layer sticks as a layer does', async ({ app }) => {
    await row(app, [0, 0]);
    // C holds a blue square at 400, 200 on a layer as large as the picture; the square is selected with room around it
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'C')!;
      l.content.ensureCovers({ x: 0, y: 0, w: 660, h: 420 });
      l.content.ctx.clearRect(0, 0, 660, 420);
      l.touch();
      await pp.fillRect(l.id, { x: 400, y: 200, w: 100, h: 100 }, 'rgb(40,40,220)');
      await pp.select({ rect: [380, 180, 140, 140] });
    });
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);
    // (the piece's pixels are what sticks, not the selection's frame around them)
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    expect(await lines(app)).toEqual([{ y: 40, from: 40, to: 400 }, { y: 140, from: 40, to: 400 }]);
    await release(app);
    expect(await own(app, 'C', 300, 40)).toEqual(BLUE);
    expect(await own(app, 'C', 399, 139)).toEqual(BLUE);
    expect(await own(app, 'C', 299, 40)).toEqual(CLEAR);
    expect(await own(app, 'C', 300, 39)).toEqual(CLEAR);
    expect(await own(app, 'C', 450, 250)).toEqual(CLEAR);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 280, y: 20, w: 140, h: 140 });
    expect(await gaps(app)).toEqual([]);
  });

  test('several selected layers move as one object', async ({ app }) => {
    await row(app, [400, 200], [{ name: 'D', x: 400, y: 320, w: 60, h: 40 }]);
    // C (400, 200 … 500, 300) and D (400, 320 … 460, 360) together: a box 100 × 160
    await choose(app, 'C', 'D');
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);   // the box at 303, 42
    expect(await place(app, 'C')).toEqual([300, 40]);
    expect(await place(app, 'D')).toEqual([300, 160]);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    // (one line: the box's top; its bottom is level with nothing)
    expect(await lines(app)).toEqual([{ y: 40, from: 40, to: 400 }]);
    await release(app);
  });

  test('a group moves as one object', async ({ app }) => {
    await row(app, [400, 200], [{ name: 'D', x: 400, y: 320, w: 60, h: 40 }]);
    await choose(app, 'C', 'D');
    await app.evaluate(() => window.__photopane.run('groupLayers'));
    expect((await app.evaluate(() => window.__photopane.layers())).find(l => l.active)!.kind).toBe('group');
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);
    expect(await place(app, 'C')).toEqual([300, 40]);
    expect(await place(app, 'D')).toEqual([300, 160]);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    await release(app);
  });

  test('a layer lands on whole pixels where the line is half a pixel off', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 301, height: 200, background: '#ffffff' });
      await pp.addLayer({ name: 'C', x: 20, y: 20, width: 100, height: 60, fill: 'rgb(40,40,220)' });
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    // the picture's middle is at 150.5: the layer's middle comes as near as whole pixels allow
    await press(app, 70, 50);
    await dragTo(app, 70 + 78, 50 + 100);   // C at 98, 120
    const [x, y] = await place(app, 'C');
    expect([100, 101]).toContain(x);
    expect(y).toBe(120);
    expect(await lines(app)).toEqual([{ x: 150.5, from: 0, to: 200 }]);
    await release(app);
    expect(Number.isInteger((await place(app, 'C'))[0])).toBe(true);
  });

  test('a layer sticks to what a mask leaves of another layer, not to what it hides', async ({ app }) => {
    await row(app, [400, 200]);
    // B (170 … 270) is masked down to its right half (220 … 270)
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'B')!;
      const m = l.addMask(d.width, d.height);
      m.ctx.clearRect(170 - m.x, 40 - m.y, 50, 100);
      l.touch();
      pp.app.commit('cmd.addMask');
      await pp.settle();
    });
    // C's right edge near B's hidden left edge (170), under the row: it does not stick
    await press(app, 450, 250);
    await dragTo(app, 450 - 328, 250 + 2);   // C at 72, 202 … 172, 302
    expect(await place(app, 'C')).toEqual([72, 202]);
    expect(await lines(app)).toEqual([]);
    // near the edge the mask leaves (220): it sticks
    await dragTo(app, 450 - 278, 250 + 2);   // C at 122, 202 … 222, 302
    expect(await place(app, 'C')).toEqual([120, 202]);
    expect(await lines(app)).toEqual([{ x: 220, from: 40, to: 302 }]);
    await release(app);
  });

  test('a layer whose fill is transparent sticks nothing to it, unless its effects show', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'B')!;
      l.fillOpacity = 0;
      l.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    });
    // C's right edge near B's left edge (170), under the row: B shows nothing, so nothing to stick to
    await press(app, 450, 250);
    await dragTo(app, 450 - 328, 250 + 2);   // C at 72, 202 … 172, 302
    expect(await place(app, 'C')).toEqual([72, 202]);
    expect(await lines(app)).toEqual([]);
    await release(app);
    // with a stroke B shows its outline: it is there to stick to
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'B')!;
      l.effects.stroke[0].enabled = true;
      l.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    });
    await press(app, 122, 252);
    await dragTo(app, 122 + 1, 252);   // C at 73, 202 … 173, 302
    expect(await place(app, 'C')).toEqual([70, 202]);
    expect(await lines(app)).toContainEqual(expect.objectContaining({ x: 170 }));
    await release(app);
  });

  test('it sticks only where a hint says why: an equal margin that would not hold where it lands is not taken', async ({ app }) => {
    // Big's right margin is 47. C (462 wide) overlapping Big's left edge by 6 at x = 44 would be 3 from a left margin
    // of 47, but there it overlaps Big by 9, and Big is no neighbour whose margin it equals
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1000, height: 400, background: '#ffffff' });
      await pp.addLayer({ name: 'Big', x: 500, y: 0, width: 453, height: 400, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'Small', x: 60, y: 100, width: 100, height: 100, fill: 'rgb(40,160,40)' });
      await pp.addLayer({ name: 'C', x: 80, y: 100, width: 462, height: 200, fill: 'rgb(40,40,220)' });
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    await press(app, 300, 250);
    // C walked from 36 to 52: wherever it is not where the pointer put it, a line or a gap across says why
    for (let x = 36; x <= 52; x++) {
      await dragTo(app, 300 + x - 80, 250);
      const [cx] = await place(app, 'C');
      if (cx !== x) {
        const why = (await lines(app)).some(l => l.x !== undefined) || (await gaps(app)).some(g => g.axis === 'x');
        expect(why, `C at ${cx} for ${x}`).toBe(true);
      }
      if (x === 44) {
        // (its right edge on Big's left edge, 6 away; not at 47)
        expect(cx).toBe(38);
        expect(await lines(app)).toContainEqual({ x: 500, from: 0, to: 400 });
      }
    }
    await release(app);
  });

  test('an Alt-drag copies the selected piece once, and the copy sticks as the piece would', async ({ app }) => {
    await row(app, [0, 0]);
    const blue = async () => app.evaluate(id => {
      const px = window.__photopane.pixels({ layer: id }).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i + 2] === 220 && px[i + 3] === 255) n++;
      return n;
    }, (await layer(app, 'C')).id);
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'C')!;
      l.content.ensureCovers({ x: 0, y: 0, w: 660, h: 420 });
      l.content.ctx.clearRect(0, 0, 660, 420);
      l.touch();
      await pp.fillRect(l.id, { x: 400, y: 200, w: 100, h: 100 }, 'rgb(40,40,220)');
      await pp.select({ rect: [380, 180, 140, 140] });
    });
    expect(await blue()).toBe(10000);
    const steps = (await app.evaluate(() => window.__photopane.history())).index;
    await app.keyboard.down('Alt');
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    await release(app);
    await app.keyboard.up('Alt');
    // the copy at 300, 40; the original where it was; nothing else
    expect(await own(app, 'C', 300, 40)).toEqual(BLUE);
    expect(await own(app, 'C', 399, 139)).toEqual(BLUE);
    expect(await own(app, 'C', 299, 40)).toEqual(CLEAR);
    expect(await own(app, 'C', 400, 200)).toEqual(BLUE);
    expect(await own(app, 'C', 499, 299)).toEqual(BLUE);
    expect(await blue()).toBe(20000);
    expect((await app.evaluate(() => window.__photopane.history())).index).toBe(steps + 1);
    await app.evaluate(() => window.__photopane.undo());
    expect(await blue()).toBe(10000);
    expect(await own(app, 'C', 300, 40)).toEqual(CLEAR);
  });

  test('the selected part of a mask sticks as a layer does', async ({ app }) => {
    await row(app, [400, 200]);
    // C's mask shows C only within 400, 200 … 500, 300 (all of C); the mask is what is edited, the square selected
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'C')!;
      const m = l.addMask(d.width, d.height, 0);
      m.ctx.fillStyle = '#ffffff';
      m.ctx.fillRect(400 - m.x, 200 - m.y, 100, 100);
      l.touch();
      d.setActive(l); d.editMask = true;
      pp.app.commit('cmd.addMask');
      await pp.select({ rect: [400, 200, 100, 100] });
    });
    expect(await app.evaluate(() => window.__photopane.document().editMask)).toBe(true);
    const id = (await layer(app, 'C')).id;
    const mask = (x: number, y: number) => app.evaluate(([x, y, id]) => window.__photopane.maskValue(x, y, { layer: id }), [x, y, id] as const);
    expect(await mask(300, 40)).toBe(0);
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);   // the piece at 303, 42
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    expect(await lines(app)).toEqual([{ y: 40, from: 40, to: 400 }, { y: 140, from: 40, to: 400 }]);
    await release(app);
    expect(await mask(300, 40)).toBe(255);
    expect(await mask(399, 139)).toBe(255);
    expect(await mask(299, 40)).toBe(0);
    expect(await mask(300, 39)).toBe(0);
    // the layer's own pixels stayed
    expect(await own(app, 'C', 450, 250)).toEqual(BLUE);
  });
});

test.describe('Free Transform, selections, shapes and guides stick the same way', () => {
  test('Free Transform: a box moved at the end of a row sticks at the row\'s spacing; turned, to lines only', async ({ app }) => {
    await row(app, [400, 200]);
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    const corner = async () => (await app.evaluate(() => window.__photopane.transform()))!.quad[0];
    await press(app, 450, 250);
    await dragTo(app, 450 - 97, 250 - 158);
    expect(await corner()).toEqual([300, 40]);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 90, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    await release(app);
    expect(await gaps(app)).toEqual([]);

    // turned by 45°, the box's bounds are about 141 wide: moved back to the same place by its bounds' left edge, no
    // equal gap is offered (the gaps beside a turned box's corners say little); it still sticks to lines
    const angle = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'Angle' }) }).locator('input.num-input');
    await angle.fill('45');
    await angle.press('Enter');
    await settle(app);
    const bounds = async () => { const q = (await app.evaluate(() => window.__photopane.transform()))!.quad; const xs = q.map(p => p[0]), ys = q.map(p => p[1]); return { x: Math.min(...xs), y: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) }; };
    const b0 = await bounds();
    // dragged so that the bounds' left edge is 3 px right of 300 (the equal gap's place), away from every line
    await press(app, 350, 90);
    await dragTo(app, 350 + Math.round(303 - b0.x), 90 + 137);
    const b1 = await bounds();
    expect(Math.abs(b1.x - 303)).toBeLessThan(1);
    expect(await gaps(app)).toEqual([]);
    // on to where the bounds' top is 2 px under B's bottom (140): it sticks to that line
    await dragTo(app, 350 + Math.round(303 - b0.x), 90 + Math.round(142 - b0.y));
    const b2 = await bounds();
    expect(b2.y).toBeCloseTo(140, 3);
    expect((await lines(app)).some(l => l.y === 140)).toBe(true);
    await release(app);
    await app.keyboard.press('Escape');
  });

  test('a selection\'s outline dragged with a selection tool sticks to lines and equal gaps', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [400, 250, 80, 60] });
      await pp.setTool('marquee', { shape: 'rect', mode: 'new', feather: 0 });
    });
    const sel = async () => (await app.evaluate(() => window.__photopane.document())).selection;
    await press(app, 440, 280);
    await dragTo(app, 440 - 98, 280 - 207);   // the outline at 302, 43
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 70, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    expect(await lines(app)).toEqual([{ y: 40, from: 40, to: 380 }]);
    await release(app);
    expect(await sel()).toEqual({ x: 300, y: 40, w: 80, h: 60 });
    expect(await lines(app)).toEqual([]);
    // the layers stayed
    expect(await place(app, 'C')).toEqual([400, 200]);

    // with Ctrl held it moves freely
    await press(app, 340, 70);
    await app.keyboard.down('Control');
    await dragTo(app, 340 + 3, 70 + 2);
    await release(app);
    await app.keyboard.up('Control');
    expect(await sel()).toEqual({ x: 303, y: 42, w: 80, h: 60 });
  });

  test('a marquee and a shape being drawn stick by their edges to what the layers show', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(() => window.__photopane.setTool('marquee', { shape: 'rect', mode: 'new', feather: 0 }));
    // from near B's bottom right corner (270, 140) to near C's top left corner (400, 200)
    await press(app, 272, 143);
    await dragTo(app, 397, 198);
    expect(await lines(app)).toEqual([
      { x: 270, from: 40, to: 200 }, { x: 400, from: 140, to: 300 },
      { y: 140, from: 40, to: 400 }, { y: 200, from: 270, to: 500 },
    ]);
    expect(await pinkAt(app, 270, 100, 'y')).toBe(true);
    await release(app);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 270, y: 140, w: 130, h: 60 });
    expect(await lines(app)).toEqual([]);

    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select(null);
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'Background')!.id);
      // (a shape is filled with the foreground colour)
      await pp.setColors({ fg: [10, 200, 200] });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await press(app, 42, 203);
    await dragTo(app, 268, 298);
    expect(await lines(app)).toEqual([
      { x: 40, from: 40, to: 300 }, { x: 270, from: 40, to: 300 },
      { y: 200, from: 40, to: 500 }, { y: 300, from: 40, to: 500 },
    ]);
    await release(app);
    // the shape: 40, 200 … 270, 300
    expect((await pixel(app, 40, 200)).slice(0, 3)).toEqual([10, 200, 200]);
    expect((await pixel(app, 269, 299)).slice(0, 3)).toEqual([10, 200, 200]);
    expect((await pixel(app, 39, 200)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await pixel(app, 270, 250)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await pixel(app, 100, 300)).slice(0, 3)).toEqual([255, 255, 255]);
  });

  test('Transform Selection: the frame moved sticks as a layer does', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [400, 250, 80, 60] });
      await pp.run('transformSel');
    });
    await expect.poll(() => toolId(app)).toBe('transform');
    await press(app, 440, 280);
    await dragTo(app, 440 - 98, 280 - 207);   // the frame at 302, 43
    expect((await app.evaluate(() => window.__photopane.transform()))!.quad[0]).toEqual([300, 40]);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 270, to: 300, at: 70, size: 30 },
      { axis: 'x', from: 140, to: 170, at: 90, size: 30 },
    ]);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 300, y: 40, w: 80, h: 60 });
    expect(await place(app, 'C')).toEqual([400, 200]);
  });

  test('a text box being drawn sticks by its edges', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(() => window.__photopane.setTool('text'));
    await press(app, 272, 143);
    await dragTo(app, 397, 198);
    expect(await lines(app)).toEqual([
      { x: 270, from: 40, to: 200 }, { x: 400, from: 140, to: 300 },
      { y: 140, from: 40, to: 400 }, { y: 200, from: 270, to: 500 },
    ]);
    await release(app);
    expect(await lines(app)).toEqual([]);
    const made = await app.evaluate(() => { const t = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!; return { x: t.ax, y: t.ay, box: t.box }; });
    expect(made).toEqual({ x: 270, y: 140, box: { w: 130, h: 60 } });
    await app.keyboard.press('Escape');
  });

  // (the drag was told a box or a click by its stuck end: drawn as a box, it made a line of text)
  test('a short text box drawn between two guides is a box, as it was drawn', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.doc!.guides.v.push(100, 111);
      pp.app.viewport.setZoom(1);
      await pp.setTool('text');
      await pp.settle();
    });
    // 12 px from the press; its two ends stick to the guides, 11 px apart, though the end is now 6.3 px from the press
    await press(app, 105, 100);
    await dragTo(app, 117, 102);
    expect(await lines(app)).toContainEqual(expect.objectContaining({ x: 111 }));
    await release(app);
    const made = await app.evaluate(() => { const t = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!; return { x: t.ax, y: t.ay, w: t.box?.w }; });
    expect(made).toEqual({ x: 100, y: 100, w: 11 });
    await app.keyboard.press('Escape');
  });

  // (Ctrl pressed or let go took effect only when the mouse next moved)
  test('Ctrl pressed or let go while an outline, a frame, a shape or a text box is dragged takes effect at once', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [400, 250, 80, 60] });
      await pp.setTool('marquee', { shape: 'rect', mode: 'new', feather: 0 });
    });
    const offset = () => app.evaluate(() => window.__photopane.app.selOffset);
    // the selection's outline: stuck at 300, 40; with Ctrl where the pointer has taken it, 302, 43
    await press(app, 440, 280);
    await dragTo(app, 440 - 98, 280 - 207);
    expect(await offset()).toEqual({ x: -100, y: -210 });
    await app.keyboard.down('Control');
    await expect.poll(offset).toEqual({ x: -98, y: -207 });
    expect(await lines(app)).toEqual([]);
    await app.keyboard.up('Control');
    await expect.poll(offset).toEqual({ x: -100, y: -210 });
    expect((await lines(app)).length).toBeGreaterThan(0);
    await app.keyboard.down('Control');
    await release(app);
    await app.keyboard.up('Control');
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 302, y: 43, w: 80, h: 60 });

    // a marquee drawn from near B's bottom right corner to near C's top left corner: let go with Ctrl held, its
    // end is where the pointer is (its start stuck at the press, Ctrl not held then)
    await app.evaluate(() => window.__photopane.select(null));
    const four = [
      { x: 270, from: 40, to: 200 }, { x: 400, from: 140, to: 300 },
      { y: 140, from: 40, to: 400 }, { y: 200, from: 270, to: 500 },
    ];
    await press(app, 272, 143);
    await dragTo(app, 397, 198);
    expect(await lines(app)).toEqual(four);
    await app.keyboard.down('Control');
    await expect.poll(() => lines(app)).toEqual([]);
    await app.keyboard.up('Control');
    await expect.poll(() => lines(app)).toEqual(four);
    await app.keyboard.down('Control');
    await release(app);
    await app.keyboard.up('Control');
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 270, y: 140, w: 127, h: 58 });

    // the same with a text box
    await app.evaluate(async () => { const pp = window.__photopane; await pp.select(null); await pp.setTool('text'); });
    await press(app, 272, 143);
    await dragTo(app, 397, 198);
    expect(await lines(app)).toEqual(four);
    await app.keyboard.down('Control');
    await expect.poll(() => lines(app)).toEqual([]);
    await app.keyboard.up('Control');
    await expect.poll(() => lines(app)).toEqual(four);
    await app.keyboard.down('Control');
    await release(app);
    await app.keyboard.up('Control');
    const made = await app.evaluate(() => { const t = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!; return { x: t.ax, y: t.ay, box: t.box }; });
    expect([made.x, made.y]).toEqual([270, 140]);
    // (where the pointer is, give or take the half pixel its place can be off by in WebKit)
    expect(Math.abs(made.box!.w - 127)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(made.box!.h - 58)).toBeLessThanOrEqual(0.5);
    await app.keyboard.press('Escape');

    // and a shape: from near A's left edge and C's top to near B's right edge and C's bottom
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'Background')!.id);
      await pp.setColors({ fg: [10, 200, 200] });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await press(app, 42, 203);
    await dragTo(app, 268, 298);
    expect((await lines(app)).length).toBe(4);
    await app.keyboard.down('Control');
    await expect.poll(() => lines(app)).toEqual([]);
    await app.keyboard.up('Control');
    await expect.poll(async () => (await lines(app)).length).toBe(4);
    await app.keyboard.down('Control');
    await release(app);
    await app.keyboard.up('Control');
    // 40, 200 … 268, 298 (its far edge soft in WebKit, the pointer half a pixel off)
    expect((await pixel(app, 40, 200)).slice(0, 3)).toEqual([10, 200, 200]);
    expect((await pixel(app, 266, 296)).slice(0, 3)).toEqual([10, 200, 200]);
    expect((await pixel(app, 269, 250)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await pixel(app, 100, 299)).slice(0, 3)).toEqual([255, 255, 255]);
  });

  test('a guide pulled out of a ruler sticks to the edges of what the layers show', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(async () => { const pp = window.__photopane; if (!pp.app.settings.rulers) await pp.run('rulers'); pp.app.viewport.setZoom(1); await pp.settle(); });
    const guides = async () => (await app.evaluate(() => window.__photopane.document())).guides;
    const v = await app.evaluate(() => { const r = window.__photopane.app.viewport.el.getBoundingClientRect(); return { left: r.left, top: r.top }; });
    // out of the left ruler, to 2 px left of C's left edge (400)
    const to = await at(app, 398, 250);
    await app.mouse.move(v.left + 8, to.y);
    await app.mouse.down();
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await settle(app);
    expect((await guides()).v).toEqual([400]);
    expect(await lines(app)).toEqual([{ x: 400 }]);
    await release(app);
    expect((await guides()).v).toEqual([400]);
    expect(await lines(app)).toEqual([]);
    // away from everything it stays under the pointer; with Ctrl it does not stick
    const far = await at(app, 313, 250);
    await app.mouse.move(v.left + 8, far.y);
    await app.mouse.down();
    await app.mouse.move(far.x, far.y, { steps: 6 });
    await release(app);
    expect((await guides()).v).toEqual([400, 313]);
    const near = await at(app, 272, 250);   // 2 px right of B's right edge (270)
    await app.mouse.move(v.left + 8, near.y);
    await app.mouse.down();
    await app.keyboard.down('Control');
    await app.mouse.move(near.x, near.y, { steps: 6 });
    await release(app);
    await app.keyboard.up('Control');
    expect((await guides()).v).toEqual([400, 313, 272]);
    // an existing guide taken with the Move tool and dragged near B's middle (220) sticks to it
    const from = await at(app, 313, 300), mid = await at(app, 218, 300);
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(mid.x, mid.y, { steps: 6 });
    await release(app);
    expect((await guides()).v).toEqual([400, 220, 272]);
  });
  test('a marquee and a shape drawn with Ctrl held stick to nothing', async ({ app }) => {
    await row(app, [400, 200]);
    await app.evaluate(() => window.__photopane.setTool('marquee', { shape: 'rect', mode: 'new', feather: 0 }));
    // (the same points as above, where without Ctrl they stick to 270, 140 and 400, 200)
    await app.keyboard.down('Control');
    await press(app, 272, 143);
    await dragTo(app, 397, 198);
    expect(await lines(app)).toEqual([]);
    await release(app);
    await app.keyboard.up('Control');
    const sel = (await app.evaluate(() => window.__photopane.document())).selection!;
    expect(Math.abs(sel.x - 272)).toBeLessThanOrEqual(1);
    expect(Math.abs(sel.y - 143)).toBeLessThanOrEqual(1);
    expect(Math.abs(sel.x + sel.w - 397)).toBeLessThanOrEqual(1);
    expect(Math.abs(sel.y + sel.h - 198)).toBeLessThanOrEqual(1);

    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select(null);
      await pp.setActiveLayer(pp.layers().find(l => l.name === 'Background')!.id);
      // (a shape is filled with the foreground colour)
      await pp.setColors({ fg: [10, 200, 200] });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await app.keyboard.down('Control');
    await press(app, 44, 205);
    await dragTo(app, 266, 296);
    expect(await lines(app)).toEqual([]);
    await release(app);
    await app.keyboard.up('Control');
    // the shape where it was drawn (44, 205 … 266, 296), not stuck to 40, 200 … 270, 300
    expect((await pixel(app, 47, 208)).slice(0, 3)).toEqual([10, 200, 200]);
    expect((await pixel(app, 263, 293)).slice(0, 3)).toEqual([10, 200, 200]);
    expect((await pixel(app, 41, 202)).slice(0, 3)).toEqual([255, 255, 255]);
    expect((await pixel(app, 268, 298)).slice(0, 3)).toEqual([255, 255, 255]);
  });

  test('Free Transform with Keep proportions: a side handle sticks where its gap equals the gap on the other side', async ({ app }) => {
    // A, C and B in a row: C is 100 from A and 200 from B; its right side dragged to 100 from B
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1000, height: 600, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 180, y: 240, width: 120, height: 120, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', x: 720, y: 240, width: 120, height: 120, fill: 'rgb(40,160,40)' });
      await pp.addLayer({ name: 'C', x: 400, y: 240, width: 120, height: 120, fill: 'rgb(40,40,220)' });
      pp.app.settings.transformKeepRatio = true;
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await press(app, 520, 300);
    await dragTo(app, 617, 300);   // its right side 3 short of 620
    const state = (await app.evaluate(() => window.__photopane.transform()))!;
    // 220 wide, and as tall (proportions kept)
    expect(state.aff!.sx).toBeCloseTo(220 / 120, 6);
    expect(state.aff!.sy).toBeCloseTo(220 / 120, 6);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 300, to: 400, at: 300, size: 100 },
      { axis: 'x', from: 620, to: 720, at: 300, size: 100 },
    ]);
    expect(await pinkAt(app, 670, 300, 'x')).toBe(true);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await settle(app);
    expect((await pixel(app, 618, 300)).slice(0, 3)).toEqual([40, 40, 220]);
    expect((await pixel(app, 622, 300)).slice(0, 3)).toEqual([255, 255, 255]);
  });

  test('Free Transform with Keep proportions: a side never sticks by a gap that is gone once the box is scaled', async ({ app }) => {
    // A and B are 40 apart; C, up and to the right, faces M's right side across 3 px only. M's right side 40 from C
    // (at 590) is an equal gap, but scaled in proportion M's top comes down past C's bottom, and C faces it no more.
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1000, height: 600, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 100, y: 200, width: 100, height: 100, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', x: 240, y: 200, width: 100, height: 100, fill: 'rgb(40,160,40)' });
      await pp.addLayer({ name: 'C', x: 630, y: 60, width: 100, height: 43, fill: 'rgb(200,180,40)' });
      await pp.addLayer({ name: 'M', x: 400, y: 100, width: 200, height: 200, fill: 'rgb(40,40,220)' });
      pp.app.settings.transformKeepRatio = true;
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    const right = async () => Math.max(...(await app.evaluate(() => window.__photopane.transform()))!.quad.map(p => p[0]));
    await press(app, 600, 200);
    // the right side walked left from 599 to 585: it goes with the pointer, or sticks where a hint says why, and never
    // back to the right (where the pointer is: within a screen pixel, as the browser puts the mouse)
    let last = Infinity;
    for (let x = 599; x >= 585; x--) {
      await dragTo(app, x, 200);
      const r = await right();
      expect(r, `pointer at ${x}`).toBeLessThanOrEqual(last + 1e-6);
      last = r;
      if (Math.abs(r - x) > 0.6) {
        const why = (await lines(app)).some(l => l.x !== undefined) || (await gaps(app)).some(g => g.axis === 'x');
        expect(why, `side at ${r} for ${x}`).toBe(true);
      }
    }
    await dragTo(app, 596, 200);
    // (not at 590, where the gap would be: free, with nothing shown)
    expect(Math.abs(await right() - 596)).toBeLessThan(0.6);
    expect(await gaps(app)).toEqual([]);
    await release(app);
    await app.keyboard.press('Escape');
  });

  test('Free Transform: a corner distorted sticks to the edges of what the layers show; Ctrl held frees it', async ({ app }) => {
    await row(app, [400, 200]);
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    const corner = async (i: number) => (await app.evaluate(() => window.__photopane.transform()))!.quad[i];
    // the top left corner taken with Ctrl (a distort), Ctrl let go: near B's bottom right corner (270, 140) it sticks there
    await app.keyboard.down('Control');
    await press(app, 400, 200);
    await app.keyboard.up('Control');
    await dragTo(app, 272, 143);
    expect(await corner(0)).toEqual([270, 140]);
    const shown = await lines(app);
    expect(shown.some(l => l.x === 270)).toBe(true);
    expect(shown.some(l => l.y === 140)).toBe(true);
    // Ctrl held again: where the pointer is
    await app.keyboard.down('Control');
    await dragTo(app, 273, 144);
    const [fx, fy] = await corner(0);
    expect(Math.abs(fx - 273)).toBeLessThan(1);
    expect(Math.abs(fy - 144)).toBeLessThan(1);
    expect(await lines(app)).toEqual([]);
    await release(app);
    await app.keyboard.up('Control');
    // in Distort mode a corner sticks with no key held: the top left one near A's right edge at 140 and B's top at 40
    // sticks to both; near A's middle (90) it does not — an object's middle is no place for a corner. (The corner is
    // the top left one: the bottom right one taken there crossed the box, and a drag no longer goes there.)
    await app.evaluate(() => (window.__photopane.app.tool as unknown as { setMode(m: string): void }).setMode('distort'));
    await press(app, fx, fy);
    await dragTo(app, 143, 43);
    expect(await corner(0)).toEqual([140, 40]);
    await dragTo(app, 92, 220);
    const [mx] = await corner(0);
    expect(Math.abs(mx - 92)).toBeLessThan(1);
    await release(app);
    await app.keyboard.press('Escape');
  });

  // (it was shown stuck to the edge while the pointer was past it, then taken away when let go there)
  test('a guide dragged just past the picture\'s edge is shown there, not stuck to the edge, and taken away; one outside the picture only clicked stays', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 900, height: 300, background: '#ffffff' });
      await pp.setTool('move');
      if (!pp.app.settings.rulers) await pp.run('rulers');
      const d = pp.app.doc!;
      // (950: outside the picture, as a PSD may have it)
      d.guides.v.push(240, 950);
      pp.app.viewport.setZoom(0.5);
      pp.app.update('all');
      await pp.settle();
    });
    const guides = async () => (await app.evaluate(() => window.__photopane.document())).guides.v;
    const lines = () => app.evaluate(() => window.__photopane.snapLines());
    /** The first guide is past the right edge, where the pointer is (a picture pixel is half a screen pixel here). */
    const outOfPicture = async () => { const [g, ...rest] = await guides(); return g > 900 && g <= 905 && rest.every(r => r === 950); };
    // 240 dragged to 4 px past the right edge: near enough to stick to the edge (900), but the pointer is outside, so
    // it does not: it is drawn where it is, and let go there it is removed
    let a = await at(app, 240, 150), b = await at(app, 904, 150);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 6 });
    await settle(app);
    expect(await outOfPicture()).toBe(true);
    expect(await lines()).toEqual([]);
    // back 4 px inside the edge, it sticks to it; past it again, it does not
    b = await at(app, 896, 150);
    await app.mouse.move(b.x, b.y, { steps: 3 });
    await settle(app);
    expect(await guides()).toEqual([900, 950]);
    expect(await lines()).toEqual([{ x: 900 }]);
    b = await at(app, 904, 150);
    await app.mouse.move(b.x, b.y, { steps: 3 });
    await settle(app);
    expect(await outOfPicture()).toBe(true);
    expect(await lines()).toEqual([]);
    await release(app);
    expect(await guides()).toEqual([950]);
    // the one outside, clicked: it stays
    a = await at(app, 950, 150);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await release(app);
    expect(await guides()).toEqual([950]);
    // dragged inside, to 4 px short of the edge: it sticks there and stays
    b = await at(app, 896, 150);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 6 });
    await release(app);
    expect(await guides()).toEqual([900]);
    // now on the edge: dragged 6 px past it, it goes with the pointer, out of the picture, and let go there is removed
    a = await at(app, 900, 150); b = await at(app, 906, 150);
    await app.mouse.move(a.x, a.y);
    await app.mouse.down();
    await app.mouse.move(b.x, b.y, { steps: 6 });
    await settle(app);
    const [g] = await guides();
    expect(g).toBeGreaterThan(904);
    expect(g).toBeLessThanOrEqual(907);
    await release(app);
    expect(await guides()).toEqual([]);
  });

  // (turned a quarter, the box was offered a gap of 15.5 on each side, and Enter, which puts it on whole pixels, made
  // them 15 and 16)
  test('Free Transform turned a quarter: the box moved keeps to whole pixels, and Enter makes what it shows', async ({ app }) => {
    /** A 500 × 400 picture: A and B, 60 × 100 at y 100, A from 40, B from `b`; C, 100 × 60, at (300, 280), turned a quarter. */
    const scene = async (b: number) => {
      await app.evaluate(async b => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 500, height: 400, background: '#ffffff' });
        await pp.addLayer({ name: 'A', x: 40, y: 100, width: 60, height: 100, fill: 'rgb(220,40,40)' });
        await pp.addLayer({ name: 'B', x: b, y: 100, width: 60, height: 100, fill: 'rgb(40,160,40)' });
        await pp.addLayer({ name: 'C', x: 300, y: 280, width: 100, height: 60, fill: 'rgb(40,40,220)' });
        await pp.setTool('move');
        pp.app.viewport.setZoom(1);
        await pp.settle();
      }, b);
      await app.keyboard.press('Control+t');
      await expect.poll(() => toolId(app)).toBe('transform');
      const angle = app.locator('.optionsbar .num-field', { has: app.locator('.num-label', { hasText: 'Angle' }) }).locator('input.num-input');
      await angle.fill('90');
      await angle.press('Enter');
      await settle(app);
    };
    const bounds = async () => { const q = (await app.evaluate(() => window.__photopane.transform()))!.quad; const xs = q.map(p => p[0]), ys = q.map(p => p[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; };
    const made = async () => { await app.keyboard.press('Enter'); await expect.poll(() => toolId(app)).not.toBe('transform'); await settle(app); return layerContent(app, (await layer(app, 'C')).id); };

    // B at 191: the room between A and B is 31 wider than the box, no whole pixel has equal gaps. The box (60 × 100,
    // from 320, 260) dragged so its left edge is at 116, its top at 100
    await scene(191);
    expect(await bounds()).toEqual({ x: 320, y: 260, w: 60, h: 100 });
    await press(app, 350, 310);
    await dragTo(app, 350 - 204, 310 - 160);
    const b = await bounds();
    expect(b.x).toBeCloseTo(116, 6);
    expect(b.y).toBeCloseTo(100, 6);
    expect((await gaps(app)).filter(g => g.axis === 'x')).toEqual([]);
    await release(app);
    let c = await made();
    expect([c.x, c.y, c.w, c.h]).toEqual([116, 100, 60, 100]);

    // B at 192: 16 on each side, at 116; dragged to 2 px short of it, it sticks there, and Enter keeps it
    await scene(192);
    await press(app, 350, 310);
    await dragTo(app, 350 - 206, 310 - 160);
    expect((await bounds()).x).toBeCloseTo(116, 6);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 100, to: 116, at: 150, size: 16 },
      { axis: 'x', from: 176, to: 192, at: 150, size: 16 },
    ]);
    await release(app);
    c = await made();
    expect([c.x, c.y, c.w, c.h]).toEqual([116, 100, 60, 100]);
  });

  // (one layer of the group reached past the mask's canvas, and the mask cut none of them)
  test('a guide does not stick to a layer of a group that the group\'s mask hides, though another layer reaches past the mask', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 100, y: 80, width: 60, height: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', x: 370, y: 80, width: 40, height: 40, fill: 'rgb(40,160,40)' });
      pp.app.settings.snap = true;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    await choose(app, 'A', 'B');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.run('groupLayers');
      // the group's mask hides the picture's left 350 pixels: all of A
      await pp.select({ rect: [0, 0, 350, 300] });
      await pp.run('maskHideSel');
      await pp.select(null);
      pp.app.doc!.editMask = false;
      await pp.setTool('move');
      pp.app.update('all');
      await pp.settle();
    });
    expect(await app.evaluate(() => window.__photopane.maskValue(130, 100))).toBe(0);
    const guides = async () => (await app.evaluate(() => window.__photopane.document())).guides.v;
    const v = await app.evaluate(() => { const r = window.__photopane.app.viewport.el.getBoundingClientRect(); return { left: r.left, top: r.top }; });
    /** A guide pulled out of the left ruler to x. */
    const pull = async (x: number) => {
      const to = await at(app, x, 200);
      await app.mouse.move(v.left + 8, to.y);
      await app.mouse.down();
      await app.mouse.move(to.x, to.y, { steps: 6 });
      await release(app);
    };
    // 4 px right of A's hidden left edge (100): it stays where it is let go
    await pull(104);
    expect(await guides()).toEqual([104]);
    // 2 px right of B's left edge (370), which is seen: it sticks there
    await pull(372);
    expect(await guides()).toEqual([104, 370]);
  });

  // (the mask revealed all around the hole, and the box around all it revealed took A in)
  test('a guide does not stick to a layer of a group hidden by a hole inside the group\'s mask', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 100, y: 80, width: 60, height: 40, fill: 'rgb(220,40,40)' });
      await pp.addLayer({ name: 'B', x: 250, y: 80, width: 40, height: 40, fill: 'rgb(40,160,40)' });
      pp.app.settings.snap = true;
      if (!pp.app.settings.rulers) await pp.run('rulers');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    await choose(app, 'A', 'B');
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.run('groupLayers');
      // a hole in the group's mask over all of A; around it the mask shows the group
      await pp.select({ rect: [90, 70, 80, 60] });
      await pp.run('maskHideSel');
      await pp.select(null);
      pp.app.doc!.editMask = false;
      await pp.setTool('move');
      pp.app.update('all');
      await pp.settle();
    });
    expect(await app.evaluate(() => window.__photopane.maskValue(130, 100))).toBe(0);
    expect(await app.evaluate(() => window.__photopane.maskValue(200, 100))).toBe(255);
    const guides = async () => (await app.evaluate(() => window.__photopane.document())).guides.v;
    const v = await app.evaluate(() => { const r = window.__photopane.app.viewport.el.getBoundingClientRect(); return { left: r.left, top: r.top }; });
    const pull = async (x: number) => {
      const to = await at(app, x, 200);
      await app.mouse.move(v.left + 8, to.y);
      await app.mouse.down();
      await app.mouse.move(to.x, to.y, { steps: 6 });
      await release(app);
    };
    // 4 px right of A's hidden left edge (100): it stays where it is let go
    await pull(104);
    expect(await guides()).toEqual([104]);
    // 2 px right of B's left edge (250), which is seen: it sticks there
    await pull(252);
    expect(await guides()).toEqual([104, 250]);
  });

  // (the box was shown and stuck 4 px wide, and made 10 px wide)
  test('a narrow text box drawn between guides is shown, stuck and made at the size it will have', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.doc!.guides.v.push(100, 104);
      pp.app.viewport.setZoom(2);
      await pp.setTool('text');
      await pp.settle();
    });
    // from the left guide to the right one, tall: the box is 10 px wide at the least
    await press(app, 101, 100);
    await dragTo(app, 103, 180);
    const shown = (await lines(app)).filter(l => l.x !== undefined).map(l => l.x);
    expect(shown).toContain(100);
    expect(shown).not.toContain(104);
    // the dashed outline drawn along the box's right side, at 110, not at the guide at 104
    const dashed = (x: number) => app.evaluate(([x]) => {
      const pp = window.__photopane, k = Math.round(pp.dpr());
      let n = 0;
      for (let y = 120; y < 170; y++) for (let d = -k; d <= k; d++) { const c = pp.overlayPixel(x, y, d); if (c[0] > 200 && c[1] > 200 && c[2] > 200 && c[3] > 100) { n++; break; } }
      return n;
    }, [x] as const);
    expect(await dashed(110)).toBeGreaterThan(20);
    expect(await dashed(104)).toBe(0);
    await release(app);
    const made = await app.evaluate(() => { const t = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!; return { x: t.ax, y: t.ay, box: t.box }; });
    expect(made).toEqual({ x: 100, y: 100, box: { w: 10, h: 80 } });
    await app.keyboard.press('Escape');
  });
});

test.describe('A narrow frame or shape across an edge, and a guide with Ctrl', () => {
  /** A white 400 × 400 picture at 100 %, a box 60 × 100 at 100, 70 on it, a selection elsewhere. */
  async function boxPicture(app: Page) {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 400, background: '#ffffff' });
      await pp.addLayer({ name: 'Box', x: 100, y: 70, width: 60, height: 100, fill: 'rgb(40,40,220)' });
      pp.app.viewport.setZoom(1);
      await pp.select({ rect: [250, 250, 60, 60] });
      await pp.settle();
    });
  }
  /** The drag from 96, 90 to 104, 130: across the box's left edge (100), both its sides within reach of it. */
  async function across(app: Page) {
    await press(app, 96, 90);
    await dragTo(app, 104, 130);
    await release(app);
  }
  const steps = (app: Page) => app.evaluate(() => window.__photopane.history().steps);

  // (both sides stuck to the edge: the frame was 0 wide, the selection was cleared, and the shape an empty layer)
  // (each case on a picture of its own: what an earlier case drew, at 96 and 104, would be a place to stick to)
  test('a marquee and a shape drawn across a layer\'s edge are drawn as dragged, not squeezed to nothing', async ({ app }) => {
    for (const shape of ['rect', 'ellipse'] as const) {
      await boxPicture(app);
      await app.evaluate(shape => window.__photopane.setTool('marquee', { shape, mode: 'new', feather: 0 }), shape);
      const before = (await steps(app)).length;
      await across(app);
      const sel = (await app.evaluate(() => window.__photopane.document())).selection;
      expect(sel, shape).not.toBeNull();
      expect(Math.abs(sel!.x - 96) <= 1 && Math.abs(sel!.x + sel!.w - 104) <= 1 && sel!.y === 90 && sel!.h === 40, `${shape}: ${JSON.stringify(sel)}`).toBe(true);
      expect((await steps(app)).slice(before), shape).toEqual(['h.select']);
    }

    for (const kind of ['rect', 'ellipse', 'triangle'] as const) {
      await boxPicture(app);
      await app.evaluate(async kind => {
        const pp = window.__photopane;
        await pp.select(null);
        await pp.setColors({ fg: [10, 200, 200] });
        await pp.setTool('shape', { kind, fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
      }, kind);
      const before = (await steps(app)).length;
      await across(app);
      expect((await steps(app)).slice(before), kind).toEqual(['tool.shape']);
      // the new layer has the shape in it: filled between x = 96 and 104
      const shown = await app.evaluate(() => {
        // (a layer's pixels as they lie in the picture)
        const pp = window.__photopane, ls = pp.layers(), p = pp.pixels({ layer: ls[ls.length - 1].id });
        let n = 0, x0 = Infinity, x1 = -Infinity;
        for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) if (p.data[(y * p.width + x) * 4 + 3] > 128) { n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
        return { n, x0, x1 };
      });
      expect(shown.n, kind).toBeGreaterThan(kind === 'rect' ? 240 : 120);
      expect(shown.x0 >= 95 && shown.x1 <= 104, `${kind}: ${JSON.stringify(shown)}`).toBe(true);
    }
  });

  test('a guide being dragged: Ctrl pressed without moving frees it at once, and it stays where the pointer is let go', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 400, background: '#ffffff' });
      if (!pp.app.settings.rulers) await pp.run('rulers');
      await pp.setTool('move');
      pp.app.viewport.setZoom(1);
      await pp.settle();
    });
    const guides = async () => (await app.evaluate(() => window.__photopane.document())).guides.v;
    const v = await app.evaluate(() => { const r = window.__photopane.app.viewport.el.getBoundingClientRect(); return { left: r.left, top: r.top }; });
    // pulled out of the left ruler to 196: it sticks to the picture's middle (200)
    const to = await at(app, 196, 250);
    const pull = async () => {
      await app.mouse.move(v.left + 8, to.y);
      await app.mouse.down();
      await app.mouse.move(to.x, to.y, { steps: 6 });
      await settle(app);
    };
    await pull();
    expect(await guides()).toEqual([200]);
    expect(await lines(app)).toEqual([{ x: 200 }]);
    // Ctrl pressed, the mouse still: under the pointer, no line
    await app.keyboard.down('Control');
    await settle(app);
    expect(await guides()).toEqual([196]);
    expect(await lines(app)).toEqual([]);
    // let go with Ctrl held: it stays there
    await release(app);
    await app.keyboard.up('Control');
    await settle(app);
    expect(await guides()).toEqual([196]);

    // another one: Ctrl pressed and let go again, the mouse still, it sticks again at once
    await pull();
    expect(await guides()).toEqual([196, 200]);
    await app.keyboard.down('Control');
    await settle(app);
    expect(await guides()).toEqual([196, 196]);
    await app.keyboard.up('Control');
    await settle(app);
    expect(await guides()).toEqual([196, 200]);
    expect(await lines(app)).toEqual([{ x: 200 }]);
    await release(app);
    expect(await guides()).toEqual([196, 200]);

    // Ctrl that changed with no key or move reaching the page (pressed while another window had the keys): the
    // guide goes where the release says, freely
    await pull();
    expect(await guides()).toEqual([196, 200, 200]);
    await app.evaluate(([x, y]) => {
      const ov = (window.__photopane.app.viewport as any).overlay as HTMLCanvasElement;
      ov.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y, button: 0, buttons: 0, ctrlKey: true, pointerId: 1, pointerType: 'mouse' }));
    }, [to.x, to.y] as const);
    await settle(app);
    expect(await guides()).toEqual([196, 200, 196]);
    expect(await lines(app)).toEqual([]);
    // (the real button let go afterwards: the drag is over already, nothing changes)
    await release(app);
    expect(await guides()).toEqual([196, 200, 196]);
  });
});

// (every layer is asked for its box when what things stick to is found: on a big picture with masked layers that took
// seconds, and it was done on every press of these tools, and on Ctrl+T with View → Snap off)
test.describe('What things stick to is found only when something is dragged', () => {
  const scenes = (app: Page) => app.evaluate(() => window.__photopane.snapScenes());

  test('a click with the selection tools, the Shape and the Type tools reads no layer; a drag reads them once, and sticks', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 100, y: 100, width: 100, height: 60, fill: '#cc3333' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.select({ rect: [20, 20, 60, 60] });
      pp.app.commit('h.select');
      await pp.settle();
    });
    const click = async (tool: string, x: number, y: number) => {
      await app.evaluate(t => window.__photopane.setTool(t), tool);
      const p = await at(app, x, y);
      await app.mouse.move(p.x, p.y);
      await app.mouse.down();
      await settle(app);
      await app.mouse.up();
      await settle(app);
    };
    const n = await scenes(app);
    // inside the selection with the Lasso and the Marquee (the outline is not moved), then the Shape tool
    await click('lasso', 50, 50);
    await click('marquee', 50, 50);
    await click('shape', 300, 250);
    expect(await scenes(app)).toBe(n);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 20, y: 20, w: 60, h: 60 });
    // the Marquee outside the selection: deselects
    await click('marquee', 300, 250);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toBeNull();
    // the Type tool: a line of text begun where it is clicked
    await click('text', 300, 250);
    await app.keyboard.press('Escape');
    expect(await scenes(app)).toBe(n);
    // a frame drawn from 2 px off A's corner: found once, and the frame's corner sticks to A's
    await app.evaluate(() => window.__photopane.setTool('marquee'));
    await press(app, 102, 98);
    await dragTo(app, 150, 140);
    await release(app);
    expect(await scenes(app)).toBe(n + 1);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 100, y: 100, w: 50, h: 40 });
  });

  test('Free Transform with View → Snap off reads no layer; Snap turned on meanwhile, the box sticks by what the layer shows', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1000, height: 400, background: '#ffffff' });
      // A: 100 … 300, its left half (100 … 200) hidden by its mask
      await pp.addLayer({ name: 'A', x: 100, y: 120, width: 200, height: 100, fill: '#cc3333' });
      const d = pp.app.doc!, l = d.layers.find(x => x.name === 'A')!;
      const m = l.addMask(d.width, d.height);
      m.ctx.clearRect(100 - m.x, 120 - m.y, 100, 100);
      l.touch();
      pp.app.commit('cmd.addMask');
      d.guides.v.push(403);
      pp.app.settings.snap = false;
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
    });
    const n = await scenes(app);
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    expect(await scenes(app)).toBe(n);
    await app.evaluate(() => { window.__photopane.app.settings.snap = true; });
    // dragged 150 px right: what A shows (350 … 450) has its middle 3 px from the guide; the box around all of A's
    // pixels (250 … 450) has nothing near it
    await press(app, 250, 170);
    await dragTo(app, 400, 170);
    expect(await lines(app)).toContainEqual(expect.objectContaining({ x: 403 }));
    await release(app);
    expect((await app.evaluate(() => window.__photopane.transform()!)).quad[0]).toEqual([253, 120]);
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
  });

  test('a click that wobbles a little is a click: it reads no layer, and does what a click does', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 100, y: 100, width: 100, height: 60, fill: '#cc3333' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.select({ rect: [20, 20, 60, 60] });
      pp.app.commit('h.select');
      await pp.settle();
    });
    // pressed, nudged by (dx, dy) screen pixels, back to 1 px right of the press, let go: each time within what the tool
    // still takes for a click (a frame under a pixel one way, a shape under 2 pixels, a text box under 8 pixels)
    const wobble = async (tool: string, x: number, y: number, dx: number, dy: number) => {
      await app.evaluate(t => window.__photopane.setTool(t), tool);
      const p = await at(app, x, y);
      await app.mouse.move(p.x, p.y);
      await app.mouse.down();
      await app.mouse.move(p.x + dx, p.y + dy);
      await app.mouse.move(p.x + 1, p.y);
      await settle(app);
      await app.mouse.up();
      await settle(app);
    };
    const steps = () => app.evaluate(() => window.__photopane.history().index);
    const n = await scenes(app);
    // inside the selection with the selection tools, wobbled under 3 screen pixels: the outline does not move
    // (it moved, a step in History)
    const h0 = await steps();
    for (const tool of ['marquee', 'lasso', 'wand']) await wobble(tool, 50, 50, 2, 2);
    expect(await steps()).toBe(h0);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 20, y: 20, w: 60, h: 60 });
    // the Marquee outside the selection: deselects
    await wobble('marquee', 300, 250, 2, 0);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toBeNull();
    // the Shape tool: draws nothing
    const h = await steps();
    await wobble('shape', 300, 250, 1, 1);
    expect(await steps()).toBe(h);
    // the Type tool: a line of text begun where it was pressed, not a box
    await wobble('text', 300, 250, 5, 3);
    const made = await app.evaluate(() => { const t = window.__photopane.app.doc!.active!.text!; return { box: t.box ?? null, ax: t.ax }; });
    expect(made.box).toBeNull();
    // (where it was pressed, give or take the half pixel a pointer's place can be off by on a Mac's screen)
    expect(Math.abs(made.ax - 300)).toBeLessThanOrEqual(0.5);
    await app.keyboard.press('Escape');
    expect(await scenes(app)).toBe(n);
  });

  test('Free Transform with View → Snap on reads no layer until a drag; the box then sticks by what the layer shows', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 1000, height: 400, background: '#ffffff' });
      // A: 100 … 300, its left half (100 … 200) hidden by its mask
      await pp.addLayer({ name: 'A', x: 100, y: 120, width: 200, height: 100, fill: '#cc3333' });
      const d = pp.app.doc!, l = d.layers.find(x => x.name === 'A')!;
      const m = l.addMask(d.width, d.height);
      m.ctx.clearRect(100 - m.x, 120 - m.y, 100, 100);
      l.touch();
      pp.app.commit('cmd.addMask');
      d.guides.v.push(403);
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
    });
    const n = await scenes(app);
    // begun, nudged with the arrow keys and given up; begun again and applied unchanged: nothing read
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    await app.keyboard.press('ArrowRight');
    await app.keyboard.press('ArrowLeft');
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await settle(app);
    expect(await scenes(app)).toBe(n);
    // dragged 150 px right: what A shows (350 … 450) has its middle 3 px from the guide; the box around all of A's
    // pixels (250 … 450) has nothing near it
    await press(app, 250, 170);
    await dragTo(app, 400, 170);
    expect(await scenes(app)).toBeGreaterThan(n);
    expect(await lines(app)).toContainEqual(expect.objectContaining({ x: 403 }));
    await release(app);
    expect((await app.evaluate(() => window.__photopane.transform()!)).quad[0]).toEqual([253, 120]);
    await app.keyboard.press('Escape');
    await expect.poll(() => toolId(app)).not.toBe('transform');
  });

  test('the Move tool with View → Snap off reads no layer for selected pixels moved with a type layer', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200, background: '#ffffff' });
      await pp.addLayer({ name: 'A', x: 20, y: 20, width: 80, height: 60, fill: '#cc3333' });
      pp.app.viewport.setZoom(1);
      await pp.setTool('text');
    });
    const t = await at(app, 150, 120);
    await app.mouse.click(t.x, t.y);
    await app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy'));
    await app.keyboard.type('Hi');
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
    const text = await app.evaluate(() => window.__photopane.layers().find(l => l.kind === 'text')!.name);
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.app.settings.snap = false;
      await pp.setTool('move');
      await pp.select({ rect: [10, 10, 250, 170] });
    });
    await choose(app, 'A', text);
    const n = await scenes(app);
    const x0 = (await layer(app, text)).x;
    await press(app, 50, 50);
    await dragTo(app, 80, 50);
    await release(app);
    expect(await scenes(app)).toBe(n);
    // (the type layer moved whole, as before)
    await expect.poll(async () => (await layer(app, text)).x - x0).toBe(30);
  });
});

test.describe('Symmetric canvas margins when creating frames and scaling in Free Transform', () => {
  test('marquee selection, shape, text box and Free Transform scale snap to equal margins from opposite canvas edges', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 600, height: 400, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.setTool('marquee', { shape: 'rect', mode: 'new', feather: 0 });
      await pp.settle();
    });

    // 1. Marquee started 70 px from left edge and 50 px from top edge, dragged near 70 px from right and 50 px from bottom
    await press(app, 70, 50);
    await dragTo(app, 527, 347);
    expect(await gaps(app)).toEqual([
      { axis: 'x', from: 0, to: 70, at: 200, size: 70 },
      { axis: 'x', from: 530, to: 600, at: 200, size: 70 },
      { axis: 'y', from: 0, to: 50, at: 300, size: 50 },
      { axis: 'y', from: 350, to: 400, at: 300, size: 50 },
    ]);
    await release(app);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 70, y: 50, w: 460, h: 300 });
    expect(await gaps(app)).toEqual([]);

    // 2. Shape drawn right-to-left from 70 px off right edge snaps at 70 px from left edge
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select(null);
      await pp.setColors({ fg: [20, 120, 220] });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await press(app, 530, 80);
    await dragTo(app, 73, 240);
    const shapeGaps = await gaps(app);
    expect(shapeGaps).toHaveLength(2);
    expect(shapeGaps[0].axis).toBe('x');
    expect(shapeGaps[1].axis).toBe('x');
    expect(shapeGaps[0].from).toBe(0);
    expect(shapeGaps[1].to).toBe(600);
    expect(shapeGaps[0].size).toBeCloseTo(shapeGaps[1].size, 2);
    expect(Math.abs(shapeGaps[0].size - 70)).toBeLessThanOrEqual(0.5);
    await release(app);
    expect((await pixel(app, 72, 160)).slice(0, 3)).toEqual([20, 120, 220]);
    expect((await pixel(app, 68, 160)).slice(0, 3)).toEqual([255, 255, 255]);

    // 3. Text box started at x=85 on a clean canvas snaps at x=515 (equal 85 px margins)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 600, height: 400, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.setTool('text');
      await pp.settle();
    });
    await press(app, 85, 260);
    await dragTo(app, 513, 330);
    const textGaps = await gaps(app);
    expect(textGaps).toHaveLength(2);
    expect(textGaps[0].from).toBe(0);
    expect(textGaps[1].to).toBe(600);
    expect(textGaps[0].size).toBeCloseTo(textGaps[1].size, 2);
    expect(Math.abs(textGaps[0].size - 85)).toBeLessThanOrEqual(0.5);
    await release(app);
    const box = await app.evaluate(() => { const t = window.__photopane.app.doc!.layers.find(l => l.kind === 'text')!.text!; return { x: t.ax, w: t.box?.w }; });
    expect(Math.abs(box.x - 85)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(box.x + box.w! - (600 - box.x))).toBeLessThanOrEqual(0.01);
    await app.keyboard.press('Escape');

    // 4. Free Transform right-side handle of a layer starting at x=70 snaps to x=530 (equal 70 px margins)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 600, height: 400, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.settings.transformKeepRatio = false;
      const l = await pp.addLayer({ name: 'Box', x: 70, y: 120, width: 200, height: 100, fill: '#cc4444' });
      await pp.setActiveLayer(l.id);
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    // right-middle handle is at (270, 170); drag to (527, 170) -> snaps to 530
    await press(app, 270, 170);
    await dragTo(app, 527, 170);
    expect((await app.evaluate(() => window.__photopane.transform()))!.quad[1][0]).toBeCloseTo(530, 1);
    const tfGaps = await gaps(app);
    expect(tfGaps).toHaveLength(2);
    expect(tfGaps[0].axis).toBe('x');
    expect(tfGaps[0].from).toBe(0);
    expect(tfGaps[0].to).toBeCloseTo(70, 5);
    expect(tfGaps[0].size).toBeCloseTo(70, 5);
    expect(tfGaps[1].axis).toBe('x');
    expect(tfGaps[1].from).toBeCloseTo(530, 5);
    expect(tfGaps[1].to).toBe(600);
    expect(tfGaps[1].size).toBeCloseTo(70, 5);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
  });

  test('a layer whose mask hides its part at the side that stays: scaled, what shows of it snaps to equal margins', async ({ app }) => {
    // the layer spans 100…300, its mask hides 100…150: scaled around 100, what shows begins farther right the wider it is
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 600, height: 400, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.settings.transformKeepRatio = false;
      await pp.addLayer({ name: 'Box', x: 100, y: 120, width: 200, height: 100, fill: '#cc4444' });
      await pp.select({ rect: [100, 0, 50, 400] });
      await pp.run('maskHideSel');
      await pp.select(null);
      pp.app.doc!.editMask = false;
      pp.app.viewport.setZoom(1);
      await pp.setTool('move');
      await pp.settle();
    });
    await app.keyboard.press('Control+t');
    await expect.poll(() => toolId(app)).toBe('transform');
    await press(app, 300, 170);
    await dragTo(app, 417, 170);
    expect((await app.evaluate(() => window.__photopane.transform()))!.quad[1][0]).toBeCloseTo(420, 3);
    const shown = await gaps(app);
    expect(shown.map(g => [g.axis, Math.round(g.from), Math.round(g.to)])).toEqual([['x', 0, 180], ['x', 420, 600]]);
    await release(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => toolId(app)).not.toBe('transform');
    const row = await app.evaluate(() => { const d = window.__photopane.pixels({ y: 170, h: 1 }).data; const on = Array.from({ length: 600 }, (_, x) => d[x * 4 + 1] < 160); return [on.indexOf(true), on.lastIndexOf(true) + 1]; });
    expect(row, 'what shows of it').toEqual([180, 420]);
  });

  // (drawn 20 px high the box had 190 px above and below, and stuck there; it was made 57.6 px high, with 190 and 152.4)
  test('a text box drawn lower than a line of its type sticks to no margin that the box made does not have', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 600, height: 400, background: '#ffffff' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.setTool('text', { size: 48, leading: 1.2 });
      await pp.settle();
    });
    await press(app, 100, 210);
    await dragTo(app, 300, 187);
    expect(await gaps(app)).toEqual([]);
    const y = await app.evaluate(() => (window.__photopane.app.tool as unknown as { dragCur: { y: number } }).dragCur.y);
    expect(Math.abs(y - 187)).toBeLessThanOrEqual(0.5);
    // (as high as a line or higher it does stick: 160 px above and below)
    await dragTo(app, 300, 180);
    await release(app);
    await app.keyboard.press('Escape');
    await press(app, 100, 240);
    await dragTo(app, 300, 157);
    expect((await gaps(app)).filter(g => g.axis === 'y').map(g => Math.round(g.size))).toEqual([160, 160]);
    await release(app);
    const made = await app.evaluate(() => { const t = window.__photopane.app.doc!.active!.text!; return { y: t.ay, h: t.box!.h }; });
    expect(made.y).toBeCloseTo(160, 1);
    expect(made.h).toBeCloseTo(80, 1);
    await app.keyboard.press('Escape');
  });

  test('marquee selection snaps symmetrically to canvas edges even over a full-width partial-height backdrop layer', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 600, height: 500, background: '#111111' });
      // Full-width illustration that leaves top and bottom strips exposed (like a book cover artwork layer)
      await pp.addLayer({ name: 'Artwork', x: 0, y: 60, width: 600, height: 380, fill: '#336699' });
      await pp.addLayer({ name: 'Title', x: 120, y: 80, width: 360, height: 60, fill: '#ffcc44' });
      await pp.addLayer({ name: 'Subtitle', x: 150, y: 380, width: 300, height: 30, fill: '#eeeeee' });
      pp.app.settings.snap = true;
      pp.app.viewport.setZoom(1);
      await pp.setTool('marquee', { shape: 'rect', mode: 'new', feather: 0 });
      await pp.settle();
    });

    // Drag across the artwork between Title and Subtitle from x=70 to near x=530 (equal 70 px margins from canvas edges)
    await press(app, 70, 200);
    await dragTo(app, 527, 300);
    const xGaps = (await gaps(app)).filter(g => g.axis === 'x');
    expect(xGaps).toEqual([
      { axis: 'x', from: 0, to: 70, at: 250, size: 70 },
      { axis: 'x', from: 530, to: 600, at: 250, size: 70 },
    ]);
    await release(app);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toEqual({ x: 70, y: 200, w: 460, h: 100 });
  });
});
