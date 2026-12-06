// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { Layer, newRasterLayer } from '../../src/core/layer';
import { duplicateLayers, mergeLayers, mergeDown } from '../../src/core/ops';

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
