// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TEXT_SIZES, readTextSize, getTextSize, setTextSize, resetTextSize } from '../../src/ui/textsize';

describe('the interface text size', () => {
  it('offers Normal, Large and Extra large, in that order', () => {
    expect(TEXT_SIZES).toEqual(['normal', 'large', 'xlarge']);
  });

  it('reads what was kept, and Normal for nothing kept or anything unknown', () => {
    expect(readTextSize('large')).toBe('large');
    expect(readTextSize('xlarge')).toBe('xlarge');
    expect(readTextSize('normal')).toBe('normal');
    expect(readTextSize(null)).toBe('normal');
    for (const v of ['small', 'huge', 'LARGE', '', '1']) expect(readTextSize(v)).toBe('normal');
  });

  it('starts at Normal, with nothing on the page or in storage', () => {
    expect(getTextSize()).toBe('normal');
    expect(document.documentElement.hasAttribute('data-text-size')).toBe(false);
  });

  it('applies a size at once and keeps it; Normal and the reset leave nothing behind', () => {
    setTextSize('xlarge');
    expect(getTextSize()).toBe('xlarge');
    expect(document.documentElement.dataset.textSize).toBe('xlarge');
    expect(localStorage.getItem('pp.textSize')).toBe('xlarge');

    setTextSize('large');
    expect(document.documentElement.dataset.textSize).toBe('large');
    expect(localStorage.getItem('pp.textSize')).toBe('large');

    setTextSize('normal');
    expect(document.documentElement.hasAttribute('data-text-size')).toBe(false);
    expect(localStorage.getItem('pp.textSize')).toBeNull();

    setTextSize('xlarge');
    resetTextSize();
    expect(getTextSize()).toBe('normal');
    expect(document.documentElement.hasAttribute('data-text-size')).toBe(false);
    expect(localStorage.getItem('pp.textSize')).toBeNull();
  });
});
