/**
 * Settings → Transfer Settings: Export Settings… writes PhotoPane's settings into a JSON file, Import Settings… reads
 * one back (what is in the file and what is not: io/settingsfile.ts). The file is saved and opened as pictures are:
 * through the desktop app's own save and open windows, the browser's where it has them, else as a download and with
 * the browser's file picker.
 *
 * The cloud API keys go into the file only when asked for at export, encrypted with a password typed there twice; at
 * import that password opens them again. A wrong password, or none, leaves the keys this device has, and the rest is
 * imported all the same.
 */
import { app } from '../app';
import { el, setGpuAllowed } from '../core/util';
import { BLACK, WHITE } from '../core/color';
import { HISTORY_STEPS, setHistoryLimit } from '../core/history';
import { ENHANCE_DEFAULTS, ENHANCE_RANGES } from '../core/adjust';
import { BATCH_DEFAULTS, BATCH_RANGES } from '../io/batch';
import { inTauri } from '../io/desktop';
import { t, getLang, setLang, Lang } from '../i18n';
import { openDialog, toast } from './dialog';
import { checkbox } from './controls';
import { createTools } from '../tools';
import { CropTool } from '../tools/crop';
import { getTheme, setTheme, THEMES, Theme } from './theme';
import { getTextSize, setTextSize, TEXT_SIZES, TextSize } from './textsize';
import { RECENT_KEY } from './colorpicker';
import {
  SETTINGS_FILE_NAME, SECRET_KEYS, Secrets, SettingsFile, ImportedSettings,
  makeSettingsFile, settingsFileText, secretsOf, parseSettingsFile, readSettingsFile, decryptKeys,
  encryptionAvailable, mergeLists, MERGED_LISTS, MERGED_SAME, storeSettings, readAtMost, MAX_SETTINGS_FILE, settingsFileFits,
} from '../io/settingsfile';

/** Shorter passwords are refused at export: the keys may be worth money, and the file may travel. */
export const MIN_PASSWORD = 8;
const LANGS: Lang[] = ['ru', 'en'];
/** Where App keeps its settings (app.ts). */
const SETTINGS_KEY = 'pp.settings';

const passwordInput = () =>
  el('input', { class: 'text-input', type: 'password', autocomplete: 'new-password', spellcheck: 'false' }) as HTMLInputElement;

/* ---------------- export ---------------- */

/** Export Settings…: asks about the API keys if there are any, then where to save the file, and writes it. */
export async function exportSettings(): Promise<void> {
  // (the tools' options, the colours: as they are now)
  app.saveSettings();
  const now = () => ({ settings: app.settings, theme: getTheme(), textSize: getTextSize(), language: getLang(), recentColors: readRecentColors() });
  // a file the import would refuse is not written (presets merged from two files could make one): said before
  // anything is asked, and again with the keys in it
  const fits = (text: string) => {
    if (settingsFileFits(text)) return true;
    toast(t('xfer.errTooLarge', MAX_SETTINGS_FILE / 1048576), 'error', 9000);
    return false;
  };
  if (!fits(settingsFileText(await makeSettingsFile(now(), { appVersion: __APP_VERSION__ })))) return;
  let password: string | undefined;
  if (Object.keys(secretsOf(app.settings)).length) {
    const asked = await askKeyPassword();
    if (asked === null) return;
    password = asked || undefined;
  }
  const target = await saveTarget();
  if (!target) return;
  try {
    const file = await makeSettingsFile(now(), { appVersion: __APP_VERSION__, password });
    const text = settingsFileText(file);
    if (!fits(text)) return;
    await writeTarget(target, text);
    toast(t(file.apiKeys ? 'xfer.exportedKeys' : 'xfer.exported'), 'info', 3500);
  } catch (e: any) {
    console.error(e);
    toast(t('xfer.errWrite', e?.message || String(e)), 'error', 6000);
  }
}

/**
 * The export's question when there are API keys: leave them out (the default), or put them in encrypted with a
 * password typed twice. The password ('' without the keys), or null when cancelled.
 */
function askKeyPassword(): Promise<string | null> {
  // (no encryption in this system's web view: said, and the keys stay out)
  if (!encryptionAvailable()) return new Promise(res => {
    openDialog({
      title: t('xfer.exportTitle'), width: 460, okLabel: t('xfer.export'),
      body: el('div', { class: 'xfer' }, el('p', { class: 'dlg-text' }, t('xfer.exportText')), el('p', { class: 'dlg-text warn-text' }, t('xfer.noCrypto'))),
      onOk: () => res(''), onCancel: () => res(null),
    });
  });
  return new Promise(res => {
    const pw = passwordInput(), again = passwordInput();
    const error = el('div', { class: 'xfer-error sm' });
    const fields = el('div', { class: 'xfer-password hidden' },
      el('div', { class: 'form-row' }, el('label', {}, t('xfer.password')), pw),
      el('div', { class: 'form-row' }, el('label', {}, t('xfer.passwordAgain')), again),
      error);
    let withKeys = false;
    const box = checkbox(t('xfer.includeKeys'), false, v => {
      withKeys = v;
      fields.classList.toggle('hidden', !v);
      error.textContent = '';
      if (v) pw.focus();
    });
    const body = el('div', { class: 'xfer' },
      el('p', { class: 'dlg-text' }, t('xfer.exportText')),
      box,
      el('div', { class: 'prefs-note muted sm' }, t('xfer.includeKeysNote')),
      fields);
    openDialog({
      title: t('xfer.exportTitle'), body, width: 460, okLabel: t('xfer.export'), autoFocus: false,
      onOk: () => {
        if (!withKeys) { res(''); return; }
        const p = pw.value;
        const problem = p.length < MIN_PASSWORD ? t('xfer.pwShort', MIN_PASSWORD) : p !== again.value ? t('xfer.pwMismatch') : '';
        if (problem) { error.textContent = problem; (p.length < MIN_PASSWORD ? pw : again).focus(); return false; }
        res(p);
      },
      onCancel: () => res(null),
    });
  });
}

function readRecentColors(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}

type Target = { tauriPath: string } | { handle: any } | 'download';

/** Where the file goes: picked in the save window (the desktop app's or the browser's), else a download; null: cancelled. */
async function saveTarget(): Promise<Target | null> {
  if (inTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const picked = await save({ defaultPath: SETTINGS_FILE_NAME, filters: [{ name: 'JSON', extensions: ['json'] }] });
    return picked ? { tauriPath: picked } : null;
  }
  const w = window as any;
  if (w.showSaveFilePicker) {
    try {
      return { handle: await w.showSaveFilePicker({ suggestedName: SETTINGS_FILE_NAME, types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }] }) };
    } catch (e: any) { if (e?.name === 'AbortError') return null; }
  }
  return 'download';
}

async function writeTarget(target: Target, text: string): Promise<void> {
  const blob = new Blob([text], { type: 'application/json' });
  if (target === 'download') {
    const a = el('a', { href: URL.createObjectURL(blob), download: SETTINGS_FILE_NAME }) as HTMLAnchorElement;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } else if ('tauriPath' in target) {
    const { writeFileSafely } = await import('../io/safewrite');
    await writeFileSafely(target.tauriPath, new TextEncoder().encode(text));
  } else {
    const ws = await target.handle.createWritable();
    await ws.write(blob);
    await ws.close();
  }
}

/* ---------------- import ---------------- */

/**
 * Import Settings…: a file picked, checked, what it replaces said and confirmed (with the password for its API keys,
 * if it has them), then applied at once. `applied`: once the app has the new settings (the Settings window draws itself
 * anew).
 */
export async function importSettings(applied?: () => void): Promise<void> {
  const picked = await openFile();
  if (!picked) return;
  const read = picked.text === null ? { error: 'json' as const } : parseSettingsFile(picked.text);
  if ('error' in read) {
    toast(t({ json: 'xfer.errJson', kind: 'xfer.errKind', newer: 'xfer.errNewer' }[read.error]), 'error', 6000);
    return;
  }
  const file = read.file;
  const imported = readSettingsFile(file, {
    toolDefaults: Object.fromEntries(createTools().map(tl => [tl.id, tl.o as Record<string, unknown>])),
    enhanceDefaults: ENHANCE_DEFAULTS as unknown as Record<string, unknown>,
    enhanceRanges: ENHANCE_RANGES,
    batchDefaults: BATCH_DEFAULTS as unknown as Record<string, unknown>,
    batchRanges: BATCH_RANGES,
    themes: THEMES, textSizes: TEXT_SIZES, languages: LANGS,
  });
  const answer = await askImport(picked.name, file);
  if (!answer) return;
  const stored = applySettings(imported, answer.keys);
  if (stored === 'refused') { toast(t('xfer.errStore'), 'error', 8000); return; }
  applied?.();
  if (stored === 'lost') toast(t('xfer.errStoreAfter'), 'error', 8000);
  else if (answer.keys === 'wrong') toast(t('xfer.wrongPassword'), 'error', 7000);
  // (a file may have only keys of services that are gone)
  else toast(t(answer.keys && Object.keys(answer.keys).length ? 'xfer.importedKeys' : 'xfer.imported'), 'info', 3500);
}

/** The file picked in the open window (the desktop app's, or the browser's file picker): its name and text. */
async function openFile(): Promise<{ name: string; text: string | null } | null> {
  if (inTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const p = await open({ multiple: false, filters: [{ name: 'JSON', extensions: ['json'] }] });
    if (!p || Array.isArray(p)) return null;
    const fs = await import('@tauri-apps/plugin-fs');
    const name = p.split(/[\\/]/).pop() || p;
    try {
      // (no more than one byte over the limit is read: a huge file is refused without being read into memory)
      const bytes = await readAtMost(await fs.open(p, { read: true }), MAX_SETTINGS_FILE + 1);
      return { name, text: bytes.length > MAX_SETTINGS_FILE ? null : new TextDecoder().decode(bytes) };
    } catch (e: any) {
      toast(`${t('app.error')}: ${e?.message || e}`, 'error', 5000);
      return null;
    }
  }
  return new Promise(res => {
    // (in the page while it is open: a picker of an input outside it is not shown by every browser)
    const input = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } }) as HTMLInputElement;
    const done = () => input.remove();
    input.addEventListener('change', async () => {
      done();
      const f = input.files?.[0];
      if (!f) { res(null); return; }
      res({ name: f.name, text: f.size > MAX_SETTINGS_FILE ? null : await f.text().catch(() => null) });
    });
    input.addEventListener('cancel', () => { done(); res(null); });
    document.body.append(input);
    input.click();
  });
}

/**
 * What importing replaces and what it leaves, with the password field when the file has API keys. Null when cancelled;
 * else the keys opened (null: none in the file or no password typed; 'wrong': the password did not open them).
 */
function askImport(name: string, file: SettingsFile): Promise<{ keys: Secrets | null | 'wrong' } | null> {
  return new Promise(res => {
    const when = new Date(file.exported);
    const made = file.appVersion && !isNaN(when.getTime())
      ? el('p', { class: 'muted sm' }, t('xfer.importMade', file.appVersion, when.toLocaleDateString(getLang() === 'ru' ? 'ru-RU' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric' })))
      : null;
    const pw = passwordInput();
    pw.autocomplete = 'current-password';
    const crypt = encryptionAvailable();
    const keys = file.apiKeys && !crypt
      ? el('p', { class: 'dlg-text warn-text' }, t('xfer.noCryptoImport'))
      : file.apiKeys
      ? el('div', { class: 'xfer-password' },
        el('p', { class: 'dlg-text' }, t('xfer.importKeys')),
        el('div', { class: 'form-row' }, el('label', {}, t('xfer.password')), pw))
      : el('p', { class: 'dlg-text' }, t('xfer.importNoKeys'));
    const body = el('div', { class: 'xfer' },
      el('p', { class: 'dlg-text' }, t('xfer.importAsk', name)),
      el('p', { class: 'dlg-text' }, t('xfer.importMerge')),
      made,
      el('p', { class: 'dlg-text' }, t('xfer.importKept')),
      keys);
    const dlg = openDialog({
      title: t('xfer.importTitle'), body, width: 480, okLabel: t('xfer.import'),
      // (the password field takes the focus when there is one)
      autoFocus: !!file.apiKeys && crypt, focus: pw,
      onOk: async () => {
        if (!file.apiKeys || !crypt || !pw.value) { res({ keys: null }); return; }
        // (PBKDF2 takes a moment, up to a few seconds on a slow machine: the window waits with it, and says so)
        const ok = dlg.root.querySelector<HTMLButtonElement>('.dlg-foot .btn.primary');
        dlg.root.classList.add('xfer-busy');
        pw.disabled = true;
        if (ok) { ok.disabled = true; ok.textContent = t('xfer.decrypting'); }
        const opened = await decryptKeys(file.apiKeys, pw.value);
        res({ keys: opened === 'unavailable' ? null : opened ?? 'wrong' });
      },
      onCancel: () => res(null),
    });
  });
}

/**
 * The imported settings in place of the current ones, applied at once. Stay as they were: the answer about Google
 * Fonts and the section Learn is open at (this device's), and the API keys the file did not bring. The presets are
 * merged (mergeLists): the file's added, this device's kept.
 * 'refused': they could not be stored (too large for the storage), and nothing was changed; 'lost': applied, but the
 * storage did not keep them (a restart brings back the old ones); 'ok'.
 */
function applySettings(imp: ImportedSettings, keys: Secrets | null | 'wrong'): 'ok' | 'refused' | 'lost' {
  const cur = app.settings;
  const next: Record<string, any> = imp.settings;
  for (const k of ['googleFonts', 'guideSection']) if (cur[k] !== undefined) next[k] = cur[k];
  for (const [k, key] of Object.entries(MERGED_LISTS)) {
    const merged = mergeLists(cur[k], next[k], key, MERGED_SAME[k]);
    if (merged) next[k] = merged; else delete next[k];
  }
  const ai: Record<string, unknown> = { ...(next.ai || {}) };
  const opened = keys && keys !== 'wrong' ? keys : {};
  for (const k of SECRET_KEYS) { const v = opened[k] ?? cur.ai?.[k]; if (v) ai[k] = v; }
  if (Object.keys(ai).length) next.ai = ai; else delete next.ai;
  // (written first: settings that do not fit the storage are not applied, the app keeps saving its own)
  if (!storeSettings(localStorage, SETTINGS_KEY, next)) return 'refused';
  // (the crop frame up now follows its preset: see below)
  const crop = app.tool instanceof CropTool ? app.tool : null;
  const cropShape = crop?.frameShape();
  app.settings = next;
  // every tool's options: its defaults, then what the file has for it
  const fresh = new Map(createTools().map(tl => [tl.id, tl.o]));
  for (const tl of app.tools) {
    const o = fresh.get(tl.id);
    if (!o) continue;
    for (const k of Object.keys(tl.o)) delete tl.o[k];
    Object.assign(tl.o, o);
    tl.loadOptions(next.tools?.[tl.id]);
  }
  // a crop frame up keeps no shape the imported preset does not have (Apply would stretch it to the preset's size)
  if (crop && cropShape !== undefined) crop.optionsReplaced(cropShape);
  app.fg = next.fg ? { ...next.fg } : { ...BLACK };
  app.bg = next.bg ? { ...next.bg } : { ...WHITE };
  setGpuAllowed(next.gpu !== false);
  setHistoryLimit(next.historySteps ?? HISTORY_STEPS.def);
  app.saveSettings();
  let kept = false;
  try { kept = localStorage.getItem(SETTINGS_KEY) === JSON.stringify(app.settings); } catch { /* not kept */ }
  if (imp.theme) setTheme(imp.theme as Theme);
  if (imp.textSize) setTextSize(imp.textSize as TextSize);
  if (imp.recentColors) try { localStorage.setItem(RECENT_KEY, JSON.stringify(imp.recentColors)); } catch { /* not kept */ }
  if (imp.language && imp.language !== getLang()) setLang(imp.language as Lang);
  // (the picture may move within other limits, the rulers may be on or off: each one laid out anew)
  for (const d of app.docs) d.viewW = 0;
  app.relocalize();
  return kept ? 'ok' : 'lost';
}
