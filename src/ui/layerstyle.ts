import { app } from '../app';
import { el } from '../core/util';
import { t } from '../i18n';
import { Layer, LayerEffects, BLEND_MODES, BlendMode, FX_KINDS, FxKind, FxBase, FxGradient, GradientStyle, OuterGlowFx, InnerGlowFx, MULTI_KINDS, MAX_OF_KIND, fxOf, defaultEffects, keptGradient, removeEffect } from '../core/layer';
import { RGB } from '../core/color';
import { openDialog } from './dialog';
import { select, checkbox, colorSwatch, iconButton } from './controls';
import { sliderRow } from './adjustdialogs';
import { gradientEditor } from './gradienteditor';
import { GRADIENT_STYLES } from '../core/gradient';

type Section = 'blending' | FxKind;
const GRADIENT_LABEL: Record<GradientStyle, string> = { linear: 'opt.linear', radial: 'opt.radial', angle: 'fx.angleGradient', reflected: 'fx.reflected', diamond: 'fx.diamond' };
const SECTIONS: Section[] = ['blending', ...FX_KINDS];

/**
 * Layer → Layer Style… dialog with live preview. `start`, `index`: the effect shown first (of the kinds a layer can
 * have several of, which one: 0 is the top one).
 */
export function layerStyleDialog(start: Section = 'blending', index = 0) {
  const d = app.doc;
  const l = d?.active;
  if (!d || !l) return;
  const before = { fx: JSON.stringify(l.effects), blend: l.blend, opacity: l.opacity, fill: l.fillOpacity };
  const fx: LayerEffects = l.effects;
  // effects all turned off with the eye of their «Effects» row in the Layers panel are turned on, so that what is set
  // here is seen; Cancel turns them off again (with the rest of the style as it was), OK keeps them on
  if (fx.disabled) { delete fx.disabled; l.touch(); app.update('canvas', 'layers'); }
  let current: Section = start;
  let at = start === 'blending' ? 0 : Math.min(index, fxOf(fx, start).length - 1);
  const changed = () => { l.touch(); app.update('canvas'); };

  const list = el('div', { class: 'ls-list' });
  const pane = el('div', { class: 'ls-pane' });
  const show = (s: Section, i: number) => { current = s; at = i; renderList(); renderPane(); };

  const renderList = () => {
    list.innerHTML = '';
    for (const s of SECTIONS) {
      const items: (FxBase | null)[] = s === 'blending' ? [null] : fxOf(fx, s);
      items.forEach((f, i) => {
        const row = el('div', { class: 'ls-item' + (s === current && i === at ? ' on' : '') });
        if (f) {
          // (turned off here it is gone from the Layers panel's list too, unlike with its eye there)
          const box = checkbox('', f.enabled, v => { f.enabled = v; delete f._hidden; changed(); show(s, i); });
          box.addEventListener('click', e => e.stopPropagation());
          row.append(box);
        } else row.append(el('span', { class: 'ls-spacer' }));
        row.append(el('span', { class: 'ls-name' }, t('fx.' + s)));
        if (f && MULTI_KINDS.includes(s as FxKind)) {
          const own = fx[s as FxKind] as FxBase[];
          // another one of the kind, with the same settings, right below this one: the original stays in place and in
          // its state, the copy starts enabled and chosen
          const add = iconButton('plus', t('fx.add'), e => {
            e.stopPropagation();
            const copy: FxBase = JSON.parse(JSON.stringify(f));
            copy.enabled = true; delete copy._hidden;
            own.splice(i + 1, 0, copy);
            changed(); show(s, i + 1);
          }, 'ls-act');
          add.disabled = own.length >= MAX_OF_KIND;
          row.append(add);
          if (own.length > 1) {
            row.append(iconButton('trash', t('fx.remove'), e => {
              e.stopPropagation();
              // (as the cross of its row in the Layers panel)
              removeEffect(fx, s as FxKind, i);
              changed(); show(s, Math.min(i, own.length - 1));
            }, 'ls-act'));
          }
        }
        row.addEventListener('click', () => {
          if (f && !f.enabled) { f.enabled = true; delete f._hidden; changed(); }
          show(s, i);
        });
        list.append(row);
      });
    }
  };

  const slider = (label: string, obj: any, key: string, min: number, max: number, unit = '', scale = 1) =>
    sliderRow({ key, label, min, max, def: Math.round(obj[key] * scale), unit }, Math.round(obj[key] * scale * 10) / 10, v => { obj[key] = v / scale; changed(); });
  const colorRow = (label: string, obj: any, key: string) =>
    el('div', { class: 'form-row' }, el('label', {}, label), colorSwatch(obj[key] as RGB, label, c => { obj[key] = c; changed(); }));
  /**
   * A glow's color. A glow drawn with a gradient in the PSD it came from is shown in one color, and says so: the
   * gradient is kept for the file until a color is picked here, which makes the glow one of that color.
   */
  const glowColorRows = (s: OuterGlowFx | InnerGlowFx) => [
    el('div', { class: 'form-row' }, el('label', {}, t('dlg.color')), colorSwatch(s.color, t('dlg.color'), c => {
      const had = !!s.fileGradient;
      s.color = c; delete s.fileGradient; changed();
      if (had) renderPane();
    })),
    ...(keptGradient(s) ? [el('div', { class: 'form-row' }, el('label', {}), el('span', { class: 'muted sm ls-note' }, t('fx.glowGradient')))] : []),
  ];
  const blendRow = (obj: any, key: string, label = t('fx.blendMode')) =>
    el('div', { class: 'form-row' }, el('label', {}, label),
      select(BLEND_MODES.map(m => ({ value: m as BlendMode, label: m === '-' ? '-' : t('blend.' + m) })), obj[key], v => { obj[key] = v; changed(); }));
  const choice = (label: string, obj: any, key: string, options: [string, string][]) =>
    el('div', { class: 'form-row' }, el('label', {}, label),
      select(options.map(([value, text]) => ({ value, label: t(text) })), obj[key], v => { obj[key] = v; changed(); }));
  const technique = (obj: any) => choice(t('fx.technique'), obj, 'technique', [['softer', 'fx.softer'], ['precise', 'fx.precise']]);
  /** A gradient's colors and opacity, reversed or not, its style, angle and scale. */
  const gradientRows = (g: FxGradient) => [
    el('div', { class: 'form-row grad-form' }, el('label', {}, t('fx.gradient')), gradientEditor(g, changed)),
    el('div', { class: 'form-row' }, el('label', {}, t('opt.style')),
      select(GRADIENT_STYLES.map(v => ({ value: v, label: t(GRADIENT_LABEL[v]) })), g.type, v => { g.type = v; changed(); }),
      checkbox(t('opt.reverse'), g.reverse, v => { g.reverse = v; changed(); })),
    slider(t('opt.angle'), g, 'angle', -180, 180, '°'), slider(t('dlg.scale'), g, 'scale', 10, 150, '%'),
  ];

  const renderPane = () => {
    pane.innerHTML = '';
    pane.append(el('div', { class: 'adj-section' }, t('fx.' + current)));
    if (current === 'blending') {
      const modes = BLEND_MODES.map(m => ({ value: m as BlendMode, label: m === '-' ? '-' : t('blend.' + m) }));
      if (l.isGroup) modes.unshift({ value: 'pass-through', label: t('blend.pass-through') });
      pane.append(
        el('div', { class: 'form-row' }, el('label', {}, t('fx.blendMode')), select(modes, l.blend, v => { l.blend = v; changed(); })),
        sliderRow({ key: 'op', label: t('opt.opacity'), min: 0, max: 100, def: 100, unit: '%' }, Math.round(l.opacity * 100), v => { l.opacity = v / 100; changed(); }),
      );
      // (a group has no pixels of its own)
      if (!l.isGroup) {
        const fill = sliderRow({ key: 'fill', label: t('fx.fillOpacity'), min: 0, max: 100, def: 100, unit: '%' }, Math.round(l.fillOpacity * 100), v => { l.fillOpacity = v / 100; changed(); });
        fill.title = t('fx.fillHint');
        pane.append(fill);
      }
    } else if (current === 'dropShadow') {
      const s = fx.dropShadow[at];
      pane.append(blendRow(s, 'blend'), colorRow(t('dlg.color'), s, 'color'),
        slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100), slider(t('opt.angle'), s, 'angle', -180, 180, '°'),
        slider(t('fx.distance'), s, 'distance', 0, 300, ' px'), slider(t('fx.spread'), s, 'spread', 0, 100, '%'), slider(t('opt.size'), s, 'size', 0, 250, ' px'),
        el('div', { class: 'form-row' }, el('label', {}), checkbox(t('fx.knockout'), s.knockout, v => { s.knockout = v; changed(); })));
    } else if (current === 'innerShadow') {
      const s = fx.innerShadow[at];
      pane.append(blendRow(s, 'blend'), colorRow(t('dlg.color'), s, 'color'),
        slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100), slider(t('opt.angle'), s, 'angle', -180, 180, '°'),
        slider(t('fx.distance'), s, 'distance', 0, 300, ' px'), slider(t('fx.choke'), s, 'choke', 0, 100, '%'), slider(t('opt.size'), s, 'size', 0, 250, ' px'));
    } else if (current === 'outerGlow') {
      const s = fx.outerGlow;
      pane.append(blendRow(s, 'blend'), slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100), ...glowColorRows(s),
        technique(s), slider(t('fx.spread'), s, 'spread', 0, 100, '%'), slider(t('opt.size'), s, 'size', 0, 250, ' px'),
        slider(t('fx.range'), s, 'range', 1, 100, '%'));
    } else if (current === 'innerGlow') {
      const s = fx.innerGlow;
      pane.append(blendRow(s, 'blend'), slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100), ...glowColorRows(s),
        technique(s), choice(t('fx.source'), s, 'source', [['center', 'fx.center'], ['edge', 'fx.edge']]),
        slider(t('fx.choke'), s, 'choke', 0, 100, '%'), slider(t('opt.size'), s, 'size', 0, 250, ' px'),
        slider(t('fx.range'), s, 'range', 1, 100, '%'));
    } else if (current === 'stroke') {
      const s = fx.stroke[at];
      pane.append(blendRow(s, 'blend'), slider(t('opt.size'), s, 'size', 1, 250, ' px'),
        el('div', { class: 'form-row' }, el('label', {}, t('dlg.position')),
          select([{ value: 'outside', label: t('dlg.pos.outside') }, { value: 'inside', label: t('dlg.pos.inside') }, { value: 'center', label: t('dlg.pos.center') }], s.position, v => { s.position = v as any; changed(); })),
        slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100),
        el('div', { class: 'form-row' }, el('label', {}, t('fx.fillType')),
          select([{ value: 'color', label: t('dlg.color') }, { value: 'gradient', label: t('fx.gradient') }], s.fill, v => { s.fill = v; changed(); renderPane(); })),
        ...(s.fill === 'gradient' ? gradientRows(s.gradient) : [colorRow(t('dlg.color'), s, 'color')]));
    } else if (current === 'satin') {
      const s = fx.satin;
      pane.append(blendRow(s, 'blend'), colorRow(t('dlg.color'), s, 'color'),
        slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100), slider(t('opt.angle'), s, 'angle', -180, 180, '°'),
        slider(t('fx.distance'), s, 'distance', 1, 250, ' px'), slider(t('opt.size'), s, 'size', 0, 250, ' px'),
        el('div', { class: 'form-row' }, el('label', {}), checkbox(t('fx.invert'), s.invert, v => { s.invert = v; changed(); })));
    } else if (current === 'bevel') {
      const s = fx.bevel;
      pane.append(
        el('div', { class: 'form-row' }, el('label', {}, t('opt.style')),
          select([{ value: 'inner', label: t('fx.inner') }, { value: 'outer', label: t('fx.outer') }, { value: 'emboss', label: t('fx.emboss') }, { value: 'pillow', label: t('fx.pillow') }], s.style, v => { s.style = v as any; changed(); })),
        slider(t('fx.depth'), s, 'depth', 1, 1000, '%'),
        el('div', { class: 'form-row' }, el('label', {}, t('fx.direction')),
          select([{ value: 'up', label: t('fx.up') }, { value: 'down', label: t('fx.down') }], s.direction, v => { s.direction = v as any; changed(); })),
        slider(t('opt.size'), s, 'size', 0, 250, ' px'), slider(t('fx.soften'), s, 'soften', 0, 16, ' px'),
        slider(t('opt.angle'), s, 'angle', -180, 180, '°'), slider(t('fx.altitude'), s, 'altitude', 0, 90, '°'),
        blendRow(s, 'highlightBlend', t('fx.highlightMode')), colorRow(t('fx.highlight'), s, 'highlightColor'),
        slider(t('fx.highlightOpacity'), s, 'highlightOpacity', 0, 100, '%', 100),
        blendRow(s, 'shadowBlend', t('fx.shadowMode')), colorRow(t('fx.shadow'), s, 'shadowColor'),
        slider(t('fx.shadowOpacity'), s, 'shadowOpacity', 0, 100, '%', 100));
    } else if (current === 'colorOverlay') {
      const s = fx.colorOverlay[at];
      pane.append(blendRow(s, 'blend'), colorRow(t('dlg.color'), s, 'color'), slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100));
    } else if (current === 'gradientOverlay') {
      const s = fx.gradientOverlay[at];
      pane.append(blendRow(s, 'blend'), slider(t('opt.opacity'), s, 'opacity', 0, 100, '%', 100), ...gradientRows(s));
    }
  };

  renderList();
  renderPane();
  const reset = el('button', { class: 'btn sm' }, t('fx.clear'));
  reset.addEventListener('click', () => { Object.assign(fx, defaultEffects()); l.fillOpacity = 1; changed(); show(current, 0); });
  openDialog({
    title: t('cmd.layerStyle') + ' — ' + l.name, body: el('div', { class: 'ls' }, list, pane), width: 640, side: true,
    // (one place for the window, whichever layer it is for: by its title, each layer's had its own)
    posKey: 'layerStyle',
    extraButtons: [reset],
    onOk: () => {
      if (JSON.stringify(l.effects) !== before.fx || l.blend !== before.blend || l.opacity !== before.opacity || l.fillOpacity !== before.fill) app.commit('cmd.layerStyle', d);
      app.update('layers');
    },
    onCancel: () => { l.effects = JSON.parse(before.fx); l.blend = before.blend; l.opacity = before.opacity; l.fillOpacity = before.fill; changed(); app.update('layers'); },
  });
}

/** No effects, and the layer's pixels fully opaque again under them. */
export function clearLayerStyle(l: Layer) { l.effects = defaultEffects(); l.fillOpacity = 1; l.touch(); }
