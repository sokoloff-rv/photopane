/** Image → HSL Mixer and Image → Toning (both part of the adjustment chain, on the GPU). */
import { el } from '../core/util';
import { t } from '../i18n';
import { adjustDialog, sliderRow, TRACK_GREY } from './adjustdialogs';
import {
  HSL_CENTERS, HSL_KEYS, HslParams, hslDefaults, hslMix, ToneParams, TONE_DEFAULTS, splitTone,
} from '../core/colorgrade';

const hslCss = (h: number, s = 50, l = 50) => `hsl(${((h % 360) + 360) % 360}, ${s}%, ${l}%)`;
/**
 * The tracks show what the slider does to the colour, in the same muted colours as the tracks of Adjust
 * (adjustdialogs.ts), so that the windows look alike side by side.
 */
const track = (row: HTMLElement, gradient: string) => {
  (row.querySelector('input.range') as HTMLInputElement).style.background = gradient;
};
/** The colour wheel, muted (the hue of a tint, 0…360°). */
const wheel = `linear-gradient(90deg, ${[0, 60, 120, 180, 240, 300, 360].map(d => hslCss(d)).join(', ')})`;

/* ---------------- HSL mixer ---------------- */
export function hslMixerDialog() {
  const p: HslParams = hslDefaults();
  const copy = (): HslParams => ({ hue: [...p.hue], sat: [...p.sat], lum: [...p.lum] });
  let sel = 0;
  let refresh = () => {};
  const name = el('div', { class: 'hsl-name' });
  const dots = HSL_KEYS.map((k, i) => {
    const b = el('button', { class: 'hsl-dot', title: t('hsl.' + k), style: { background: hslCss(HSL_CENTERS[i], 45, 48) } });
    b.addEventListener('click', () => { sel = i; show(); });
    return b;
  });
  const changed = () => { dots.forEach((d, i) => d.classList.toggle('changed', !!(p.hue[i] || p.sat[i] || p.lum[i]))); refresh(); };
  const rowH = sliderRow({ key: 'h', label: t('hsl.hue'), min: -100, max: 100, def: 0 }, 0, v => { p.hue[sel] = v; changed(); });
  const rowS = sliderRow({ key: 's', label: t('hsl.sat'), min: -100, max: 100, def: 0 }, 0, v => { p.sat[sel] = v; changed(); });
  const rowL = sliderRow({ key: 'l', label: t('hsl.lum'), min: -100, max: 100, def: 0 }, 0, v => { p.lum[sel] = v; changed(); });
  // the sliders of the chosen colour, their tracks painted in it
  const show = () => {
    const c = HSL_CENTERS[sel];
    dots.forEach((d, i) => d.classList.toggle('on', i === sel));
    name.textContent = t('hsl.' + HSL_KEYS[sel]);
    rowH.set(p.hue[sel]); rowS.set(p.sat[sel]); rowL.set(p.lum[sel]);
    // hue: the colour turns towards its neighbours (−30° … +30°); saturation: grey … more colourful;
    // luminance: darker … lighter (as the light sliders of Adjust, tinted with the colour)
    track(rowH, `linear-gradient(90deg, ${hslCss(c - 30)}, ${hslCss(c)}, ${hslCss(c + 30)})`);
    track(rowS, `linear-gradient(90deg, ${TRACK_GREY}, ${hslCss(c, 25)} 50%, ${hslCss(c, 60)})`);
    track(rowL, `linear-gradient(90deg, ${hslCss(c, 25, 27)}, ${hslCss(c, 40, 48)} 50%, ${hslCss(c, 30, 66)})`);
  };
  const reset = el('button', { class: 'btn sm' }, t('adj.reset'));
  reset.addEventListener('click', () => { Object.assign(p, hslDefaults()); show(); changed(); });
  const body = el('div', { class: 'adj' }, el('div', { class: 'hsl-dots' }, ...dots), name, rowH, rowS, rowL);
  show();
  const res = adjustDialog({
    title: t('cmd.hslMixer'), body, width: 320, label: 'cmd.hslMixer',
    compute: () => { const q = copy(); return (src, dst) => hslMix(q, src, dst); },
    gpu: () => ({ kind: 'hsl', p: copy() }),
    extra: [el('div', { style: { flex: '1' } }), reset],
  });
  if (res) refresh = res.refresh;
}

/* ---------------- Toning ---------------- */
export function toningDialog() {
  const p: ToneParams = { ...TONE_DEFAULTS };
  let refresh = () => {};
  const part = (title: string, hueKey: 'shHue' | 'hiHue', satKey: 'shSat' | 'hiSat') => {
    const swatch = el('span', { class: 'tone-swatch' });
    const sat = sliderRow({ key: satKey, label: t('tone.sat'), min: 0, max: 100, def: 0 }, p[satKey], v => { p[satKey] = v; paint(); refresh(); });
    const hue = sliderRow({ key: hueKey, label: t('tone.hue'), min: 0, max: 360, def: p[hueKey], unit: '°' }, p[hueKey], v => { p[hueKey] = v; paint(); refresh(); });
    track(hue, wheel);
    const paint = () => {
      track(sat, `linear-gradient(90deg, ${TRACK_GREY}, ${hslCss(p[hueKey], 60)})`);
      swatch.style.background = hslCss(p[hueKey], Math.max(8, p[satKey] * 0.6), 50);
      paintBalance();
    };
    paint();
    return [el('div', { class: 'adj-section' }, title, swatch), hue, sat];
  };
  const balance = sliderRow({ key: 'balance', label: t('tone.balance'), min: -100, max: 100, def: 0 }, 0, v => { p.balance = v; refresh(); });
  // balance: to the left the shadows' tint takes more of the picture, to the right the highlights' one
  function paintBalance() { track(balance, `linear-gradient(90deg, ${hslCss(p.shHue, 40)}, ${TRACK_GREY} 50%, ${hslCss(p.hiHue, 40)})`); }
  const body = el('div', { class: 'adj' },
    ...part(t('tone.highlights'), 'hiHue', 'hiSat'),
    ...part(t('tone.shadows'), 'shHue', 'shSat'),
    el('div', { class: 'adj-section' }, t('tone.balanceTitle')), balance);
  const res = adjustDialog({
    title: t('cmd.toning'), body, width: 320, label: 'cmd.toning',
    compute: () => { const q = { ...p }; return (src, dst) => splitTone(q, src, dst); },
    gpu: () => ({ kind: 'tone', p: { ...p } }),
  });
  if (res) refresh = res.refresh;
}
