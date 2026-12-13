// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installFakeCanvas } from '../helpers/fakecanvas';
import { Doc } from '../../src/core/document';
import { Layer, newRasterLayer, defaultEffect, defaultEffects, LayerEffects } from '../../src/core/layer';
import { hasStyle, styleOf, applyStyle, copyStyle, copiedStyle, pasteStyle, forgetCopiedStyle } from '../../src/core/stylecopy';

beforeAll(() => installFakeCanvas());
afterEach(() => forgetCopiedStyle());

/** A gradient kept from a PSD with a glow (plain data, as the file reader leaves it). */
const kept = () => ({ gradient: { name: 'Kept', colors: [{ r: 10, g: 20, b: 30 }, { r: 200, g: 100, b: 0 }] }, method: 'perceptual', shown: { r: 10, g: 20, b: 30 } });

/** A style with two strokes, two drop shadows, a glow keeping a PSD gradient, a hidden satin, and fill at 40 %. */
function styled(name = 'Styled') {
  const l = newRasterLayer(name, 20, 20);
  const fx = l.effects;
  fx.stroke = [
    { ...defaultEffect('stroke'), enabled: true, size: 4, color: { r: 255, g: 0, b: 0 } },
    { ...defaultEffect('stroke'), enabled: true, size: 9, color: { r: 0, g: 0, b: 255 }, position: 'inside' },
  ];
  fx.dropShadow = [
    { ...defaultEffect('dropShadow'), enabled: true, distance: 7 },
    { ...defaultEffect('dropShadow'), enabled: false, _hidden: true, distance: 12 },
  ];
  fx.outerGlow = { ...defaultEffect('outerGlow'), enabled: true, color: { r: 10, g: 20, b: 30 }, fileGradient: kept() };
  fx.satin = { ...defaultEffect('satin'), enabled: false, _hidden: true };
  l.fillOpacity = 0.4;
  l.blend = 'multiply';
  l.opacity = 0.7;
  return l;
}
const plain = (name = 'Plain') => newRasterLayer(name, 20, 20);

describe('Copy / Paste Layer Style', () => {
  it('a layer has a style with an effect listed under it (hidden with its eye too) or with a fill less than full', () => {
    expect(hasStyle(plain())).toBe(false);
    const l = plain();
    l.blend = 'screen'; l.opacity = 0.5;
    expect(hasStyle(l)).toBe(false);
    l.fillOpacity = 0.99;
    expect(hasStyle(l)).toBe(true);
    const h = plain();
    h.effects.satin = { ...defaultEffect('satin'), enabled: false, _hidden: true };
    expect(hasStyle(h)).toBe(true);
    const e = plain();
    e.effects.stroke.push({ ...defaultEffect('stroke'), enabled: true });
    expect(hasStyle(e)).toBe(true);
    // a group's fill is always full: its effects alone make its style
    const g = new Layer('group', 'G');
    g.fillOpacity = 0.5;
    expect(hasStyle(g)).toBe(false);
    g.effects.colorOverlay[0].enabled = true;
    expect(hasStyle(g)).toBe(true);
  });

  it('copies every effect, the lists of strokes and shadows whole, the gradient a glow keeps from a PSD, and the fill; not the blend mode or opacity', () => {
    const src = styled();
    const s = styleOf(src);
    expect(s.effects).toEqual(src.effects);
    expect(s.effects.stroke).toHaveLength(2);
    expect(s.effects.dropShadow[1]).toMatchObject({ enabled: false, _hidden: true, distance: 12 });
    expect(s.effects.outerGlow.fileGradient).toEqual(kept());
    expect(s.fillOpacity).toBe(0.4);
    expect(Object.keys(s).sort()).toEqual(['effects', 'fillOpacity']);

    const dst = plain();
    dst.blend = 'screen'; dst.opacity = 0.3;
    expect(applyStyle(dst, s)).toBe(true);
    expect(dst.effects).toEqual(src.effects);
    expect(dst.fillOpacity).toBe(0.4);
    expect(dst.blend).toBe('screen');
    expect(dst.opacity).toBe(0.3);
  });

  it('what is copied shares nothing with the layer: changing its style afterwards does not change what is pasted', () => {
    const src = styled();
    copyStyle(src);
    const before = JSON.stringify(copiedStyle());
    src.effects.stroke[0].size = 50;
    src.effects.stroke.push({ ...defaultEffect('stroke'), enabled: true });
    src.effects.outerGlow.fileGradient!.shown.r = 99;
    (src.effects.outerGlow.fileGradient!.gradient as any).name = 'Changed';
    src.fillOpacity = 1;
    expect(JSON.stringify(copiedStyle())).toBe(before);
    const dst = plain();
    pasteStyle([dst]);
    expect(dst.effects.stroke.map(f => f.size)).toEqual([4, 9]);
    expect(dst.effects.outerGlow.fileGradient!.shown.r).toBe(10);
    expect(dst.fillOpacity).toBe(0.4);
  });

  it('pasted to several layers, each gets its own copy: changing one does not change the others or what is kept', () => {
    copyStyle(styled());
    const a = plain('A'), b = plain('B');
    expect(pasteStyle([a, b])).toEqual([a, b]);
    expect(a.effects).toEqual(b.effects);
    expect(a.effects).not.toBe(b.effects);
    expect(a.effects.stroke).not.toBe(b.effects.stroke);
    expect(a.effects.outerGlow.fileGradient).not.toBe(b.effects.outerGlow.fileGradient);
    a.effects.stroke[1].size = 1;
    a.effects.outerGlow.fileGradient!.shown.g = 0;
    expect(b.effects.stroke[1].size).toBe(9);
    expect(b.effects.outerGlow.fileGradient!.shown.g).toBe(20);
    expect(copiedStyle()!.effects.stroke[1].size).toBe(9);
    expect(copiedStyle()!.effects.outerGlow.fileGradient!.shown.g).toBe(20);
  });

  it('replaces the style whole, not adding to it: effects the target had and the copied style has not are gone', () => {
    const src = plain('Src');
    src.effects.colorOverlay[0] = { ...defaultEffect('colorOverlay'), enabled: true, color: { r: 0, g: 255, b: 0 } };
    copyStyle(src);
    const dst = styled('Dst');
    pasteStyle([dst]);
    const want: LayerEffects = defaultEffects();
    want.colorOverlay[0] = { ...defaultEffect('colorOverlay'), enabled: true, color: { r: 0, g: 255, b: 0 } };
    expect(dst.effects).toEqual(want);
    expect(dst.fillOpacity).toBe(1);
    expect(dst.blend).toBe('multiply');
    expect(dst.opacity).toBe(0.7);
  });

  it('a group takes the effects; its fill stays full. A layer given a group\'s style gets a full fill', () => {
    copyStyle(styled());
    const g = new Layer('group', 'G');
    pasteStyle([g]);
    expect(g.effects.stroke).toHaveLength(2);
    expect(g.fillOpacity).toBe(1);
    expect(g.blend).toBe('pass-through');

    const grp = new Layer('group', 'G2');
    grp.effects.bevel.enabled = true;
    copyStyle(grp);
    const l = styled();
    pasteStyle([l]);
    expect(l.effects.bevel.enabled).toBe(true);
    expect(l.effects.stroke.every(f => !f.enabled)).toBe(true);
    expect(l.fillOpacity).toBe(1);
  });

  it('nothing copied: nothing pasted; a layer that has the style already is left as it is (no step to make)', () => {
    expect(copiedStyle()).toBeNull();
    const l = plain();
    const v = l.version;
    expect(pasteStyle([l])).toEqual([]);
    const src = styled();
    copyStyle(src);
    const same = styled('Same'), other = plain('Other');
    const sv = same.version;
    expect(pasteStyle([same, other])).toEqual([other]);
    expect(same.version).toBe(sv);
    expect(l.version).toBe(v);
    expect(other.version).toBeGreaterThan(0);
  });

  it('one History step: undo gives each layer its own style back exactly, a kept PSD gradient too; redo the pasted one', () => {
    const d = new Doc('Test', 20, 20);
    const src = d.add(styled('Src'));
    const a = d.add(plain('A'));
    const b = d.add(plain('B'));
    b.effects.innerGlow = { ...defaultEffect('innerGlow'), enabled: true, color: { r: 1, g: 2, b: 3 }, fileGradient: { ...kept(), shown: { r: 1, g: 2, b: 3 } } };
    b.fillOpacity = 0.25;
    d.history.push('open');
    const was = { a: JSON.stringify(a.effects), b: JSON.stringify(b.effects) };
    copyStyle(src);
    expect(pasteStyle([a, b])).toHaveLength(2);
    d.history.push('cmd.pasteStyle');
    const pasted = JSON.stringify(src.effects);

    d.history.undo();
    const [ua, ub] = [d.find(a.id)!, d.find(b.id)!];
    expect(JSON.stringify(ua.effects)).toBe(was.a);
    expect(JSON.stringify(ub.effects)).toBe(was.b);
    expect(ub.effects.innerGlow.fileGradient).toEqual({ ...kept(), shown: { r: 1, g: 2, b: 3 } });
    expect(ua.fillOpacity).toBe(1);
    expect(ub.fillOpacity).toBe(0.25);

    d.history.redo();
    const [ra, rb] = [d.find(a.id)!, d.find(b.id)!];
    expect(JSON.stringify(ra.effects)).toBe(pasted);
    expect(JSON.stringify(rb.effects)).toBe(pasted);
    expect(ra.fillOpacity).toBe(0.4);
    expect(rb.fillOpacity).toBe(0.4);
  });
});
