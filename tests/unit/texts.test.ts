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

  it('downloading from Google Fonts: the question, the switch in Settings and Help → Learn say what Google sees, and name the switch alike', () => {
    const [ru, en] = both('prefs.googleFonts');
    expect([ru, en]).toEqual(['Загружать шрифты Google Fonts', 'Download fonts from Google Fonts']);
    expect(both('prefs.fonts')).toEqual(['Шрифты', 'Fonts']);
    // what is sent is said wherever the user decides: the question before the first download, and the switch
    for (const key of ['gf.consent.text', 'prefs.googleFontsNote']) {
      const [r, e] = both(key);
      expect(r, key).toMatch(/с серверов Google.*Google видит ваш IP-адрес и название шрифта/);
      expect(e, key).toMatch(/from Google's servers.*Google sees your IP address and the name of the font/);
    }
    expect(both('gf.consent.text')[0]).toContain('работает без интернета');
    expect(both('gf.consent.note')).toEqual(['Этот вопрос задаётся один раз. Изменить ответ можно в «Настройках».', 'You\'ll be asked this only once. You can change your answer in Settings.']);
    expect([both('gf.consent.yes'), both('gf.consent.no')]).toEqual([['Скачивать', 'Download'], ['Не скачивать', 'Don\'t download']]);
    // Learn: the Type tool says when a font is downloaded and what Google sees; Settings names the switch
    const items = GUIDE.flatMap(s => s.items ?? []);
    const type = items.find(i => i.t[1] === 'Type')!.d, prefs = items.find(i => i.t[1] === 'Settings')!.d;
    expect(type[0]).toMatch(/Перед первой загрузкой PhotoPane один раз спросит согласия: при загрузке Google видит ваш IP-адрес и название шрифта/);
    expect(type[1]).toMatch(/Before the first download, PhotoPane asks for your consent once: when a font is downloaded, Google sees your IP address and the name of the font/);
    // (all three ways a font is downloaded are named)
    expect(type[0]).toContain('когда вы выбираете шрифт в списке, нажимаете «Скачать все» или соглашаетесь скачать шрифты открытого файла PSD');
    expect(type[1]).toContain('when you pick a font in the list, click Download all, or agree to download the fonts of a PSD file you\'ve opened');
    expect(type[0]).toContain('в «Настройках», в группе «Шрифты»');
    expect(type[1]).toContain('in Settings, under Fonts');
    expect(prefs[0]).toContain(`В группе «Шрифты» — «${ru}»`);
    expect(prefs[1]).toContain(`Under Fonts, ${en}`);
  });

  it('Transfer Settings: Learn names the group, its buttons and the API key option as the Settings window does, and says keys are never in clear text', () => {
    const prefs = GUIDE.flatMap(s => s.items ?? []).find(i => i.t[1] === 'Settings')!.d;
    const [group, out, into, keys] = ['xfer.title', 'xfer.exportBtn', 'xfer.importBtn', 'xfer.includeKeys'].map(both);
    expect(group).toEqual(['Перенос настроек', 'Transfer Settings']);
    expect(prefs[0]).toContain(`В группе «${group[0]}» кнопка «${out[0]}»`);
    expect(prefs[0]).toContain(`а «${into[0]}»`);
    expect(keys).toEqual(['Включить API-ключи, зашифровав их паролем', 'Include API keys, encrypted with a password']);
    expect(prefs[0]).toContain(`отметить «${keys[0]}»`);
    expect(prefs[0]).toContain('В открытом виде ключей в файле не бывает.');
    expect(prefs[1]).toContain(`Under ${group[1]}, ${out[1]} saves`);
    expect(prefs[1]).toContain(`and ${into[1]} loads`);
    expect(prefs[1]).toContain('if you turn on the option to include them, they\'re encrypted with a password you set');
    // (presets are merged, said in Learn as in the import's question)
    expect(prefs[0]).toContain('Пресеты и наборы кадрирования из файла добавляются к вашим (одноимённые заменяются)');
    expect(prefs[1]).toContain('Presets and crop presets from the file are added to yours (ones with the same name are replaced)');
    expect(both('xfer.importMerge')).toEqual(['Пресеты и наборы кадрирования из файла добавятся к вашим; одноимённые заменятся.', 'Presets and crop presets from the file are added to yours; ones with the same name are replaced.']);
    // (the app's term: «API-ключи»; English quotes straight)
    for (const k of ['xfer.note', 'xfer.includeKeys', 'xfer.importKeys', 'xfer.importNoKeys', 'xfer.importedKeys', 'xfer.wrongPassword', 'xfer.exportedKeys', 'xfer.noCrypto']) expect(both(k)[0], k).not.toMatch(/(^|[\s«])ключ\S* API/i);
    expect(both('xfer.importAsk')[1]).toContain('The settings in "{0}" will replace');
    expect(prefs[1]).toContain('The file never holds a key in plain text.');
    // (the window's note is short, in the owner's words; the details are in Learn)
    expect(both('xfer.note')).toEqual(['Файл настроек можно перенести на другое устройство или сохранить в качестве резервной копии. В нём хранятся параметры из раздела «Настройки», пресеты коррекции и наборы кадрирования.', 'The settings file can be moved to another device or kept as a backup. It holds the options from Settings, the adjustment presets and the crop presets.']);
  });
});
