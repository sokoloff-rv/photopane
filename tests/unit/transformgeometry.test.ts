import { describe, expect, it } from 'vitest';
import { Affine, scaleMode, scaleBox, scaleQuad, affineQuad, flipQuad, perspectiveQuad, perspectiveSide, distortQuad, quadCenter, landingOutline, landsWhole, shapeApplies, crossedQuad, convexQuad } from '../../src/tools/transformgeometry';
import { Quad, isParallelogram, homography, applyH, rectQuad } from '../../src/core/geom';

// a 100 × 50 box around (100, 100): its corners are (50, 75), (150, 75), (150, 125), (50, 125)
const W = 100, H = 50;
const BOX: Affine = { cx: 100, cy: 100, sx: 1, sy: 1, rot: 0 };
const CORNER: [number, number] = [1, 1], SIDE: [number, number] = [1, 0];
const near = (a: { x: number; y: number }, b: { x: number; y: number }, what = '') => {
  expect(a.x, `${what} x`).toBeCloseTo(b.x, 6);
  expect(a.y, `${what} y`).toBeCloseTo(b.y, 6);
};
/** A handle dragged to p with the keys held, as the tool does it. */
const dragged = (handle: [number, number], p: { x: number; y: number }, keys: { shift?: boolean; alt?: boolean; keepRatio?: boolean } = {}, a0 = BOX) => {
  const corner = !!handle[0] && !!handle[1];
  const m = scaleMode(corner, !!keys.shift, !!keys.alt, !!keys.keepRatio);
  return scaleBox(a0, W, H, handle, p, m.proportional, m.fromCenter);
};

describe('Free Transform: what the keys do to a handle dragged', () => {
  it('follows the table: handle × Shift × Alt × «Keep proportions»', () => {
    const P = true, F = false;
    // [corner, shift, alt, keepRatio] → [proportional, fromCenter]
    const table: [boolean, boolean, boolean, boolean, boolean, boolean][] = [
      // «Keep proportions» off: a corner keeps them, a side does not
      [P, F, F, F, /* → */ true, false],
      [P, P, F, F, /* → */ false, false],
      [P, F, P, F, /* → */ true, true],
      [P, P, P, F, /* → */ true, true],
      [F, F, F, F, /* → */ false, false],
      [F, P, F, F, /* → */ false, false],
      [F, F, P, F, /* → */ false, true],
      [F, P, P, F, /* → */ true, true],
      // on: the sides keep them too, and Shift+Alt scales about the centre freely
      [P, F, F, P, /* → */ true, false],
      [P, P, F, P, /* → */ false, false],
      [P, F, P, P, /* → */ true, true],
      [P, P, P, P, /* → */ false, true],
      [F, F, F, P, /* → */ true, false],
      [F, P, F, P, /* → */ false, false],
      [F, F, P, P, /* → */ true, true],
      [F, P, P, P, /* → */ false, true],
    ];
    for (const [corner, shift, alt, keep, proportional, fromCenter] of table) {
      expect(scaleMode(corner, shift, alt, keep), `${corner ? 'corner' : 'side'}${shift ? ' + Shift' : ''}${alt ? ' + Alt' : ''}, chain ${keep ? 'on' : 'off'}`).toEqual({ proportional, fromCenter });
    }
  });

  it('Shift+Alt with the chain off: any handle scales in proportion about the centre', () => {
    for (const [handle, p] of [[CORNER, { x: 200, y: 150 }], [SIDE, { x: 200, y: 90 }]] as const) {
      const { aff, anchor } = dragged([...handle], p, { shift: true, alt: true });
      near(anchor, { x: 100, y: 100 }, 'the point that stays');
      near({ x: aff.cx, y: aff.cy }, { x: 100, y: 100 }, 'the centre');
      expect(aff.sx).toBeCloseTo(2, 6);
      expect(aff.sy).toBeCloseTo(2, 6);
    }
  });

  it('Shift+Alt with the chain on: any handle scales about the centre without keeping the proportions', () => {
    const c = dragged(CORNER, { x: 200, y: 110 }, { shift: true, alt: true, keepRatio: true }).aff;
    expect([c.cx, c.cy]).toEqual([100, 100]);
    expect(c.sx).toBeCloseTo(2, 6);
    expect(c.sy).toBeCloseTo(0.4, 6);
    const s = dragged(SIDE, { x: 175, y: 300 }, { shift: true, alt: true, keepRatio: true }).aff;
    expect([s.cx, s.cy]).toEqual([100, 100]);
    expect(s.sx).toBeCloseTo(1.5, 6);
    expect(s.sy).toBe(1);
  });

  it('the other keys do what they did: a corner in proportion from the opposite corner, Shift freely, Alt about the centre; a side one way', () => {
    // no keys: the pointer is taken onto the diagonal; the opposite corner stays
    let r = dragged(CORNER, { x: 250, y: 175 });
    near(r.anchor, { x: 50, y: 75 });
    expect(r.aff.sx).toBeCloseTo(2, 6);
    expect(r.aff.sy).toBeCloseTo(2, 6);
    near({ x: r.aff.cx, y: r.aff.cy }, { x: 150, y: 125 });
    // Shift: each way on its own
    r = dragged(CORNER, { x: 250, y: 100 }, { shift: true });
    expect(r.aff.sx).toBeCloseTo(2, 6);
    expect(r.aff.sy).toBeCloseTo(0.5, 6);
    near({ x: r.aff.cx, y: r.aff.cy }, { x: 150, y: 87.5 });
    // Alt: in proportion about the centre
    r = dragged(CORNER, { x: 200, y: 150 }, { alt: true });
    near({ x: r.aff.cx, y: r.aff.cy }, { x: 100, y: 100 });
    expect([r.aff.sx, r.aff.sy].map(v => +v.toFixed(6))).toEqual([2, 2]);
    // a side: its own way only, from the opposite side; with the chain, in proportion
    r = dragged(SIDE, { x: 200, y: 300 });
    expect([r.aff.sx, r.aff.sy]).toEqual([1.5, 1]);
    near({ x: r.aff.cx, y: r.aff.cy }, { x: 125, y: 100 });
    r = dragged(SIDE, { x: 200, y: 300 }, { keepRatio: true });
    expect([r.aff.sx, r.aff.sy]).toEqual([1.5, 1.5]);
    // a side with Alt: both sides move, the height stays
    r = dragged(SIDE, { x: 200, y: 300 }, { alt: true });
    expect([r.aff.sx, r.aff.sy, r.aff.cx, r.aff.cy]).toEqual([2, 1, 100, 100]);
  });

  it('scales a turned box along its own sides, and never to nothing', () => {
    // turned a quarter: the box's width runs down the picture; its right side's handle is at (100, 150)
    const a0 = { ...BOX, rot: Math.PI / 2 };
    const r = dragged(SIDE, { x: 40, y: 200 }, {}, a0);
    expect(r.aff.sx).toBeCloseTo(1.5, 6);
    expect(r.aff.sy).toBe(1);
    near({ x: r.aff.cx, y: r.aff.cy }, { x: 100, y: 125 });
    // dragged onto the opposite corner: a pixel is left each way
    const tiny = dragged(CORNER, { x: 50, y: 75 }, { shift: true }).aff;
    expect(Math.abs(tiny.sx * W)).toBe(1);
    expect(Math.abs(tiny.sy * H)).toBe(1);
    // and past it: the box turns inside out
    const over = dragged(CORNER, { x: 0, y: 50 }, { shift: true }).aff;
    expect([over.sx, over.sy]).toEqual([-0.5, -0.5]);
  });
});

describe('Free Transform: a distorted box scaled', () => {
  const len = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(b.x - a.x, b.y - a.y);
  /** the four sides' lengths: top, right, bottom, left */
  const sides = (q: Quad) => [len(q[0], q[1]), len(q[1], q[2]), len(q[2], q[3]), len(q[3], q[0])];
  const bounds = (q: Quad) => {
    const xs = q.map(p => p.x), ys = q.map(p => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const onLine = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) < 1e-6;
  const KEYS = [{}, { shift: true }, { alt: true }, { shift: true, alt: true }, { keepRatio: true }];
  const HANDLES: [[number, number], boolean][] = [[CORNER, true], [SIDE, false], [[-1, 0], false], [[-1, -1], true], [[0, 1], false]];

  it('scales a box that is turned, flipped and scaled exactly as the undistorted one is scaled', () => {
    const a0: Affine = { cx: 120, cy: 90, sx: 1.4, sy: -0.8, rot: 0.6 };
    const q0 = affineQuad(a0, W, H);
    for (const [handle, corner] of HANDLES) for (const keys of KEYS) {
      const m = scaleMode(corner, !!keys.shift, !!keys.alt, !!keys.keepRatio), p = { x: 190, y: 160 };
      const want = affineQuad(scaleBox(a0, W, H, handle, p, m.proportional, m.fromCenter).aff, W, H);
      const got = scaleQuad(q0, handle, p, m.proportional, m.fromCenter);
      got.forEach((pt, i) => near(pt, want[i], `handle ${handle}, ${JSON.stringify(keys)}, corner ${i}`));
    }
  });

  it('a skewed box stays a parallelogram with its sides\' directions, the handle where the pointer is', () => {
    // the box's top side pushed 30 to the right
    const q0: Quad = [{ x: 80, y: 75 }, { x: 180, y: 75 }, { x: 150, y: 125 }, { x: 50, y: 125 }];
    const p = { x: 200, y: 160 };
    const q = scaleQuad(q0, CORNER, p, false, false);
    near(q[2], p, 'the corner dragged');
    near(q[0], q0[0], 'the opposite corner');
    expect(isParallelogram(q, 1e-9)).toBe(true);
    expect(onLine(q[1], q0[0], q0[1])).toBe(true);
    expect(onLine(q[3], q0[0], q0[3])).toBe(true);
    // in proportion: both ways by one factor, the corner on its line from the opposite one
    const k = scaleQuad(q0, CORNER, p, true, false);
    expect(onLine(k[2], q0[0], q0[2])).toBe(true);
    const f = sides(k).map((v, i) => v / sides(q0)[i]);
    f.forEach(v => expect(v).toBeCloseTo(f[0], 9));
    expect(f[0]).toBeGreaterThan(1);
  });

  // a box in perspective: its top side (120) narrower than its bottom side (200)
  const TRAPEZOID: Quad = [{ x: 240, y: 150 }, { x: 360, y: 150 }, { x: 400, y: 250 }, { x: 200, y: 250 }];

  it('a box in perspective keeps its shape: in proportion every side grows by the same factor', () => {
    // the top left corner pulled 40 px up and to the left; the bottom right one stays
    const q = scaleQuad(TRAPEZOID, [-1, -1], { x: 200, y: 110 }, true, false);
    near(q[2], TRAPEZOID[2], 'the opposite corner');
    const f = sides(q).map((v, i) => v / sides(TRAPEZOID)[i]);
    f.forEach(v => expect(v).toBeCloseTo(f[0], 9));
    expect(f[0]).toBeGreaterThan(1.2);
    expect(f[0]).toBeLessThan(1.5);
    // (scaled along the plane it seems to lie on, its bottom side grew by 1.6 and its bottom left corner went to 79)
    expect(q[3].x).toBeGreaterThan(130);
  });

  it('freely, the corner dragged goes where the pointer is, and the top side stays as much shorter than the bottom one', () => {
    for (const fromCenter of [false, true]) {
      const p = { x: 180, y: 100 };
      const q = scaleQuad(TRAPEZOID, [-1, -1], p, false, fromCenter);
      near(q[0], p, 'the corner dragged');
      if (!fromCenter) near(q[2], TRAPEZOID[2], 'the opposite corner');
      else near(mid(mid(q[0], q[1]), mid(q[2], q[3])), mid(mid(TRAPEZOID[0], TRAPEZOID[1]), mid(TRAPEZOID[2], TRAPEZOID[3])), 'the middle');
      expect(len(q[0], q[1]) / len(q[3], q[2])).toBeCloseTo(0.6, 9);
      // the top and bottom sides are still level
      expect(q[0].y).toBeCloseTo(q[1].y, 9);
      expect(q[2].y).toBeCloseTo(q[3].y, 9);
    }
  });

  it('does not run away: far drags of a box in perspective stay in step with the pointer', () => {
    // the top left corner taken 80 px higher (scaled along its plane, the bottom side grew fourfold, off the picture)
    let q = scaleQuad(TRAPEZOID, [-1, -1], { x: 190, y: 70 }, true, false);
    let f = sides(q).map((v, i) => v / sides(TRAPEZOID)[i]);
    f.forEach(v => expect(v).toBeLessThan(1.9));
    expect(q[3].x).toBeGreaterThan(0);
    // Alt and the top right corner 140 px up (that way, a box of 1616 × 585)
    q = scaleQuad(TRAPEZOID, [1, -1], { x: 360, y: 10 }, true, true);
    const b = bounds(q);
    expect(b.w).toBeLessThan(600);
    expect(b.h).toBeLessThan(300);
    f = sides(q).map((v, i) => v / sides(TRAPEZOID)[i]);
    f.forEach(v => expect(v).toBeCloseTo(f[0], 9));
    // every pointer place gives a box, and none larger than the pointer's own distance asks for
    for (const [handle, corner] of HANDLES) for (const keys of KEYS) for (const p of [{ x: -300, y: -200 }, { x: 900, y: 30 }, { x: 300, y: 200 }, { x: 310, y: 2000 }]) {
      const m = scaleMode(corner, !!keys.shift, !!keys.alt, !!keys.keepRatio);
      const r = bounds(scaleQuad(TRAPEZOID, handle, p, m.proportional, m.fromCenter));
      const reach = 2 * Math.max(...TRAPEZOID.map(c => len(c, p))) + 400;
      expect(Number.isFinite(r.w) && Number.isFinite(r.h), `handle ${handle}, ${JSON.stringify(keys)}, pointer ${p.x}, ${p.y}`).toBe(true);
      expect(Math.max(r.w, r.h), `handle ${handle}, ${JSON.stringify(keys)}, pointer ${p.x}, ${p.y}`).toBeLessThan(2.5 * reach);
    }
  });

  it('a side taken by the middle it is drawn at does not jump, and goes through the pointer', () => {
    // the right side as it looks runs from (360, 150) to (400, 250): its handle is drawn at (380, 200)
    const h = { x: 380, y: 200 };
    for (const [proportional, fromCenter] of [[false, false], [true, false], [false, true], [true, true]]) {
      const still = scaleQuad(TRAPEZOID, SIDE, h, proportional, fromCenter);
      still.forEach((pt, i) => near(pt, TRAPEZOID[i], `not moved (${proportional}, ${fromCenter}), corner ${i}`));
      const p = { x: 420, y: 205 }, q = scaleQuad(TRAPEZOID, SIDE, p, proportional, fromCenter);
      near(mid(q[1], q[2]), { x: 420, y: mid(q[1], q[2]).y }, `the side's middle under the pointer (${proportional}, ${fromCenter})`);
    }
  });

  it('a box with a corner pushed inwards still answers every handle', () => {
    // a 200 × 100 box whose bottom right corner was dragged to (270, 185): it is concave there
    const q0: Quad = [{ x: 200, y: 150 }, { x: 400, y: 150 }, { x: 270, y: 185 }, { x: 200, y: 250 }];
    for (const [handle, corner] of HANDLES) for (const keys of KEYS) {
      const m = scaleMode(corner, !!keys.shift, !!keys.alt, !!keys.keepRatio);
      const hp = corner ? q0[handle[0] < 0 ? (handle[1] < 0 ? 0 : 3) : (handle[1] < 0 ? 1 : 2)] : handle[0] ? mid(q0[handle[0] < 0 ? 3 : 1], q0[handle[0] < 0 ? 0 : 2]) : mid(q0[2], q0[3]);
      // not moved: as it was; pulled 25 px outwards: it changed
      scaleQuad(q0, handle, hp, m.proportional, m.fromCenter).forEach((pt, i) => near(pt, q0[i], `still, handle ${handle}, corner ${i}`));
      const out = { x: hp.x + 25 * handle[0], y: hp.y + 25 * handle[1] };
      const q = scaleQuad(q0, handle, out, m.proportional, m.fromCenter);
      const moved = Math.max(...q.map((pt, i) => len(pt, q0[i])));
      expect(moved, `handle ${handle}, ${JSON.stringify(keys)}`).toBeGreaterThan(5);
      expect(bounds(q).w, `handle ${handle}, ${JSON.stringify(keys)}`).toBeLessThan(400);
    }
    // the corner dragged freely goes to the pointer, the opposite one stays
    const q = scaleQuad(q0, [-1, -1], { x: 170, y: 130 }, false, false);
    near(q[0], { x: 170, y: 130 });
    near(q[2], q0[2]);
  });

  it('scales both wings together after either pair of edges has crossed, with all eight handles still usable', () => {
    const original = affineQuad(BOX, W, H);
    const horizontal = perspectiveQuad(original, 0, 0, H), vertical = perspectiveQuad(original, 0, W, 0);
    for (const q0 of [horizontal, vertical]) {
      const center = { x: 100, y: 100 };
      expect(quadCenter(q0)).toEqual(center);
      for (const [i, handle] of ([[-1,-1],[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0]] as [number, number][]).entries()) {
        const j = Math.floor(i / 2), p = i % 2 ? mid(q0[j], q0[(j + 1) % 4]) : q0[j];
        for (const fromCenter of [false, true]) for (const proportional of [false, true]) {
          const still = scaleQuad(q0, handle, p, proportional, fromCenter);
          still.forEach((pt, k) => near(pt, q0[k], 'unchanged until dragged'));
          const q = scaleQuad(q0, handle, { x: p.x + 10, y: p.y + 5 }, proportional, fromCenter);
          expect(crossedQuad(q)).toBe(true);
          expect(q).not.toEqual(q0);
          if (fromCenter) near(quadCenter(q), center);
          if (!(i % 2) && !proportional) near(q[j], { x: p.x + 10, y: p.y + 5 });
        }
      }
    }
  });

  it('is never smaller than a pixel each way, and a box squeezed into a line is left alone', () => {
    const q = scaleQuad(TRAPEZOID, CORNER, TRAPEZOID[0], false, false);
    expect(bounds(q).w).toBeGreaterThan(0.5);
    expect(bounds(q).h).toBeGreaterThan(0.5);
    const flat: Quad = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 5, y: 0 }];
    expect(scaleQuad(flat, CORNER, { x: 50, y: 50 }, false, false)).toEqual(flat);
  });
});

describe('Free Transform: what of a canvas can land when the box is in perspective', () => {
  // x' = x / w, y' = y / w with w = 1 − x / 100: the line x = 100 goes off to infinity, what is beyond it turns over
  const Hm = [1, 0, 0, 0, 1, 0, -0.01, 0];
  const RECT = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 50 }, { x: 0, y: 50 }];
  const box = (q: { x: number; y: number }[]) => {
    const xs = q.map(p => p.x), ys = q.map(p => p.y);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  };

  it('what is all on the near side lands whole, however close to the line its far end is', () => {
    // up to x = 99.9: its end is taken a thousand times farther than its beginning, and is still there
    const part = [{ x: 0, y: 0 }, { x: 99.9, y: 0 }, { x: 99.9, y: 50 }, { x: 0, y: 50 }];
    const q = landingOutline(part, Hm, { x: 10, y: 10 }, null);
    expect(q.length).toBe(4);
    q.forEach((p, i) => near(p, applyH(Hm, part[i].x, part[i].y), `corner ${i}`));
    expect(box(q).x1).toBeCloseTo(99900, 3);
    expect(box(q).y1).toBeCloseTo(50000, 3);
    // no perspective at all: everything, as it is taken across
    expect(landingOutline(RECT, [2, 0, 5, 0, 2, 5, 0, 0], { x: 10, y: 10 }, null)).toEqual(RECT.map(p => ({ x: 2 * p.x + 5, y: 2 * p.y + 5 })));
  });

  it('what is beyond the line is cut away, on the side the reference point is not, and nothing of what is all beyond is left', () => {
    const q = landingOutline(RECT, Hm, { x: 10, y: 10 }, { x: -50, y: -50, w: 1050, h: 1050 });
    // from the picture's own left edge to where it would leave the rectangle given: x' = 1000 at x = 90.9, where its
    // 50 pixels of height have become 550
    expect(box(q).x0).toBeCloseTo(0, 6);
    expect(box(q).x1).toBeCloseTo(1000, 6);
    expect(box(q).y0).toBeCloseTo(0, 6);
    expect(box(q).y1).toBeCloseTo(550, 6);
    // a lower rectangle cuts that too
    expect(box(landingOutline(RECT, Hm, { x: 10, y: 10 }, { x: -50, y: -50, w: 1050, h: 350 })).y1).toBeCloseTo(300, 6);
    // the far part, for a reference point there
    const far = landingOutline(RECT, Hm, { x: 250, y: 10 }, { x: -1000, y: -1000, w: 2000, h: 2000 });
    expect(far.length).toBeGreaterThan(2);
    for (const p of far) expect(p.x).toBeLessThan(-149.9);
    expect(landingOutline([{ x: 120, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 50 }], Hm, { x: 10, y: 10 }, null)).toEqual([]);
  });

  it('a box with its top side a hundredth of its bottom side, and a five-hundredth: every corner of what is in it lands on the box\'s', () => {
    for (const top of [1, 0.2]) {
      const B = { x: 150, y: 120, w: 100, h: 60 };
      const quad: Quad = [{ x: 200 - top / 2, y: 120 }, { x: 200 + top / 2, y: 120 }, { x: 250, y: 180 }, { x: 150, y: 180 }];
      const src = rectQuad(B), h = homography(src, quad), inv = homography(quad, src);
      expect(shapeApplies(src, quad, h, inv), `top side ${top}`).toBe(true);
      const reach = { x: 150, y: 120, w: 100, h: 60 };
      const q = landingOutline(src, h, { x: 200, y: 150 }, reach);
      // (its near, wide end, where the picture is drawn largest, is all there: once it was cut away as too near the line)
      expect(box(q).y1).toBeCloseTo(180, 4);
      expect(box(q).x0).toBeCloseTo(150, 4);
      expect(box(q).x1).toBeCloseTo(250, 4);
      expect(box(q).y0).toBeCloseTo(120, 4);
      // and with the canvas far larger than the box, what is beyond the box is what is cut
      const big = landingOutline(rectQuad({ x: 0, y: 0, w: 400, h: 300 }), h, { x: 200, y: 150 }, { x: 0, y: 0, w: 400, h: 300 });
      expect(box(big).y1).toBeCloseTo(300, 4);
      expect(box(big).x0).toBeCloseTo(0, 4);
      expect(box(big).x1).toBeCloseTo(400, 4);
    }
  });

  it('a box pushed in at a corner lands no farther than the rectangle given', () => {
    const B = { x: 100, y: 75, w: 100, h: 50 };
    const quad: Quad = [{ x: 100, y: 75 }, { x: 200, y: 75 }, { x: 135, y: 92 }, { x: 100, y: 125 }];
    const src = rectQuad(B), h = homography(src, quad);
    const q = landingOutline(src, h, { x: 150, y: 100 }, { x: 100, y: 75, w: 100, h: 50 });
    expect(q.length).toBeGreaterThan(2);
    for (const p of q) {
      expect(p.x).toBeGreaterThan(100 - 1e-6); expect(p.x).toBeLessThan(200 + 1e-6);
      expect(p.y).toBeGreaterThan(75 - 1e-6); expect(p.y).toBeLessThan(125 + 1e-6);
    }
  });

  it('tells what lands whole from what the line crosses', () => {
    expect(landsWhole([{ x: 0, y: 0 }, { x: 99.9, y: 0 }, { x: 99.9, y: 50 }, { x: 0, y: 50 }], Hm, { x: 10, y: 10 })).toBe(true);
    expect(landsWhole(RECT, Hm, { x: 10, y: 10 })).toBe(false);
    // all beyond the line, seen from a point beyond it too
    expect(landsWhole([{ x: 120, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 50 }], Hm, { x: 250, y: 10 })).toBe(true);
    // a box pushed in at a corner: the line crosses its own rectangle; widened in perspective, it does not
    const B = { x: 100, y: 75, w: 100, h: 50 }, src = rectQuad(B), c = { x: 150, y: 100 };
    expect(landsWhole(src, homography(src, [{ x: 100, y: 75 }, { x: 200, y: 75 }, { x: 135, y: 92 }, { x: 100, y: 125 }]), c)).toBe(false);
    const wide = homography(src, [{ x: 100, y: 75 }, { x: 200, y: 75 }, { x: 212, y: 125 }, { x: 88, y: 125 }]);
    expect(landsWhole(src, wide, c)).toBe(true);
    // and so does a canvas the size of a 400 × 300 picture around it, which lands far wider than the picture
    expect(landsWhole(rectQuad({ x: 0, y: 0, w: 400, h: 300 }), wide, c)).toBe(true);
    // (no perspective: everything)
    expect(landsWhole(RECT, [2, 0, 5, 0, 2, 5, 0, 0], { x: 10, y: 10 })).toBe(true);
  });
});

describe('Free Transform: the single homography check', () => {
  const B = { x: 100, y: 75, w: 100, h: 50 }, src = rectQuad(B);
  const applies = (quad: Quad) => shapeApplies(src, quad, homography(src, quad), homography(quad, src));

  it('takes any box with four corners apart whose sides do not cross: upright, in perspective, pushed in, flipped, turned', () => {
    expect(applies(src)).toBe(true);
    expect(applies([{ x: 140, y: 75 }, { x: 160, y: 75 }, { x: 200, y: 125 }, { x: 100, y: 125 }])).toBe(true);
    expect(applies([{ x: 100, y: 75 }, { x: 200, y: 75 }, { x: 135, y: 92 }, { x: 100, y: 125 }])).toBe(true);
    // pushed in far, past the middle of the box
    expect(applies([{ x: 100, y: 75 }, { x: 200, y: 75 }, { x: 110, y: 85 }, { x: 100, y: 125 }])).toBe(true);
    expect(applies(flipQuad(src, 'h'))).toBe(true);
    expect(applies(flipQuad(src, 'v'))).toBe(true);
    expect(applies([src[2], src[3], src[0], src[1]])).toBe(true);
  });

  // (the box's middle stayed on the near side of the line where the perspective turns over, so the frame passed, and
  // the half that was applied had nothing over the box: the layer came out empty)
  it('refuses a box crossed by a corner dragged past the opposite side, its middle landing or not', () => {
    // a 100 × 100 square whose bottom right corner is dragged to (60, 130), past its left side
    const sq = rectQuad({ x: 100, y: 100, w: 100, h: 100 });
    const crossed: Quad = [sq[0], sq[1], { x: 60, y: 130 }, sq[3]];
    expect(crossedQuad(crossed)).toBe(true);
    expect(shapeApplies(sq, crossed, homography(sq, crossed), homography(crossed, sq))).toBe(false);
    // the top and bottom sides swapped over at one end: a bow
    expect(applies([{ x: 200, y: 75 }, { x: 100, y: 75 }, { x: 180, y: 125 }, { x: 100, y: 125 }])).toBe(false);
    // the same corner short of the left side: pushed in, not crossed
    const pushed: Quad = [sq[0], sq[1], { x: 110, y: 130 }, sq[3]];
    expect(crossedQuad(pushed)).toBe(false);
    expect(shapeApplies(sq, pushed, homography(sq, pushed), homography(pushed, sq))).toBe(true);
  });

  it('refuses a triangle, a corner on the opposite one, a box squeezed into a line and one whose diagonals run side by side', () => {
    // the top side drawn into a point
    expect(applies([{ x: 150, y: 75 }, { x: 150, y: 75 }, { x: 200, y: 125 }, { x: 100, y: 125 }])).toBe(false);
    // the top left corner dragged onto the bottom right one
    expect(applies([{ x: 200, y: 125 }, { x: 200, y: 75 }, { x: 200, y: 125 }, { x: 100, y: 125 }])).toBe(false);
    expect(applies([{ x: 100, y: 75 }, { x: 150, y: 75 }, { x: 200, y: 75 }, { x: 120, y: 75 }])).toBe(false);
    // the top left corner dragged to (300, 75) and to (250, 100)
    expect(applies([{ x: 300, y: 75 }, { x: 200, y: 75 }, { x: 200, y: 125 }, { x: 100, y: 125 }])).toBe(false);
    expect(applies([{ x: 250, y: 100 }, { x: 200, y: 75 }, { x: 200, y: 125 }, { x: 100, y: 125 }])).toBe(false);
  });
});

describe('Free Transform: a corner dragged for perspective', () => {
  const UPRIGHT = affineQuad(BOX, W, H);

  it('moves the corner along the side the drag follows and the corner at its other end the opposite way', () => {
    // the top left corner, mostly to the right: the top side shrinks about its middle, the bottom one stays
    let q = perspectiveQuad(UPRIGHT, 0, 20, 6);
    expect(q).toEqual([{ x: 70, y: 75 }, { x: 130, y: 75 }, UPRIGHT[2], UPRIGHT[3]]);
    // mostly down: the left side
    q = perspectiveQuad(UPRIGHT, 0, 4, 10);
    expect(q).toEqual([{ x: 50, y: 85 }, UPRIGHT[1], UPRIGHT[2], { x: 50, y: 115 }]);
    // every corner pairs with its neighbour on the side dragged along
    expect(perspectiveQuad(UPRIGHT, 2, -15, 1)).toEqual([UPRIGHT[0], UPRIGHT[1], { x: 135, y: 125 }, { x: 65, y: 125 }]);
    expect(perspectiveQuad(UPRIGHT, 1, 2, -8)).toEqual([UPRIGHT[0], { x: 150, y: 67 }, { x: 150, y: 133 }, UPRIGHT[3]]);
    // not moved: as it was
    expect(perspectiveQuad(UPRIGHT, 3, 0, 0)).toEqual(UPRIGHT);
  });

  it('keeps the same pair of corners together through a point and allows a fresh drag from that point', () => {
    const side = perspectiveSide(UPRIGHT, 0, 2, 6);
    expect(side).toBe(3);
    for (const dy of [24.9, 25, 25.1, 50, 120]) {
      const q = perspectiveQuad(UPRIGHT, 0, 60, dy, side);
      near(q[0], { x: 50, y: 75 + dy });
      near(q[3], { x: 50, y: 125 - dy });
      expect(q.slice(1, 3)).toEqual(UPRIGHT.slice(1, 3));
      expect(crossedQuad(q)).toBe(dy > 25);
    }
    const pinched = perspectiveQuad(UPRIGHT, 0, 0, 25);
    expect(perspectiveQuad(pinched, 0, 0, -25)).toEqual(UPRIGHT);
    expect(perspectiveQuad(pinched, 0, 0, 25)).toEqual([UPRIGHT[3], UPRIGHT[1], UPRIGHT[2], UPRIGHT[0]]);
  });

  it('follows the box\'s own sides when it is turned', () => {
    // turned by 30°: a drag along the top side, which now runs down to the right
    const a = { ...BOX, rot: Math.PI / 6 }, q0 = affineQuad(a, W, H);
    const u = { x: Math.cos(a.rot), y: Math.sin(a.rot) };
    const q = perspectiveQuad(q0, 0, 12 * u.x, 12 * u.y);
    near(q[0], { x: q0[0].x + 12 * u.x, y: q0[0].y + 12 * u.y }, 'the corner dragged');
    near(q[1], { x: q0[1].x - 12 * u.x, y: q0[1].y - 12 * u.y }, 'the other end of its side');
    near(q[2], q0[2]); near(q[3], q0[3]);
    // the middle of the side has not moved
    near({ x: (q[0].x + q[1].x) / 2, y: (q[0].y + q[1].y) / 2 }, { x: (q0[0].x + q0[1].x) / 2, y: (q0[0].y + q0[1].y) / 2 }, 'the middle of the side');
  });
});

describe('Free Transform: a side or corner dragged in Distort', () => {
  const q = affineQuad(BOX, W, H);
  it('a corner can cave in, cross the opposite edge or coincide with its neighbour', () => {
    for (const [x, y] of [[75, 85], [30, 110], [150, 75]]) {
      const moved = distortQuad(q, 4, x - 150, y - 125, false, false);
      expect(moved).toEqual([q[0], q[1], { x, y }, q[3]]);
    }
    expect(distortQuad(q, 4, 15, 12, false, true)).toEqual([{ x: 35, y: 63 }, q[1], { x: 165, y: 137 }, q[3]]);
  });

  it('the two corners of a side move with it, even over the side across from them', () => {
    expect(distortQuad(q, 1, 5, 80, false, false)).toEqual([{ x: 55, y: 155 }, { x: 155, y: 155 }, q[2], q[3]]);
    expect(distortQuad(q, 7, 5, 10, true, true)).toEqual([{ x: 50, y: 85 }, { x: 150, y: 65 }, { x: 150, y: 115 }, { x: 50, y: 135 }]);
  });

  it('Shift projects motion along a rotated side and Alt moves its opposite in reverse', () => {
    const turned = affineQuad({ ...BOX, rot: Math.PI / 4 }, W, H);
    const moved = distortQuad(turned, 1, 20, 10, true, true);
    moved.forEach((p, k) => {
      const d = k < 2 ? 15 : -15;
      near(p, { x: turned[k].x + d, y: turned[k].y + d });
    });
    near(quadCenter(moved), quadCenter(turned));
  });
});

describe('Free Transform: a box flipped in place', () => {
  it('is the box with its width, or height, turned inside out', () => {
    const a: Affine = { cx: 120, cy: 90, sx: 1.4, sy: 0.8, rot: 0.6 };
    const q = affineQuad(a, W, H);
    flipQuad(q, 'h').forEach((p, i) => near(p, affineQuad({ ...a, sx: -a.sx }, W, H)[i], `horizontally, corner ${i}`));
    flipQuad(q, 'v').forEach((p, i) => near(p, affineQuad({ ...a, sy: -a.sy }, W, H)[i], `vertically, corner ${i}`));
  });

  it('keeps a distorted box\'s outline, and twice is as it was', () => {
    const q: Quad = [{ x: 10, y: 12 }, { x: 90, y: 5 }, { x: 120, y: 70 }, { x: 0, y: 60 }];
    const sorted = (a: Quad) => [...a].sort((p, r) => p.x - r.x || p.y - r.y);
    expect(sorted(flipQuad(q, 'h'))).toEqual(sorted(q));
    expect(flipQuad(q, 'h')).not.toEqual(q);
    expect(flipQuad(flipQuad(q, 'h'), 'h')).toEqual(q);
    expect(flipQuad(flipQuad(q, 'v'), 'v')).toEqual(q);
  });
});

describe('Perspective Crop: a frame that can be cropped to', () => {
  const q = (...c: [number, number][]) => c.map(([x, y]) => ({ x, y })) as Quad;

  it('takes a rectangle, a frame in perspective, and either way round', () => {
    expect(convexQuad(q([40, 40], [360, 40], [360, 360], [40, 360]))).toBe(true);
    expect(convexQuad(q([60, 40], [300, 70], [380, 380], [10, 330]))).toBe(true);
    // corners counter-clockwise (the frame mirrored)
    expect(convexQuad(q([360, 40], [40, 40], [40, 360], [360, 360]))).toBe(true);
    // a thin but proper frame
    expect(convexQuad(q([0, 0], [400, 0], [400, 2], [0, 2]))).toBe(true);
  });

  it('refuses three corners in a line (the frame a triangle), two in one place, and a frame flat as a line', () => {
    // the bottom-right corner dragged onto the top side: the repro of the transparent document
    expect(convexQuad(q([40, 40], [360, 40], [200, 40], [40, 360]))).toBe(false);
    // a hair off the top edge, still past the diagonal between its neighbours
    expect(convexQuad(q([40, 40], [360, 40], [200, 40.01], [40, 360]))).toBe(false);
    expect(convexQuad(q([40, 40], [360, 40], [360, 40], [40, 360]))).toBe(false);
    expect(convexQuad(q([40, 40], [360, 40], [360, 40], [40, 40]))).toBe(false);
    expect(convexQuad(q([10, 10], [10, 10], [10, 10], [10, 10]))).toBe(false);
    expect(convexQuad(q([0, 0], [100, 50], [200, 100], [300, 150]))).toBe(false);
  });

  it('refuses a crossed frame and one caved in at a corner', () => {
    // two corners dragged past each other: a bow
    expect(convexQuad(q([40, 40], [360, 40], [40, 360], [360, 360]))).toBe(false);
    // a corner pushed in past the diagonal
    expect(convexQuad(q([40, 40], [360, 40], [120, 120], [40, 360]))).toBe(false);
  });

  it('refuses corners that are not numbers', () => {
    expect(convexQuad(q([40, 40], [NaN, 40], [360, 360], [40, 360]))).toBe(false);
  });
});
