// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createTools } from '../../src/tools/index';
import { parseHiddenTools, toolbarItems, TOOL_GROUP_STARTS, ALWAYS_SHOWN } from '../../src/ui/hiddentools';

/** The toolbar's tools in their order (as tools/index.ts makes them). */
const IDS = ['move', 'marquee', 'lasso', 'wand', 'crop', 'perspCrop', 'eyedropper', 'heal', 'brush', 'replace', 'stamp', 'eraser',
  'gradient', 'bucket', 'blur', 'sharpen', 'dodge', 'burn', 'text', 'shape', 'smudge', 'hand'];

describe('the toolbar with hidden tools', () => {
  it('the tools are made in this order', () => {
    expect(createTools().map(tl => tl.id)).toEqual(IDS);
  });

  it('with nothing hidden: every tool, a separator before each group but the first', () => {
    const items = toolbarItems(IDS, []);
    expect(items.filter(x => x !== '-')).toEqual(IDS);
    expect(items.filter(x => x === '-').length).toBe(TOOL_GROUP_STARTS.length - 1);
    expect(items.join(' ')).toBe('move - marquee lasso wand - crop perspCrop - eyedropper heal brush replace stamp eraser - gradient bucket - blur sharpen - dodge burn - text shape - smudge - hand');
  });

  it('a hidden tool leaves no gap; a group start hidden keeps the separator before the rest of its group', () => {
    expect(toolbarItems(IDS, ['lasso', 'marquee']).slice(0, 4)).toEqual(['move', '-', 'wand', '-']);
    expect(toolbarItems(IDS, new Set(['crop'])).slice(4, 8)).toEqual(['wand', '-', 'perspCrop', '-']);
  });

  it('a group hidden whole leaves no separator of its own: never two in a row, none at the start or the end', () => {
    const check = (hidden: string[]) => {
      const items = toolbarItems(IDS, hidden);
      expect(items[0], hidden.join()).not.toBe('-');
      expect(items[items.length - 1], hidden.join()).not.toBe('-');
      items.forEach((x, i) => { if (x === '-') expect(items[i + 1], hidden.join()).not.toBe('-'); });
      expect(items.filter(x => x !== '-'), hidden.join()).toEqual(IDS.filter(id => !hidden.includes(id)));
      return items;
    };
    expect(check(['crop', 'perspCrop']).join(' ')).toContain('wand - eyedropper');
    // the last group (Hand) hidden: no separator after Smudge
    expect(check(['hand']).slice(-2)).toEqual(['-', 'smudge']);
    expect(check(['text', 'shape', 'smudge', 'hand']).slice(-3)).toEqual(['-', 'dodge', 'burn']);
    // everything but Move: Move alone
    expect(check(IDS.filter(id => id !== 'move'))).toEqual(['move']);
    // even Move hidden (the toolbar never asks for it): no separator first
    expect(check(['move', 'marquee', 'lasso', 'wand'])[0]).toBe('crop');
    // every subset of groups hidden
    const groups: string[][] = [];
    IDS.forEach(id => { if (TOOL_GROUP_STARTS.includes(id)) groups.push([]); groups[groups.length - 1].push(id); });
    for (let mask = 0; mask < 1 << groups.length; mask++) check(groups.filter((_, i) => mask & (1 << i)).flat());
  });

  it('the remembered list keeps only this version\'s tools, each once, never Move, and nothing else', () => {
    expect(parseHiddenTools(['brush', 'future-tool', 'stamp', 'brush', 42, null, ALWAYS_SHOWN, 'hand'], IDS)).toEqual(['brush', 'stamp', 'hand']);
    expect(parseHiddenTools(undefined, IDS)).toEqual([]);
    expect(parseHiddenTools('brush', IDS)).toEqual([]);
    expect(parseHiddenTools({ 0: 'brush' }, IDS)).toEqual([]);
    expect(parseHiddenTools([], IDS)).toEqual([]);
  });
});
