import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { GOOGLE_FONTS, googleNamePreviews } from '../../src/core/gfonts';
import { GFONT_PREVIEWS } from '../../src/data/gfontpreviews';

/**
 * The names of the Google Fonts families drawn in their own fonts (data/gfontpreviews.ts, made by
 * scripts/gfont-previews.mjs): the font menu shows these pictures and so asks the network for nothing. The data has to
 * match the catalogue (a family added to it needs the script run again) and be what the menu can draw.
 */
describe('the drawn names of the Google Fonts catalogue', () => {
  it('every family of the catalogue has one, in the catalogue\'s order, and there are no others', () => {
    expect(GFONT_PREVIEWS.map(r => r[0])).toEqual(GOOGLE_FONTS.map(g => g.family));
  });

  it('each is a path of whole numbers the menu can draw, as wide as a name of that length would be', () => {
    for (const [family, em, width, path] of GFONT_PREVIEWS) {
      const what = `the preview of ${family}`;
      expect([64, 100], what).toContain(em);
      // an absolute move first, then relative moves, lines and curves only; whole numbers
      expect(path, what).toMatch(/^M-?\d+[ -]\d+(?:[mhvlqtc]-?\d+(?:[ -]\d+)*)+$/);
      // (the widest name of the catalogue is about 14 em; none is thinner than a letter)
      expect(width / em, what).toBeGreaterThan(0.5);
      expect(width / em, what).toBeLessThan(16);
      // the drawing stays about the line of the row: within 2 em above the baseline and 1 em below it, from the
      // start of the name to a little past its end
      let x = 0, y = 0;
      for (const [, c, args] of path.matchAll(/([Mmhvlqtc])([^Mmhvlqtc]*)/g)) {
        const n = (args.match(/-?\d+/g) ?? []).map(Number);
        const per = { M: 2, m: 2, h: 1, v: 1, l: 2, q: 4, t: 2, c: 6 }[c]!;
        expect(n.length % per, `${what}: the numbers of "${c}"`).toBe(0);
        for (let i = 0; i < n.length; i += per) {
          if (c === 'M') { x = n[i]; y = n[i + 1]; }
          else if (c === 'h') x += n[i];
          else if (c === 'v') y += n[i];
          else { x += n[i + per - 2]; y += n[i + per - 1]; }
          if (x < -em || x > width + em || y < -2 * em || y > em) throw new Error(`${what} leaves its line at ${x}, ${y}`);
        }
      }
    }
  });

  it('the menu gets them by family, loaded apart from the app\'s main code', async () => {
    const map = await googleNamePreviews();
    expect(map.size).toBe(GOOGLE_FONTS.length);
    expect(map.get('Roboto')).toEqual({ em: GFONT_PREVIEWS[0][1], width: GFONT_PREVIEWS[0][2], path: GFONT_PREVIEWS[0][3] });
    // (only a dynamic import names the data: it stays out of the bundle the app starts with)
    const uses = ['src/core/gfonts.ts', 'src/ui/fontpicker.ts'].map(f => readFileSync(f, 'utf8')).join('\n').match(/.*gfontpreviews['"].*/g) ?? [];
    expect(uses).toHaveLength(1);
    expect(uses[0]).toContain("import('../data/gfontpreviews')");
  });

  it('they are compact: under 600 KB of text, and only the one family kept as it is has a path over the limit of the others', () => {
    expect(readFileSync('src/data/gfontpreviews.ts', 'utf8').length).toBeLessThan(600_000);
    // (scripts/gfont-previews.mjs: a name over 8000 characters is straightened; Rubik 80s Fade, nothing but dots, is not)
    expect(GFONT_PREVIEWS.filter(r => r[3].length > 8000).map(r => r[0])).toEqual(['Rubik 80s Fade']);
  });
});
