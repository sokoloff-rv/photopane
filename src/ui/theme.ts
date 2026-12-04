/**
 * The interface's colours (Edit → Settings → General → Theme): dark, grey or light, or the system's light or dark
 * mode. The colours are the CSS variables of styles.css, switched by `data-theme` on <html> (none: dark).
 * index.html sets the attribute from the same key before the first paint, so a light window never starts dark.
 */
export type Theme = 'dark' | 'grey' | 'light' | 'system';
/** A theme as shown: the system's resolved to light or dark. */
export type ShownTheme = Exclude<Theme, 'system'>;

const KEY = 'pp.theme';
const THEMES: Theme[] = ['dark', 'grey', 'light', 'system'];

const read = (): Theme => {
  let v: string | null = null;
  try { v = localStorage.getItem(KEY); } catch {}
  return THEMES.includes(v as Theme) ? (v as Theme) : 'dark';
};

let theme: Theme = read();
const systemLight = window.matchMedia?.('(prefers-color-scheme: light)');
const listeners = new Set<() => void>();
/** The variables read for canvases since the theme last changed. */
let colors: Record<string, string> = {};

export const getTheme = (): Theme => theme;

export function shownTheme(): ShownTheme {
  return theme === 'system' ? (systemLight?.matches ? 'light' : 'dark') : theme;
}

function apply() {
  const root = document.documentElement;
  const shown = shownTheme();
  if (shown === 'dark') delete root.dataset.theme; else root.dataset.theme = shown;
  // (the first paint's hint, see index.html; the stylesheet's color-scheme decides from then on)
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', shown === 'light' ? 'light' : 'dark');
  colors = {};
  for (const f of listeners) f();
}

export function setTheme(t: Theme) {
  theme = t;
  try { if (t === 'dark') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch {}
  apply();
}

/** Settings → Reset All Settings: the dark theme. */
export const resetTheme = () => setTheme('dark');

/** Called each time the colours change (another theme, or the system's mode while the theme follows it). */
export function onThemeChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** A variable of the theme (`--text`, `--raised`…) for what is drawn on a canvas. */
export function themeColor(name: string): string {
  return colors[name] ??= getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The theme's ink (white on the dark and grey themes, black on the light one) at this opacity. */
export const ink = (alpha: number) => `rgba(${themeColor('--ink-rgb')}, ${alpha})`;

systemLight?.addEventListener?.('change', () => { if (theme === 'system') apply(); });
apply();
