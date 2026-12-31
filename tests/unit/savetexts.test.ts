import { describe, expect, it } from 'vitest';
import { GUIDE } from '../../src/ui/guidetext';

describe('Help → Learn on saving', () => {
  const [ru, en] = GUIDE.flatMap(s => s.items).find(i => i.t[1] === 'Save and export')!.d;

  it('says that in Safari and Firefox the save window opens every time', () => {
    expect(ru).toContain('В Safari и Firefox браузер не даёт записывать в файл, поэтому там каждый раз открывается окно «Сохранить как»');
    expect(en).toContain('Safari and Firefox don\'t allow writing to a file, so the Save As window opens there every time');
  });

  it('says that Save As asks where to save every time', () => {
    expect(ru).toContain('«Сохранить как» каждый раз спрашивает, куда записать файл');
    expect(en).toContain('Save As asks where to save the file every time');
  });

  it('promises no write into a PSD with what PhotoPane does not keep: a copy is offered first', () => {
    expect(ru).toContain('«Сохранить» записывает в этот PSD. Если в нём есть то, что PhotoPane не сохранит, например корректирующие слои, программа сначала предложит сохранить копию');
    expect(en).toContain('Save writes to that PSD. If the PSD has something PhotoPane can\'t save, such as adjustment layers, you are first offered to save a copy');
    expect(ru).not.toContain('всегда пишет');
    expect(en).not.toContain('always writes');
  });
});
