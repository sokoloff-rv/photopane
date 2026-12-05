/**
 * Linked layers: layers and groups that move and transform together, even when only one of them is selected in the
 * Layers panel. A layer's `link` names its link group (0: none); a link group is in force only while two or more
 * layers of the document have it, so a layer left alone in one (the others deleted, merged or unlinked) is not
 * linked. Link ids are made with uid() and are never used again, so an old one cannot join a new group.
 *
 * Plain logic over the layer tree (anything with `link`, `parent` and `children`), without pixels.
 */
import { uid } from './util';

export interface LinkNode { link: number; parent: LinkNode | null; children: LinkNode[] }

/** The link groups in force among these layers (every layer of a document): id → its layers, in the given order. */
export function linkGroups<L extends LinkNode>(all: L[]): Map<number, L[]> {
  const by = new Map<number, L[]>();
  for (const l of all) if (l.link) { const g = by.get(l.link); if (g) g.push(l); else by.set(l.link, [l]); }
  for (const [id, g] of by) if (g.length < 2) by.delete(id);
  return by;
}

/** The link group a layer is in, if it is in force (0: not linked). */
export function liveLink<L extends LinkNode>(l: L, groups: Map<number, L[]>): number {
  return l.link && groups.has(l.link) ? l.link : 0;
}

/**
 * What the link button does for the layers selected in the panel: 'unlink' when they are all in one link group
 * (one linked layer alone too), 'link' for two or more otherwise, null when there is nothing to do (one layer that
 * is not linked, or none).
 */
export function linkAction<L extends LinkNode>(sel: L[], all: L[]): 'link' | 'unlink' | null {
  if (!sel.length) return null;
  const groups = linkGroups(all), first = liveLink(sel[0], groups);
  if (first && sel.every(l => liveLink(l, groups) === first)) return 'unlink';
  return sel.length > 1 ? 'link' : null;
}

/**
 * The link button pressed for the selected layers (see linkAction). Unlinking takes them out of their link group
 * (the others in it stay linked, if two or more are left). Linking makes the selected layers and every layer
 * already linked with any of them one link group: two groups become one, a layer not linked joins. Returns what was
 * done, or null.
 */
export function toggleLinks<L extends LinkNode>(sel: L[], all: L[], newId: () => number = uid): 'link' | 'unlink' | null {
  const action = linkAction(sel, all);
  if (action === 'unlink') for (const l of sel) l.link = 0;
  else if (action === 'link') {
    const groups = linkGroups(all), id = newId();
    for (const l of sel) {
      for (const m of groups.get(liveLink(l, groups)) ?? []) m.link = id;
      l.link = id;
    }
  }
  return action;
}

/**
 * The layers that move with these (the layers selected in the panel): they, the layers linked with them, and the
 * layers linked with those or with any layer inside a group among them, over and over; in stack order (the order
 * of `all`, every layer of the document), without a layer inside a group that is there too (it moves with it).
 */
export function withLinked<L extends LinkNode>(layers: L[], all: L[]): L[] {
  const set = moving(layers, linkGroups(all));
  return all.filter(l => {
    if (!set.has(l)) return false;
    for (let p = l.parent; p; p = p.parent) if (set.has(p)) return false;
    return true;
  });
}

/** Every layer that moves with these: they, the layers linked with them and the layers inside a group among them, over and over. */
function moving(layers: LinkNode[], groups: Map<number, LinkNode[]>): Set<LinkNode> {
  const set = new Set<LinkNode>(), todo = [...layers];
  for (let l = todo.pop(); l; l = todo.pop()) {
    if (set.has(l)) continue;
    set.add(l);
    todo.push(...groups.get(liveLink(l, groups)) ?? [], ...l.children);
  }
  return set;
}

/** What the end of a row in the Layers panel shows (see chainRows). */
export type ChainMark = 'selected' | 'moves' | 'inside' | 'none';

/**
 * The chains in the Layers panel for the layers selected there (`all`: every layer of the document). Every linked
 * layer that moves with the selected ones (see withLinked) has one: 'selected' on the row of a selected layer,
 * 'moves' on another's. A layer inside a folded group has no row: the row of the outermost folded group it is in
 * stands for it ('inside', unless that group has a chain of its own). Every other row that may show a chain (a linked
 * layer's, a folded group's with one inside) is 'none': a place kept for it, so that nothing on the row moves when a
 * chain comes or goes. Rows that never show one are not in the map.
 */
export function chainRows<L extends LinkNode & { expanded: boolean }>(sel: L[], all: L[]): Map<L, ChainMark> {
  const groups = linkGroups(all), set = moving(sel, groups), chosen = new Set<LinkNode>(sel);
  const rows = new Map<L, ChainMark>(), rank: ChainMark[] = ['none', 'inside', 'moves', 'selected'];
  for (const l of all) {
    if (!liveLink(l, groups)) continue;
    let row = l;
    for (let p = l.parent as L | null; p?.parent; p = p.parent as L | null) if (!p.expanded) row = p;
    const mark: ChainMark = !set.has(l) ? 'none' : row !== l ? 'inside' : chosen.has(l) ? 'selected' : 'moves';
    const was = rows.get(row);
    if (!was || rank.indexOf(mark) > rank.indexOf(was)) rows.set(row, mark);
  }
  return rows;
}

/**
 * A group taken apart (Ungroup): its layers that have no link of their own take the group's, so that they stay linked
 * with the layers the group was linked with; those linked already keep theirs. Before the group leaves the tree.
 */
export function ungroupLinks<L extends LinkNode>(g: L, all: L[]) {
  const id = liveLink(g, linkGroups(all));
  if (id) for (const c of g.children) if (!c.link) c.link = id;
}

/**
 * Copies of layers (a duplicate, layers copied into another document) with their links: copies of layers that were
 * linked with each other are linked with each other, in a new link group of their own (not with the layers they
 * were copied from); a link with a layer that was not copied with them is dropped. `pairs`: each layer and its copy
 * (a copied group's layers are taken too, the copy's children in the same order as the original's).
 */
export function relinkCopies<L extends LinkNode>(pairs: [L, L][], newId: () => number = uid) {
  const flat: [LinkNode, LinkNode][] = [];
  const walk = (s: LinkNode, c: LinkNode) => { flat.push([s, c]); s.children.forEach((sc, i) => { if (c.children[i]) walk(sc, c.children[i]); }); };
  for (const [s, c] of pairs) walk(s, c);
  const count = new Map<number, number>();
  for (const [s] of flat) if (s.link) count.set(s.link, (count.get(s.link) ?? 0) + 1);
  const fresh = new Map<number, number>();
  for (const [s, c] of flat) {
    if (!s.link || count.get(s.link)! < 2) { c.link = 0; continue; }
    let id = fresh.get(s.link);
    if (id === undefined) { id = newId(); fresh.set(s.link, id); }
    c.link = id;
  }
}
