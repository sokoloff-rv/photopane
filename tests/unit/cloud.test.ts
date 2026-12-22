// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ settings: {} as { ai?: Record<string, unknown> } }));
vi.mock('../../src/app', () => ({ app }));
import { accountBalance, cloudCall, defaultEnhanceEngine, defaultSubjectEngine, defaultUpscaleEngine, moneyText, NeedKeyError, onSpent, tellsBalance, topazUpscale } from '../../src/ai/cloud';
import { CLOUD } from '../../src/ai/cloudlist';
import { upscaleMost } from '../../src/ai/cloudops';
import { ALL_MODEL_IDS, LOCAL_MODELS, modelSizeMb } from '../../src/ai/models';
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

  /** an item of Learn's AI section by its English title */
  const learnAi = (title: string) => GUIDE.find(s => s.id === 'ai')!.items.find(i => i.t[1] === title)!.d;

  it('Learn says that a result one does not like is undone or hidden before the next try, and that the price is seen before a cloud command runs', () => {
    const [fill, prices] = ['Generative Fill (AI)', 'Prices, balance, and spending'].map(learnAi);
    expect(fill[0]).toContain('Сначала отмените прежний результат (Ctrl+Z) или скройте его слой');
    expect(fill[1]).toContain('Undo the previous result (Ctrl+Z) or hide its layer first');
    expect(prices[0]).toContain('Цена облачной команды видна в её окне до запуска');
    expect(prices[1]).toContain('The price of a cloud command is in its window before you run it');
  });

  it('Learn says where Generative Fill is found, and that the selection goes before its result is moved or deleted', () => {
    const fill = learnAi('Generative Fill (AI)');
    expect(fill[0]).toContain('Этот пункт есть в меню инструментов выделения и «Перемещения», а у кистей правый клик открывает их параметры');
    expect(fill[1]).toContain('The item is in the menu of the selection tools and the Move tool; with a brush, a right click opens the brush options');
    expect(fill[0]).toContain('Прежде чем двигать или удалять результат, снимите выделение (Ctrl+D)');
    expect(fill[1]).toContain('Before you move or delete the result, deselect (Ctrl+D)');
  });

  it('Learn gives the sizes of the models and the limits of the services that the program goes by', () => {
    const [up, bg, fill] = ['Upscale (AI)', 'Remove Background (AI)', 'Content-Aware Fill'].map(learnAi);
    for (const [text, name, id] of [[up, 'Real-ESRGAN', 'esrgan'], [bg, 'BiRefNet Lite', 'birefnet'], [bg, 'IS-Net', 'isnet'], [fill, 'MI-GAN', 'migan'], [fill, 'LaMa', 'lama']] as const) {
      expect(text[0]).toContain(`${name} (${modelSizeMb(id)} МБ)`);
      expect(text[1]).toContain(`${name} (${modelSizeMb(id)} MB)`);
    }
    // (its two models are of one size)
    expect([modelSizeMb('realplksr2'), modelSizeMb('realplksr4')]).toEqual([28, 28]);
    expect(up[0]).toContain('отдельные модели по 28 МБ'); expect(up[1]).toContain('separate models for 2x and 4x, 28 MB each');
    setLang('en');
    expect([2, 4].map(k => [upscaleMost(CLOUD.recraft, k), upscaleMost(CLOUD.bria, k)])).toEqual([['2048 px on the long side', '16 MP'], ['1024 px on the long side', '4 MP']]);
    expect(up[0]).toContain('до 2048 пикселей по длинной стороне при увеличении в 2 раза и до 1024 — в 4 раза'); expect(up[1]).toContain('up to 2048 pixels on the long side at 2x and up to 1024 at 4x');
    expect(up[0]).toContain('до 16 мегапикселей при увеличении в 2 раза и до 4 — в 4 раза'); expect(up[1]).toContain('up to 16 megapixels at 2x and up to 4 at 4x');
    // the same in the notes of the settings
    for (const n of ['4096', '2048']) for (const text of tAll('ai.use.recraft')) expect(text).toContain(n);
    for (const text of tAll('ai.use.bria')) expect(text).toMatch(/16 (Мп|MP).*4 (Мп|MP).*16 (Мп|MP)/);
  });

  it('Crop\'s extension has one name in English wherever it is met: its list, its window and step, Learn', () => {
    expect(['opt.extendAi', 'cmd.outpaint'].map(k => tAll(k)[1])).toEqual(['Extend with AI', 'Extend with AI']);
    expect(tAll('ai.outpaintLayer')).toEqual(['Дорисовка ИИ', 'AI extension']);
    const crop = learnAi('Extending with AI when cropping');
    expect(crop[0]).toContain(`вариант «${tAll('opt.extendAi')[0]}»`); expect(crop[1]).toContain('choose Extend with AI in the Extend list');
    expect(JSON.stringify(GUIDE) + readFileSync('src/i18n.ts', 'utf8')).not.toMatch(/AI fill|Fill in with AI/);
  });

  it('Crop\'s window has a sentence for what past the canvas is sent with the rest, and Learn says it where it tells what is sent and how to extend', () => {
    expect(tAll('ai.outpaint.beyond')).toEqual([expect.stringMatching(/^Отправится и та часть снимка, которая сейчас за краем холста и не видна/), expect.stringMatching(/^This includes the part of the photo that is now beyond the edge of the canvas/)]);
    const [extend, sent] = ['Extending with AI when cropping', 'What is sent to the cloud'].map(learnAi);
    expect(extend[0]).toContain('в том числе то, что сейчас не видно за краем холста и при кадрировании вернётся. Если такое есть, окно об этом скажет');
    expect(extend[1]).toContain('including anything beyond the edge of the canvas that you can\'t see now and the crop brings back. The window tells you');
    expect(sent[0]).toContain('«Дорисовать через ИИ» отправляет часть снимка внутри рамки «Кадрирования», вместе с тем, что не видно за краем холста');
    expect(sent[1]).toContain('Extend with AI sends the part of the photo inside the crop frame, including what is hidden beyond the edge of the canvas');
  });

  it('Learn says how long Bria keeps the results and that it marks them, and that Recraft is asked to keep nothing', () => {
    const sent = learnAi('What is sent to the cloud');
    expect(sent[0]).toContain('Bria хранит готовые изображения по временному адресу до 3 дней и ставит на них невидимую метку'); expect(sent[1]).toContain('Bria keeps the finished images at a temporary address for up to 3 days and puts an invisible mark on them');
    expect(sent[0]).toContain('Recraft с каждым запросом получает просьбу ничего не сохранять'); expect(sent[1]).toContain('With every request, PhotoPane asks Recraft not to keep anything');
  });

  it('Learn says that Batch Processing sends images whole and, where the price depends on the size, what its window tells of it', () => {
    const [sent, prices] = ['What is sent to the cloud', 'Prices, balance, and spending'].map(learnAi);
    expect(sent[0]).toContain('«Пакетная обработка» отправляет каждое изображение целиком'); expect(sent[1]).toContain('Batch Processing sends every image whole');
    expect(prices[0]).toContain('для Topaz Labs говорит только, что цена заранее неизвестна'); expect(prices[1]).toContain('for Topaz Labs it only says that the price isn\'t known beforehand');
  });

  it('both READMEs and Learn say where the local models come from', () => {
    for (const text of [...learnAi('Local models'), readFileSync('README.md', 'utf8'), readFileSync('README.ru.md', 'utf8')]) expect(text).toContain('Hugging Face');
    for (const id of ALL_MODEL_IDS) expect(LOCAL_MODELS[id].url).toMatch(/^https:\/\/huggingface\.co\//);
  });

  it('a result paid for and lost: another try is said to be charged again', () => {
    for (const key of ['ai.err.paidUnread', 'ai.err.download', 'ai.err.downloadApp', 'ai.err.paidFailed']) {
      const all = tAll(key);
      expect(all, key).toEqual([expect.stringMatching(/Если повторить, деньги спишутся ещё раз$/), expect.stringMatching(/If you try again, you'll be charged again$/)]);
    }
  });

  it('both READMEs say that a visible layer is sent whole, with what does not show of it', () => {
    expect(readFileSync('README.md', 'utf8')).toMatch(/Remove Background and, when nothing is selected, Enhance Quality send a visible layer whole, including what its mask hides and what lies past the edges of the canvas/);
    expect(readFileSync('README.ru.md', 'utf8')).toMatch(/отправляют видимый слой целиком, вместе с тем, что скрыто его маской или вышло за край холста/);
  });

  it('both READMEs and Learn say that what other layers cover is sent, and promise only that hidden layers are not', () => {
    const sent = learnAi('What is sent to the cloud'), [en, ru] = ['README.md', 'README.ru.md'].map(f => readFileSync(f, 'utf8'));
    expect(en).toContain('hidden layers are never sent. If other layers cover part of a selected layer, that part is sent too');
    expect(ru).toContain('скрытые слои не отправляются никогда. Если часть выбранного слоя закрыта другими слоями, она тоже отправится');
    expect(sent[0]).toContain('Скрытые слои не отправляются. А то, что закрыто другими слоями, уходит вместе со своим слоем');
    expect(sent[1]).toContain('Hidden layers are not sent. What other layers cover is sent with its layer');
    for (const text of [ru, sent[0]]) expect(text).not.toMatch(/[Сс]лои, которых не видно на холсте, не отправляются/);
    for (const text of [en, sent[1]]) expect(text).not.toMatch(/[Ll]ayers that aren't visible on the canvas are (never|not) sent/);
  });

  it('Learn, both READMEs and the dev server know nothing of a service that is gone', () => {
    const all = [JSON.stringify(GUIDE), ...['README.md', 'README.ru.md', 'src/i18n.ts', 'vite.config.ts', 'src-tauri/capabilities/default.json'].map(f => readFileSync(f, 'utf8'))];
    for (const text of all) expect(text).not.toMatch(/stability/i);
    // (what works in development must work on the site: no requests through a proxy)
    expect(readFileSync('vite.config.ts', 'utf8')).not.toMatch(/proxy/i);
    for (const text of all.slice(0, 3)) for (const name of ['Recraft', 'Bria', 'Topaz Labs']) expect(text).toContain(name);
  });
});
