// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc, duplicateDoc } from '../../src/core/document';
import { Layer, Surface, newRasterLayer, defaultText, defaultEffect } from '../../src/core/layer';
import { effectsReach } from '../../src/core/effects';
import { convertPixels, makeIcc } from '../../src/core/colorspace';
import { boundsOfLayers, copiesForOtherDoc, docNameOfLayer, docOfLayers, placeCopies, reachOfLayers } from '../../src/core/layerdoc';

// Layers taken out of their document (dragged onto the tab bar): the copies that go, where they land in another
// document, and the new document made of them; and the copy of a whole document (the tab menu's Duplicate).

beforeAll(() => installFakeCanvas());

const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], NONE = [0, 0, 0, 0];

/** A layer whose canvas is w × h at (x, y), with a rectangle of it filled (in the layer's own pixels). */
function layer(name: string, at: [number, number, number, number], fill: [number, number, number, number] | null, color = '#f00') {
  const l = newRasterLayer(name, at[2], at[3], at[0], at[1]);
  if (fill) { const g = l.content.ctx; g.fillStyle = color; g.fillRect(...fill); }
  return l;
}
/** A 100 × 80 document with these layers, bottom to top, its first step in History. */
function doc(...layers: Layer[]) {
  const d = new Doc('Source', 100, 80);
  for (const l of layers) d.add(l, d.root.children[d.root.children.length - 1] ?? null);
  d.history.push('open');
  return d;
}
function group(d: Doc, name: string, ...ls: Layer[]) {
  const g = new Layer('group', name);
  const p = ls[0].parent!;
  p.children.splice(p.children.indexOf(ls[0]), 0, g);
  g.parent = p;
  for (const l of ls) d.move(l, g, g.children.length);
  return g;
}
const names = (d: Doc) => d.layers.map(l => { let s = l.name; for (let p = l.parent; p && p !== d.root; p = p.parent) s = '  ' + s; return s; });

describe('the box around what layers show', () => {
  it('is the box of the pixels that are not transparent, not of the layer\'s canvas, and of all the layers together', () => {
    const a = layer('A', [0, 0, 100, 80], [10, 20, 30, 15]);
    const b = layer('B', [40, 5, 50, 50], [20, 30, 25, 10]);
    expect(boundsOfLayers([a])).toEqual({ x: 10, y: 20, w: 30, h: 15 });
    expect(boundsOfLayers([b])).toEqual({ x: 60, y: 35, w: 25, h: 10 });
    expect(boundsOfLayers([a, b])).toEqual({ x: 10, y: 20, w: 75, h: 25 });
  });

  it('counts pixels lying outside the document, a group as its layers, and an empty layer as nothing', () => {
    const out = layer('Out', [-30, -10, 60, 40], [0, 0, 60, 40]);
    const d = doc(out, layer('In', [50, 50, 20, 20], [0, 0, 20, 20]), layer('Empty', [0, 0, 100, 80], null));
    const [o, i, e] = d.root.children;
    expect(boundsOfLayers([o])).toEqual({ x: -30, y: -10, w: 60, h: 40 });
    const g = group(d, 'G', o, i);
    expect(boundsOfLayers([g])).toEqual({ x: -30, y: -10, w: 100, h: 80 });
    expect(boundsOfLayers([e])).toBeNull();
    expect(boundsOfLayers([e, i])).toEqual({ x: 50, y: 50, w: 20, h: 20 });
    expect(boundsOfLayers([])).toBeNull();
  });
});

describe('a document\'s name made of a layer\'s', () => {
  it('keeps an ordinary name as it is', () => {
    expect(docNameOfLayer('Layer 1')).toBe('Layer 1');
    expect(docNameOfLayer('Слой 2 — копия')).toBe('Слой 2 — копия');
    expect(docNameOfLayer('logo_v2.final')).toBe('logo_v2.final');
  });

  it('drops the characters a file\'s name cannot have, and the spaces and dots at its ends', () => {
    expect(docNameOfLayer('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
    expect(docNameOfLayer('  Photo: "sunset" <3  ')).toBe('Photo sunset 3');
    expect(docNameOfLayer('tab\tand\nline')).toBe('tab and line');
    expect(docNameOfLayer('name...')).toBe('name');
    expect(docNameOfLayer('. hidden .')).toBe('hidden');
  });

  it('drops a picture file\'s extension at its end, so that it is not saved as «logo.png.psd»', () => {
    expect(docNameOfLayer('logo.png')).toBe('logo');
    expect(docNameOfLayer('Photo 1.JPG')).toBe('Photo 1');
    for (const ext of ['jpeg', 'jpe', 'jfif', 'webp', 'gif', 'bmp', 'avif', 'psd', 'tif', 'tiff', 'heic', 'svg']) expect(docNameOfLayer('a.' + ext), ext).toBe('a');
    // (only the last one, and with what is left trimmed and checked as any name)
    expect(docNameOfLayer('scan.psd.png')).toBe('scan.psd');
    expect(docNameOfLayer('logo .png ')).toBe('logo');
    expect(docNameOfLayer('con.png')).toBe('con_');
    // (another dot is no extension)
    expect(docNameOfLayer('notes.txt')).toBe('notes.txt');
    expect(docNameOfLayer('v1.png2')).toBe('v1.png2');
    expect(docNameOfLayer('.png')).toBe('png');
  });

  it('is empty when nothing is left', () => {
    for (const n of ['', '   ', '///', '?*:', '...', ' . / . ']) expect(docNameOfLayer(n), JSON.stringify(n)).toBe('');
  });

  it('is no longer than 100 characters, cut after a whole word when it can be', () => {
    const words = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');
    const cut = docNameOfLayer(words);
    expect(cut.length).toBeLessThanOrEqual(100);
    expect(words.startsWith(cut + ' ')).toBe(true);
    // one long word: cut at 100 characters
    expect(docNameOfLayer('x'.repeat(300))).toBe('x'.repeat(100));
    // (letters of two UTF-16 units are not cut in half; a space just past the limit cuts there)
    const emoji = docNameOfLayer('😀'.repeat(150));
    expect([...emoji]).toHaveLength(100);
    expect(emoji).toBe('😀'.repeat(100));
    expect(docNameOfLayer('a'.repeat(100) + ' tail')).toBe('a'.repeat(100));
    // (no space or dot left at the end of the cut)
    expect(docNameOfLayer('a'.repeat(95) + ' . ' + 'b'.repeat(20))).toBe('a'.repeat(95));
  });

  it('gets "_" after a name Windows keeps for a device', () => {
    for (const n of ['CON', 'prn', 'Aux', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9']) expect(docNameOfLayer(n), n).toBe(n + '_');
    expect(docNameOfLayer('con.txt')).toBe('con_.txt');
    expect(docNameOfLayer(' nul ')).toBe('nul_');
    // names that only begin like one stay as they are
    for (const n of ['CONSOLE', 'Contour', 'COM10', 'LPT', 'aux2', 'Nul layer']) expect(docNameOfLayer(n), n).toBe(n);
  });
});

describe('how far the layer styles of layers reach', () => {
  it('is nothing with no style on, and as far as the furthest style of the layers, a group\'s layers\' too', () => {
    const a = layer('A', [0, 0, 10, 10], [0, 0, 10, 10]), b = layer('B', [0, 0, 10, 10], [0, 0, 10, 10]);
    expect(reachOfLayers([a, b])).toBe(0);
    // (a style turned off counts for nothing)
    a.effects.stroke = [{ ...defaultEffect('stroke'), enabled: false, size: 30 }];
    expect(reachOfLayers([a])).toBe(0);
    a.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true, size: 10, position: 'outside' }];
    expect(reachOfLayers([a])).toBe(effectsReach(a.effects));
    expect(reachOfLayers([a])).toBeGreaterThanOrEqual(10);
    b.effects.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, distance: 40, size: 10 }];
    const g = new Layer('group', 'G');
    for (const l of [a, b]) { g.children.push(l); l.parent = g; }
    expect(reachOfLayers([g])).toBe(Math.max(effectsReach(a.effects), effectsReach(b.effects)));
    expect(reachOfLayers([g])).toBeGreaterThanOrEqual(55);
  });

  it('adds up along the way from a layer to the groups it is in: a group\'s style is drawn around its layers\' styles', () => {
    const a = layer('A', [0, 0, 10, 10], [0, 0, 10, 10]);
    a.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true, size: 40, position: 'outside' }];
    const inner = new Layer('group', 'Inner'), outer = new Layer('group', 'Outer');
    inner.children.push(a); a.parent = inner;
    outer.children.push(inner); inner.parent = outer;
    inner.effects.stroke = [{ ...defaultEffect('stroke'), enabled: true, size: 40, position: 'outside', color: { r: 0, g: 0, b: 255 } }];
    expect(reachOfLayers([inner])).toBe(effectsReach(a.effects) + effectsReach(inner.effects));
    expect(reachOfLayers([inner])).toBeGreaterThanOrEqual(80);
    // (a group with no style of its own passes its layers' reach on; the longest way counts, not all of them added)
    const b = layer('B', [0, 0, 10, 10], [0, 0, 10, 10]);
    b.effects.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, distance: 5, size: 5 }];
    outer.children.push(b); b.parent = outer;
    expect(reachOfLayers([outer])).toBe(effectsReach(a.effects) + effectsReach(inner.effects));
  });
});

describe('copies of layers for another document', () => {
  it('come in the order of the stack whatever order they were picked in, each a copy of its own, the source untouched', () => {
    const d = doc(layer('A', [0, 0, 10, 10], [0, 0, 10, 10]), layer('B', [0, 0, 10, 10], [0, 0, 10, 10], '#0f0'), layer('C', [0, 0, 10, 10], [0, 0, 10, 10], '#00f'));
    const [a, b, c] = d.root.children;
    b.opacity = 0.5; b.blend = 'multiply';
    const copies = copiesForOtherDoc(d, [c, a, b]);
    expect(copies.map(l => l.name)).toEqual(['A', 'B', 'C']);
    expect(copies.every(l => !d.layers.includes(l) && l.parent === null)).toBe(true);
    expect([copies[1].opacity, copies[1].blend]).toEqual([0.5, 'multiply']);
    expect(pixelOf(copies[1].canvas, 5, 5)).toEqual(GREEN);
    // a copy's pixels are its own
    copies[1].content.ctx.clearRect(0, 0, 10, 10);
    expect(pixelOf(b.canvas, 5, 5)).toEqual(GREEN);
    expect(names(d)).toEqual(['A', 'B', 'C']);
  });

  it('take a group with what it holds, a mask with its layer', () => {
    const d = doc(layer('A', [0, 0, 10, 10], [0, 0, 10, 10]), layer('B', [0, 0, 10, 10], [0, 0, 10, 10]));
    const [a, b] = d.root.children;
    a.mask = Object.assign(new Surface(10, 10, 3, 4, 255), { enabled: true });
    const g = group(d, 'G', a, b);
    const [copy] = copiesForOtherDoc(d, [g]);
    expect(copy.isGroup).toBe(true);
    expect(copy.children.map(l => l.name)).toEqual(['A', 'B']);
    expect(copy.children.every(l => l.parent === copy)).toBe(true);
    const m = copy.children[0].mask!;
    expect(m).not.toBe(a.mask);
    expect([m.x, m.y, m.w, m.h, m.fill, m.enabled]).toEqual([3, 4, 10, 10, 255, true]);
  });

  it('keep a layer clipped only when the layer it is clipped to comes along', () => {
    const d = doc(layer('Base', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Clip 1', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Clip 2', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Other', [0, 0, 10, 10], [0, 0, 10, 10]));
    const [base, c1, c2, other] = d.root.children;
    c1.clipped = c2.clipped = true;
    expect(copiesForOtherDoc(d, [c1]).map(l => l.clipped)).toEqual([false]);
    expect(copiesForOtherDoc(d, [c1, c2]).map(l => l.clipped)).toEqual([false, false]);
    expect(copiesForOtherDoc(d, [c2, base]).map(l => [l.name, l.clipped])).toEqual([['Base', false], ['Clip 2', true]]);
    expect(copiesForOtherDoc(d, [base, c1, c2, other]).map(l => l.clipped)).toEqual([false, true, true, false]);
    // (the source's own layers stay clipped)
    expect([c1.clipped, c2.clipped]).toEqual([true, true]);
  });

  it('clip a copy only to the copy of the layer its clipping rested on, as the copy below it, a group left behind changing nothing', () => {
    // Base; a group clipped to it holding Inner and Inner 2 (clipped to Inner); Top clipped to Base above the group
    const d = doc(layer('Base', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Inner', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Inner 2', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Top', [0, 0, 10, 10], [0, 0, 10, 10]));
    const [base, inner, inner2, top] = d.root.children;
    const g = group(d, 'G', inner, inner2);
    g.clipped = top.clipped = inner2.clipped = true;
    expect(names(d)).toEqual(['Base', 'G', '  Inner', '  Inner 2', 'Top']);
    const flags = (ls: Layer[]) => copiesForOtherDoc(d, ls).map(l => [l.name, l.clipped]);
    // a layer of the group taken without it: within Base, as the group was, and Top above it within Base too (not within it)
    expect(flags([base, inner, top])).toEqual([['Base', false], ['Inner', true], ['Top', true]]);
    // without Base, nothing is clipped: Top is not clipped to Inner
    expect(flags([inner, top])).toEqual([['Inner', false], ['Top', false]]);
    // a layer clipped within the group, its own base along: within it; the group's base along too, all within that
    expect(flags([inner, inner2])).toEqual([['Inner', false], ['Inner 2', true]]);
    expect(flags([base, inner, inner2, top])).toEqual([['Base', false], ['Inner', true], ['Inner 2', true], ['Top', true]]);
    // its own base left behind: within the group's base still
    expect(flags([base, inner2])).toEqual([['Base', false], ['Inner 2', true]]);
    // the group itself: clipped to Base, which comes along; Top too
    expect(flags([base, g, top])).toEqual([['Base', false], ['G', true], ['Top', true]]);
    // (an unclipped layer between takes the place of the base: what is above it is not clipped to it)
    const other = layer('Other', [0, 0, 10, 10], [0, 0, 10, 10]);
    const e = doc(layer('B', [0, 0, 10, 10], [0, 0, 10, 10]), layer('Free', [0, 0, 10, 10], [0, 0, 10, 10]), other);
    const [b, free] = e.root.children;
    const h = group(e, 'H', free);
    other.clipped = true;
    expect(copiesForOtherDoc(e, [b, free, other]).map(l => [l.name, l.clipped])).toEqual([['B', false], ['Free', false], ['Other', false]]);
    expect(h.clipped).toBe(false);
  });

  it('link the copies of layers linked with each other with each other only', () => {
    const d = doc(layer('A', [0, 0, 10, 10], [0, 0, 10, 10]), layer('B', [0, 0, 10, 10], [0, 0, 10, 10]), layer('C', [0, 0, 10, 10], [0, 0, 10, 10]));
    const [a, b, c] = d.root.children;
    a.link = b.link = c.link = 7;
    const two = copiesForOtherDoc(d, [a, b]);
    expect(two[0].link).toBe(two[1].link);
    expect(two[0].link).not.toBe(0);
    expect(two[0].link).not.toBe(7);
    // one of them alone is linked with nothing there
    expect(copiesForOtherDoc(d, [c])[0].link).toBe(0);
  });
});

describe('copies put into another document', () => {
  it('land in the middle of it together, above its active layer, in their order', () => {
    const target = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80], '#00f'), layer('Top', [0, 0, 100, 80], null));
    target.setActive(target.root.children[0]);
    // two layers that show a 40 × 20 box at (-10, 0) together
    const a = layer('A', [-10, 0, 20, 20], [0, 0, 20, 20]), b = layer('B', [10, 0, 30, 20], [0, 0, 20, 20], '#0f0');
    placeCopies(target, [a, b], false);
    expect(names(target)).toEqual(['Background', 'A', 'B', 'Top']);
    // the box centred in 100 × 80: its corner at (30, 30)
    expect([a.x, a.y, b.x, b.y]).toEqual([30, 30, 50, 30]);
    expect(boundsOfLayers([a, b])).toEqual({ x: 30, y: 30, w: 40, h: 20 });
    expect(target.active).toBe(b);
  });

  it('with a style, lying too far apart to be drawn together, are centred on their pixels with the room their styles reach, not drawn', () => {
    // two 32 × 32 layers in opposite corners of a 16000 × 16000 picture, one with a shadow 300 px away: drawn together
    // with room for the shadow they would need a 16 600 × 16 600 canvas, more than a browser draws
    const a = layer('A', [0, 0, 32, 32], [0, 0, 32, 32]), b = layer('B', [15968, 15968, 32, 32], [0, 0, 32, 32], '#0f0');
    a.effects.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: true, distance: 300, size: 0, spread: 0 }];
    const r = reachOfLayers([a]);
    expect(r).toBeGreaterThanOrEqual(300);
    const target = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80], '#00f'));
    // (the pictures drawn on the way, by their sizes; a huge one not drawn at all)
    const drawn: [number, number][] = [];
    const real = Doc.prototype.composite;
    const spy = vi.spyOn(Doc.prototype, 'composite').mockImplementation(function (this: Doc) {
      drawn.push([this.width, this.height]);
      return this.width * this.height > 16384 * 16384 ? document.createElement('canvas') : real.call(this);
    });
    try { placeCopies(target, [a, b], false); }
    finally { spy.mockRestore(); }
    expect(drawn.filter(([w, h]) => w * h > 16384 * 16384)).toEqual([]);
    // centred on the box from (-r, -r) to (16000, 16000): A's pixels with the room around them, and B's
    const w = 16000 + r, x = Math.round((100 - w) / 2 + r), y = Math.round((80 - w) / 2 + r);
    expect([a.x, a.y, b.x, b.y]).toEqual([x, y, x + 15968, y + 15968]);
  });

  it('stay where they were with `samePlace`', () => {
    const target = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80]));
    const a = layer('A', [-10, 5, 20, 20], [0, 0, 20, 20]);
    placeCopies(target, [a], true);
    expect([a.x, a.y]).toEqual([-10, 5]);
    expect(names(target)).toEqual(['Background', 'A']);
  });

  it('move a mask, a type layer\'s text and a group\'s layers along', () => {
    const target = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80]));
    const a = layer('A', [0, 0, 20, 20], [0, 0, 20, 20]);
    a.mask = Object.assign(new Surface(10, 10, 5, 5, 255), { enabled: true });
    const text = layer('T', [0, 0, 20, 20], [0, 0, 20, 20]);
    text.kind = 'text';
    text.text = { ...defaultText(), text: 'Hi', ax: 2, ay: 18, psdFrame: { x: 0, y: 0, w: 20, h: 20 } };
    const g = new Layer('group', 'G');
    for (const l of [a, text]) { g.children.push(l); l.parent = g; }
    // (their box is 20 × 20 at the corner: centred, it moves by (40, 30))
    placeCopies(target, [g], false);
    expect([a.x, a.y, a.mask.x, a.mask.y]).toEqual([40, 30, 45, 35]);
    expect([text.x, text.y, text.text.ax, text.text.ay]).toEqual([40, 30, 42, 48]);
    expect(text.text.psdFrame).toEqual({ x: 40, y: 30, w: 20, h: 20 });
  });
});

describe('copies put into another document, the places and pictures there', () => {
  it('go above the layers clipped to the active layer, whose clipping stays as it was', () => {
    const target = doc(layer('Base', [0, 0, 100, 80], [20, 20, 20, 20], '#00f'), layer('Clip', [0, 0, 100, 80], [0, 0, 100, 80]), layer('Clip 2', [0, 0, 100, 80], [0, 0, 100, 80]), layer('Top', [0, 0, 100, 80], null));
    const [base, clip, clip2, top] = target.root.children;
    clip.clipped = clip2.clipped = true;
    target.setActive(base);
    placeCopies(target, [layer('A', [0, 0, 10, 10], [0, 0, 10, 10], '#0f0')], false);
    expect(names(target)).toEqual(['Base', 'Clip', 'Clip 2', 'A', 'Top']);
    expect([clip.clipped, clip2.clipped, target.active!.name]).toEqual([true, true, 'A']);
    // the active layer one of those clipped: the same
    target.setActive(clip);
    placeCopies(target, [layer('B', [0, 0, 10, 10], [0, 0, 10, 10])], false);
    expect(names(target)).toEqual(['Base', 'Clip', 'Clip 2', 'B', 'A', 'Top']);
    // several copies stay together, in their order
    target.setActive(base);
    placeCopies(target, [layer('C', [0, 0, 10, 10], [0, 0, 10, 10]), layer('D', [0, 0, 10, 10], [0, 0, 10, 10])], false);
    expect(names(target)).toEqual(['Base', 'Clip', 'Clip 2', 'C', 'D', 'B', 'A', 'Top']);
    void top;
  });

  it('go above the layers clipped to the active layer inside a group too, and into an open group at its top', () => {
    const target = doc(layer('Base', [0, 0, 100, 80], [20, 20, 20, 20]), layer('Clip', [0, 0, 100, 80], [0, 0, 100, 80]));
    const [base, clip] = target.root.children;
    clip.clipped = true;
    const g = group(target, 'G', base, clip);
    g.expanded = false;
    target.setActive(base);
    placeCopies(target, [layer('A', [0, 0, 10, 10], [0, 0, 10, 10])], false);
    expect(names(target)).toEqual(['G', '  Base', '  Clip', '  A']);
    g.expanded = true;
    target.setActive(g);
    placeCopies(target, [layer('B', [0, 0, 10, 10], [0, 0, 10, 10])], false);
    expect(names(target)).toEqual(['G', '  Base', '  Clip', '  A', '  B']);
  });

  it('are centred on what they show, their masks applied; on their pixels when they show nothing', () => {
    const target = new Doc('Small', 200, 200);
    // an 800 × 200 layer whose mask shows only its leftmost 80 pixels
    const masked = () => {
      const l = layer('Wide', [0, 0, 800, 200], [0, 0, 800, 200]);
      l.mask = Object.assign(new Surface(800, 200, 0, 0, 0), { enabled: true });
      return l;
    };
    const a = masked();
    a.mask!.ctx.fillStyle = '#fff'; a.mask!.ctx.fillRect(0, 0, 80, 200);
    placeCopies(target, [a], false);
    // the strip seen, 80 wide, in the middle of the 200: at x = 60
    expect([a.x, a.y, a.mask!.x]).toEqual([60, 0, 60]);
    // the mask turned off: all of it counts
    const b = masked();
    b.mask!.ctx.fillStyle = '#fff'; b.mask!.ctx.fillRect(0, 0, 80, 200);
    b.mask!.enabled = false;
    placeCopies(target, [b], false);
    expect(b.x).toBe(-300);
    // the mask hides it all: centred on its pixels
    const c = masked();
    placeCopies(target, [c], false);
    expect(c.x).toBe(-300);
    // a hidden layer among others counts for nothing; all hidden: their pixels
    const shown = layer('Shown', [0, 0, 20, 20], [0, 0, 20, 20]), hidden = layer('Hidden', [100, 0, 20, 20], [0, 0, 20, 20]);
    hidden.visible = false;
    placeCopies(target, [shown, hidden], false);
    expect([shown.x, hidden.x]).toEqual([90, 190]);
    const h = layer('H', [0, 0, 20, 20], [0, 0, 20, 20]);
    h.visible = false;
    placeCopies(target, [h], false);
    expect([h.x, h.y]).toEqual([90, 90]);
  });

  it('a group is centred on what its mask shows of each layer: a layer it hides all of counts for nothing', () => {
    const target = new Doc('Small', 100, 100);
    // two 40 × 40 squares far apart in a group; its mask reveals the left one and an empty strip right of the other
    // one, which it hides all of (the box around all it reveals, x 10–990, takes the hidden square in)
    const left = layer('Left', [20, 80, 40, 40], [0, 0, 40, 40]), right = layer('Right', [900, 80, 40, 40], [0, 0, 40, 40], '#0f0');
    const g = new Layer('group', 'G');
    for (const l of [left, right]) { g.children.push(l); l.parent = g; }
    g.mask = Object.assign(new Surface(1000, 200, 0, 0, 0), { enabled: true });
    g.mask.ctx.fillStyle = '#fff';
    g.mask.ctx.fillRect(10, 70, 60, 60);
    g.mask.ctx.fillRect(965, 70, 25, 60);
    placeCopies(target, [g], false);
    // the left square, all that shows, in the middle of the 100 × 100: at (30, 30)
    expect([left.x, left.y, right.x, g.mask.x, g.mask.y]).toEqual([30, 30, 910, 10, -50]);
  });

  it('have their pixels converted to the colour profile of the document they go into; type stays as it is', () => {
    const src = doc(layer('Swatch', [0, 0, 10, 10], [0, 0, 10, 10], '#7896aa'));
    src.setIccProfile(makeIcc('adobe'));
    const text = layer('T', [0, 0, 10, 10], [0, 0, 10, 10], '#7896aa');
    text.kind = 'text';
    text.text = { ...defaultText(), text: 'Hi' };
    const g = new Layer('group', 'G');
    const inGroup = layer('In', [0, 0, 10, 10], [0, 0, 10, 10], '#7896aa');
    g.children.push(inGroup); inGroup.parent = g;
    const copies = [...copiesForOtherDoc(src, [src.root.children[0]]), text, g];
    const target = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80]));
    placeCopies(target, copies, true, src);
    const want = new Uint8ClampedArray([0x78, 0x96, 0xaa, 255]);
    convertPixels(want, src.colorProfile, null);
    expect(want[0]).not.toBe(0x78);
    expect(pixelOf(copies[0].canvas, 5, 5)).toEqual([...want]);
    expect(pixelOf(inGroup.canvas, 5, 5)).toEqual([...want]);
    expect(pixelOf(text.canvas, 5, 5)).toEqual([0x78, 0x96, 0xaa, 255]);
    // (the source's own layer is as it was)
    expect(pixelOf(src.root.children[0].canvas, 5, 5)).toEqual([0x78, 0x96, 0xaa, 255]);
    // the same profile on both sides: the pixels stay as they are
    const same = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80]));
    same.setIccProfile(makeIcc('adobe'));
    const c2 = copiesForOtherDoc(src, [src.root.children[0]]);
    placeCopies(same, c2, true, src);
    expect(pixelOf(c2[0].canvas, 5, 5)).toEqual([0x78, 0x96, 0xaa, 255]);
    // sRGB on both sides: the same
    const plain = doc(layer('Swatch', [0, 0, 10, 10], [0, 0, 10, 10], '#7896aa'));
    const c3 = copiesForOtherDoc(plain, [plain.root.children[0]]);
    placeCopies(target, c3, true, plain);
    expect(pixelOf(c3[0].canvas, 5, 5)).toEqual([0x78, 0x96, 0xaa, 255]);
  });
});

describe('a new document made of layers', () => {
  it('is as large as what the layer shows, the pixels filling it exactly, with no background', () => {
    const src = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80], '#00f'), layer('Box', [0, 0, 100, 80], [20, 30, 40, 25]));
    const [copy] = copiesForOtherDoc(src, [src.root.children[1]]);
    const d = docOfLayers(src, [copy], 'Box')!;
    expect([d.name, d.width, d.height]).toEqual(['Box', 40, 25]);
    expect(names(d)).toEqual(['Box']);
    expect(d.active).toBe(copy);
    // the layer keeps only what is in the picture, at its corner
    expect([copy.x, copy.y, copy.content.w, copy.content.h]).toEqual([0, 0, 40, 25]);
    expect(pixelOf(copy.canvas, 0, 0)).toEqual(RED);
    expect(pixelOf(copy.canvas, 39, 24)).toEqual(RED);
    // a new document: no file, no step of History yet, and the source as it was
    expect([d.fileName, d.fileHandle, d.history.entries.length]).toEqual([null, null, 0]);
    expect([src.width, src.height, names(src)]).toEqual([100, 80, ['Background', 'Box']]);
    expect(boundsOfLayers([src.root.children[1]])).toEqual({ x: 20, y: 30, w: 40, h: 25 });
  });

  it('takes in the parts lying outside the source\'s canvas', () => {
    const src = doc(layer('Big', [-30, -20, 160, 120], [0, 0, 160, 120]));
    const d = docOfLayers(src, copiesForOtherDoc(src, [src.root.children[0]]), 'Big')!;
    expect([d.width, d.height]).toEqual([160, 120]);
    const l = d.root.children[0];
    expect([l.x, l.y, l.content.w, l.content.h]).toEqual([0, 0, 160, 120]);
  });

  it('holds several layers at their places in their common box, transparent where none of them is', () => {
    const src = doc(layer('A', [0, 0, 100, 80], [10, 10, 20, 20]), layer('B', [0, 0, 100, 80], [50, 40, 30, 20], '#0f0'));
    const copies = copiesForOtherDoc(src, [...src.root.children]);
    const d = docOfLayers(src, copies, 'Untitled')!;
    expect([d.width, d.height]).toEqual([70, 50]);
    expect(names(d)).toEqual(['A', 'B']);
    const [a, b] = d.root.children;
    expect(boundsOfLayers([a])).toEqual({ x: 0, y: 0, w: 20, h: 20 });
    expect(boundsOfLayers([b])).toEqual({ x: 40, y: 30, w: 30, h: 20 });
    expect(pixelOf(a.canvas, 5 - a.x, 5 - a.y)).toEqual(RED);
    expect(pixelOf(b.canvas, 45 - b.x, 35 - b.y)).toEqual(GREEN);
    // (the top one is the active one)
    expect(d.active).toBe(b);
  });

  it('takes a group with its layers, a mask and a type layer\'s text moved with the pixels', () => {
    const src = doc(layer('A', [0, 0, 100, 80], [30, 20, 20, 20]), layer('T', [40, 40, 30, 20], [0, 0, 30, 20], '#00f'));
    const [a, t] = src.root.children;
    a.mask = Object.assign(new Surface(100, 80, 0, 0, 255), { enabled: true });
    t.kind = 'text';
    t.text = { ...defaultText(), text: 'Hi', ax: 42, ay: 58 };
    const g = group(src, 'G', a, t);
    const d = docOfLayers(src, copiesForOtherDoc(src, [g]), 'G')!;
    // the group's layers show a 40 × 40 box at (30, 20)
    expect([d.width, d.height]).toEqual([40, 40]);
    expect(names(d)).toEqual(['G', '  A', '  T']);
    const [ca, ct] = d.root.children[0].children;
    expect(boundsOfLayers([ca])).toEqual({ x: 0, y: 0, w: 20, h: 20 });
    expect([ct.kind, ct.text!.text, ct.text!.ax, ct.text!.ay]).toEqual(['text', 'Hi', 12, 38]);
    expect(pixelOf(ct.canvas, 15 - ct.x, 25 - ct.y)).toEqual(BLUE);
    // the mask moves with the pixels, whole (a mask is not cut to the picture), and shows the layer as before
    const m = ca.mask!;
    expect([m.x, m.y, m.w, m.h, m.enabled]).toEqual([-30, -20, 100, 80, true]);
    expect(pixelOf(m.canvas, 5 - m.x, 5 - m.y)).toEqual([255, 255, 255, 255]);
    // (the source's own layers did not move)
    expect([a.x, a.y, t.x, t.y, t.text.ax, t.text.ay]).toEqual([0, 0, 40, 40, 42, 58]);
  });

  it('has the source\'s resolution and colour profile', () => {
    const src = doc(layer('A', [0, 0, 100, 80], [0, 0, 10, 10]));
    src.ppi = 300;
    const icc = makeIcc('p3');
    src.setIccProfile(icc);
    const d = docOfLayers(src, copiesForOtherDoc(src, [src.root.children[0]]), 'A')!;
    expect(d.ppi).toBe(300);
    expect(d.iccProfile).toBe(icc);
    expect(d.colorProfile?.name).toBe(src.colorProfile!.name);
    // a source in sRGB (no profile of its own): none
    const plain = doc(layer('A', [0, 0, 100, 80], [0, 0, 10, 10]));
    expect(docOfLayers(plain, copiesForOtherDoc(plain, [plain.root.children[0]]), 'A')!.iccProfile).toBeNull();
  });

  it('counts what a layer shows, its mask applied, and keeps the pixels the mask hides', () => {
    const src = doc(layer('Half', [0, 0, 100, 80], [10, 10, 40, 20]));
    const half = src.root.children[0];
    // the mask hides the right half of the box
    half.mask = Object.assign(new Surface(100, 80, 0, 0, 255), { enabled: true });
    half.mask.ctx.clearRect(30, 0, 70, 80);
    const [copy] = copiesForOtherDoc(src, [half]);
    const d = docOfLayers(src, [copy], 'Half')!;
    expect([d.width, d.height]).toEqual([20, 20]);
    // all of the layer's pixels are still there, the hidden half past the picture's right edge
    expect([copy.x, copy.y, copy.content.w, copy.content.h]).toEqual([0, 0, 40, 20]);
    expect(pixelOf(copy.canvas, 30, 10)).toEqual(RED);
    expect([copy.mask!.x, copy.mask!.y]).toEqual([-10, -10]);
    expect(pixelOf(d.composite(), 19, 19)).toEqual(RED);
  });

  it('of a layer that shows nothing though it has pixels (hidden, at 0 % opacity) is as large as its pixels, the layer as it was', () => {
    const src = doc(layer('Hidden', [0, 0, 100, 80], [10, 20, 30, 15]), layer('Clear', [0, 0, 100, 80], [50, 5, 20, 10]));
    const [hidden, clear] = src.root.children;
    hidden.visible = false;
    clear.opacity = 0;
    const [h] = copiesForOtherDoc(src, [hidden]);
    const d = docOfLayers(src, [h], 'Hidden')!;
    expect([d.width, d.height, h.visible, h.x, h.y]).toEqual([30, 15, false, 0, 0]);
    const [c] = copiesForOtherDoc(src, [clear]);
    const e = docOfLayers(src, [c], 'Clear')!;
    expect([e.width, e.height, c.opacity]).toEqual([20, 10, 0]);
  });

  it('is not made of layers that show nothing', () => {
    const src = doc(layer('Empty', [0, 0, 100, 80], null), layer('Also empty', [5, 5, 10, 10], null));
    expect(docOfLayers(src, copiesForOtherDoc(src, [src.root.children[0]]), 'Empty')).toBeNull();
    expect(docOfLayers(src, copiesForOtherDoc(src, [...src.root.children]), 'Untitled')).toBeNull();
  });
});

describe('a copy of a document for a tab of its own', () => {
  function original() {
    const d = doc(layer('Background', [0, 0, 100, 80], [0, 0, 100, 80], '#00f'), layer('Box', [0, 0, 100, 80], [20, 30, 40, 25]));
    const box = d.root.children[1];
    box.opacity = 0.4;
    box.mask = Object.assign(new Surface(100, 80, 0, 0, 255), { enabled: true });
    d.ppi = 240;
    d.setIccProfile(makeIcc('adobe'));
    d.guides = { h: [10], v: [20, 30] };
    d.fileName = 'Source.psd';
    d.fileHandle = { name: 'Source.psd' };
    d.exif = new Uint8Array([1, 2, 3]);
    d.history.push('edit');
    d.history.push('more');
    d.dirty = false;
    return d;
  }

  it('has the picture as it is now: layers, masks, guides, profile, resolution and shooting data', () => {
    const src = original();
    const d = duplicateDoc(src, 'Source (copy)');
    expect([d.name, d.width, d.height, d.ppi]).toEqual(['Source (copy)', 100, 80, 240]);
    expect(names(d)).toEqual(['Background', 'Box']);
    const box = d.root.children[1];
    expect(box.opacity).toBe(0.4);
    expect(box.mask && [box.mask.w, box.mask.h, box.mask.enabled]).toEqual([100, 80, true]);
    expect(pixelOf(box.canvas, 25, 35)).toEqual(RED);
    expect(pixelOf(box.canvas, 5, 5)).toEqual(NONE);
    expect(pixelOf(d.root.children[0].canvas, 5, 5)).toEqual(BLUE);
    expect(d.guides).toEqual({ h: [10], v: [20, 30] });
    expect(d.colorProfile?.name).toBe(src.colorProfile!.name);
    expect(d.exif).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('is a new document: no file, not saved, and a History that starts empty', () => {
    const src = original();
    const d = duplicateDoc(src, 'Source (copy)');
    expect([d.fileName, d.fileHandle, d.dirty]).toEqual([null, null, true]);
    expect([d.history.entries.length, d.history.index, d.history.canUndo]).toEqual([0, -1, false]);
    // its first step is the picture as it was copied
    d.history.push('copy');
    expect([d.history.entries.length, d.history.canUndo]).toEqual([1, false]);
    expect(pixelOf(d.root.children[1].canvas, 25, 35)).toEqual(RED);
  });

  it('leaves the original as it was, and neither changes with the other', () => {
    const src = original();
    const d = duplicateDoc(src, 'Source (copy)');
    d.history.push('copy');
    expect([src.fileName, src.dirty, src.history.entries.length, src.history.index]).toEqual(['Source.psd', false, 3, 2]);
    expect(d.layers.some(l => src.layers.some(o => o === l || o.id === l.id))).toBe(false);
    // the copy painted and undone: the original's pixels and History stay
    const box = d.root.children[1], g = box.content.ctx;
    g.fillStyle = '#0f0'; g.fillRect(20, 30, 40, 25);
    box.content.markDirty({ x: 20, y: 30, w: 40, h: 25 }); box.touch();
    d.history.push('green');
    expect(pixelOf(src.root.children[1].canvas, 25, 35)).toEqual(RED);
    d.history.undo();
    expect(pixelOf(d.root.children[1].canvas, 25, 35)).toEqual(RED);
    // the original changed: the copy stays
    src.history.undo();
    src.root.children[1].content.ctx.clearRect(0, 0, 100, 80);
    expect(pixelOf(d.root.children[1].canvas, 25, 35)).toEqual(RED);
    d.guides.h.push(99);
    expect(src.guides.h).toEqual([10]);
  });
});
