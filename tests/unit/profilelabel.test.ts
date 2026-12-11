import { describe, expect, it } from 'vitest';
import { parseIcc, profileLabel } from '../../src/core/colormgmt';
import { makeIcc } from '../../src/core/colorspace';

/** The profile's bytes with its name replaced by another of the same length or shorter (padded with zero bytes). */
function renamed(icc: Uint8Array, from: string, to: string): Uint8Array {
  const out = icc.slice();
  const at = new TextDecoder('latin1').decode(out).indexOf(from);
  expect(at, `"${from}" is the profile's name`).toBeGreaterThan(0);
  expect(to.length).toBeLessThanOrEqual(from.length);
  for (let i = 0; i < from.length; i++) out[at + i] = i < to.length ? to.charCodeAt(i) : 0;
  return out;
}

// The name of a document's working colour space in the status bar, the Color Profile window and Show Metadata.
describe('the name a document\'s colour profile is shown by', () => {
  it('is sRGB for a document without a profile of its own', () => {
    expect(profileLabel(null)).toBe('sRGB');
    expect(profileLabel(undefined)).toBe('sRGB');
    expect(profileLabel(parseIcc(null))).toBe('sRGB');
  });

  it('is plain sRGB for an embedded sRGB profile, whatever it calls itself', () => {
    const srgb = makeIcc('srgb');
    // by its name ("sRGB IEC61966-2.1")…
    expect(profileLabel(parseIcc(srgb))).toBe('sRGB');
    // …and by its colours alone, under a name that does not say so
    expect(profileLabel(parseIcc(renamed(srgb, 'sRGB IEC61966-2.1', 'Monitor profile 1')))).toBe('sRGB');
  });

  it('is the profile\'s own name for another colour space', () => {
    expect(profileLabel(parseIcc(makeIcc('p3')))).toBe('Display P3');
    expect(profileLabel(parseIcc(makeIcc('adobe')))).toBe('Compatible with Adobe RGB (1998)');
  });

  it('is sRGB for what the picture is not shown through: a profile that is damaged or of another colour model', () => {
    const p3 = makeIcc('p3');
    expect(profileLabel(parseIcc(p3.slice(0, 100)))).toBe('sRGB');
    const cmyk = p3.slice();
    cmyk.set([0x43, 0x4d, 0x59, 0x4b], 16); // 'CMYK' in the header's colour space field
    expect(profileLabel(parseIcc(cmyk))).toBe('sRGB');
  });

  it('is one tidy line: padding and line breaks in a name are dropped, a profile without a name is "RGB"', () => {
    // (a description shorter than the room the file gives it, the rest zero bytes)
    expect(profileLabel(parseIcc(renamed(makeIcc('p3'), 'Display P3', 'Wide')))).toBe('Wide');
    expect(profileLabel({ name: '  Camera\r\nRGB\tv2\0\0 ' })).toBe('Camera RGB v2');
    expect(profileLabel({ name: '' })).toBe('RGB');
    expect(profileLabel({ name: '\0\0' })).toBe('RGB');
    expect(profileLabel(parseIcc(renamed(makeIcc('p3'), 'Display P3', '')))).toBe('RGB');
  });
});
