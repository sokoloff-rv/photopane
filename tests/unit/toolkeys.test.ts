// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createTools } from '../../src/tools/index';
import { GUIDE } from '../../src/ui/guidetext';
import { t, setLang, type Lang } from '../../src/i18n';

/** Each tool has its own button in the toolbar, so a key chooses one tool: these are the keys, toolbar order. */
const KEYS: Record<string, string> = {
  move: 'V', marquee: 'M', lasso: 'L', wand: 'W', crop: 'C', perspCrop: '', eyedropper: 'I', heal: 'J', brush: 'B',
  replace: '', stamp: 'S', eraser: 'E', gradient: 'G', bucket: '', blur: 'R', sharpen: '', smudge: '', dodge: 'O',
  burn: '', text: 'T', shape: 'U', hand: 'H',
};

describe('tool keys', () => {
  const tools = createTools();

  it('every tool has the key listed here, and no two tools share one', () => {
    expect(Object.fromEntries(tools.map(tl => [tl.id, tl.key]))).toEqual(KEYS);
    const keys = tools.map(tl => tl.key).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('they do not take the single keys the editor uses for other things', () => {
    // X and D: the colours; [ and ]: the brush size; digits: the opacity; / : lock transparency
    for (const k of ['X', 'D', '[', ']', '/', ...'0123456789']) expect(tools.find(tl => tl.key === k)?.id, k).toBeUndefined();
  });

  it('Help → Learn shows the key of each tool that has one, and none for a tool without one, in both languages', () => {
    const items = GUIDE.find(s => s.id === 'tools')!.items;
    for (const [L, lang] of [[0, 'ru'], [1, 'en']] as [0 | 1, Lang][]) {
      setLang(lang);
      for (const tl of tools) {
        const name = t(tl.nameKey);
        // an item of its own, or one about it and its neighbours ("Blur, Sharpen, and Smudge"): its key goes with the
        // first tool named there
        const own = items.find(it => it.t[L] === name);
        const first = items.find(it => it.t[L].startsWith(name));
        if (tl.key) expect((own ?? first)?.k, `${name} (${lang})`).toBe(tl.key);
        else expect(own?.k, `${name} (${lang})`).toBeUndefined();
      }
      // and no key shown that chooses nothing
      for (const it of items) if (it.k && /^[A-Z]$/.test(it.k)) {
        const tl = tools.find(x => x.key === it.k);
        expect(tl && it.t[L].startsWith(t(tl.nameKey)), `${it.t[L]}: ${it.k} (${lang})`).toBe(true);
      }
    }
  });
});
