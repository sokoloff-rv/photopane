// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { docSizeProblem, MAX_DOC_SIDE, MAX_DOC_AREA, pxToCm, cmToPx } from '../../src/ui/docdialogs';

describe('the largest picture that can be made', () => {
  it('allows up to 30000 px a side and 16384 × 16384 px in all', () => {
    expect(MAX_DOC_SIDE).toBe(30000);
    expect(MAX_DOC_AREA).toBe(16384 * 16384);
    expect(docSizeProblem(1, 1)).toBeNull();
    expect(docSizeProblem(16384, 16384)).toBeNull();
    expect(docSizeProblem(30000, 8947)).toBeNull();
    expect(docSizeProblem(8947, 30000)).toBeNull();
  });

  it('refuses a side over 30000 px, however thin the picture', () => {
    expect(docSizeProblem(30001, 1)).toBeTypeOf('string');
    expect(docSizeProblem(1, 30001)).toBeTypeOf('string');
  });

  it('refuses more pixels than a canvas holds, though each side is allowed', () => {
    expect(docSizeProblem(16385, 16384)).toBeTypeOf('string');
    expect(docSizeProblem(30000, 8948)).toBeTypeOf('string');
    expect(docSizeProblem(20000, 20000)).toBeTypeOf('string');
  });

  it('lets a picture already longer than 30000 px keep its longest side, so that it can be made smaller', () => {
    const now = { width: 40000, height: 2000 };
    expect(docSizeProblem(40000, 2000, now)).toBeNull();
    expect(docSizeProblem(2000, 40000, now)).toBeNull();
    expect(docSizeProblem(35000, 1750, now)).toBeNull();
    expect(docSizeProblem(40001, 2000, now)).toBeTypeOf('string');
    expect(docSizeProblem(40000, 8000, now)).toBeTypeOf('string');
    // (a smaller picture gives no more room than the usual limit)
    expect(docSizeProblem(30001, 100, { width: 800, height: 600 })).toBeTypeOf('string');
  });

  it('says the size asked for and the limits', () => {
    const why = docSizeProblem(20000, 20000)!;
    expect(why.replace(/[\s\u00a0\u202f,]/g, '')).toContain('20000×20000');
    expect(why.replace(/[\s\u00a0\u202f,]/g, '')).toContain('30000');
    // just over the limit never reads as the limit itself: megapixels are rounded up, the limit down
    const just = docSizeProblem(16385, 16384)!.replace(/,/g, '.');
    expect(just).toContain('268.5');
    expect(just).toContain('268.4');
  });
});

describe('sizes in centimetres', () => {
  it('pixels are so many centimetres at the resolution', () => {
    expect(pxToCm(300, 300)).toBeCloseTo(2.54, 10);
    expect(pxToCm(200, 72)).toBeCloseTo(7.0556, 4);
    expect(pxToCm(30000, 72)).toBeCloseTo(1058.3333, 4);
  });

  it('centimetres give whole pixels, at least one', () => {
    expect(cmToPx(2.54, 300)).toBe(300);
    expect(cmToPx(10, 300)).toBe(1181);
    expect(cmToPx(10, 72)).toBe(283);
    expect(cmToPx(0.01, 72)).toBe(1);
  });

  it('a printed size kept through another resolution gives the very pixels back', () => {
    for (const from of [1, 72, 96, 150.5, 300, 1200, 30000]) for (const px of [1, 7, 99, 640, 1178, 2999, 30000]) {
      expect(cmToPx(pxToCm(px, from), from), `${px} px at ${from}`).toBe(px);
    }
  });
});
