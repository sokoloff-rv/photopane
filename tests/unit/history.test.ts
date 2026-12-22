// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas, pixelOf } from '../helpers/fakecanvas';
import { Doc, cloneDoc, docAtStep } from '../../src/core/document';
import { Layer, newRasterLayer, TILE, defaultText, type TextData } from '../../src/core/layer';
import { HISTORY_STEPS, setHistoryLimit } from '../../src/core/history';
import { Selection } from '../../src/core/selection';

beforeAll(() => installFakeCanvas());
afterEach(() => setHistoryLimit(HISTORY_STEPS.def));

const RED = [255, 0, 0, 255], BLUE = [0, 0, 255, 255], NONE = [0, 0, 0, 0];
const SIDE = TILE + 44;   // two tiles a side, the second 44 px

/** A document of one transparent layer of 2 × 2 tiles, its first step in History. */
function setup() {
  const d = new Doc('Test', SIDE, SIDE);
  const l = d.add(newRasterLayer('Layer 1', SIDE, SIDE));
  d.history.push('open');
  return { d, l };
}
/** Fills a rectangle of a layer and marks it changed, as the tools do. */
function paint(l: Layer, x: number, y: number, w: number, h: number, color: string) {
  const g = l.content.ctx;
  g.fillStyle = color;
  g.fillRect(x, y, w, h);
  l.content.markDirty({ x, y, w, h });
  l.touch();
}
const tilesOf = (d: Doc, step: number) => d.history.entries[step].snap.layers[0].content.tiles;

describe('History', () => {
  it('undoes and redoes pixels step by step', () => {
    const { d, l } = setup();
    paint(l, 10, 10, 20, 20, '#f00'); d.history.push('red');
    paint(l, TILE + 5, TILE + 5, 20, 20, '#00f'); d.history.push('blue');
    expect(d.history.index).toBe(2);
    expect(pixelOf(l.canvas, 15, 15)).toEqual(RED);
    expect(pixelOf(l.canvas, TILE + 10, TILE + 10)).toEqual(BLUE);

    d.history.undo();
    expect(pixelOf(l.canvas, 15, 15)).toEqual(RED);
    expect(pixelOf(l.canvas, TILE + 10, TILE + 10)).toEqual(NONE);
    d.history.undo();
    expect(pixelOf(l.canvas, 15, 15)).toEqual(NONE);
    expect(d.history.canUndo).toBe(false);
    d.history.undo();
    expect(d.history.index).toBe(0);

    d.history.redo(); d.history.redo();
    expect(pixelOf(l.canvas, 15, 15)).toEqual(RED);
    expect(pixelOf(l.canvas, TILE + 10, TILE + 10)).toEqual(BLUE);
    expect(d.history.canRedo).toBe(false);
  });

  it('keeps only the changed tiles of a step, and shares the others with the step before', () => {
    const { d, l } = setup();
    paint(l, 10, 10, 20, 20, '#f00'); d.history.push('red');
    paint(l, TILE + 5, TILE + 5, 20, 20, '#00f'); d.history.push('blue');
    const red = tilesOf(d, 1), blue = tilesOf(d, 2);
    expect(tilesOf(d, 0)).toEqual([null, null, null, null]);       // transparent tiles take no memory
    expect(red[0]).not.toBeNull();
    expect(blue[0]).toBe(red[0]);
    expect(blue[3]).not.toBe(red[3]);
    expect(d.history.entries[1].bytes).toBe(TILE * TILE * 4);
    expect(d.history.entries[2].bytes).toBe(44 * 44 * 4);
  });

  it('restores pixels drawn over without a step (a stroke cancelled halfway)', () => {
    const { d, l } = setup();
    paint(l, 10, 10, 20, 20, '#f00'); d.history.push('red');
    paint(l, 0, 0, 40, 40, '#00f');                                 // marked changed, never pushed
    d.history.goto(0);
    expect(pixelOf(l.canvas, 15, 15)).toEqual(NONE);
    d.history.goto(1);
    expect(pixelOf(l.canvas, 15, 15)).toEqual(RED);
    expect(pixelOf(l.canvas, 35, 35)).toEqual(NONE);
  });

  it('puts the document back as its step has it after a change that got no step of its own: pixels, size, layers', () => {
    const { d, l } = setup();
    paint(l, 10, 10, 20, 20, '#f00'); d.history.push('red');
    paint(l, 10, 10, 20, 20, '#00f');
    d.root.children = [newRasterLayer('Other', 2 * SIDE, SIDE)];
    d.width = 2 * SIDE;
    d.history.putBack();
    expect([d.width, d.layers.map(x => x.name), d.history.index, d.history.entries.length]).toEqual([SIDE, ['Layer 1'], 1, 2]);
    expect(pixelOf(d.layers[0].canvas, 15, 15)).toEqual(RED);
    d.history.undo();
    expect(pixelOf(d.layers[0].canvas, 15, 15)).toEqual(NONE);
  });

  it('drops the undone steps when a new one is made', () => {
    const { d, l } = setup();
    paint(l, 0, 0, 5, 5, '#f00'); d.history.push('a');
    paint(l, 0, 0, 5, 5, '#00f'); d.history.push('b');
    d.history.undo();
    paint(l, 50, 50, 5, 5, '#00f'); d.history.push('c');
    expect(d.history.entries.map(e => e.label)).toEqual(['open', 'a', 'c']);
    expect(d.history.canRedo).toBe(false);
    expect(pixelOf(l.canvas, 2, 2)).toEqual(RED);
  });

  it('amend replaces the current step instead of adding one', () => {
    const { d, l } = setup();
    paint(l, 0, 0, 5, 5, '#f00'); d.history.push('drag');
    paint(l, 0, 0, 5, 5, '#00f'); d.history.amend('drag more');
    expect(d.history.entries.map(e => e.label)).toEqual(['open', 'drag more']);
    d.history.undo(); d.history.redo();
    expect(pixelOf(l.canvas, 2, 2)).toEqual(BLUE);
  });

  it('ignores jumps outside the steps', () => {
    const { d } = setup();
    d.history.goto(5); d.history.goto(-1);
    expect(d.history.index).toBe(0);
  });

  it('keeps no more steps than the limit, the oldest going first', () => {
    setHistoryLimit(10);
    const { d, l } = setup();
    for (let i = 1; i <= 15; i++) { paint(l, i, 0, 1, 1, '#f00'); d.history.push('s' + i); }
    expect(d.history.entries).toHaveLength(10);
    expect(d.history.entries[0].label).toBe('s6');
    expect(d.history.index).toBe(9);
    for (let i = 0; i < 20; i++) d.history.undo();
    expect(d.history.index).toBe(0);
    expect(pixelOf(l.canvas, 6, 0)).toEqual(RED);
    expect(pixelOf(l.canvas, 7, 0)).toEqual(NONE);
  });

  it('a lowered limit keeps the current state, even with steps undone', () => {
    setHistoryLimit(HISTORY_STEPS.max);
    const { d, l } = setup();
    for (let i = 1; i <= 30; i++) { paint(l, i, 0, 1, 1, '#f00'); d.history.push('s' + i); }
    d.history.goto(3);
    setHistoryLimit(10);
    d.history.limit();
    expect(d.history.entries).toHaveLength(10);
    expect(d.history.entries[d.history.index].label).toBe('s3');
    expect(pixelOf(l.canvas, 3, 0)).toEqual(RED);
    expect(pixelOf(l.canvas, 4, 0)).toEqual(NONE);
  });

  it('the limit stays within its range', () => {
    setHistoryLimit(1);
    const { d, l } = setup();
    for (let i = 1; i <= 15; i++) { paint(l, i, 0, 1, 1, '#f00'); d.history.push('s' + i); }
    expect(d.history.entries).toHaveLength(HISTORY_STEPS.min);
  });

  it('brings back layers, their order, properties and the same layer objects', () => {
    const { d, l } = setup();
    const top = d.add(newRasterLayer('Top', 20, 20, 5, 7));
    paint(top, 0, 0, 20, 20, '#00f');
    top.opacity = 0.5; top.blend = 'multiply'; top.effects.stroke[0].enabled = true; top.fillOpacity = 0.25;
    d.history.push('add');
    d.remove(top);
    l.visible = false;
    d.history.push('remove');
    expect(d.layers).toHaveLength(1);

    d.history.undo();
    expect(d.layers.map(x => x.name)).toEqual(['Layer 1', 'Top']);
    const back = d.layers[1];
    expect(back.id).toBe(top.id);
    expect([back.opacity, back.blend, back.fillOpacity, back.effects.stroke[0].enabled, back.x, back.y]).toEqual([0.5, 'multiply', 0.25, true, 5, 7]);
    expect(pixelOf(back.canvas, 3, 3)).toEqual(BLUE);
    expect(d.layers[0]).toBe(l);
    expect(l.visible).toBe(true);
    expect(d.activeId).toBe(top.id);

    d.history.undo();
    expect(d.layers).toHaveLength(1);
    expect(d.active).toBe(l);
  });

  it('brings back the colour labels of layers and groups, in a copy of the document too', () => {
    const { d, l } = setup();
    const g = d.add(new Layer('group', 'Group'));
    l.color = 'red'; g.color = 'seafoam';
    d.history.push('label');
    l.color = 'none'; g.color = 'blue';
    d.history.push('relabel');

    d.history.undo();
    expect(d.layers.map(x => [x.name, x.color])).toEqual([['Layer 1', 'red'], ['Group', 'seafoam']]);
    d.history.redo();
    expect(d.layers.map(x => [x.name, x.color])).toEqual([['Layer 1', 'none'], ['Group', 'blue']]);
    const c = cloneDoc(d, 'Copy');
    expect(c.layers.map(x => x.color)).toEqual(['none', 'blue']);
    c.history.undo();
    expect(c.layers.map(x => x.color)).toEqual(['red', 'seafoam']);
    expect(d.layers.map(x => x.color)).toEqual(['none', 'blue']);
  });

  it('keeps the layers selected in the Layers panel through a step that leaves them as they are, else takes back the step\'s own', () => {
    const { d, l } = setup();
    const a = d.add(new Layer('group', 'A')), b = d.add(new Layer('group', 'B'));
    // both groups selected, B the active one
    d.picked = new Set([a.id, b.id]);
    d.history.push('opacity');
    // the layer moved into A and selected alone, the active one (as Ungroup does the other way round)
    d.move(l, a, 0);
    d.picked = new Set([l.id]);
    d.setActive(l);
    d.history.push('into A');

    // undone: the layer selected is in another group now, and B is the active one: both groups selected again
    d.history.undo();
    expect([...d.picked]).toEqual([a.id, b.id]);
    expect(d.active).toBe(b);
    // redone: B, active again, is not the layer the step had active: that layer alone
    d.history.redo();
    expect([...d.picked]).toEqual([l.id]);
    expect(d.active).toBe(l);

    // the layer and B selected, a step on them, undone: the same layers in the same groups, the active one among them
    d.picked = new Set([l.id, b.id]);
    l.opacity = 0.5;
    d.history.push('opacity again');
    d.history.undo();
    expect([...d.picked]).toEqual([l.id, b.id]);
    // a copy of the document starts with the step's own, its layers' ids its own
    const c = cloneDoc(d, 'Copy');
    expect([...c.picked].map(id => c.find(id)!.name)).toEqual(['Layer 1']);
    c.history.undo();
    expect([...c.picked].map(id => c.find(id)!.name)).toEqual(['A', 'B']);
    expect([...d.picked]).toEqual([l.id, b.id]);
  });

  it('takes the layers selected by hand into the current step: undoing the next step gives back those it was made on', () => {
    const { d, l } = setup();
    const a = d.add(newRasterLayer('A', SIDE, SIDE)), b = d.add(newRasterLayer('B', SIDE, SIDE));
    d.history.push('two layers');
    // A and B selected by hand (B the active one), no step of its own
    d.picked = new Set([a.id, b.id]);
    d.setActive(b);
    d.history.selectionChanged();
    // grouped: the group alone selected
    const g = d.add(new Layer('group', 'Group'));
    d.move(a, g, 0); d.move(b, g, 1);
    d.picked = new Set();
    d.setActive(g);
    d.history.push('group');
    d.history.undo();
    expect([...d.picked].sort()).toEqual([a.id, b.id].sort());
    expect(d.active).toBe(b);
    // Layer 1 chosen alone by hand, then a step on it, undone: Layer 1 stays the one chosen
    d.picked = new Set();
    d.setActive(l);
    d.history.selectionChanged();
    l.opacity = 0.5;
    d.history.push('opacity');
    d.history.undo();
    expect([...d.picked]).toEqual([]);
    expect(d.active).toBe(l);
  });

  it('takes back the step\'s own selected layers when they include one it brings back', () => {
    const { d, l } = setup();
    const g = d.add(new Layer('group', 'G'));
    d.history.push('new group');
    // the empty group and the layer selected, the layer active; the group taken apart, the layer left selected
    d.picked = new Set([g.id, l.id]);
    d.setActive(l);
    d.history.selectionChanged();
    d.remove(g);
    d.picked = new Set([l.id]);
    d.history.push('ungroup');
    d.history.undo();
    expect(d.find(g.id)).toBeTruthy();
    expect([...d.picked].sort()).toEqual([g.id, l.id].sort());
    expect(d.active).toBe(l);
  });

  it('brings back the size, the resolution and the guides of a step that changed them', () => {
    const { d, l } = setup();
    d.guides = { h: [100], v: [50, 200] };
    d.history.pushGuides('h.newGuide');
    // a crop: another size, the guides moved with it
    d.width = 100; d.height = 80; d.ppi = 300;
    l.content.replace(document.createElement('canvas'), 0, 0);
    d.guides = { h: [20], v: [] };
    d.history.push('crop');

    d.history.undo();
    expect([d.width, d.height, d.ppi]).toEqual([SIDE, SIDE, 72]);
    expect(d.guides).toEqual({ h: [100], v: [50, 200] });
    expect(l.content.w).toBe(SIDE);
    d.history.redo();
    expect([d.width, d.height, d.ppi]).toEqual([100, 80, 300]);
    expect(d.guides).toEqual({ h: [20], v: [] });
  });

  it('a step of the guides changes them alone: what the layers show meanwhile, not done yet, is not in it', () => {
    const { d, l } = setup();
    paint(l, 0, 0, 5, 5, '#f00'); d.history.push('a');
    paint(l, 0, 0, 5, 5, '#00f'); d.history.push('b');
    d.history.undo();
    // a preview under way on the layer, its opacity changed too; a guide pulled out over it
    paint(l, 0, 0, 5, 5, '#0f0');
    l.opacity = 0.5;
    d.addGuide('v', 120, { r: 255, g: 40, b: 60 });
    d.history.pushGuides('guide');
    expect(d.history.entries.map(e => e.label)).toEqual(['open', 'a', 'guide']);
    expect(d.history.index).toBe(2);
    expect(d.history.entries[2].bytes).toBe(0);
    expect(tilesOf(d, 2)).toBe(tilesOf(d, 1));
    // the preview is dropped
    paint(l, 0, 0, 5, 5, '#f00');
    l.opacity = 1;
    d.history.undo();
    expect(d.guides.v).toEqual([]);
    expect(pixelOf(l.canvas, 2, 2)).toEqual(RED);
    d.history.redo();
    expect(d.guides.v).toEqual([120]);
    expect(d.guideColor('v', 0)).toEqual({ r: 255, g: 40, b: 60 });
    expect(pixelOf(l.canvas, 2, 2)).toEqual(RED);
    expect(l.opacity).toBe(1);
    // the steps hold copies: a guide dragged afterwards does not reach into them
    d.guides.v[0] = 5;
    d.history.undo(); d.history.redo();
    expect(d.guides.v).toEqual([120]);
  });

  it('a preview applied after a step of the guides is a step of its own, with the guides', () => {
    const { d, l } = setup();
    paint(l, 0, 0, 5, 5, '#f00');
    d.addGuide('h', 30);
    d.history.pushGuides('guide');
    d.history.push('applied');
    d.history.undo();
    expect(pixelOf(l.canvas, 2, 2)).toEqual(NONE);
    expect(d.guides.h).toEqual([30]);
    d.history.redo();
    expect(pixelOf(l.canvas, 2, 2)).toEqual(RED);
    expect(d.guides.h).toEqual([30]);
  });

  it('what a move keeps with its step (the pieces that still float) goes on with the steps of the guides after it', () => {
    const { d, l } = setup();
    paint(l, 0, 0, 5, 5, '#f00'); d.history.push('move');
    const float = { puts: [] };
    d.history.entries[1].snap.float = float;
    d.addGuide('v', 10); d.history.pushGuides('new');
    d.guides.v[0] = 20; d.history.pushGuides('moved');
    expect(d.history.entries.slice(1).map(e => e.snap.float)).toEqual([float, float, float]);
    // a step that changes the picture has none
    paint(l, 0, 0, 5, 5, '#00f'); d.history.push('b');
    expect(d.history.entries[4].snap.float).toBeUndefined();
  });

  it('tells steps between which only the guides changed from the others', () => {
    const { d, l } = setup();
    paint(l, 0, 0, 5, 5, '#f00'); d.history.push('red');
    d.addGuide('v', 10); d.history.pushGuides('new');
    d.guides.v[0] = 20; d.history.pushGuides('moved');
    const e = d.history.entries;
    expect(d.history.samePicture(e[1], e[3])).toBe(true);
    expect(d.history.samePicture(e[0], e[1])).toBe(false);
    // (the same pixels, but a step of another kind)
    d.history.push('other');
    expect(d.history.samePicture(e[3], e[4])).toBe(false);
    expect(d.history.samePicture(undefined, undefined)).toBe(false);
  });

  it('undoing and redoing a step of the guides leaves the layers selected, the mask edited and the selection as they are now', () => {
    const { d, l } = setup();
    const top = d.add(newRasterLayer('Top', SIDE, SIDE));
    top.addMask(SIDE, SIDE);
    d.setActive(l);
    d.history.push('two layers');
    d.addGuide('v', 10); d.history.pushGuides('new');
    d.guides.v[0] = 20; d.history.pushGuides('moved');
    // the upper layer chosen, its mask, both layers selected, and a selection
    d.picked = new Set([l.id, top.id]);
    d.setActive(top);
    d.editMask = true;
    d.history.selectionChanged();
    const sel = d.selection = Selection.all(SIDE, SIDE);
    const now = () => [d.guides.v, d.active?.name, !!d.maskEdited, [...d.picked], d.selection === sel];
    const kept = ['Top', true, [l.id, top.id], true];
    d.history.undo();
    expect(now()).toEqual([[10], ...kept]);
    d.history.undo();
    expect(now()).toEqual([[], ...kept]);
    d.history.goto(3);
    expect(now()).toEqual([[20], ...kept]);
    d.history.goto(1);
    expect(now()).toEqual([[], ...kept]);
    // a step made on them from there and undone gives them back, not those chosen when the step before was made
    top.opacity = 0.5;
    d.history.push('opacity');
    d.setActive(l);
    d.picked = new Set();
    d.history.undo();
    expect([d.active?.name, !!d.maskEdited, [...d.picked]]).toEqual(['Top', true, [l.id, top.id]]);
  });

  it('in a copy of the document (Compare) too, undoing a step of the guides leaves the layer selected', () => {
    const { d } = setup();
    d.add(newRasterLayer('Top', SIDE, SIDE));
    d.history.push('two layers');
    d.addGuide('v', 10); d.history.pushGuides('new');
    const c = cloneDoc(d, 'Copy');
    expect(c.active?.name).toBe('Top');
    c.setActive(c.layers[0]);
    c.history.selectionChanged();
    c.history.undo();
    expect([c.guides.v, c.active?.name]).toEqual([[], 'Layer 1']);
    // (the original is at its own step, with its own layer)
    expect([d.guides.v, d.active?.name]).toEqual([[10], 'Top']);
  });

  it('leaves a group open or closed as it is now; one brought back is as the step has it', () => {
    const { d, l } = setup();
    const g = d.add(new Layer('group', 'Group'));
    d.history.push('group');
    l.opacity = 0.5; d.history.push('opacity');
    g.expanded = false;   // (closed by its arrow in the Layers panel: no step)
    d.history.undo();
    expect(g.expanded).toBe(false);
    d.history.redo();
    expect(g.expanded).toBe(false);
    d.history.push('closed');
    d.remove(g); d.history.push('removed');
    d.history.undo();
    expect(d.find(g.id)!.expanded).toBe(false);
  });

  it('undoes and redoes guide additions, moves, colours and removals as History steps', () => {
    const { d } = setup();
    const red = { r: 255, g: 40, b: 60 };
    d.addGuide('v', 60, red);
    d.history.push('h.newGuide');
    d.guides.v[0] = 120;
    d.history.push('h.moveGuide');
    d.removeGuide('v', 0);
    d.history.push('h.deleteGuide');

    expect(d.guides).toEqual({ h: [], v: [] });
    d.history.undo();
    expect(d.guides).toEqual({ h: [], v: [120] });
    expect(d.guideColor('v', 0)).toEqual(red);
    d.history.undo();
    expect(d.guides).toEqual({ h: [], v: [60] });
    expect(d.guideColor('v', 0)).toEqual(red);
    d.history.undo();
    expect(d.guides).toEqual({ h: [], v: [] });
    d.history.redo();
    expect(d.guides).toEqual({ h: [], v: [60] });
    expect(d.guideColor('v', 0)).toEqual(red);
  });

  it('a copy of a document has its own layers and the whole History', () => {
    const { d, l } = setup();
    paint(l, 10, 10, 20, 20, '#f00'); d.history.push('red');
    const c = cloneDoc(d, 'Copy');
    expect(c.history.entries.map(e => e.label)).toEqual(['open', 'red']);
    const cl = c.layers[0];
    expect(cl.id).not.toBe(l.id);
    expect(pixelOf(cl.canvas, 15, 15)).toEqual(RED);
    c.history.undo();
    expect(pixelOf(cl.canvas, 15, 15)).toEqual(NONE);
    expect(pixelOf(l.canvas, 15, 15)).toEqual(RED);
  });

  it('the picture at a step, apart: without what was done since and what is under way, the document left as it is', () => {
    const { d, l } = setup();
    d.ppi = 300; d.exif = new Uint8Array([1, 2]); d.guides = { h: [], v: [7] };
    paint(l, 10, 10, 20, 20, '#f00'); d.history.push('red');
    const step = d.history.entries[1];
    // done since: a guide, another size and resolution, a layer; under way: a stroke, an opacity being dragged
    d.addGuide('v', 60); d.width = 100; d.ppi = 72;
    d.add(newRasterLayer('Layer 2', 10, 10)); d.history.push('more');
    paint(l, 0, 0, 40, 40, '#00f'); l.opacity = 0.5;

    const at = docAtStep(d, step);
    expect([at.width, at.height, at.ppi, at.guides.v, at.exif]).toEqual([SIDE, SIDE, 300, [7], d.exif]);
    expect(at.layers.map(x => [x.name, x.opacity])).toEqual([['Layer 1', 1]]);
    expect(pixelOf(at.layers[0].canvas, 15, 15)).toEqual(RED);
    expect(pixelOf(at.layers[0].canvas, 35, 35)).toEqual(NONE);

    expect([d.width, d.ppi, d.guides.v, d.layers.length, l.opacity]).toEqual([100, 72, [7, 60], 2, 0.5]);
    expect(pixelOf(l.canvas, 15, 15)).toEqual(BLUE);
    expect(d.history.entries.map(e => e.label)).toEqual(['open', 'red', 'more']);
    expect(d.history.entries[1]).toBe(step);
  });

  it('the picture at a step has its groups open or closed as they are now', () => {
    const { d } = setup();
    const outer = d.add(new Layer('group', 'Outer')), inner = d.add(new Layer('group', 'Inner'), outer, true);
    d.history.push('groups');
    outer.expanded = false;
    const names = (x: Doc) => x.layers.filter(l => l.isGroup).map(l => [l.name, l.expanded]);
    expect(names(docAtStep(d, d.history.entries[1]))).toEqual([['Outer', false], ['Inner', true]]);
    // (one gone since: as it was)
    d.remove(inner); d.history.push('removed');
    expect(names(docAtStep(d, d.history.entries[1]))).toEqual([['Outer', false], ['Inner', true]]);
  });

  it('the picture at a step leaves out a text with nothing typed yet, not one a PSD came with', () => {
    const { d } = setup();
    const text = (name: string, o: Partial<TextData>) => { const l = new Layer('text', name); l.text = { ...defaultText(), ...o }; return d.add(l); };
    text('Begun', {}); text('Spaces', { text: ' \n' }); text('Typed', { text: 'Hi' }); text('From a file', { psdPixels: true });
    d.history.push('h.visibility');
    expect(docAtStep(d, d.history.entries[1]).layers.map(l => l.name)).toEqual(['Layer 1', 'Typed', 'From a file']);
    expect(d.layers).toHaveLength(5);
  });

  it('the layers of the current step are those of the document but one only begun', () => {
    const { d, l } = setup();
    const g = d.add(new Layer('group', 'Group')), in1 = d.add(newRasterLayer('In', 4, 4), g, true);
    d.history.push('group');
    d.add(newRasterLayer('Begun', 4, 4));
    expect(d.layers).toHaveLength(4);
    expect(d.history.layers).toEqual([l, g, in1]);
  });
});
