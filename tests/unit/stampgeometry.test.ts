import { describe, expect, it } from 'vitest';
import { stampOffset } from '../../src/tools/stampgeometry';

describe('Clone Stamp sampling offset', () => {
  it('matches the pixels picked by fractional pointer coordinates', () => {
    expect(stampOffset({ x: 31.1, y: 40.9 }, { x: 121.9, y: 42.1 })).toEqual({ x: -90, y: -2 });
  });

  it('keeps the correct pixel when the brush overlaps a document edge', () => {
    expect(stampOffset({ x: 0.1, y: 0.9 }, { x: -0.1, y: 0.1 })).toEqual({ x: 1, y: 0 });
  });
});
