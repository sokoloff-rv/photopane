import { test, expect, clickAt, memoryFile, waitForWrites, b64 } from './helpers';
import type { Page } from '@playwright/test';
import { textPsdFile } from '../helpers/psd';

/*
 * Typing redraws only the part of the picture the text is in: the picture must stay exactly what it is
 * when drawn as a whole, with no trace of the letters that were there before.
 */

type Scene = 'layers' | 'styled' | 'group' | 'besideGroup' | 'clipped' | 'wholeGroup' | 'edge' | 'rotated' | 'box';
const W = 700, H = 460;

/** A picture with a text layer in it among others, finished, the Type tool chosen; the counting of whole redraws on. */
const build = (app: Page, scene: Scene, size: [number, number] = [W, H]) => app.evaluate(async ([scene, W, H]) => {
  const pp = window.__photopane, { Layer, newRasterLayer } = pp.internals;
  await pp.newDocument({ width: W, height: H, background: '#ffffff' });
  const d = pp.app.doc!;
  const put = (l: InstanceType<typeof Layer>, into = d.root) => { into.children.push(l); l.parent = into; return l; };
  const raster = (name: string, x: number, y: number, w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) => {
    const l = newRasterLayer(name, w, h, x, y);
    draw(l.content.ctx);
    return l;
  };
  // (a picture where any part drawn in a wrong place shows: colours that change all over it)
  put(raster('photo', 0, 0, W, H, g => {
    const c = g.createLinearGradient(0, 0, W, H);
    c.addColorStop(0, '#4070b0'); c.addColorStop(0.5, '#e0c080'); c.addColorStop(1, '#305030');
    g.fillStyle = c; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 60; i++) { g.fillStyle = `hsla(${i * 47}, 70%, 60%, .4)`; g.fillRect((i * 97) % W, (i * 61) % H, 50, 34); }
  }));
  const l = new Layer('text', 'typed');
  l.text = {
    text: 'Typed text', font: 'Arial', size: 44, ax: W / 2, ay: 150, color: { r: 20, g: 20, b: 90 }, bold: false, italic: false, underline: true,
    align: 'center', leading: 1.2, tracking: 0, box: null,
  };
  const shadow = (e: typeof l.effects, distance: number, size: number) => Object.assign(e.dropShadow[0], { enabled: true, distance, size, opacity: 0.9 });
  const stroke = (e: typeof l.effects, size: number) => Object.assign(e.stroke[0], { enabled: true, size, color: { r: 255, g: 240, b: 60 } });
  const group = () => put(new Layer('group', 'group'));
  if (scene === 'layers') {
    const g = group();
    g.opacity = 0.9;
    g.addMask(W, H).ctx.clearRect(W / 2 + 60, 0, 60, H);
    put(l, g);
    const c = put(raster('clipped', 0, 0, W, H, g => { g.fillStyle = '#d03030'; g.fillRect(0, 0, W / 2, H); }), g);
    c.clipped = true;
    put(raster('multiply', 0, 170, W, 40, g => { g.fillStyle = '#80c0ff'; g.fillRect(0, 0, W, 40); })).blend = 'multiply';
    // (a group with a style that is hidden costs nothing)
    const hidden = group();
    hidden.visible = false;
    shadow(hidden.effects, 20, 10);
    put(raster('hidden', 200, 100, 200, 200, g => g.fillRect(0, 0, 200, 200)), hidden);
  } else if (scene === 'styled') {
    // (a layer below the text whose shadow alone reaches it)
    shadow(put(raster('far below', 200, 400, 120, 30, g => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 120, 30); })).effects, 200, 10).angle = -90;
    shadow(l.effects, 50, 24); stroke(l.effects, 9);
    put(l);
  } else if (scene === 'group') {
    const g = group();
    shadow(g.effects, 90, 10); stroke(g.effects, 6);
    put(raster('beside', 30, 330, 120, 60, g => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 120, 60); }), g);
    shadow(l.effects, 14, 10);
    put(l, g);
  } else if (scene === 'besideGroup') {
    // (plain text, not in the group nor near it)
    const g = group();
    shadow(g.effects, 10, 10); stroke(g.effects, 6);
    put(raster('in the group', 40, 380, W - 80, 40, g => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, W - 80, 40); }), g);
    put(l);
  } else if (scene === 'clipped') {
    const base = put(raster('base', 120, 100, W - 240, 200, g => { g.fillStyle = '#f0f0f0'; g.beginPath(); g.ellipse((W - 240) / 2, 100, (W - 240) / 2, 98, 0, 0, 7); g.fill(); }));
    shadow(base.effects, 20, 10);
    l.clipped = true;
    put(l);
  } else if (scene === 'wholeGroup') {
    // (a group's gradient follows the bounds of all it holds)
    const g = group();
    Object.assign(g.effects.gradientOverlay[0], { enabled: true, opacity: 0.7, angle: 0 });
    Object.assign(g.effects.innerShadow[0], { enabled: true, distance: 12, size: 10 });
    put(raster('beside', W - 90, 20, 90, 400, g => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 90, 400); }), g);
    put(l, g);
  } else if (scene === 'edge') {
    // (over the picture's corner, in a group with a style of every sort: out of the shape, inside it, softened past it)
    const g = group();
    stroke(g.effects, 8); Object.assign(g.effects.innerShadow[0], { enabled: true, distance: 8, size: 6 });
    Object.assign(g.effects.bevel, { enabled: true, style: 'outer', size: 3, soften: 10 });
    put(raster('beside', 30, 330, 120, 60, g => { g.fillStyle = '#ffffff'; g.fillRect(0, 0, 120, 60); }), g);
    shadow(l.effects, 12, 8);
    Object.assign(l.text, { ax: W - 40, ay: H - 20 });
    put(l, g);
  } else if (scene === 'rotated') { const a = 0.4; l.text.tf = { m: [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a)], dx: 0, dy: 0 }; put(l); }
  else {
    // (ink past the lines: a slanted face, marks piled over and under letters, lines closer than the letters are high)
    Object.assign(l.text, { text: 'Fjord Å\u0301\u0302\u0303 y\u0323\u0324 fff jjj', italic: true, leading: 0.55, box: { w: 420, h: 200 }, ax: 140, ay: 120 });
    put(l);
  }
  d.setActive(l);
  pp.app.update('all');
  await pp.setTool('text');
  pp.app.tool.keydown!(new KeyboardEvent('keydown', { key: 'Enter' }));   // (Enter on a type layer edits it)
  await pp.settle();
  const w = window as unknown as { __whole: number };
  w.__whole = 0;
  const whole = d.invalidate;
  d.invalidate = function () { w.__whole++; whole.call(this); };
}, [scene, ...size] as const).then(() => app.waitForFunction(() => document.activeElement?.classList.contains('text-input-proxy')));

const wholeRedraws = (app: Page) => app.evaluate(() => (window as unknown as { __whole: number }).__whole);

/** The picture, and what the screen shows of it once it rests, are those the whole picture drawn again gives. */
async function expectAsWhole(app: Page, what: string) {
  const r = await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc! as unknown as { invalidate: () => void };
    const rest = async () => { await pp.settle(); do await new Promise(r => setTimeout(r, 320)); while (pp.app.viewport.previewing); await pp.settle(); };
    const worst = (a: { width: number; data: Uint8ClampedArray }, b: { data: Uint8ClampedArray }) => {
      let max = 0, at = -1;
      for (let i = 0; i < a.data.length; i++) { const v = Math.abs(a.data[i] - b.data[i]); if (v > max) { max = v; at = i >> 2; } }
      return { max, x: at % a.width, y: Math.floor(at / a.width) };
    };
    await rest();
    const part = pp.pixels(), shown = pp.screenPixels();
    // (made again as a whole; not counted among the redraws the typing asks for)
    const n = (window as unknown as { __whole: number }).__whole;
    d.invalidate();
    const picture = worst(part, pp.pixels());
    pp.app.update('all');
    await rest();
    (window as unknown as { __whole: number }).__whole = n;
    return { picture, screen: worst(shown, pp.screenPixels()) };
  });
  expect(r.picture.max, `${what}: the picture differs at ${r.picture.x}, ${r.picture.y}`).toBeLessThanOrEqual(3);
  expect(r.screen.max, `${what}: the screen differs at ${r.screen.x}, ${r.screen.y}`).toBeLessThanOrEqual(3);
}
const editedText = (app: Page) => app.evaluate(() => window.__photopane.app.doc!.active!.text!.text);

test.describe('typing redraws only what it changes, and leaves no trace of the letters before', () => {
  const scenes: [Scene, string, boolean][] = [
    ['layers', 'among layers, in a group with a mask, with a layer clipped to it', true],
    ['styled', 'with a shadow and a stroke', true],
    ['group', 'with a shadow, in a group with a shadow and a stroke', true],
    ['clipped', 'clipped to a layer with a shadow', true],
    ['edge', 'past the corner of the picture, in a group with styles', true],
    ['wholeGroup', 'in a group whose style follows all it holds (drawn whole)', false],
    ['rotated', 'turned', true],
    ['box', 'in a box, with ink past its lines', true],
  ];
  for (const [scene, name, partOnly] of scenes) {
    test(name, async ({ app }) => {
      await build(app, scene);
      await app.keyboard.type(' WWW');
      await expectAsWhole(app, 'letters added');
      await app.keyboard.press('Enter');
      await app.keyboard.type('and a longer second line');
      await expectAsWhole(app, 'a line added, the first one moved');
      for (let i = 0; i < 18; i++) await app.keyboard.press('Backspace');
      await expectAsWhole(app, 'letters taken away');
      await app.keyboard.press('ControlOrMeta+a');
      await app.keyboard.type('i');
      expect(await editedText(app)).toBe('i');
      await expectAsWhole(app, 'all replaced by one letter');
      const n = await wholeRedraws(app);
      if (partOnly) expect(n, 'the whole picture is not composited again').toBe(0);
      else expect(n).toBeGreaterThan(0);
    });
  }

  test('a size, an alignment and a colour given to the text being edited', async ({ app }) => {
    await build(app, 'styled');
    const size = app.locator('.optionsbar .num-field', { hasText: 'Size' }).locator('input.num-input');
    const setSize = async (v: string) => {
      await size.fill(v); await size.press('Enter');
      await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.active!.text!.size)).toBe(+v);
    };
    await setSize('90');
    await expectAsWhole(app, 'larger');
    await setSize('24');
    await expectAsWhole(app, 'smaller');
    for (const side of ['Align left', 'Align right', 'Center']) {
      await app.locator(`.optionsbar [title="${side}"], .optionsbar [data-tip="${side}"]`).click();
      await expectAsWhole(app, side);
    }
    await app.evaluate(() => window.__photopane.setColors({ fg: [200, 30, 30] }));
    await expectAsWhole(app, 'another colour');
    expect(await wholeRedraws(app)).toBe(0);
  });

  test('a layer with a style elsewhere in the picture is not drawn again for each letter', async ({ app }) => {
    await build(app, 'layers');
    await app.evaluate(() => {
      const pp = window.__photopane, d = pp.app.doc!, l = pp.internals.newRasterLayer('elsewhere', 60, 40, 20, 400);
      l.content.ctx.fillRect(0, 0, 60, 40);
      Object.assign(l.effects.dropShadow[0], { enabled: true, distance: 10, size: 10 });
      d.root.children.push(l); l.parent = d.root;
      pp.app.update('canvas');
    });
    await expectAsWhole(app, 'with the layer added');
    await app.evaluate(() => {
      const w = window as unknown as { __drawn: number }, c = window.__photopane.app.doc!.layers.find(l => l.name === 'elsewhere')!.canvas;
      w.__drawn = 0;
      const draw = CanvasRenderingContext2D.prototype.drawImage as (...a: unknown[]) => void;
      // (its thumbnail in the Layers panel, drawn scaled, is not the picture)
      CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...a: unknown[]) { if (a[0] === c && a.length === 3) w.__drawn++; draw.apply(this, a); } as never;
    });
    await app.keyboard.type(' W');
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => (window as unknown as { __drawn: number }).__drawn)).toBe(0);
    await expectAsWhole(app, 'letters added');
  });

  test('on a large canvas', async ({ app }) => {
    await build(app, 'styled', [2480, 3508]);
    await app.keyboard.type(' on a large canvas');
    for (let i = 0; i < 12; i++) await app.keyboard.press('Backspace');
    expect(await wholeRedraws(app)).toBe(0);
    await expectAsWhole(app, 'typed and partly taken away');
  });

  test('nothing of the frame and the caret stays where the text was', async ({ app }) => {
    await build(app, 'layers');
    await app.keyboard.type(' that is quite long');
    await app.keyboard.press('ControlOrMeta+a');
    await app.keyboard.type('i');
    const left = await app.evaluate(async W => {
      const pp = window.__photopane;
      await pp.settle();
      const v = pp.app.viewport, c = v.overlay, k = v.dpr, a = v.toScreen(W / 2 + 40, 100), b = v.toScreen(W, 300);
      const px = c.getContext('2d')!.getImageData(a.x * k, a.y * k, (b.x - a.x) * k, (b.y - a.y) * k).data;
      let n = 0;
      for (let i = 3; i < px.length; i += 4) if (px[i]) n++;
      return n;
    }, W);
    expect(left).toBe(0);
  });
});

// (where a style is made anew for each letter: the text's own, or that of a group anywhere in the picture)
for (const [scene, name, quick] of [
  ['styled', 'in a text with a style show in the quick preview, then exactly', true],
  ['besideGroup', 'in a plain text beside a group with a style show in the quick preview, then exactly', true],
  ['layers', 'in a plain text with no such group show exactly at once', false],
] as [Scene, string, boolean][]) test(`letters typed quickly ${name}`, async ({ app }) => {
  await build(app, scene);
  await app.waitForTimeout(600);
  const r = await app.evaluate(async () => {
    const pp = window.__photopane, ta = document.querySelector<HTMLTextAreaElement>('.text-input-proxy')!;
    const letter = (s: string) => {
      ta.setRangeText(s, ta.value.length, ta.value.length, 'end');
      ta.dispatchEvent(new InputEvent('input'));
      pp.app.flushPending();
      return pp.screenPixels();
    };
    // (one right after another by the clock too, however slow the machine)
    const t = performance.now();
    performance.now = () => t;
    const s = [letter('a'), letter('b'), letter('c')];
    delete (performance as { now?: unknown }).now;
    const sum = s.map(p => p.data.reduce((n, v) => n + v, 0));
    return { live: s.map(p => p.live), drawn: sum[1] !== sum[0] && sum[2] !== sum[1] };
  });
  // (the first one at once as it is; those right after it in the preview, if any, each of them drawn)
  expect(r).toEqual({ live: [false, quick, quick], drawn: true });
  await expectAsWhole(app, 'at rest');
  expect(await app.evaluate(() => window.__photopane.screenPixels().live)).toBe(false);
  expect(await wholeRedraws(app)).toBe(0);
});

test('where each frame takes long, letters typed one after another still show in the quick preview, and then exactly', async ({ app }) => {
  await build(app, 'styled');
  await app.waitForTimeout(600);
  const live = await app.evaluate(async () => {
    const pp = window.__photopane, v = pp.app.viewport, ta = document.querySelector<HTMLTextAreaElement>('.text-input-proxy')!;
    // (a slow machine: longer than the time in which a letter follows the one before, and than the wait for the exact picture)
    const draw = v.renderPaint;
    v.renderPaint = function (...a) { draw.apply(this, a); for (const t = performance.now(); performance.now() - t < 400;); };
    const live: [boolean, boolean][] = [];
    for (const s of ['a', 'b', 'c', 'd']) {
      ta.setRangeText(s, ta.value.length, ta.value.length, 'end');
      ta.dispatchEvent(new InputEvent('input'));
      pp.app.flushPending();
      const now = v.previewing;
      // (what was to be done by the end of the frame is done)
      for (let i = 0; i < 2; i++) await new Promise(r => setTimeout(r, 0));
      live.push([now, v.previewing]);
    }
    v.renderPaint = draw;
    return live;
  });
  // (after each letter, and when the next one comes: the exact picture is not made in between)
  expect(live).toEqual([[false, false], [true, true], [true, true], [true, true]]);
  await expectAsWhole(app, 'at rest');
  expect(await app.evaluate(() => window.__photopane.screenPixels().live)).toBe(false);
  expect(await wholeRedraws(app)).toBe(0);
});

// (the layer above the one chosen before was chosen then, and the next brush stroke went on that)
test.describe('a new text left with nothing typed', () => {
  const chosen = (app: Page) => app.evaluate(() => { const d = window.__photopane.app.doc!; return { active: d.active?.name, mask: d.editMask, picked: d.layers.filter(l => d.picked.has(l.id)).map(l => l.name) }; });
  const begin = async (app: Page) => {
    await app.keyboard.press('t');
    await clickAt(app, 150, 150);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    expect((await chosen(app)).active).toBe('Type 1');
  };
  test('leaves the layers chosen as they were, whatever ends it: one of them, its mask, several', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 300, height: 200, background: '#ffffff' });
      for (const [i, name] of ['A', 'B', 'C'].entries()) await pp.addLayer({ name, x: 20 + i * 60, y: 20, width: 40, height: 40, fill: '#30a050' });
      pp.app.doc!.layers.find(l => l.name === 'A')!.addMask(300, 200);
      pp.app.commit('h.layerProps');
      pp.app.doc!.dirty = false;
    });
    const row = (name: string) => app.locator('.layers-list .lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
    const { index } = await app.evaluate(() => window.__photopane.history());
    // (B between two clicks on A: they are no double click, which renames it)
    const chooseA = async () => { await row('B').locator('.lrow-name').click(); await row('A').locator('.lrow-name').click(); };
    for (const [what, choose, was] of [
      ['a layer', chooseA, { active: 'A', mask: false, picked: [] }],
      ['a mask', () => row('A').locator('.lthumb.mask').click(), { active: 'A', mask: true, picked: [] }],
      ['two layers', async () => { await row('B').locator('.lrow-name').click(); await row('A').locator('.lrow-name').click({ modifiers: ['ControlOrMeta'] }); }, { active: 'A', mask: false, picked: ['A', 'B'] }],
    ] as const) {
      for (const [how, end] of [['Esc', () => app.keyboard.press('Escape')], ['a click elsewhere', () => clickAt(app, 280, 20)], ['another tool', () => app.locator('.tool-btn[aria-label="Brush"]').click()]] as const) {
        await choose();
        await expect.poll(() => chosen(app), what).toEqual(was);
        await begin(app);
        await end();
        await expect(app.locator('.text-input-proxy')).toHaveCount(0);
        expect(await chosen(app), `${what}, ${how}`).toEqual(was);
        expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'A', 'B', 'C']);
      }
    }
    // (another layer chosen in the panel meanwhile is the one chosen; and nothing of it all was a step)
    await chooseA();
    await begin(app);
    await row('B').locator('.lrow-name').click();
    await expect.poll(() => chosen(app)).toEqual({ active: 'B', mask: false, picked: [] });
    expect(await app.evaluate(() => ({ index: window.__photopane.history().index, dirty: window.__photopane.document().dirty }))).toEqual({ index, dirty: false });
  });
});

// (it was drawn anew as it was entered, and stayed so: no step to undo, and Ctrl+S wrote it)
test.describe('a text of a PSD, which shows the pixels of the file', () => {
  /** The PSD opened, another layer chosen, the Type tool taken. The text's pixels are a blue box, as no letters are. */
  const open = async (app: Page) => {
    await app.evaluate(async b => { const pp = window.__photopane; await pp.closeAll(); await pp.openFile(b, 'words.psd'); pp.app.doc!.setActive(pp.app.doc!.layers.find(l => l.name === 'Plain')!); await pp.setTool('text'); }, b64(textPsdFile()));
    return state(app);
  };
  const state = (app: Page) => app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.settle();
    const l = pp.app.doc!.layers.find(l => l.text)!, sum = (p: { data: Uint8ClampedArray }) => p.data.reduce((h, v) => (h * 31 + v) | 0, 7);
    return { text: l.text!.text, fromFile: !!l.text!.psdPixels, layer: sum(pp.pixels({ layer: l.id })), picture: sum(pp.pixels()), step: pp.history().index, dirty: pp.document().dirty };
  });
  const enter = async (app: Page) => { await clickAt(app, 10, 4); await expect(app.locator('.text-input-proxy')).toBeFocused(); };
  /** The pixels the text has in the file saved (their sum, see state): it is opened as another picture, and closed. */
  const inFile = async (app: Page) => {
    const file = b64((await memoryFile(app, 'words.psd'))!.bytes);
    return app.evaluate(async file => {
      const pp = window.__photopane, d = await pp.openFile(file, 'saved.psd');
      const layer = pp.pixels({ layer: pp.app.doc!.layers.find(l => l.text)!.id }).data.reduce((h, v) => (h * 31 + v) | 0, 7);
      await pp.closeDocument(d.id);
      return layer;
    }, file);
  };

  test('entered and left with nothing changed, it keeps them: no step, nothing to save', async ({ app }) => {
    const was = await open(app);
    expect(was).toMatchObject({ text: 'Hi', fromFile: true, dirty: false });
    for (const [how, end] of [
      ['Esc', () => app.keyboard.press('Escape')],
      ['a click elsewhere', () => clickAt(app, -80, 60)],
      ['another tool', () => app.locator('.tool-btn[aria-label="Brush"]').click()],
      ['a letter typed and taken back', async () => { await app.keyboard.press('End'); await app.keyboard.type('x'); await app.keyboard.press('Backspace'); await app.keyboard.press('Escape'); }],
      ['a guide pulled out meanwhile', async () => { await app.evaluate(() => { const a = window.__photopane.app; a.doc!.guides.v.push(3); a.guidesEdited(a.doc!); }); await app.keyboard.press('Escape'); }],
    ] as const) {
      await app.evaluate(() => window.__photopane.setTool('text'));
      await enter(app);
      await end();
      await expect(app.locator('.text-input-proxy')).toHaveCount(0);
      const guide = how.includes('guide');
      expect(await state(app), how).toEqual(guide ? { ...was, step: was.step + 1, dirty: true } : was);
    }
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'words.psd');
    expect(await inFile(app)).toBe(was.layer);
  });

  test('entered, nothing changed, and Flatten Image chosen at once: the picture has them', async ({ app }) => {
    const flat = () => app.evaluate(async () => { const pp = window.__photopane; await pp.run('flatten'); await pp.settle(); return [pp.layers().length, pp.pixels().data.reduce((h, v) => (h * 31 + v) | 0, 7)]; });
    await open(app);
    const want = await flat();
    await open(app);
    await enter(app);
    expect(await flat()).toEqual(want);
  });

  test('Ctrl+S while it is edited with nothing changed writes them, and it has them when it is left; a letter typed draws it anew, as one step', async ({ app }) => {
    const was = await open(app);
    await app.evaluate(() => { window.__photopane.app.doc!.dirty = true; });
    await enter(app);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'words.psd');
    await expect.poll(async () => (await state(app)).dirty).toBe(false);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.press('Escape');
    expect(await state(app)).toEqual(was);
    expect(await inFile(app)).toBe(was.layer);

    await enter(app);
    await app.keyboard.press('End');
    await app.keyboard.type('!');
    await app.keyboard.press('Escape');
    const now = await state(app);
    expect(now).toMatchObject({ text: 'Hi!', fromFile: false, step: was.step + 1, dirty: true });
    expect(now.layer).not.toBe(was.layer);
    await app.keyboard.press('Control+z');
    expect(await state(app)).toEqual({ ...was, dirty: true });
    // (a change of the layer while it is edited is a step with the text as it is drawn then: it stays so, as the step has it)
    await enter(app);
    await app.locator('.layers-top .num-input').fill('50');
    await app.keyboard.press('Enter');
    await app.keyboard.press('Escape');
    const drawn = await state(app);
    expect(drawn).toMatchObject({ text: 'Hi', fromFile: false, step: was.step + 1 });
    await app.keyboard.press('Control+z');
    expect((await state(app)).layer).toBe(was.layer);
    await app.keyboard.press('Control+Shift+z');
    expect((await state(app)).layer).toBe(drawn.layer);
  });
});
