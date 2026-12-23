// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { defaultEffect, Layer, newRasterLayer, type StrokeFx } from '../../src/core/layer';
import { groupLimits, installEffects } from '../../src/core/effects';
import { emptyPool, maskPreviews, previews } from '../../src/core/render';

/*
 * The style of a group is remembered while nothing it is made of changes: the group is not made again for a change
 * beside it, and is for any change of what it holds. (That the picture stays exactly what a fresh drawing gives through
 * long chains of real changes: tests/e2e/fx-group-kept.spec.ts.)
 */

/** Reads of pixels made so far (making effects reads what they are made from); the canvases drawn since last forgotten. */
let reads = 0;
const drawn = new Set<unknown>();
beforeAll(() => {
  installFakeCanvas();
  installEffects();
  const proto = Object.getPrototypeOf(document.createElement('canvas').getContext('2d')!), get = proto.getImageData;
  proto.getImageData = function (this: unknown, ...a: number[]) { reads++; return get.apply(this, a); };
  const draw = proto.drawImage;
  proto.drawImage = function (this: unknown, src: unknown, ...a: number[]) { drawn.add(src); return draw.call(this, src, ...a); };
});
afterEach(() => { previews.clear(); maskPreviews.clear(); emptyPool(); groupLimits.kept = 32_000_000; });

const W = 60, H = 40, RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], NONE = [0, 0, 0, 0];
function box(name: string, x: number, y: number, w: number, h: number, color = '#0000ff') {
  const l = newRasterLayer(name, w, h, x, y), g = l.content.ctx;
  g.fillStyle = color; g.fillRect(0, 0, w, h);
  return l;
}
const stroke = (l: Layer, size = 4) => { l.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true, size, position: 'inside', color: { r: 255, g: 0, b: 0 } } as StrokeFx]; return l; };
const into = (p: Layer, ...ls: Layer[]) => { for (const l of ls) { p.children.push(l); l.parent = p; } return p; };
/** A group with an inner stroke in red holding two blue boxes and a group of one more, and a layer beside it on top. */
function picture() {
  const d = new Doc('Test', W, H), g = stroke(new Layer('group', 'Styled'));
  const a = box('A', 4, 4, 20, 20), b = box('B', 30, 4, 20, 20), inner = new Layer('group', 'Inner'), c = box('C', 4, 28, 20, 10);
  into(d.root, into(g, a, b, into(inner, c)), box('Beside', 50, 30, 10, 10, '#00ff00'));
  d.composite();
  return { d, g, a, b, inner, c, beside: d.root.children[1] };
}
/** How many times pixels were read for the picture drawn again (0: no effects were made). */
const redrawn = (d: Doc, draw = () => { d.composite(); }) => { d.invalidate(); reads = 0; draw(); return reads; };

describe('a group\'s style', () => {
  it('is not made again for a change beside the group, in the whole picture and in a part of it', () => {
    const { d, beside } = picture(), at = () => [[5, 5], [14, 14], [52, 32]].map(([x, y]) => pixelOf(d.composite(), x, y));
    const was = at();
    expect(was).toEqual([RED, BLUE, [0, 255, 0, 255]]);
    beside.x = 40; beside.touch();
    expect(redrawn(d)).toBe(0);
    beside.x = 50; beside.touch();
    d.invalidateRect({ x: 0, y: 0, w: W, h: H });
    reads = 0; d.composite();
    expect(reads).toBe(0);
    expect(at()).toEqual(was);
  });

  it('is shown without its layers being drawn at all', () => {
    const { d, a, beside } = picture();
    beside.x = 40; beside.touch();
    drawn.clear(); d.invalidate(); d.composite();
    expect([drawn.has(beside.content.canvas), drawn.has(a.content.canvas)]).toEqual([true, false]);
    a.touch();
    drawn.clear(); d.invalidate(); d.composite();
    expect(drawn.has(a.content.canvas)).toBe(true);
  });

  it('is made anew when only the colour of a style in it changes, its area and the layer\'s count of changes the same', () => {
    const { d, c } = picture();
    stroke(c);
    redrawn(d);
    expect(redrawn(d)).toBe(0);
    c.effects.stroke[0].color = { r: 0, g: 255, b: 0 };
    expect(redrawn(d)).toBeGreaterThan(0);
  });

  it('is not made again in the preview either, and is made for each part or size of the picture shown', () => {
    const { d, beside } = picture();
    const sp = { w: 30, h: 20, sx: 0.5, sy: 0.5, ox: 0, oy: 0 }, show = (s = sp) => redrawn(d, () => { d.previewComposite(s); });
    expect(show()).toBeGreaterThan(0);
    beside.x--; beside.touch();
    // (once more: the first time its layers were not drawn from their reduced copies yet)
    expect(show()).toBeGreaterThan(0);
    beside.x--; beside.touch();
    expect(show()).toBe(0);
    // (the picture moved in the window, a part of the same size in view)
    const at = (ox: number) => show({ ...sp, w: 20, ox });
    at(-10); at(-10);
    expect(at(-10)).toBe(0);
    expect(at(-12)).toBeGreaterThan(0);
  });

  it('is made anew in the preview once a layer in it with a style is drawn from its exact effects, not from the preview\'s', () => {
    const { d, a } = picture(), sp = { w: 30, h: 20, sx: 0.5, sy: 0.5, ox: 0, oy: 0 }, show = () => redrawn(d, () => { d.previewComposite(sp); });
    stroke(a).touch();
    show(); show();
    expect(show()).toBe(0);
    d.composite();
    expect(show()).toBeGreaterThan(0);
    expect(show()).toBe(0);
  });

  it('of a group that goes on past the picture\'s edge is not made again either', () => {
    const { d, a, beside } = picture();
    a.x = -12; a.touch();
    expect(redrawn(d)).toBeGreaterThan(0);
    beside.x--; beside.touch();
    expect(redrawn(d)).toBe(0);
    expect(pixelOf(d.composite(), 1, 14)).toEqual(BLUE);
  });

  const changes: [string, (p: ReturnType<typeof picture>) => void][] = [
    ['pixels of a layer in it', ({ a }) => { a.content.ctx.clearRect(0, 0, 10, 10); a.touch(); }],
    ['pixels of a layer in a group in it', ({ c }) => { c.content.ctx.clearRect(0, 0, 10, 5); c.touch(); }],
    ['the place of a layer', ({ a }) => { a.x += 3; }],
    ['a layer hidden', ({ b }) => { b.visible = false; }],
    ['a group in it hidden', ({ inner }) => { inner.visible = false; }],
    ['the opacity of a layer', ({ a }) => { a.opacity = 0.5; }],
    ['the opacity of a group in it', ({ inner }) => { inner.opacity = 0.5; }],
    ['the fill opacity of a layer', ({ a }) => { a.fillOpacity = 0.5; }],
    ['the blend mode of a layer', ({ a }) => { a.blend = 'lighter'; }],
    ['the order of the layers', ({ g }) => { g.children.reverse(); }],
    ['a layer taken out', ({ d, a }) => { d.remove(a); }],
    ['a layer moved into a group in it', ({ d, a, inner }) => { d.move(a, inner, 0); }],
    ['a layer added', ({ g }) => { into(g, box('New', 20, 10, 20, 10)); }],
    ['a layer clipped', ({ b }) => { b.clipped = true; }],
    ['a mask added to a layer', ({ a }) => { a.addMask(W, H, 0); }],
    ['a mask added to the group', ({ g }) => { g.addMask(W, H, 0); }],
    ['a style given to a layer', ({ a }) => { stroke(a); }],
    ['the style of a layer in a group in it', ({ c }) => { stroke(c).effects.stroke[0].color.g = 255; }],
    ['the group\'s own style', ({ g }) => { g.effects.stroke[0].size = 7; }],
    ['the size of the picture', ({ d }) => { d.width = 45; }],
  ];
  for (const [what, change] of changes) it(`is made anew: ${what}`, () => {
    const p = picture();
    change(p);
    expect(redrawn(p.d)).toBeGreaterThan(0);
    expect(redrawn(p.d), 'and kept again').toBe(0);
  });

  it('is made anew: a mask turned off and moved', () => {
    const { d, a } = picture(), m = a.addMask(W, H, 0);
    d.invalidate(); d.composite();
    m.enabled = false;
    expect(redrawn(d)).toBeGreaterThan(0);
    m.enabled = true;
    expect(redrawn(d)).toBeGreaterThan(0);
    m.x += 5;
    expect(redrawn(d)).toBeGreaterThan(0);
  });

  it('is made each time while something in the group is shown otherwise than it is, and what was kept holds after it', () => {
    const { d, g, a, c } = picture(), was = pixelOf(d.composite(), 14, 14);
    let color = '#ffff00';
    previews.set(a.id, x => { x.fillStyle = color; x.fillRect(0, 0, 30, 30); });
    for (const [c, want] of [['#ffff00', [255, 255, 0, 255]], ['#00ffff', [0, 255, 255, 255]]] as const) {
      color = c;
      expect(redrawn(d)).toBeGreaterThan(0);
      expect(pixelOf(d.composite(), 14, 14)).toEqual(want);
    }
    previews.clear();
    expect(redrawn(d)).toBe(0);
    expect(pixelOf(d.composite(), 14, 14)).toEqual(was);
    // (a mask, of a layer in a group in it or its own)
    for (const l of [c, g]) {
      l.addMask(W, H, 0);
      redrawn(d);
      expect(redrawn(d)).toBe(0);
      maskPreviews.set(l.id, { draw: () => {}, whole: () => true });
      expect(redrawn(d)).toBeGreaterThan(0);
      maskPreviews.clear();
    }
  });

  it('a layer changed while the group is hidden, deleted and brought back by Undo shows as it is', () => {
    // (the layer brought back is another object with the same id, its count of changes begun anew: the one the first had
    // when the group was drawn last)
    const { d, g, a } = picture();
    d.history.push('open');
    a.touch();
    d.invalidate(); d.composite();
    g.visible = false; g.touch();
    a.content.ctx.clearRect(0, 0, 20, 20); a.content.markDirty(); a.touch();
    d.history.push('clear');
    d.remove(a);
    d.history.push('delete');
    d.history.undo();
    const back = d.layers.find(l => l.name === 'A')!;
    expect(back).not.toBe(a);
    d.find(g.id)!.visible = true;
    d.invalidate();
    expect(pixelOf(d.composite(), 14, 14)).toEqual(NONE);
  });
});

describe('what is kept of the groups of a document', () => {
  const three = () => {
    const d = new Doc('Test', W, H);
    const gs = [0, 1, 2].map(i => into(stroke(new Layer('group', 'G' + i)), box('L' + i, 0, 0, W, H)));
    into(d.root, ...gs);
    return { d, gs };
  };
  it('is one result however large, and more while they are within the limit together', () => {
    const { d, gs } = three();
    d.composite();
    expect(redrawn(d)).toBe(0);
    // (each is as large as the picture, with the pixel around it: two are within this, three are not)
    groupLimits.kept = 2 * (W + 2) * (H + 2);
    for (const g of gs) g.children[0].touch();
    const all = redrawn(d);
    expect(redrawn(d) * 3).toBe(all);
    groupLimits.kept = 1;
    for (const g of gs) g.children[0].touch();
    expect(redrawn(d)).toBe(all);
    expect(redrawn(d) * 3).toBe(all * 2);
  });
  it('leaves out the groups that are not drawn', () => {
    const { d, gs } = three();
    groupLimits.kept = 1;
    d.composite();
    gs[0].visible = false;
    gs[1].effects.disabled = true;
    expect(redrawn(d)).toBeGreaterThan(0);
    expect(redrawn(d)).toBe(0);
  });
});
