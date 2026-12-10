// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { t, setLang, type Lang } from '../../src/i18n';
import { GUIDE } from '../../src/ui/guidetext';

/** A text of the interface in both languages, [Russian, English]. */
const both = (key: string): [string, string] => (['ru', 'en'] as Lang[]).map(l => { setLang(l); return t(key); }) as [string, string];

describe('interface texts', () => {
  it('Help → Check for Updates has no ellipsis: it checks at once, with nothing to fill in first', () => {
    expect(both('cmd.checkUpdates')).toEqual(['Проверить обновления', 'Check for Updates']);
  });

  it('Crop preset menu actions have no ellipses and match both languages', () => {
    expect(both('opt.cropNew')).toEqual(['Создать новый набор', 'Create New Preset']);
    expect(both('opt.cropEdit')).toEqual(['Редактировать наборы', 'Edit Presets']);
  });

  it('About Support button label matches both languages', () => {
    expect(both('about.support')).toEqual(['Поддержать', 'Support']);
  });

  it('Batch processing resize labels and correction preset hint match both languages', () => {
    expect(both('batch.longSide')).toEqual(['Уменьшить по длинной стороне', 'Reduce by the long side']);
    expect(both('batch.enlarge')).toEqual(['Если исходное изображение меньше, то увеличить', 'If the original is smaller, enlarge it']);
    expect(both('batch.adjustHint')).toEqual([
      'Вы можете выбрать один из предварительно созданных пресетов в разделе Изображение → Коррекция',
      'You can choose one of the presets saved earlier in Image → Adjust',
    ]);
  });

  it('the Filters menu is named «Фильтры» / Filters, and Help → Learn names it so', () => {
    const [ru, en] = both('menu.filter');
    expect([ru, en]).toEqual(['Фильтры', 'Filters']);
    const intro = GUIDE.find(s => s.id === 'filters')!.intro!;
    expect(intro[0]).toContain(`меню «${ru}»`);
    expect(intro[1]).toContain(`the ${en} menu`);
    // (nowhere in Learn under its old name)
    const all = JSON.stringify(GUIDE);
    expect(all).not.toMatch(/меню «Фильтр»|Фильтр →|the Filter menu|Filter →/);
  });
});
