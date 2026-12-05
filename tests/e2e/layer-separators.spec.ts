import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// The line between layers in the Layers panel (styles.css): above every row but the first, none beside a selected
// row, none above a layer's own effect rows; a drag's drop line, drawn in the same place, takes its place.

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });

/**
 * What is drawn above each row of the list, top to bottom: 'line' (the line between layers), 'drop' (a drop line)
 * or '' (nothing), with the row's name ('fx' for an effect row).
 */
const above = (app: Page) => app.evaluate(() => {
  const probe = document.createElement('div');
  document.body.append(probe);
  const color = (v: string) => { probe.style.background = `var(${v})`; return getComputedStyle(probe).backgroundColor; };
  const sep = color('--sep'), accent = color('--accent');
  probe.remove();
  return [...document.querySelectorAll<HTMLElement>('.layers-list > *')].map(r => {
    const s = getComputedStyle(r, '::before');
    const what = s.content === 'none' || s.display === 'none' ? '' : s.backgroundColor === accent && s.height === '2px' ? 'drop'
      : s.backgroundColor === sep && s.height === '1px' ? 'line' : '';
    return `${r.classList.contains('lrow') ? r.querySelector('.lrow-name')!.textContent : 'fx'}:${what}`;
  });
});

test('a line between layers: above every row but the first and its effect rows, none beside a selected row, a drop line in its place', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    await pp.addLayer({ name: 'A', fill: '#c00' });
    // (B with a stroke: its effects listed under it)
    await pp.addLayer({ name: 'B', fill: '#0c0', effects: { stroke: [{ enabled: true, size: 2 }] } });
    await pp.addLayer({ name: 'C', fill: '#00c' });
    await pp.addLayer({ name: 'D', fill: '#cc0' });
  });
  // D active: nothing above it (the first row) or C (beside it)
  await expect.poll(() => above(app)).toEqual(['D:', 'C:', 'B:line', 'fx:', 'fx:', 'A:line', 'Background:line']);
  // (a drop line above the row beside the selected one is drawn all the same: see below)
  await row(app, 'C').evaluate(r => r.classList.add('drop-above'));
  await expect.poll(() => above(app)).toEqual(['D:', 'C:drop', 'B:line', 'fx:', 'fx:', 'A:line', 'Background:line']);
  await row(app, 'C').evaluate(r => r.classList.remove('drop-above'));

  // B active: nothing above it; its effect rows keep A apart from it
  await row(app, 'B').click();
  await expect.poll(() => above(app)).toEqual(['D:', 'C:line', 'B:', 'fx:', 'fx:', 'A:line', 'Background:line']);

  // the drop lines a drag draws (the classes it puts on the row under the pointer): the one above a row in place of
  // the line, the one below a row with no line over it
  await row(app, 'A').evaluate(r => r.classList.add('drop-above'));
  await expect.poll(() => above(app)).toEqual(['D:', 'C:line', 'B:', 'fx:', 'fx:', 'A:drop', 'Background:line']);
  await row(app, 'A').evaluate(r => { r.classList.remove('drop-above'); r.classList.add('drop-below'); });
  await expect.poll(() => above(app)).toEqual(['D:', 'C:line', 'B:', 'fx:', 'fx:', 'A:line', 'Background:']);
  expect(await row(app, 'A').evaluate(r => getComputedStyle(r, '::after').height)).toBe('2px');
});

test('the line starts at the indent of a layer in a group, and is not drawn beside a row selected with Ctrl+click or a hovered one', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    for (const name of ['A', 'B', 'C', 'D', 'E']) await pp.addLayer({ name, fill: '#c00' });
    // B and C in the group G (unfolded)
    const d = pp.app.doc!, ls = ['B', 'C'].map(n => d.layers.find(l => l.name === n)!);
    d.setActive(ls[0]);
    pp.app.layersPanel.setSelected(d, ls);
    pp.app.run('groupLayers');
    d.active!.name = 'G';
    pp.app.update('layers');
    await pp.settle();
  });
  await row(app, 'E').click();
  // (the pointer away from the list: a hovered row has no line beside it either)
  await app.mouse.move(10, 300);
  await expect.poll(() => above(app)).toEqual(['E:', 'D:', 'G:line', 'C:line', 'B:line', 'A:line', 'Background:line']);
  // from where the row's content starts: 14 px further in a group
  const left = (name: string) => row(app, name).evaluate(r => parseFloat(getComputedStyle(r, '::before').left));
  expect(await left('C') - await left('A')).toBe(14);
  expect(await left('B')).toBe(await left('C'));
  expect(await left('G')).toBe(await left('A'));

  // B added with Ctrl+click: selected, not active; no line above it or below it
  await row(app, 'B').click({ modifiers: ['ControlOrMeta'] });
  await app.mouse.move(10, 300);
  await expect.poll(() => above(app)).toEqual(['E:', 'D:', 'G:line', 'C:line', 'B:', 'A:', 'Background:line']);

  // the pointer over G: no line above it or below it, until it leaves
  await row(app, 'G').hover();
  await expect.poll(() => above(app)).toEqual(['E:', 'D:', 'G:', 'C:', 'B:', 'A:', 'Background:line']);
  await app.mouse.move(10, 300);
  await expect.poll(() => above(app)).toEqual(['E:', 'D:', 'G:line', 'C:line', 'B:', 'A:', 'Background:line']);
});
