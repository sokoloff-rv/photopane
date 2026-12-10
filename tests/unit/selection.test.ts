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
