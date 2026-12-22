import { describe, expect, it } from 'vitest';
import { OVERLAP, goOnOver } from '../../src/core/join';

/** The pixels drawn anew (`#`) around a picture, opaque (`.`), half transparent (`:`) or transparent (` `) elsewhere, as rows of text. */
function after(rows: string[]): string[] {
  const w = rows[0].length, all = rows.join(''), on = Uint8Array.from(all, c => +(c === '#')), px = new Uint8ClampedArray(all.length * 4);
  for (let i = 0; i < all.length; i++) px[i * 4 + 3] = { '.': 255, ':': 128, ' ': 0, '#': 0 }[all[i]]!;
  goOnOver(on, px, w, rows.length);
  return rows.map((_, y) => [...on.slice(y * w, y * w + w)].join(''));
}
const line = (s: string) => after([s])[0];

describe('where the layer of a new area goes on over the picture', () => {
  it('goes on from each side, as far as OVERLAP, and not past it', () => {
    const n = OVERLAP;
    expect(line('##' + '.'.repeat(3 * n) + '#')).toBe('11' + '2'.repeat(n) + '0'.repeat(n) + '2'.repeat(n) + '1');
    expect(after([...'##' + '.'.repeat(3 * n)])).toEqual([...'11' + '2'.repeat(n) + '0'.repeat(2 * n)]);
  });

  it('goes on past a corner, where neither the row nor the column has anything new', () => {
    const n = OVERLAP, dots = '.'.repeat(n + 2);
    expect(after(['#' + dots, ...Array.from({ length: n + 1 }, () => '.' + dots)])).toEqual([
      '1' + '2'.repeat(n) + '00', ...Array.from({ length: n }, () => '2' + '2'.repeat(n) + '00'), '0'.repeat(n + 3),
    ]);
  });

  it('takes opaque pixels only, those behind a soft edge too', () => {
    expect(line('#::..  ..')).toBe('100220022');
  });

  it('has nothing to go on from where nothing is new', () => {
    expect(line('..:. .')).toBe('000000');
  });
});
