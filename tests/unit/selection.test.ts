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
