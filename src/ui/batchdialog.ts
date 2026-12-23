/**
 * File → Batch Processing, read from top to bottom: the files; what is done to them (AI quality enhancement or
 * upscaling, background removal, the long side, a correction); how they are saved. Then processed one by one with
 * progress.
 */
import { app } from '../app';
import { el } from '../core/util';
import { t, tn } from '../i18n';
import { openDialog, toast } from './dialog';
import { checkbox, select, segmented } from './controls';
import { icon } from './icons';
import {
  busy, collectSpending, keySettings, upscaleCanvas, upscaleProblem, upscaleTooBig, upscaleModelId, isLocalUpscale, subjectMatte,
  enhanceWith, enhanceProblem, balancesOnce, upscaleOptions, subjectOptions, desktopNote,
} from './aidialogs';
import { evalNumber, numberInput } from './numexpr';
import { adjustPresets } from '../core/presets';
import { BatchAi, BatchOps, BatchSource, BatchFormat, batchOps, batchSupported, pickSource, runBatch } from '../io/batch';
import { giveFile } from '../io/files';
import { tiedTo } from '../io/saverules';
import { NAME, hasKey, moneyText } from '../ai/cloud';
import { CLOUD, isCloud, isService, type Service, type SubjectEngine, type UpscaleEngine } from '../ai/cloudlist';
import { cloudPrice, upscaleMost } from '../ai/cloudops';
import type { CloudOp } from '../ai/cloudservice';
import { LOCAL_MODELS, ModelId, downloadModel, isModelDownloaded, modelSizeMb } from '../ai/models';
import { isAbortError, modelJob } from '../ai/ortclient';
import { confirmModelDownloads } from './modeldownload';

const subjectModel = (e: SubjectEngine): ModelId => (e === 'local' ? 'birefnet' : 'isnet');

/** The local models the chosen steps run. */
function localModels(ops: BatchOps): ModelId[] {
  const ids: ModelId[] = [];
  if (ops.enhance && isLocalUpscale(ops.enhanceEngine)) ids.push(upscaleModelId(ops.enhanceEngine, 2));
  if (ops.upscale && isLocalUpscale(ops.upscaleEngine)) ids.push(upscaleModelId(ops.upscaleEngine, ops.scale));
  if (ops.removeBg && !isCloud(ops.bgEngine)) ids.push(subjectModel(ops.bgEngine));
  return [...new Set(ids)];
}

/**
 * What a service charges for a file: a set price, or from this one up, by the file's size (`varies`); null: only that it is
 * by its size. `most`: the largest picture it enlarges, in words (a larger file is not sent, but listed at the end).
 */
type FilePrice = { least: number; varies: boolean; most?: string } | null;

/** The cloud services the chosen steps send the pictures to, with what they charge for a file. */
function cloudUse(ops: BatchOps): Map<Service, FilePrice> {
  const use = new Map<Service, FilePrice>();
  const add = (e: UpscaleEngine | SubjectEngine, op: CloudOp, scale?: number) => {
    if (!isService(e)) return;
    if (!isCloud(e)) { use.set(e, null); return; }
    const s = CLOUD[e], was = use.get(e), least = cloudPrice(s, op, 1, 1, scale);
    use.set(e, { least: (was?.least ?? 0) + least, varies: !!was?.varies || s.price(op, 8000, 8000, scale) > least, most: scale ? upscaleMost(s, scale) : was?.most });
  };
  // (the enhancement is an upscaling scaled back: the same request, at the same price)
  if (ops.enhance) add(ops.enhanceEngine, 'upscale', 2);
  if (ops.upscale) add(ops.upscaleEngine, 'upscale', ops.scale);
  if (ops.removeBg) add(ops.bgEngine, 'removeBg');
  return use;
}

const isJpeg = (name: string) => /\.jpe?g$/i.test(name);
/** The first names of a list, and how many more there are, for a message. */
const some = (names: string[]) => names.slice(0, 3).join(', ') + (names.length > 3 ? ' ' + t('batch.moreErrors', String(names.length - 3)) : '');

export function batchDialog() {
  const ops = batchOps(app.settings.batch);
  if (ops.adjust && ops.adjust !== '__auto' && !adjustPresets().some(p => p.name === ops.adjust)) ops.adjust = '';
  let src: BatchSource | null = null;
  /** those of the files that are open in tabs (none more is opened while this window is) */
  let open: string[] = [];
  const processed = t('batch.processed');

  const group = (title: string, ...items: (HTMLElement | null)[]) =>
    el('section', { class: 'prefs-group' }, el('div', { class: 'prefs-head' }, title), ...items);
  /** a row: its label (a check box, or text) and the options it has */
  const row = (label: HTMLElement | string, opts: HTMLElement) =>
    el('div', { class: 'batch-row' }, typeof label === 'string' ? el('span', { class: 'batch-label' }, label) : label, opts);
  const opts = (...items: (HTMLElement | string | null)[]) => el('div', { class: 'batch-opts' }, ...items);
  /** a line under a row's options, in line with them */
  const sub = (cls: string, ...items: (HTMLElement | string)[]) => el('div', { class: 'batch-sub ' + cls }, ...items);
  /** the options of a step that is off: dimmed and out of reach */
  const enable = (box: HTMLElement, on: boolean) => {
    box.classList.toggle('off', !on);
    box.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select').forEach(n => { n.disabled = !on; });
  };

  /* ----- files ----- */
  const srcInfo = el('div', { class: 'batch-src-info muted' }, t('batch.noSource'));
  const pick = async (kind: 'folder' | 'files') => {
    try {
      const s = await pickSource(kind, processed);
      if (!s) return;
      if (!s.items.length) { toast(t('batch.noImages'), 'error'); return; }
      const tied: string[] = [];
      // (GIF and BMP are not written over, see runBatch)
      for (const it of s.items) if (!/\.(gif|bmp)$/i.test(it.name) && (await tiedTo(it.file, app.docs)).length) tied.push(it.name);
      src = s; open = tied;
      srcInfo.classList.remove('muted');
      srcInfo.textContent = kind === 'folder' ? t('batch.folderInfo', s.folder, String(s.items.length)) : t('batch.filesInfo', String(s.items.length));
      update();
    } catch (e: any) { toast(`${t('app.error')}: ${e?.message || e}`, 'error', 5000); }
  };
  const folderBtn = el('button', { class: 'btn sm' }, t('batch.pickFolder'));
  const filesBtn = el('button', { class: 'btn sm' }, t('batch.pickFiles'));
  folderBtn.addEventListener('click', () => pick('folder'));
  filesBtn.addEventListener('click', () => pick('files'));
  // (a browser without access to folders: said at once, in the buttons' place, and nothing can be started)
  const supported = batchSupported();

  /* ----- processing ----- */
  const engines = (value: UpscaleEngine, set: (v: UpscaleEngine) => void) => select<UpscaleEngine>(upscaleOptions(), value, v => { set(v); update(); });
  const enhOpts = opts(engines(ops.enhanceEngine, v => { ops.enhanceEngine = v; }));
  const upOpts = opts(
    select([{ value: '2', label: '2x' }, { value: '4', label: '4x' }], String(ops.scale), v => { ops.scale = +v as 2 | 4; update(); }),
    engines(ops.upscaleEngine, v => { ops.upscaleEngine = v; }));
  const bgOpts = opts(select<SubjectEngine>(subjectOptions(), ops.bgEngine, v => { ops.bgEngine = v; update(); }));
  /** the format chosen before background removal switched it to PNG (put back when it is turned off again) */
  let formatBefore: BatchFormat | null = null;
  // quality enhancement or upscaling, one of the two: both enlarge the picture with the same models, and the
  // upscaling keeps what the enhancement scales back (turning one on turns the other off)
  const tick = (r: HTMLElement, on: boolean) => { r.querySelector<HTMLInputElement>('.check input')!.checked = on; };
  const enhRow: HTMLElement = row(checkbox(t('batch.enhance'), ops.enhance, v => { ops.enhance = v; if (v && ops.upscale) { ops.upscale = false; tick(upRow, false); } update(); }), enhOpts);
  const upRow: HTMLElement = row(checkbox(t('batch.upscale'), ops.upscale, v => { ops.upscale = v; if (v && ops.enhance) { ops.enhance = false; tick(enhRow, false); } update(); }), upOpts);
  const bgRow = row(checkbox(t('batch.removeBg'), ops.removeBg, v => {
    ops.removeBg = v;
    // a transparent background needs PNG (or WebP): JPEG, or the format of JPEG files, is switched to it
    if (v && !ops.overwrite && (ops.format === 'jpeg' || ops.format === 'same')) { formatBefore = ops.format; setFormat('png'); }
    else if (!v && formatBefore && ops.format === 'png') setFormat(formatBefore);
    if (!v) formatBefore = null;
    update();
  }), bgOpts);
  // the services that are in the desktop app only: under what enlarges when that is on, else under the background's removal
  // those that do it
  const note = (op: Parameters<typeof desktopNote>[0]) => { const n = desktopNote(op); return n && sub('', n); };
  const elsewhere = note('upscale'), elsewhereBg = note('other');
  // what the cloud services chosen charge, and what is left on the account (said, not enforced); a missing key
  const cloud = el('div', { class: 'batch-sub batch-cloud sm' });

  const longInput = numberInput(el('input', { class: 'text-input sm batch-num', value: ops.long }) as HTMLInputElement, 16, 30000);
  longInput.addEventListener('change', () => {
    const n = Math.round(evalNumber(longInput.value) ?? NaN);
    if (n >= 16) ops.long = Math.min(30000, n);
    longInput.value = String(ops.long);
  });
  const longOpts = opts(longInput, el('span', { class: 'muted' }, t('batch.px')));
  const enlarge = sub('', checkbox(t('batch.enlarge'), ops.enlarge, v => { ops.enlarge = v; }));
  const longRow = row(checkbox(t('batch.longSide'), ops.resize, v => { ops.resize = v; update(); }), longOpts);
  const adjOpts = [{ value: '', label: t('batch.noAdjust') }, { value: '__auto', label: t('batch.auto') }, ...adjustPresets().map(p => ({ value: p.name, label: p.name }))];
  const adjInfo = el('span', { class: 'ai-svc-info batch-info', title: t('batch.adjustHint'), 'data-tip-pos': 'right' }, icon('info', 14));
  const adjustRow = row(t('batch.adjust'), opts(select(adjOpts, ops.adjust, v => { ops.adjust = v; }), adjInfo));

  /* ----- saving ----- */
  const quality = numberInput(el('input', { class: 'text-input sm batch-num', value: ops.quality }) as HTMLInputElement, 10, 100);
  quality.addEventListener('change', () => {
    const n = evalNumber(quality.value);
    if (n !== null) ops.quality = Math.max(10, Math.min(100, Math.round(n)));
    quality.value = String(ops.quality);
  });
  const fmtSel = select<BatchFormat>([
    { value: 'same', label: t('batch.sameFormat') }, { value: 'jpeg', label: 'JPEG' }, { value: 'png', label: 'PNG' }, { value: 'webp', label: 'WebP' },
  ], ops.format, v => { ops.format = v; formatBefore = null; update(); });
  const setFormat = (f: BatchFormat) => { ops.format = f; fmtSel.value = f; };
  const qualityBox = el('span', { class: 'batch-quality' }, el('span', { class: 'muted' }, t('batch.quality')), quality, el('span', { class: 'muted' }, '%'));
  // EXIF is kept in JPEG files only
  const exifRow = sub('', checkbox(t('batch.keepExif'), ops.keepExif, v => { ops.keepExif = v; }));
  const noAlpha = sub('warn-text sm', t('batch.jpegNoAlpha'));
  const saveNote = sub('batch-note muted');
  const saveSeg = segmented<'folder' | 'over'>([
    { value: 'folder', label: t('batch.toFolder'), title: t('batch.toFolder') }, { value: 'over', label: t('batch.overwrite'), title: t('batch.overwrite') },
  ], ops.overwrite ? 'over' : 'folder', v => { ops.overwrite = v === 'over'; update(); });

  /* ----- what depends on the choices ----- */
  const balanceOf = balancesOnce();
  let cloudSeq = 0;
  const showCloud = () => {
    const my = ++cloudSeq;
    cloud.replaceChildren();
    const count = src?.items.length ?? 0;
    for (const [s, price] of cloudUse(ops)) {
      if (!hasKey(s)) { cloud.append(el('div', { class: 'warn-text' }, t('ai.needKey', NAME[s]))); continue; }
      const each = price && moneyText(s, price.least);
      const cost = !each ? t('batch.topazPrice')
        : price.varies ? t('batch.costFrom', NAME[s], each)
        : count > 1 ? t('batch.costTotal', NAME[s], each, moneyText(s, price.least * count))
        : t('batch.costFile', NAME[s], each);
      const what = price?.most ? `${cost} · ${t('batch.upTo', price.most)}` : cost;
      const free = isCloud(s) && CLOUD[s].free;
      const line = el('div', { class: 'muted' }, free ? `${what} · ${t('ai.freeOps', free)}` : what);
      cloud.append(line);
      void balanceOf(s).then(b => {
        if (my !== cloudSeq || !b) return;
        line.textContent = `${what} · ${t('ai.left', moneyText(s, b.left, true))}`;
        if (price && b.left < price.least * Math.max(1, count)) line.after(el('div', { class: 'warn-text' }, t('ai.notEnough')));
      });
    }
    // what leaves the computer, as the other windows say it (two services at most: the enhancement or upscaling, and the background)
    const names = [...cloudUse(ops).keys()].map(s => NAME[s]);
    if (names.length) cloud.append(el('div', { class: 'muted' }, t(names.length > 1 ? 'batch.sentBoth' : 'batch.sent', ...names)));
    cloud.style.display = names.length ? '' : 'none';
  };
  const update = () => {
    enable(enhOpts, ops.enhance);
    enable(upOpts, ops.upscale);
    enable(bgOpts, ops.removeBg);
    if (elsewhere) elsewhere.style.display = ops.enhance || ops.upscale ? '' : 'none';
    if (elsewhereBg) elsewhereBg.style.display = ops.removeBg && !ops.enhance && !ops.upscale ? '' : 'none';
    enable(longOpts, ops.resize);
    enable(enlarge, ops.resize);
    fmtSel.disabled = ops.overwrite;
    if (ops.overwrite) setFormat('same');
    qualityBox.style.visibility = ops.format === 'png' ? 'hidden' : '';
    exifRow.style.display = ops.format === 'same' || ops.format === 'jpeg' ? '' : 'none';
    // the removed background saved as JPEG is white
    const jpegOut = ops.format === 'jpeg' || (ops.format === 'same' && !!src?.items.some(it => isJpeg(it.name)));
    noAlpha.style.display = ops.removeBg && jpegOut ? '' : 'none';
    saveNote.classList.toggle('warn', ops.overwrite);
    saveNote.textContent = ops.overwrite ? t('batch.overwriteNote') + (open.length ? ' ' + t('batch.openNote', some(open)) : '')
      : !src ? (supported ? t('batch.folderNoteNone') : '')
      : src.outLabel ? t('batch.folderNote', src.outLabel) : t('batch.folderNoteAsk');
    showCloud();
  };
  update();

  const body = el('div', { class: 'batch' },
    group(t('batch.files'),
      supported ? el('div', { class: 'batch-row' }, el('div', { class: 'batch-src' }, folderBtn, filesBtn), srcInfo) : el('div', { class: 'warn-text' }, t('batch.noAccess'))),
    group(t('batch.processing'),
      enhRow, upRow, elsewhere, bgRow, elsewhereBg, cloud,
      longRow, enlarge,
      adjustRow),
    group(t('batch.save'),
      row(t('batch.format'), opts(fmtSel, qualityBox)), exifRow, noAlpha,
      row(t('batch.dest'), opts(saveSeg)), saveNote));

  const dlg = openDialog({
    // the size field is one option among several: none of them takes the focus on opening
    title: t('cmd.batch'), body, width: 640, okLabel: t('batch.run'), autoFocus: false,
    onOk: async () => {
      // (Enter reaches here even while OK is off)
      if (!src) { toast(t(supported ? 'batch.noSource' : 'batch.noAccess'), 'error'); return false; }
      if (!ops.enhance && !ops.upscale && !ops.removeBg && !ops.resize && !ops.adjust && ops.format === 'same') { toast(t('batch.nothing'), 'error'); return false; }
      // a cloud service without its key: the settings at its field, and this window shows the price once it is given
      for (const s of cloudUse(ops).keys()) if (!hasKey(s)) {
        toast(t('ai.needKey', NAME[s]), 'error', 4000);
        keySettings(s, update);
        return false;
      }
      // the local models not downloaded yet: asked about once, before the first file (declined, this window stays)
      const asked = JSON.stringify(ops);
      if (!(await confirmModelDownloads(localModels(ops)))) return false;
      // (a choice changed behind the question: asked anew)
      if (JSON.stringify(ops) !== asked) return false;
      app.settings.batch = { ...ops };
      app.saveSettings();
      void run(src, { ...ops });
    },
  });
  if (!supported) dlg.root.querySelector<HTMLButtonElement>('.dlg-foot .btn.primary')!.disabled = true;
}

async function run(src: BatchSource, ops: BatchOps) {
  let stop = false;
  const ac = new AbortController();
  const b = busy(t('batch.preparing'), () => { stop = true; ac.abort(); });
  // the cloud charges summed up at the end, not said (with the balance asked) after each file
  const spending = collectSpending();
  // the models of this batch stay as they are until its end: the worker is not let go between two pictures, and a
  // model the browser would not keep is not downloaded again for each of them
  const jobOver = modelJob(localModels(ops));
  // (an original open in a tab, written over: the document there has it no more)
  const given: string[] = [];
  if (ops.overwrite) src = { ...src, items: src.items.map(it => ({ ...it, write: async (data, name) => { await it.write(data, name); if (await giveFile(it.file)) given.push(it.name); } })) };
  try {
    // (the separate folder first: the browser asks where it goes only just after a click)
    const out = ops.overwrite ? null : await src.openOutput();
    // the models agreed to, downloaded before the first file (a failed download stops here, not at every file)
    for (const id of localModels(ops)) {
      if (await isModelDownloaded(id)) continue;
      const label = t('ai.downloadingMb', modelSizeMb(id));
      b.note(LOCAL_MODELS[id].title);
      b.set(label, 0);
      await downloadModel(id, p => b.set(label, p), ac.signal);
    }
    b.note('');
    // the file being made on the first line, the step of it on the second; the bar for the whole batch, the
    // upscaling's progress moving it within a file
    let label = '', at = 0;
    const total = src.items.length;
    const show = (p: number) => b.set(label, (at + p) / total);
    const step = { set: (text: string, p?: number) => { b.note(text); if (p !== undefined) show(p); }, note: () => {}, close: () => {} };
    // (cancelled meanwhile, e.g. while a cloud upscale was out: the next step sends nothing, the file is left)
    const ai: BatchAi = {
      enhance: async c => {
        if (stop) return null;
        const why = enhanceProblem(ops.enhanceEngine, c.width, c.height);
        if (why) throw new Error(why);
        return enhanceWith(c, ops.enhanceEngine, step, () => stop, ac.signal);
      },
      upscale: async c => {
        if (stop) return null;
        const why = upscaleProblem(ops.upscaleEngine, c.width, c.height, ops.scale) ?? (upscaleTooBig(c.width, c.height, ops.scale) ? t('ai.tooBig') : null);
        if (why) throw new Error(why);
        return upscaleCanvas(c, ops.scale, ops.upscaleEngine, step, () => stop, ac.signal);
      },
      matte: async c => (stop ? null : subjectMatte(c, ops.bgEngine, t('ai.removingBg'), step, ac.signal)),
    };
    const r = await runBatch(src, ops, out, (i, n, name) => {
      at = i;
      label = name ? t('batch.progress', String(i + 1), String(n), name) : t('batch.finishing');
      b.note('');
      show(0);
    }, () => stop, ai);
    const spent = await spending.end();
    b.close();
    if (r.errors.length) {
      const more = r.errors.length - 20;
      openDialog({
        title: t('cmd.batch'), cancelLabel: null, width: 460,
        body: el('div', {}, el('p', { class: 'dlg-text' }, t(r.stopped ? 'batch.stoppedErrors' : 'batch.doneErrors', String(r.done), String(r.errors.length))),
          ...spent.map(line => el('p', { class: 'dlg-text' }, line)),
          el('div', { class: 'batch-errors mono' }, ...r.errors.slice(0, 20).map(e => el('div', {}, `${e.name}: ${e.message}`)),
            more > 0 ? el('div', {}, t('batch.moreErrors', String(more))) : null)),
      });
    } else {
      toast(r.stopped ? t('batch.stopped', String(r.done)) : t('batch.done', String(r.done)), 'info', 4000);
      for (const line of spent) toast(line, 'info', 6000);
    }
  } catch (e: any) {
    // (anything charged before it stopped is still said)
    void spending.end().then(lines => lines.forEach(line => toast(line, 'info', 6000)));
    b.close();
    if (stop || isAbortError(e)) { if (stop) toast(t('ai.cancelled')); return; }
    toast(`${t('app.error')}: ${e?.message || e}`, 'error', 6000);
  } finally {
    jobOver();
    if (given.length) { toast(t(given.length > 1 ? 'app.fileGivenMany' : 'app.fileGiven', some(given)), 'info', 10000); app.update('tabs'); }
  }
}
