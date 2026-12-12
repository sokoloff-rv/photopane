// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { createTools } from '../../src/tools/index';
import { GUIDE } from '../../src/ui/guidetext';
import { TOOL_GUIDE } from '../../src/ui/hiddentools';
import { t, setLang, type Lang } from '../../src/i18n';

/** A tool's right click → Show Help opens Help → Learn at the item TOOL_GUIDE names for it. */
describe('Show Help of a toolbar tool', () => {
  const tools = createTools();
  const items = GUIDE.flatMap(s => s.items.map(it => ({ ...it, section: s.id })));

  it('the menus\' items, in both languages', () => {
    const both = (key: string) => (['ru', 'en'] as Lang[]).map(l => { setLang(l); return t(key); });
    expect(both('tools.hide')).toEqual(['Скрыть с панели инструментов', 'Hide from Toolbar']);
    expect(both('tools.help')).toEqual(['Показать справку', 'Show Help']);
    expect(both('tools.return')).toEqual(['Вернуть на панель инструментов', 'Return to Toolbar']);
  });

  it('the guide\'s Tools intro names the items of the hidden tool\'s button menu as the menu does', () => {
    const intro = GUIDE.find(s => s.id === 'tools')!.intro!;
    expect(intro[0]).toContain('правый клик по ней открывает меню с пунктами «Вернуть на панель инструментов» и «Показать справку»');
    expect(intro[1]).toContain('right-click it for a menu with Return to Toolbar and Show Help');
  });

  it('every toolbar tool has an entry, and only they', () => {
    expect(Object.keys(TOOL_GUIDE).sort()).toEqual(tools.map(tl => tl.id).sort());
  });

  it('each entry is one item of the guide, among the tools, with a text in both languages', () => {
    const ids = items.map(it => it.id).filter(Boolean);
    expect(new Set(ids).size, 'no two items of the guide share an id').toBe(ids.length);
    for (const [tool, id] of Object.entries(TOOL_GUIDE)) {
      const found = items.filter(it => it.id === id);
      expect(found.length, `${tool} → ${id}`).toBe(1);
      expect(found[0].section, tool).toBe('tools');
      for (const L of [0, 1] as const) {
        expect(found[0].t[L].length, `${tool} (${L})`).toBeGreaterThan(0);
        expect(found[0].d[L].length, `${tool} (${L})`).toBeGreaterThan(40);
      }
    }
  });

  it('the item is about that tool: its title names it, in both languages', () => {
    for (const [L, lang] of [[0, 'ru'], [1, 'en']] as [0 | 1, Lang][]) {
      setLang(lang);
      for (const tl of tools) {
        const it = items.find(x => x.id === TOOL_GUIDE[tl.id])!;
        expect(it.t[L].toLowerCase(), `${tl.id} (${lang})`).toContain(t(tl.nameKey).toLowerCase());
      }
    }
  });
});
