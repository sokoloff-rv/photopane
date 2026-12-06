/**
 * The interface's text size (Edit → Settings → General → Text size): normal (the default), large or extra large. Every
 * text of the interface grows with it (menus, panels, tabs, the options bar, windows, tooltips, Learn), and so do the
 * rows, fields and buttons that hold a line of text; the tool icons, the picture and what is drawn over it do not.
 * The sizes are the CSS variables of styles.css (--text-d, --line-d, --text-k), switched by `data-text-size` on <html>
 * (none: normal). Kept under its own key, as the theme: index.html sets the attribute from it before the first paint.
 */
export type TextSize = 'normal' | 'large' | 'xlarge';

/** In the order of Settings → General → Text size. */
export const TEXT_SIZES: readonly TextSize[] = ['normal', 'large', 'xlarge'];
const KEY = 'pp.textSize';

/** What is kept, or normal for anything else (nothing kept, a value of another version, storage refused). */
export function readTextSize(stored: string | null): TextSize {
  return TEXT_SIZES.includes(stored as TextSize) ? (stored as TextSize) : 'normal';
}

const read = (): TextSize => {
  let v: string | null = null;
  try { v = localStorage.getItem(KEY); } catch {}
  return readTextSize(v);
};

let size: TextSize = read();

export const getTextSize = (): TextSize => size;

function apply() {
  const root = document.documentElement;
  if (size === 'normal') delete root.dataset.textSize; else root.dataset.textSize = size;
}

/** Another size chosen: applied at once (the bars and panels are laid out anew by their resize observers) and kept. */
export function setTextSize(v: TextSize) {
  size = readTextSize(v);
  try { if (size === 'normal') localStorage.removeItem(KEY); else localStorage.setItem(KEY, size); } catch {}
  apply();
}

/** Settings → Reset All Settings: the normal size. */
export const resetTextSize = () => setTextSize('normal');

apply();
