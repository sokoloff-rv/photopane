import { app } from '../app';
import { el, createCanvas, ctx2d, cloneCanvas, canvasToBlob, readPixels, rectIntersect, rectUnion, Rect } from '../core/util';
import { t, tn, fmtNum } from '../i18n';
import { openDialog, toast, busy } from './dialog';
export { busy };
import { select, iconButton } from './controls';
import { icon } from './icons';
import { Layer, hasEffects } from '../core/layer';
import { drawNode, applyMask, renderArea, renderChildren } from '../core/render';
import { effectsReach } from '../core/effects';
import type { Doc } from '../core/document';
import { Selection } from '../core/selection';
import { convertPixels } from '../core/colorspace';
import { pixelBounds } from '../core/edges';
import { OVERLAP, goOnOver } from '../core/join';
import { flatten } from '../core/ops';
import { resizeDocument } from './docdialogs';
import { applySelection } from '../tools/select';
import {
  aiSettings, hasKey, NeedKeyError, topazUpscale, topazModelFor, cloudCall,
  NAME, moneyText, accountBalance, tellsBalance, topazEstimate, onSpent, within, Balance, keyOf,
  defaultUpscaleEngine, defaultEnhanceEngine, defaultSubjectEngine,
} from '../ai/cloud';
import { CLOUD, isCloud, isService, offered, cloudOffered, desktopOnly, upscaleEngines, subjectEngines, type CloudId, type Service, type SubjectEngine, type UpscaleEngine } from '../ai/cloudlist';
import { cloudInpaint, cloudOutpaint, cloudPrice, cloudProblem, cloudRemoveBg, cloudUpscale, fit, outpaintReduced, promptProblem, unlessCancelled } from '../ai/cloudops';
import { fillArea, fillMask, fillReach } from '../ai/genfill';
import { CloudError, LAST_CHANCE, inTauri, pause, type Sides } from '../ai/cloudservice';
import { spentOver } from '../ai/usage';
import {
  ALL_MODEL_IDS, LOCAL_MODELS, MODEL_GROUPS, ModelId, allowDownload, downloadModel, hasWebGpu, heldModels, isModelDownloaded, listCachedModels,
  modelSizeMb, onModelNotSaved,
} from '../ai/models';
import { removeLocalModel, purgeLocalModels, isAbortError } from '../ai/ortclient';
import { enhanceCanvas, canEnhance, contentBounds, modelInput, selectedPart, PIECE_MARGIN } from '../ai/enhance';
import { eachLayer, dropStale, partlyDone, reasons, cloudNote } from '../ai/layerrun';
import type { RgbProfile } from '../core/colormgmt';
import { confirmModelDownload } from './modeldownload';
import { settingsDialog } from './settings';
import type { MattingModel } from '../ai/matting';

/* ---------------- money ---------------- */
/** «Стоимость: 40 единиц ($0,04)»: said where a cloud operation is called, and while it runs */
const costText = (s: Service, n: number) => t('ai.cost', moneyText(s, n));
const leftText = (s: Service, b: Balance) => t('ai.left', moneyText(s, b.left, true));
const balanceText = (s: Service, b: Balance) => moneyText(s, b.left, true) + (b.reserved ? `, ${t('ai.reserved', fmtNum(b.reserved))}` : '');
/** How many operations a service gives a new account for nothing (0: none): which of them were free, PhotoPane is not told, so what it counts there are list prices. */
const freeOps = (s: Service) => (isCloud(s) && CLOUD[s].free) || 0;
const freeText = (s: Service) => (freeOps(s) ? t('ai.freeOps', freeOps(s)) : '');

/**
 * The balances a window asks for, once for each key (one replaced in the settings meanwhile is asked about anew); null
 * where it is not told or could not be found out.
 */
export function balancesOnce(): (s: Service) => Promise<Balance | null> {
  const asked = new Map<string, Promise<Balance | null>>();
  return s => {
    if (!hasKey(s) || !tellsBalance(s)) return Promise.resolve(null);
    const id = s + '|' + keyOf(s);
    let p = asked.get(id);
    if (!p) { p = within(accountBalance(s)).catch(() => null); asked.set(id, p); }
    return p;
  };
}

/**
 * What a service will charge, said in `line` («Cost: 40 units ($0.04) · 960 units ($0.96) remaining»), and in `short` when
 * the account has less than that; said, not enforced (the balance may be a moment old). `price` null: not found out;
 * `still`: the window still says this when the balance comes.
 */
async function sayCost(s: Service, price: number | null, line: HTMLElement, short: HTMLElement, balance: (s: Service) => Promise<Balance | null>, still: () => boolean) {
  const cost = price == null ? t('ai.costUnknown') : costText(s, price);
  line.textContent = freeText(s) ? `${cost} · ${freeText(s)}` : cost;
  const b = await balance(s);
  if (!b || !still()) return;
  line.textContent = `${cost} · ${leftText(s, b)}`;
  if (price != null && b.left < price) { short.textContent = t('ai.notEnough'); short.style.display = ''; }
}

/** an error said under the service's name: without the name again */
const withoutName = (s: Service, e: unknown) => {
  const m = String((e as Error)?.message ?? e).replace(NAME[s] + ': ', '');
  return m === t('ai.err.key') ? t('ai.keyRejected') : m.charAt(0).toUpperCase() + m.slice(1);
};

/** the spending shown in the open AI settings, redrawn as a charge is recorded */
let usageView: (() => void) | null = null;
/** the charges of a batch being processed, by service: summed up at its end instead of said one by one */
let collected: Map<Service, { prices: Promise<number | null>[]; key: string }> | null = null;

// every charge said as it happens, with what is left on the key it was made with (a cancelled request is charged
// too, the service has done it). The balances are asked at once, the notices given in the order of the charges.
const said = new Map<Service, Promise<void>>();
onSpent((s, price, key) => {
  usageView?.();
  if (collected) {
    const c = collected.get(s) ?? { prices: [], key };
    c.prices.push(price); c.key = key;
    collected.set(s, c);
    return;
  }
  // (the balance after the price: Topaz has charged by the time it is known)
  const both = price.then(async n => ({ n, b: await within(accountBalance(s, key)).catch(() => null) }));
  said.set(s, (said.get(s) ?? Promise.resolve()).then(() => both).then(({ n, b }) => {
    usageView?.();
    toast(spentText(s, n, b), 'info', 5000);
  }));
});
/** «Recraft: spent 40 units ($0.04), 960 units ($0.96) remaining»; «Bria: list price $0.018» */
const spentText = (s: Service, n: number | null, b: Balance | null) =>
  `${NAME[s]}: ${n == null ? t('ai.spentUnknown') : t(freeOps(s) ? 'ai.spentList' : 'ai.spent', moneyText(s, n))}${b ? ', ' + leftText(s, b) : ''}`;

/**
 * The cloud charges made from now on (a batch): recorded as always, but not said one by one, nor the balance asked
 * after each. `end()` gives a line for each service charged, what was spent and what is left (asked once).
 */
export function collectSpending(): { end(): Promise<string[]> } {
  const mine: NonNullable<typeof collected> = collected = new Map();
  return {
    async end() {
      if (collected === mine) collected = null;
      const lines: string[] = [];
      for (const [s, c] of mine) {
        const known = (await Promise.all(c.prices)).filter((n): n is number => n != null);
        const b = await within(accountBalance(s, c.key)).catch(() => null);
        lines.push(spentText(s, known.length ? known.reduce((a, n) => a + n, 0) : null, b));
      }
      return lines;
    },
  };
}

/** Why nothing came of it, as a toast; a missing key opens the settings. `cloud`: from a paid service, it stays until it is closed: it may say that money was taken. */
function sayErrors(errors: unknown[], cloud: boolean) {
  const noKey = errors.find(e => e instanceof NeedKeyError);
  if (noKey) { toast(t('ai.needKey', NAME[noKey.service]), 'error', 4000); keySettings(noKey.service); }
  else toast(`${t('app.error')}: ${reasons(errors)}`, 'error', cloud ? 0 : 6000);
}

/** Run a call of an engine; a missing key opens the settings, errors become a toast (see sayErrors). */
async function guarded<T>(cloud: boolean, fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); }
  catch (e: any) {
    if (!(e instanceof NeedKeyError)) console.error(e);
    sayErrors([e], cloud);
    return null;
  }
}

/**
 * What an engine made put into the document by `place`, all of it or nothing. Should that fail, as when memory runs out, the
 * document is as it was before, and the user is told: of a service, that the operation was charged. `errors`: what went wrong
 * with other layers of the run, said too. Whether it is there.
 */
function placeResult(d: Doc, engine: UpscaleEngine | SubjectEngine, place: () => void, errors: unknown[] = []): boolean {
  const { picked } = d;
  try { place(); return true; } catch (e) {
    console.error(e);
    const paid = isService(engine);
    sayErrors([paid ? new CloudError(NAME[engine], 'paidFailed') : new Error(t('ai.placeFailed')), ...errors], paid);
    putBack(d, picked);
    return false;
  }
}
/** The document as it was before a change that failed halfway; `picked`: the layers chosen then (History keeps those chosen now). */
function putBack(d: Doc, picked: Set<number>) {
  d.history.putBack();
  d.picked = picked;
  d.invalidate();
  app.update('canvas', 'layers', 'history', 'overlay', 'tabs');
}

/* ---------------- several layers ---------------- */
/** The raster layers selected in the Layers panel, those inside the selected groups too. */
function rasterTargets(): Layer[] {
  const add = (l: Layer): Layer[] => (l.isGroup ? l.children.flatMap(add) : l.kind === 'text' ? [] : [l]);
  return app.layersPanel.selected().flatMap(add);
}

/**
 * Which layers each engine is given by a command that works on their own pixels, and what the window says of it: a cloud
 * service is sent only layers whose pixels are seen on the canvas, a local model gets them all. (Looked at only once a
 * cloud service is chosen.) `one`: a single layer is chosen, called «this layer»; `part`: only what is selected goes.
 */
function sharing(d: Doc, layers: Layer[], one: boolean, part: boolean) {
  const parts = madeOnce(d, () => new Map(layers.filter(l => d.find(l.id)).map(l => [l, ownParts(d, l, part ? d.selection : null)])));
  const unseen = madeOnce(d, () => layers.filter(l => parts().get(l)?.seen === false && canvasContentBox(l.canvas)));
  return {
    given: (cloud: boolean) => (cloud ? layers.filter(l => !unseen().includes(l)) : layers),
    /** `sent`: those given to the service that have something to send */
    note: (s: Service, sent: Layer[]) => cloudNote(NAME[s], sent.length, {
      one, part: part && !!d.selection, hidden: sent.some(l => parts().get(l)?.hidden), unseen: unseen().length,
    }),
    /** why there is nothing to send: the layers are not seen; null when it is not that */
    problem: (s: Service) => (unseen().length ? t(one ? 'ai.notSeen.one' : 'ai.notSeen.all', NAME[s]) : null),
  };
}

/**
 * The layers as they are when a run begins, to tell at its end whether what was made from one still fits it: the canvas
 * of the same size, the layer there and not changed (every change to it raises its version). What was changed elsewhere,
 * a file placed meanwhile say, does not spoil a result, which may be paid for.
 */
function layersNow(d: Doc) {
  const w = d.width, h = d.height, look = (l: Layer) => [l.version, l.x, l.y, l.visible, l.opacity, l.fillOpacity, l.blend, l.clipped].join();
  const was = new Map(d.layers.map(l => [l, { version: l.version, look: look(l) }]));
  const here = (l: Layer) => d.find(l.id) === l && d.width === w && d.height === h;
  return {
    /** its own pixels and its mask are the same (it may have been moved) */
    same: (l: Layer) => here(l) && was.get(l)?.version === l.version,
    /** it shows the same: nor have the layers in it changed, nor the groups it is in and the bases these are clipped to */
    shownSame: (l: Layer) => {
      const all = [l, ...l.descendants()];
      for (let p = l; p && p !== d.root; p = p.parent!) all.push(p, clipBaseOf(p) ?? p);
      return all.every(x => here(x) && was.get(x)?.look === look(x));
    },
  };
}

/**
 * The layers a run left undone, for the command's window to offer again: these alone, at their own price, with another
 * engine if wanted. `message`: what was done, what was not and why.
 */
interface Rest { d: Doc; layers: Layer[]; message: string }

/**
 * The layers left undone stay selected in the Layers panel, alone: the command run again by hand takes only them too,
 * not those done (and paid for) already. Before the step of the layers done is made.
 */
function selectLeft(d: Doc, left: Layer[]) {
  if (!left.length) return;
  if (!left.some(l => l.id === d.activeId)) d.setActive(left[left.length - 1]);
  app.layersPanel.setSelected(d, left);
}

/** The window for the layers left; just the message when another document has been opened over this one meanwhile (`cloud`: see sayErrors). */
function offerRest(d: Doc, message: string, cloud: boolean, open: (message: string) => void) {
  if (app.doc === d) open(message); else toast(message, 'error', cloud ? 0 : 8000);
}

// a model the browser would not keep (a private window, no room left for the site): said once, when it happens; the
// model then stays in memory until the program is closed (ai/models.ts)
onModelNotSaved(() => toast(t('ai.modelNotSaved'), 'info', 10000));

/* ---------------- settings ---------------- */
/**
 * A service's API key is missing: Edit → Settings, scrolled to the cloud services with that key's field focused.
 * `onClosed`: the window that asked shows what changed.
 */
export function keySettings(s: Service, onClosed?: () => void) {
  settingsDialog({ key: s, onClose: onClosed });
}

/**
 * The AI group of the settings: Local models (cache & pre-download) and Cloud services (API keys, balances,
 * spending), one under the other. The keys are kept as they are typed. The balances are asked for only once
 * `loadBalances` is called (the cloud services shown). `refresh` draws anew what depends on the language or the
 * settings (the list of models, the spending, the balances once asked for); `close` stops the downloads.
 */
export function aiSettingsPane() {
  const keyInput = (v: string | undefined, save: (v: string | undefined) => void) => {
    const i = el('input', { class: 'text-input', type: 'password', value: v || '', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    i.addEventListener('keydown', e => e.stopPropagation());
    i.addEventListener('input', () => { save(i.value.trim() || undefined); app.saveSettings(); });
    const eye = el('button', { class: 'btn sm', type: 'button' }, t('ai.show'));
    eye.addEventListener('click', () => { i.type = i.type === 'password' ? 'text' : 'password'; eye.textContent = i.type === 'password' ? t('ai.show') : t('ai.hide'); });
    return { i, row: el('div', { class: 'ai-key' }, i, eye) };
  };
  const svcHead = (name: string, tipKey: string) =>
    el('div', { class: 'ai-svc-head' },
      el('span', { class: 'ai-svc-title', title: t(tipKey), 'data-tip-pos': 'right' },
        el('span', { class: 'ai-svc-name' }, name),
        el('span', { class: 'ai-svc-info' }, icon('info', 14))));

  // live balance under each key
  const balanceLine = (svc: Service, input: HTMLInputElement) => {
    const text = el('span', {});
    const again = iconButton('refresh', t('ai.refresh'), () => load(), 'ai-refresh');
    again.type = 'button';
    const line = el('div', { class: 'ai-balance sm' }, text, again);
    let seq = 0;
    const load = () => {
      const key = input.value.trim();
      line.style.display = key ? '' : 'none';
      const my = ++seq;
      if (!key) return;
      text.className = 'muted';
      text.textContent = t('ai.balanceLoading');
      within(accountBalance(svc, key)).then(
        b => { if (my === seq) text.textContent = t('ai.balance', balanceText(svc, b)); },
        e => { if (my === seq) { text.className = 'warn-text'; text.textContent = withoutName(svc, e); } });
    };
    let wait = 0;
    input.addEventListener('input', () => {
      ++seq; clearTimeout(wait); wait = window.setTimeout(load, 700);
      text.className = 'muted'; text.textContent = t('ai.balanceLoading');
    });
    input.addEventListener('change', () => { clearTimeout(wait); load(); });
    // (asked for once the cloud services are shown: until then only whether there is a key to show it for)
    line.style.display = input.value.trim() ? '' : 'none';
    text.className = 'muted';
    text.textContent = t('ai.balanceLoading');
    return { line, load };
  };
  /** Each service that can be used here: its key, where one is made, and what is left on the account, or that it is not told. */
  const services = offered().map(id => {
    // (the settings object asked anew each time: Reset All Settings may have replaced it)
    const key = keyInput(keyOf(id), v => { aiSettings()[`${id}Key`] = v; }), page = isCloud(id) && CLOUD[id].keyPage;
    const balance = tellsBalance(id) ? balanceLine(id, key.i) : null;
    // (a link in the browser; the desktop app opens no pages: the address, to be copied)
    const short = page && page.replace('https://', '');
    const where = page && el('div', { class: 'muted sm ai-key-page' }, t('ai.getKey') + ' ',
      inTauri() ? el('span', {}, short) : el('a', { href: page, target: '_blank', rel: 'noopener' }, short));
    const note = el('div', { class: 'muted sm' });
    /** (said anew when the language changes) */
    const say = () => {
      note.textContent = [tellsBalance(id) ? '' : t('ai.noBalance', NAME[id]), freeOps(id) ? t('ai.free', freeOps(id)) : ''].filter(Boolean).join(' ');
      note.style.display = note.textContent ? '' : 'none';
    };
    say();
    const row = el('div', { class: 'ai-svc', 'data-service': id }, svcHead(NAME[id], 'ai.use.' + id), key.row, where || null, balance?.line ?? null, note);
    return { id, i: key.i, balance, say, row };
  });
  const loadBalances = () => { for (const s of services) s.balance?.load(); };
  // (a service that does not work in the browser: said, without a field for its key; a key saved for it all the same, by
  // an earlier version or from a settings file, can be deleted)
  const elsewhere = desktopOnly().map(id => {
    const note = el('div', { class: 'muted sm' }), forget = el('button', { class: 'btn sm', type: 'button', style: { alignSelf: 'flex-start' } });
    const say = () => {
      note.textContent = t('ai.desktopOnly', NAME[id]);
      forget.textContent = t('ai.deleteKey');
      forget.style.display = hasKey(id) ? '' : 'none';
    };
    forget.addEventListener('click', () => { delete aiSettings()[`${id}Key`]; app.saveSettings(); say(); });
    say();
    return { say, row: el('div', { class: 'ai-svc', 'data-service': id }, svcHead(NAME[id], 'ai.use.' + id), note, forget) };
  });

  // --- Local models: grouped by task, with cached state, pre-download and delete ---
  const downloads = new Map<ModelId, { ac: AbortController; pct: number }>();
  const modelGroups = el('div', { class: 'ai-model-groups' });
  const cacheFoot = el('div', { class: 'ai-cache-foot sm' });
  let closed = false;

  const renderModels = async () => {
    const cached = new Map((await listCachedModels()).map(c => [c.id, c.bytes]));
    // (those the browser would not keep, held in memory in the file's place until the program is closed)
    const inMemory = new Map(heldModels().map(c => [c.id, c.bytes]));
    if (closed) return;
    modelGroups.innerHTML = '';
    let totalBytes = 0;
    for (const grp of MODEL_GROUPS) {
      const list = el('div', { class: 'ai-models' });
      for (const id of ALL_MODEL_IDS) {
        const info = LOCAL_MODELS[id];
        if (info.group !== grp.id) continue;
        const hitBytes = cached.get(id);
        if (hitBytes) totalBytes += hitBytes;
        const memBytes = hitBytes ? undefined : inMemory.get(id);
        const mb = hitBytes || memBytes ? Math.max(1, Math.round((hitBytes || memBytes)! / 1_048_576)) : modelSizeMb(id);
        const dl = downloads.get(id);

        let right: HTMLElement;
        if (dl) {
          const pct = el('span', { class: 'muted sm ai-model-pct' }, `${Math.round(dl.pct * 100)}%`);
          const stop = iconButton('x', t('dlg.cancel'), () => dl.ac.abort(), 'ai-cache-act');
          stop.type = 'button';
          right = el('div', { class: 'ai-model-right' }, pct, stop);
        } else if (hitBytes) {
          const ok = el('span', { class: 'ai-model-ok', title: t('ai.cached') }, icon('check', 13));
          const del = iconButton('trash', t('ai.cacheDelete'), async () => {
            await removeLocalModel(id);
            void renderModels();
          }, 'ai-cache-act');
          del.type = 'button';
          right = el('div', { class: 'ai-model-right' }, ok, el('span', { class: 'muted sm' }, `${mb} ${t('ai.mb')}`), del);
        } else if (memBytes) {
          // not in the cache, and nothing to download either: said as it is, and it can be let go
          const del = iconButton('trash', t('ai.memoryDelete'), async () => {
            await removeLocalModel(id);
            void renderModels();
          }, 'ai-cache-act');
          del.type = 'button';
          right = el('div', { class: 'ai-model-right' },
            el('span', { class: 'muted sm ai-model-mem', title: t('ai.inMemoryTip') }, `${t('ai.inMemory')} · ${mb} ${t('ai.mb')}`), del);
        } else {
          const get = iconButton('cloudDown', t('ai.cacheDownload'), () => {
            const ac = new AbortController();
            const entry = { ac, pct: 0 };
            // (the button names the model and its size: pressing it is the yes)
            allowDownload(id);
            downloads.set(id, entry);
            void renderModels();
            void downloadModel(id, p => {
              entry.pct = p;
              const node = modelGroups.querySelector(`[data-model="${id}"] .ai-model-pct`);
              if (node) node.textContent = `${Math.round(p * 100)}%`;
            }, ac.signal).catch(e => {
              if (!isAbortError(e) && !closed) toast(`${t('app.error')}: ${e?.message || e}`, 'error', 5000);
            }).finally(() => {
              downloads.delete(id);
              void renderModels();
            });
          }, 'ai-cache-act');
          get.type = 'button';
          right = el('div', { class: 'ai-model-right' }, el('span', { class: 'muted sm' }, `${mb} ${t('ai.mb')}`), get);
        }

        list.append(el('div', { class: 'ai-model-row' + (hitBytes ? ' cached' : memBytes ? ' in-memory' : ''), 'data-model': id },
          el('span', { class: 'ai-model-title' }, info.title),
          right));
      }
      modelGroups.append(el('div', { class: 'ai-model-group' },
        el('div', { class: 'adj-section ai-group-head' }, t(grp.labelKey)),
        list));
    }

    cacheFoot.innerHTML = '';
    const accel = hasWebGpu() ? t('ai.accelGpuShort') : t('ai.accelCpuShort');
    const summary = totalBytes
      ? `${accel} · ${t('ai.cacheUsed', Math.max(1, Math.round(totalBytes / 1_048_576)))}`
      : accel;
    cacheFoot.append(el('span', { class: 'muted' }, summary));
    if (totalBytes) {
      const clearBtn = el('button', { class: 'btn sm', type: 'button' }, t('ai.cacheClear'));
      clearBtn.addEventListener('click', async () => {
        await purgeLocalModels();
        void renderModels();
      });
      cacheFoot.append(clearBtn);
    }
  };
  // (the list has its height once the cache is looked through)
  const ready = renderModels();

  const localPane = el('div', { class: 'ai-pane' },
    el('div', { class: 'prefs-sub' }, t('ai.localModels')),
    modelGroups,
    cacheFoot);

  // --- Cloud services: keys, balances, spending ---
  let period = aiSettings().usagePeriod ?? '30';
  const usage = el('div', { class: 'ai-usage sm' });
  const showUsage = () => {
    usage.innerHTML = '';
    for (const { id } of services) {
      const u = spentOver(id, period === 'all' ? null : +period);
      usage.append(el('div', {}, el('span', { class: 'muted' }, NAME[id] + ': '),
        u.requests ? `${freeOps(id) ? t('ai.usageList', moneyText(id, u.credits)) : moneyText(id, u.credits)}, ${tn('ai.requests', u.requests)}` : t('ai.usageNone')));
    }
  };
  showUsage();
  usageView = showUsage;

  const periodSelect = select([{ value: '7', label: t('ai.period.7') }, { value: '30', label: t('ai.period.30') }, { value: 'all', label: t('ai.period.all') }], period, v => {
    period = v as typeof period;
    aiSettings().usagePeriod = period;
    app.saveSettings();
    showUsage();
  });
  const cloudPane = el('div', { class: 'ai-pane' },
    el('div', { class: 'prefs-sub' }, t('ai.cloudServices')),
    el('div', { class: 'muted sm' }, t('ai.keysKept')),
    ...services.map(s => s.row), ...elsewhere.map(s => s.row),
    el('div', { class: 'ai-usage-head' },
      el('div', { class: 'adj-section' }, t('ai.usage')),
      periodSelect),
    usage);

  let balancesAsked = false;
  return {
    el: el('div', { class: 'ai-settings' }, localPane, cloudPane) as HTMLElement,
    /** the cloud services' part (shown, it asks for the balances) */
    cloud: cloudPane,
    /** the list of models drawn: the cloud services are in their place below it */
    ready,
    /** the field of a service's key (opened for a missing one) */
    keyField: (s: Service) => services.find(x => x.id === s)?.i,
    /** the key fields filled with the keys the settings have now */
    showKeys() { for (const s of services) s.i.value = keyOf(s.id) || ''; },
    /** asks the services for the balances of the keys given (once; Refresh and a changed key ask again) */
    loadBalances() {
      if (balancesAsked) return;
      balancesAsked = true;
      loadBalances();
    },
    refresh(balances = false) {
      period = aiSettings().usagePeriod ?? '30';
      periodSelect.value = period;
      showUsage();
      for (const s of [...services, ...elsewhere]) s.say();
      void renderModels();
      if (balances && balancesAsked) loadBalances();
    },
    close() {
      closed = true;
      usageView = null;
      for (const dl of downloads.values()) dl.ac.abort();
      downloads.clear();
    },
  };
}

/* ---------------- upscale ---------------- */
const MAX_SIDE = 16384, MAX_PX = 120e6;
export const isLocalUpscale = (e: UpscaleEngine) => e === 'local' || e === 'localPhoto';
export const upscaleModelId = (e: UpscaleEngine, scale: 2 | 4): ModelId =>
  e === 'localPhoto' ? (scale === 2 ? 'realplksr2' : 'realplksr4') : 'esrgan';
/** The engines as the windows list them. */
export const upscaleOptions = () => upscaleEngines().map(e => ({ value: e, label: isService(e) ? t('ai.externalApi', NAME[e]) : e === 'local' ? 'Real-ESRGAN' : 'RealPLKSR' }));
export const subjectOptions = () => subjectEngines().map(e => ({ value: e, label: isCloud(e) ? t('ai.externalApi', NAME[e]) : e === 'local' ? 'BiRefNet Lite' : 'IS-Net' }));
/** Next to a choice of engines in the browser: the services that are in the desktop app only (for `op`'s windows, those that do it); null when none is. */
export function desktopNote(op: 'upscale' | 'other'): HTMLElement | null {
  const names = desktopOnly().filter(s => op === 'upscale' || isCloud(s)).map(s => NAME[s]);
  return names.length ? el('div', { class: 'muted sm' }, names.map(n => t('ai.desktopOnly', n)).join(' ')) : null;
}
/** A w × h picture enlarged `scale` times would be too large for a canvas. */
export const upscaleTooBig = (w: number, h: number, scale: number) =>
  w * scale > MAX_SIDE || h * scale > MAX_SIDE || w * h * scale * scale > MAX_PX;

/** Whether anything is seen on a picture; one that is wholly transparent is not sent to a service, which would charge for it. */
const seenOn = (c: HTMLCanvasElement) => anyPixel(c, { x: 0, y: 0, w: c.width, h: c.height });
function mustBeSeen(s: Service, c: HTMLCanvasElement) { if (!seenOn(c)) throw new Error(t('ai.nothingSeen', NAME[s])); }

/**
 * A picture enlarged by the engine (the Upscale window, Enhance Quality, batch processing): what it is doing and its
 * progress said through `ui`; null when cancelled (a cloud request is not stopped: it is charged by then). Errors are
 * thrown. `label`: what the work of a local model is called while it runs; `span`: where its progress lies in that
 * of the whole work, when the picture is one piece of several; `asIs`: the result may be larger than asked (see
 * cloudUpscale).
 */
export async function upscaleCanvas(
  src: HTMLCanvasElement,
  scale: 2 | 4,
  engine: UpscaleEngine,
  ui: ReturnType<typeof busy>,
  cancelled: () => boolean,
  signal?: AbortSignal,
  o: { label?: string; span?: (p: number) => void; asIs?: boolean } = {},
): Promise<HTMLCanvasElement | null> {
  if (!isService(engine)) {
    const { esrganUpscale } = await import('../ai/esrgan');
    const model = engine === 'localPhoto' ? 'realplksr' : 'esrgan';
    const mb = modelSizeMb(upscaleModelId(engine, scale));
    return esrganUpscale(
      src, scale,
      (stage, p) => {
        if (stage === 'download') ui.set(t('ai.downloadingMb', mb), p);
        else if (o.span) o.span(p);
        else ui.set(o.label ?? t('ai.upscaling'), p);
      },
      cancelled, model, signal,
    );
  }
  mustBeSeen(engine, src);
  ui.set(t('ai.sending', NAME[engine]));
  if (isCloud(engine)) {
    ui.note(costText(engine, cloudPrice(CLOUD[engine], 'upscale', src.width, src.height, scale)));
    return cloudUpscale(CLOUD[engine], cloudCall(engine, signal), src, scale, o.asIs);
  }
  return unlessCancelled(signal, async () => {
    const blob = await canvasToBlob(src), model = topazModelFor(src).model;
    // (cancelled while the file was being made: nothing is sent)
    await pause(LAST_CHANCE);
    if (cancelled()) return null;
    // (the estimate the window asked for, kept)
    void within(topazEstimate(src.width, src.height, src.width * scale, src.height * scale, model)).then(c => ui.note(costText('topaz', c)), () => {});
    return topazUpscale(blob, src.width, src.height, src.width * scale, src.height * scale, model);
  });
}

/**
 * A cloud engine is sent what is seen (masks, opacity, hidden layers, styles as shown), and its result
 * replaces the picture: the document is flattened, after the result has come. A single plain layer covering
 * the canvas needs no flattening.
 */
function cloudFlattens(d: Doc): boolean {
  if (d.root.children.length !== 1) return true;
  const l = d.root.children[0];
  if (l.isGroup) return true;
  return l.kind === 'text' || !!l.mask || !l.visible || l.opacity !== 1 || l.fillOpacity !== 1 || l.blend !== 'normal' || hasEffects(l.effects)
    || l.x !== 0 || l.y !== 0 || l.canvas.width !== d.width || l.canvas.height !== d.height;
}

/** The result too large for a canvas: the document's for the cloud, every layer's for the local model. */
function sizeProblem(d: Doc, engine: UpscaleEngine, scale: number): string | null {
  const big = (w: number, h: number) => upscaleTooBig(w, h, scale);
  if (big(d.width, d.height)) return t('ai.tooBig');
  // the local model enlarges every surface the resize makes, layers, text as drawn and masks, kept beyond the
  // canvas by a crop too (the cloud flattens to the document first)
  if (isLocalUpscale(engine) && d.layers.some(l => (!l.isGroup && big(l.canvas.width, l.canvas.height)) || (l.mask && big(l.mask.w, l.mask.h)))) return t('ai.tooBig');
  return null;
}

/** Why an engine cannot enlarge a picture of this size as many times, or null (Topaz Labs and the local models take any). */
export const upscaleProblem = (engine: UpscaleEngine, w: number, h: number, scale: 2 | 4): string | null =>
  (isCloud(engine) ? cloudProblem(CLOUD[engine], 'upscale', w, h, { scale }) : null);

/** What the window of Upscale and the one of Enhance Quality differ in (the rest they share: see engineWindow). */
interface EngineWindow {
  title: string;
  d: Doc;
  /** the engine chosen as the window opens */
  engine: UpscaleEngine;
  /** with the choice of 2× or 4× (Upscale); without it the engine enlarges 2× (Enhance Quality) */
  scales: boolean;
  /** what the command does, said above the choices */
  lead?: string;
  okLabel?: string;
  /** the size of the picture the engine is given */
  size(engine: UpscaleEngine): { w: number; h: number };
  /** the picture as a cloud engine is sent it (Topaz picks its model by it) */
  sent(engine: UpscaleEngine): HTMLCanvasElement;
  /** optional list of pictures when processing several layers at once (defaults to one from size/sent) */
  items?(engine: UpscaleEngine): { w: number; h: number; sent: () => HTMLCanvasElement }[];
  /** the sizes before and after, under the choices */
  sizeLine?(scale: 2 | 4): string;
  /** what is said of a local engine: `mb`, its model's size, or null when it is downloaded already */
  localNote(engine: UpscaleEngine, mb: number | null): string;
  cloudNote(engine: Service): string;
  /** what keeps the engine from taking the picture, or null */
  problem(engine: UpscaleEngine, scale: 2 | 4): string | null;
  /** OK, with the model downloaded or agreed to and the price said: the choice is remembered and the work starts */
  run(engine: UpscaleEngine, scale: 2 | 4): void;
}

/**
 * The window an upscaling engine is chosen in: the local models and the cloud services, the model's download size
 * (or that it is there already), what keeps the engine from taking the picture, and for a cloud service its price
 * and what is left on the account, all said before anything starts.
 */
function engineWindow(w: EngineWindow) {
  const d = w.d;
  let engine = w.engine;
  let scale: 2 | 4 = 2;
  const note = el('div', { class: 'muted sm' });
  const size = el('div', { class: 'muted' });
  const model = el('div', { class: 'muted sm' });
  // what keeps the chosen engine from taking this picture, said before anything is sent (OK waits)
  const problem = el('div', { class: 'warn-text sm' });
  // what the cloud engine will charge, and what is left on the account; said, not enforced (the balance may be
  // a moment old)
  const cost = el('div', { class: 'muted sm' });
  const short = el('div', { class: 'warn-text sm' });
  const balanceOf = balancesOnce();
  let costSeq = 0;
  const getItems = (e: UpscaleEngine) => w.items?.(e) ?? [{ ...w.size(e), sent: () => w.sent(e) }];
  // the request(s) the price was said for: size, scale and Topaz's model (OK sends only those)
  const quote = (e: UpscaleEngine, picks: readonly ReturnType<typeof topazModelFor>[]) =>
    getItems(e).map((z, i) => `${z.w}x${z.h}|${scale}|${picks[i]?.model ?? ''}`).join(';');
  let quoted = '';
  const showCost = async (why: string | null) => {
    const my = ++costSeq;
    short.style.display = 'none';
    const s = engine;
    if (!isService(s) || why || (s === 'topaz' && !hasKey('topaz'))) { cost.style.display = 'none'; return; }
    cost.style.display = '';
    const list = getItems(s);
    let price: number | null;
    if (isCloud(s)) {
      price = list.reduce((a, z) => a + cloudPrice(CLOUD[s], 'upscale', z.w, z.h, scale), 0);
      quoted = quote(s, []);
    } else {
      cost.textContent = t('ai.costLoading');
      // (OK waits for the price: nothing paid is sent before it is said; the estimate gives up by itself)
      pricing = true; updateOk();
      const picks = topazPicks!;
      const asked = quote(s, picks);
      const ests = await Promise.all(list.map((z, i) => topazEstimate(z.w, z.h, z.w * scale, z.h * scale, picks[i].model).catch(() => null)));
      if (my !== costSeq) return;
      price = ests.every(p => p != null) ? ests.reduce<number>((a, b) => a + b!, 0) : null;
      quoted = asked;
      pricing = false; updateOk();
    }
    await sayCost(s, price, cost, short, balanceOf, () => my === costSeq);
  };
  let okBtn: HTMLButtonElement | null = null;
  let blocked = false, pricing = false;
  const updateOk = () => { if (okBtn) okBtn.disabled = blocked || pricing; };
  let topazPicks: ReturnType<typeof topazModelFor>[] | undefined;
  let noteSeq = 0;
  const refresh = () => {
    size.textContent = w.sizeLine?.(scale) ?? '';
    size.style.display = w.sizeLine ? '' : 'none';
    const myNote = ++noteSeq;
    if (!isService(engine)) {
      const mid = upscaleModelId(engine, scale), asked = engine;
      note.textContent = w.localNote(asked, modelSizeMb(mid));
      void isModelDownloaded(mid).then(hit => {
        if (myNote === noteSeq && hit) note.textContent = w.localNote(asked, null);
      });
    } else {
      note.textContent = w.cloudNote(engine);
    }
    const why = w.problem(engine, scale);
    // Topaz: the model it picks for this picture, and why
    // (from the same pixels as are sent: as displayed, for a document in another colour profile; not prepared for a
    // picture the service cannot take, which may be too large to read at once)
    const picking = engine === 'topaz' && !why;
    if (picking) {
      topazPicks ??= getItems(engine).map(it => topazModelFor(it.sent()));
      const sameWhy = topazPicks.length === 1 || topazPicks.every(p => p.why === topazPicks![0].why);
      model.textContent = sameWhy && topazPicks.length ? t('ai.topazModel.' + topazPicks[0].why) : '';
    } else model.textContent = '';
    model.style.display = model.textContent ? '' : 'none';
    problem.textContent = why ?? '';
    problem.style.display = why ? '' : 'none';
    blocked = !!why; pricing = false; updateOk();
    void showCost(why);
  };
  const body = el('div', { class: 'form' },
    w.lead ? el('p', { class: 'dlg-text' }, w.lead) : null,
    el('div', { class: 'form-row' }, el('label', {}, t('ai.engine')),
      select<UpscaleEngine>(upscaleOptions(), engine, v => { engine = v; refresh(); })),
    desktopNote('upscale'),
    w.scales ? el('div', { class: 'form-row' }, el('label', {}, t('ai.scale')),
      select([{ value: '2', label: '2x' }, { value: '4', label: '4x' }], '2', v => { scale = +v as 2 | 4; refresh(); })) : null,
    size, model, problem, cost, short, note);
  refresh();
  const dlg = openDialog({
    title: w.title, body, width: 400, okLabel: w.okLabel,
    onOk: async () => {
      // no key yet: the settings, and this window shows the price once one is given (before OK can send)
      if (isService(engine) && !hasKey(engine)) {
        toast(t('ai.needKey', NAME[engine]), 'error', 4000);
        keySettings(engine, refresh);
        return false;
      }
      // (Enter reaches here even while OK is off)
      if (pricing) return false;
      // (checked before the picture is prepared for Topaz: one it cannot take may be too large to read at once)
      const why = w.problem(engine, scale);
      if (why) { toast(why, 'error', 6000); return false; }
      // the picture changed since the price was said (a paste still being decoded, a step undone): the model
      // and the price are said anew first
      if (engine === 'topaz') {
        const picks = getItems(engine).map(it => topazModelFor(it.sent()));
        if (quoted !== quote(engine, picks)) { topazPicks = picks; refresh(); return false; }
      } else if (isCloud(engine) && quoted !== quote(engine, [])) { refresh(); return false; }
      // a local model not downloaded yet: its size is said and agreed to first (declined, this window stays; the
      // choice changed meanwhile, behind the question, it is asked anew)
      const asked = engine, askedScale = scale;
      if (isLocalUpscale(engine) && !(await confirmModelDownload(upscaleModelId(engine, scale)))) return false;
      if (engine !== asked || scale !== askedScale) return false;
      // the document of this window (another may have been opened from outside meanwhile)
      if (!app.docs.includes(d)) return;
      w.run(engine, scale);
    },
  });
  okBtn = dlg.root.querySelector('.dlg-foot .btn.primary');
  refresh();
}

export function upscaleDialog() {
  const d = app.doc;
  if (!d) return;
  const anything = madeOnce(d, () => seenOn(d.composite()));
  engineWindow({
    title: t('cmd.upscale'), d, engine: defaultUpscaleEngine(), scales: true,
    size: () => ({ w: d.width, h: d.height }),
    sent: () => (d.colorProfile ? d.displayComposite() : d.composite()),
    sizeLine: scale => `${d.width} × ${d.height} → ${d.width * scale} × ${d.height * scale} ${t('dlg.px')}`,
    localNote: (engine, mb) => {
      const cpuHint = engine === 'localPhoto' && !hasWebGpu() ? ' ' + t('ai.realplksrCpuNote') : '';
      return `${t('ai.upscaleDesc.' + engine)} ${mb == null ? t('ai.localNoteCached') : t('ai.localNote', mb)}${cpuHint}`;
    },
    cloudNote: engine => (cloudFlattens(d) ? t('ai.cloudFlatten') + ' ' : '') + t('ai.cloudNote', NAME[engine]),
    problem: (engine, scale) => upscaleProblem(engine, d.width, d.height, scale) ?? sizeProblem(d, engine, scale)
      ?? (isService(engine) && !anything() ? t('ai.nothingSeen', NAME[engine]) : null),
    run: (engine, scale) => {
      aiSettings().upscaleEngine = engine;
      app.saveSettings();
      void runUpscale(d, engine, scale);
    },
  });
}

async function runUpscale(d: Doc, engine: UpscaleEngine, scale: 2 | 4) {
  if (app.doc === d) app.tool.cancel();
  let stop = false;
  const ac = new AbortController();
  const ui = busy(t('ai.preparing'), () => { stop = true; ac.abort(); });
  try {
    const why = upscaleProblem(engine, d.width, d.height, scale) ?? sizeProblem(d, engine, scale);
    if (why) { toast(why, 'error', 6000); return; }
    // cloud engines: one call with the picture as seen (the size the window checked and named the Topaz model
    // for, nothing a mask hides); the document is flattened only once the result has come
    if (!isLocalUpscale(engine)) {
      // the services take sRGB: a document in another profile is sent as it looks, and the result is put back
      // into its profile
      const src = cloneCanvas(d.colorProfile ? d.displayComposite() : d.composite());
      // (the current History step: a change made meanwhile adds one; the version counter also moves when the
      // picture is only redrawn)
      const step0 = d.history.entries[d.history.index];
      const c = await guarded(true, () => upscaleCanvas(src, scale, engine, ui, () => stop, ac.signal));
      if (!c || stop) { ui.close(); if (stop) toast(t('ai.cancelled')); return; }
      // (closed, or changed meanwhile: a file placed while the request ran is not replaced by a result
      // made without it)
      if (!app.docs.includes(d)) return;
      if (d.history.entries[d.history.index] !== step0) { toast(t('ai.changedMeanwhile'), 'error', 0); return; }
      placeResult(d, engine, () => {
        if (d.colorProfile) {
          const g = ctx2d(c), data = g.getImageData(0, 0, c.width, c.height);
          convertPixels(data.data, null, d.colorProfile);
          g.putImageData(data, 0, 0);
        }
        // one History step: undone, the layers come back as they were (not a flattened copy on white)
        if (cloudFlattens(d)) flatten(d, t('layers.background'));
        resizeDocument(d, d.width * scale, d.height * scale, 'bicubic');
        const l = d.layers.find(x => !x.isGroup)!;
        l.content.replace(c, 0, 0); l.touch();
        app.commit('cmd.upscale', d);
        // the zoom stays (a picture at 100 % is still at 100 %, now larger)
        app.viewport.keepView(scale, scale, d);
      });
      // (no «Done»: the charge is said as it is made, with what is left)
      return;
    }
    const step0 = d.history.entries[d.history.index];
    const modelName = t(LOCAL_MODELS[upscaleModelId(engine, scale)].nameKey);
    const rasters = d.layers.filter(l => !l.isGroup && l.kind !== 'text' && l.canvas.width > 0);
    const results: { l: Layer; c: HTMLCanvasElement; x: number; y: number }[] = [];
    for (let i = 0; i < rasters.length; i++) {
      const l = rasters[i];
      ui.note(rasters.length > 1 ? `${modelName} · ${t('ai.layerOf', i + 1, rasters.length)}` : modelName);
      const c = await guarded(false, () => upscaleCanvas(l.canvas, scale, engine, ui, () => stop, ac.signal));
      if (!c || stop) { ui.close(); if (stop) toast(t('ai.cancelled')); return; }
      results.push({ l, c, x: l.x, y: l.y });
    }
    // (Cancel pressed after the last tile: a click waiting in the queue is taken first)
    await new Promise(r => setTimeout(r, 0));
    if (stop) { toast(t('ai.cancelled')); return; }
    if (!app.docs.includes(d)) return;
    if (d.history.entries[d.history.index] !== step0) { toast(t('ai.changedMeanwhile'), 'error', 6000); return; }
    if (placeResult(d, engine, () => {
      // text, masks and the selection are scaled exactly; raster layers get the AI result
      resizeDocument(d, d.width * scale, d.height * scale, 'bicubic');
      for (const r of results) { r.l.content.replace(r.c, Math.round(r.x * scale), Math.round(r.y * scale)); r.l.touch(); }
      app.commit('cmd.upscale', d);
      app.viewport.keepView(scale, scale, d);
    })) toast(t('ai.done'));
  } finally { ui.close(); }
}

/* ---------------- enhance quality ---------------- */
/**
 * How many times the engine enlarges the picture for Enhance Quality: 2×, or 4× for Real-ESRGAN, which gives nothing else:
 * its result is reduced to the picture's size in one step, not halved first (so is a cloud service's, whatever its size).
 */
const enhanceScale = (e: UpscaleEngine): 2 | 4 => (e === 'local' ? 4 : 2);

/**
 * The side of the pieces a picture is enhanced in by a local model: a whole number of the model's tiles, so that no
 * tile is run for a sliver, and a piece enlarged stays 4096 px a side or less. A cloud service gets the picture
 * whole, as one request (and one charge).
 */
const enhancePiece = (e: UpscaleEngine) => (e === 'local' ? 1024 : e === 'localPhoto' ? 1920 : 0);

/**
 * Why an engine cannot enhance a w × h picture, or null. The local models take any size (in pieces); a cloud
 * service is sent the picture whole and returns it twice as large, within the limits Upscale has.
 */
export function enhanceProblem(engine: UpscaleEngine, w: number, h: number): string | null {
  if (isLocalUpscale(engine)) return null;
  return upscaleProblem(engine, w, h, 2) ?? (upscaleTooBig(w, h, 2) ? t('ai.enhanceTooBig') : null);
}

/** A picture in the document's colour profile as a cloud service is sent it: in sRGB (a copy; the same one without a profile). */
function toSrgb(c: HTMLCanvasElement, profile: RgbProfile | null): HTMLCanvasElement {
  if (!profile) return c;
  const out = cloneCanvas(c), g = ctx2d(out), data = g.getImageData(0, 0, out.width, out.height);
  convertPixels(data.data, profile, null);
  g.putImageData(data, 0, 0);
  return out;
}

/**
 * A picture enhanced by the engine (Enhance Quality, batch processing): enlarged and scaled back, on a new canvas
 * of its size, its transparency as it was; `sel` limits the change (see ai/enhance.ts), and a cloud service is sent
 * nothing outside it (a local model sees the picture around it too). What it is doing and its
 * progress are said through `ui`; null when cancelled (a cloud request is not stopped: it is charged by then). Errors
 * are thrown; what fails here once a service has answered is said to have been paid. `profile`: the colour profile of the
 * picture, when it is not sRGB (a cloud service is sent sRGB).
 */
export function enhanceWith(
  src: HTMLCanvasElement,
  engine: UpscaleEngine,
  ui: ReturnType<typeof busy>,
  cancelled: () => boolean,
  signal?: AbortSignal,
  o: { sel?: Uint8Array | null; profile?: RgbProfile | null } = {},
): Promise<HTMLCanvasElement | null> {
  const local = isLocalUpscale(engine), label = t('ai.enhancing'), profile = o.profile ?? null, scale = enhanceScale(engine);
  let paid = false;
  return enhanceCanvas(src, async (c, progress) => {
    if (local) return upscaleCanvas(c, scale, engine, ui, cancelled, signal, { span: progress });
    const up = await upscaleCanvas(toSrgb(c, profile), scale, engine, ui, cancelled, signal, { asIs: true });
    paid = !!up;
    if (up && profile) {
      const g = ctx2d(up), data = g.getImageData(0, 0, up.width, up.height);
      convertPixels(data.data, null, profile);
      g.putImageData(data, 0, 0);
    }
    return up;
  }, { sel: o.sel, selectedOnly: !local, piece: enhancePiece(engine), cancelled, onProgress: local ? p => ui.set(label, p) : undefined }).catch(e => {
    if (!paid) throw e;
    console.error(e);
    throw new CloudError(NAME[engine as Service], 'paidFailed');
  });
}

/** The part of a layer Enhance Quality works on: its place in the layer's own pixels, a copy of it, the selection over it. */
interface EnhanceSource { x: number; y: number; crop: HTMLCanvasElement; sel: Uint8Array | null }
interface LayerSource { layer: Layer; src: EnhanceSource }

/**
 * What of the layer can be enhanced: the box around its pixels that are not fully transparent, wherever they lie (on
 * the canvas or beyond it); with a selection, around those of them inside it, with a margin of the layer around for
 * the upscaler to look at. Null when there is nothing. A cloud service is shown nothing of that margin (it is
 * filled in, see ai/enhance.ts): it is made narrower, down to none, where it would take a selection the service can
 * take past the service's size limits.
 */
function enhanceSource(d: Doc, l: Layer, engine: UpscaleEngine): EnhanceSource | null {
  const s = l.content, W = s.w, H = s.h;
  const img = readPixels(s.canvas, 0, 0, W, H);
  let sel: Uint8Array | null = null;
  if (d.selection) {
    const c = createCanvas(W, H), g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(d.selection.mask, -s.x, -s.y);
    const a = g.getImageData(0, 0, W, H).data;
    sel = new Uint8Array(W * H);
    for (let i = 0; i < sel.length; i++) sel[i] = a[i * 4 + 3];
  }
  const b = contentBounds(img.data, W, H, sel);
  if (!b) return null;
  const box = (m: number) => {
    const x = Math.max(0, b.x - m), y = Math.max(0, b.y - m);
    return { x, y, w: Math.min(W, b.x + b.w + m) - x, h: Math.min(H, b.y + b.h + m) - y };
  };
  let m = sel ? PIECE_MARGIN : 0;
  // (the widest margin that fits; when none does, the selection itself does not fit, and the margin stays)
  const fits = (k: number) => !enhanceProblem(engine, box(k).w, box(k).h);
  if (m && !isLocalUpscale(engine) && !fits(m)) for (let k = m - 1; k >= 0; k--) if (fits(k)) { m = k; break; }
  const { x, y, w, h } = box(m);
  const crop = createCanvas(w, h);
  ctx2d(crop).drawImage(s.canvas, -x, -y);
  let part: Uint8Array | null = null;
  if (sel) {
    part = new Uint8Array(w * h);
    for (let row = 0; row < h; row++) part.set(sel.subarray((y + row) * W + x, (y + row) * W + x + w), row * w);
    // (what is selected of the layer may be too faint to be enhanced)
    if (!canEnhance(crop, part)) return null;
  }
  return { x, y, crop, sel: part };
}

/**
 * Enhance Quality: the active layer's pixels (or every selected raster layer's pixels) enlarged 2× by the chosen engine
 * and scaled back, in place. The picture's size, each layer's place and size, transparency and mask stay as they are;
 * a selection limits the change. `rest`: the layers a run left undone, offered again.
 */
export function enhanceQualityDialog(rest?: Rest) {
  const d = rest?.d ?? app.doc;
  if (!d) return;
  let targets: Layer[];
  if (rest) targets = rest.layers;
  else if (!app.layersPanel.several()) {
    // the layer's own pixels, as a filter takes them: a group says why not, a type layer asks to be rasterized first
    const target = app.paintTarget();
    if (!target || target.isMask) return;
    targets = [target.layer];
  } else {
    targets = rasterTargets();
    if (!targets.length) return;
  }
  const share = sharing(d, targets, rest ? targets.length === 1 : !app.layersPanel.several(), true), nothing = () => t(d.selection ? 'app.emptyArea' : 'ai.enhanceNothing');
  // (looked at anew when the picture or the selection has changed behind the window)
  // (and for each engine: a cloud service may be given a narrower margin, see enhanceSource)
  let memo: { step: unknown; selection: unknown; engine: UpscaleEngine; list: LayerSource[] } | null = null;
  const sources = (engine: UpscaleEngine): LayerSource[] => {
    const step = d.history.entries[d.history.index];
    if (!memo || memo.step !== step || memo.selection !== d.selection || memo.engine !== engine) {
      const list: LayerSource[] = [];
      for (const l of share.given(!isLocalUpscale(engine))) {
        if (!d.find(l.id) || l.isGroup || l.kind === 'text') continue;
        const src = enhanceSource(d, l, engine);
        if (src) list.push({ layer: l, src });
      }
      memo = { step, selection: d.selection, engine, list };
    }
    return memo.list;
  };
  // (a cloud service may be left with nothing where a local model is not)
  if (!sources(defaultEnhanceEngine()).length && !sources('local').length) { toast(nothing(), 'error'); return; }
  const sentOf = (s: EnhanceSource) => toSrgb(modelInput(s.sel ? selectedPart(s.crop, s.sel) : s.crop), d.colorProfile);
  engineWindow({
    title: t('cmd.enhanceQuality'), d, engine: defaultEnhanceEngine(), scales: false,
    lead: (rest?.message ?? t('ai.enhanceLead')) + (d.selection ? ' ' + t('ai.enhanceSelection') : ''),
    okLabel: rest && t('ai.repeat'),
    size: engine => { const s = sources(engine)[0]?.src; return { w: s?.crop.width ?? 0, h: s?.crop.height ?? 0 }; },
    // (the same pixels as the service gets: only what is selected, opaque, in sRGB)
    sent: engine => { const s = sources(engine)[0]?.src; return s ? sentOf(s) : createCanvas(1, 1); },
    items: engine => sources(engine).map(({ src }) => ({ w: src.crop.width, h: src.crop.height, sent: () => sentOf(src) })),
    localNote: (engine, mb) => {
      const cpuHint = engine === 'localPhoto' && !hasWebGpu() ? ' ' + t('ai.realplksrCpuNote') : '';
      return `${t('ai.enhanceDesc.' + engine)} ${mb == null ? t('ai.subjectLocalCached') : t('ai.subjectLocalNote', mb)}${cpuHint}`;
    },
    cloudNote: engine => { const list = sources(engine); return list.length ? share.note(engine, list.map(x => x.layer)) : ''; },
    problem: engine => {
      const list = sources(engine);
      if (!list.length) return (!isLocalUpscale(engine) && share.problem(engine)) || nothing();
      for (const { src } of list) {
        const why = enhanceProblem(engine, src.crop.width, src.crop.height);
        if (why) return why;
      }
      return null;
    },
    run: engine => {
      aiSettings().enhanceEngine = engine;
      app.saveSettings();
      void runEnhanceQuality(d, sources(engine), engine, !!rest);
    },
  });
}

async function runEnhanceQuality(d: Doc, items: LayerSource[], engine: UpscaleEngine, repeated: boolean) {
  if (!app.docs.includes(d)) return;
  if (app.doc === d) app.tool.cancel();
  let stop = false;
  const ac = new AbortController();
  const ui = busy(t('ai.preparing'), () => { stop = true; ac.abort(); });
  try {
    const local = isLocalUpscale(engine);
    const modelTitle = local ? LOCAL_MODELS[upscaleModelId(engine, 2)].title : '';
    const now = layersNow(d);
    const run = await eachLayer(items, ({ src }, i) => {
      if (local) ui.note(items.length > 1 ? `${modelTitle} · ${t('ai.layerOf', i + 1, items.length)}` : modelTitle);
      else if (items.length > 1) ui.note(t('ai.layerOf', i + 1, items.length));
      return enhanceWith(src.crop, engine, ui, () => stop, ac.signal, { sel: src.sel, profile: d.colorProfile });
    }, () => stop);
    if (!run) { if (stop) toast(t('ai.cancelled')); return; }
    if (!app.docs.includes(d)) return;
    dropStale(run, x => now.same(x.layer), x => !d.find(x.layer.id));
    const left = run.left.map(x => x.layer);
    if (!run.done.length && (!repeated || !left.length)) { sayErrors(run.errors, !local); return; }
    if (!placeResult(d, engine, () => {
      // into each layer's own pixels, where they were taken from: nothing else changes
      for (const { item: { layer: l, src }, res } of run.done) {
        const g = l.content.ctx;
        // (marked first: should the drawing fail, they are put back)
        l.content.markDirty({ x: src.x, y: src.y, w: res.width, h: res.height });
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
        g.clearRect(src.x, src.y, res.width, res.height);
        g.drawImage(res, src.x, src.y);
        g.restore();
        l.touch();
      }
      selectLeft(d, left);
      if (run.done.length) app.commit('cmd.enhanceQuality', d);
    }, run.errors)) return;
    if (left.length) {
      ui.close();
      offerRest(d, partlyDone('ai.partDone', run.done.length, left.map(l => l.name), run.errors), !local, message => enhanceQualityDialog({ d, layers: left, message }));
      return;
    }
    // (no «Done» after a cloud service: the charge is said as it is made, with what is left)
    if (local) toast(t('ai.done'));
  } finally { ui.close(); }
}

/* ---------------- background removal / subject ---------------- */
/**
 * Alpha of the subject (a canvas of the picture's size whose alpha is the mask): a local model or a cloud service. Null
 * when cancelled; errors are thrown (batch processing lists them with their files). The picture's own transparency is not
 * in it: over the picture (a layer's mask, a file's background removed) it would count twice.
 */
export async function subjectMatte(
  src: HTMLCanvasElement,
  engine: SubjectEngine,
  busyLabel: string,
  ui: ReturnType<typeof busy>,
  signal?: AbortSignal,
  note?: string,
): Promise<HTMLCanvasElement | null> {
  if (!isCloud(engine)) {
    const model: MattingModel = engine === 'local' ? 'birefnet' : 'isnet';
    const mb = modelSizeMb(model);
    ui.note(note ?? t(LOCAL_MODELS[model].nameKey));
    const { localSubjectAlpha } = await import('../ai/matting');
    return localSubjectAlpha(
      src, model,
      (stage, p) => ui.set(stage === 'download' ? t('ai.downloadingMb', mb) : busyLabel, p),
      signal,
    );
  }
  mustBeSeen(engine, src);
  ui.set(t('ai.sending', NAME[engine]));
  return cloudRemoveBg(CLOUD[engine], cloudCall(engine, signal), src);
}

/** What the window of Remove Background and the one of Select Subject differ in. */
interface SubjectWindow {
  title: string;
  /** what is to be said first */
  lead?: string;
  okLabel?: string;
  /** how many pictures the engine is given: that many requests to a cloud service */
  count(engine: SubjectEngine): number;
  /** what the cloud service is sent, or why there is nothing to send it */
  cloudNote(engine: CloudId): string;
  nothing(engine: CloudId): string;
  /** a layer the engine is given has a mask, which will be replaced */
  hasMask?(engine: SubjectEngine): boolean;
  run(engine: SubjectEngine): void;
}

/**
 * Window for Remove Background and Select Subject: lets you pick a local model (BiRefNet / IS-Net) or
 * a cloud service, showing the one-time download size (or cached status) or the cloud cost and balance
 * before anything starts. Remembers the last choice.
 */
function subjectDialog(w: SubjectWindow) {
  let engine: SubjectEngine = defaultSubjectEngine();
  const note = el('div', { class: 'muted sm' });
  const cost = el('div', { class: 'muted sm' });
  const short = el('div', { class: 'warn-text sm' });
  const maskWarn = el('div', { class: 'warn-text sm' });
  const balanceOf = balancesOnce();
  let seq = 0;
  // how many pictures the window has named (and priced)
  let count = 0;
  const refresh = () => {
    const my = ++seq;
    count = w.count(engine);
    short.style.display = 'none';
    maskWarn.textContent = w.hasMask?.(engine) ? t('ai.replaceMaskShort') : '';
    maskWarn.style.display = maskWarn.textContent ? '' : 'none';
    if (isCloud(engine)) {
      note.textContent = count ? w.cloudNote(engine) : '';
      cost.style.display = count ? '' : 'none';
      if (!count) { short.textContent = w.nothing(engine); short.style.display = ''; return; }
      void sayCost(engine, matteCost(engine, count), cost, short, balanceOf, () => my === seq);
      return;
    }
    cost.style.display = 'none';
    const mid: ModelId = engine === 'local' ? 'birefnet' : 'isnet';
    const desc = t('ai.subjectDesc.' + engine);
    const cpuHint = engine === 'local' && !hasWebGpu() ? ' ' + t('ai.birefnetCpuNote') : '';
    note.textContent = `${desc} ${t('ai.subjectLocalNote', modelSizeMb(mid))}${cpuHint}`;
    void isModelDownloaded(mid).then(hit => {
      if (my === seq && hit) note.textContent = `${desc} ${t('ai.subjectLocalCached')}${cpuHint}`;
    });
  };
  const body = el('div', { class: 'form' },
    w.lead ? el('p', { class: 'dlg-text' }, w.lead) : null,
    el('div', { class: 'form-row' }, el('label', {}, t('ai.engine')),
      select<SubjectEngine>(subjectOptions(), engine, v => { engine = v; refresh(); })),
    desktopNote('other'),
    cost, short, note, maskWarn);
  refresh();
  openDialog({
    title: w.title, body, width: 400, okLabel: w.okLabel,
    onOk: async () => {
      // (the picture changed since: what is sent and the price are said anew first)
      if (isCloud(engine)) {
        if (count !== w.count(engine)) { refresh(); return false; }
        if (!count) { toast(w.nothing(engine), 'error', 6000); return false; }
        if (!hasKey(engine)) {
          toast(t('ai.needKey', NAME[engine]), 'error', 4000);
          keySettings(engine, refresh);
          return false;
        }
      }
      // a local model not downloaded yet: its size is said and agreed to first (declined, this window stays; the
      // choice changed meanwhile, behind the question, it is asked anew)
      const asked = engine;
      if (!isCloud(engine) && !(await confirmModelDownload(engine === 'local' ? 'birefnet' : 'isnet'))) return false;
      if (engine !== asked) return false;
      aiSettings().subjectEngine = engine;
      app.saveSettings();
      w.run(engine);
    },
  });
}

/** Bounding box of non-transparent pixels on a canvas (read through CPU scratch to keep GPU canvases fast). */
function canvasContentBox(c: HTMLCanvasElement): Rect | null {
  if (!c.width || !c.height) return null;
  const img = readPixels(c, 0, 0, c.width, c.height);
  return contentBounds(img.data, img.width, img.height);
}

/**
 * What `make` makes of the document, made once for a window's price and for the work: anew only when the picture or the
 * selection has changed behind the window.
 */
function madeOnce<T>(d: Doc, make: () => T): () => T {
  let made: { step: unknown; selection: unknown; it: T } | null = null;
  return () => {
    const step = d.history.entries[d.history.index];
    if (!made || made.step !== step || made.selection !== d.selection) made = { step, selection: d.selection, it: make() };
    return made.it;
  };
}

/** A layer Remove Background works on, and the box around its pixels. */
interface BgItem { l: Layer; b: Rect }

/**
 * Remove Background: each selected raster layer gets a mask that hides its background (non-destructive). `rest`: the
 * layers a run left undone, offered again.
 */
export function removeBackground(rest?: Rest) {
  const d = rest?.d ?? app.doc;
  if (!d) return;
  let targets: Layer[];
  if (rest) targets = rest.layers;
  else if (!app.layersPanel.several()) {
    const l = d.active;
    if (!l) return;
    if (l.isGroup || l.kind === 'text') { toast(t('ai.needRaster'), 'error'); return; }
    targets = [l];
  } else {
    targets = rasterTargets();
    if (!targets.length) { toast(t('ai.needRaster'), 'error'); return; }
  }
  const all = madeOnce(d, () => {
    const list: BgItem[] = [];
    for (const l of targets) {
      const b = d.find(l.id) && !l.isGroup && l.kind !== 'text' ? canvasContentBox(l.canvas) : null;
      if (b) list.push({ l, b });
    }
    return list;
  });
  const share = sharing(d, targets, rest ? targets.length === 1 : !app.layersPanel.several(), false);
  const items = (engine: SubjectEngine) => { const given = share.given(isCloud(engine)); return all().filter(x => given.includes(x.l)); };
  if (!all().length) { toast(t('app.emptyArea'), 'error'); return; }
  subjectDialog({
    title: t('cmd.removeBg'), lead: rest?.message, okLabel: rest && t('ai.repeat'),
    count: engine => items(engine).length,
    cloudNote: engine => share.note(engine, items(engine).map(x => x.l)),
    nothing: engine => share.problem(engine) ?? t('app.emptyArea'),
    hasMask: engine => items(engine).some(x => !!x.l.mask),
    run: engine => { void runRemoveBackground(d, items(engine), engine, !!rest); },
  });
}

/** What a service charges for the subjects of so many pictures. */
const matteCost = (s: CloudId, pictures: number) => cloudPrice(CLOUD[s], 'removeBg', 1, 1) * pictures;

/** The matte of each picture in turn (see eachLayer), with the model or the price and the layer's number said meanwhile. */
function eachMatte<T>(items: T[], picture: (item: T) => HTMLCanvasElement, engine: SubjectEngine, label: string, ui: ReturnType<typeof busy>, signal: AbortSignal) {
  const lead = isCloud(engine) ? costText(engine, matteCost(engine, items.length)) : t(LOCAL_MODELS[engine === 'local' ? 'birefnet' : 'isnet'].nameKey);
  return eachLayer(items, (item, i) => {
    const note = items.length > 1 ? `${lead} · ${t('ai.layerOf', i + 1, items.length)}` : lead;
    ui.note(note);
    return subjectMatte(picture(item), engine, label, ui, signal, note);
  }, () => signal.aborted);
}

async function runRemoveBackground(d: Doc, items: BgItem[], engine: SubjectEngine, repeated: boolean) {
  if (!app.docs.includes(d)) return;
  if (app.doc === d) app.tool.cancel();
  if (!items.length) { toast(t('app.emptyArea'), 'error'); return; }
  const now = layersNow(d);
  const ac = new AbortController();
  const ui = busy(t('ai.removingBg'), () => ac.abort());
  try {
    const run = await eachMatte(items, ({ l, b }) => {
      const crop = createCanvas(b.w, b.h);
      ctx2d(crop).drawImage(l.canvas, -b.x, -b.y);
      return toSrgb(crop, d.colorProfile);
    }, engine, t('ai.removingBg'), ui, ac.signal);
    if (!run) { if (ac.signal.aborted) toast(t('ai.cancelled')); return; }
    if (!app.docs.includes(d)) return;
    dropStale(run, x => now.same(x.l), x => !d.find(x.l.id));
    const left = run.left.map(x => x.l);
    if (!run.done.length && (!repeated || !left.length)) { sayErrors(run.errors, isCloud(engine)); return; }
    if (!placeResult(d, engine, () => {
      for (const { item: { l, b }, res } of run.done) {
        l.mask = null;
        const m = l.addMask(d.width, d.height, 0);
        m.ctx.clearRect(0, 0, m.w, m.h);
        m.ctx.drawImage(res, l.x + b.x - m.x, l.y + b.y - m.y);
        m.markDirty();
        l.touch();
      }
      selectLeft(d, left);
      if (run.done.length) app.commit('cmd.removeBg', d);
    }, run.errors)) return;
    if (left.length) {
      ui.close();
      offerRest(d, partlyDone('ai.partDone', run.done.length, left.map(l => l.name), run.errors), isCloud(engine), message => removeBackground({ d, layers: left, message }));
      return;
    }
    if (!isCloud(engine)) toast(t('ai.done'));
  } finally { ui.close(); }
}

/**
 * The layer a clipped one rests on: the nearest one below it that is not clipped, or the lowest one, whatever it says of
 * itself (with no layer below, it has nothing to be clipped to, and the others are drawn within it). Null when it is
 * not clipped, or is that lowest one.
 */
function clipBaseOf(l: Layer): Layer | null {
  if (!l.clipped || !l.parent) return null;
  const ch = l.parent.children;
  let i = ch.indexOf(l) - 1;
  while (i > 0 && ch[i].clipped) i--;
  return ch[i] ?? null;
}

/** Group selected targets into independent subject units (keeping layers clipped to a selected base with that base). */
function subjectUnits(targets: Layer[]): Layer[][] {
  const picked = new Set(targets);
  const units: Layer[][] = [];
  const byBase = new Map<Layer, Layer[]>();
  for (const l of targets) {
    const base = clipBaseOf(l);
    if (base && picked.has(base)) {
      byBase.get(base)!.push(l);
      continue;
    }
    const unit = [l];
    units.push(unit);
    if (!base) byBase.set(l, unit);
  }
  return units;
}

/** An area with `m` pixels more on each side. */
const grown = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });

/**
 * Where a layer can show anything, in document pixels: its pixels and as far around them as its effects reach; for a
 * group, what it holds. Null: nowhere.
 */
function layerReach(l: Layer): Rect | null {
  const r = l.isGroup
    ? l.children.reduce<Rect | null>((a, c) => (c.visible ? rectUnion(a, layerReach(c)) : a), null)
    : { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height };
  return r && (hasEffects(l.effects) ? grown(r, Math.ceil(effectsReach(l.effects))) : r);
}

/**
 * A subject unit (see subjectUnits) as it shows by itself within the area `r` of the document: its layers with their
 * masks, styles, opacity and blend modes, within the base they are clipped to when that is left out, and with the masks
 * and opacity of the groups they are in. Null when it is hidden, by itself or by one of these.
 */
function renderUnit(d: Doc, unit: Layer[], r: Rect): HTMLCanvasElement | null {
  return withinParents(d, unit[0], renderArea(r, g => renderChildren(unit, g, d.width, d.height)), r);
}

/**
 * The picture `c` of a layer's area `r` within the bases it and the groups it is in are clipped to, and with the masks and
 * opacity of these groups. Null when one of them, or the layer itself, is hidden.
 */
function withinParents(d: Doc, layer: Layer, c: HTMLCanvasElement, r: Rect): HTMLCanvasElement | null {
  const W = d.width, H = d.height;
  for (let l = layer; l !== d.root; l = l.parent!) {
    const base = clipBaseOf(l), group = l !== layer;
    if (!l.visible || (base && (!base.visible || base.opacity <= 0))) return null;
    if (!base && !(group && (l.opacity < 1 || l.mask?.enabled))) continue;
    const inner = c;
    c = renderArea(r, g => {
      if (group) g.globalAlpha = l.opacity;
      g.drawImage(inner, r.x, r.y);
      g.globalAlpha = 1;
      if (group) applyMask(g, l, W, H);
      if (!base) return;
      // (as transparent as the base makes what is clipped to it: with its opacity, and its fill's, which a group has not)
      g.globalAlpha = base.opacity * (base.isGroup ? 1 : base.fillOpacity);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(renderArea(r, s => drawNode(base, s, W, H, true, true)), r.x, r.y);
    });
  }
  return c;
}

/** A subject unit as it shows within `within` of the canvas (see renderUnit), and where; null when hidden or elsewhere. */
function shownUnit(d: Doc, unit: Layer[], within: Rect): { pic: HTMLCanvasElement; area: Rect } | null {
  // (the layers clipped to a base show nothing beyond it)
  const reach = layerReach(unit[0]), area = reach && rectIntersect(reach, within), pic = area && renderUnit(d, unit, area);
  return pic && area && { pic, area };
}

/** An area in bands from top to bottom: what is looked for in a large layer is mostly found in the first of them. */
function* bandsOf(r: Rect): Generator<Rect> {
  for (let y = r.y; y < r.y + r.h; y += 256) yield { x: r.x, y, w: r.w, h: Math.min(256, r.y + r.h - y) };
}
/** Whether a canvas has any pixel that is not fully transparent in the area. */
function anyPixel(c: HTMLCanvasElement, r: Rect): boolean {
  for (const b of bandsOf(r)) if (contentBounds(readPixels(c, b.x, b.y, b.w, b.h).data, b.w, b.h)) return true;
  return false;
}

/**
 * Whether anything of a layer is seen on the canvas, its effects too: by the eyes, opacities and masks, its own, of the
 * groups it is in and of the bases these are clipped to (what lies under other layers counts as seen, see `covered`).
 */
function seen(d: Doc, l: Layer, within: Rect = { x: 0, y: 0, w: d.width, h: d.height }): boolean {
  const u = shownUnit(d, [l], within);
  return !!u && anyPixel(u.pic, { x: 0, y: 0, w: u.pic.width, h: u.pic.height });
}

/**
 * Whether a layer that is seen lies over the area `r` of the canvas, where the layers `unit`, sent as one picture, have
 * something: what it covers of them is sent all the same. (By the boxes around the pixels, kept for each layer: only where
 * two meet is anything drawn.)
 */
function covered(d: Doc, unit: Layer[], r: Rect | null): boolean {
  const all = d.layers, own = new Set(unit.flatMap(l => [l, ...l.descendants()]));
  return !!r && all.slice(all.indexOf(unit[0]) + 1).some(l => {
    const b = l.isGroup || own.has(l) || !l.effectiveVisible ? null : pixelBounds(l, d), both = b && rectIntersect(b, r);
    return !!both && seen(d, l, both);
  });
}

/**
 * A raster layer's own pixels, without its effects: `seen`, whether any is seen on the canvas (as in `seen` above);
 * `hidden`, whether a layer that is seen has others that are not, hidden by a mask (its own, a group's, a clipping one),
 * under other layers or beyond the canvas; with `sel`, among the selected ones. Its pixels are read only as far as it
 * takes: mostly the first band, and those where a mask hides something.
 */
function ownParts(d: Doc, l: Layer, sel: Selection | null): { seen: boolean; hidden: boolean } {
  const out = { seen: false, hidden: false }, own: Rect = { x: l.x, y: l.y, w: l.canvas.width, h: l.canvas.height };
  const on = rectIntersect(own, { x: 0, y: 0, w: d.width, h: d.height });
  if (!on || l.opacity * l.fillOpacity <= 0) return out;
  // how much of each of its pixels the masks let through (the same canvas back: nothing above it does anything)
  const white = renderArea(on, g => { g.fillStyle = '#fff'; g.fillRect(on.x, on.y, on.w, on.h); applyMask(g, l, d.width, d.height); });
  const cover = withinParents(d, l, white, on), masked = cover !== white || !!l.mask?.enabled;
  if (!cover) return out;
  const at = (c: HTMLCanvasElement, r: Rect, x: number, y: number) => readPixels(c, r.x - x, r.y - y, r.w, r.h).data;
  const open = (a: Uint8ClampedArray) => { for (let i = 3; i < a.length; i += 4) if (!a[i]) return false; return true; };
  for (const b of bandsOf(on)) {
    const pass = masked ? at(cover, b, on.x, on.y) : null;
    // (nothing is hidden here, and that the layer is seen is known)
    if (out.seen && pass && open(pass)) continue;
    const px = at(l.canvas, b, l.x, l.y), chosen = masked && sel ? at(sel.mask, b, 0, 0) : null;
    for (let i = 3; i < px.length; i += 4) {
      if (!px[i]) continue;
      if (!pass || pass[i]) out.seen = true; else if (!chosen || chosen[i]) out.hidden = true;
    }
    if (out.seen && (out.hidden || !masked)) break;
  }
  if (!out.seen) return { seen: false, hidden: false };
  // (what lies beyond the canvas is never selected)
  if (!sel && !out.hidden) out.hidden = [
    { x: own.x, y: own.y, w: own.w, h: on.y - own.y }, { x: own.x, y: on.y + on.h, w: own.w, h: own.y + own.h - on.y - on.h },
    { x: own.x, y: on.y, w: on.x - own.x, h: on.h }, { x: on.x + on.w, y: on.y, w: own.x + own.w - on.x - on.w, h: on.h },
  ].some(r => r.w > 0 && r.h > 0 && anyPixel(l.canvas, { ...r, x: r.x - l.x, y: r.y - l.y }));
  if (!out.hidden) {
    const b = pixelBounds(l, d), r = b && rectIntersect(b, on);
    out.hidden = covered(d, [l], r && sel ? rectIntersect(r, sel.bounds) : r);
  }
  return out;
}

/** Those of the layers that have something on them, of which nothing is seen on the canvas (their effects too). */
function unseenOf(d: Doc, layers: Layer[]): Layer[] {
  const filled = (l: Layer): boolean => (l.isGroup ? l.children.some(filled) : !!canvasContentBox(l.canvas));
  return layers.filter(l => d.find(l.id) && !seen(d, l) && filled(l));
}

/** How far each pixel of an area of the document is selected, 0…255. */
function selectedIn(s: Selection, r: Rect): Uint8Array {
  const a = readPixels(s.mask, r.x, r.y, r.w, r.h).data, out = new Uint8Array(r.w * r.h);
  for (let i = 0; i < out.length; i++) out[i] = a[i * 4 + 3];
  return out;
}

/** A picture Select Subject looks for a subject on, its place in the document and the layers it shows. */
interface SubjectSource { crop: HTMLCanvasElement; b: Rect; unit: Layer[] }

/**
 * The pictures Select Subject works on, one for each subject unit that shows anything: the box around its pixels; with a
 * selection `s`, around those of them that are selected, and a tenth of the selection's longer side (16 px at least) of what
 * is around: an object is told from its background, which a selection drawn close to it leaves little of. (For the same
 * reason the pictures are not cut to the selection's shape and strength: it is applied to the result, once.) Only the
 * area where the unit can show is drawn and read, however large the document is.
 */
function subjectSources(d: Doc, targets: Layer[], s: Selection | null): SubjectSource[] {
  const all = { x: 0, y: 0, w: d.width, h: d.height };
  const margin = s ? Math.max(16, Math.round(Math.max(s.bounds.w, s.bounds.h) / 10)) : 0;
  const within = s ? rectIntersect(grown(s.bounds, margin), all)! : all;
  const out: SubjectSource[] = [];
  for (const unit of subjectUnits(targets.filter(l => !!d.find(l.id)))) {
    const u = shownUnit(d, unit, within);
    if (!u) continue;
    const { pic, area } = u;
    const px = readPixels(pic, 0, 0, area.w, area.h).data;
    const shown = contentBounds(px, area.w, area.h), chosen = s ? contentBounds(px, area.w, area.h, selectedIn(s, area)) : shown;
    const b = shown && chosen && rectIntersect(grown(chosen, margin), shown);
    if (!b) continue;
    let crop = pic;
    if (b.w < area.w || b.h < area.h) { crop = createCanvas(b.w, b.h); ctx2d(crop).drawImage(pic, -b.x, -b.y); }
    out.push({ crop, b: { ...b, x: area.x + b.x, y: area.y + b.y }, unit });
  }
  return out;
}

/**
 * The layers Select Subject left undone, offered again: `within`, the selection the subject was looked for in (null: none),
 * which what was found has replaced since; `found`: it has, and what is found now is added to it.
 */
interface SubjectRest { d: Doc; layers: Layer[]; message: string; within: Selection | null; found: boolean }

/** Select Subject: selection of the main subject on each selected layer; with a selection, of the one inside it. */
export function selectSubject(rest?: SubjectRest) {
  const d = rest?.d ?? app.doc;
  if (!d) return;
  const sel = app.layersPanel.selected();
  const targets = rest?.layers ?? (sel.length ? sel : (d.active ? [d.active] : []));
  const area = () => (rest ? rest.within : d.selection);
  const sources = madeOnce(d, () => subjectSources(d, targets, area()));
  const unseen = madeOnce(d, () => unseenOf(d, targets).length);
  const under = madeOnce(d, () => sources().some(x => covered(d, x.unit, area() ? rectIntersect(x.b, area()!.bounds) : x.b)));
  // (the layers that are not seen are not looked at by any engine)
  if (!sources().length) {
    const hidden = unseen() && !targets.some(l => d.find(l.id) && seen(d, l));
    toast(hidden ? t(targets.length > 1 ? 'ai.notSeen.subjects' : 'ai.notSeen.subject') : noSubject(area()), 'info', 4000);
    return;
  }
  subjectDialog({
    title: t(area() ? 'ctx.selectSubject' : 'cmd.selectSubject'),
    lead: [rest?.message, area() && t('ai.subjectInArea')].filter(Boolean).join(' '),
    okLabel: rest && t('ai.repeat'),
    count: () => sources().length,
    // (a group, or a clipping mask with its base, goes as one picture)
    cloudNote: engine => cloudNote(NAME[engine], sources().length, {
      one: targets.length === 1 && !targets[0].isGroup, images: sources().some(x => x.unit.length > 1 || x.unit[0].isGroup), part: !!area(), covered: under(), unseen: unseen(),
    }),
    nothing: () => noSubject(area()),
    run: engine => { void runSelectSubject(d, sources(), area(), engine, rest); },
  });
}

const noSubject = (within: Selection | null) => t(within ? 'ai.subjectNotInArea' : 'ai.subjectNotFound');

async function runSelectSubject(d: Doc, items: SubjectSource[], within: Selection | null, engine: SubjectEngine, rest?: SubjectRest) {
  if (!app.docs.includes(d)) return;
  if (app.doc === d) app.tool.cancel();
  if (!items.length) { toast(noSubject(within)); return; }
  const now = layersNow(d);
  const ac = new AbortController();
  const ui = busy(t('ai.selecting'), () => ac.abort());
  try {
    // (a cloud service is sent nothing that is not selected; what is, at full strength)
    const run = await eachMatte(items, ({ crop, b }) =>
      toSrgb(within && isCloud(engine) ? selectedPart(crop, selectedIn(within, b).map(v => (v ? 255 : 0))) : crop, d.colorProfile),
    engine, t('ai.selecting'), ui, ac.signal);
    if (!run) { if (ac.signal.aborted) toast(t('ai.cancelled')); return; }
    if (!app.docs.includes(d)) return;
    dropStale(run, x => x.unit.every(now.shownSame), x => x.unit.some(l => !d.find(l.id)));
    if (!run.done.length && (!rest || !run.left.length)) { sayErrors(run.errors, isCloud(engine)); return; }
    let sel = null as Selection | null;
    if (run.done.length && !placeResult(d, engine, () => {
      const full = createCanvas(d.width, d.height), fg = ctx2d(full);
      for (const { item: { crop, b }, res } of run.done) {
        // (selected as much as it is the subject's and as it is opaque)
        const g = ctx2d(res);
        g.globalCompositeOperation = 'destination-in';
        g.drawImage(crop, 0, 0);
        fg.drawImage(res, b.x, b.y);
      }
      if (within) {
        fg.globalCompositeOperation = 'destination-in';
        fg.drawImage(within.mask, 0, 0);
        fg.globalCompositeOperation = 'source-over';
      }
      sel = Selection.fromMask(full);
      if (sel) applySelection(sel, rest?.found ? 'add' : 'new', 0, d);
    }, run.errors)) return;
    if (!sel && !run.left.length) toast(noSubject(within));
    if (run.left.length) {
      ui.close();
      const what = !run.done.length ? 'ai.partDone' : sel ? 'ai.partSelected' : 'ai.partNotFound';
      offerRest(d, partlyDone(what, run.done.length, run.left.map(x => x.unit[0].name), run.errors), isCloud(engine), message =>
        selectSubject({ d, layers: run.left.flatMap(x => x.unit), message, within, found: !!sel || !!rest?.found }));
      return;
    }
    if (sel && !isCloud(engine)) toast(t('ai.done'));
  } finally { ui.close(); }
}

/* ---------------- outpainting (crop beyond the canvas) ---------------- */
/**
 * What a crop beyond the canvas has a cloud service draw, in the pixels of its result: `old`, where the canvas comes to
 * lie in it; `part`, the picture the service is given and goes on from, `by` pixels from the result's edges; `left`:
 * whether there is anything to draw at all.
 */
export interface Outpaint { old: Rect; part: Rect; by: Sides; left: boolean }

/**
 * Of an area of the document around `old` (its canvas): the picture there is to go on from, and whether anything around
 * it is not opaque, in the area's own pixels. What layers show beyond the canvas (a photo larger than it, or cropped
 * without deleting pixels, a shadow) is picture too: `shown` holds its pixels (null: no layer reaches there), and `part` is
 * the canvas with as much of it as makes a larger rectangle, so that the service sees it and the join is where the picture ends.
 */
function aroundCanvas(d: Doc, old: Rect, area: Rect, picture: () => HTMLCanvasElement): { part: Rect; left: boolean; shown: Uint8ClampedArray | null } {
  const { w, h } = area;
  let x0 = old.x - area.x, y0 = old.y - area.y, x1 = x0 + old.w, y1 = y0 + old.h;
  const beyond = d.root.children.some(l => {
    const reach = l.visible && layerReach(l), r = reach && rectIntersect(reach, area);
    return !!r && (r.x < old.x || r.y < old.y || r.x + r.w > old.x + old.w || r.y + r.h > old.y + old.h);
  });
  const shown = beyond ? readPixels(picture(), 0, 0, w, h).data : null;
  let left = x1 - x0 < w || y1 - y0 < h;
  if (shown) {
    const solid = (x: number, y: number, step: number, n: number) => { for (let i = (y * w + x) * 4 + 3; n > 0; n--, i += step * 4) if (shown[i] < 255) return false; return true; };
    while (x0 > 0 && solid(x0 - 1, y0, w, y1 - y0)) x0--;
    while (x1 < w && solid(x1, y0, w, y1 - y0)) x1++;
    while (y0 > 0 && solid(x0, y0 - 1, 1, x1 - x0)) y0--;
    while (y1 < h && solid(x0, y1, 1, x1 - x0)) y1++;
    left = false;
    for (let y = 0; y < h && !left; y++) for (let x = 0; x < w; x++) {
      if (y >= y0 && y < y1 && x === x0) x = x1;
      if (x < w && shown[(y * w + x) * 4 + 3] < 255) { left = true; break; }
    }
  }
  return { part: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, left, shown };
}
const sidesOf = (p: Rect, w: number, h: number): Sides => ({ left: p.x, up: p.y, right: w - p.x - p.w, down: h - p.y - p.h });

/**
 * What a crop by the frame `r` leaves to be drawn, its result being brought to W × H (0: as large as the frame); null when
 * there is no picture to go on from: the frame is off the canvas, or on a part of it where nothing is seen. The frame is
 * rounded as cropDocument rounds it, and the result as resizeDocument does.
 */
export function outpaintArea(d: Doc, r: Rect, W = 0, H = 0): Outpaint | null {
  const f = { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) };
  const old = rectIntersect({ x: 0, y: 0, w: d.width, h: d.height }, f);
  if (!old) return null;
  W ||= f.w; H ||= f.h;
  const a = aroundCanvas(d, old, f, () => renderArea(f, g => renderChildren(d.root.children, g, d.width, d.height)));
  // (what `part` has beyond the canvas is opaque: seen)
  if (a.left && a.part.w === old.w && a.part.h === old.h && !anyPixel(d.composite(), old)) return null;
  const sx = W / f.w, sy = H / f.h, scaled = (p: Rect): Rect => {
    const x = Math.round(p.x * sx), y = Math.round(p.y * sy);
    return { x, y, w: Math.max(1, Math.round((p.x + p.w) * sx) - x), h: Math.max(1, Math.round((p.y + p.h) * sy) - y) };
  };
  const part = scaled(a.part);
  return { old: scaled({ ...old, x: old.x - f.x, y: old.y - f.y }), part, by: sidesOf(part, W, H), left: a.left };
}

export interface OutpaintChoice { service: CloudId; prompt: string }

/** What the windows that ask what to draw differ in: Crop's «Extend with AI» and Generative Fill. */
interface DrawWindow {
  d: Doc;
  title: string;
  /** what is to be said first, and OK's name, after a try that failed */
  lead?: string;
  okLabel?: string;
  /** what of the document is to be drawn: the description typed for it is offered again */
  place: string;
  /** the size of what is sent (its price goes by it), and the work */
  size(s: CloudId): { w: number; h: number };
  op: 'outpaint' | 'inpaint';
  /** why the service cannot do it, or null */
  problem(s: CloudId): string | null;
  /** the description can take several lines, and is needed: said when it is empty; without it, one line that can be left empty */
  needed?: string;
  /** examples of a description, in the interface's language and in English */
  examples: [string, string];
  hint: string;
  /** what the service is sent and what comes of it */
  sent(s: CloudId): string[];
}

/** The description typed last for a place of a document, offered again there. */
const described = new WeakMap<Doc, { place: string; text: string }>();

/**
 * Before something is drawn by a cloud service: which service, what is to appear, what is sent, what it costs and what is
 * left; what the service cannot do is said, and OK waits. Null when cancelled.
 */
function askWhatToDraw(w: DrawWindow): Promise<OutpaintChoice | null> {
  return new Promise(res => {
    const { d, place } = w, services = cloudOffered(), saved = aiSettings().outpaintService, typed = described.get(d);
    let service = saved && services.includes(saved) ? saved : services[0];
    const prompt = w.needed ? el('textarea', { class: 'text-input', rows: 3 }) : el('input', { class: 'text-input', type: 'text' });
    prompt.spellcheck = false;
    prompt.value = typed?.place === place ? typed.text : '';
    prompt.addEventListener('input', () => { described.set(d, { place, text: prompt.value }); check(); });
    const hint = el('div', { class: 'muted sm' }), sent = el('div', { class: 'muted sm' }), cost = el('div', { class: 'muted sm' });
    const problem = el('div', { class: 'warn-text sm' }), short = el('div', { class: 'warn-text sm' });
    const balanceOf = balancesOnce();
    const why = () => {
      const p = w.problem(service);
      if (!p) return promptProblem(CLOUD[service], prompt.value, !!w.needed);
      const others = services.filter(s => !w.problem(s)).map(s => NAME[s]);
      return others.length ? `${p} ${t('ai.cloudOther', others.join(', '))}` : p;
    };
    let okBtn: HTMLButtonElement | null = null, seq = 0;
    const say = (p: string | null) => { problem.textContent = p ?? ''; problem.style.display = p ? '' : 'none'; };
    const check = () => { const p = why(); say(p); if (okBtn) okBtn.disabled = !!p; };
    const refresh = () => {
      const s = CLOUD[service], my = ++seq, { w: sw, h: sh } = w.size(service);
      prompt.placeholder = w.examples[s.prompt.englishOnly ? 1 : 0];
      hint.textContent = `${w.hint} ${t(s.prompt.englishOnly ? 'ai.englishOnly' : 'ai.outpaint.anyLang', s.name)}`;
      sent.replaceChildren(...w.sent(service).map(line => el('div', {}, line)));
      short.style.display = 'none';
      void sayCost(service, cloudPrice(s, w.op, sw, sh), cost, short, balanceOf, () => my === seq);
      check();
    };
    const body = el('div', { class: 'form' },
      w.lead ? el('p', { class: 'dlg-text' }, w.lead) : null,
      el('div', { class: 'form-row' }, el('label', {}, t('ai.outpaint.service')),
        select<CloudId>(services.map(s => ({ value: s, label: NAME[s] })), service, v => { service = v; refresh(); })),
      desktopNote('other'),
      el('div', { class: 'form-row' }, el('label', {}, t('ai.outpaint.what')), prompt),
      hint, problem, cost, short, sent);
    refresh();
    const dlg = openDialog({
      title: w.title, body, width: 440, focus: prompt, okLabel: w.okLabel,
      onOk: () => {
        // (Enter reaches here even while OK is off)
        if (why()) { check(); prompt.focus(); return false; }
        if (w.needed && !prompt.value.trim()) { say(w.needed); prompt.focus(); return false; }
        if (!hasKey(service)) {
          toast(t('ai.needKey', NAME[service]), 'error', 4000);
          keySettings(service, refresh);
          return false;
        }
        aiSettings().outpaintService = service;
        app.saveSettings();
        res({ service, prompt: prompt.value });
      },
      onCancel: () => res(null),
    });
    okBtn = dlg.root.querySelector('.dlg-foot .btn.primary');
    check();
  });
}

/** Before a crop that adds an area for a cloud service to draw (see askWhatToDraw); what is to appear there can be left out. */
export function askOutpaint(d: Doc, { old, part, by }: Outpaint): Promise<OutpaintChoice | null> {
  return askWhatToDraw({
    d, title: t('cmd.outpaint'), place: 'crop', op: 'outpaint', size: () => part,
    problem: s => cloudProblem(CLOUD[s], 'outpaint', part.w, part.h, { by }),
    examples: [t('ai.outpaint.example'), t('ai.outpaint.exampleEn')], hint: t('ai.outpaint.hint'),
    sent: s => {
      const reduced = outpaintReduced(CLOUD[s], part.w, part.h, by);
      // (more is sent than the canvas shows now: what lies past its edge and comes back)
      const beyond = part.w > old.w || part.h > old.h;
      return [t('ai.outpaint.sent', NAME[s]), ...(beyond ? [t('ai.outpaint.beyond')] : []), ...(reduced ? [t('ai.outpaint.reduced', reduced)] : [])];
    },
  });
}

/** A layer a service has drawn, laid above the layers there were (`top`, the highest of them: one placed meanwhile stays above) and chosen alone. */
function layAbove(d: Doc, l: Layer, top: Layer) {
  const all = d.root.children, at = all.indexOf(top);
  all.splice(at < 0 ? all.length : at + 1, 0, l); l.parent = d.root;
  l.touch();
  d.setActive(l);
  app.layersPanel.setSelected(d, [l]);
}

/**
 * After a crop that extended the canvas: the new area drawn by the service chosen, on a layer of its own above the others,
 * as a History step of its own. The layer is transparent wherever the picture is opaque, and all over `old`, where the
 * canvas was: that stays exactly as the crop alone makes it. What shows half transparent beyond that (a shadow, a soft edge)
 * is blended over the new area on the layer itself: it looks the same there, and the new area is opaque throughout.
 * Next to the new area the layer has the picture's own opaque pixels too: no line comes between the two at another size (core/join.ts).
 */
export async function outpaintAfterCrop(old: Rect, { service, prompt }: OutpaintChoice) {
  const d = app.doc!, w = d.width, h = d.height, picture = d.composite(), top = d.root.children[d.root.children.length - 1];
  const { part, left, shown } = aroundCanvas(d, old, { x: 0, y: 0, w, h }, () => picture);
  if (!left) return;
  const src = createCanvas(part.w, part.h);
  ctx2d(src).drawImage(picture, -part.x, -part.y);
  const ac = new AbortController();
  const ui = busy(t('ai.sending', NAME[service]), () => ac.abort());
  ui.note(costText(service, cloudPrice(CLOUD[service], 'outpaint', part.w, part.h)));
  // (the crop's own History step)
  const crop = d.history.entries[d.history.index];
  try {
    const res = await guarded(true, async () => cloudOutpaint(CLOUD[service], cloudCall(service, ac.signal), toSrgb(src, d.colorProfile), sidesOf(part, w, h), prompt));
    if (ac.signal.aborted) { ui.close(); toast(t('ai.cancelled')); return; }
    if (!res || !app.docs.includes(d)) return;
    // (the crop undone, or the canvas changed again meanwhile: the area is not there any more)
    if (d.width !== w || d.height !== h || !d.history.entries.slice(0, d.history.index + 1).includes(crop)) { toast(t('ai.changedMeanwhile'), 'error', 0); return; }
    placeResult(d, service, () => {
      if (d.colorProfile || shown) {
        const g = ctx2d(res), data = g.getImageData(0, 0, w, h);
        if (d.colorProfile) convertPixels(data.data, null, d.colorProfile);
        const px = data.data;
        if (shown) for (let i = 0; i < px.length; i += 4) {
          const a = shown[i + 3];
          if (a === 255) px[i + 3] = 0;
          else if (a) for (let c = i; c < i + 3; c++) px[c] += (shown[c] - px[c]) * a / 255;
        }
        if (shown) {
          const on = new Uint8Array(w * h);
          for (let i = 0; i < on.length; i++) on[i] = px[i * 4 + 3] ? 1 : 0;
          goOnOver(on, shown, w, h);
          for (let i = 0; i < on.length; i++) if (on[i] === 2) for (let c = i * 4; c < i * 4 + 4; c++) px[c] = shown[c];
        }
        g.putImageData(data, 0, 0);
      }
      const l = new Layer('raster', t('ai.outpaintLayer'), w, h), g = l.content.ctx;
      g.drawImage(res, 0, 0);
      // (nothing seen beyond the canvas: the same as goOnOver, along the sides extended alone, without reading the whole picture)
      if (!shown) {
        const by = sidesOf(part, w, h), nx = Math.min(OVERLAP, part.w), ny = Math.min(OVERLAP, part.h);
        const over = (x: number, y: number, bw: number, bh: number) => {
          const strip = ctx2d(src).getImageData(x, y, bw, bh), px = strip.data;
          for (let i = 3; i < px.length; i += 4) if (px[i] < 255) px[i] = 0;
          g.putImageData(strip, part.x + x, part.y + y);
        };
        if (by.left) over(0, 0, nx, part.h);
        if (by.right) over(part.w - nx, 0, nx, part.h);
        if (by.up) over(0, 0, part.w, ny);
        if (by.down) over(0, part.h - ny, part.w, ny);
      }
      layAbove(d, l, top);
      app.commit('cmd.outpaint', d);
      // (drawn: the next crop's area is another place)
      described.delete(d);
    });
  } finally { ui.close(); }
}

/* ---------------- generative fill of the selected area ---------------- */
/** A part sent smaller than this much of its size gives a result that is seen to be less sharp than the photo. */
const NOTICED = 0.75;

/**
 * Generative Fill: what is written appears in the selected area, drawn by a cloud service, on a layer of its own above the
 * others. `failed`: why the try before came to nothing; the window is there again, with the description.
 */
export function generativeFill(failed?: string) {
  const d = app.doc, sel = d?.selection;
  if (!d || !sel || !cloudOffered().length) return;
  const { box } = fillReach(sel.alpha(), d.width, d.height, sel.bounds), area = (s: CloudId) => fillArea(box, d.width, d.height, CLOUD[s].limits.inpaint);
  // (looked at once for each service: the window asks as the description is typed)
  const seen = new Map<CloudId, boolean>(), faint = !sel.alpha().some(v => v >= 128);
  const nothing = (s: CloudId) => { if (!seen.has(s)) seen.set(s, anyPixel(d.composite(), area(s))); return !seen.get(s); };
  void askWhatToDraw({
    // (after the area is drawn too: another try at the same place begins with what was written)
    d, title: t('cmd.genFill'), lead: failed, okLabel: failed && t('ai.repeat'), place: Object.values(sel.bounds).join(), op: 'inpaint', size: area,
    problem: s => (faint ? t('ai.fill.faint') : nothing(s) ? t('ai.fill.nothing') : null), needed: t('ai.fill.empty'),
    examples: [t('ai.fill.example'), t('ai.fill.exampleEn')], hint: t('ai.fill.hint'),
    sent: s => {
      const { w, h } = area(s), f = fit(w, h, CLOUD[s].limits.inpaint);
      return [t('ai.fill.sent', NAME[s]), ...(f.pw < w * NOTICED ? [t('ai.fill.reduced', `${f.pw} × ${f.ph}`)] : [])];
    },
  }).then(c => { if (c) void runGenerativeFill(d, sel, area(c.service), c); });
}

async function runGenerativeFill(d: Doc, sel: Selection, area: Rect, { service, prompt }: OutpaintChoice) {
  if (!app.docs.includes(d)) return;
  if (app.doc === d) app.tool.cancel();
  const ac = new AbortController(), ui = busy(t('ai.sending', NAME[service]), () => ac.abort());
  let failed: unknown = null, paid = false;
  try {
    ui.note(costText(service, cloudPrice(CLOUD[service], 'inpaint', area.w, area.h)));
    const w = d.width, h = d.height, top = d.root.children[d.root.children.length - 1];
    const src = createCanvas(area.w, area.h);
    ctx2d(src).drawImage(d.composite(), -area.x, -area.y);
    // (the progress window seen first: the mask of a selection as large as a photo takes a second or two)
    await new Promise(r => setTimeout(r, 30));
    const { box, alpha } = fillMask(sel.alpha(), w, h, sel.bounds), mask = createCanvas(area.w, area.h), px = new ImageData(box.w, box.h);
    for (let i = 0; i < alpha.length; i++) px.data[i * 4 + 3] = alpha[i];
    ctx2d(mask).putImageData(px, box.x - area.x, box.y - area.y);
    const res = await cloudInpaint(CLOUD[service], cloudCall(service, ac.signal), toSrgb(src, d.colorProfile), mask, prompt);
    if (!res) { toast(t('ai.cancelled')); return; }
    paid = true;
    // (what has changed in the layers meanwhile does not matter: the result only adds to them)
    if (!app.docs.includes(d)) { toast(t('ai.closedMeanwhile'), 'error', 0); return; }
    if (d.width !== w || d.height !== h) { toast(t('ai.changedMeanwhile'), 'error', 0); return; }
    const l = new Layer('raster', t('ai.fillLayer'), box.w, box.h, box.x, box.y), g = l.content.ctx;
    g.drawImage(res, area.x - box.x, area.y - box.y);
    if (d.colorProfile) {
      const data = g.getImageData(0, 0, box.w, box.h);
      convertPixels(data.data, null, d.colorProfile);
      g.putImageData(data, 0, 0);
    }
    const { picked } = d;
    try { layAbove(d, l, top); app.commit('cmd.genFill', d); } catch (e) { putBack(d, picked); throw e; }
  } catch (e) {
    if (ac.signal.aborted) toast(t('ai.cancelled')); else { console.error(e); failed = e; }
  } finally { ui.close(); }
  if (!failed) return;
  // (the service says itself what was charged for; what failed here, as when memory runs out, does not)
  if (!(failed instanceof CloudError || failed instanceof NeedKeyError)) failed = paid ? new CloudError(NAME[service], 'paidFailed') : new Error(t('ai.fill.failed', reasons([failed])));
  if (app.doc === d && d.selection) generativeFill(reasons([failed]) + '.'); else sayErrors([failed], true);
}
