import { test, expect, expectColor, decode, difference, drag, pixel, pixels } from './helpers';
import type { Page } from '@playwright/test';

/*
 * Layer effects next to the edges of the picture: they follow the layer's own edge, wherever the picture ends. A layer
 * that ends right at the picture's edge has its inner stroke (shadow, glow, bevel) along it; one that goes on past the
 * picture has none there, only as much of them as reaches in from its edge outside. What it has past the picture's edge
 * counts only where it crosses that edge: a part erased or hidden up to the edge leaves no shadow, glow or stroke there.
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
  'half past the left edge': [-25, 15, 50, 40],
  'far past every edge': [-50, -45, 210, 190],
  'just outside the picture': [-42, 10, 40, 50],
  'near the edges of the view': [14, 9, 50, 40],
};
const KINDS = ['a layer with transparent room around its pixels', 'two shapes on a layer, one of them past the edge', 'a layer cut by a mask', 'a layer with a mask that hides a part',
  'a group', 'a group with a mask', 'a layer in a group with a style', 'the base of a clipping mask', 'a layer clipped to another', 'a type layer'];

/**
 * Each shape drawn in a picture 100 × 80, and in one 45 px larger on every side (more than the effects reach) cut to the
 * same area: the differences over `most` levels, the picture composited whole and its preview (the part of it from 5, 0
 * on in view at full size, without a column and a row at the far edges). The shape wholly outside the picture shows
 * nothing in it, nor any effect: there it is compared with the same one without a style.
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
  const draw = (fx: unknown, [px, py, w, h]: number[], m: number, plain = false) => {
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
      // (hidden past the picture's edge too)
      s.addMask(1, 1, 255);
      s.mask!.ctx.clearRect(m + 20 - s.mask!.x, m - 60 - s.mask!.y, 15, 88);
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
    if (plain) for (const l of d.root.descendants()) l.effects = new Layer('raster', '').effects;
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
    const want = draw(fx, r, M, where === 'just outside the picture').composite(), vw = W - 6, vh = H - 1;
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

test.describe('a part of a layer emptied up to the edge of the picture', () => {
  const GREEN = { r: 0, g: 160, b: 0 };
  /** A shadow cast to the right and down, a glow and a stroke around the layer: each draws a strip along an edge that something lies past. */
  const AROUND = {
    dropShadow: [{ enabled: true, angle: 135, distance: 14, size: 10, opacity: 1 }],
    outerGlow: { enabled: true, size: 16, opacity: 1, blend: 'normal', color: GREEN },
    stroke: [{ enabled: true, size: 6, position: 'outside', color: RED }],
  };
  /** A blue layer that goes on past every edge of a white picture 400 × 300. */
  const photo = (app: Page, effects: unknown = AROUND) => app.evaluate(async effects => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
    await pp.addLayer({ name: 'Photo', x: -151, y: -101, width: 701, height: 501, fill: 'rgb(40,90,220)', effects: effects as never });
    await pp.setColors({ fg: [0, 0, 0], bg: [255, 255, 255] });
  }, effects);
  /** Brushed with the mouse down the left part of the picture and out over its upper, lower and left edges. */
  const brush = async (app: Page, id: 'eraser' | 'brush') => {
    await app.evaluate(id => window.__photopane.setTool(id, { size: 100, hardness: 100, opacity: 100, flow: 100, pressure: false }), id);
    for (const x of [110, 50, 0]) await drag(app, [x, -30], [x, 330], 6);
  };
  const selectLeft = async (app: Page) => {
    await app.evaluate(() => window.__photopane.setTool('marquee'));
    await drag(app, [160, 330], [-30, -30]);
    await expect.poll(() => app.evaluate(() => !!window.__photopane.app.doc!.selection)).toBe(true);
  };
  const WAYS: Record<string, (app: Page) => Promise<unknown>> = {
    'erased with the mouse': app => brush(app, 'eraser'),
    'hidden with a brush on its mask': async app => {
      await app.evaluate(() => window.__photopane.run('maskReveal'));
      await brush(app, 'brush');
    },
    'selected and deleted': async app => {
      await selectLeft(app);
      await app.keyboard.press('Delete');
      await app.keyboard.press('Control+d');
    },
    'hidden by a mask from the selection': async app => {
      await selectLeft(app);
      await app.evaluate(() => window.__photopane.run('maskHideSel'));
    },
  };
  /** How far a picture is from white at most in its left `w` columns. */
  const strip = (p: { width: number; height: number; data: ArrayLike<number> }, w: number) => {
    let max = 0;
    for (let y = 0; y < p.height; y++) for (let x = 0; x < w; x++) for (let i = (y * p.width + x) * 4, n = 0; n < 3; n++) max = Math.max(max, 255 - p.data[i + n]);
    return max;
  };

  for (const [way, empty] of Object.entries(WAYS)) {
    test(`${way}: no shadow, glow or stroke along the edge, in the picture, on screen, in a PNG and in a PSD's own picture`, async ({ app }) => {
      await photo(app);
      await empty(app);
      await expect.poll(async () => strip(await pixels(app), 120)).toBe(0);
      // (while the edge of what is left of the layer has them, up to the picture's own edges)
      for (const y of [0, 150, 299]) expectColor(await pixel(app, 157, y), [255, 0, 0, 255], 2, `the stroke at ${y}`);
      await expect.poll(() => app.evaluate(() => window.__photopane.screenPixels().live)).toBe(false);
      const [screen, psd] = await app.evaluate(() => {
        const pp = window.__photopane, p = pp.screenPixels(), v = pp.app.viewport, c = v.main.getBoundingClientRect(), k = v.dpr;
        const at = (x: number, y: number) => {
          const s = pp.toScreen(x, y), i = (Math.floor((s.y - c.top) * k) * p.width + Math.floor((s.x - c.left) * k)) * 4;
          return [...p.data.slice(i, i + 4)];
        };
        const g = pp.internals.psd.psdComposite(pp.internals.psd.docToPsd(pp.app.doc!)).getContext('2d')!;
        const P: [number, number][] = [[2, 150], [100, 2], [2, 297], [60, 297]];
        return [P.map(([x, y]) => at(x + 0.5, y + 0.5)), P.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data])];
      });
      const png = await app.evaluate(async () => [...await window.__photopane.exportBytes('png')]);
      const file = (await decode(app, new Uint8Array(png), [[2, 150], [100, 2], [2, 297], [60, 297]])).colors;
      for (const [where, colors] of Object.entries({ screen, psd, file })) for (const c of colors) expectColor(c, [255, 255, 255, 255], 1, where);
    });
  }

  test('erased a little at a time with the mouse: the part redrawn is as the whole picture, and the quick preview has no strip', async ({ app }) => {
    await photo(app);
    await app.evaluate(() => window.__photopane.setTool('eraser', { size: 60, hardness: 100, opacity: 100, flow: 100, pressure: false }));
    // (the last one empties the picture's edge itself)
    for (const [from, to] of [[[60, 100], [60, 200]], [[20, 100], [20, 200]], [[0, 90], [0, 210]]] as [[number, number], [number, number]][]) {
      await drag(app, from, to);
      const kept = await pixels(app);
      await app.evaluate(() => window.__photopane.app.doc!.invalidate());
      expect(difference(kept, await pixels(app)).max, `erased from ${from} to ${to}`).toBeLessThanOrEqual(2);
    }
    expectColor(await pixel(app, 0, 150), [255, 255, 255, 255], 0, 'at the edge, in the middle of the part erased');
    await brush(app, 'eraser');
    // the preview made anew at each scale, twice (reduced smoothly the second time), of the layer, moved to where it is
    // and in a group with the style
    const worst = await app.evaluate(() => {
      const pp = window.__photopane, d = pp.app.doc!, { Layer } = pp.internals, l = d.active!, out: string[] = [];
      const look = (what: string, before: (i: number) => void) => {
        for (const w of [400, 300, 200, 133, 100, 67]) for (let i = 0; i < 4; i++) {
          before(i);
          d.invalidate();
          const h = Math.round(w * 0.75), sp = { w, h, sx: w / 400, sy: h / 300, ox: 0, oy: 0 };
          const data = d.previewComposite(sp).getContext('2d')!.getImageData(0, 0, w, h).data;
          if (what === 'moved' && i % 2 === 0) continue;
          // (the outermost pixel is reduced from what lies past the edge too, as a layer without a style has it there)
          let most = 0;
          for (let y = 1; y < h - 1; y++) for (let x = 1; x < w * 0.3; x++) most = Math.max(most, 255 - data[(y * w + x) * 4]);
          if (most > 25) out.push(`${what}, ${w} px wide: ${most} levels`);
        }
      };
      look('as it is', () => l.touch());
      look('moved', i => { l.x += i % 2 ? 1 : -1; l.touch(); });
      const g = new Layer('group', 'Group');
      g.effects = l.effects;
      l.effects = new Layer('raster', '').effects;
      d.root.children.splice(d.root.children.indexOf(l), 1, g);
      g.children.push(l); g.parent = d.root; l.parent = g;
      look('in a group', () => g.touch());
      return out;
    });
    expect(worst).toEqual([]);
  });

  test('is as Enter leaves it in the preview of Free Transform, and none runs along the edge there either', async ({ app }) => {
    await photo(app);
    await brush(app, 'eraser');
    await app.evaluate(() => window.__photopane.run('freeTransform'));
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('transform');
    for (let i = 0; i < 3; i++) await app.keyboard.press('ArrowLeft');
    const shown = await pixels(app);
    expect(strip(shown, 120)).toBe(0);
    expectColor(await pixel(app, 154, 150), [255, 0, 0, 255], 2, 'the stroke, 3 px further to the left');
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    expect(difference(await pixels(app), shown).max).toBeLessThanOrEqual(2);
  });

  test('what is left of the layer has its center stroke and the effects inside it along its own edge, the same up to the picture\'s edges, and none along those', async ({ app }) => {
    await photo(app, { stroke: [{ enabled: true, size: 6, position: 'center', color: RED }] });
    await brush(app, 'eraser');
    await expect.poll(async () => strip(await pixels(app), 150)).toBe(0);
    for (const y of [0, 150, 299]) expect(await line(app, 155, y, 1, 0, 12), `at ${y}`).toMatch(/^\.{1,4}\??r{4,6}\??b{2,}$/);
    expect(await line(app, 300, 0, 0, 1, 5)).toBe('bbbbb');
    expect(await line(app, 399, 150, -1, 0, 5)).toBe('bbbbb');
    for (const [what, effects] of Object.entries({
      'an inner shadow': { innerShadow: [{ enabled: true, angle: 135, distance: 10, size: 16, opacity: 1, blend: 'normal' }] },
      'an inner glow': { innerGlow: { enabled: true, size: 24, opacity: 1, blend: 'normal', color: RED } },
      'a bevel': { bevel: { enabled: true, size: 14, style: 'emboss' } },
      'satin': { satin: { enabled: true, opacity: 1, distance: 12, size: 14 } },
    })) {
      await app.evaluate(effects => {
        const pp = window.__photopane, l = pp.layer(), none = Object.fromEntries(['innerShadow', 'stroke'].map(k => [k, []]));
        return pp.setLayer(l.id, { effects: { ...none, innerGlow: { enabled: false }, bevel: { enabled: false }, satin: { enabled: false }, ...effects } as never });
      }, effects);
      const p = await pixels(app);
      let most = 0, seen = 0;
      for (let x = 0; x < 400; x++) for (let n = 0; n < 3; n++) {
        const at = (y: number) => p.data[(y * 400 + x) * 4 + n];
        for (const y of [0, 5, 294, 299]) most = Math.max(most, Math.abs(at(y) - at(150)));
        if (x > 170) seen = Math.max(seen, Math.abs(at(150) - p.data[(150 * 400 + 390) * 4 + n]));
      }
      expect(seen, `${what} is there`).toBeGreaterThan(20);
      expect(most, `${what}: the rows at the picture's upper and lower edges against the one in its middle`).toBeLessThanOrEqual(4);
    }
  });
});

test.describe('a shape dragged over the edge of the picture with the mouse', () => {
  /** A blue square 100 × 100 at 60, 90 in a white picture, its shadow cast straight down and its glow around it. */
  const square = (app: Page) => app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, background: '#ffffff' });
    await pp.addLayer({
      name: 'Square', x: 60, y: 90, width: 100, height: 100, fill: 'rgb(0,0,255)',
      effects: { dropShadow: [{ enabled: true, angle: 90, distance: 20, size: 16, opacity: 1 }], outerGlow: { enabled: true, size: 20, opacity: 1, blend: 'normal', color: { r: 255, g: 0, b: 0 } } } as never,
    });
    await pp.run('snap');
    await pp.setTool('move');
  });
  const move = async (app: Page, from: number, dx: number) => {
    await drag(app, [from, 140], [from + dx, 140]);
    await app.evaluate(() => window.__photopane.settle());
  };

  test('keeps its shadow and glow up to the edge while it crosses it, and has none once it is wholly past it', async ({ app }) => {
    await square(app);
    // (a mouse in whole pixels of the screen: a pixel more or less of the picture)
    const x = () => app.evaluate(() => window.__photopane.layer().x);
    await move(app, 110, -110);
    expect(Math.abs(await x() + 50)).toBeLessThanOrEqual(1);
    // under and over it the picture's first pixel is as the one in the middle of the part in view
    for (const y of [84, 196, 204, 210]) expectColor(await pixel(app, 0, y), await pixel(app, 15, y), 4, `at the edge, ${y} down`);
    expect((await pixel(app, 0, 204))[2], 'a shadow is there').toBeLessThan(120);
    await move(app, 20, -53);
    expect(Math.abs(await x() + 103)).toBeLessThanOrEqual(2);
    const p = await pixels(app);
    expect(p.data.length).toBe(400 * 300 * 4);
    expect((p.data as Uint8ClampedArray).every(v => v === 255), 'nothing but white').toBe(true);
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
