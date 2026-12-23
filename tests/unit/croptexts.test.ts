// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { t, setLang, type Lang } from '../../src/i18n';
import { GUIDE } from '../../src/ui/guidetext';

/** A text of the interface in both languages, [Russian, English]. */
const both = (key: string): [string, string] => (['ru', 'en'] as Lang[]).map(l => { setLang(l); return t(key); }) as [string, string];
/** Help → Learn's entry with this English title: its text, [Russian, English]. */
const learn = (title: string) => GUIDE.flatMap(s => s.items).find(i => i.t[1] === title)!.d;

describe('the texts of the crop tools', () => {
  it('both hints say that a double click applies the crop, in both languages', () => {
    const [cropRu, cropEn] = both('hint.crop');
    expect(cropRu).toContain('Enter или двойной клик применит');
    expect(cropEn).toContain('Press Enter or double-click to crop');
    const [perspRu, perspEn] = both('hint.perspCrop');
    expect(perspRu).toContain('Enter или двойной клик внутри рамки');
    expect(perspEn).toContain('press Enter or double-click inside the frame');
  });

  it('the hint and Help → Learn say that Alt resizes the crop frame about its centre', () => {
    const [ru, en] = both('hint.crop');
    expect(ru).toContain('Alt изменит размер от центра');
    expect(en).toContain('Alt resizes it from the center');
    const [learnRu, learnEn] = learn('Crop');
    expect(learnRu).toContain('Alt меняет размер относительно центра');
    expect(learnEn).toContain('Alt to resize it from the center');
  });

  it('Help → Learn says what the crop frame sticks to, and names the double click for both tools', () => {
    const [cropRu, cropEn] = learn('Crop');
    expect(cropRu).toContain('к крайним непрозрачным пикселям с каждой стороны');
    expect(cropRu).toContain('Enter или двойной клик применяют кадрирование');
    expect(cropEn).toContain('the outermost pixels on each side that are not transparent');
    expect(cropEn).toContain('Press Enter or double-click to apply');
    const [perspRu, perspEn] = learn('Perspective Crop');
    expect(perspRu).toContain('нажмите Enter или дважды кликните внутри рамки');
    expect(perspEn).toContain('press Enter or double-click inside the frame');
  });

  it('Help → Learn says that Perspective Crop asks before it rasterizes text layers', () => {
    const [ru, en] = learn('Perspective Crop');
    expect(ru).toContain('программа сначала спросит, растрировать ли их');
    expect(en).toContain('PhotoPane first asks whether to rasterize them');
  });
});
