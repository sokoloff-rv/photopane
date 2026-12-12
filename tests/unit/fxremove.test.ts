/**
 * An effect taken out of a layer's style (the cross of its row in the Layers panel, the remove button of a copy in
 * Layer Style; removeEffect): the only one of its kind is turned off as if unchecked, keeping its settings; of several
 * of a kind just that one goes from the list; with nothing left to list, the switch turning them all off goes too.
 */
import { describe, expect, it } from 'vitest';
import { LayerEffects, defaultEffects, defaultEffect, removeEffect, listedEffects, hasEffects } from '../../src/core/layer';

/** A red stroke and a blue one, a drop shadow hidden with its own eye, an inner glow. */
function styled(): LayerEffects {
  const fx = defaultEffects();
  fx.stroke = [
    { ...defaultEffect('stroke'), enabled: true, size: 6, color: { r: 255, g: 0, b: 0 } },
    { ...defaultEffect('stroke'), enabled: true, size: 12, color: { r: 0, g: 0, b: 255 } },
  ];
  fx.dropShadow = [{ ...defaultEffect('dropShadow'), enabled: false, _hidden: true, distance: 9 }];
  fx.innerGlow = { ...defaultEffect('innerGlow'), enabled: true, size: 7 };
  return fx;
}

describe('removeEffect', () => {
  it('turns the only one of a kind off, as unchecked in Layer Style, keeping its settings', () => {
    const fx = styled();
    removeEffect(fx, 'innerGlow', 0);
    expect(fx.innerGlow).toEqual({ ...defaultEffect('innerGlow'), enabled: false, size: 7 });
    // the one hidden with its own eye: no longer hidden, simply off (not listed)
    removeEffect(fx, 'dropShadow', 0);
    expect(fx.dropShadow).toHaveLength(1);
    expect(fx.dropShadow[0]).toEqual({ ...defaultEffect('dropShadow'), enabled: false, distance: 9 });
    expect(fx.dropShadow[0]._hidden).toBeUndefined();
    expect(fx.stroke.map(s => s.size)).toEqual([6, 12]);
    expect(listedEffects(fx)).toBe(true);
  });

  it('takes just that one of several of a kind out of the list, the others as they were', () => {
    const top = styled();
    removeEffect(top, 'stroke', 0);
    expect(top.stroke).toEqual([styled().stroke[1]]);
    const second = styled();
    removeEffect(second, 'stroke', 1);
    expect(second.stroke).toEqual([styled().stroke[0]]);
    // the last of them is then turned off, kept in the list
    removeEffect(second, 'stroke', 0);
    expect(second.stroke).toEqual([{ ...styled().stroke[0], enabled: false }]);
  });

  it('with the last listed effect gone, the switch turning them all off goes too; before that it stays', () => {
    const fx = styled();
    fx.disabled = true;
    removeEffect(fx, 'stroke', 1);
    removeEffect(fx, 'innerGlow', 0);
    // (others still listed: they stay off together)
    expect(fx.disabled).toBe(true);
    expect(hasEffects(fx)).toBe(false);
    removeEffect(fx, 'stroke', 0);
    expect(fx.disabled).toBe(true);
    removeEffect(fx, 'dropShadow', 0);
    expect(listedEffects(fx)).toBe(false);
    expect('disabled' in fx).toBe(false);
  });

  it('leaves the style as it was for an effect that is not there', () => {
    const fx = styled();
    removeEffect(fx, 'colorOverlay', 3);
    removeEffect(fx, 'stroke', 5);
    expect(fx).toEqual(styled());
  });
});
