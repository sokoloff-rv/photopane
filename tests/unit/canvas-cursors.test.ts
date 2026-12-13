// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { cursorCss, eyedropper } from '../../src/ui/cursors';
import { arrowBadgeCursor } from '../../src/ui/icons';
import { BrushTool, EraserTool } from '../../src/tools/brush';
import { StampTool } from '../../src/tools/retouch';

describe('custom pointers', () => {
  it('gives each action a distinct picture with the hotspot on the tip or centre', () => {
    const centered = ['move', 'crosshair', 'ew-resize', 'ns-resize', 'nwse-resize', 'nesw-resize', 'text', 'grab', 'grabbing'];
    const names = [...centered, 'default', 'progress', 'copy', 'pointer'];
    const images = new Set<string>();
    for (const name of names) {
      const match = /^url\("data:image\/svg\+xml,([^"]+)"\) (\d+) (\d+), (.*)$/.exec(cursorCss(name));
      expect(match, name).not.toBeNull();
      const svg = decodeURIComponent(match![1]);
      expect(svg).toContain('width="24" height="24" viewBox="0 0 24 24"');
      expect(svg, name).not.toContain('fill="#fff"');
      expect(match![4]).toBe(name);
      expect([+match![2], +match![3]]).toEqual(centered.includes(name) ? [12, 12] : name === 'pointer' ? [10, 1] : [1, 1]);
      images.add(svg);
    }
    expect(images.size).toBe(names.length);
  });

  it('draws the rotation arrow in dark ink with the same white outline as the other arrows', () => {
    const rotate = cursorCss('rotate');
    expect(rotate).toMatch(/\) 12 12, crosshair$/);
    expect(rotate).not.toBe(cursorCss('crosshair'));
    for (const css of [rotate, cursorCss('move'), cursorCss('ew-resize')]) {
      expect(decodeURIComponent(css)).toContain('fill="#111" stroke="#fff" stroke-width="1.25"');
    }
  });

  it('draws a slim crosshair with a centred dot and white outline underneath the dark ink', () => {
    const svg = decodeURIComponent(cursorCss('crosshair'));
    expect(svg).toContain('M11.25 11.25h1.5v1.5h-1.5z');
    expect(svg).toContain('fill="none" stroke-width="2"');
    expect(svg).toContain('stroke="none"');
  });

  it('keeps badge cursors, the sampler tip and the brush outline intact', () => {
    expect(eyedropper).toMatch(/\) 2 22, crosshair$/);
    for (const c of [eyedropper, arrowBadgeCursor('move'), 'none']) expect(cursorCss(c)).toBe(c);
  });

  it('Alt samples colour with Brush, chooses a source with Stamp, and leaves Eraser alone', () => {
    const p = { x: 5, y: 5, sx: 10, sy: 10, ctrl: false, alt: true, shift: false };
    expect(new BrushTool().cursorAt(p)).toBe(eyedropper);
    expect(new EraserTool().cursorAt(p)).toBe('none');
    expect(new StampTool().cursorAt(p)).toBe('crosshair');
    for (const tool of [new BrushTool(), new StampTool()]) expect(tool.cursorAt({ ...p, alt: false })).toBe('none');
  });
});
