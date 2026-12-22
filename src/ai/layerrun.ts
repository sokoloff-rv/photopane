/**
 * AI commands over several layers, whichever service or local model does the work: the layers done one after another,
 * what is said before pictures are sent to a cloud service, and what is said when some of the layers failed.
 */
import { t, tn } from '../i18n';

/** What came of a run: the results that are ready, the items left (failed, or not begun), and the errors, in their order. */
export interface LayerRun<T, R> { done: { item: T; res: R }[]; left: T[]; errors: unknown[] }

/**
 * `work` done for each item in turn (null from it: cancelled). An item that fails is left, and the next ones go on: what
 * is ready, and perhaps paid for, is not lost with it. An error that is not about the item (`everyFile`: the key or the
 * account refused, no connection, a model that could not be downloaded) leaves all the rest: they would fail the same
 * way. Null when cancelled: nothing of it is wanted then.
 */
export async function eachLayer<T, R>(items: T[], work: (item: T, i: number) => Promise<R | null>, cancelled: () => boolean): Promise<LayerRun<T, R> | null> {
  const run: LayerRun<T, R> = { done: [], left: [], errors: [] };
  for (let i = 0; i < items.length; i++) {
    try {
      const res = await work(items[i], i);
      if (!res || cancelled()) return null;
      run.done.push({ item: items[i], res });
    } catch (e: any) {
      if (cancelled()) return null;
      console.error(e);
      run.left.push(items[i]);
      run.errors.push(e);
      if (e?.everyFile) { run.left.push(...items.slice(i + 1)); break; }
    }
  }
  // (Cancel pressed after the last tile: a click waiting in the queue is taken first)
  await new Promise(r => setTimeout(r, 0));
  return cancelled() ? null : run;
}

/**
 * The results that no longer fit, as what they were made from has changed since (`fits` false), put with the items left:
 * the others are applied all the same. `gone`: items that are no longer there at all are not left either.
 */
export function dropStale<T, R>(run: LayerRun<T, R>, fits: (item: T) => boolean, gone: (item: T) => boolean) {
  const stale = run.done.filter(x => !fits(x.item)).map(x => x.item);
  run.left = [...run.left, ...stale].filter(x => !gone(x));
  if (!stale.length) return;
  run.done = run.done.filter(x => !stale.includes(x.item));
  run.errors.push(new Error(t('ai.changedMeanwhile')));
}

/** What went wrong, each reason said once. */
export const reasons = (errors: unknown[]) => [...new Set(errors.map(e => String((e as Error)?.message || e).replace(/\.+$/, '')))].join('. ');

/**
 * «Done: 1 of 3. Failed: Photo, Sky. Recraft: …»: `key`, what was done to them; `left`, the names of the layers
 * left (the first three, and how many more).
 */
export function partlyDone(key: 'ai.partDone' | 'ai.partSelected' | 'ai.partNotFound', done: number, left: string[], errors: unknown[]): string {
  const all = done + left.length, names = left.slice(0, 3).join(', ');
  return t(key, done, key === 'ai.partDone' ? all : tn('ai.ofLayers', all), left.length > 3 ? t('ai.andMore', names, left.length - 3) : names, reasons(errors));
}

/**
 * What a cloud service (by its name) will be sent and charge for: `n` layers. `one`: the only layer chosen, called «this
 * layer»; `images`: some of the pictures are of several layers together (a group, a clipping mask); `part`: only what is
 * selected in each; `hidden`: something of what is sent is not seen on the canvas; `covered`: the same, where only what
 * other layers cover can be (each goes as it shows by itself); `unseen`: how many of the layers chosen are not sent, as
 * they are not seen there.
 */
export function cloudNote(service: string, n: number, o: { one?: boolean; images?: boolean; part?: boolean; hidden?: boolean; covered?: boolean; unseen?: number }): string {
  const what = o.one ? t('ai.send.this') : tn(o.images ? 'ai.send.images' : 'ai.send.layers', n);
  return t('ai.send', service, what + (o.part ? t(n === 1 ? 'ai.send.part' : 'ai.send.parts') : ''))
    + (o.hidden ? ' ' + t('ai.send.hidden') : o.covered ? ' ' + t('ai.send.covered') : '') + (o.unseen ? ' ' + t('ai.send.unseen', tn('ai.send.layers', o.unseen)) : '');
}
