/**
 * The interface's colours (Edit → Settings → General → Theme): dark (the default), grey, light grey or light; the
 * system's light or dark mode does not change them. The colours are the CSS variables of styles.css, switched by
 * `data-theme` on <html> (none: dark). index.html sets the attribute from the same key before the first paint, so a
 * light window never starts dark.
 */
export type Theme = 'dark' | 'grey' | 'lightgrey' | 'light';

/** In the order of Settings → General → Theme. */
export const THEMES: readonly Theme[] = ['dark', 'grey', 'lightgrey', 'light'];
const KEY = 'pp.theme';

const read = (): Theme => {
  let v: string | null = null;
  try { v = localStorage.getItem(KEY); } catch {}
  return THEMES.includes(v as Theme) ? (v as Theme) : 'dark';
};

let theme: Theme = read();
const listeners = new Set<() => void>();
/** The variables read for canvases since the theme last changed. */
let colors: Record<string, string> = {};

export const getTheme = (): Theme => theme;

function apply() {
  const root = document.documentElement;
  if (theme === 'dark') delete root.dataset.theme; else root.dataset.theme = theme;
  // (the first paint's hint, see index.html; the stylesheet's color-scheme decides from then on)
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme === 'light' || theme === 'lightgrey' ? 'light' : 'dark');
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

/** Called each time the colours change (another theme is chosen). */
export function onThemeChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** A variable of the theme (`--text`, `--raised`…) for what is drawn on a canvas. */
export function themeColor(name: string): string {
  return colors[name] ??= getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** The theme's ink (white on the dark and grey themes, black on the light grey and light ones) at this opacity. */
export const ink = (alpha: number) => `rgba(${themeColor('--ink-rgb')}, ${alpha})`;

apply();
