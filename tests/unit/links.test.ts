// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { linkGroups, linkAction, toggleLinks, withLinked, chainRows, relinkCopies, ungroupLinks, type LinkNode } from '../../src/core/links';
import { Doc } from '../../src/core/document';
import { Layer, newRasterLayer } from '../../src/core/layer';
import { cloneLayer } from '../../src/core/ops';

beforeAll(() => installFakeCanvas());

/** A plain layer tree for the link logic: a node with a name, its link group and its children. */
interface N extends LinkNode { name: string; children: N[]; parent: N | null }
const node = (name: string, link = 0, children: N[] = []): N => {
  const n: N = { name, link, parent: null, children };
  for (const c of children) c.parent = n;
  return n;
};
/** Every node below a root, bottom to top, a group before its contents (as Doc.layers lists them). */
const flat = (root: N): N[] => root.children.flatMap(c => [c, ...flat(c)]);
const names = (ns: N[]) => ns.map(n => n.name);
let next = 100;
const newId = () => ++next;

describe('link groups', () => {
  it('are in force only while two layers or more have them', () => {
    const a = node('A', 1), b = node('B', 1), c = node('C', 2), d = node('D');
    const g = linkGroups([a, b, c, d]);
    expect([...g.keys()]).toEqual([1]);
    expect(names(g.get(1)! as N[])).toEqual(['A', 'B']);
  });
});

describe('the link button', () => {
  const doc = () => {
    const a = node('A', 1), b = node('B', 1), c = node('C', 1), d = node('D', 2), e = node('E', 2), f = node('F'), lone = node('Lone', 3);
    const root = node('root', 0, [a, b, c, d, e, f, lone]);
    return { root, all: flat(root), a, b, c, d, e, f, lone };
  };

  it('links two layers or more, and unlinks layers that are all in one link group', () => {
    const { all, a, b, c, d, f, lone } = doc();
    expect(linkAction([], all)).toBe(null);
    // one layer that is not linked (a layer left alone in its old link group is not)
    expect(linkAction([f], all)).toBe(null);
    expect(linkAction([lone], all)).toBe(null);
    // one linked layer, two or all of one group
    expect(linkAction([a], all)).toBe('unlink');
    expect(linkAction([a, c], all)).toBe('unlink');
    expect(linkAction([a, b, c], all)).toBe('unlink');
    // two not linked, one linked and one not, two from different groups
    expect(linkAction([f, lone], all)).toBe('link');
    expect(linkAction([a, f], all)).toBe('link');
    expect(linkAction([a, d], all)).toBe('link');
  });

  it('linking joins the selected layers and every layer linked with any of them into one new group', () => {
    const { all, a, b, c, d, e, f, lone } = doc();
    expect(toggleLinks([a, d, f], all, newId)).toBe('link');
    const id = a.link;
    expect(id).toBeGreaterThan(100);
    // the two groups become one, with the layer that was not linked
    for (const x of [a, b, c, d, e, f]) expect(x.link).toBe(id);
    expect(lone.link).toBe(3);
  });

  it('unlinking takes the selected layers out of their group, the others stay linked', () => {
    const { all, a, b, c, d, e } = doc();
    expect(toggleLinks([a], all, newId)).toBe('unlink');
    expect([a.link, b.link, c.link]).toEqual([0, 1, 1]);
    expect(linkAction([b], all)).toBe('unlink');
    // one of two: the other is left alone in the group, and so is not linked any more
    expect(toggleLinks([d], all, newId)).toBe('unlink');
    expect(d.link).toBe(0);
    expect(linkGroups(all).has(e.link)).toBe(false);
    expect(linkAction([e], all)).toBe(null);
  });

  it('does nothing for one layer that is not linked', () => {
    const { all, f } = doc();
    expect(toggleLinks([f], all, newId)).toBe(null);
    expect(f.link).toBe(0);
  });
});

describe('the layers that move together', () => {
  it('are the layers given, those linked with them and with layers inside a group among them, in stack order', () => {
    // A is linked with the group G; B, inside G, is linked with C; D is not linked, E is alone in its old group
    const b = node('B', 2), inner = node('Inner');
    const g = node('G', 1, [b, inner]);
    const a = node('A', 1), c = node('C', 2), d = node('D'), e = node('E', 5);
    const root = node('root', 0, [c, g, d, a, e]);
    const all = flat(root);
    expect(names(withLinked([a], all))).toEqual(['C', 'G', 'A']);
    expect(names(withLinked([c], all))).toEqual(['C', 'B']);
    expect(names(withLinked([d], all))).toEqual(['D']);
    expect(names(withLinked([e], all))).toEqual(['E']);
    // a layer inside a group that moves is moved by it, not on its own as well
    expect(names(withLinked([g, b], all))).toEqual(['C', 'G', 'A']);
  });
});

describe('the chains in the Layers panel', () => {
  /** A tree with folding: A is linked with the group G; C, inside G, with X; Y, inside the group F, with Z; D is not linked. */
  const doc = () => {
    type F = N & { expanded: boolean };
    const n = (name: string, link = 0, children: F[] = []) => Object.assign(node(name, link, children), { expanded: true }) as F;
    const c = n('C', 2), inner = n('Inner'), y = n('Y', 3);
    const g = n('G', 1, [c, inner]), f = n('F', 0, [y]);
    const a = n('A', 1), x = n('X', 2), z = n('Z', 3), d = n('D');
    const root = n('root', 0, [a, g, x, f, z, d]);
    return { all: flat(root) as F[], a, c, d, f, g, inner, x, y, z };
  };
  /** name → mark, in stack order. */
  const marks = (m: Map<N, string>) => Object.fromEntries([...m].map(([k, v]) => [k.name, v]));

  it('mark every linked layer that moves with the selected ones, and keep a place on the other linked rows', () => {
    const { all, a, g, d, z } = doc();
    // A: G, linked with it, C inside G, and X, linked with C, move with it; Y and Z do not (F is not folded: Y has a row)
    expect(marks(chainRows([a], all))).toEqual({ A: 'selected', G: 'moves', C: 'moves', X: 'moves', Y: 'none', Z: 'none' });
    expect(marks(chainRows([g], all))).toEqual({ A: 'moves', G: 'selected', C: 'moves', X: 'moves', Y: 'none', Z: 'none' });
    // a layer that is not linked: no chain at all, and none on its own row
    expect(marks(chainRows([d], all))).toEqual({ A: 'none', G: 'none', C: 'none', X: 'none', Y: 'none', Z: 'none' });
    // two selected: both link groups
    expect(marks(chainRows([d, z], all))).toEqual({ A: 'none', G: 'none', C: 'none', X: 'none', Y: 'moves', Z: 'selected' });
  });

  it('mark the linked layers that move with a group that is not linked itself, and not the group', () => {
    const { all, g } = doc();
    g.link = 0;
    expect(marks(chainRows([g], all))).toEqual({ C: 'moves', X: 'moves', Y: 'none', Z: 'none' });
  });

  it('put the chain of a layer inside a folded group on the row of that group (the outermost one folded)', () => {
    const { all, f, g, z } = doc();
    f.expanded = false;
    expect(marks(chainRows([z], all))).toEqual({ A: 'none', G: 'none', C: 'none', X: 'none', F: 'inside', Z: 'selected' });
    // the row kept for it while it does not move
    expect(marks(chainRows([], all))).toEqual({ A: 'none', G: 'none', C: 'none', X: 'none', F: 'none', Z: 'none' });
    // a folded group with a chain of its own keeps it; one not linked, selected, shows the chain of the layer inside it
    g.expanded = false;
    expect(marks(chainRows([g], all))).toEqual({ A: 'moves', G: 'selected', X: 'moves', F: 'none', Z: 'none' });
    g.link = 0;
    expect(marks(chainRows([g], all))).toEqual({ G: 'inside', X: 'moves', F: 'none', Z: 'none' });
    // F inside the folded G: G's row stands for both
    const outer = doc(), root = outer.a.parent!;
    root.children.splice(root.children.indexOf(outer.f), 1);
    outer.g.children.push(outer.f);
    outer.f.parent = outer.g;
    outer.g.expanded = false;
    expect(marks(chainRows([outer.z], flat(root) as typeof outer.all))).toEqual({ A: 'none', G: 'inside', X: 'none', Z: 'selected' });
  });
});

describe('a linked group taken apart', () => {
  it('gives its link to its layers that have none, and leaves those linked already as they are', () => {
    const a = node('A'), b = node('B', 2), inner = node('Inner', 0, [node('Deep')]);
    const g = node('G', 1, [a, b, inner]);
    const c = node('C', 1), d = node('D', 2);
    const all = flat(node('root', 0, [g, c, d]));
    ungroupLinks(g, all);
    expect([a.link, b.link, inner.link, inner.children[0].link]).toEqual([1, 2, 1, 0]);
  });

  it('gives nothing when the group is not linked with another layer', () => {
    const a = node('A'), b = node('B');
    const g = node('G', 7, [a, b]);
    ungroupLinks(g, flat(node('root', 0, [g])));
    expect([a.link, b.link]).toEqual([0, 0]);
  });
});

describe('copies of linked layers', () => {
  it('are linked with each other in a group of their own, never with the layers they were copied from', () => {
    // (C is linked with a layer D, which is not copied)
    const a = node('A', 1), b = node('B', 1), c = node('C', 2), e = node('E');
    const copies = [a, b, c, e].map(s => node(s.name + "'", s.link));
    relinkCopies([[a, copies[0]], [b, copies[1]], [c, copies[2]], [e, copies[3]]], newId);
    const [a2, b2, c2, e2] = copies;
    expect(a2.link).toBe(b2.link);
    expect(a2.link).not.toBe(0);
    expect(a2.link).not.toBe(1);
    expect(c2.link).toBe(0);
    expect(e2.link).toBe(0);
  });

  it('inside a copied group keep their links with each other, and lose those with layers outside it', () => {
    const a = node('A', 1), b = node('B', 1), c = node('C', 2);
    const g = node('G', 3, [a, b, c]);
    const g2 = node("G'", 3, [node("A'", 1), node("B'", 1), node("C'", 2)]);
    relinkCopies([[g, g2]], newId);
    const [a2, b2, c2] = g2.children;
    expect(g2.link).toBe(0);
    expect(a2.link).toBe(b2.link);
    expect([0, 1]).not.toContain(a2.link);
    expect(c2.link).toBe(0);
  });
});

describe('linked layers in documents', () => {
  /** A document with layers A, B (linked) and C, its first step in History. */
  function setup() {
    const d = new Doc('Test', 40, 30);
    const [a, b, c] = ['A', 'B', 'C'].map(n => d.add(newRasterLayer(n, 10, 10)));
    d.history.push('open');
    return { d, a, b, c };
  }

  it('a link and an unlink are History steps that undo and redo exactly', () => {
    const { d, a, b, c } = setup();
    toggleLinks([a, b], d.layers);
    const id = a.link;
    d.history.push('link');
    toggleLinks([a, c], d.layers);
    d.history.push('link more');
    expect([a.link, b.link, c.link].every(x => x === a.link && x !== id)).toBe(true);
    toggleLinks([b], d.layers);
    d.history.push('unlink');
    const now = [a.link, b.link, c.link];
    expect(now[1]).toBe(0);

    d.history.undo();
    expect(b.link).toBe(a.link);
    d.history.undo();
    expect([a.link, b.link, c.link]).toEqual([id, id, 0]);
    d.history.undo();
    expect([a.link, b.link, c.link]).toEqual([0, 0, 0]);
    d.history.redo(); d.history.redo(); d.history.redo();
    expect([a.link, b.link, c.link]).toEqual(now);
  });

  it('a duplicate is not linked with the layer it was made from; a duplicated group keeps its own links', () => {
    const { d, a, b } = setup();
    toggleLinks([a, b], d.layers);
    const copy = cloneLayer(a, ' copy');
    expect(copy.link).toBe(0);
    expect(a.link).not.toBe(0);

    const g = new Layer('group', 'G');
    for (const l of [a, b]) { d.move(l, g, g.children.length); }
    d.add(g);
    const g2 = cloneLayer(g, ' copy');
    expect(g2.children.map(l => l.name)).toEqual(['A', 'B']);
    expect(g2.children[0].link).toBe(g2.children[1].link);
    expect(g2.children[0].link).not.toBe(0);
    expect(g2.children[0].link).not.toBe(a.link);
  });
});
