import { describe, it, expect } from 'vitest';
import { arrowBadgeCursor } from '../../src/ui/icons';

/** The SVG of a `url("data:image/svg+xml,…") x y, fallback` cursor, and its hotspot and fallback. */
function parse(c: string) {
  const m = /^url\("data:image\/svg\+xml,([^"]+)"\) (\d+) (\d+), ([a-z-]+)$/.exec(c);
  expect(m, c).not.toBeNull();
  return { svg: decodeURIComponent(m![1]), x: +m![2], y: +m![3], fallback: m![4] };
}
/** The badge's two copies: the white halo under it and the black icon on top. */
function layers(svg: string) {
  const m = /<g stroke="#fff" stroke-width="5">(.*?)<\/g><g stroke="#000" stroke-width="2\.2">(.*?)<\/g><\/g><\/svg>$/.exec(svg);
  expect(m, svg).not.toBeNull();
  return { halo: m![1], icon: m![2] };
}

// The cursors over a point that is grabbed and moved on its own: the arrow with the icon of what happens to it
describe('the arrow cursors with the badges of Perspective, Distort and Perspective Crop', () => {
  it('are 32 × 32 pictures with the hotspot at the arrow\'s tip, each with its own badge', () => {
    const all = ['perspective', 'distort', 'perspCrop'].map(n => arrowBadgeCursor(n));
    for (const c of all) {
      const p = parse(c);
      expect(p.svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="32" height="32" viewBox="0 0 32 32"/);
      expect([p.x, p.y, p.fallback]).toEqual([1, 1, 'default']);
      expect(layers(p.svg).icon.length).toBeGreaterThan(20);
    }
    expect(new Set(all).size).toBe(3);
    expect(arrowBadgeCursor('distort')).toBe(arrowBadgeCursor('distort'));
  });

  it('put the white halo round every part of the badge: Distort\'s filled corner handles, Perspective\'s thin grid', () => {
    const distort = layers(parse(arrowBadgeCursor('distort')).svg);
    // the handles are filled and drawn without a line of their own; in the halo they get the white line round them
    expect(distort.icon.match(/<rect [^>]*stroke="none"/g)).toHaveLength(4);
    expect(distort.halo.match(/<rect /g)).toHaveLength(4);
    expect(distort.halo).not.toMatch(/stroke=/);
    const perspective = layers(parse(arrowBadgeCursor('perspective')).svg);
    expect(perspective.icon).toMatch(/stroke-width="1\.25"/);
    expect(perspective.halo).not.toMatch(/stroke-width=/);
  });

  it('leave the badges without such parts as they were', () => {
    const crop = layers(parse(arrowBadgeCursor('perspCrop')).svg);
    expect(crop.halo).toBe(crop.icon);
  });
});
