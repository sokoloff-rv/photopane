import { describe, expect, it } from 'vitest';
import {
  snapMove, snapHints, snapPointTo, snapCornerTo, snapGuideTo, sideTargets, visibleBoxes, sceneObjects, nearestBoxes, unionBoxes, keepExtent,
  type Scene, type SnapNode,
} from '../../src/core/snapgeometry';

type Box = { x: number; y: number; w: number; h: number };
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const scene = (objects: Box[], o: Partial<Scene> = {}): Scene => ({ width: 1000, height: 800, guides: { v: [], h: [] }, objects, ...o });
/** A box moved as snapMove says. */
const moved = (m: Box, s: Scene, o: Parameters<typeof snapMove>[2]) => { const d = snapMove(m, s, o); return { ...m, x: m.x + d.dx, y: m.y + d.dy }; };
const T = 7;

/** The owner's collage: a big photo on the right, a small one at the bottom left; the top-left one is being placed. */
const BIG = box(577, 46, 1296, 986), BOTTOM = box(48, 561, 486, 471);
const collage = (): Scene => ({ width: 1920, height: 1080, guides: { v: [], h: [] }, objects: [BIG, BOTTOM] });

describe('snapMove: lines', () => {
  const A = box(100, 100, 200, 150);

  it('sticks an edge to an object\'s edge, one way', () => {
    expect(snapMove(box(103, 420, 80, 60), scene([A]), { tol: T })).toEqual({ dx: -3, dy: 0 });
    // its right edge to the object's right edge, its middle to the object's middle
    expect(snapMove(box(222, 420, 80, 60), scene([A]), { tol: T }).dx).toBe(-2);
    expect(snapMove(box(163, 420, 80, 60), scene([A]), { tol: T }).dx).toBe(-3);
  });

  it('sticks both ways at once, each to its own line', () => {
    expect(snapMove(box(103, 247, 80, 60), scene([A]), { tol: T })).toEqual({ dx: -3, dy: 3 });
  });

  it('reaches no further than the tolerance (which the caller takes from the zoom)', () => {
    const m = box(103, 247, 80, 60);
    expect(snapMove(m, scene([A]), { tol: 2 })).toEqual({ dx: 0, dy: 0 });
    expect(snapMove(m, scene([A]), { tol: 3 })).toEqual({ dx: -3, dy: 3 });
    // zoomed out to 25 %, 7 screen pixels are 28 of the picture's
    expect(snapMove(box(124, 420, 300, 60), scene([A]), { tol: 28 }).dx).toBe(-24);
    expect(snapMove(box(124, 420, 300, 60), scene([A]), { tol: T }).dx).toBe(0);
  });

  it('sticks to the canvas edges and middle and to guides', () => {
    const s = scene([], { guides: { v: [333], h: [77] } });
    expect(snapMove(box(4, 300, 80, 60), s, { tol: T }).dx).toBe(-4);
    expect(snapMove(box(917, 300, 80, 60), s, { tol: T }).dx).toBe(3);
    expect(snapMove(box(455, 300, 80, 60), s, { tol: T }).dx).toBe(5);
    expect(snapMove(box(330, 300, 80, 60), s, { tol: T }).dx).toBe(3);
    expect(snapMove(box(300, 80, 80, 60), s, { tol: T }).dy).toBe(-3);
  });

  it('takes the nearest line; of two equally near, a guide before the canvas, the canvas before an object', () => {
    // the left edge is 5 from the object's edge at 100 and 5 from the guide at 110
    expect(snapMove(box(105, 420, 80, 60), scene([A], { guides: { v: [110], h: [] } }), { tol: T }).dx).toBe(5);
    // 4 from the object, 5 from the guide: the object is nearer
    expect(snapMove(box(104, 420, 80, 60), scene([A], { guides: { v: [110], h: [] } }), { tol: T }).dx).toBe(-4);
    // 2.5 from the canvas edge and 2.5 from an object's edge at 5
    expect(snapMove(box(2.5, 420, 80, 60), scene([box(5, 100, 50, 50)]), { tol: T }).dx).toBe(-2.5);
  });

  it('like with like: an edge sticks to another object\'s edge, a middle to its middle, never one to the other', () => {
    // the box's left edge 4 from A's middle (200): no place
    expect(snapMove(box(196, 420, 80, 60), scene([A]), { tol: T })).toEqual({ dx: 0, dy: 0 });
    expect(snapHints(box(200, 420, 80, 60), scene([A]), { eps: 0.5 }).lines).toEqual([]);
    // the box's middle 4 from A's left edge (100): no place
    expect(snapMove(box(64, 420, 80, 60), scene([A]), { tol: T })).toEqual({ dx: 0, dy: 0 });
    expect(snapHints(box(60, 420, 80, 60), scene([A]), { eps: 0.5 }).lines).toEqual([]);
    // middle to middle still
    expect(snapHints(box(160, 420, 80, 60), scene([A]), { eps: 0.5 }).lines).toEqual([{ x: 200, from: 100, to: 480 }]);
    // the canvas's middle and a guide take an edge and a middle alike
    expect(snapMove(box(497, 420, 80, 60), scene([A]), { tol: T }).dx).toBe(3);
    expect(snapMove(box(457, 420, 80, 60), scene([A]), { tol: T }).dx).toBe(3);
    const g = scene([A], { guides: { v: [650], h: [] } });
    expect(snapMove(box(653, 420, 80, 60), g, { tol: T }).dx).toBe(-3);
    expect(snapMove(box(613, 420, 80, 60), g, { tol: T }).dx).toBe(-3);
  });

  it('changes nothing with nothing near', () => {
    const m = box(613, 233, 80, 60);
    expect(snapMove(m, scene([]), { tol: T, gaps: true })).toEqual({ dx: 0, dy: 0 });
    expect(snapHints(m, scene([]), { eps: 0.5, gaps: true })).toEqual({ lines: [], gaps: [] });
    expect(snapMove(m, scene([A]), { tol: T, gaps: true })).toEqual({ dx: 0, dy: 0 });
  });

  it('does not move the way that is held still (a drag with Shift)', () => {
    const m = box(103, 247, 80, 60);
    expect(snapMove(m, scene([A]), { tol: T, x: false })).toEqual({ dx: 0, dy: 3 });
    expect(snapMove(m, scene([A]), { tol: T, y: false })).toEqual({ dx: -3, dy: 0 });
    // and no line is shown that way
    const h = snapHints(box(100, 250, 80, 60), scene([A]), { eps: 0.5, x: [] });
    expect(h.lines).toEqual([{ y: 250, from: 100, to: 300 }]);
  });
});

describe('snapMove: equal gaps', () => {
  it('between two neighbours: the same gap to each', () => {
    const A = box(100, 100, 100, 100), C = box(400, 100, 100, 100), s = scene([A, C]);
    const m = box(266, 120, 60, 60);
    expect(snapMove(m, s, { tol: T, gaps: true }).dx).toBe(4);
    expect(snapMove(m, s, { tol: T }).dx).toBe(0);
    const h = snapHints(box(270, 120, 60, 60), s, { eps: 0.5, gaps: true });
    expect(h.gaps).toEqual([{ axis: 'x', from: 200, to: 270, at: 150 }, { axis: 'x', from: 330, to: 400, at: 150 }]);
    // (its middle is level with theirs)
    expect(h.lines).toEqual([{ y: 150, from: 100, to: 500 }]);
  });

  it('at the end of a row: the spacing of the objects before it', () => {
    const A = box(100, 100, 100, 100), B = box(230, 100, 100, 100), s = scene([A, B]);
    expect(snapMove(box(365, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(-5);
    expect(snapMove(box(365, 100, 100, 100), s, { tol: T }).dx).toBe(0);
    // and before the row
    expect(snapMove(box(-33, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(3);
    const h = snapHints(box(360, 100, 100, 100), s, { eps: 0.5, gaps: true });
    expect(h.gaps).toEqual([{ axis: 'x', from: 330, to: 360, at: 150 }, { axis: 'x', from: 200, to: 230, at: 150 }]);
    expect(h.lines).toEqual([{ y: 100, from: 100, to: 460 }, { y: 200, from: 100, to: 460 }]);
  });

  it('a gap from the other way: the owner\'s collage sticks by its left edge and at an equal gap above the photo below', () => {
    const m = box(50, 51, 486, 470);
    // (the big photo's top, 5 away, is a line; the equal gap is 3 away and nearer)
    expect(snapMove(m, collage(), { tol: T, gaps: true })).toEqual({ dx: -2, dy: -3 });
    expect(snapMove(m, collage(), { tol: T })).toEqual({ dx: -2, dy: -5 });
    const h = snapHints(box(48, 48, 486, 470), collage(), { eps: 0.5, gaps: true });
    expect(h.lines).toEqual([{ x: 48, from: 48, to: 1032 }, { x: 534, from: 48, to: 1032 }]);
    expect(h.gaps).toEqual([
      // its gap to the big photo, the gap of the photo below to the big photo, its gap to the photo below
      { axis: 'x', from: 534, to: 577, at: 283 },
      { axis: 'x', from: 534, to: 577, at: 796.5 },
      { axis: 'y', from: 518, to: 561, at: 291 },
    ]);
  });

  it('the owner\'s collage, by its top: level with the big photo and by its left edge at once', () => {
    const m = box(50, 44, 486, 470);
    expect(snapMove(m, collage(), { tol: T, gaps: true })).toEqual({ dx: -2, dy: 2 });
    const h = snapHints(box(48, 46, 486, 470), collage(), { eps: 0.5, gaps: true });
    expect(h.lines).toEqual([{ x: 48, from: 46, to: 1032 }, { x: 534, from: 46, to: 1032 }, { y: 46, from: 48, to: 1873 }]);
  });

  it('takes whichever is nearer, a line or a gap; a line when they are equally near', () => {
    const A = box(100, 100, 100, 100), B = box(230, 100, 100, 100);
    // the gap's place is at 360; a guide at 364: from 363 the guide is nearer, from 361 the gap, from 362 the guide
    const s = scene([A, B], { guides: { v: [364], h: [] } });
    expect(snapMove(box(363, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(1);
    expect(snapMove(box(361, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(-1);
    expect(snapMove(box(362, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(2);
  });

  it('ignores objects that do not face the box', () => {
    const A = box(100, 100, 100, 100), C = box(400, 300, 100, 100);
    // (C is lower than the box: there is nothing to stand between)
    expect(snapMove(box(266, 120, 60, 60), scene([A, C]), { tol: T, gaps: true }).dx).toBe(0);
  });

  it('an object in between hides the pair behind it: only the gaps of the box\'s own neighbours are offered', () => {
    const A = box(100, 100, 100, 100), X = box(260, 100, 40, 100), C = box(400, 100, 100, 100), s = scene([A, X, C]);
    // after C: its gap to X (100) is offered
    expect(snapMove(box(603, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(-3);
    // not the distance from A to C (200), with X between them
    expect(snapMove(box(697, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(0);
    // nor the gap from A to X (60): X is not the box's neighbour
    expect(snapMove(box(563, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(0);
  });

  it('does not count the gap a pair has through the place of the box itself', () => {
    // A and C are 300 apart with the box between them, and T stands above the box: 298 above it. The box's gap to T
    // is not offered the 300 "between A and C", which is the room the box itself stands in.
    const A = box(100, 400, 100, 100), C = box(500, 400, 100, 100), top = box(300, -10, 100, 100);
    expect(snapMove(box(320, 388, 60, 100), scene([A, C, top]), { tol: T, gaps: true })).toEqual({ dx: 0, dy: 0 });
    // (with the box elsewhere that gap is there, and is offered: put after C, 300 from it)
    expect(snapMove(box(898, 400, 60, 100), scene([A, C]), { tol: T, gaps: true }).dx).toBe(2);
  });

  it('objects that touch or overlap have no gap', () => {
    const A = box(100, 100, 100, 100), B = box(200, 100, 100, 100), s = scene([A, B]);
    expect(snapMove(box(303, 300, 100, 100), s, { tol: T, gaps: true }).dx).toBe(-3);   // a line (B's right edge), nothing else
    expect(snapHints(box(300, 300, 100, 100), s, { eps: 0.5, gaps: true }).gaps).toEqual([]);
  });
});

describe('snapMove: equal margins', () => {
  const A = box(40, 40, 300, 300);

  it('as far from a canvas edge as a neighbour is from one', () => {
    const s = scene([A]);
    // the right margin sticks at 40, as A's left and top margins are
    expect(snapMove(box(756, 40, 200, 200), s, { tol: T, gaps: true }).dx).toBe(4);
    expect(snapMove(box(756, 40, 200, 200), s, { tol: T }).dx).toBe(0);
    const h = snapHints(box(760, 40, 200, 200), s, { eps: 0.5, gaps: true });
    expect(h.gaps).toEqual([{ axis: 'x', from: 960, to: 1000, at: 140 }, { axis: 'x', from: 0, to: 40, at: 190 }]);
    expect(h.lines).toEqual([{ y: 40, from: 40, to: 960 }]);
  });

  it('a margin never sticks to a gap between objects, nor a gap to a margin', () => {
    const B = box(370, 40, 100, 300), s = scene([A, B]);   // A and B are 30 apart, their margins are 40
    // the box's gap to B: offered 30, not 40
    expect(snapMove(box(513, 40, 100, 300), s, { tol: 4, gaps: true }).dx).toBe(0);
    expect(snapMove(box(502, 40, 100, 300), s, { tol: 4, gaps: true }).dx).toBe(-2);
    // its right margin: offered 40, not 30
    expect(snapMove(box(873, 40, 100, 300), s, { tol: 4, gaps: true }).dx).toBe(0);
    expect(snapMove(box(862, 40, 100, 300), s, { tol: 4, gaps: true }).dx).toBe(-2);
  });

  it('only along the same way: a neighbour\'s distance to the top edge is no margin for the box\'s left side', () => {
    // B stands 60 under the top edge and 30 from the right one; the box, left of it, is offered 30 from the left edge, not 60
    const B = box(130, 60, 40, 40), s: Scene = { width: 200, height: 120, guides: { v: [], h: [] }, objects: [B] };
    expect(snapMove(box(57, 70, 30, 40), s, { tol: T, gaps: true }).dx).toBe(0);
    expect(snapMove(box(33, 70, 30, 40), s, { tol: T, gaps: true }).dx).toBe(-3);
  });

  it('a row is set evenly between the canvas edges: the margin of its far end is offered to the box at its other end', () => {
    // A (40 from the left edge), B, then the box: B hides A from it, yet A's margin is the row's
    const s = scene([A, box(370, 40, 100, 300)]);
    expect(snapMove(box(862, 40, 100, 300), s, { tol: 4, gaps: true }).dx).toBe(-2);
    const h = snapHints(box(860, 40, 100, 300), s, { eps: 0.5, gaps: true, y: [] });
    expect(h.gaps).toEqual([{ axis: 'x', from: 960, to: 1000, at: 190 }, { axis: 'x', from: 0, to: 40, at: 190 }]);
  });

  it('is not offered to a box that does not face the edge', () => {
    const m = box(756, 100, 200, 250);
    expect(snapMove(m, scene([A]), { tol: T, gaps: true }).dx).toBe(4);
    // B reaches further right than the box, beside it: the box no longer faces the canvas edge
    expect(snapMove(m, scene([A, box(910, 300, 55, 60)]), { tol: T, gaps: true }).dx).toBe(0);
  });

  it('is not shown where a line already explains the place', () => {
    // level with A's top: the top margin (40, as A's) needs no mark
    const h = snapHints(box(500, 40, 200, 200), scene([A]), { eps: 0.5, gaps: true });
    expect(h.lines).toEqual([{ x: 500, from: 0, to: 800 }, { y: 40, from: 40, to: 700 }]);
    expect(h.gaps).toEqual([]);
  });
});

describe('snapMove: margins come last, and only what still holds where the box ends up is kept', () => {
  // The owner's real collage: margins of 48 on the left, top and bottom, 47 on the right (1920 − 1873).
  it('a margin a pixel beside a line is no place of its own: from either side the box ends in line', () => {
    const at = (x: number) => moved(box(x, 150, 486, 470), collage(), { tol: T, gaps: true, whole: true }).x;
    // (its left edge in line with the photo below at 48; its left margin as the big photo's right one would be 47)
    for (let x = 41; x <= 55; x++) expect(at(x)).toBe(48);
    expect(snapHints(box(48, 150, 486, 470), collage(), { eps: 0.5, gaps: true }).lines).toContainEqual({ x: 48, from: 150, to: 1032 });
    // a margin with nothing near it still sticks
    const s: Scene = { width: 1000, height: 400, guides: { v: [], h: [] }, objects: [box(40, 100, 100, 100)] };
    expect(snapMove(box(756, 150, 200, 100), s, { tol: T, gaps: true }).dx).toBe(4);
  });

  it('a margin is offered to a handle only where no line or gap is within reach', () => {
    const near = sideTargets(box(44, 150, 486, 470), 'x', 'min', collage(), { tol: T, gaps: true });
    expect(near).toContain(48);
    expect(near).not.toContain(47);
  });

  it('a gap or a margin that no longer holds where the box lands gives way to the line', () => {
    // the box overlaps the big object by 6: it is still taken for a neighbour from 7 away, whose margin (47) is 3
    // away; at 47 the box overlaps it by 9 and no neighbour is left to explain the place
    const s: Scene = { width: 1000, height: 400, guides: { v: [], h: [] }, objects: [box(500, 0, 453, 400), box(60, 100, 100, 100)] };
    const m = box(44, 100, 462, 200);
    const d = snapMove(m, s, { tol: T, gaps: true, whole: true });
    // (its right edge on the big object's left edge, 6 away)
    expect(d).toEqual({ dx: -6, dy: 0 });
    expect(snapHints(moved(m, s, { tol: T, gaps: true, whole: true }), s, { eps: 0.5, gaps: true }).lines).toContainEqual({ x: 500, from: 0, to: 400 });
  });

  it('on whole pixels, the middle of an odd room is no place (its gaps would be 22 and 21)', () => {
    const A = box(100, 100, 100, 100), B = box(343, 100, 100, 100), s = scene([A, B]);
    expect(snapMove(box(225, 100, 100, 100), s, { tol: T, gaps: true, whole: true }).dx).toBe(0);
    expect(snapHints(box(222, 100, 100, 100), s, { eps: 0.5, gaps: true }).gaps).toEqual([]);
    // (exact, not on whole pixels, it is the middle: 21.5 each way)
    expect(snapMove(box(225, 100, 100, 100), s, { tol: T, gaps: true }).dx).toBe(-3.5);
    // an even room is
    expect(snapMove(box(225, 100, 100, 100), scene([A, box(344, 100, 100, 100)]), { tol: T, gaps: true, whole: true }).dx).toBe(-3);
  });

  it('never jumps back: a gap that does not hold where the box lands makes way for the nearest place that does', () => {
    // the box (top at 24) reaches 2 px across over the object below its right part; once its top sticks a little
    // higher, an equal gap found from where it was no longer holds: its x is looked at again from where it lands, and
    // the nearest place that holds there is taken (not a line further back, which made it jump 4 px against the pointer)
    const s: Scene = { width: 743, height: 641, guides: { v: [], h: [] }, objects: [box(51, 3, 182, 194), box(253, 219, 159, 169), box(51, 430, 159, 166), box(253, 430, 195, 169)] };
    const xs = [277, 276, 275, 274, 273].map(x => moved(box(x, 24, 159, 197), s, { tol: T, gaps: true, whole: true }).x);
    for (let i = 1; i < xs.length; i++) expect(xs[i], xs.join()).toBeLessThanOrEqual(xs[i - 1]);
  });

  it('a gap that stops holding once the other way sticks refuses only gaps at its shift, not a margin that holds there', () => {
    // At y 460/461 the object at 186,272 still faces the box by a pixel or two and gives an equal gap at the same shift
    // as the left margin of 25 (the object at 365 is 25 from the right edge); the top sticking to 462 takes that
    // neighbour away. The margin still holds there: the box sticks to it from every place near it, not only from some
    // (it fell off it at 20 and 22 and stuck again at 18, a flicker as it was dragged slowly towards it).
    const s: Scene = { width: 563, height: 785, guides: { v: [], h: [] }, objects: [box(233, 251, 170, 57), box(498, 143, 51, 184), box(365, 487, 173, 41), box(370, 265, 107, 162), box(186, 272, 95, 190)] };
    const o = { tol: T, gaps: true, whole: true };
    for (let x = 18; x <= 24; x++) for (const y of [460, 461, 462]) expect(moved(box(x, y, 101, 42), s, o), `${x},${y}`).toEqual(box(25, 462, 101, 42));
    // and the hints say why: the box's left margin and the other object's right one, both 25 wide
    const h = snapHints(box(25, 462, 101, 42), s, { eps: 0.5, gaps: true });
    expect(h.gaps.filter(g => g.axis === 'x').map(g => g.to - g.from)).toEqual([25, 25]);
  });
});

describe('snapHints', () => {
  it('marks one gap of other objects for each width the box\'s own equal gaps have', () => {
    // to the left of the box: P1 15 away (as P1 is from Q1) and P2 126 away (as P2 is from Q3, under it)
    const P1 = box(185, 0, 100, 100), Q1 = box(70, 0, 100, 100), P2 = box(100, 100, 74, 100), Q3 = box(100, 326, 74, 50);
    const h = snapHints(box(300, 0, 100, 200), scene([P1, Q1, P2, Q3]), { eps: 0.5, gaps: true });
    const widths = h.gaps.map(g => g.to - g.from).sort((a, b) => a - b);
    expect(widths).toEqual([15, 15, 126, 126]);
    expect(h.gaps).toContainEqual({ axis: 'y', from: 200, to: 326, at: 137 });
  });

  it('counts a line half a pixel off as held for what is kept on whole pixels, not otherwise', () => {
    // an odd width: its middle is at 150.5 with its left edge at 100
    const A = box(100, 100, 101, 100), m = box(120, 300, 60, 60);   // the box's middle is at 150
    expect(snapHints(m, scene([A]), { eps: 0.5 }).lines).toEqual([{ x: 150.5, from: 100, to: 360 }]);
    expect(snapHints(m, scene([A]), { eps: 0.01 }).lines).toEqual([]);
  });

  it('shows at most two lines each way, the edges before the middle', () => {
    const A = box(100, 100, 200, 100);
    const h = snapHints(box(100, 300, 200, 50), scene([A]), { eps: 0.5 });
    expect(h.lines).toEqual([{ x: 100, from: 100, to: 350 }, { x: 300, from: 100, to: 350 }]);
  });

  it('draws one line across all the objects that share it', () => {
    const h = snapHints(box(100, 500, 50, 50), scene([box(100, 100, 80, 50), box(100, 300, 30, 50)]), { eps: 0.5, y: [] });
    expect(h.lines).toEqual([{ x: 100, from: 100, to: 550 }]);
  });

  it('looks only at the sides asked for (an edge dragged)', () => {
    const A = box(100, 100, 200, 100);
    const h = snapHints(box(100, 300, 200, 50), scene([A]), { eps: 0.5, x: ['max'], y: [] });
    expect(h.lines).toEqual([{ x: 300, from: 100, to: 350 }]);
  });
});

describe('snapPointTo, sideTargets', () => {
  it('a point sticks to lines, each way on its own', () => {
    const s = scene([box(100, 100, 200, 150)], { guides: { v: [], h: [400] } });
    expect(snapPointTo(297, 396, s, T)).toEqual({ x: 300, y: 400 });
    expect(snapPointTo(297, 380, s, T)).toEqual({ x: 300, y: 380 });
    expect(snapPointTo(280, 380, s, T)).toEqual({ x: 280, y: 380 });
  });

  it('a point is taken for an edge: objects\' middles only when asked (a guide)', () => {
    const s = scene([box(100, 100, 200, 150)]);
    expect(snapPointTo(203, 178, s, T)).toEqual({ x: 203, y: 178 });
    expect(snapPointTo(203, 178, s, T, true)).toEqual({ x: 200, y: 175 });
    // the canvas's middle either way
    expect(snapPointTo(503, 397, s, T)).toEqual({ x: 500, y: 400 });
  });

  it('an edge dragged is offered the lines and the places where its gap equals another', () => {
    const A = box(100, 100, 100, 100), C = box(400, 100, 100, 100), s = scene([A, C]);
    const m = box(250, 100, 60, 100);   // 50 from A
    const lines = sideTargets(m, 'x', 'max', s, { tol: T });
    expect(lines).toContain(400);
    expect(lines).not.toContain(350);
    // (an edge, not an object's middle)
    expect(lines).toContain(500);
    expect(lines).not.toContain(450);
    // its right edge 50 from C, as its left edge is from A
    expect(sideTargets(m, 'x', 'max', s, { tol: T, gaps: true })).toContain(350);
    // (not when the other side moves too, as from the centre)
    expect(sideTargets(m, 'x', 'max', s, { tol: T, gaps: true, own: false })).not.toContain(350);
    // the left edge: 40 from A would equal nothing; 50 from A, as the right edge is from… nothing yet (it is 90 from C)
    expect(sideTargets(m, 'x', 'min', s, { tol: T, gaps: true })).toContain(290);
    // a row's spacing: B is 30 after A, the box's left edge is offered 30 after B
    const row = scene([A, box(230, 100, 100, 100)]);
    expect(sideTargets(box(365, 100, 100, 100), 'x', 'min', row, { tol: T, gaps: true, own: false })).toContain(360);
  });

  it('scaled around a point off its other side, an edge is offered the place where both sides\' gaps come out equal', () => {
    // what shows is 179.25…417 wide, scaled around 100 (its part from 100 on is hidden): the size changed 1.6 ÷ 1.585
    // times takes its sides to 180 and 420, 180 from either edge of a picture 600 wide
    const s = scene([], { width: 600 }), m = box(179.25, 100, 237.75, 100);
    const near = (list: number[], v: number) => list.some(x => Math.abs(x - v) < 1e-9);
    expect(near(sideTargets(m, 'x', 'max', s, { tol: T, gaps: true, anchor: 100 }), 420)).toBe(true);
    expect(near(sideTargets(m, 'x', 'max', s, { tol: T, gaps: true }), 420.75)).toBe(true);
    // the same from the other side, and between two objects
    expect(near(sideTargets(box(183, 100, 237.75, 100), 'x', 'min', s, { tol: T, gaps: true, anchor: 500 }), 180)).toBe(true);
    const between = scene([box(0, 100, 40, 100), box(560, 100, 40, 100)], { width: 600 });
    expect(near(sideTargets(m, 'x', 'max', between, { tol: T, gaps: true, anchor: 100 }), 420)).toBe(true);
    // its other side on the point: that side stays
    expect(sideTargets(box(180, 100, 237, 100), 'x', 'max', s, { tol: T, gaps: true, anchor: 180 })).toContain(420);
  });
});

describe('fuzz: what the box does is what the hints say', () => {
  /** A small seeded generator (mulberry32), so a failure can be replayed. */
  const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const near = (a: number, b: number, e: number) => Math.abs(a - b) <= e + 1e-6;

  for (const whole of [true, false]) it(whole ? 'on whole pixels' : 'exact', () => {
    const r = rng(whole ? 1149927 : 92), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
    const eps = whole ? 0.5 : 0.01, put = (v: number) => (whole ? Math.round(v) : v);
    let moves = 0, byGap = 0;
    for (let k = 0; k < 4000; k++) {
      const W = int(300, 1200), H = int(300, 900);
      // a tidy layout (no overlaps, as a collage) or any boxes at all
      const tidy = r() < 0.6, objects: Box[] = [];
      for (let n = int(1, 10), tries = 0; objects.length < n && tries < 200; tries++) {
        const o = box(int(-20, W - 10), int(-20, H - 10), int(5, 300), int(5, 300));
        if (tidy && objects.some(q => q.x < o.x + o.w && o.x < q.x + q.w && q.y < o.y + o.h && o.y < q.y + q.h)) continue;
        objects.push(o);
      }
      const guides = { v: r() < 0.3 ? [int(0, W)] : [], h: r() < 0.3 ? [int(0, H)] : [] };
      const s: Scene = { width: W, height: H, guides, objects };
      const m = box(int(-50, W), int(-50, H), int(5, 400), int(5, 400));
      const tol = int(2, 28), fx = r() > 0.1, fy = r() > 0.1;
      const o = { tol, gaps: true, whole, x: fx, y: fy };
      const d = snapMove(m, s, o);
      const where = JSON.stringify({ k, s, m, o, d });
      expect(Number.isFinite(d.dx) && Number.isFinite(d.dy), where).toBe(true);
      // (on whole pixels, the shift puts the box on one: half a pixel more at most)
      const reach = tol + (whole ? 0.5 : 0) + 1e-6;
      expect(Math.abs(d.dx) <= reach && Math.abs(d.dy) <= reach, where).toBe(true);
      if (whole) expect(Number.isInteger(m.x + d.dx) && Number.isInteger(m.y + d.dy), where).toBe(true);
      if (!fx) expect(d.dx, where).toBe(0);
      if (!fy) expect(d.dy, where).toBe(0);
      const at = { ...m, x: put(m.x + d.dx), y: put(m.y + d.dy) };
      const h = snapHints(at, s, { eps, gaps: true, x: fx ? undefined : [], y: fy ? undefined : [] });
      for (const ax of ['x', 'y'] as const) {
        const a0 = at[ax], a1 = a0 + (ax === 'x' ? at.w : at.h);
        // every line shown is true: an edge or the middle of the box lies on it
        for (const l of h.lines) {
          const v = l[ax];
          if (v === undefined) continue;
          expect([a0, (a0 + a1) / 2, a1].some(e => near(e, v, eps)), where).toBe(true);
        }
        // moved this way: a line or a gap this way says why
        if (at[ax] !== m[ax]) {
          moves++;
          const line = h.lines.some(l => l[ax] !== undefined), gap = h.gaps.some(g => g.axis === ax);
          if (!line) byGap++;
          expect(line || gap, where).toBe(true);
        }
      }
      // every gap marked is a real gap, and has at least one other drawn as wide (whole pixels on whole pixels)
      for (const g of h.gaps) {
        const w = g.to - g.from;
        expect(Number.isFinite(w) && w >= 1 - 1e-6, where).toBe(true);
        if (whole) expect(near(w, Math.round(w), 1e-6), where).toBe(true);
        expect(h.gaps.filter(x => x !== g && near(x.to - x.from, w, 1e-6)).length, where).toBeGreaterThan(0);
      }
      // snapped again where it lies, it stays
      const again = snapMove(at, s, o);
      expect(put(at.x + again.dx) === at.x && put(at.y + again.dy) === at.y, where).toBe(true);
    }
    // (the scenes did make it stick, by gaps too)
    expect(moves).toBeGreaterThan(1000);
    expect(byGap).toBeGreaterThan(20);
  });

  it('a box dragged straight on never goes back against the pointer', () => {
    const r = rng(20261211), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
    let steps = 0;
    for (let k = 0; k < 500; k++) {
      // a collage: a grid of photos with gaps, a few cells left out or a little off, some sizes uneven
      const W = int(400, 1600), H = int(400, 1000), objects: Box[] = [];
      const cols = int(2, 4), rows = int(1, 3), gap = int(5, 50), cw = int(80, 250), ch = int(60, 200), x0 = int(0, 60), y0 = int(0, 60);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        if (r() > 0.85) continue;
        const nudge = () => (r() < 0.2 ? int(-3, 3) : 0);
        objects.push(box(x0 + i * (cw + gap) + nudge(), y0 + j * (ch + gap) + nudge(), cw + (r() < 0.3 ? int(-40, 40) : 0), ch + (r() < 0.3 ? int(-30, 30) : 0)));
      }
      if (!objects.length) continue;
      // one of the photos is moved about its place (taken out of the scene, mostly)
      const i = int(0, objects.length - 1), m = objects[i];
      if (r() < 0.7) objects.splice(i, 1);
      const s: Scene = { width: W, height: H, guides: { v: [], h: [] }, objects };
      const zoom = [0.25, 0.5, 1, 2, 4][int(0, 4)], o = { tol: 7 / zoom, gaps: true, whole: true };
      const ax = r() < 0.5 ? 'x' as const : 'y' as const, dir = r() < 0.5 ? -1 : 1;
      const off = { x: int(-30, 30), y: int(-30, 30) };
      off[ax] = -dir * int(20, 60);
      // the pointer a screen pixel at a time, the box on whole pixels as the Move tool puts it
      let last: number | null = null;
      for (let j = 0, n = Math.round(80 * Math.min(zoom, 2)); j <= n; j++) {
        const b = { ...m, x: m.x + off.x, y: m.y + off.y };
        b[ax] += Math.round(j / zoom * dir);
        const d = snapMove(b, s, o), at = b[ax] + Math.round(ax === 'x' ? d.dx : d.dy);
        if (last !== null) expect((at - last) * dir >= 0, JSON.stringify({ k, s, m, off, ax, dir, j, o, at, last })).toBe(true);
        last = at;
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(20000);
  }, 30000);

  it('a box dragged slowly among loose objects, free both ways, sticks no further than it may and never without a hint', () => {
    // (scattered objects of any size: here a gap that stops holding once the other way sticks is common, and what
    // is put aside for it must not leave the box anywhere unexplained)
    const r = rng(1149927 + 2), int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
    let steps = 0, moves = 0;
    for (let k = 0; k < 150; k++) {
      const W = int(400, 1200), H = int(300, 900), objects: Box[] = [];
      for (let n = int(2, 10); objects.length < n;) objects.push(box(int(0, W - 20), int(0, H - 20), int(20, 200), int(20, 200)));
      const s: Scene = { width: W, height: H, guides: { v: [], h: [] }, objects };
      const o = { tol: T, gaps: true, whole: true };
      const w = int(20, 200), h = int(20, 200), ax = r() < 0.5 ? 'x' as const : 'y' as const, y0 = int(0, H - h), x0 = int(0, W - w);
      for (let j = -10; j < (ax === 'x' ? W : H); j += 2) {
        const m = ax === 'x' ? box(j, y0, w, h) : box(x0, j, w, h);
        const d = snapMove(m, s, o), where = JSON.stringify({ k, s, m, d });
        expect(Math.abs(d.dx) <= T + 0.5 + 1e-6 && Math.abs(d.dy) <= T + 0.5 + 1e-6, where).toBe(true);
        const at = { ...m, x: m.x + d.dx, y: m.y + d.dy };
        const hints = snapHints(at, s, { eps: 0.5, gaps: true });
        for (const a of ['x', 'y'] as const) if (at[a] !== m[a]) {
          moves++;
          expect(hints.lines.some(l => l[a] !== undefined) || hints.gaps.some(g => g.axis === a), where).toBe(true);
        }
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(20000);
    expect(moves).toBeGreaterThan(5000);
  }, 30000);
});

describe('many objects', () => {
  it('500 boxes take little time a step', () => {
    const objects: Box[] = [];
    for (let i = 0; i < 500; i++) objects.push(box(20 + (i % 25) * 120, 20 + Math.floor(i / 25) * 90, 100, 70));
    const s: Scene = { width: 3100, height: 1900, guides: { v: [1500], h: [900] }, objects };
    snapMove(box(1333, 777, 100, 70), s, { tol: T, gaps: true });   // (the scene is prepared once)
    const t0 = performance.now();
    const n = 200;
    for (let i = 0; i < n; i++) {
      const m = box(1300 + i, 700 + (i % 37), 100, 70);
      const d = snapMove(m, s, { tol: T, gaps: true });
      snapHints({ ...m, x: m.x + d.dx, y: m.y + d.dy }, s, { eps: 0.5, gaps: true });
    }
    // (well under a millisecond here; generous, for a busy machine)
    const each = (performance.now() - t0) / n;
    expect(each).toBeLessThan(50);
    // and it still finds the grid's spacing: a box put after the last one of a row sticks 20 after it
    const last = objects[24];
    expect(moved(box(last.x + last.w + 23, last.y, 100, 70), s, { tol: T, gaps: true }).x).toBe(last.x + last.w + 20);
  });

  it('keeps the nearest when there are too many', () => {
    const objects = [box(0, 0, 10, 10), box(500, 0, 10, 10), box(100, 0, 10, 10), box(300, 0, 10, 10)];
    expect(nearestBoxes(objects, box(90, 0, 5, 5), 2)).toEqual([objects[2], objects[0]]);
    expect(nearestBoxes(objects, box(90, 0, 5, 5), 10)).toEqual(objects);
  });
});

/* ---------------- what counts as an object ---------------- */

interface N extends SnapNode<N> { name: string; box: Box | null; mask?: Box | null }
const layer = (name: string, b: Box | null, o: Partial<N> = {}): N => ({ name, box: b, visible: true, opacity: 1, clipped: false, isGroup: false, children: [], ...o });
const group = (name: string, children: N[], o: Partial<N> = {}): N => ({ name, box: null, visible: true, opacity: 1, clipped: false, isGroup: true, children, ...o });
const sources = (moving: string[]) => ({ own: (l: N) => l.box, groupCut: (g: N) => g.mask, moving: (l: N) => moving.includes(l.name) });
/** What stays and what moves. */
const boxes = (top: N[], moving: string[] = []) => { const r = visibleBoxes<N>(top, sources(moving)); return { fixed: r.fixed, moved: r.moved }; };

describe('visibleBoxes', () => {
  const frame = box(48, 48, 486, 470), photo = box(11, 35, 543, 543);

  it('a layer with others clipped to it is one object, as large as the layer itself', () => {
    const top = [layer('bg', box(0, 0, 1920, 1080)), layer('frame', frame), layer('photo', photo, { clipped: true })];
    expect(boxes(top)).toEqual({ fixed: [box(0, 0, 1920, 1080), frame], moved: [] });
  });

  it('moved together (linked), they move as that one object: the photo\'s hidden edges do not count', () => {
    const top = [layer('frame', frame), layer('photo', photo, { clipped: true }), layer('other', box(600, 0, 10, 10))];
    expect(boxes(top, ['frame', 'photo'])).toEqual({ fixed: [box(600, 0, 10, 10)], moved: [frame] });
    // the frame alone: the same box (the photo stays, and shows within the frame wherever that goes)
    expect(boxes(top, ['frame'])).toEqual({ fixed: [box(600, 0, 10, 10)], moved: [frame] });
  });

  it('a clipped layer moved alone counts by its own whole box, and its frame is something to stick to', () => {
    const top = [layer('frame', frame), layer('photo', photo, { clipped: true })];
    expect(boxes(top, ['photo'])).toEqual({ fixed: [frame], moved: [photo] });
  });

  it('a clipped layer moved alone is set against its frame only: the frame is told apart from the other objects', () => {
    const other = box(600, 0, 100, 100), top = [layer('frame', frame), layer('photo', photo, { clipped: true }), layer('other', other)];
    const all = (moving: string[]) => visibleBoxes<N>(top, sources(moving));
    expect(all(['photo'])).toEqual({ fixed: [frame, other], moved: [photo], frames: [frame], clipsOnly: true });
    // with anything else moved along, the other objects count as usual
    expect(all(['photo', 'other']).clipsOnly).toBe(false);
    expect(all(['frame', 'photo']).clipsOnly).toBe(false);
    expect(all([]).clipsOnly).toBe(false);
    // two photos in two frames, each moved alone within its own
    const second = box(700, 300, 100, 100);
    const two = [...top, layer('second', second), layer('second photo', box(690, 290, 130, 130), { clipped: true })];
    expect(visibleBoxes<N>(two, sources(['photo', 'second photo']))).toMatchObject({ frames: [frame, second], clipsOnly: true });
    // a frame in a group with a mask: cut by it, as the group's objects are
    const g = group('g', [layer('frame', frame), layer('photo', photo, { clipped: true })], { mask: box(0, 0, 300, 300) });
    expect(visibleBoxes<N>([g], sources(['photo']))).toMatchObject({ frames: [box(48, 48, 252, 252)], clipsOnly: true });
  });

  // (the clipped group stays: what moved inside it was not looked for, and a Move drag stuck to nothing)
  it('a layer moved inside a clipped group that stays is slid within the frame the group is clipped to', () => {
    const kid = box(80, 60, 50, 40), still = box(300, 300, 10, 10);
    const top = [layer('frame', frame), group('g', [layer('kid', kid), layer('still', still)], { clipped: true })];
    expect(visibleBoxes<N>(top, sources(['kid']))).toEqual({ fixed: [frame], moved: [kid], frames: [frame], clipsOnly: true });
    // nothing moved: as before, the frame is the one object
    expect(visibleBoxes<N>(top, sources([]))).toEqual({ fixed: [frame], moved: [], frames: [], clipsOnly: false });
    // the group's mask stays in place: the layer is not cut by it
    const masked = [layer('frame', frame), group('g', [layer('kid', kid)], { clipped: true, mask: box(0, 0, 100, 100) })];
    expect(visibleBoxes<N>(masked, sources(['kid'])).moved).toEqual([kid]);
  });

  it('hidden layers, layers at zero opacity and empty ones are no objects; a hidden layer hides what is clipped to it', () => {
    const top = [
      layer('hidden', box(0, 0, 10, 10), { visible: false }), layer('on hidden', box(0, 0, 5, 5), { clipped: true }),
      layer('clear', box(20, 0, 10, 10), { opacity: 0 }),
      layer('empty', null),
      layer('seen', box(40, 0, 10, 10)), layer('hidden clip', box(0, 0, 500, 500), { clipped: true, visible: false }),
    ];
    expect(boxes(top)).toEqual({ fixed: [box(40, 0, 10, 10)], moved: [] });
    expect(boxes(top, ['on hidden', 'hidden clip'])).toEqual({ fixed: [box(40, 0, 10, 10)], moved: [] });
  });

  it('a layer whose fill is transparent is no object unless it has effects; its fill hides what is clipped to it', () => {
    const fx = ['styled'];
    const src = (moving: string[] = []) => ({ ...sources(moving), styled: (l: N) => fx.includes(l.name) });
    const top = [
      layer('clear fill', box(180, 80, 50, 100), { fillOpacity: 0 }), layer('on clear', box(170, 70, 80, 120), { clipped: true }),
      layer('styled', box(300, 0, 20, 20), { fillOpacity: 0 }),
      layer('faint', box(400, 0, 20, 20), { fillOpacity: 0.1 }),
      group('g', [layer('in g', box(500, 0, 20, 20))], { fillOpacity: 0 }),
    ];
    const seen = [box(300, 0, 20, 20), box(400, 0, 20, 20), box(500, 0, 20, 20)];
    expect(visibleBoxes<N>(top, src())).toMatchObject({ fixed: seen, moved: [] });
    // moved, it shows nothing either
    expect(visibleBoxes<N>(top, src(['clear fill']))).toMatchObject({ fixed: seen, moved: [] });
    // (no word on effects: a transparent fill alone counts)
    expect(boxes(top).fixed).toEqual([box(400, 0, 20, 20), box(500, 0, 20, 20)]);
  });

  it('a group is its layers, each cut by the group\'s mask', () => {
    const a = layer('a', box(0, 0, 100, 100)), b = layer('b', box(200, 0, 100, 100));
    expect(boxes([group('g', [a, b])]).fixed).toEqual([a.box, b.box]);
    // a mask showing x 50…250: a part of each
    expect(boxes([group('g', [a, b], { mask: box(50, 0, 200, 100) })]).fixed).toEqual([box(50, 0, 50, 100), box(200, 0, 50, 100)]);
    // a mask that hides everything
    expect(boxes([group('g', [a, b], { mask: null })]).fixed).toEqual([]);
    // a hidden group
    expect(boxes([group('g', [a, b], { visible: false })]).fixed).toEqual([]);
  });

  it('a group moved takes its layers and its mask along; a layer moved inside a group whose mask stays is not cut by it', () => {
    const a = layer('a', box(0, 0, 100, 100)), b = layer('b', box(200, 0, 100, 100));
    const g = group('g', [a, b], { mask: box(50, 0, 200, 100) });
    expect(boxes([g], ['g'])).toEqual({ fixed: [], moved: [box(50, 0, 50, 100), box(200, 0, 50, 100)] });
    expect(boxes([g], ['a'])).toEqual({ fixed: [box(200, 0, 50, 100)], moved: [a.box] });
  });

  it('layers clipped to a group show within what the group shows', () => {
    const a = layer('a', box(0, 0, 100, 100));
    const top = [group('g', [a]), layer('over', box(-50, -50, 400, 400), { clipped: true })];
    expect(boxes(top)).toEqual({ fixed: [a.box], moved: [] });
    expect(boxes(top, ['g', 'over'])).toEqual({ fixed: [], moved: [a.box] });
  });

  it('the scene leaves out what covers the whole canvas', () => {
    const list = [box(0, 0, 1920, 1080), box(-10, -10, 2000, 1200), box(0, 100, 1920, 200), frame, box(5, 5, 0, 10)];
    expect(sceneObjects(list, 1920, 1080, null)).toEqual([box(0, 100, 1920, 200), frame]);
    expect(sceneObjects([frame, box(900, 0, 10, 10), box(100, 600, 10, 10)], 1920, 1080, box(60, 600, 10, 10), 2)).toEqual([box(100, 600, 10, 10), frame]);
  });

  it('unionBoxes', () => {
    expect(unionBoxes([])).toBeNull();
    expect(unionBoxes([box(10, 20, 30, 40), box(0, 50, 5, 5)])).toEqual(box(0, 20, 40, 40));
  });
});

describe('keepExtent: a frame drawn is not squeezed flat by sticking', () => {
  const p = (x: number, y: number) => ({ x, y });

  it('keeps where the pointer put both ends along a way where both stuck to one line', () => {
    // dragged from (96, 90) to (104, 130) across an edge at x = 100: both ends stuck to it
    expect(keepExtent(p(96, 90), p(104, 130), p(100, 90), p(100, 130))).toEqual({ a: p(96, 90), b: p(104, 130) });
    // only that way: the other keeps what it stuck to
    expect(keepExtent(p(96, 88), p(104, 133), p(100, 90), p(100, 130))).toEqual({ a: p(96, 90), b: p(104, 130) });
    expect(keepExtent(p(88, 96), p(133, 104), p(90, 100), p(130, 100))).toEqual({ a: p(90, 96), b: p(130, 104) });
    // both ways
    expect(keepExtent(p(96, 97), p(104, 103), p(100, 100), p(100, 100))).toEqual({ a: p(96, 97), b: p(104, 103) });
  });

  it('leaves what stuck as it is when it is not flat, or was flat already', () => {
    expect(keepExtent(p(96, 90), p(124, 130), p(100, 90), p(120, 130))).toEqual({ a: p(100, 90), b: p(120, 130) });
    // a pixel apart once stuck is not flat
    expect(keepExtent(p(96, 90), p(104, 130), p(100, 90), p(101, 130))).toEqual({ a: p(100, 90), b: p(101, 130) });
    // drawn less than a pixel wide: nothing to keep
    expect(keepExtent(p(99.6, 90), p(100.2, 130), p(100, 90), p(100, 130))).toEqual({ a: p(100, 90), b: p(100, 130) });
  });

  it('a line: kept only when it would become a point, a line stuck straight stays straight', () => {
    expect(keepExtent(p(96, 90), p(104, 130), p(100, 90), p(100, 130), true)).toEqual({ a: p(100, 90), b: p(100, 130) });
    expect(keepExtent(p(96, 97), p(104, 103), p(100, 100), p(100, 100), true)).toEqual({ a: p(96, 97), b: p(104, 103) });
    // drawn straight, then stuck to a point
    expect(keepExtent(p(100, 96), p(100, 104), p(100, 100), p(100, 100), true)).toEqual({ a: p(100, 96), b: p(100, 104) });
  });
});

describe('snapGuideTo: smart snapping for dragged guides', () => {
  const GT = 6;

  it('snaps to canvas edges/middle and object edges/middles, never onto another guide on the same axis', () => {
    const s = scene([box(100, 100, 80, 60)], { guides: { v: [250], h: [] } });
    // canvas middle (500)
    expect(snapGuideTo('v', 496, 200, s, T, GT)).toMatchObject({ pos: 500, snapped: true, lines: [{ x: 500 }], gaps: [] });
    // object edge (100) and middle (140)
    expect(snapGuideTo('v', 103, 200, s, T, GT)).toMatchObject({ pos: 100, snapped: true, lines: [{ x: 100 }], gaps: [] });
    expect(snapGuideTo('v', 137, 200, s, T, GT)).toMatchObject({ pos: 140, snapped: true, lines: [{ x: 140 }], gaps: [] });
    // another guide on the same axis (250) is NOT a snap target
    expect(snapGuideTo('v', 252, 200, s, T, GT)).toMatchObject({ pos: 252, snapped: false, lines: [], gaps: [] });
  });

  it('matches outer margins from guides on the perpendicular axis (both near and far canvas edges)', () => {
    const s = scene([], { guides: { v: [], h: [60] } });
    // near left edge (60)
    const left = snapGuideTo('v', 63, 200, s, T, GT);
    expect(left.pos).toBe(60);
    expect(left.snapped).toBe(true);
    expect(left.lines).toEqual([{ x: 60 }]);
    expect(left.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['y', 0, 60], ['x', 0, 60]]);
    // near right edge (1000 - 60 = 940)
    const right = snapGuideTo('v', 937, 200, s, T, GT);
    expect(right.pos).toBe(940);
    expect(right.snapped).toBe(true);
    expect(right.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['y', 0, 60], ['x', 940, 1000]]);
    // bottom margin on horizontal guide (740 -> 60 from bottom) also matches vertical left/right 60
    const sBot = scene([], { guides: { v: [], h: [740] } });
    const botLeft = snapGuideTo('v', 57, 200, sBot, T, GT);
    expect(botLeft.pos).toBe(60);
    expect(botLeft.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['y', 740, 800], ['x', 0, 60]]);
    // exact centre guide on perpendicular axis (400 on height 800) is not treated as an outer margin
    const sMid = scene([], { guides: { v: [], h: [400] } });
    expect(snapGuideTo('v', 402, 200, sMid, T, GT).snapped).toBe(false);
  });

  it('matches symmetric margin from the opposite canvas edge on the same axis', () => {
    const s = scene([], { guides: { v: [60], h: [] } });
    const r = snapGuideTo('v', 936, 200, s, T, GT);
    expect(r.pos).toBe(940);
    expect(r.snapped).toBe(true);
    expect(r.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['x', 0, 60], ['x', 940, 1000]]);
  });

  it('snaps to midpoints and repeated equal intervals between same-axis guides', () => {
    // midpoint between guides at 100 and 300 -> 200
    const sMid = scene([], { guides: { v: [100, 300], h: [] } });
    const mid = snapGuideTo('v', 197, 200, sMid, T, GT);
    expect(mid.pos).toBe(200);
    expect(mid.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['x', 100, 200], ['x', 200, 300]]);
    // repeating forward step: guides at 100 and 200 -> 300
    const sStep = scene([], { guides: { v: [100, 200], h: [] } });
    const fwd = snapGuideTo('v', 304, 200, sStep, T, GT);
    expect(fwd.pos).toBe(300);
    expect(fwd.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['x', 100, 200], ['x', 200, 300]]);
    // repeating backward step: guides at 700 and 800 -> 600
    const sBack = scene([], { guides: { v: [700, 800], h: [] } });
    const bwd = snapGuideTo('v', 597, 200, sBack, T, GT);
    expect(bwd.pos).toBe(600);
    expect(bwd.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['x', 600, 700], ['x', 700, 800]]);
  });

  it('snaps to the midpoint of a gap between two facing objects', () => {
    const s = scene([box(100, 100, 100, 80), box(260, 100, 100, 80)]);
    const r = snapGuideTo('v', 233, 200, s, T, GT);
    expect(r.pos).toBe(230);
    expect(r.snapped).toBe(true);
    expect(r.gaps.map(g => [g.axis, g.from, g.to])).toEqual([['x', 200, 230], ['x', 230, 260]]);
  });

  it('snaps to the middle between objects that face each other past a nearer one, where that one leaves the way clear', () => {
    // A, a short B near its top, and C further off near its bottom
    const A = box(40, 20, 100, 360), B = box(180, 40, 20, 100), C = box(320, 250, 40, 130);
    const s = { width: 800, height: 400, guides: { v: [], h: [] }, objects: [A, B, C] };
    const r = snapGuideTo('v', 233, 300, s, T, GT);
    expect(r).toMatchObject({ pos: 230, snapped: true });
    expect(r.gaps.map(g => [g.axis, g.from, g.to, g.at])).toEqual([['x', 140, 230, 315], ['x', 230, 320, 315]]);
    // the nearest neighbour's gap (A to B, 140 to 180) still counts
    expect(snapGuideTo('v', 158, 300, { ...s, objects: [A, B, C] }, T, GT).pos).toBe(160);
    // B as tall as A stands in the way of C: nothing in the middle between those two
    expect(snapGuideTo('v', 233, 300, { ...s, objects: [A, box(180, 20, 20, 360), C] }, T, GT).snapped).toBe(false);
  });

  it('leaves out the mirrored place of a guide where another guide lies already, a pixel off counted too', () => {
    // 130 mirrors to 870: taken by a guide at 870.5, free with one a whole pixel off
    expect(snapGuideTo('v', 867, 200, scene([], { guides: { v: [870.5, 130], h: [] } }), T, GT).snapped).toBe(false);
    expect(snapGuideTo('v', 867, 200, scene([], { guides: { v: [871, 130], h: [] } }), T, GT)).toMatchObject({ pos: 870, snapped: true });
    expect(snapGuideTo('v', 867, 200, scene([], { guides: { v: [869.5, 130], h: [] } }), T, GT).snapped).toBe(false);
    // so is the margin a guide across gives (h 130): free, then taken
    expect(snapGuideTo('v', 127, 200, scene([], { guides: { v: [], h: [130] } }), T, GT)).toMatchObject({ pos: 130, snapped: true });
    expect(snapGuideTo('v', 127, 200, scene([], { guides: { v: [130], h: [130] } }), T, GT).snapped).toBe(false);
  });

  it('is quick among thousands of guides', () => {
    // (every guide's mirrored place was looked for through all of them: a good part of a second for each move)
    const v = Array.from({ length: 10_000 }, (_, i) => i + 1);
    const s: Scene = { width: 24_000, height: 800, guides: { v, h: [] }, objects: [] };
    const from = performance.now();
    for (let i = 0; i < 10; i++) snapGuideTo('v', 18_000 + i, 200, s, T, GT);
    expect(performance.now() - from).toBeLessThan(500);
  });

  it('prefers primary lines over derived guide targets and stays free beyond tolerance', () => {
    // object edge at 60 and horizontal guide at 60: primary line wins (no redundant margin gap needed)
    const s = scene([box(60, 100, 80, 60)], { guides: { v: [], h: [60] } });
    const r = snapGuideTo('v', 62, 200, s, T, GT);
    expect(r.pos).toBe(60);
    expect(r.gaps).toEqual([]);
    // object edge at 250 within tol beats an accidental midpoint at 252 between guide 104 and canvas right edge 400
    const sMid = { width: 400, height: 300, guides: { v: [104], h: [] }, objects: [box(250, 80, 40, 40)] };
    expect(snapGuideTo('v', 252, 200, sMid, T, GT)).toMatchObject({ pos: 250, snapped: true, gaps: [] });
    // beyond guideTol (6 px) from cross-axis margin at 60: does not snap
    const sOnly = scene([], { guides: { v: [], h: [60] } });
    expect(snapGuideTo('v', 68, 200, sOnly, T, GT)).toMatchObject({ pos: 68, snapped: false, lines: [], gaps: [] });
  });
});

describe('snapCornerTo & sideTargets: symmetric canvas margins', () => {
  it('snaps the far corner to match the fixed edge\'s margin from the opposite canvas edge, both ways and in both directions', () => {
    const s = scene([]);
    // left→right (start at x=70, y=90 on 1000×800): snaps to x=930, y=710
    expect(snapCornerTo({ x: 70, y: 90 }, { x: 926, y: 714 }, s, { tol: T, gaps: true })).toEqual({ x: 930, y: 710 });
    // right→left (start at x=930, y=710): snaps to x=70, y=90
    expect(snapCornerTo({ x: 930, y: 710 }, { x: 73, y: 86 }, s, { tol: T, gaps: true })).toEqual({ x: 70, y: 90 });
    // beyond tol: stays at pointer
    expect(snapCornerTo({ x: 70, y: 90 }, { x: 920, y: 700 }, s, { tol: T, gaps: true })).toEqual({ x: 920, y: 700 });
    // started past the canvas midpoint (x=600) and dragging right: no symmetric margin target
    expect(snapCornerTo({ x: 600, y: 90 }, { x: 920, y: 200 }, s, { tol: T, gaps: true })).toEqual({ x: 920, y: 200 });
  });

  it('a box made larger than it is drawn sticks to no margin that it does not have as it is made', () => {
    const s = scene([]), least = { w: 10, h: 58 };
    // up from 410 to 387: 20 px high it would have 390 px above and below, but it is made 58 px high
    expect(snapCornerTo({ x: 100, y: 410 }, { x: 300, y: 387 }, s, { tol: T, gaps: true }).y).toBe(390);
    expect(snapCornerTo({ x: 100, y: 410 }, { x: 300, y: 387 }, s, { tol: T, gaps: true, least }).y).toBe(387);
    // drawn as large as that or larger: as without it
    expect(snapCornerTo({ x: 100, y: 440 }, { x: 897, y: 357 }, s, { tol: T, gaps: true, least })).toEqual({ x: 900, y: 360 });
  });

  it('uses rounded anchor for whole-pixel frames so both margins come out exact integers', () => {
    const s = scene([]);
    // anchor 70.5 rounds to 71 -> symmetric right edge is 1000 - 71 = 929 (margins 71 and 71)
    expect(snapCornerTo({ x: 70.5, y: 50 }, { x: 927, y: 300 }, s, { tol: T, gaps: true, whole: true })).toEqual({ x: 929, y: 300 });
  });

  it('sideTargets offers self-symmetric canvas margin only when own is not false, and lines still win over margins', () => {
    const s = scene([]);
    const m = box(70, 100, 856, 200);   // left margin 70, right edge 926 (4 px from 930)
    expect(sideTargets(m, 'x', 'max', s, { tol: T, gaps: true })).toContain(930);
    expect(sideTargets(m, 'x', 'max', s, { tol: T, gaps: true, own: false })).not.toContain(930);
    // an object edge 2 px away from the symmetric margin suppresses the margin (lastResort)
    const sLine = scene([box(928, 400, 40, 40)]);
    expect(sideTargets(m, 'x', 'max', sLine, { tol: T, gaps: true })).not.toContain(930);
    expect(snapCornerTo({ x: 70, y: 100 }, { x: 929, y: 300 }, sLine, { tol: T, gaps: true }).x).toBe(928);
  });

  it('snapHints shows both symmetric margin marks even when the fixed start edge lies on a guide', () => {
    const s = scene([], { guides: { v: [70], h: [] } });
    const h = snapHints(box(70, 100, 860, 200), s, { eps: 0.01, gaps: true, x: ['min', 'max'], y: ['min', 'max'], gapX: ['max'], gapY: ['max'] });
    expect(h.lines).toEqual([{ x: 70, from: 0, to: 800 }]);
    expect(h.gaps).toEqual([
      { axis: 'x', from: 0, to: 70, at: 200 },
      { axis: 'x', from: 930, to: 1000, at: 200 },
    ]);
  });

  it('a full-width backdrop that does not fill the canvas height still allows horizontal symmetric canvas margins over it', () => {
    // Full-width illustration (0..1000, y=100..700) on a 1000×800 canvas: not dropped as full-canvas,
    // yet spans the entire width so it must not block horizontal canvas margins; a narrower card (20..980) still blocks.
    const overBackdrop = scene([box(0, 100, 1000, 600)]);
    expect(snapCornerTo({ x: 80, y: 250 }, { x: 917, y: 450 }, overBackdrop, { tol: T, gaps: true })).toEqual({ x: 920, y: 450 });
    const h = snapHints(box(80, 250, 840, 200), overBackdrop, { eps: 0.01, gaps: true, x: ['max'], y: ['max'], gapX: ['max'], gapY: ['max'] });
    expect(h.gaps).toEqual([
      { axis: 'x', from: 0, to: 80, at: 350 },
      { axis: 'x', from: 920, to: 1000, at: 350 },
    ]);
    // A narrower card (20..980) does not span the canvas width, so drawing inside it does not snap to canvas margins
    const overCard = scene([box(20, 100, 960, 600)]);
    expect(snapCornerTo({ x: 80, y: 250 }, { x: 917, y: 450 }, overCard, { tol: T, gaps: true })).toEqual({ x: 917, y: 450 });
  });
});
