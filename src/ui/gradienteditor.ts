import { el, clamp } from '../core/util';
import { css } from '../core/color';
import { t } from '../i18n';
import { GradientDef, gradientAt, gradientLut } from '../core/gradient';
import { colorSwatch, iconButton, numberField } from './controls';

type Kind = 'color' | 'alpha';

/**
 * A gradient's colors and opacity edited on a strip: opacity stops above it, color stops below. A click above or below
 * the strip adds a stop there (with the gradient's opacity or color at that point); a stop is dragged along the strip,
 * and dragged away from it, or deleted with the bin, while its kind has more than two. The chosen stop's color or
 * opacity and its location are set under the strip.
 */
export function gradientEditor(g: GradientDef, onChange: () => void): HTMLElement {
  const bar = el('canvas', { class: 'grad-bar', width: 256, height: 1 }) as HTMLCanvasElement;
  const top = el('div', { class: 'grad-row top' }), bottom = el('div', { class: 'grad-row bottom' });
  const strip = el('div', { class: 'grad-strip', title: t('fx.gradHint') }, top, bar, bottom);
  const props = el('div', { class: 'grad-props' });
  let sel: { kind: Kind; i: number } = { kind: 'color', i: 0 };
  const list = (k: Kind): { pos: number }[] => (k === 'color' ? g.stops : g.alpha);

  const drawBar = () => {
    const bg = bar.getContext('2d')!;
    const img = bg.createImageData(256, 1);
    img.data.set(gradientLut(g, false, 256));
    bg.putImageData(img, 0, 0);
  };
  const drawStops = () => {
    top.innerHTML = ''; bottom.innerHTML = '';
    g.alpha.forEach((s, i) => {
      const v = Math.round(255 * (1 - s.opacity));
      top.append(stopMark('alpha', i, s.pos, `rgb(${v},${v},${v})`));
    });
    g.stops.forEach((s, i) => bottom.append(stopMark('color', i, s.pos, css(s.color))));
  };
  /** The strip and the stops drawn again (not the fields below, which may be being typed in). */
  const refresh = () => { drawBar(); drawStops(); onChange(); };

  const stopMark = (kind: Kind, i: number, pos: number, fill: string) => {
    const m = el('div', { class: 'grad-stop' + (sel.kind === kind && sel.i === i ? ' on' : ''), style: { left: pos * 100 + '%' } }, el('span', { style: { background: fill } }));
    m.addEventListener('pointerdown', e => {
      e.stopPropagation();
      if (e.button !== 0) return;
      e.preventDefault();
      choose(kind, i);
      drag(e, kind, i);
    });
    return m;
  };
  const posAt = (e: PointerEvent) => {
    const r = bar.getBoundingClientRect();
    return Math.round(clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1) * 1000) / 1000;
  };
  /**
   * Move a stop with the pointer; let go far above or below the strip, it is deleted (two of a kind always stay). A
   * click that moves nothing changes nothing.
   */
  const drag = (e: PointerEvent, kind: Kind, i: number) => {
    const items = list(kind), stop = items[i], y0 = e.clientY;
    let away = false;
    const move = (ev: PointerEvent) => {
      const pos = posAt(ev);
      away = items.length > 2 && Math.abs(ev.clientY - y0) > 36;
      if (pos !== stop.pos) { stop.pos = pos; refresh(); }
      strip.querySelector('.grad-stop.on')?.classList.toggle('away', away);
    };
    // (the pointer taken away by the system ends the drag too, deleting nothing)
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (away && ev.type === 'pointerup') { items.splice(items.indexOf(stop), 1); sel = { kind, i: 0 }; refresh(); } else drawStops();
      renderProps();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  /** (a value typed in a field below and not yet confirmed is taken first: the field is about to be replaced) */
  const commitTyped = () => (document.activeElement as HTMLElement | null)?.blur?.();
  const choose = (kind: Kind, i: number) => { commitTyped(); sel = { kind, i }; drawStops(); renderProps(); };
  const add = (kind: Kind, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    commitTyped();
    const pos = posAt(e), [r, gg, b, a] = gradientAt(g, pos);
    if (kind === 'color') g.stops.push({ color: { r: Math.round(r), g: Math.round(gg), b: Math.round(b) }, pos });
    else g.alpha.push({ opacity: Math.round(a * 100) / 100, pos });
    refresh();
    choose(kind, list(kind).length - 1);
    drag(e, kind, sel.i);
  };
  top.addEventListener('pointerdown', e => add('alpha', e));
  bottom.addEventListener('pointerdown', e => add('color', e));

  const renderProps = () => {
    props.innerHTML = '';
    const items = list(sel.kind);
    if (!items[sel.i]) sel.i = 0;
    if (sel.kind === 'color') {
      const s = g.stops[sel.i];
      props.append(el('span', { class: 'grad-label' }, t('dlg.color')), colorSwatch(s.color, t('dlg.color'), c => { s.color = c; refresh(); }));
    } else {
      const s = g.alpha[sel.i];
      props.append(numberField({ label: t('opt.opacity'), value: Math.round(s.opacity * 100), min: 0, max: 100, unit: '%', unitOutside: true, onChange: v => { s.opacity = v / 100; refresh(); } }));
    }
    const s = items[sel.i];
    props.append(numberField({ label: t('fx.location'), value: Math.round(s.pos * 100), min: 0, max: 100, unit: '%', unitOutside: true, onChange: v => { s.pos = v / 100; refresh(); } }));
    const del = iconButton('trash', t('fx.removeStop'), () => {
      if (items.length <= 2) return;
      items.splice(sel.i, 1);
      sel = { kind: sel.kind, i: 0 };
      refresh(); renderProps();
    });
    del.disabled = items.length <= 2;
    props.append(del);
  };

  drawBar(); drawStops(); renderProps();
  return el('div', { class: 'grad-ed' }, strip, props);
}
