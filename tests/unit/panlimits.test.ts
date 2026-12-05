import { describe, expect, it } from 'vitest';
import { panLimits, PAN_KEEP } from '../../src/ui/panlimits';

// the part of a 1200 × 800 view the rulers leave free (an 18-pixel band at the top and left)
const VIEW = { x: 18, y: 18, w: 1182, h: 782 };

/** How much of the picture is left in sight when it is pushed as far as it goes towards each side. */
function strips(w: number, h: number, overscroll: boolean) {
  const r = panLimits(VIEW, w, h, overscroll);
  return {
    right: VIEW.x + VIEW.w - r.x.max, left: r.x.min + w - VIEW.x,
    down: VIEW.y + VIEW.h - r.y.max, up: r.y.min + h - VIEW.y,
  };
}
const all = (n: number) => ({ right: n, left: n, down: n, up: n });
const centred = (w: number, h: number) => {
  const x = VIEW.x + (VIEW.w - w) / 2, y = VIEW.y + (VIEW.h - h) / 2;
  return { x: { min: x, max: x }, y: { min: y, max: y } };
};

describe('how far the picture can be moved in the view', () => {
  it('keeps the same 64-pixel strip in sight on every side, Workspace scrolling on or off, once the picture is larger than the view', () => {
    expect(PAN_KEEP).toBe(64);
    for (const [w, h] of [[1183, 783], [3000, 2000], [64000, 9000]]) {
      for (const over of [false, true]) expect(strips(w, h, over), `${w} × ${h}, overscroll ${over}`).toEqual(all(64));
      expect(panLimits(VIEW, w, h, false)).toEqual(panLimits(VIEW, w, h, true));
    }
  });

  it('lets a larger picture be scrolled into view from edge to edge', () => {
    const r = panLimits(VIEW, 3000, 2000, false);
    expect(r.x.min).toBeLessThanOrEqual(VIEW.x + VIEW.w - 3000);
    expect(r.x.max).toBeGreaterThanOrEqual(VIEW.x);
    expect(r.y.min).toBeLessThanOrEqual(VIEW.y + VIEW.h - 2000);
    expect(r.y.max).toBeGreaterThanOrEqual(VIEW.y);
  });

  it('keeps a picture that fits entirely centred when Workspace scrolling is off', () => {
    for (const [w, h] of [[1, 1], [300, 200], [1182, 782], [40, 700]]) {
      expect(panLimits(VIEW, w, h, false), `${w} × ${h}`).toEqual(centred(w, h));
    }
  });

  it('moves a picture that fits entirely by the same rule when Workspace scrolling is on: a 64-pixel strip, all of a shorter side', () => {
    expect(strips(300, 200, true)).toEqual(all(64));
    expect(strips(1182, 782, true)).toEqual(all(64));
    // a side shorter than the strip stays in sight whole, at either end of the view
    expect(panLimits(VIEW, 40, 30, true)).toEqual({ x: { min: VIEW.x, max: VIEW.x + VIEW.w - 40 }, y: { min: VIEW.y, max: VIEW.y + VIEW.h - 30 } });
    // the centred place is within reach
    const r = panLimits(VIEW, 300, 200, true), c = centred(300, 200);
    expect(r.x.min).toBeLessThan(c.x.min);
    expect(r.x.max).toBeGreaterThan(c.x.max);
  });

  it('moves a picture larger than the view along one side only by the same rule along both, Workspace scrolling on or off', () => {
    // wide and low: hidden at the sides, so it also goes up and down until 64 px are left
    for (const over of [false, true]) expect(strips(4000, 150, over), `wide, overscroll ${over}`).toEqual(all(64));
    // tall and narrow, the other way round
    for (const over of [false, true]) expect(strips(150, 4000, over), `tall, overscroll ${over}`).toEqual(all(64));
    // a single hidden pixel is enough
    expect(strips(1183, 200, false)).toEqual(all(64));
    expect(panLimits(VIEW, 1182, 200, false)).toEqual(centred(1182, 200));
  });

  it('never needs more of the picture in sight than the view holds', () => {
    // a view narrower than the strip: the picture fills it and can still be scrolled end to end
    expect(panLimits({ x: 0, y: 0, w: 50, h: 50 }, 400, 30, false)).toEqual({ x: { min: -350, max: 0 }, y: { min: 0, max: 20 } });
  });
});
