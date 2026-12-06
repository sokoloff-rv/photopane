import { RGB } from './color';
import { createCanvas, ctx2d, Rect } from './util';

/*
 * Gradients of layer styles (gradient overlay, gradient stroke): color stops and opacity stops apart, as PSD files keep
 * them, drawn over a shape's bounds in one of five styles.
 */

/** `mid`: the midpoint between this stop and its neighbour as files keep it (kept for them; drawn halfway). */
export interface GradientStop { color: RGB; pos: number; mid?: number }
export interface OpacityStop { opacity: number; pos: number; mid?: number }
export type GradientStyle = 'linear' | 'radial' | 'angle' | 'reflected' | 'diamond';
export const GRADIENT_STYLES: GradientStyle[] = ['linear', 'radial', 'angle', 'reflected', 'diamond'];

/** A gradient's colors and opacity: what the gradient editor changes. */
export interface GradientDef { stops: GradientStop[]; alpha: OpacityStop[] }

/** The opacity stops of a gradient that is opaque throughout. */
export const opaque = (): OpacityStop[] => [{ opacity: 1, pos: 0 }, { opacity: 1, pos: 1 }];

/** A value along stops (sorted by pos) at t: the nearest one's before the first and after the last, mixed between. */
function along<S extends { pos: number }>(stops: S[], t: number, get: (s: S) => number[]): number[] {
  if (!stops.length) return [];
  if (t <= stops[0].pos) return get(stops[0]);
  for (let i = 1; i < stops.length; i++) {
    const b = stops[i];
    if (t <= b.pos) {
      const a = stops[i - 1];
      const k = b.pos > a.pos ? (t - a.pos) / (b.pos - a.pos) : 1;
      const va = get(a), vb = get(b);
      return va.map((v, j) => v + (vb[j] - v) * k);
    }
  }
  return get(stops[stops.length - 1]);
}

const sorted = <S extends { pos: number }>(s: S[]) => [...s].sort((p, q) => p.pos - q.pos);

/** The gradient's color and opacity at t (0..1): r, g, b 0..255, a 0..1. Color and opacity are mixed apart. */
export function gradientAt(g: GradientDef, t: number): [number, number, number, number] {
  const [r, gg, b] = along(sorted(g.stops), t, s => [s.color.r, s.color.g, s.color.b]);
  const [a] = g.alpha.length ? along(sorted(g.alpha), t, s => [s.opacity]) : [1];
  return [r, gg, b, a];
}

/** The gradient at N points from 0 to 1, as RGBA bytes (reversed: from 1 to 0). */
export function gradientLut(g: GradientDef, reverse = false, N = 1024): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(N * 4);
  const cs = sorted(g.stops), os = sorted(g.alpha);
  const view: GradientDef = { stops: cs, alpha: os };
  for (let i = 0; i < N; i++) {
    const t = i / (N - 1);
    const [r, gg, b, a] = gradientAt(view, reverse ? 1 - t : t);
    lut[i * 4] = r; lut[i * 4 + 1] = gg; lut[i * 4 + 2] = b; lut[i * 4 + 3] = a * 255;
  }
  return lut;
}

/** How a gradient lies over a shape: its style, angle (degrees), scale (%), reversed or not. */
export interface GradientLayout { type: GradientStyle; angle: number; scale: number; reverse: boolean }

/**
 * A gradient drawn over a w × h area in the given style, aligned to `bounds` (those of the shape's content): linear
 * and reflected along the angle across the bounds, radial and diamond out of their middle, angle around it.
 */
export function gradientCanvas(g: GradientDef & GradientLayout, bounds: Rect, w: number, h: number): HTMLCanvasElement {
  const N = 1024;
  const lut = gradientLut(g, g.reverse, N);
  const c = createCanvas(w, h), cg = ctx2d(c);
  const img = cg.createImageData(w, h), d = img.data;
  const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2;
  const a = (g.angle * Math.PI) / 180, ux = Math.cos(a), uy = -Math.sin(a);
  const k = Math.max(0.01, g.scale / 100);
  // half the bounds' extent along the angle; the radius of radial and diamond gradients
  const L = Math.max(0.5, ((Math.abs(bounds.w * ux) + Math.abs(bounds.h * uy)) / 2) * k);
  const R = Math.max(0.5, (Math.max(bounds.w, bounds.h) / 2) * k);
  const type = g.type;
  for (let y = 0, j = 0; y < h; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < w; x++, j += 4) {
      const dx = x + 0.5 - cx;
      const along = dx * ux + dy * uy;
      let t: number;
      if (type === 'linear') t = along / (2 * L) + 0.5;
      else if (type === 'reflected') t = Math.abs(along) / L;
      else if (type === 'radial') t = Math.hypot(dx, dy) / R;
      else if (type === 'diamond') t = (Math.abs(along) + Math.abs(dy * ux - dx * uy)) / R;
      else {
        // angle: around the middle, from the gradient's angle counterclockwise
        let ang = Math.atan2(-dy, dx) - a;
        ang %= Math.PI * 2;
        if (ang < 0) ang += Math.PI * 2;
        t = ang / (Math.PI * 2);
      }
      const i = Math.round(Math.min(1, Math.max(0, t)) * (N - 1)) * 4;
      d[j] = lut[i]; d[j + 1] = lut[i + 1]; d[j + 2] = lut[i + 2]; d[j + 3] = lut[i + 3];
    }
  }
  cg.putImageData(img, 0, 0);
  return c;
}
