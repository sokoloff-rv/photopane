/**
 * Edit → Settings (Ctrl+K): the editor's own settings, in one list under group headings. Each one applies at once
 * and is kept with the others (app.settings in localStorage; the language under its own key). The last group is
 * the AI settings (local models, cloud services); a missing API key opens the window on its field. Fonts: whether
 * fonts may be downloaded from Google (the answer to the question asked before the first download, fontconsent.ts).
 * Below them, Transfer Settings: the settings exported into a file and imported from one (settingstransfer.ts).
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
import { keyOf, type Service } from '../ai/cloud';
import { inTauri, windowsDesktop, isPortable, associatePsd } from '../io/desktop';
import { autoUpdateOn, setAutoUpdate } from '../io/updater';
import { createTools } from '../tools';
import { getTheme, setTheme, resetTheme, THEMES } from './theme';
import { getTextSize, setTextSize, resetTextSize, TEXT_SIZES } from './textsize';
import { CHECKER_TONES, checkerTone, setCheckerTone, checkerColors } from './checker';
import { googleConsent, setGoogleConsent } from '../core/gfonts';
import { exportSettings, importSettings } from './settingstransfer';

let isOpen = false;

/**
 * `key`: opened for that service's missing API key (scrolled to the cloud services, its field focused);
 * `show`: opened for that group (scrolled to it); `onClose`: once it closes.
 */
export function settingsDialog(o: { key?: Service; show?: 'fonts'; onClose?: () => void } = {}) {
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
      row(t('prefs.theme'), swatches(t('prefs.theme'), THEMES, {
        name: v => t('prefs.theme.' + v), get: getTheme, set: setTheme,
        // (the colour of the theme's workspace)
        background: v => `var(--canvas-${v})`,
      })),
      // (each choice's «Аа» in the size of text it gives)
      row(t('prefs.textSize'), swatches(t('prefs.textSize'), TEXT_SIZES, {
        name: v => t('prefs.textSize.' + v), get: getTextSize, set: setTextSize, text: t('prefs.textSize.sample'),
      })),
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
    const checker = swatches(t('prefs.checker'), CHECKER_TONES, {
      name: v => t('prefs.checker.' + v), get: checkerTone, set: setCheckerTone,
      // (the grid as the canvas shows it, 5 px squares, the darker one in the top left; 4 whole squares across the middle)
      background: v => {
        const [a, b] = checkerColors(v);
        return `repeating-conic-gradient(${a} 0 25%, ${b} 0 50%) 1px 1px / 10px 10px`;
      },
    });
    return group(t('prefs.workspace'), row(t('prefs.checker'), checker), over, wheel);
  };

  const fonts = () => {
    // (on: the consent to downloading from Google, as given to the question before the first download; off: the
    // refusal. Not answered yet shows as off, and nothing downloads until it is asked)
    const google = checkbox(t('prefs.googleFonts'), googleConsent() === 'yes', setGoogleConsent);
    const g = group(t('prefs.fonts'), google, el('div', { class: 'prefs-note muted sm' }, t('prefs.googleFontsNote')));
    g.classList.add('prefs-fonts');
    return g;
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

  const transfer = () => {
    const out = el('button', { class: 'btn sm', type: 'button' }, t('xfer.exportBtn'));
    out.addEventListener('click', () => void exportSettings());
    const into = el('button', { class: 'btn sm', type: 'button' }, t('xfer.importBtn'));
    into.addEventListener('click', () => void importSettings(() => {
      build();
      ai.refresh(true);
      // (the key fields show the keys the settings have now: imported, or the ones kept)
      for (const s of ['stability', 'topaz'] as Service[]) ai.keyField(s).value = keyOf(s) || '';
    }));
    const g = group(t('xfer.title'), el('div', { class: 'prefs-buttons' }, out, into),
      el('div', { class: 'prefs-note muted sm' }, t('xfer.note')));
    g.classList.add('prefs-transfer');
    return g;
  };

  const aiGroup = el('section', { class: 'prefs-group' }, aiHead, ai.el);
  /** Drawn anew in the current language and with the current values (the AI group is kept: it may be downloading). */
  const build = () => {
    aiHead.textContent = t('prefs.ai');
    const top = body.scrollTop;
    body.replaceChildren(general(), workspace(), fonts(), performance(), aiGroup, transfer());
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
    keys: swatchKey, onOk: closed, onCancel: closed,
  });
  if (o.key) ai.loadBalances();
  // (the list is the offset parent of what is in it)
  if (o.show === 'fonts') body.scrollTop = body.querySelector<HTMLElement>('.prefs-fonts')!.offsetTop;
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
 * A choice of a few as round swatches (the themes in the colours of their workspaces, the tones of the transparency
 * grid) or as small buttons with a sample of text (the text sizes), the chosen one ringed. A radio group: Tab comes to
 * the chosen swatch, a click, Space or Enter chooses one, the arrow keys the next or previous one (swatchKey).
 */
function swatches<T extends string>(label: string, values: readonly T[], o: {
  name: (v: T) => string; get: () => T; set: (v: T) => void;
  /** a round swatch of this background, or (`text`) a button with this text in the choice's size */
  background?: (v: T) => string; text?: string;
}): HTMLElement {
  const group = el('div', { class: 'pref-swatches', role: 'radiogroup', 'aria-label': label });
  const items = values.map(v => {
    const name = o.name(v);
    const b = el('button', {
      class: 'pref-swatch' + (o.text ? ' text size-' + v : ''), type: 'button', role: 'radio', title: name, 'aria-label': name,
      style: o.background ? { background: o.background(v) } : undefined,
    }, o.text ?? null);
    b.addEventListener('click', e => {
      o.set(v);
      mark();
      // a mouse click leaves no focus on the swatch (Chrome and the Windows app focus a clicked button): Enter
      // afterwards closes the window; chosen with the keyboard, the swatch keeps the focus
      if (e.detail) b.blur();
    });
    return b;
  });
  const mark = () => items.forEach((b, i) => {
    const on = values[i] === o.get();
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  mark();
  group.append(...items);
  return group;
}

/** ← → ↑ ↓ on a swatch (swatches): the one beside it is chosen (the window takes the keys before its controls). */
function swatchKey(e: KeyboardEvent): boolean {
  const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
  const b = e.target as HTMLElement;
  if (!dir || !b.matches?.('.pref-swatch')) return false;
  const all = [...b.parentElement!.children] as HTMLElement[];
  const next = all[(all.indexOf(b) + dir + all.length) % all.length];
  next.focus();
  next.click();
  return true;
}

/**
 * The limits of moving the picture changed (Workspace scrolling turned off): each picture is brought back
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
 * (rulers, guides, snapping), this window's settings, the language, the theme, the text size, where windows and
 * panels were put, and the answer about downloading fonts from Google (asked again before the next download; the
 * fonts already downloaded stay).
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
  resetTextSize();
  // (the rulers are off, and the picture moves only within the usual limits: each one laid out anew)
  for (const d of app.docs) d.viewW = 0;
  app.relocalize();
}
