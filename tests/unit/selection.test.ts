// @vitest-environment happy-dom
import { beforeAll, expect, it } from 'vitest';
import { Selection } from '../../src/core/selection';
import { installFakeCanvas } from '../helpers/fakecanvas';

beforeAll(() => installFakeCanvas());

it('hits the selection at the same coverage threshold as its outline', () => {
  const selection = Selection.fromAlphaArray(Uint8Array.of(
    0, 0, 0, 0, 0,
    0, 255, 255, 255, 0,
    0, 127, 0, 128, 0,
    0, 255, 255, 255, 0,
    0, 0, 0, 0, 0,
  ), 5, 5)!;

  expect(selection.contains(1.9, 1.9)).toBe(true);
  expect(selection.contains(3.5, 2.5)).toBe(true);
  expect(selection.contains(1, 2)).toBe(false);
  expect(selection.contains(2, 2)).toBe(false);
  expect(selection.contains(4, 3)).toBe(false);
  expect(selection.contains(-0.1, 2)).toBe(false);
});

it('made from a piece reaching past the edges, selects its part inside and keeps the rest to come back whole', () => {
  // a 20 × 10 piece at x 90 of a 100 × 40 picture: half of it past the right edge
  const mask = document.createElement('canvas');
  mask.width = 20; mask.height = 10;
  const g = mask.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, 20, 10);
  const s = Selection.fromPiece({ mask, x: 90, y: 5 }, 100, 40)!;
  expect(s.bounds).toEqual({ x: 90, y: 5, w: 10, h: 10 });
  expect(s.piece()).toEqual({ mask, x: 90, y: 5 });
  // moved back left: whole again
  expect(s.translate(-30, 0)!.bounds).toEqual({ x: 60, y: 5, w: 20, h: 10 });
  // a piece wholly inside is a plain selection; one wholly outside is none
  const inside = Selection.fromPiece({ mask, x: 10, y: 5 }, 100, 40)!;
  expect(inside.bounds).toEqual({ x: 10, y: 5, w: 20, h: 10 });
  expect(inside.outsideRle()).toBeNull();
  expect(Selection.fromPiece({ mask, x: 120, y: 5 }, 100, 40)).toBeNull();
});

it('made from a piece with empty margins (a turned shape), keeps only what it holds: the extent and a move back in are tight', () => {
  // a 40 × 40 piece at x 80 of a 100 × 40 picture holding a 10 × 10 square at 25, 15: the piece crosses the right edge,
  // the square does not reach it
  const mask = document.createElement('canvas');
  mask.width = 40; mask.height = 40;
  const g = mask.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(5, 15, 10, 10);
  const s = Selection.fromPiece({ mask, x: 70, y: 0 }, 100, 40)!;
  expect(s.bounds).toEqual({ x: 75, y: 15, w: 10, h: 10 });
  expect(s.extent()).toEqual({ x: 75, y: 15, w: 10, h: 10 });
  // moved left, whole inside: its bounds are the square's (what Crop to Selection crops to)
  expect(s.translate(-50, 0)!.bounds).toEqual({ x: 25, y: 15, w: 10, h: 10 });
  // the same piece reaching past the edge with the square: what is outside is the square's part only
  const past = Selection.fromPiece({ mask, x: 90, y: 0 }, 100, 40)!;
  expect(past.bounds).toEqual({ x: 95, y: 15, w: 5, h: 10 });
  expect(past.extent()).toEqual({ x: 95, y: 15, w: 10, h: 10 });
  expect(past.translate(-50, 0)!.bounds).toEqual({ x: 45, y: 15, w: 10, h: 10 });
  // an empty piece is no selection
  expect(Selection.fromPiece({ mask: document.createElement('canvas'), x: 0, y: 0 }, 100, 40)).toBeNull();
});

it('has the box of its marching ants, smaller than its extent when its edge is soft, past the edges too', () => {
  // a soft edge (strengths below 128) round a strong middle: the ants go round the middle
  const soft = Selection.fromAlphaArray(Uint8Array.of(
    0, 40, 40, 40, 40, 0,
    0, 40, 128, 255, 40, 0,
    0, 40, 200, 255, 127, 0,
    0, 40, 40, 40, 40, 0,
  ), 6, 4)!;
  expect(soft.extent()).toEqual({ x: 1, y: 0, w: 4, h: 4 });
  expect(soft.outlineBox()).toEqual({ x: 2, y: 1, w: 2, h: 2 });
  // nothing that strong: its extent
  const faint = Selection.fromAlphaArray(Uint8Array.of(0, 60, 60, 0), 4, 1)!;
  expect(faint.outlineBox()).toEqual(faint.extent());
  // a 20 × 10 piece, faint all over with a strong 10 × 4 middle, half past the right edge of a 100 × 40 picture
  const mask = document.createElement('canvas');
  mask.width = 20; mask.height = 10;
  const g = mask.getContext('2d')!;
  g.fillStyle = 'rgba(255,255,255,0.2)'; g.fillRect(0, 0, 20, 10);
  g.fillStyle = '#fff'; g.fillRect(5, 3, 10, 4);
  const past = Selection.fromPiece({ mask, x: 90, y: 5 }, 100, 40)!;
  expect(past.extent()).toEqual({ x: 90, y: 5, w: 20, h: 10 });
  expect(past.outlineBox()).toEqual({ x: 95, y: 8, w: 10, h: 4 });
});

it('tells a soft selection from one with hard edges all round, its part past the picture\'s edges included', () => {
  const row = (...v: number[]) => Selection.fromAlphaArray(Uint8Array.from(v), v.length, 1)!;
  expect(row(0, 255, 255, 0).soft).toBe(false);
  expect(row(255, 255, 255, 255).soft).toBe(false);
  expect(row(0, 254, 255, 0).soft).toBe(true);
  expect(row(0, 0, 255, 1).soft).toBe(true);
  // (soft at its left end only, which is moved out of the picture and kept)
  const moved = row(0, 90, 255, 255).translate(-2, 0)!;
  expect([...moved.alpha()]).toEqual([255, 255, 0, 0]);
  expect(moved.soft).toBe(true);
});

it('tells all of the picture selected, at full strength, from anything less', () => {
  const of = (...a: number[]) => Selection.fromAlphaArray(Uint8Array.from(a), a.length / 2, 2)!;
  expect([Selection.all(3, 2).whole, of(255, 255, 255, 255).whole]).toEqual([true, true]);
  expect([of(255, 255, 255, 0).whole, of(255, 254, 255, 255).whole, of(200, 200, 200, 200).whole]).toEqual([false, false, false]);
  // (moved by a pixel and back it is all of it again)
  const moved = Selection.all(3, 2).translate(1, 0)!;
  expect([moved.whole, moved.translate(-1, 0)!.whole]).toEqual([false, true]);
});
