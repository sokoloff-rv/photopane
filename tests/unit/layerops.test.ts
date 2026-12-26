// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { Layer, newRasterLayer } from '../../src/core/layer';
import { duplicateLayers, mergeLayers, mergeDown, mergeVisible, arrangeLayers, moveLayers, cropDocument, releaseLeft } from '../../src/core/ops';

beforeAll(() => installFakeCanvas());

/** A 40 × 10 document with a layer for each name, bottom to top, each filled over x0…x1 with a colour. */
function doc(...spec: [string, string, number, number][]) {
  const d = new Doc('Test', 40, 10);
  const ls: Record<string, Layer> = {};
  for (const [name, color, x0, x1] of spec) {
    const l = newRasterLayer(name, 40, 10);
    const g = l.content.ctx;
    g.fillStyle = color; g.fillRect(x0, 0, x1 - x0, 10);
    ls[name] = d.add(l, d.root.children[d.root.children.length - 1] ?? null);
  }
  return { d, ls };
}
/** The layers of a document, bottom to top, a group before what it holds: names, indented by depth. */
const tree = (d: Doc) => d.layers.map(l => { let s = l.name; for (let p = l.parent; p && p !== d.root; p = p.parent) s = '  ' + s; return s; });
/** The layers given put into a new group, in their place. */
function group(d: Doc, name: string, ...ls: Layer[]) {
  const g = new Layer('group', name);
  const p = ls[0].parent!;
  p.children.splice(p.children.indexOf(ls[0]), 0, g);
  g.parent = p;
  for (const l of ls) d.move(l, g, g.children.length);
  return g;
}

describe('Duplicate with several layers', () => {
  it('puts each copy right above its original, in its group, a group\'s copy with what it holds', () => {
    const { d, ls } = doc(['A', '#f00', 0, 10], ['B', '#0f0', 10, 20], ['C', '#00f', 20, 30], ['D', '#ff0', 30, 40]);
    const g = group(d, 'G', ls.B, ls.C);
    const pairs = duplicateLayers(d, [ls.A, g, ls.C], ' copy');
    expect(tree(d)).toEqual(['A', 'A copy', 'G', '  B', '  C', '  C copy', 'G copy', '  B', '  C', 'D']);
    expect(pairs.map(([s, c]) => [s.name, c.name])).toEqual([['A', 'A copy'], ['G', 'G copy'], ['C', 'C copy']]);
    expect(pairs.every(([s, c]) => c.parent === s.parent)).toBe(true);
    expect(pixelOf(pairs[0][1].canvas, 5, 5)).toEqual([255, 0, 0, 255]);
  });

  it('links copies of layers linked with each other with each other only; a copy of a layer linked with one not copied is not linked', () => {
    const { d, ls } = doc(['A', '#f00', 0, 10], ['B', '#0f0', 10, 20], ['C', '#00f', 20, 30]);
    ls.A.link = ls.B.link = ls.C.link = 7;
    const [[, a], [, b]] = duplicateLayers(d, [ls.A, ls.B]);
    expect(a.link).toBe(b.link);
    expect(a.link).not.toBe(0);
    expect(a.link).not.toBe(7);
    expect([ls.A.link, ls.B.link, ls.C.link]).toEqual([7, 7, 7]);
    const [[, c]] = duplicateLayers(d, [ls.C]);
    expect(c.link).toBe(0);
  });
});

describe('Merge Layers', () => {
  it('merges into the bottom layer, in the place of the top one, keeping the bottom one\'s name, label, link, opacity and mode', () => {
    const { d, ls } = doc(['A', '#f00', 0, 10], ['X', '#000', 0, 40], ['B', '#0f0', 10, 20], ['C', '#00f', 20, 30], ['Y', '#fff', 35, 40]);
    Object.assign(ls.A, { color: 'red', link: 9, opacity: 0.5, blend: 'multiply', lockAlpha: true });
    ls.A.addMask(40, 10, 255);
    ls.A.effects.stroke[0].enabled = true;
    ls.Y.link = 9;
    const res = mergeLayers(d, [ls.A, ls.B, ls.C]);
    expect(res).toBe(ls.A);
    expect(tree(d)).toEqual(['X', 'A', 'Y']);
    expect(d.active).toBe(ls.A);
    expect(res).toMatchObject({ name: 'A', kind: 'raster', color: 'red', link: 9, opacity: 0.5, blend: 'multiply', lockAlpha: true, mask: null, fillOpacity: 1 });
    expect(res.effects.stroke.some(f => f.enabled)).toBe(false);
    // (A drawn at full opacity, the others over it)
    expect(pixelOf(res.canvas, 5, 5)).toEqual([255, 0, 0, 255]);
    expect(pixelOf(res.canvas, 15, 5)).toEqual([0, 255, 0, 255]);
    expect(pixelOf(res.canvas, 25, 5)).toEqual([0, 0, 255, 255]);
    expect(pixelOf(res.canvas, 35, 5)[3]).toBe(0);
  });

  it('draws the others with their own opacity; a layer in a group goes along, and the result takes the top one\'s place in its group', () => {
    const { d, ls } = doc(['A', '#000', 0, 40], ['B', '#fff', 0, 20], ['C', '#00f', 20, 40]);
    ls.B.opacity = 0.5;
    const g = group(d, 'G', ls.C);
    const res = mergeLayers(d, [ls.A, ls.B, ls.C]);
    expect(tree(d)).toEqual(['G', '  A']);
    expect(res.parent).toBe(g);
    const p = pixelOf(res.canvas, 5, 5);
    expect(p.slice(0, 3).every(v => Math.abs(v - 128) <= 1) && p[3] === 255, String(p)).toBe(true);
    expect(pixelOf(res.canvas, 30, 5)).toEqual([0, 0, 255, 255]);
  });

  it('turns a type layer at the bottom into pixels, and a group at the bottom into a pixel layer under its name', () => {
    const { d, ls } = doc(['T', '#f00', 0, 10], ['B', '#0f0', 10, 20]);
    ls.T.kind = 'text';
    const res = mergeLayers(d, [ls.T, ls.B]);
    expect(res).toMatchObject({ name: 'T', kind: 'raster', text: null });

    const two = doc(['P', '#f00', 0, 10], ['Q', '#0f0', 10, 20], ['R', '#00f', 20, 30]);
    const g = group(two.d, 'G', two.ls.P, two.ls.Q);
    Object.assign(g, { color: 'green', link: 4, opacity: 0.25 });
    const r = mergeLayers(two.d, [g, two.ls.R]);
    expect(tree(two.d)).toEqual(['G']);
    expect(r).not.toBe(g);
    expect(r).toMatchObject({ name: 'G', kind: 'raster', color: 'green', link: 4, opacity: 0.25, blend: 'normal' });
    expect([5, 15, 25].map(x => pixelOf(r.canvas, x, 5))).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
  });

  it('keeps a layer clipped to one merged with it within it, and draws layers clipped to one left out as they are', () => {
    const { d, ls } = doc(['A', '#f00', 10, 20], ['B', '#00f', 0, 40], ['C', '#0f0', 30, 40]);
    ls.B.clipped = true;
    const res = mergeLayers(d, [ls.A, ls.B, ls.C]);
    expect(pixelOf(res.canvas, 5, 5)[3]).toBe(0);
    expect(pixelOf(res.canvas, 15, 5)).toEqual([0, 0, 255, 255]);
    expect(pixelOf(res.canvas, 35, 5)).toEqual([0, 255, 0, 255]);
    expect(res.clipped).toBe(false);

    const two = doc(['Z', '#888', 0, 20], ['L1', '#f00', 0, 10], ['L2', '#0f0', 5, 15], ['L3', '#00f', 12, 40]);
    for (const n of ['L1', 'L2', 'L3']) two.ls[n].clipped = true;
    const r = mergeLayers(two.d, [two.ls.L1, two.ls.L2, two.ls.L3]);
    expect([2, 8, 14, 30].map(x => pixelOf(r.canvas, x, 5))).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [0, 0, 255, 255]]);
    // (still clipped to Z, as were the layers it is made of; none of them was changed for drawing)
    expect(r.clipped).toBe(true);
    expect(tree(two.d)).toEqual(['Z', 'L1']);
  });

  it('moves the layers clipped to the bottom one and left out along with it, right above it, still clipped to it', () => {
    const { d, ls } = doc(['B', '#f00', 10, 30], ['X', '#00f', 0, 20], ['C', '#0f0', 20, 40], ['Y', '#ff0', 0, 40], ['D', '#fff', 0, 5]);
    for (const n of ['X', 'C', 'Y']) ls[n].clipped = true;
    const res = mergeLayers(d, [ls.B, ls.C, ls.D]);
    expect(tree(d)).toEqual(['B', 'X', 'Y']);
    expect([ls.X.clipped, ls.Y.clipped]).toEqual([true, true]);
    expect(res.clipped).toBe(false);

    // a clipped bottom layer has none clipped to it: those above it stay where they are
    const two = doc(['Z', '#888', 0, 40], ['P', '#f00', 0, 10], ['X', '#00f', 0, 20], ['Q', '#0f0', 20, 30]);
    for (const n of ['P', 'X', 'Q']) two.ls[n].clipped = true;
    mergeLayers(two.d, [two.ls.P, two.ls.Q]);
    expect(tree(two.d)).toEqual(['Z', 'X', 'P']);
  });
});

describe('Merge Down', () => {
  it('merges a layer into the one right below it, as Merge Layers merges the two', () => {
    const a = doc(['L', '#f00', 0, 20], ['U', '#00f', 10, 30], ['V', '#0f0', 0, 40]);
    a.ls.L.opacity = 0.5;
    a.ls.U.clipped = true;
    a.ls.V.clipped = true;
    expect(mergeDown(a.d, a.ls.U)).toBe(a.ls.L);
    expect(tree(a.d)).toEqual(['L', 'V']);
    expect(a.ls.L.opacity).toBe(0.5);
    expect([5, 15, 25].map(x => pixelOf(a.ls.L.canvas, x, 5))).toEqual([[255, 0, 0, 255], [0, 0, 255, 255], [0, 0, 0, 0]]);
    expect(a.d.active).toBe(a.ls.L);
  });

  it('does nothing onto a group, with a hidden layer, or at the bottom', () => {
    const { d, ls } = doc(['A', '#f00', 0, 10], ['B', '#0f0', 10, 20], ['C', '#00f', 20, 30]);
    const g = group(d, 'G', ls.A);
    expect(mergeDown(d, ls.B)).toBe(null);
    ls.C.visible = false;
    expect(mergeDown(d, ls.C)).toBe(null);
    expect(mergeDown(d, ls.A)).toBe(null);
    expect(tree(d)).toEqual(['G', '  A', 'B', 'C']);
    expect(g.children).toEqual([ls.A]);
  });
});

describe('Arrange with several layers (Ctrl+], Ctrl+[, Ctrl+Shift+], Ctrl+Shift+[)', () => {
  /** Layers A…F, bottom to top, each filled somewhere (their pixels do not matter here). */
  const six = () => doc(['A', '#f00', 0, 5], ['B', '#0f0', 5, 10], ['C', '#00f', 10, 15], ['D', '#ff0', 15, 20], ['E', '#0ff', 20, 25], ['F', '#f0f', 25, 30]);

  it('one step up or down: layers apart each move one step, keeping their order', () => {
    const { d, ls } = six();
    expect(arrangeLayers(d, [ls.B, ls.D], 'forward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'C', 'B', 'E', 'D', 'F']);
    expect(arrangeLayers(d, [ls.B, ls.D], 'backward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });

  it('layers next to each other move as a block; at the top or the bottom they stay, and none jumps over another', () => {
    const { d, ls } = six();
    expect(arrangeLayers(d, [ls.B, ls.C], 'forward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'D', 'B', 'C', 'E', 'F']);
    // F at the top stays, E right under it stays too, B moves one step (not past them)
    expect(arrangeLayers(d, [ls.B, ls.E, ls.F], 'forward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'D', 'C', 'B', 'E', 'F']);
    // the same going down: A at the bottom stays, D right over it too, E moves one step
    expect(arrangeLayers(d, [ls.A, ls.D, ls.E], 'backward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'D', 'C', 'E', 'B', 'F']);
    // nothing to move: the top two already at the top, the bottom two at the bottom
    expect(arrangeLayers(d, [ls.B, ls.F], 'forward')).toBe(false);
    expect(arrangeLayers(d, [ls.A, ls.D], 'backward')).toBe(false);
    expect(tree(d)).toEqual(['A', 'D', 'C', 'E', 'B', 'F']);
  });

  it('to the top or the bottom: all of them, in their order', () => {
    const { d, ls } = six();
    expect(arrangeLayers(d, [ls.A, ls.C, ls.E], 'front')).toBe(true);
    expect(tree(d)).toEqual(['B', 'D', 'F', 'A', 'C', 'E']);
    expect(arrangeLayers(d, [ls.D, ls.E], 'back')).toBe(true);
    expect(tree(d)).toEqual(['D', 'E', 'B', 'F', 'A', 'C']);
    expect(arrangeLayers(d, [ls.D, ls.E], 'back')).toBe(false);
  });

  it('a layer that ends at the bottom of its stack is not clipped any more: one sent there, or one whose base went up', () => {
    const { d, ls } = six();
    ls.B.clipped = ls.C.clipped = true;
    expect(arrangeLayers(d, [ls.C], 'back')).toBe(true);
    expect(tree(d)).toEqual(['C', 'A', 'B', 'D', 'E', 'F']);
    expect([ls.C.clipped, ls.B.clipped]).toEqual([false, true]);
    ls.A.clipped = true;
    expect(arrangeLayers(d, [ls.C], 'forward')).toBe(true);
    // (A, now at the bottom, its base gone up)
    expect(tree(d)).toEqual(['A', 'C', 'B', 'D', 'E', 'F']);
    expect([ls.A.clipped, ls.C.clipped, ls.B.clipped]).toEqual([false, false, true]);
  });

  it('layers left by the one they were clipped to are not clipped any more; those still on it are', () => {
    const { d, ls } = six();
    ls.C.clipped = ls.D.clipped = true;
    expect(arrangeLayers(d, [ls.B], 'forward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'C', 'B', 'D', 'E', 'F']);
    expect([ls.C.clipped, ls.D.clipped]).toEqual([false, true]);
    expect(arrangeLayers(d, [ls.B], 'front')).toBe(true);
    expect(ls.D.clipped).toBe(false);
    // (moved together, they stay as they were)
    ls.F.clipped = true;
    expect(arrangeLayers(d, [ls.E, ls.F], 'back')).toBe(true);
    expect(tree(d)).toEqual(['E', 'F', 'A', 'C', 'D', 'B']);
    expect(ls.F.clipped).toBe(true);
  });

  it('one taken up or down past a clipping mask of others goes past the whole of it, and that one stays as it was', () => {
    const marks = (d: Doc) => d.root.children.map(l => l.name + (l.clipped ? '*' : ''));
    const { d, ls } = six();
    ls.C.clipped = ls.D.clipped = true;
    expect(arrangeLayers(d, [ls.A], 'forward')).toBe(true);
    expect(marks(d)).toEqual(['B', 'C*', 'D*', 'A', 'E', 'F']);
    expect(arrangeLayers(d, [ls.A], 'backward')).toBe(true);
    expect(marks(d)).toEqual(['A', 'B', 'C*', 'D*', 'E', 'F']);
    // two at once, and a clipping mask of its own taken past another
    expect(arrangeLayers(d, [ls.E, ls.F], 'backward')).toBe(true);
    expect(marks(d)).toEqual(['A', 'E', 'F', 'B', 'C*', 'D*']);
    ls.F.clipped = true;
    expect(arrangeLayers(d, [ls.E, ls.F], 'forward')).toBe(true);
    expect(marks(d)).toEqual(['A', 'B', 'C*', 'D*', 'E', 'F*']);
    // the base itself: what it leaves behind is released, as decided
    expect(arrangeLayers(d, [ls.B], 'forward')).toBe(true);
    expect(marks(d)).toEqual(['A', 'C', 'B', 'D*', 'E', 'F*']);
  });

  it('a layer added with any layer of a clipping mask chosen, its base or a clipped one, goes above the whole of it', () => {
    const { d, ls } = six();
    ls.C.clipped = ls.D.clipped = true;
    const add = (ref: Layer, name: string) => { d.add(newRasterLayer(name, 1, 1), ref, false); return tree(d); };
    expect(add(ls.B, 'n')).toEqual(['A', 'B', 'C', 'D', 'n', 'E', 'F']);
    expect(d.active!.name).toBe('n');
    expect(add(ls.C, 'm')).toEqual(['A', 'B', 'C', 'D', 'm', 'n', 'E', 'F']);
    expect(add(ls.D, 'l')).toEqual(['A', 'B', 'C', 'D', 'l', 'm', 'n', 'E', 'F']);
    expect(d.root.children.filter(l => l.clipped)).toEqual([ls.C, ls.D]);
    // (at the bottom, marked clipped with nothing below it: it is the one the others are clipped to)
    ls.A.clipped = ls.B.clipped = true;
    expect(add(ls.A, 'k')).toEqual(['A', 'B', 'C', 'D', 'k', 'l', 'm', 'n', 'E', 'F']);
  });

  it('duplicated, the one others are clipped to gets its copy above them all, and the copies of those go with it', () => {
    const copy = (...names: ('B' | 'C' | 'D' | 'E')[]) => {
      const { d, ls } = six();
      ls.C.clipped = ls.D.clipped = true;
      duplicateLayers(d, names.map(n => ls[n]), "'");
      return d.root.children.map(l => l.name + (l.clipped ? '*' : ''));
    };
    expect(copy('B')).toEqual(['A', 'B', 'C*', 'D*', "B'", 'E', 'F']);
    expect(copy('B', 'C', 'D')).toEqual(['A', 'B', 'C*', 'D*', "B'", "C'*", "D'*", 'E', 'F']);
    expect(copy('B', 'D', 'E')).toEqual(['A', 'B', 'C*', 'D*', "B'", "D'*", 'E', "E'", 'F']);
    expect(copy('C', 'D')).toEqual(['A', 'B', 'C*', "C'*", 'D*', "D'*", 'E', 'F']);
    // (the lowest one marked clipped: its copy is the base of the second stack, clipped to nothing)
    const { d, ls } = six();
    ls.A.clipped = ls.B.clipped = true;
    duplicateLayers(d, [ls.A, ls.B], "'");
    expect(d.root.children.map(l => l.name + (l.clipped ? '*' : ''))).toEqual(['A*', 'B*', "A'", "B'*", 'C', 'D', 'E', 'F']);
  });

  it('each moves among the layers of its own group, and a group with what it holds', () => {
    const { d, ls } = six();
    const g = group(d, 'G', ls.B, ls.C, ls.D);
    // C inside G goes up within G; E (beside G) goes down past G, not into it
    expect(arrangeLayers(d, [ls.C, ls.E], 'forward')).toBe(true);
    expect(tree(d)).toEqual(['A', 'G', '  B', '  D', '  C', 'F', 'E']);
    expect(arrangeLayers(d, [ls.C, ls.E], 'back')).toBe(true);
    expect(tree(d)).toEqual(['E', 'A', 'G', '  C', '  B', '  D', 'F']);
    // at the top of its group a layer stays in it
    expect(arrangeLayers(d, [ls.D], 'forward')).toBe(false);
    expect(arrangeLayers(d, [g], 'front')).toBe(true);
    expect(tree(d)).toEqual(['E', 'A', 'F', 'G', '  C', '  B', '  D']);
  });
});

describe('Layers dragged together in the Layers panel', () => {
  const five = () => doc(['A', '#f00', 0, 5], ['B', '#0f0', 5, 10], ['C', '#00f', 10, 15], ['D', '#ff0', 15, 20], ['E', '#0ff', 20, 25]);

  it('go above or below a layer together, in their order', () => {
    const { d, ls } = five();
    expect(moveLayers(d, [ls.A, ls.C], ls.D, 'above')).toBe(true);
    expect(tree(d)).toEqual(['B', 'D', 'A', 'C', 'E']);
    expect(moveLayers(d, [ls.C, ls.E], ls.B, 'below')).toBe(true);
    expect(tree(d)).toEqual(['C', 'E', 'B', 'D', 'A']);
  });

  it('go to the top of a group, from different groups too, in their order', () => {
    const { d, ls } = five();
    const g = group(d, 'G', ls.B);
    const h = group(d, 'H', ls.D);
    expect(moveLayers(d, [ls.A, ls.D, ls.E], g, 'into')).toBe(true);
    expect(tree(d)).toEqual(['G', '  B', '  A', '  D', '  E', 'C', 'H']);
    expect(h.children).toEqual([]);
    expect([ls.A, ls.D, ls.E].every(l => l.parent === g)).toBe(true);
  });

  it('a group does not go into itself, nor next to a layer it holds; nothing moved is no change', () => {
    const { d, ls } = five();
    const g = group(d, 'G', ls.B, ls.C);
    expect(moveLayers(d, [g], ls.B, 'above')).toBe(false);
    expect(moveLayers(d, [g], g, 'into')).toBe(false);
    // (the others still go)
    expect(moveLayers(d, [g, ls.E], ls.C, 'above')).toBe(true);
    expect(tree(d)).toEqual(['A', 'G', '  B', '  C', '  E', 'D']);
    // already there: no change
    expect(moveLayers(d, [ls.A], g, 'below')).toBe(false);
    expect(tree(d)).toEqual(['A', 'G', '  B', '  C', '  E', 'D']);
  });

  it('one left at the bottom of its stack is not clipped any more', () => {
    const { d, ls } = five();
    ls.C.clipped = ls.D.clipped = true;
    expect(moveLayers(d, [ls.C, ls.D], ls.A, 'below')).toBe(true);
    expect(tree(d)).toEqual(['C', 'D', 'A', 'B', 'E']);
    expect([ls.C.clipped, ls.D.clipped]).toEqual([false, true]);
  });

  it('nor those left in their group when their base is dragged out; a clipped layer dragged on its own changes no other', () => {
    const { d, ls } = five();
    const g = group(d, 'G', ls.B, ls.C, ls.D);
    ls.C.clipped = ls.D.clipped = true;
    expect(moveLayers(d, [ls.B], ls.E, 'above')).toBe(true);
    expect(tree(d)).toEqual(['A', 'G', '  C', '  D', 'E', 'B']);
    expect(g.children[0]).toBe(ls.C);
    expect([ls.C.clipped, ls.D.clipped]).toEqual([false, false]);

    const two = five();
    for (const n of ['C', 'D', 'E']) two.ls[n].clipped = true;
    expect(moveLayers(two.d, [two.ls.C], two.ls.E, 'above')).toBe(true);
    expect(tree(two.d)).toEqual(['A', 'B', 'D', 'E', 'C']);
    expect(['C', 'D', 'E'].map(n => two.ls[n].clipped)).toEqual([true, true, true]);
    // the base with one of them, away from the others: that one stays clipped to it
    expect(moveLayers(two.d, [two.ls.B, two.ls.E], two.ls.A, 'below')).toBe(true);
    expect(tree(two.d)).toEqual(['B', 'E', 'A', 'D', 'C']);
    expect(['C', 'D', 'E'].map(n => two.ls[n].clipped)).toEqual([false, false, true]);
  });
});

describe('Layers deleted', () => {
  const after = (clipped: string[], gone: string[]) => {
    const { d, ls } = doc(['A', '#f00', 0, 5], ['B', '#0f0', 5, 10], ['C', '#00f', 10, 15], ['D', '#ff0', 15, 20], ['E', '#0ff', 20, 25]);
    for (const n of clipped) ls[n].clipped = true;
    const list = gone.map(n => ls[n]), release = releaseLeft(list);
    for (const l of list) d.remove(l);
    release();
    return d.root.children.map(l => l.name + (l.clipped ? ' clipped' : ''));
  };
  it('release every layer clipped to one of them, and no other', () => {
    expect(after(['C', 'D'], ['B'])).toEqual(['A', 'C', 'D', 'E']);
    // some of the clipped ones deleted with their base, or two bases at once
    expect(after(['C', 'D'], ['B', 'C'])).toEqual(['A', 'D', 'E']);
    expect(after(['B', 'D', 'E'], ['A', 'C'])).toEqual(['B', 'D', 'E']);
    // one of the clipped ones, or a layer beside them
    expect(after(['C', 'D'], ['C'])).toEqual(['A', 'B', 'D clipped', 'E']);
    expect(after(['C', 'D'], ['A'])).toEqual(['B', 'C clipped', 'D clipped', 'E']);
    // (the lowest one is a base, whatever it says of itself)
    expect(after(['A', 'B'], ['A'])).toEqual(['B', 'C', 'D', 'E']);
  });
});

describe('Layers put into a new group', () => {
  // (as the command does it: the group takes the place of the top one)
  const grouped = (clipped: string[], ...names: string[]) => {
    const { d, ls } = doc(['A', '#f00', 0, 5], ['B', '#0f0', 5, 10], ['C', '#00f', 10, 15], ['D', '#ff0', 15, 20], ['E', '#0ff', 20, 25]);
    for (const n of clipped) ls[n].clipped = true;
    const list = names.map(n => ls[n]), release = releaseLeft(list), g = new Layer('group', 'G'), kids = d.root.children;
    kids.splice(kids.indexOf(list[list.length - 1]) + 1, 0, g);
    g.parent = d.root;
    for (const l of list) d.move(l, g, g.children.length);
    release(g);
    return d.layers.map(l => (l.parent === g ? '  ' : '') + l.name + (l.clipped ? ' clipped' : ''));
  };
  it('release those clipped to one of them that would be clipped to another layer now', () => {
    expect(grouped(['C'], 'B', 'E')).toEqual(['A', 'C', 'D', 'G', '  B', '  E']);
    expect(grouped(['C', 'D'], 'B', 'E')).toEqual(['A', 'C', 'D', 'G', '  B', '  E']);
    // (at the bottom of the stack, and two bases)
    expect(grouped(['B', 'D'], 'A', 'C', 'E')).toEqual(['B', 'D', 'G', '  A', '  C', '  E']);
    // the base with the upper one of the two clipped to it
    expect(grouped(['C', 'D'], 'B', 'D')).toEqual(['A', 'C', 'G', '  B', '  D clipped', 'E']);
  });
  it('leave those right above the group clipped, to the group now, and those that go along clipped inside it', () => {
    expect(grouped(['C', 'D'], 'B')).toEqual(['A', 'G', '  B', 'C clipped', 'D clipped', 'E']);
    expect(grouped(['C', 'D'], 'B', 'C')).toEqual(['A', 'G', '  B', '  C clipped', 'D clipped', 'E']);
    expect(grouped(['C', 'D'], 'B', 'C', 'D')).toEqual(['A', 'G', '  B', '  C clipped', '  D clipped', 'E']);
    expect(grouped(['C', 'D'], 'B', 'C', 'D', 'E')).toEqual(['A', 'G', '  B', '  C clipped', '  D clipped', '  E']);
  });
});

describe('Merge Visible', () => {
  /** The layers left (M: the merged one) from A to F, those clipped and those hidden as named. */
  const left = (clipped: string, hidden: string) => {
    const { d, ls } = doc(...[...'ABCDEF'].map((n, i) => [n, '#f00', i * 5, i * 5 + 5] as [string, string, number, number]));
    for (const n of clipped) ls[n].clipped = true;
    for (const n of hidden) ls[n].visible = false;
    const m = mergeVisible(d);
    if (m) { expect(d.active).toBe(m); expect(d.root.children.every(l => l.parent === d.root)).toBe(true); m.name = 'M'; }
    return d.root.children.map(l => l.name + (l.clipped ? '*' : '')).join(' ');
  };
  it('leaves the layers clipped to a hidden one, which are not seen, where they are, clipped to it', () => {
    expect(left('CD', 'B')).toBe('M B C* D*');
    expect(left('CD', 'BD')).toBe('M B C* D*');
    // the lowest ones, and the topmost
    expect(left('BC', 'A')).toBe('A B* C* M');
    expect(left('EF', 'D')).toBe('M D E* F*');
    // (the bottom one is one the others are clipped to, whatever it says of itself)
    expect(left('ABC', 'A')).toBe('A* B* C* M');
    // nothing is seen at all
    expect(left('BCDEF', 'A')).toBe('A B* C* D* E* F*');
  });
  it('a hidden layer clipped to a merged one stays clipped to the result right above it, and to no other layer', () => {
    expect(left('CD', 'C')).toBe('M C*');
    expect(left('CD', 'CD')).toBe('M C* D*');
    expect(left('D', 'BD')).toBe('M B D');
    expect(left('CEF', 'BF')).toBe('M B C* F');
    expect(left('BD', 'ADE')).toBe('A B* M D* E');
  });
});

describe('Crop and the guides', () => {
  it('keeps those within the new canvas, its edges too, where they were in the picture and in their colours; the others go', () => {
    const { d } = doc(['A', '#f00', 0, 40]);
    const red = { r: 255, g: 32, b: 32 }, blue = { r: 32, g: 32, b: 255 };
    d.addGuide('v', 4, blue); d.addGuide('v', 5); d.addGuide('v', 12.5, red); d.addGuide('v', 30); d.addGuide('v', 31, blue);
    d.addGuide('h', 2, red); d.addGuide('h', 9);
    cropDocument(d, { x: 5, y: -3, w: 25, h: 10 });
    expect(d.guides).toEqual({ v: [0, 7.5, 25], h: [5] });
    expect(d.guideColors).toEqual({ v: [undefined, red, undefined], h: [red] });
  });
});
