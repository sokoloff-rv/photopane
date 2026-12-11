import type { Doc } from '../core/document';
import { smartLines, smartGaps } from '../core/snap';

/*
 * What is drawn while a dragged thing sticks (View → Snap): the lines it lies on and the gaps that are equal. Over
 * the picture, never into it; one screen pixel wide at any zoom. Pink, with a faint light edge so that it shows on
 * dark and on pink alike.
 */

const PINK = '#ff2d92';
const EDGE = 'rgba(255, 255, 255, 0.6)';
/** Half the length of the tick at each end of a gap's mark (screen pixels). */
const TICK = 4;
const LABEL_FONT = '600 10px system-ui, -apple-system, "Segoe UI", sans-serif';
const LABEL_H = 14;

/** A gap's width as its label shows it: whole pixels, or one decimal where it is not whole (a scaled box). */
export function gapLabel(size: number): string {
  const r = Math.round(size * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** The hints on overlay `g` (in CSS pixels, w × h) of the view showing document d. */
export function drawSnapHints(g: CanvasRenderingContext2D, d: Doc, w: number, h: number) {
  if (!smartLines.length && !smartGaps.length) return;
  const X = (x: number) => Math.round(x * d.zoom + d.panX), Y = (y: number) => Math.round(y * d.zoom + d.panY);
  g.save();
  g.lineCap = 'butt';
  g.beginPath();
  for (const l of smartLines) {
    // (a line with no ends given runs across the whole view: the Crop tool's, whose frame lies over the picture, and a guide's)
    if (l.x != null) { const sx = X(l.x) + 0.5; g.moveTo(sx, l.from == null ? 0 : Y(l.from)); g.lineTo(sx, l.to == null ? h : Y(l.to)); }
    if (l.y != null) { const sy = Y(l.y) + 0.5; g.moveTo(l.from == null ? 0 : X(l.from), sy); g.lineTo(l.to == null ? w : X(l.to), sy); }
  }
  const labels: { x: number; y: number; text: string; level: boolean }[] = [];
  for (const m of smartGaps) {
    const level = m.axis === 'x';
    const a = level ? X(m.from) : Y(m.from), b = level ? X(m.to) : Y(m.to);
    const c = (level ? Y(m.at) : X(m.at)) + 0.5;
    // (the ticks stand just inside the gap's two ends)
    const a5 = a + 0.5, b5 = Math.max(a, b - 1) + 0.5;
    if (level) { g.moveTo(a, c); g.lineTo(b, c); g.moveTo(a5, c - TICK); g.lineTo(a5, c + TICK); g.moveTo(b5, c - TICK); g.lineTo(b5, c + TICK); }
    else { g.moveTo(c, a); g.lineTo(c, b); g.moveTo(c - TICK, a5); g.lineTo(c + TICK, a5); g.moveTo(c - TICK, b5); g.lineTo(c + TICK, b5); }
    labels.push({ x: level ? (a + b) / 2 : c, y: level ? c : (a + b) / 2, text: gapLabel(m.to - m.from), level });
  }
  g.strokeStyle = EDGE; g.lineWidth = 3; g.stroke();
  g.strokeStyle = PINK; g.lineWidth = 1; g.stroke();
  // each gap's width, beside its mark: above a level one, to the right of an upright one (kept inside the view)
  g.font = LABEL_FONT;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const t of labels) {
    const tw = Math.ceil(g.measureText(t.text).width) + 8;
    let x = t.level ? t.x - tw / 2 : t.x + TICK + 3, y = t.level ? t.y - TICK - 3 - LABEL_H : t.y - LABEL_H / 2;
    x = Math.round(Math.max(2, Math.min(w - tw - 2, x))); y = Math.round(Math.max(2, Math.min(h - LABEL_H - 2, y)));
    g.beginPath();
    g.roundRect(x, y, tw, LABEL_H, 3);
    g.fillStyle = PINK; g.fill();
    g.strokeStyle = EDGE; g.lineWidth = 1; g.stroke();
    g.fillStyle = '#fff';
    g.fillText(t.text, x + tw / 2, y + LABEL_H / 2 + 0.5);
  }
  g.restore();
}
