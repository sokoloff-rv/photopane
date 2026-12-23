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

  it('a file that is open already: the messages name the files, and Help → Learn says that its tab is shown', () => {
    for (const [L, one, many, given, emptied] of [[0, 'Файл «a.psd» уже открыт', 'Эти файлы уже открыты: a.psd, b.png', 'Файл «a.psd» был открыт в другой вкладке.', 'Записать файл «a.psd» не удалось, и сейчас он пуст.'],
      [1, '"a.psd" is already open', 'These files are already open: a.psd, b.png', '"a.psd" was open in another tab.', '"a.psd" couldn\'t be written and is empty now.']] as const) {
      setLang((['ru', 'en'] as Lang[])[L]);
      expect(t('app.alreadyOpen', 'a.psd')).toBe(one);
      expect(t('app.alreadyOpenMany', 'a.psd, b.png')).toBe(many);
      expect(t('app.fileGiven', 'a.psd')).toContain(given);
      expect(t('app.fileEmptied', 'a.psd')).toContain(emptied);
      expect(t('app.fileEmptiedOther', 'a.psd')).toContain(['Сохраните оба документа ещё раз: они отмечены как несохранённые', 'Save both documents again: they are marked as unsaved'][L]);
    }
    const learn = GUIDE.flatMap(s => s.items).find(i => i.t[1] === 'Open and create')!.d;
    expect(learn[0]).toContain('Файл, который уже открыт, второй раз не откроется: PhotoPane покажет его вкладку');
    expect(learn[1]).toContain('A file that is already open isn\'t opened again: PhotoPane shows its tab');
  });

  it('a file open already that another program has changed: the messages name it, both answers are plain, and Learn tells of it', () => {
    for (const [L, reopened, text, keep, open] of [[0, 'Файл «a.psd» изменился на диске, открыта новая версия', 'Файл «a.psd» изменился на диске, а в его вкладке есть несохранённые изменения. Если открыть версию с диска, они пропадут.', 'Оставить вкладку как есть', 'Открыть версию с диска'],
      [1, '"a.psd" has changed on the disk, the new version is open', '"a.psd" has changed on the disk, and its tab has unsaved changes. If you open the version on the disk, they will be lost.', 'Keep the Tab As It Is', 'Open the Version on the Disk']] as const) {
      setLang((['ru', 'en'] as Lang[])[L]);
      expect([t('app.reopened', 'a.psd'), t('dlg.reopen.text', 'a.psd'), t('dlg.reopen.keep'), t('dlg.reopen.ok')]).toEqual([reopened, text, keep, open]);
    }
    const learn = GUIDE.flatMap(s => s.items).find(i => i.t[1] === 'Open and create')!.d;
    expect(learn[0]).toContain('Если с тех пор файл изменила другая программа, во вкладке откроется его новая версия');
    expect(learn[1]).toContain('If another program has changed the file since, its new version opens in that tab');
  });

  it('a batch over files open in tabs: the window and the message at its end name them in both languages', () => {
    const list = 'a.jpg, b.png';
    setLang('ru');
    expect(t('batch.openNote', list)).toBe('Открыты во вкладках: a.jpg, b.png. Документы там не изменятся, но больше не будут связаны с этими файлами.');
    expect(t('app.fileGivenMany', list)).toBe('Эти файлы были открыты во вкладках: a.jpg, b.png. Документы в них не изменились, но больше не связаны с файлами, поэтому при сохранении PhotoPane спросит, куда их записать.');
    setLang('en');
    expect(t('batch.openNote', list)).toBe('Open in tabs: a.jpg, b.png. The documents there stay unchanged but will no longer be linked to these files.');
    expect(t('app.fileGivenMany', list)).toBe('These files were open in tabs: a.jpg, b.png. The documents there are unchanged but no longer linked to the files, so PhotoPane will ask where to save them.');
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

  it('View → Duplicate and Compare is told from the tab menu\'s Duplicate, and Help → Learn names it so', () => {
    const [ru, en] = both('cmd.compare');
    expect([ru, en]).toEqual(['Дублировать и сравнить', 'Duplicate and Compare']);
    expect(both('tabs.duplicate')).toEqual(['Дублировать', 'Duplicate']);
    const titles = GUIDE.flatMap(s => s.items).map(it => it.t);
    expect(titles).toContainEqual([`Сравнение (Просмотр → ${ru})`, `Compare (View → ${en})`]);
  });

  it('the Color Profile window and Help → Learn explain assigning and Indexed Colors in the same words', () => {
    const learn = GUIDE.flatMap(s => s.items).find(i => i.t[1] === 'Color Profile')!.d;
    for (const [L, texts] of [[0, ['читает их в другом пространстве, поэтому цвета на экране станут другими', 'к палитре, в которой не больше 256 цветов. «Дизеринг» смягчает переходы между ними']],
      [1, ['the pixel values but reads them in another space, so the colors on screen change', 'to a palette of no more than 256 colors. Dithering softens the transitions between them']]] as const) {
      expect(both('prof.assignHint')[L]).toContain(texts[0]); expect(both('prof.indexedHint')[L]).toContain(texts[1]);
      for (const s of texts) expect(learn[L]).toContain(s);
    }
  });

  it('downloading from Google Fonts: the question, the switch in Settings and Help → Learn say what Google is sent, and name the switch alike', () => {
    const [ru, en] = both('prefs.googleFonts');
    expect([ru, en]).toEqual(['Разрешить скачивание шрифтов Google Fonts', 'Allow downloading Google Fonts']);
    expect(both('prefs.fonts')).toEqual(['Шрифты', 'Fonts']);
    // what is sent is said wherever the user decides: the question before the first download, and the switch
    const sent = ['Шрифты из раздела «Google Fonts» скачиваются с серверов Google. При скачивании вы передаёте Google свой IP-адрес и название шрифта, который собираетесь скачать.', 'Fonts from the Google Fonts list are downloaded from Google\'s servers. When downloading, you send Google your IP address and the name of the font you are downloading.'];
    expect(both('prefs.googleFontsNote')).toEqual([
      sent[0] + ' Каждый шрифт скачивается один раз, после чего сохраняется в памяти вашего устройства.',
      sent[1] + ' Each font is downloaded once and then kept on your device.',
    ]);
    expect(both('gf.consent.text')).toEqual([
      sent[0] + ' Разрешить скачивание шрифтов Google Fonts? Разрешение можно будет отозвать позже в разделе «Настройки».',
      sent[1] + ' Allow downloading Google Fonts? You can withdraw this later in Settings.',
    ]);
    expect(both('gf.consent.pick')).toEqual(['Шрифт «{0}» ещё не скачан.', 'The "{0}" font hasn\'t been downloaded yet.']);
    expect([both('gf.consent.yes'), both('gf.consent.no')]).toEqual([['Разрешить', 'Allow'], ['Не разрешать', 'Don\'t Allow']]);
    // Learn: the Type tool says when a font is downloaded and what Google sees; Settings names the switch
    const items = GUIDE.flatMap(s => s.items ?? []);
    const type = items.find(i => i.t[1] === 'Type')!.d, prefs = items.find(i => i.t[1] === 'Settings')!.d;
    expect(type[0]).toContain('Сначала PhotoPane спросит разрешения: при скачивании вы передаёте Google свой IP-адрес и название шрифта.');
    expect(type[1]).toContain('Before downloading, PhotoPane asks for your permission: when downloading, you send Google your IP address and the name of the font.');
    // (the buttons named as the question names them: only "Allow" is kept, the question comes again after the other)
    const [yes, no] = [both('gf.consent.yes'), both('gf.consent.no')];
    expect(type[0]).toContain(`После «${yes[0]}» этот вопрос больше не задаётся; после «${no[0]}» ничего не скачивается, а при следующей попытке вопрос появится снова.`);
    expect(type[1]).toContain(`After ${yes[1]}, this question isn't asked again; after ${no[1]}, nothing is downloaded, and you'll be asked again next time.`);
    expect(prefs[0]).toContain(`когда в окне вопроса нажимают «${yes[0]}»; пока он выключен, этот вопрос появляется перед каждым скачиванием`);
    expect(prefs[1]).toContain(`when you click ${yes[1]} in the question; while it's off, that question appears before every download`);
    // (all three ways a font is downloaded are named)
    expect(type[0]).toContain('когда вы выбираете шрифт в списке, нажимаете «Скачать все» или соглашаетесь скачать шрифты открытого файла PSD');
    expect(type[1]).toContain('when you pick a font in the list, click Download all, or agree to download the fonts of a PSD file you\'ve opened');
    expect(type[0]).toContain('в «Настройках», в группе «Шрифты»');
    expect(type[1]).toContain('in Settings, under Fonts');
    expect(prefs[0]).toContain(`В группе «Шрифты» флажок «${ru}»`);
    expect(prefs[1]).toContain(`Under Fonts, ${en}`);
  });

  it('Transfer Settings: Learn names the group, its buttons and the API key option as the Settings window does, and says keys are never in clear text', () => {
    const prefs = GUIDE.flatMap(s => s.items ?? []).find(i => i.t[1] === 'Transfer Settings')!.d;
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
