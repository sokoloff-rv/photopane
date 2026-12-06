import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// The line between layers in the Layers panel (styles.css): above every row but the first, none beside a selected
// row, none above a layer's own effect rows; a drag's drop line, drawn in the same place, takes its place.

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
// (what is read or changed on a row is done in the page once the panel has drawn all it had to, on the row found
// afresh: a row element may be replaced by a redraw between finding it and using it)
/** A drop line drawn on a layer's row as a drag draws it (the class it puts on the row under the pointer), or taken off. */
const dropLine = (app: Page, name: string, add: string | null, remove: string | null = null) => app.evaluate(async ([name, add, remove]) => {
  await window.__photopane.settle();
  const r = [...document.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-name')?.textContent === name)!;
  if (remove) r.classList.remove(remove);
  if (add) r.classList.add(add);
}, [name, add, remove] as const);
/** A property of a layer's row's ::before or ::after, as computed. */
const pseudo = (app: Page, name: string, which: '::before' | '::after', prop: 'left' | 'height') => app.evaluate(async ([name, which, prop]) => {
  await window.__photopane.settle();
  const r = [...document.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-name')?.textContent === name)!;
  return getComputedStyle(r, which)[prop];
}, [name, which, prop] as const);

/**
 * What is drawn above each row of the list, top to bottom: 'line' (the line between layers), 'drop' (a drop line)
 * or '' (nothing), with the row's name ('fx' for an effect row).
 */
const above = (app: Page) => app.evaluate(async () => {
  await window.__photopane.settle();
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
  await dropLine(app, 'C', 'drop-above');
  await expect.poll(() => above(app)).toEqual(['D:', 'C:drop', 'B:line', 'fx:', 'fx:', 'A:line', 'Background:line']);
  await dropLine(app, 'C', null, 'drop-above');

  // B active: nothing above it; its effect rows keep A apart from it
  await row(app, 'B').click();
  await expect.poll(() => above(app)).toEqual(['D:', 'C:line', 'B:', 'fx:', 'fx:', 'A:line', 'Background:line']);

  // the drop lines a drag draws (the classes it puts on the row under the pointer): the one above a row in place of
  // the line, the one below a row with no line over it
  await dropLine(app, 'A', 'drop-above');
  await expect.poll(() => above(app)).toEqual(['D:', 'C:line', 'B:', 'fx:', 'fx:', 'A:drop', 'Background:line']);
  await dropLine(app, 'A', 'drop-below', 'drop-above');
  await expect.poll(() => above(app)).toEqual(['D:', 'C:line', 'B:', 'fx:', 'fx:', 'A:line', 'Background:']);
  expect(await pseudo(app, 'A', '::after', 'height')).toBe('2px');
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
  const left = async (name: string) => parseFloat(await pseudo(app, name, '::before', 'left'));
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

test('the line has 4 px of space on each side, which belongs to the rows: no gap between them to click or drop into', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    await pp.addLayer({ name: 'A', fill: '#c00' });
    await pp.addLayer({ name: 'B', fill: '#0c0', effects: { stroke: [{ enabled: true, size: 2 }] } });
    await pp.addLayer({ name: 'C', fill: '#00c' });
  });
  // (the pointer away from the list)
  await app.mouse.move(10, 300);
  // top to bottom: C, B, its two effect rows, A, Background: each one's box, the line above it and its background
  const rows = await app.evaluate(async () => {
    await window.__photopane.settle();
    return [...document.querySelectorAll<HTMLElement>('.layers-list > *')].map(r => {
      const b = r.getBoundingClientRect(), s = getComputedStyle(r), line = getComputedStyle(r, '::before');
      return {
        top: b.top, bottom: b.bottom, borderTop: parseFloat(s.borderTopWidth), borderBottom: parseFloat(s.borderBottomWidth),
        line: line.content === 'none' ? null : parseFloat(line.top), clip: s.backgroundClip,
      };
    });
  });
  expect(rows).toHaveLength(6);
  // each next to the one before it: no gap
  for (let i = 1; i < rows.length; i++) expect(rows[i].top).toBeCloseTo(rows[i - 1].bottom, 1);
  // the rows of B's block (B, its effects) end with the space above the line; a layer's row begins with the line and
  // the space below it; the line is the top pixel of that border
  const [c, b, fx1, fx2, a, bg] = rows;
  expect([c.borderBottom, b.borderBottom, fx1.borderBottom, fx2.borderBottom, a.borderBottom, bg.borderBottom]).toEqual([4, 0, 0, 4, 4, 4]);
  for (const r of [c, b, a, bg]) expect(r.borderTop).toBe(5);
  for (const r of [b, a, bg]) expect(r.line).toBe(-5);
  // (the background of a row, selected or under the pointer, stays inside the border: the space stays clear)
  for (const r of [c, b, fx2, a]) expect(r.clip).toBe('padding-box');
  // a pointer anywhere from the bottom of a block to the top of the next row is over a row (the one above the line or
  // the one below it), never over the list between them
  const hits = await app.evaluate(async () => {
    await window.__photopane.settle();
    const out: string[] = [], list = document.querySelector('.layers-list')!, x = list.getBoundingClientRect().left + 120;
    for (const r of document.querySelectorAll<HTMLElement>('.layers-list > .lrow:not(:first-child)')) {
      const top = r.getBoundingClientRect().top;
      for (let y = top - 4.5; y < top + 5; y++) {
        const at = document.elementFromPoint(x, y)?.closest('.lrow, .lfx-row');
        out.push(at ? (at.classList.contains('lrow') ? 'row' : 'fx') + (y < top ? '-above' : '-below') : 'gap');
      }
    }
    return out;
  });
  expect(hits.filter(h => h === 'gap')).toEqual([]);
  expect(hits.filter(h => h.endsWith('-below') && !h.startsWith('row'))).toEqual([]);
});
