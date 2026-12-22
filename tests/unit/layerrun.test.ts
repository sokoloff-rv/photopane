// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLang } from '../../src/i18n';
import { cloudNote, dropStale, eachLayer, partlyDone, reasons, type LayerRun } from '../../src/ai/layerrun';

/** An AI command over several layers (ai/layerrun.ts): the run itself, and its texts in both languages. */
const fail = (message: string, everyFile = false) => Object.assign(new Error(message), { everyFile });
const never = () => false;

describe('a run over several layers', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  /** The run of a, b, c, d, with the outcome of each: a result, an error thrown, or null (cancelled). */
  const run = async (outcomes: Record<string, unknown>, cancelled = never) => {
    const asked: string[] = [];
    const r = await eachLayer(['a', 'b', 'c', 'd'], async (item, i) => {
      asked.push(item + i);
      const o = item in outcomes ? outcomes[item] : item.toUpperCase();
      if (o instanceof Error) throw o;
      return o as string | null;
    }, cancelled);
    return { r, asked };
  };

  it('gives every result, in order, when nothing fails', async () => {
    const { r, asked } = await run({});
    expect(asked).toEqual(['a0', 'b1', 'c2', 'd3']);
    expect(r).toEqual({ done: ['a', 'b', 'c', 'd'].map(item => ({ item, res: item.toUpperCase() })), left: [], errors: [] });
  });

  it('leaves a layer that fails and goes on with the next ones', async () => {
    const e = fail('busy'), { r, asked } = await run({ b: e });
    expect(asked.length).toBe(4);
    expect(r!.done.map(x => x.res)).toEqual(['A', 'C', 'D']);
    expect([r!.left, r!.errors]).toEqual([['b'], [e]]);
  });

  it('stops at an error that every other layer would meet: the rest is left, not asked for', async () => {
    const e = fail('no credits', true), { r, asked } = await run({ b: fail('busy'), c: e });
    expect(asked).toEqual(['a0', 'b1', 'c2']);
    expect(r!.done.map(x => x.item)).toEqual(['a']);
    expect(r!.left).toEqual(['b', 'c', 'd']);
    expect(r!.errors.at(-1)).toBe(e);
  });

  it('gives nothing when cancelled: between two layers, in one that fails for it, or after the last', async () => {
    expect((await run({ c: null })).r).toBeNull();
    let stop = false;
    const stopped = await eachLayer(['a', 'b'], async item => { if (item === 'b') { stop = true; throw new Error('aborted'); } return item; }, () => stop);
    expect(stopped).toBeNull();
    stop = false;
    expect(await eachLayer(['a'], async item => { setTimeout(() => { stop = true; }, 0); return item; }, () => stop)).toBeNull();
  });
});

describe('results that no longer fit', () => {
  beforeEach(() => { setLang('en'); });
  const ran = (): LayerRun<string, string> => ({ done: ['a', 'b', 'c'].map(item => ({ item, res: item.toUpperCase() })), left: ['d'], errors: [fail('busy')] });

  it('go to the layers left, with the reason; the others stay', () => {
    const r = ran();
    dropStale(r, x => x !== 'b', never);
    expect([r.done.map(x => x.res), r.left, r.errors.length]).toEqual([['A', 'C'], ['d', 'b'], 2]);
    expect(reasons(r.errors)).toContain('The document changed while the request was running');
  });

  it('nothing changed: all of it as it was; a layer that is there no more is not left either', () => {
    const r = ran(), same = ran();
    dropStale(r, () => true, never);
    expect(r).toEqual({ ...same, errors: [expect.any(Error)] });
    dropStale(r, x => x !== 'a', x => x === 'a' || x === 'd');
    expect([r.done.map(x => x.item), r.left]).toEqual([['b', 'c'], []]);
  });
});

describe('what is said of the layers', () => {
  afterEach(() => { setLang('en'); });

  it('sent to a cloud service, whichever: their number in the right form, and only what is selected when that is so', () => {
    setLang('ru');
    const ru = (...a: Parameters<typeof cloudNote>) => cloudNote(...a).replace(', а стоимость спишется с вашего счёта в этом сервисе.', '|');
    expect(cloudNote('Recraft', 1, { one: true })).toBe('PhotoPane отправит в Recraft этот слой, а стоимость спишется с вашего счёта в этом сервисе.');
    expect(ru('Bria', 1, {})).toBe('PhotoPane отправит в Bria 1 слой|');
    expect(ru('Bria', 3, {})).toBe('PhotoPane отправит в Bria 3 слоя|');
    expect(ru('Bria', 5, { part: true })).toBe('PhotoPane отправит в Bria 5 слоёв (только выделенную часть каждого)|');
    expect(ru('Bria', 1, { one: true, part: true })).toBe('PhotoPane отправит в Bria этот слой (только выделенную часть)|');
    expect(ru('Bria', 2, { images: true })).toBe('PhotoPane отправит в Bria 2 изображения выбранных слоёв|');
    expect(ru('Bria', 2, { unseen: 3 })).toBe('PhotoPane отправит в Bria 2 слоя| Слои, которых совсем не видно на холсте, не отправятся: 3 слоя.');
    expect(ru('Bria', 2, { hidden: true })).toBe('PhotoPane отправит в Bria 2 слоя| Отправятся и те части, которых не видно на холсте: скрытые маской, закрытые другими слоями или вышедшие за его край.');
    expect(ru('Bria', 2, { covered: true })).toBe('PhotoPane отправит в Bria 2 слоя| Отправятся и те части, которые закрыты другими слоями.');
    // (both at once: parts that do not show go, layers that do not show at all stay)
    expect(ru('Bria', 1, { hidden: true, unseen: 1 })).toBe('PhotoPane отправит в Bria 1 слой| Отправятся и те части, которых не видно на холсте: скрытые маской, закрытые другими слоями или вышедшие за его край. Слои, которых совсем не видно на холсте, не отправятся: 1 слой.');
    setLang('en');
    expect(cloudNote('Bria', 1, {})).toBe('1 layer will be sent to Bria, and the cost will be charged to your account there.');
    expect(cloudNote('Bria', 1, { covered: true })).toBe('1 layer will be sent to Bria, and the cost will be charged to your account there. This includes parts covered by other layers.');
    expect(cloudNote('Bria', 5, { part: true })).toBe('5 layers (only the selected part of each) will be sent to Bria, and the cost will be charged to your account there.');
  });

  it('done in part: how many, which not (three names at most), and each reason once', () => {
    setLang('ru');
    expect(partlyDone('ai.partDone', 2, ['Фото'], [new Error('Bria: сервис временно не отвечает')])).toBe('Готово 2 из 3. Не получилось: Фото. Bria: сервис временно не отвечает.');
    expect(partlyDone('ai.partSelected', 1, ['Фото'], [new Error('Нет.')])).toBe('Объект выделен на 1 из 2 слоёв. Не получилось: Фото. Нет.');
    expect(partlyDone('ai.partNotFound', 1, ['Фото'], [new Error('Нет')])).toBe('Объект не найден на 1 из 2 слоёв. Не получилось: Фото. Нет.');
    expect(partlyDone('ai.partDone', 1, ['Отпуск 1', 'Отпуск 2', 'Отпуск 3', 'Отпуск 4', 'Отпуск 5'], [new Error('Нет')])).toBe('Готово 1 из 6. Не получилось: Отпуск 1, Отпуск 2, Отпуск 3 и ещё 2. Нет.');
    // (the number of all the layers in its own form)
    const of = (n: number) => partlyDone('ai.partSelected', n - 1, ['Фото'], [new Error('Нет')]).split('.')[0];
    expect([1, 2, 5, 11, 21, 22].map(of)).toEqual([
      'Объект выделен на 0 из 1 слоя', 'Объект выделен на 1 из 2 слоёв', 'Объект выделен на 4 из 5 слоёв', 'Объект выделен на 10 из 11 слоёв', 'Объект выделен на 20 из 21 слоя', 'Объект выделен на 21 из 22 слоёв',
    ]);
    setLang('en');
    expect(partlyDone('ai.partDone', 1, ['A', 'B', 'C', 'D'], [new Error('x'), new Error('x'), new Error('y')])).toBe('Done: 1 of 5. Failed: A, B, C and 1 more. x. y.');
    expect(partlyDone('ai.partSelected', 0, ['A'], [new Error('x')])).toBe('Subject selected on 0 of 1 layer. Failed: A. x.');
    expect(reasons([new Error('x.'), 'y', new Error('x')])).toBe('x. y');
  });
});
