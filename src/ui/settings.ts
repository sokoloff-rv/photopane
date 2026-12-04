/**
 * Edit → Settings (Ctrl+K): the editor's own settings, in one list under group headings. Each one applies at once
 * and is kept with the others (app.settings in localStorage; the language under its own key). The last group is
 * the AI settings (local models, cloud services); a missing API key opens the window on its field.
 */
import { app } from '../app';
import { el, setGpuAllowed } from '../core/util';
import { BLACK, WHITE } from '../core/color';
import { HISTORY_STEPS, setHistoryLimit } from '../core/history';
import { t, getLang, setLang, resetLang, Lang } from '../i18n';
import { openDialog, confirmDialog, toast, resetDialogPositions } from './dialog';
import { resetPanelLayout } from './panels/panel';
import { checkbox, select, numberField } from './controls';
import { aiSettingsPane } from './aidialogs';
import type { Service } from '../ai/cloud';
import { inTauri, windowsDesktop, isPortable, associatePsd } from '../io/desktop';
import { autoUpdateOn, setAutoUpdate } from '../io/updater';
import { createTools } from '../tools';
import { getTheme, setTheme, resetTheme, Theme } from './theme';

let isOpen = false;

/**
 * `key`: opened for that service's missing API key (scrolled to the cloud services, its field focused);
 * `onClose`: once it closes.
 */
export function settingsDialog(o: { key?: Service; onClose?: () => void } = {}) {
  if (isOpen) return;
  isOpen = true;
  // (made once: it may be downloading while the rest is drawn anew)
  const ai = aiSettingsPane();
  const aiHead = el('div', { class: 'prefs-head' });
  const body = el('div', { class: 'prefs' });

  const row = (label: string, control: HTMLElement) => el('div', { class: 'form-row' }, el('label', {}, label), control);
  const group = (title: string, ...items: (HTMLElement | null)[]) =>
    el('section', { class: 'prefs-group' }, el('div', { class: 'prefs-head' }, title), ...items);

  const general = () => {
    const lang = select<Lang>([{ value: 'ru', label: 'Русский' }, { value: 'en', label: 'English' }], getLang(), v => {
      setLang(v);
      app.relocalize();
      build();
      ai.refresh(true);
    });
    const theme = select<Theme>([
      { value: 'dark', label: t('prefs.theme.dark') }, { value: 'grey', label: t('prefs.theme.grey') },
      { value: 'light', label: t('prefs.theme.light') }, { value: 'system', label: t('prefs.theme.system') },
    ], getTheme(), setTheme);
    // the desktop app's: updates come only to it, and only the installed Windows app registers itself for PSD files
    // (the portable version registers nothing in the system)
    let psd: HTMLElement | null = null;
    if (windowsDesktop() && !isPortable()) {
      const b = el('button', { class: 'btn sm', type: 'button' }, t('cmd.psdAssoc'));
      b.addEventListener('click', async () => {
        try { await associatePsd(); toast(t('app.psdAssocDone'), 'info', 6000); }
        catch (e: any) { toast(`${t('app.error')}: ${e?.message || e}`, 'error', 5000); }
      });
      psd = el('div', {}, b);
    }
    return group(t('prefs.general'),
      row(t('prefs.language'), lang),
      row(t('prefs.theme'), theme),
      inTauri() ? checkbox(t('cmd.autoUpdate'), autoUpdateOn(), setAutoUpdate) : null,
      psd);
  };

  const workspace = () => {
    const over = checkbox(t('prefs.overscroll'), app.settings.overscroll === true, v => {
      app.settings.overscroll = v;
      app.saveSettings();
      viewLimitsChanged();
    });
    const wheel = checkbox(t('prefs.wheelZoom'), app.settings.wheelZoom === true, v => {
      if (v) app.settings.wheelZoom = true; else delete app.settings.wheelZoom;
      app.saveSettings();
    });
    return group(t('prefs.workspace'), over, wheel);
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
      // (the AI group says where its models run)
      ai.refresh();
    });
    return group(t('prefs.performance'), row(t('prefs.history'), steps), gpu);
  };

  const aiGroup = el('section', { class: 'prefs-group' }, aiHead, ai.el);
  /** Drawn anew in the current language and with the current values (the AI group is kept: it may be downloading). */
  const build = () => {
    aiHead.textContent = t('prefs.ai');
    const top = body.scrollTop;
    body.replaceChildren(general(), workspace(), performance(), aiGroup);
    body.scrollTop = top;
  };
  build();

  // the balances of the keys are asked for once the cloud services come into view (or the window is opened for a
  // key), not each time the window opens
  let shut = false;
  const seen = new IntersectionObserver(es => {
    if (!es.some(e => e.isIntersecting)) return;
    seen.disconnect();
    ai.loadBalances();
  }, { root: body });

  const reset = el('button', { class: 'btn', type: 'button' }, t('prefs.reset'));
  reset.addEventListener('click', async () => {
    if (!(await confirmDialog(t('prefs.resetAsk'), t('adj.reset')))) return;
    resetAllSettings();
    build();
    ai.refresh(true);
    toast(t('prefs.resetDone'), 'info', 2500);
  });

  const closed = () => {
    isOpen = false;
    shut = true;
    seen.disconnect();
    ai.close();
    // fewer steps allowed: the open pictures keep only as many (the current state always stays)
    for (const d of app.docs) d.history.limit();
    app.update('history', 'options');
    o.onClose?.();
  };
  openDialog({
    title: t('prefs.title'), body, width: 480,
    // (no Close: ×, Esc and Enter close it, as the other information windows; Reset stays in the footer)
    okLabel: null, cancelLabel: null, extraButtons: [reset], posKey: 'settings', autoFocus: false,
    onOk: closed, onCancel: closed,
  });
  if (o.key) ai.loadBalances();
  // (the cloud services are in their place once the list of models is drawn above them)
  void ai.ready.catch(e => console.error(e)).then(() => {
    if (shut) return;
    seen.observe(ai.cloud);
    // opened for a missing API key: the cloud services at the top, the key's field focused
    if (o.key) {
      // (the list is the offset parent of what is in it)
      body.scrollTop = ai.cloud.offsetTop;
      ai.keyField(o.key).focus({ preventScroll: true });
    }
  });
}

/**
 * The limits of moving the picture changed (Overscroll turned off): each picture is brought back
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
 * (rulers, guides, snapping), this window's settings, the language, the theme, and where windows and panels were put.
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
  resetTheme();
  // (the rulers are off, and the picture moves only within the usual limits: each one laid out anew)
  for (const d of app.docs) d.viewW = 0;
  app.relocalize();
}
