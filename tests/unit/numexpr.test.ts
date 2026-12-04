import { describe, expect, it } from 'vitest';
import { evalNumber } from '../../src/ui/numexpr';

describe('arithmetic in numeric fields', () => {
  it.each([
    ['1920*2', 3840],
    ['300 + 50', 350],
    ['(400-100)/2', 150],
    ['(10+5)/3', 5],
    ['-4', -4],
    ['+7', 7],
    ['--3', 3],
    ['2+3*4', 14],
    ['(2+3)*4', 20],
    ['10/4', 2.5],
    ['1,5*2', 3],
    ['.5+.25', 0.75],
    ['3 × 4', 12],
    ['10 − 4', 6],
    ['1e3', 1000],
    ['  42  ', 42],
    ['2*(3+(4-1))', 12],
  ])('%s = %d', (text, value) => {
    expect(evalNumber(text)).toBeCloseTo(value, 10);
  });

  it('skips the unit after a number', () => {
    expect(evalNumber('50%')).toBe(50);
    expect(evalNumber('4 px')).toBe(4);
    expect(evalNumber('45°')).toBe(45);
    expect(evalNumber('12 пикс.')).toBe(12);
    expect(evalNumber('100px*2')).toBe(200);
  });

  it.each(['', ' ', 'abc', '1+', '*2', '(1+2', '1+2)', '1 2', '1/0', '5/(2-2)', '1..2', '2**3', '1e999', '()'])('%j is not a number', text => {
    expect(evalNumber(text)).toBeNull();
  });

  it('gives up on brackets nested too deep instead of failing', () => {
    expect(evalNumber('('.repeat(200000) + '1' + ')'.repeat(200000))).toBeNull();
  });
});
