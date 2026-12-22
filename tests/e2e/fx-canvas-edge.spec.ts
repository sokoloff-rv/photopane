import { test, expect, expectColor, decode, difference, drag, pixel, pixels } from './helpers';
import type { Page } from '@playwright/test';

/*
 * Layer effects next to the edges of the picture: they follow the layer's own edge, wherever the picture ends. A layer
 * that ends right at the picture's edge has its inner stroke (shadow, glow, bevel) along it; one that goes on past the
 * picture has none there, only as much of them as reaches in from its edge outside.
 */

const RED = { r: 255, g: 0, b: 0 };
const EFFECTS: Record<string, unknown> = {
  'an inner stroke': { stroke: [{ enabled: true, size: 6, position: 'inside', color: RED }] },
  'a center stroke': { stroke: [{ enabled: true, size: 8, position: 'center', color: RED }] },
  'an outer stroke': { stroke: [{ enabled: true, size: 6, position: 'outside', color: RED }] },
  'an inner stroke with another around it': { stroke: [{ enabled: true, size: 3, position: 'inside', color: RED }, { enabled: true, size: 7, position: 'inside', color: { r: 0, g: 160, b: 0 }, opacity: 0.6 }] },
  'an inner shadow': { innerShadow: [{ enabled: true, angle: 120, distance: 4, size: 8, choke: 20, opacity: 1, blend: 'normal' }] },
  'an inner glow': { innerGlow: { enabled: true, size: 10, opacity: 1, blend: 'normal', color: RED } },
  'a precise inner glow': { innerGlow: { enabled: true, size: 10, technique: 'precise', opacity: 1, blend: 'normal', color: RED } },
  'an inner glow from the middle': { innerGlow: { enabled: true, size: 10, source: 'center', opacity: 1, blend: 'normal', color: RED } },
  'satin': { satin: { enabled: true, opacity: 1, distance: 8, size: 10 } },
  'an inner bevel': { bevel: { enabled: true, size: 8, soften: 2 } },
  'an outer bevel': { bevel: { enabled: true, size: 8, style: 'outer' } },
  'an emboss': { bevel: { enabled: true, size: 8, style: 'emboss' } },
  'an outer glow': { outerGlow: { enabled: true, size: 10, opacity: 1, blend: 'normal', color: RED } },
  'a drop shadow': { dropShadow: [{ enabled: true, angle: 120, distance: 8, size: 8, opacity: 1 }] },
  // (the shape grown, or shaded around, and then blurred: what that makes past the picture's edge shows within it)
  'an outer glow with a spread': { outerGlow: { enabled: true, size: 24, spread: 50, opacity: 1, blend: 'normal', color: RED } },
  'a drop shadow with a spread': { dropShadow: [{ enabled: true, angle: 120, distance: 6, size: 16, spread: 50, opacity: 1 }] },
  'an outer bevel, softened': { bevel: { enabled: true, size: 8, style: 'outer', soften: 10 } },
  'a pillow emboss, softened': { bevel: { enabled: true, size: 8, style: 'pillow', soften: 6 } },
  'an inner stroke on a transparent fill': { stroke: [{ enabled: true, size: 6, position: 'inside', color: RED }], fillOpacity: 0.3 },
};
/** One of each way the effects are made and drawn: enough for the kinds below, which differ in what the shape is made of. */
const SOME = ['an inner stroke', 'an outer stroke', 'an inner shadow', 'an inner glow from the middle', 'a drop shadow with a spread', 'a pillow emboss, softened'];
/** Where the shape is in a picture 100 × 80: x, y, width, height. */
const PLACES: Record<string, [number, number, number, number]> = {
  'in the top left corner': [0, 0, 60, 50],
  'in the bottom right corner': [45, 35, 55, 45],
  'over the whole picture': [0, 0, 100, 80],
  '3 px past the left and top edges': [-3, -3, 60, 50],
  '3 px past the right and bottom edges': [45, 35, 58, 48],
  'far past every edge': [-50, -45, 210, 190],
  'just outside the picture': [-42, 10, 40, 50],
  'near the edges of the view': [14, 9, 50, 40],
};
const KINDS = ['a layer with transparent room around its pixels', 'two shapes on a layer, one of them past the edge', 'a layer cut by a mask', 'a layer with a mask that hides a part',
  'a group', 'a group with a mask', 'a layer in a group with a style', 'the base of a clipping mask', 'a layer clipped to another', 'a type layer'];

/**
 * Each shape drawn in a picture 100 × 80, and in one 45 px larger on every side (more than the effects reach) cut to the
 * same area: the differences over `most` levels, the picture composited whole and its preview (the part of it from 5, 0
 * on in view at full size, without a column and a row at the far edges).
 */
const compare = (app: Page, kind: string, names: string[], most: number) => app.evaluate(([effects, places, kind, most]) => {
  const pp = window.__photopane, { Doc, Layer, newRasterLayer } = pp.internals, M = 45, W = 100, H = 80;
  type L = InstanceType<typeof Layer>;
  const style = (l: L, fx: any) => {
    for (const [k, v] of Object.entries(fx) as [string, any][]) {
      if (k === 'fillOpacity') { if (!l.isGroup) l.fillOpacity = v; continue; }
      const e = l.effects as any;
      e[k] = Array.isArray(v) ? v.map(x => ({ ...pp.internals.defaultEffect(k as never) as object, ...x })) : { ...e[k], ...v };
    }
    l.touch();
  };
  const shape = (x: number, y: number, w: number, h: number, room = 0, fill = 'rgb(40,90,220)') => {
    const l = newRasterLayer('Shape', w + 2 * room, h + 2 * room, x - room, y - room), g = l.content.ctx;
    g.fillStyle = fill;
    g.fillRect(room, room, w, h);
    return l;
  };
  /** The picture with the shape in it; `m`: how much larger it is on every side. */
  const draw = (fx: unknown, [px, py, w, h]: number[], m: number) => {
    const d = new Doc('Test', W + 2 * m, H + 2 * m), x = px + m, y = py + m;
    const top = (l: L) => { d.root.children.push(l); l.parent = d.root; return l; };
    const under = (g: L, ...ls: L[]) => { for (const l of ls) { g.children.push(l); l.parent = g; } return g; };
    top(shape(0, 0, d.width, d.height, 0, 'rgb(230,230,210)'));
    let s = shape(x, y, w, h);
    if (kind === 'a layer with transparent room around its pixels') s = shape(x, y, w, h, 5);
    else if (kind === 'a type layer') { s = shape(x, y, w, h, 5); s.kind = 'text'; }
    else if (kind === 'two shapes on a layer, one of them past the edge') {
      s = shape(x - 60, y - 60, w + 120, h + 120, 0, 'transparent');
      s.content.ctx.fillStyle = 'rgb(40,90,220)';
      s.content.ctx.fillRect(60, 60, w, h);
      s.content.ctx.fillRect(m + 70 - s.x, m - 30 - s.y, 20, 60);
    } else if (kind === 'a layer cut by a mask') {
      s = shape(x - 30, y - 30, w + 60, h + 60);
      s.addMask(1, 1, 0);
      s.mask!.ctx.fillStyle = '#fff';
      s.mask!.ctx.fillRect(x - s.mask!.x, y - s.mask!.y, w, h);
    } else if (kind === 'a layer with a mask that hides a part') {
      s.addMask(1, 1, 255);
      s.mask!.ctx.clearRect(m + 20 - s.mask!.x, m - 2 - s.mask!.y, 15, 30);
    }
    if (kind === 'a group' || kind === 'a group with a mask') {
      const g = new Layer('group', 'Group');
      under(g, shape(x, y, Math.ceil(w / 2), h, 2), shape(x + Math.ceil(w / 2), y, Math.floor(w / 2), h, 0, 'rgb(220,160,30)'));
      if (kind === 'a group with a mask') {
        // (a column of it hidden, past the picture's edges too)
        g.addMask(1, 1, 255);
        g.mask!.ensureCovers({ x: m + 10, y: m - 60, w: 12, h: 220 });
        g.mask!.ctx.clearRect(m + 10 - g.mask!.x, m - 60 - g.mask!.y, 12, 220);
      }
      style(top(g), fx);
    } else if (kind === 'a layer in a group with a style') {
      const g = new Layer('group', 'Group');
      style(s, { stroke: [{ enabled: true, size: 4, position: 'outside', color: { r: 0, g: 0, b: 0 } }] });
      style(top(under(g, s)), fx);
    } else if (kind === 'the base of a clipping mask') {
      style(top(s), fx);
      const c = top(shape(x + 10, y - 20, 30, h + 40, 0, 'rgb(240,200,60)'));
      c.clipped = true; c.blend = 'multiply';
    } else if (kind === 'a layer clipped to another') {
      top(shape(m - 20, m - 20, 90, 90, 0, 'rgb(120,200,120)'));
      style(top(s), fx);
      s.clipped = true;
    } else style(top(s), fx);
    return d;
  };
  const read = (c: HTMLCanvasElement, x: number, y: number, w: number, h: number) => c.getContext('2d')!.getImageData(x, y, w, h).data;
  const wrong: string[] = [];
  const check = (what: string, a: Uint8ClampedArray, b: Uint8ClampedArray, w: number) => {
    let max = 0, at = 0;
    for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i] - b[i]); if (v > max) { max = v; at = i >> 2; } }
    if (max > most) wrong.push(`${what}: ${max} levels off at ${at % w}, ${Math.floor(at / w)}`);
  };
  for (const [what, fx] of effects) for (const [where, r] of Object.entries(places)) {
    const want = draw(fx, r, M).composite(), vw = W - 6, vh = H - 1;
    check(`${what}, ${where}`, read(draw(fx, r, 0).composite(), 0, 0, W, H), read(want, M, M, W, H), W);
    // (a picture not composited yet: its preview makes the effects itself)
    const view = draw(fx, r, 0).previewComposite({ w: vw, h: vh, sx: 1, sy: 1, ox: -5, oy: 0 });
    check(`${what}, ${where}, in the preview`, read(view, 0, 0, vw, vh), read(want, M + 5, M, vw, vh), vw);
  }
  return wrong;
}, [names.map(n => [n, EFFECTS[n]] as const), PLACES, kind, most] as const);

// (levels: a blur of a blur is rounded a little differently on a canvas of another size, by 3 in WebKit on Linux)
const OFF = 3;

test.describe('layer effects at the edges of the picture', () => {
  // (every effect on a plain layer, in several tests: WebKit takes its time)
  const all = Object.keys(EFFECTS);
  for (const [what, names] of [
    ['strokes', all.filter(n => n.includes('stroke'))],
    ['glows and shadows', all.filter(n => /glow|shadow/.test(n))],
    ['satin and bevels', all.filter(n => !/stroke|glow|shadow/.test(n))],
  ] as const) {
    test(`a layer's ${what} are as in a larger picture, whole and in a preview`, async ({ app }) => {
      expect(await compare(app, 'a layer', names, OFF)).toEqual([]);
    });
  }
  for (const kind of KINDS) {
    test(`${kind}: its effects are as in a larger picture, whole and in a preview`, async ({ app }) => {
      expect(await compare(app, kind, SOME, OFF)).toEqual([]);
    });
  }
});

/**
 * A line of pixels from a point, as the picture shows them: r the stroke's red, b the shape's blue, a dot the white
 * around, ? between them (a stroke's last pixel is half covered).
 */
const line = (app: Page, x: number, y: number, dx: number, dy: number, n: number) => app.evaluate(([x, y, dx, dy, n]) => {
  let s = '';
  for (let i = 0; i < n; i++) {
    const [r, g, b] = window.__photopane.pixel(x + dx * i, y + dy * i);
    s += r > 200 && g < 60 && b < 60 ? 'r' : b > 200 && r < 60 ? 'b' : r > 200 && g > 200 ? '.' : '?';
  }
  return s;
}, [x, y, dx, dy, n] as const);

test.describe('an inner stroke on a shape at the edge of the picture', () => {
  /** A blue rectangle drawn with the Shape tool in the top left corner of a white picture, with a red inner stroke. */
  const rectangle = async (app: Page, size = 5) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 150 });
      await pp.setColors({ fg: [0, 0, 255] });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    await app.evaluate(async size => {
      const pp = window.__photopane;
      await pp.stroke([[0, 0], [60, 40], [120, 90]]);
      await pp.setLayer(undefined, { effects: { stroke: [{ enabled: true, size, position: 'inside', color: { r: 255, g: 0, b: 0 } }] } as never });
    }, size);
  };

  test('runs along the picture\'s edges as along the others: in the picture, on screen, in a PNG, in a PSD\'s own picture, merged and flattened', async ({ app }) => {
    await rectangle(app);
    expect(await line(app, 0, 40, 1, 0, 8)).toBe('rrrr?bbb');
    expect(await line(app, 60, 0, 0, 1, 8)).toBe('rrrr?bbb');
    expect(await line(app, 112, 40, 1, 0, 10)).toBe('bbb?rrrr..');
    expect(await line(app, 60, 82, 0, 1, 10)).toBe('bbb?rrrr..');
    await expect.poll(() => app.evaluate(() => window.__photopane.screenPixels().live)).toBe(false);
    const screen = await app.evaluate(() => {
      const pp = window.__photopane, p = pp.screenPixels(), v = pp.app.viewport, c = v.main.getBoundingClientRect(), k = v.dpr;
      return [[2.5, 40.5], [60.5, 2.5], [30.5, 40.5]].map(([x, y]) => {
        const s = pp.toScreen(x, y), i = (Math.floor((s.y - c.top) * k) * p.width + Math.floor((s.x - c.left) * k)) * 4;
        return [...p.data.slice(i, i + 4)];
      });
    });
    const POINTS: [number, number][] = [[2, 40], [60, 2], [30, 40]], COLORS = [[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255]];
    screen.forEach((c, i) => expectColor(c, COLORS[i], 3, `on screen at ${POINTS[i]}`));
    const png = await app.evaluate(async () => [...await window.__photopane.exportBytes('png')]);
    (await decode(app, new Uint8Array(png), POINTS)).colors.forEach((c, i) => expectColor(c, COLORS[i], 2, `in the PNG at ${POINTS[i]}`));
    const psd = await app.evaluate(points => {
      const pp = window.__photopane, g = pp.internals.psd.psdComposite(pp.internals.psd.docToPsd(pp.app.doc!)).getContext('2d')!;
      return points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]);
    }, POINTS);
    psd.forEach((c, i) => expectColor(c, COLORS[i], 2, `in the PSD at ${POINTS[i]}`));
    const shown = await pixels(app);
    await app.evaluate(() => window.__photopane.run('stampVisible'));
    expect(await app.evaluate(() => window.__photopane.layers().length)).toBe(3);
    expectColor(await pixel(app, 2, 40, (await app.evaluate(() => window.__photopane.layer().id))), COLORS[0], 1, 'on the layer all are merged into');
    await app.evaluate(() => window.__photopane.undo());
    await app.evaluate(() => window.__photopane.run('flatten'));
    expect(await app.evaluate(() => window.__photopane.layers().length)).toBe(1);
    expect(difference(await pixels(app), shown).max).toBeLessThanOrEqual(1);
  });

  for (const zoom of [1, 0.5]) {
    test(`follows the shape's own edge as it is moved past the picture's with the mouse, while dragged and once let go, at ${zoom * 100} %`, async ({ app }) => {
      await rectangle(app, 10);
      await app.evaluate(async zoom => {
        const pp = window.__photopane;
        pp.app.viewport.setDeviceZoom(zoom);
        await pp.setTool('move');
        await pp.settle();
      }, zoom);
      // 4 px to the left and up, Ctrl held so that nothing sticks: 6 of the stroke's 10 px stay in the picture
      const [a, b] = await app.evaluate(() => [window.__photopane.toScreen(60, 40), window.__photopane.toScreen(56, 36)]);
      await app.mouse.move(a.x, a.y);
      await app.mouse.down();
      await app.keyboard.down('Control');
      await app.mouse.move(b.x - 10, b.y - 10);
      await app.mouse.move(b.x, b.y);
      const live = await app.evaluate(async () => {
        const pp = window.__photopane;
        await pp.settle();
        const p = pp.screenPixels();
        (window as unknown as { held: Uint8ClampedArray }).held = p.data;
        return p.live;
      });
      expect(live, 'the quick preview while dragged').toBe(true);
      await app.mouse.up();
      await app.keyboard.up('Control');
      expect(await line(app, 0, 40, 1, 0, 8)).toBe('rrrrr?bb');
      expect(await line(app, 60, 0, 0, 1, 8)).toBe('rrrrr?bb');
      expect(await line(app, 104, 40, 1, 0, 14)).toBe('bb?rrrrrrrrr..');
      await expect.poll(() => app.evaluate(() => window.__photopane.screenPixels().live)).toBe(false);
      const off = await app.evaluate(() => {
        const was = (window as unknown as { held: Uint8ClampedArray }).held, now = window.__photopane.screenPixels().data;
        let max = 0;
        for (let i = 0; i < now.length; i++) max = Math.max(max, Math.abs(now[i] - was[i]));
        return max;
      });
      // (reduced, the stroke's soft edge is made at that size: some difference there, none as large as a stroke missing)
      expect(off, 'the screen while dragged against the full picture').toBeLessThanOrEqual(zoom === 1 ? 2 : 150);
    });
  }

  test('is as Enter leaves it in the preview of Free Transform, the shape moved past the picture\'s edge', async ({ app }) => {
    await rectangle(app);
    await app.evaluate(() => window.__photopane.run('freeTransform'));
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    for (let i = 0; i < 3; i++) await app.keyboard.press('ArrowLeft');
    await app.evaluate(() => window.__photopane.settle());
    expect(await line(app, 0, 40, 1, 0, 5)).toBe('r?bbb');
    expect(await line(app, 60, 0, 0, 1, 7)).toBe('rrrr?bb');
    const shown = await pixels(app);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    expect(difference(await pixels(app), shown).max).toBeLessThanOrEqual(2);
  });

  test('is as OK leaves it in the preview of Apply Image, on a layer that goes on past the picture', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 80 });
      await pp.addLayer({
        x: 20, y: -30, width: 200, height: 200, fill: 'rgb(0,0,255)',
        effects: { stroke: [{ enabled: true, size: 5, position: 'inside', color: { r: 255, g: 0, b: 0 } }] } as never,
      });
      await pp.run('applyImage');
    });
    await expect(app.locator('.dlg')).toHaveCount(1);
    const row = () => line(app, 17, 40, 1, 0, 83);
    expect(await row()).toBe('...rrrr?' + 'b'.repeat(75));
    await app.locator('.dlg .btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.applyImage');
    expect(await row()).toBe('...rrrr?' + 'b'.repeat(75));
  });

  test('stays along the edge as the layer, and one clipped to it, are painted on there', async ({ app }) => {
    await rectangle(app);
    // (moved 3 px past the left edge, with a layer clipped to it)
    await app.evaluate(async () => {
      const pp = window.__photopane, l = pp.layer();
      await pp.setLayer(l.id, { x: l.x - 3 });
      await pp.addLayer({ name: 'Clipped', x: 20, y: 0, width: 40, height: 150, fill: 'rgb(0,200,0)', clipped: true, blend: 'multiply' });
      await pp.setTool('brush', { size: 14, hardness: 100, opacity: 100, flow: 100, pressure: false });
      await pp.setColors({ fg: [0, 0, 255] });
      pp.pixel(0, 0);
    });
    const parts = async (from: [number, number], to: [number, number]) => {
      await drag(app, from, to);
      const kept = await pixels(app);
      await app.evaluate(() => window.__photopane.app.doc!.invalidate());
      return difference(kept, await pixels(app)).max;
    };
    expect(await parts([5, 70], [80, 20]), 'painted on the clipped layer: the part redrawn against all of it').toBeLessThanOrEqual(2);
    await app.evaluate(() => { const pp = window.__photopane; return pp.setActiveLayer(pp.layers().find(l => l.effects.stroke[0].enabled)!.id); });
    // (a stroke of the brush down the left edge, on past the shape's lower side)
    expect(await parts([4, 60], [4, 120]), 'painted on the shape').toBeLessThanOrEqual(2);
    expect(await line(app, 0, 40, 1, 0, 5)).toBe('r?bbb');
  });
});

test('a layer with a style in strong perspective: what comes into view is drawn whole, as without the style', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane, v = pp.app.viewport;
    // (few and small parts worked out: the ones out of view are left for later)
    pp.meshCells(40);
    pp.exactPixels(400_000);
    await pp.newDocument({ width: 3000, height: 2000, background: null });
    await pp.addLayer({ fill: 'rgb(0,0,255)', effects: { stroke: [{ enabled: true, size: 10, position: 'inside', color: { r: 255, g: 0, b: 0 } }] } as never });
    await pp.run('snap');
    await pp.run('freeTransform');
    v.setDeviceZoom(1);
    v.centerOn({ x: 300, y: 200 });
    pp.app.update('view');
    await pp.settle();
  });
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
  await app.locator('.optionsbar button[data-mode="perspective"]').click();
  await drag(app, [0, 0], [500, 0]);
  const holes = () => app.evaluate(async () => {
    const pp = window.__photopane, v = pp.app.viewport, out: string[] = [];
    for (const [x, y] of [[1500, 1000], [1000, 1700], [2000, 1700], [2600, 1900]]) {
      v.centerOn({ x, y });
      pp.app.update('view');
      await pp.settle();
      if (pp.pixel(x, y)[3] !== 255) out.push(`${x}, ${y}`);
    }
    return out;
  });
  expect(await holes()).toEqual([]);
});
