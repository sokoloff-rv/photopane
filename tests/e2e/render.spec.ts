import { test, expect, expectColor, pixel, pixels, difference, decode, drag, unb64 } from './helpers';

/* ---------------- blend modes ---------------- */

type C = [number, number, number];
const BACKDROP: C = [200, 120, 60], SOURCE: C = [80, 160, 220];

// The blend modes as the compositing standard defines them (W3C Compositing and Blending), on 0…1.
const lum = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
const sat = (c: number[]) => Math.max(...c) - Math.min(...c);
function clip(c: number[]) {
  const l = lum(c), n = Math.min(...c), x = Math.max(...c);
  let o = c;
  if (n < 0) o = o.map(v => l + (v - l) * l / (l - n));
  if (x > 1) o = o.map(v => l + (v - l) * (1 - l) / (x - l));
  return o;
}
const setLum = (c: number[], l: number) => clip(c.map(v => v + l - lum(c)));
function setSat(c: number[], s: number) {
  const order = [0, 1, 2].sort((a, b) => c[a] - c[b]), [mn, md, mx] = order, o = [0, 0, 0];
  if (c[mx] > c[mn]) { o[md] = (c[md] - c[mn]) * s / (c[mx] - c[mn]); o[mx] = s; }
  return o;
}
const sep = (f: (b: number, s: number) => number) => (b: number[], s: number[]) => b.map((v, i) => f(v, s[i]));
const hard = (b: number, s: number) => (s <= 0.5 ? b * 2 * s : b + (2 * s - 1) - b * (2 * s - 1));
const MODES: Record<string, (b: number[], s: number[]) => number[]> = {
  normal: (_b, s) => s,
  multiply: sep((b, s) => b * s),
  screen: sep((b, s) => b + s - b * s),
  overlay: sep((b, s) => hard(s, b)),
  darken: sep(Math.min),
  lighten: sep(Math.max),
  'color-dodge': sep((b, s) => (b === 0 ? 0 : s === 1 ? 1 : Math.min(1, b / (1 - s)))),
  'color-burn': sep((b, s) => (b === 1 ? 1 : s === 0 ? 0 : 1 - Math.min(1, (1 - b) / s))),
  'hard-light': sep(hard),
  'soft-light': sep((b, s) => (s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b))),
  difference: sep((b, s) => Math.abs(b - s)),
  exclusion: sep((b, s) => b + s - 2 * b * s),
  lighter: sep((b, s) => Math.min(1, b + s)),
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
};
/** A layer of SOURCE at `opacity` in a blend mode over an opaque BACKDROP. */
function blended(mode: string, opacity: number): number[] {
  const b = BACKDROP.map(v => v / 255), s = SOURCE.map(v => v / 255);
  // (Lighter adds the layer's light to what is under it: at half opacity, half of it)
  if (mode === 'lighter') return [...b.map((v, i) => Math.round(Math.min(1, v + s[i] * opacity) * 255)), 255];
  const m = MODES[mode](b, s);
  return [...b.map((v, i) => Math.round((v + (m[i] - v) * opacity) * 255)), 255];
}
const css = (c: C) => `rgb(${c.join(',')})`;

test.describe('rendering: blend modes', () => {
  test('every blend mode gives the colour the compositing formulas give, at full and at half opacity', async ({ app }) => {
    const modes = Object.keys(MODES);
    const got = await app.evaluate(async ([modes, back, src]) => {
      const pp = window.__photopane;
      // one column per mode: the layer at full opacity on top, at half opacity below
      await pp.newDocument({ width: modes.length * 10, height: 20, background: back as string });
      for (let i = 0; i < modes.length; i++) {
        await pp.addLayer({ name: modes[i], x: i * 10, y: 0, width: 10, height: 10, fill: src as string, blend: modes[i] as never });
        await pp.addLayer({ name: modes[i] + ' 50%', x: i * 10, y: 10, width: 10, height: 10, fill: src as string, blend: modes[i] as never, opacity: 0.5 });
      }
      return (modes as string[]).map((_m, i) => [pp.pixel(i * 10 + 5, 5), pp.pixel(i * 10 + 5, 15)]);
    }, [modes, css(BACKDROP), css(SOURCE)] as const);
    const wrong: string[] = [];
    modes.forEach((m, i) => {
      for (const [k, opacity] of [[0, 1], [1, 0.5]] as const) {
        const want = blended(m, opacity), have = got[i][k];
        if (have.some((v, j) => Math.abs(v - want[j]) > 3)) wrong.push(`${m} at ${opacity * 100}%: expected about [${want}], got [${have}]`);
      }
    });
    expect(wrong).toEqual([]);
  });

  test('the modes of the Layers panel are all checked here', async () => {
    // (a mode added to the editor has to be added to the table above)
    const { BLEND_MODES } = await import('../../src/core/layer');
    expect(BLEND_MODES.filter(m => m !== '-').sort()).toEqual(Object.keys(MODES).sort());
  });
});

/* ---------------- layers ---------------- */

test.describe('rendering: layers', () => {
  test('opacity, fill opacity, hidden layers, masks, clipping and groups', async ({ app }) => {
    const ids = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 40, background: '#ffffff' });
      const half = await pp.addLayer({ name: 'Half', x: 0, y: 0, width: 20, height: 40, fill: '#000000', opacity: 0.5 });
      const fill = await pp.addLayer({ name: 'Fill', x: 20, y: 0, width: 20, height: 40, fill: '#000000', fillOpacity: 0.25 });
      await pp.addLayer({ name: 'Hidden', x: 40, y: 0, width: 20, height: 40, fill: '#000000', visible: false });
      // a mask that shows the top half only
      const masked = await pp.addLayer({ name: 'Masked', x: 60, y: 0, width: 20, height: 40, fill: '#ff0000' });
      await pp.select({ rect: [60, 0, 20, 20] });
      await pp.run('maskReveal');
      await pp.select(null);
      // a base of the top half, and a layer clipped to it
      await pp.addLayer({ name: 'Base', x: 80, y: 0, width: 20, height: 20, fill: '#00ff00' });
      const clipped = await pp.addLayer({ name: 'Clipped', x: 80, y: 0, width: 20, height: 40, fill: '#0000ff', clipped: true });
      // a group at half opacity holding two layers, one over the other
      await pp.run('newGroup');
      const group = pp.layer();
      await pp.addLayer({ name: 'In group', x: 100, y: 0, width: 20, height: 40, fill: '#000000' });
      await pp.addLayer({ name: 'In group 2', x: 100, y: 0, width: 20, height: 20, fill: '#000000' });
      await pp.setLayer(group.id, { opacity: 0.5 });
      return { half: half.id, fill: fill.id, masked: masked.id, clipped: clipped.id, group: group.id };
    });
    expectColor(await pixel(app, 10, 20), [128, 128, 128, 255], 2, 'half opacity');
    expectColor(await pixel(app, 30, 20), [191, 191, 191, 255], 2, 'fill opacity 25 %');
    expectColor(await pixel(app, 50, 20), [255, 255, 255, 255], 0, 'hidden layer');
    expectColor(await pixel(app, 70, 10), [255, 0, 0, 255], 0, 'mask: shown part');
    expectColor(await pixel(app, 70, 30), [255, 255, 255, 255], 0, 'mask: hidden part');
    expectColor(await pixel(app, 90, 10), [0, 0, 255, 255], 0, 'clipped layer over its base');
    expectColor(await pixel(app, 90, 30), [255, 255, 255, 255], 0, 'clipped layer beyond its base');
    // the group is put together first, then shown at half: two black layers one over the other are still half
    expectColor(await pixel(app, 110, 10), [128, 128, 128, 255], 2, 'group opacity, two layers');
    expectColor(await pixel(app, 110, 30), [128, 128, 128, 255], 2, 'group opacity, one layer');
    // a layer's own pixels are read as they are, whatever is over them
    expect(await pixel(app, 70, 30, ids.masked)).toEqual([255, 0, 0, 255]);
    expect(await pixel(app, 10, 20, ids.half)).toEqual([0, 0, 0, 255]);

    await app.evaluate(() => window.__photopane.run('maskToggle'));    // (the group has none: nothing happens)
    await app.evaluate(id => window.__photopane.setActiveLayer(id), ids.masked);
    await app.evaluate(() => window.__photopane.run('maskToggle'));
    expectColor(await pixel(app, 70, 30), [255, 0, 0, 255], 0, 'mask switched off');
  });
});

/* ---------------- clipping masks ---------------- */

test.describe('rendering: clipping masks', () => {
  const CLIP: C = [240, 200, 40], HALF = 128;
  /** An opaque clipped colour where its base is covered by HALF of 255, over white. */
  const atEdge = (c: C) => [...c.map(v => Math.round((v * HALF + 255 * (255 - HALF)) / 255)), 255];

  test('a layer clipped to a base with a soft edge shows no outline of the base: on screen, in a saved file, flattened', async ({ app }) => {
    // a black base whose left column is half covered (an antialiased edge), on white, and a layer clipped to it
    const got = await app.evaluate(async ([clip, half]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 40, height: 20, background: '#ffffff' });
      const W = 20, H = 10, px = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < W * H; i++) px[i * 4 + 3] = i % W === 0 ? half as number : 255;
      await pp.addLayer({ name: 'Base', x: 10, y: 5, width: W, height: H, pixels: px });
      await pp.addLayer({ name: 'Photo', fill: clip as string, clipped: true });
      // (the screen's preview while the picture changes is composited apart from the full picture)
      const preview = pp.app.doc!.previewComposite({ w: 40, h: 20, sx: 1, sy: 1, ox: 0, oy: 0 });
      const read = (x: number, y: number) => [...preview.getContext('2d')!.getImageData(x, y, 1, 1).data];
      return { edge: pp.pixel(10, 8), inside: pp.pixel(15, 8), previewEdge: read(10, 8), png: pp.base64(await pp.exportBytes('png')) };
    }, [css(CLIP), HALF] as const);
    const want = atEdge(CLIP);
    expectColor(got.inside, [...CLIP, 255], 0, 'inside the base');
    expectColor(got.edge, want, 3, 'on the soft edge');
    expectColor(got.previewEdge, want, 3, 'on the soft edge, in the preview');
    const file = await decode(app, unb64(got.png), [[10, 8], [15, 8]]);
    expectColor(file.colors[0], want, 3, 'on the soft edge, in the saved PNG');
    expectColor(file.colors[1], [...CLIP, 255], 1, 'inside the base, in the saved PNG');

    // a blend mode too: Screen over black gives the clipped colour itself, on the edge as well
    await app.evaluate(() => window.__photopane.setLayer(undefined, { blend: 'screen' }));
    expectColor(await pixel(app, 10, 8), want, 3, 'Screen, on the soft edge');
    expectColor(await pixel(app, 15, 8), [...CLIP, 255], 1, 'Screen, inside the base');

    await app.evaluate(() => window.__photopane.setLayer(undefined, { blend: 'normal' }));
    await app.evaluate(() => window.__photopane.run('flatten'));
    expectColor(await pixel(app, 10, 8), want, 3, 'on the soft edge, flattened');
  });

  test('a layer clipped in a blend mode blends with its base, inside it and on its soft edge, with a mask or without', async ({ app }) => {
    // a grey base (its left column half covered) on white, and a layer clipped to it in Multiply at 75 %
    const GREY = 128, OPACITY = 0.75;
    await app.evaluate(async ([clip, grey, half, opacity]) => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 40, height: 20, background: '#ffffff' });
      const W = 20, H = 10, px = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < W * H; i++) { px.fill(grey as number, i * 4, i * 4 + 3); px[i * 4 + 3] = i % W === 0 ? half as number : 255; }
      await pp.addLayer({ name: 'Base', x: 10, y: 5, width: W, height: H, pixels: px });
      await pp.addLayer({ name: 'Photo', fill: clip as string, clipped: true, blend: 'multiply', opacity: opacity as number });
    }, [css(CLIP), GREY, HALF, OPACITY] as const);
    // the clipped layer blended with the base's colour (Multiply) at its opacity αc, the result within the base's
    // coverage αb, over white
    const shown = (ab: number) => [...CLIP.map(v => {
      const cb = GREY / 255, cs = v / 255, ac = OPACITY;
      return Math.round((ab * ((1 - ac) * cb + ac * cb * cs) + (1 - ab)) * 255);
    }), 255];
    const check = async (what: string) => {
      expectColor(await pixel(app, 15, 8), shown(1), 3, `${what}, inside the base`);
      expectColor(await pixel(app, 10, 8), shown(HALF / 255), 3, `${what}, on the soft edge`);
    };
    await check('Multiply');
    // (a layer with a mask is drawn through a temporary canvas, one without straight from its own)
    await app.evaluate(() => window.__photopane.run('maskReveal'));
    expect((await app.evaluate(() => window.__photopane.layer())).mask).toBeTruthy();
    await check('Multiply, with a mask');
  });

  test('a clipped layer of a colour that changes nothing in its blend mode changes nothing, on a feathered edge too', async ({ app }) => {
    // a base fading from nothing to full over 17 columns, and a layer of one colour clipped to it, shown and hidden
    const cases: [string, string, number, string, string][] = [
      ['Screen, black, over a white base on white', '#ffffff', 255, '#000000', 'screen'],
      ['Overlay, mid grey, over a white base on white', '#ffffff', 255, '#808080', 'overlay'],
      ['Screen, black, over a grey base on black', '#000000', 128, '#000000', 'screen'],
      ['Multiply, white, over a grey base on black', '#000000', 128, '#ffffff', 'multiply'],
    ];
    for (const [what, back, grey, colour, blend] of cases) {
      const r = await app.evaluate(async ([back, grey, colour, blend]) => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 21, height: 4, background: back as string });
        const W = 17, H = 4, px = new Uint8ClampedArray(W * H * 4);
        for (let i = 0; i < W * H; i++) { px.fill(grey as number, i * 4, i * 4 + 3); px[i * 4 + 3] = Math.round((i % W) * 255 / 16); }
        await pp.addLayer({ name: 'Base', x: 2, y: 0, width: W, height: H, pixels: px });
        const row = () => Array.from(pp.pixels({ y: 1, h: 1 }).data);
        const before = row();
        const l = await pp.addLayer({ name: 'Colour', fill: colour as string, clipped: true, blend: blend as never });
        const shown = row();
        await pp.setLayer(l.id, { visible: false });
        return { before, shown, hidden: row() };
      }, [back, grey, colour, blend] as const);
      expect(r.hidden, what).toEqual(r.before);
      const off = r.shown.map((v, i) => Math.abs(v - r.before[i]));
      expect(Math.max(...off), `${what}: the row with the layer shown against without it`).toBeLessThanOrEqual(2);
    }
  });

  test('the style of a clipped layer shows on its base beyond the layer\'s own pixels: a drop shadow', async ({ app }) => {
    const got = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 40, height: 40, background: '#ffffff' });
      await pp.addLayer({ name: 'Base', fill: '#808080' });
      // a small square clipped to it, with a hard black shadow 10 px below it, on the base
      await pp.addLayer({
        name: 'Square', x: 5, y: 5, width: 10, height: 10, fill: '#ff0000', clipped: true,
        effects: { dropShadow: [{ enabled: true, angle: 90, distance: 10, size: 0, spread: 0, opacity: 1, blend: 'normal', color: { r: 0, g: 0, b: 0 } }] },
      });
      return { square: pp.pixel(10, 10), shadow: pp.pixel(10, 22), beside: pp.pixel(30, 22) };
    });
    expectColor(got.square, [255, 0, 0, 255], 1, 'the square');
    expectColor(got.shadow, [0, 0, 0, 255], 2, 'its shadow, on the base');
    expectColor(got.beside, [128, 128, 128, 255], 1, 'the base beside it');
  });

  test('painting on a clipped layer and on its base redraws the part painted as the whole picture drawn again shows it', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: '#ffffff' });
      await pp.addLayer({ name: 'Base', x: 20, y: 20, width: 160, height: 80, fill: '#808080' });
      // two layers clipped to it: one in Multiply over all of it, one in Normal at half opacity over its middle
      await pp.addLayer({ name: 'Multiply', fill: 'rgb(240,200,40)', clipped: true, blend: 'multiply' });
      await pp.addLayer({ name: 'Normal', x: 60, y: 0, width: 80, height: 120, fill: 'rgb(40,120,240)', clipped: true, opacity: 0.5 });
      await pp.setTool('brush', { size: 12, hardness: 100, opacity: 100, flow: 100, pressure: false });
      await pp.setColors({ fg: [200, 30, 30] });
    });
    // the layer to paint on, and the picture composited as it is now: what a stroke changes is then composited
    // again in parts, over it (as on screen at 100 %)
    const layer = (name: string) => app.evaluate(async name => {
      const pp = window.__photopane;
      await pp.setActiveLayer(pp.layers().find(l => l.name === name)!.id);
      pp.pixel(0, 0);
    }, name);
    const before = await pixels(app);
    // (strokes across the base's edges and the clipped layers' ones, with the mouse)
    await layer('Normal');
    await drag(app, [10, 30], [190, 90]);
    await layer('Multiply');
    await drag(app, [10, 60], [190, 60]);
    await layer('Base');
    await drag(app, [30, 110], [170, 10]);
    const kept = await pixels(app);
    expect(difference(kept, before).max, 'the strokes changed the picture').toBeGreaterThan(100);
    await app.evaluate(() => window.__photopane.app.doc!.invalidate());
    const whole = await pixels(app);
    const diff = difference(kept, whole);
    expect(diff.max, `the picture redrawn in parts against all of it (mean ${diff.mean})`).toBeLessThanOrEqual(2);
  });

  test('a rectangle drawn with the Shape tool between pixels, with a photo clipped to it, has no dark outline', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: '#ffffff' });
      pp.app.viewport.setZoom(1.5);
      // (a shape is filled with the foreground colour)
      await pp.setColors({ fg: [0, 0, 0] });
      await pp.setTool('shape', { kind: 'rect', fill: true, strokeWidth: 0, radius: 0, layer: 'new' });
    });
    // (at 150 % the corners fall between the picture's pixels: the rectangle's edges are soft)
    await drag(app, [20.4, 20.3], [150.6, 90.7]);
    const r = await app.evaluate(async () => {
      const pp = window.__photopane, shape = pp.layer();
      const own = pp.pixels({ layer: shape.id }).data;
      let soft = 0;
      for (let i = 3; i < own.length; i += 4) if (own[i] > 0 && own[i] < 255) soft++;
      await pp.addLayer({ name: 'Photo', fill: 'rgb(250,250,250)', clipped: true });
      const d = pp.pixels().data;
      let darkest = 255;
      for (let i = 0; i < d.length; i += 4) darkest = Math.min(darkest, d[i], d[i + 1], d[i + 2]);
      return { kind: shape.kind, soft, darkest };
    });
    expect(r.kind).toBe('raster');
    expect(r.soft, 'the rectangle has soft edges').toBeGreaterThan(0);
    // (between the photo's 250 and the white around it, nothing darker)
    expect(r.darkest, 'the darkest pixel of the picture').toBeGreaterThanOrEqual(248);
  });
});

/* ---------------- layer effects ---------------- */

/**
 * Reference values: a blue 40 × 40 square at (30, 30) on white with one effect, read at fixed points. Effects with
 * hard edges are exact; blurred ones are compared loosely (the browsers and the video card or the processor blur
 * a little differently), at points away from their steepest parts.
 */
const BLUE = [32, 64, 224], WHITE = [255, 255, 255], RED = [255, 0, 0];
const EFFECTS: { name: string; fx: Record<string, unknown>; tol: number; at: [number, number, number[]][] }[] = [
  {
    name: 'a stroke outside', tol: 2, fx: { stroke: [{ enabled: true, size: 4, color: { r: 255, g: 0, b: 0 }, position: 'outside' }] },
    at: [[50, 50, BLUE], [31, 50, BLUE], [28, 50, RED], [27, 50, RED], [50, 28, RED], [50, 72, RED], [72, 50, RED], [25, 50, WHITE], [50, 75, WHITE]],
  },
  {
    name: 'a stroke inside', tol: 2, fx: { stroke: [{ enabled: true, size: 4, color: { r: 255, g: 0, b: 0 }, position: 'inside' }] },
    at: [[50, 50, BLUE], [36, 50, BLUE], [31, 50, RED], [50, 32, RED], [50, 68, RED], [32, 32, RED], [28, 50, WHITE], [50, 72, WHITE]],
  },
  {
    name: 'a stroke on the edge', tol: 2, fx: { stroke: [{ enabled: true, size: 6, color: { r: 255, g: 0, b: 0 }, position: 'center' }] },
    at: [[50, 50, BLUE], [34, 50, BLUE], [30, 50, RED], [29, 50, RED], [50, 69, RED], [50, 70, RED], [26, 50, WHITE]],
  },
  {
    name: 'a colour overlay at half opacity', tol: 2, fx: { colorOverlay: [{ enabled: true, color: { r: 0, g: 200, b: 0 }, opacity: 0.5 }] },
    at: [[50, 50, [16, 132, 112]], [31, 31, [16, 132, 112]], [28, 50, WHITE]],
  },
  {
    name: 'a hard drop shadow, straight down', tol: 2, fx: { dropShadow: [{ enabled: true, angle: 90, distance: 10, size: 0, spread: 0, opacity: 0.5 }] },
    at: [[50, 50, BLUE], [50, 68, BLUE], [50, 72, [127, 127, 127]], [50, 79, [127, 127, 127]], [31, 79, [127, 127, 127]], [50, 84, WHITE], [28, 50, WHITE], [50, 28, WHITE]],
  },
  {
    name: 'a soft drop shadow', tol: 14, fx: { dropShadow: [{ enabled: true, angle: 90, distance: 10, size: 8, spread: 0, opacity: 1, blend: 'normal' }] },
    at: [[50, 50, BLUE], [50, 72, [8, 8, 8]], [50, 79, [116, 116, 116]], [22, 50, [248, 248, 248]], [50, 84, [220, 220, 220]], [50, 24, WHITE], [10, 10, WHITE]],
  },
  {
    name: 'a gradient overlay, bottom to top', tol: 3, fx: { gradientOverlay: [{ enabled: true, angle: 90 }] },
    at: [[50, 32, [239, 239, 239]], [50, 37, [207, 207, 207]], [50, 50, [124, 124, 124]], [31, 50, [124, 124, 124]], [50, 68, [9, 9, 9]], [28, 50, WHITE]],
  },
  {
    name: 'a gradient overlay, left to right', tol: 3, fx: { gradientOverlay: [{ enabled: true, angle: 0 }] },
    at: [[31, 50, [9, 9, 9]], [36, 50, [41, 41, 41]], [50, 50, [131, 131, 131]], [50, 32, [131, 131, 131]], [67, 67, [239, 239, 239]]],
  },
  {
    name: 'a hard inner shadow from the top', tol: 2, fx: { innerShadow: [{ enabled: true, angle: 90, distance: 6, size: 0, opacity: 1, blend: 'normal' }] },
    at: [[50, 32, [0, 0, 0]], [32, 32, [0, 0, 0]], [50, 37, BLUE], [50, 68, BLUE], [50, 28, WHITE]],
  },
  {
    name: 'an outer glow', tol: 14, fx: { outerGlow: { enabled: true, size: 8, opacity: 1, blend: 'normal', color: { r: 255, g: 0, b: 0 } } },
    at: [[50, 50, BLUE], [31, 50, BLUE], [28, 50, [255, 71, 71]], [50, 28, [255, 71, 71]], [22, 50, [255, 240, 240]], [50, 79, [255, 252, 252]], [10, 10, WHITE]],
  },
  {
    name: 'an inner glow', tol: 14, fx: { innerGlow: { enabled: true, size: 8, opacity: 1, blend: 'normal', color: { r: 255, g: 0, b: 0 } } },
    at: [[50, 50, BLUE], [31, 50, [192, 18, 62]], [50, 68, [192, 18, 62]], [32, 32, [244, 4, 12]], [28, 50, WHITE]],
  },
  {
    name: 'a bevel', tol: 8, fx: { bevel: { enabled: true, size: 6 } },
    at: [[50, 50, BLUE], [50, 32, [165, 178, 243]], [32, 32, [190, 199, 246]], [50, 68, [8, 16, 56]], [67, 67, [8, 16, 56]], [28, 50, WHITE]],
  },
  {
    name: 'satin', tol: 8, fx: { satin: { enabled: true } },
    at: [[50, 50, [16, 32, 113]], [31, 50, [30, 60, 209]], [50, 37, [19, 39, 138]], [32, 32, [21, 42, 148]], [28, 50, WHITE]],
  },
];

test.describe('rendering: layer effects', () => {
  for (const e of EFFECTS) {
    test(e.name, async ({ app }) => {
      const got = await app.evaluate(async ([fx, pts]) => {
        const pp = window.__photopane;
        await pp.newDocument({ width: 100, height: 100 });
        await pp.addLayer({ x: 30, y: 30, width: 40, height: 40, fill: '#2040e0', effects: fx as never });
        return (pts as number[][]).map(p => pp.pixel(p[0], p[1]));
      }, [e.fx, e.at.map(p => [p[0], p[1]])] as const);
      const wrong = e.at.flatMap(([x, y, want], i) => (got[i].slice(0, 3).some((v, k) => Math.abs(v - want[k]) > e.tol) ? [`at (${x}, ${y}): expected about [${want}] (±${e.tol}), got [${got[i].slice(0, 3)}]`] : []));
      expect(wrong).toEqual([]);
    });
  }

  test('a fill opacity of zero leaves the effects: only the stroke shows', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 100 });
      await pp.addLayer({ x: 30, y: 30, width: 40, height: 40, fill: '#2040e0', fillOpacity: 0, effects: { stroke: [{ enabled: true, size: 4, color: { r: 255, g: 0, b: 0 }, position: 'outside' }] } });
    });
    expectColor(await pixel(app, 50, 50), [255, 255, 255, 255], 1);
    expectColor(await pixel(app, 28, 50), [255, 0, 0, 255], 1);
  });

  test('an effect hidden with its eye is not drawn, and several strokes are drawn one around the other', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 100, height: 100 });
      await pp.addLayer({
        x: 30, y: 30, width: 40, height: 40, fill: '#2040e0',
        effects: { stroke: [{ enabled: true, size: 3, color: { r: 255, g: 0, b: 0 }, position: 'outside' }, { enabled: true, size: 8, color: { r: 0, g: 0, b: 0 }, position: 'outside' }], colorOverlay: [{ enabled: false, _hidden: true, color: { r: 0, g: 200, b: 0 } }] },
      });
    });
    expectColor(await pixel(app, 50, 50), [32, 64, 224, 255], 1, 'the overlay is hidden');
    expectColor(await pixel(app, 28, 50), [255, 0, 0, 255], 1, 'the first stroke is on top');
    expectColor(await pixel(app, 24, 50), [0, 0, 0, 255], 1, 'the second reaches further');
    expectColor(await pixel(app, 20, 50), [255, 255, 255, 255], 1);
  });
});

/* ---------------- brush ---------------- */

/** What a stroke left on the layer: the box around it, how many pixels are more than half covered, and some alphas. */
const strokeStats = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const p = window.__photopane.pixels({ layer: window.__photopane.layer().id }), d = p.data;
  let x0 = p.width, y0 = p.height, x1 = -1, y1 = -1, solid = 0;
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    const a = d[(y * p.width + x) * 4 + 3];
    if (a) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (a >= 128) solid++;
  }
  return { x0, y0, x1, y1, solid };
});
const paintDoc = (page: import('@playwright/test').Page, brush: Record<string, unknown>, tool = 'brush') => page.evaluate(async ([brush, tool]) => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 200, height: 100 });
  await pp.addLayer({ name: 'Paint' });
  await pp.setColors({ fg: [255, 0, 0] });
  await pp.setTool(tool as string, { size: 20, hardness: 100, opacity: 100, flow: 100, pressure: false, ...(brush as object) });
}, [brush, tool] as const);
const alpha = async (page: import('@playwright/test').Page, x: number, y: number) => (await page.evaluate(([x, y]) => window.__photopane.pixel(x, y, { layer: window.__photopane.layer().id }), [x, y] as const))[3];

test.describe('rendering: a brush stroke along fixed points', () => {
  test('a hard round brush leaves a line of its width with round ends, in the colour, as one History step', async ({ app }) => {
    await paintDoc(app, {});
    await app.evaluate(() => window.__photopane.stroke([[40, 50], [100, 50], [160, 50]]));
    const id = (await app.evaluate(() => window.__photopane.layer())).id;
    for (const [x, y] of [[40, 50], [100, 50], [160, 50], [100, 42], [100, 58], [32, 50], [168, 50]]) expect(await pixel(app, x, y, id), `(${x}, ${y})`).toEqual([255, 0, 0, 255]);
    for (const [x, y] of [[100, 38], [100, 62], [28, 50], [172, 50], [32, 41]]) expect((await pixel(app, x, y, id))[3], `(${x}, ${y})`).toBe(0);
    const s = await strokeStats(app);
    // 20 px wide from x = 30 to 170, y = 40 to 60 (the edge pixel is partly covered)
    expect(Math.abs(s.x0 - 30) <= 1 && Math.abs(s.x1 - 169) <= 1 && Math.abs(s.y0 - 40) <= 1 && Math.abs(s.y1 - 59) <= 1, JSON.stringify(s)).toBe(true);
    // the area of a 120 × 20 bar with two half discs of radius 10
    const area = 120 * 20 + Math.PI * 100;
    expect(Math.abs(s.solid - area) / area, `covered ${s.solid} px of about ${Math.round(area)}`).toBeLessThan(0.03);
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new', 'cmd.newLayer', 'h.brush']);
    expectColor(await pixel(app, 100, 50), [255, 0, 0, 255], 0, 'the picture');
  });

  test('a soft brush fades evenly to both sides', async ({ app }) => {
    await paintDoc(app, { size: 40, hardness: 0 });
    await app.evaluate(() => window.__photopane.stroke([[40, 50], [160, 50]]));
    // (the line runs along y = 50, between two rows of pixels: row 49 mirrors row 50, row 44 mirrors row 55)
    const a = await Promise.all([50, 44, 38, 33, 55, 61, 66, 28, 71].map(y => alpha(app, 100, y)));
    expect(a[0]).toBe(255);
    expect(a[1]).toBeGreaterThan(a[2]);
    expect(a[2]).toBeGreaterThan(a[3]);
    expect(a[3]).toBeGreaterThan(0);
    for (const [up, down] of [[1, 4], [2, 5], [3, 6]]) expect(Math.abs(a[up] - a[down]), `alpha ${a[up]} above, ${a[down]} below`).toBeLessThanOrEqual(3);
    expect(a[7]).toBe(0);
    expect(a[8]).toBe(0);
    // the colour is the brush's wherever anything was painted, not darkened by the soft edge
    const id = (await app.evaluate(() => window.__photopane.layer())).id;
    expect((await pixel(app, 100, 36, id)).slice(0, 3)).toEqual([255, 0, 0]);
  });

  test('Flow below 100 paints at the set flow: one dab at 50 % is half covered', async ({ app }) => {
    await paintDoc(app, { size: 30, flow: 50 });
    await app.evaluate(() => window.__photopane.stroke([[100, 50]]));
    expect(Math.abs(await alpha(app, 100, 50) - 128), `alpha ${await alpha(app, 100, 50)}`).toBeLessThanOrEqual(3);
    // the same with a selection around it
    await paintDoc(app, { size: 30, flow: 50 });
    await app.evaluate(async () => { await window.__photopane.select({ rect: [50, 10, 100, 80] }); await window.__photopane.stroke([[100, 50]]); });
    expect(Math.abs(await alpha(app, 100, 50) - 128), `alpha ${await alpha(app, 100, 50)} with a selection`).toBeLessThanOrEqual(3);
  });

  test('Opacity limits the whole stroke, however many dabs overlap', async ({ app }) => {
    await paintDoc(app, { opacity: 50 });
    await app.evaluate(() => window.__photopane.stroke([[40, 50], [160, 50], [40, 50]]));
    for (const x of [45, 100, 155]) expect(Math.abs(await alpha(app, x, 50) - 128), `alpha at x = ${x}`).toBeLessThanOrEqual(2);
    expectColor(await pixel(app, 100, 50), [255, 128, 128, 255], 2, 'the picture');
  });

  test('a stroke stays inside the selection and the picture', async ({ app }) => {
    await paintDoc(app, {});
    await app.evaluate(async () => { await window.__photopane.select({ rect: [80, 30, 40, 40] }); await window.__photopane.stroke([[-20, 50], [230, 50]]); });
    const s = await strokeStats(app);
    expect(s).toMatchObject({ x0: 80, x1: 119, solid: 40 * 20 });
    expect((await app.evaluate(() => window.__photopane.layer())).width).toBe(200);
  });

  test('the eraser removes what the brush painted', async ({ app }) => {
    await paintDoc(app, {});
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.stroke([[40, 50], [160, 50]]);
      await pp.setTool('eraser', { size: 10, hardness: 100, opacity: 100, flow: 100 });
      await pp.stroke([[100, 20], [100, 80]]);
    });
    expect(await alpha(app, 100, 50)).toBe(0);
    expect(await alpha(app, 90, 50)).toBe(255);
    expect(await alpha(app, 110, 50)).toBe(255);
    expectColor(await pixel(app, 100, 50), [255, 255, 255, 255], 0, 'the picture');
  });

  test('Shift+click draws a straight line from the last point of this picture, never from another picture\'s', async ({ app }) => {
    await paintDoc(app, { size: 10 });
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.stroke([[20, 20]]);
      await pp.stroke([[180, 20]], { shift: true });
    });
    expect(await alpha(app, 100, 20)).toBe(255);
    // another picture: its first Shift+click is only a click
    await paintDoc(app, { size: 10 });
    await app.evaluate(() => window.__photopane.stroke([[180, 80]], { shift: true }));
    expect(await alpha(app, 180, 80)).toBe(255);
    expect(await alpha(app, 100, 50)).toBe(0);
    expect((await strokeStats(app)).x0).toBeGreaterThan(170);
  });

  test('Blur does not darken an edge next to transparency', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 100, background: null });
      await pp.fillRect(undefined, { x: 0, y: 0, w: 100, h: 100 }, '#ff0000');
      await pp.setTool('blur', { size: 40, hardness: 50, strength: 100 });
      for (let i = 0; i < 3; i++) await pp.stroke([[100, 20], [100, 50], [100, 80]]);
    });
    const r = await app.evaluate(() => {
      const p = window.__photopane.pixels(), d = p.data;
      let soft = 0, dark = 0, minRed = 255;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 8 && d[i + 3] < 248) soft++;
        // (a colour under a faint alpha is rounded coarsely: looked at where it shows)
        if (d[i + 3] >= 32) { minRed = Math.min(minRed, d[i]); if (d[i] < 235 || d[i + 1] > 20 || d[i + 2] > 20) dark++; }
      }
      return { soft, dark, minRed };
    });
    expect(r.soft, 'the edge was blurred').toBeGreaterThan(200);
    expect(r.dark, `pixels off the red (the darkest red ${r.minRed})`).toBe(0);
    expect(await app.evaluate(() => window.__photopane.history().steps.filter(s => s === 'tool.blur').length)).toBe(3);
  });
});
