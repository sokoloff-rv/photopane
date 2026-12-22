// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { Layer, type LayerEffects } from '../../src/core/layer';
import { changeReach, effectsReach } from '../../src/core/effects';

beforeAll(() => installFakeCanvas());

/** A layer in a group in another group. */
function nested() {
  const outer = new Layer('group', 'outer'), inner = new Layer('group', 'inner'), l = new Layer('text', 'text');
  outer.children.push(inner); inner.parent = outer;
  inner.children.push(l); l.parent = inner;
  return { outer, inner, l };
}
const shadow = (l: Layer, distance: number) => { Object.assign(l.effects.dropShadow[0], { enabled: true, distance, size: 10 }); return effectsReach(l.effects); };

describe('how far around a layer a change of its pixels shows', () => {
  it('is nothing without styles, or with all of them turned off', () => {
    const { inner, l } = nested();
    expect(changeReach(l)).toBe(0);
    shadow(l, 30); l.effects.disabled = true;
    shadow(inner, 30); inner.effects.dropShadow[0].enabled = false;
    expect(changeReach(l)).toBe(0);
  });

  it('is the reach of its own style and, around that, of the styles of the groups it is in', () => {
    const { outer, inner, l } = nested();
    const a = shadow(l, 30);
    expect(a).toBeGreaterThanOrEqual(30);
    expect(changeReach(l)).toBe(Math.ceil(a));
    const b = shadow(inner, 50);
    expect(changeReach(l)).toBe(Math.ceil(a + b));
    Object.assign(outer.effects.stroke[0], { enabled: true, size: 7 });
    expect(changeReach(l)).toBe(Math.ceil(a + b + effectsReach(outer.effects)));
  });

  it('is not known where a gradient in a group\'s style follows all the group holds; the layer\'s own, and other styles, stay around the layer', () => {
    const kinds: [string, (e: LayerEffects) => void, boolean][] = [
      ['gradient overlay', e => { e.gradientOverlay[0].enabled = true; }, true],
      ['gradient stroke', e => { e.stroke[0].enabled = true; e.stroke[0].fill = 'gradient'; }, true],
      ['inner shadow', e => { e.innerShadow[0].enabled = true; }, false],
      ['inner glow', e => { e.innerGlow.enabled = true; }, false],
      ['satin', e => { e.satin.enabled = true; }, false],
    ];
    for (const [name, on, anywhere] of kinds) {
      const own = nested(), group = nested();
      on(own.l.effects); on(group.outer.effects);
      const r = Math.ceil(effectsReach(own.l.effects));
      expect(changeReach(own.l), `${name} of the layer`).toBe(r);
      expect(changeReach(group.l), `${name} of a group`).toBe(anywhere ? null : r);
    }
  });
});
