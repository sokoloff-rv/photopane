/**
 * The transparency grid: the squares under the transparent parts of the picture on the canvas, in the Navigator and in
 * the Layers panel's thumbnails. Edit → Settings → Workspace → Transparency grid chooses its tone: light (the default),
 * medium or dark, where white or light content stands out. The interface's theme does not change it, and it is only
 * ever drawn on screen, never into the picture or a saved file. Kept in app.settings.checker (none: light).
 */
import { app } from '../app';

export type CheckerTone = 'light' | 'medium' | 'dark';

/** In the order of Settings → Workspace → Transparency grid. */
export const CHECKER_TONES: readonly CheckerTone[] = ['light', 'medium', 'dark'];

/** Each tone's two greys, the lighter first: the same small difference between them, at three levels. */
const COLORS: Record<CheckerTone, readonly [string, string]> = {
  light: ['#ffffff', '#e6e6e6'],
  medium: ['#a0a0a0', '#8c8c8c'],
  dark: ['#3a3a3a', '#2c2c2c'],
};

export function checkerTone(): CheckerTone {
  const v = app?.settings?.checker;
  return CHECKER_TONES.includes(v) ? v : 'light';
}

/** Another tone chosen: kept, and drawn at once wherever the grid is shown. */
export function setCheckerTone(v: CheckerTone) {
  if (v === 'light') delete app.settings.checker; else app.settings.checker = v;
  app.saveSettings();
  app.update('view', 'layers');
}

export const checkerColors = (tone: CheckerTone = checkerTone()) => COLORS[tone];

const patterns = new Map<string, CanvasPattern>();

/**
 * The grid of the chosen tone as a fill, squares of `size` (in the context's units) from its origin; the darker grey
 * in the top left square.
 */
export function checkerPattern(g: CanvasRenderingContext2D, size: number): CanvasPattern {
  const tone = checkerTone(), key = tone + size;
  let p = patterns.get(key);
  if (!p) {
    const [a, b] = COLORS[tone];
    const c = document.createElement('canvas');
    c.width = c.height = size * 2;
    const cg = c.getContext('2d')!;
    cg.fillStyle = a; cg.fillRect(0, 0, size * 2, size * 2);
    cg.fillStyle = b; cg.fillRect(0, 0, size, size); cg.fillRect(size, size, size, size);
    p = g.createPattern(c, 'repeat')!;
    patterns.set(key, p);
  }
  return p;
}
