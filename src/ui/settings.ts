/**
 * Edit → Settings (Ctrl+K): the editor's own settings, in sections listed on the left. Each one applies at once
 * and is kept with the others (app.settings in localStorage; the language under its own key). The AI section is
 * the AI settings (local models, cloud services): Edit → AI Settings opens the window on it.
 */
import { app } from '../app';
import { el, setGpuAllowed } from '../core/util';
import { BLACK, WHITE } from '../core/color';
import { HISTORY_STEPS, setHistoryLimit } from '../core/history';
import { t, getLang, setLang, resetLang, Lang } from '../i18n';
import { openDialog, confirmDialog, toast, resetDialogPositions } from './dialog';
import { resetPanelLayout } from './panels/panel';
import { checkbox, select, numberField } from './controls';
import { aiSettingsPane, AiSettingsTab } from './aidialogs';
import { inTauri, windowsDesktop, isPortable, associatePsd } from '../io/desktop';
import { autoUpdateOn, setAutoUpdate } from '../io/updater';
import { createTools } from '../tools';

export type SettingsSection = 'general' | 'workspace' | 'performance' | 'ai';
const SECTIONS: SettingsSection[] = ['general', 'workspace', 'performance', 'ai'];

let isOpen = false;

/** `section`: the one shown first (General by default); `aiTab`: the AI section's tab; `onClose`: once it closes. */
export function settingsDialog(o: { section?: SettingsSection; aiTab?: AiSettingsTab; onClose?: () => void } = {}) {
  if (isOpen) return;
  isOpen = true;
  let section: SettingsSection = o.section ?? 'general';
  // the AI section is made the first time it is shown: it asks the cloud services for the balances of the keys
  let ai: ReturnType<typeof aiSettingsPane> | null = null;
  const aiHost = el('div');
  const nav = el('div', { class: 'prefs-nav' });
  const body = el('div', { class: 'prefs-body' });
  const panes = new Map<SettingsSection, HTMLElement>();

  /** A setting with what it does said under it. */
  const item = (control: HTMLElement, hint?: string) =>
    el('div', { class: 'prefs-item' }, control, hint ? el('div', { class: 'prefs-hint muted sm' }, hint) : null);
  const row = (label: string, control: HTMLElement) => el('div', { class: 'form-row' }, el('label', {}, label), control);
  const pane = (...items: HTMLElement[]) => el('div', { class: 'prefs-pane' }, ...items);

  const general = () => {
    const lang = select<Lang>([{ value: 'ru', label: 'Русский' }, { value: 'en', label: 'English' }], getLang(), v => {
      setLang(v);
      app.relocalize();
      build();
      ai?.refresh(true);
    });
    const items = [item(row(t('prefs.language'), lang))];
    // (the place for the theme)
    // the desktop app's: updates come only to it, and only the installed Windows app registers itself for PSD files
    // (the portable version registers nothing in the system)
    if (inTauri()) items.push(item(checkbox(t('cmd.autoUpdate'), autoUpdateOn(), setAutoUpdate), t('prefs.autoUpdateHint')));
    if (windowsDesktop() && !isPortable()) {
      const psd = el('button', { class: 'btn sm', type: 'button' }, t('cmd.psdAssoc'));
      psd.addEventListener('click', async () => {
        try { await associatePsd(); toast(t('app.psdAssocDone'), 'info', 6000); }
        catch (e: any) { toast(`${t('app.error')}: ${e?.message || e}`, 'error', 5000); }
      });
      items.push(item(el('div', {}, psd), t('prefs.psdHint')));
    }
    return pane(...items);
  };

  const workspace = () => {
    const over = checkbox(t('prefs.overscroll'), app.settings.overscroll === true, v => {
      app.settings.overscroll = v;
      app.saveSettings();
      viewLimitsChanged();
    });
    const wheel = select<'scroll' | 'zoom'>([
      { value: 'scroll', label: t('prefs.wheelScroll') },
      { value: 'zoom', label: t('prefs.wheelZoom') },
    ], app.settings.wheel === 'zoom' ? 'zoom' : 'scroll', v => { app.settings.wheel = v; app.saveSettings(); });
    return pane(item(over, t('prefs.overscrollHint')), item(row(t('prefs.wheel'), wheel), t('prefs.wheelHint')));
  };

  const performance = () => {
    // (the steps beyond a lowered number go when the window closes: a number typed by mistake or a slider passing
    // through a low value takes none away)
    const steps = numberField({
      value: app.settings.historySteps ?? HISTORY_STEPS.def, min: HISTORY_STEPS.min, max: HISTORY_STEPS.max, step: 1, width: 40,
      onChange: (v, final) => {
        if (!final) return;
        app.settings.historySteps = v;
        app.saveSettings();
        setHistoryLimit(v);
      },
    });
    const gpu = checkbox(t('prefs.gpu'), app.settings.gpu !== false, v => {
      app.settings.gpu = v;
      app.saveSettings();
      setGpuAllowed(v);
      // (the AI section says where its models run)
      ai?.refresh();
    });
    return pane(item(row(t('prefs.history'), steps), t('prefs.historyHint')), item(gpu, t('prefs.gpuHint')));
  };

  const show = (id: SettingsSection) => {
    section = id;
    nav.querySelectorAll<HTMLElement>('.prefs-link').forEach(b => b.classList.toggle('on', b.dataset.id === id));
    if (id === 'ai' && !ai) {
      ai = aiSettingsPane(o.aiTab);
      aiHost.append(ai.el);
      // opened for a missing API key: its field takes the focus
      if (o.aiTab === 'cloud') { const f = ai.keyField; setTimeout(() => f.focus(), 30); }
    }
    for (const [k, p] of panes) p.style.display = k === id ? '' : 'none';
  };

  /** Drawn anew in the current language and with the current values (the AI section is kept: it may be downloading). */
  const build = () => {
    panes.clear();
    panes.set('general', general());
    panes.set('workspace', workspace());
    panes.set('performance', performance());
    panes.set('ai', aiHost);
    nav.innerHTML = '';
    for (const id of SECTIONS) {
      const b = el('button', { class: 'prefs-link', type: 'button', 'data-id': id }, t('prefs.' + id));
      b.addEventListener('click', () => show(id));
      nav.append(b);
    }
    body.replaceChildren(...SECTIONS.map(id => panes.get(id)!));
    show(section);
  };
  build();

  const reset = el('button', { class: 'btn', type: 'button' }, t('prefs.reset'));
  reset.addEventListener('click', async () => {
    if (!(await confirmDialog(t('prefs.resetAsk'), t('adj.reset')))) return;
    resetAllSettings();
    build();
    ai?.refresh(true);
    toast(t('prefs.resetDone'), 'info', 2500);
  });

  const closed = () => {
    isOpen = false;
    ai?.close();
    // fewer steps allowed: the open pictures keep only as many (the current state always stays)
    for (const d of app.docs) d.history.limit();
    app.update('history', 'options');
    o.onClose?.();
  };
  openDialog({
    title: t('prefs.title'), body: el('div', { class: 'prefs' }, nav, body), width: 640,
    // (no Close: ×, Esc and Enter close it, as the other information windows; Reset stays in the footer)
    okLabel: null, cancelLabel: null, extraButtons: [reset], posKey: 'settings', autoFocus: false,
    onOk: closed, onCancel: closed,
  });
}

/**
 * The limits of moving the picture changed (Scroll past image edges turned off): each picture is brought back
 * within them, the one shown at once, the others when they are shown again (relaid out as for another pane size).
 */
function viewLimitsChanged() {
  for (const d of app.docs) d.viewW = 0;
  app.update('view', 'overlay');
}

/**
 * Settings as after installation. Kept: the cloud API keys, the saved presets (Adjust's and the crop's), the
 * downloaded AI models, the recent colours, the recent files and the record of cloud spending (they are the user's,
 * not settings).
 * Reset: the options of every tool, the colours, the remembered values of the windows, the view's toggles
 * (rulers, guides, snapping), this window's settings, the language, and where windows and panels were put.
 */
function resetAllSettings() {
  const s = app.settings;
  const kept: Record<string, unknown> = {};
  for (const k of ['adjustPresets', 'cropPresets']) if (s[k] !== undefined) kept[k] = s[k];
  if (s.ai?.stabilityKey || s.ai?.topazKey) kept.ai = { stabilityKey: s.ai.stabilityKey, topazKey: s.ai.topazKey };
  app.settings = kept;
  const fresh = new Map(createTools().map(tl => [tl.id, tl.o]));
  for (const tl of app.tools) {
    const o = fresh.get(tl.id);
    if (!o) continue;
    for (const k of Object.keys(tl.o)) delete tl.o[k];
    Object.assign(tl.o, o);
  }
  app.fg = { ...BLACK };
  app.bg = { ...WHITE };
  setGpuAllowed(true);
  setHistoryLimit(HISTORY_STEPS.def);
  app.saveSettings();
  resetDialogPositions();
  resetPanelLayout();
  resetLang();
  // (the rulers are off, and the picture moves only within the usual limits: each one laid out anew)
  for (const d of app.docs) d.viewW = 0;
  app.relocalize();
}
