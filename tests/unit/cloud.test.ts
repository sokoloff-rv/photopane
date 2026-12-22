// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ settings: {} as { ai?: Record<string, unknown> } }));
vi.mock('../../src/app', () => ({ app }));
import { accountBalance, cloudCall, defaultEnhanceEngine, defaultSubjectEngine, defaultUpscaleEngine, moneyText, NeedKeyError, onSpent, tellsBalance, topazUpscale } from '../../src/ai/cloud';
import { spentOver } from '../../src/ai/usage';
import { setLang, tAll } from '../../src/i18n';
import { GUIDE } from '../../src/ui/guidetext';
import { network } from '../helpers/cloud';

/** The cloud services as the windows use them (ai/cloud.ts): amounts in words, engines remembered, charges counted. */
beforeEach(() => { app.settings = {}; localStorage.clear(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { setLang('en'); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('amounts', () => {
  it('Recraft in its units with the dollars they are, Bria in dollars, Topaz Labs in credits', () => {
    setLang('ru');
    // (the group separator of the Russian locale is a no-break space)
    const ru = (...a: Parameters<typeof moneyText>) => moneyText(...a).replace(/\s/g, ' ');
    expect([ru('recraft', 40), ru('recraft', 4), ru('recraft', 1), ru('recraft', 1234, true)]).toEqual(['40 единиц ($0,04)', '4 единицы ($0,004)', '1 единица ($0,001)', '1 234 единицы ($1,234)']);
    expect([ru('bria', 32), ru('bria', 18), ru('bria', 100), ru('bria', 2160)]).toEqual(['$0,032', '$0,018', '$0,10', '$2,16']);
    expect([ru('topaz', 3), ru('topaz', 12.5, true)]).toEqual(['3 кредита', '12,5 кредита']);
    setLang('en');
    expect([moneyText('recraft', 40), moneyText('bria', 32), moneyText('topaz', 1)]).toEqual(['40 units ($0.04)', '$0.032', '1 credit']);
  });
});

describe('an engine remembered', () => {
  it('is used while it is there to choose; one of a service that is gone gives way to the local model', () => {
    app.settings.ai = { upscaleEngine: 'bria', enhanceEngine: 'recraft', subjectEngine: 'recraft' };
    expect([defaultUpscaleEngine(), defaultEnhanceEngine(), defaultSubjectEngine()]).toEqual(['bria', 'recraft', 'recraft']);
    app.settings.ai = { upscaleEngine: 'stability', enhanceEngine: 'stability', subjectEngine: 'stability' };
    expect([defaultUpscaleEngine(), defaultEnhanceEngine(), defaultSubjectEngine()]).toEqual(['local', 'local', 'localFast']);
    app.settings = {};
    expect([defaultUpscaleEngine(), defaultEnhanceEngine(), defaultSubjectEngine()]).toEqual(['local', 'local', 'localFast']);
  });

  it('Topaz Labs is used in the desktop app; in the browser the local model takes its place, and the choice is not lost', () => {
    app.settings.ai = { upscaleEngine: 'topaz', enhanceEngine: 'topaz' };
    expect([defaultUpscaleEngine(), defaultEnhanceEngine()]).toEqual(['local', 'local']);
    (window as any).__TAURI_INTERNALS__ = {};
    try { expect([defaultUpscaleEngine(), defaultEnhanceEngine()]).toEqual(['topaz', 'topaz']); } finally { delete (window as any).__TAURI_INTERNALS__; }
  });
});

describe('a call of a service', () => {
  it('has its saved key, and what it charges is counted and told with the key it was made with', async () => {
    const told: unknown[] = [];
    onSpent((s, n, key) => { void n.then(v => told.push([s, v, key])); });
    app.settings.ai = { briaKey: 'b-key' };
    const call = cloudCall('bria');
    expect(call.key).toBe('b-key');
    call.charged(32); call.charged(18);
    // (whole thousandths of a dollar: added up without a rounding error)
    expect(spentOver('bria', null)).toEqual({ credits: 50, requests: 2 });
    expect(spentOver('recraft', null)).toEqual({ credits: 0, requests: 0 });
    await Promise.resolve();
    expect(told).toEqual([['bria', 32, 'b-key'], ['bria', 18, 'b-key']]);
    expect(() => cloudCall('recraft')).toThrow(NeedKeyError);
  });

  it('the balance: asked of the service that tells it, with the key given; of one that does not, nothing is asked', async () => {
    const sent = network({ json: { credits: 960 } });
    expect(await accountBalance('recraft', 'typed-key')).toEqual({ left: 960, reserved: 0 });
    expect(sent.map(s => s.headers)).toEqual([{ Authorization: 'Bearer typed-key' }]);
    expect([tellsBalance('recraft'), tellsBalance('bria'), tellsBalance('topaz')]).toEqual([true, false, true]);
    await expect(accountBalance('bria', 'typed-key')).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  it('the connection lost: a paid request may have come there and been charged for, which is said; the balance costs nothing', async () => {
    app.settings.ai = { topazKey: 't-key' };
    network('offline', 'offline', 'offline');
    const maybe = 'If the request got through, you may have been charged';
    await expect(topazUpscale(new Blob(['x']), 10, 10, 20, 20, 'Standard V2')).rejects.toMatchObject({ message: expect.stringContaining(maybe), everyFile: true });
    await expect(accountBalance('topaz')).rejects.toMatchObject({ message: expect.not.stringContaining(maybe) });
    // so has one that nothing answered in time; the estimate asked first and the balance cost nothing
    network(...Array(4).fill({ status: 504 }));
    await expect(topazUpscale(new Blob(['x']), 10, 10, 20, 20, 'Standard V2')).rejects.toMatchObject({ message: expect.stringContaining(maybe), everyFile: true });
    await expect(accountBalance('topaz')).rejects.toMatchObject({ message: expect.stringContaining('isn\'t responding') });
  });
});

describe('texts', () => {
  it('both READMEs and Learn say what Generative Fill sends', () => {
    expect(readFileSync('README.md', 'utf8')).toContain('the selected area with the part of the image around it (Generative Fill)');
    expect(readFileSync('README.ru.md', 'utf8')).toContain('выделенная область с частью изображения вокруг неё (генеративная заливка)');
    const learn = GUIDE.find(s => s.id === 'ai')!.items.find(i => i.t[1] === 'Generative Fill (AI)')!;
    expect(learn.d[0]).toContain('В сервис уходит выделенная область и часть изображения вокруг неё');
    expect(learn.d[1]).toContain('The service receives the selected area and the part of the image around it');
  });

  it('Learn says that a result one does not like is undone or hidden before the next try, and names Generative Fill where the price is seen', () => {
    const { items } = GUIDE.find(s => s.id === 'ai')!, [fill, prices] = ['Generative Fill (AI)', 'Prices, balance, and spending'].map(n => items.find(i => i.t[1] === n)!);
    expect(fill.d[0]).toContain('Сначала отмените прежний результат (Ctrl+Z) или скройте его слой');
    expect(fill.d[1]).toContain('Undo the previous result (Ctrl+Z) or hide its layer first');
    expect(prices.d[0]).toContain('перед генеративной заливкой и дорисовкой при кадрировании PhotoPane показывает окно с выбором сервиса, ценой и остатком');
    expect(prices.d[1]).toContain('in the window that opens before Generative Fill and before extending with AI when cropping');
  });

  it('a result paid for and lost: another try is said to be charged again', () => {
    for (const key of ['ai.err.paidUnread', 'ai.err.download', 'ai.err.downloadApp', 'ai.fill.paidFailed']) {
      const all = tAll(key);
      expect(all, key).toEqual([expect.stringMatching(/[Пп]овтор спишет деньги ещё раз$/), expect.stringMatching(/[Tt]rying again will charge you once more$/)]);
    }
  });

  it('both READMEs say that a visible layer is sent whole, with what does not show of it', () => {
    expect(readFileSync('README.md', 'utf8')).toMatch(/Remove Background and, when nothing is selected, Enhance Quality send a visible layer whole, including what its mask hides and what lies past the edges of the canvas/);
    expect(readFileSync('README.ru.md', 'utf8')).toMatch(/отправляют видимый слой целиком, вместе с тем, что скрыто его маской или вышло за край холста/);
  });

  it('Learn, both READMEs and the dev server know nothing of a service that is gone', () => {
    const all = [JSON.stringify(GUIDE), ...['README.md', 'README.ru.md', 'src/i18n.ts', 'vite.config.ts', 'src-tauri/capabilities/default.json'].map(f => readFileSync(f, 'utf8'))];
    for (const text of all) expect(text).not.toMatch(/stability/i);
    // (what works in development must work on the site: no requests through a proxy)
    expect(readFileSync('vite.config.ts', 'utf8')).not.toMatch(/proxy/i);
    for (const text of all.slice(0, 3)) for (const name of ['Recraft', 'Bria', 'Topaz Labs']) expect(text).toContain(name);
  });
});
