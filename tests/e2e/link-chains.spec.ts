import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// The chain in the Layers panel marks only the linked layers that move with the selected ones: the selected layers
// that are linked with others, every layer linked with them, and so on through groups (see chainRows in
// core/links.ts). The layer menu's Select Linked Layers selects a layer's link group.
// (a click or a key reaches the page a moment after it is sent: what it changes is waited for with expect.poll)

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
const linkButton = (app: Page) => app.locator('.layers-bottom .layers-link');
/** The names on the rows that show the chain, top to bottom. */
const chained = (app: Page) => app.locator('.lrow:has(.lrow-link) .lrow-name').allTextContents();
/** The same, with each chain's tooltip. */
const chainTips = (app: Page) => app.evaluate(() => [...document.querySelectorAll('.lrow')].flatMap(r => {
  const c = r.querySelector<HTMLElement>('.lrow-link');
  return c ? [[r.querySelector('.lrow-name')!.textContent, c.dataset.tip]] : [];
}));
const selected = (app: Page) => app.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name));
const active = (app: Page) => app.evaluate(() => window.__photopane.app.doc!.active!.name);
const history = (app: Page) => app.evaluate(() => window.__photopane.history());
const named = (app: Page, name: string) => app.evaluate(n => window.__photopane.layers().find(l => l.name === n)!.id, name);
const menuItem = (app: Page, text: string) => app.locator('.ctx-menu > .menu-item', { hasText: new RegExp(`^${text}`) });
const SELF = 'Linked with other layers: they are moved and transformed together', OTHER = 'Linked, and moves with the selected layer';
const INSIDE = 'Contains a linked layer that moves with the selected one';
/** Where a row's fx button is across the panel. */
/**
 * An element of a layer's row (`sel`, or the row itself when empty) as it is now: its box, the end of its content (left
 * of its right padding) and its colour; null when the row has none. Measured once the panel has drawn all it had to,
 * on the row found afresh (a row element may be replaced by a redraw between finding it and measuring it).
 */
const measure = (app: Page, name: string, sel = '') => app.evaluate(async ([name, sel]) => {
  await window.__photopane.settle();
  const r = [...document.querySelectorAll('.lrow')].find(r => r.querySelector('.lrow-name')?.textContent === name);
  const e = sel ? r?.querySelector(sel) : r;
  if (!e) return null;
  const b = e.getBoundingClientRect(), s = getComputedStyle(e);
  return { x: b.left, w: b.width, h: b.height, end: b.right - parseFloat(s.paddingRight), color: s.color };
}, [name, sel] as const);
const fxAt = async (app: Page, name: string) => (await measure(app, name, '.lrow-fx'))!.x;

/**
 * A picture with these layers, bottom to top above the background, and these link groups (names of the layers in
 * each), set straight in the document; the top layer is the active one, as after adding it.
 */
async function picture(app: Page, names: string[], links: string[][] = []) {
  await app.evaluate(async ([names, links]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 200, height: 120 });
    for (const [i, name] of names.entries()) await pp.addLayer({ name, x: 10 + i * 20, y: 10, width: 10, height: 10, fill: 'rgb(200,60,60)' });
    const d = pp.app.doc!;
    links.forEach((ns, i) => { for (const n of ns) d.layers.find(l => l.name === n)!.link = 1000 + i; });
    pp.app.update('layers');
    await pp.settle();
  }, [names, links] as const);
}
/** These layers put in a new group (as Ctrl+G does), the group named and folded or not. */
async function group(app: Page, name: string, layers: string[], expanded: boolean) {
  await app.evaluate(async ([name, layers, expanded]) => {
    const pp = window.__photopane, d = pp.app.doc!;
    const ls = (layers as string[]).map(n => d.layers.find(l => l.name === n)!);
    d.setActive(ls[0]);
    pp.app.layersPanel.setSelected(d, ls);
    pp.app.run('groupLayers');
    const g = d.active!;
    g.name = name as string;
    g.expanded = expanded as boolean;
    pp.app.layersPanel.clearMulti();
    pp.app.update('layers');
    await pp.settle();
  }, [name, layers, expanded] as const);
}

test.describe('the chain in the Layers panel', () => {
  test('shows on the rows of the selected layers\' link groups only, and follows clicks, Ctrl+click, Shift+click and the test access', async ({ app }) => {
    // A–C and B–E linked, D not
    await picture(app, ['A', 'B', 'C', 'D', 'E'], [['A', 'C'], ['B', 'E']]);
    // E, linked with B, is the active layer after adding it
    await expect.poll(() => chained(app)).toEqual(['E', 'B']);

    // a layer that is not linked: no chains at all
    await row(app, 'D').click();
    await expect.poll(() => selected(app)).toEqual(['D']);
    await expect.poll(() => chained(app)).toEqual([]);

    // A: its row and C's, the selected one's tooltip and the other one's
    await row(app, 'A').click();
    await expect.poll(() => chainTips(app)).toEqual([['C', OTHER], ['A', SELF]]);

    // B added with Ctrl+click: both link groups
    await row(app, 'B').click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => selected(app)).toEqual(['A', 'B']);
    await expect.poll(() => chained(app)).toEqual(['E', 'C', 'B', 'A']);

    // D, then C with Shift+click (D and C selected): C's link group, not B's
    await row(app, 'D').click();
    await expect.poll(() => chained(app)).toEqual([]);
    await row(app, 'C').click({ modifiers: ['Shift'] });
    await expect.poll(() => selected(app)).toEqual(['C', 'D']);
    await expect.poll(() => chainTips(app)).toEqual([['C', SELF], ['A', OTHER]]);

    // the active layer set through the test access
    await app.evaluate(async id => window.__photopane.setActiveLayer(id), await named(app, 'E'));
    await expect.poll(() => chained(app)).toEqual(['E', 'B']);
    await app.evaluate(async id => window.__photopane.setActiveLayer(id), await named(app, 'D'));
    await expect.poll(() => chained(app)).toEqual([]);
  });

  test('comes with linking the selected layers and goes with unlinking them, at once, through Undo and Redo too', async ({ app }) => {
    // C–D linked, not selected: no chains on them all along
    await picture(app, ['A', 'B', 'C', 'D'], [['C', 'D']]);
    await row(app, 'A').click();
    await row(app, 'B').click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => selected(app)).toEqual(['A', 'B']);
    await expect.poll(() => chained(app)).toEqual([]);

    await linkButton(app).click();
    await expect.poll(() => chained(app)).toEqual(['B', 'A']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => chained(app)).toEqual([]);
    await app.keyboard.press('Control+Shift+z');
    await expect.poll(() => chained(app)).toEqual(['B', 'A']);
    // unlinked: gone
    await linkButton(app).click();
    await expect.poll(() => chained(app)).toEqual([]);
    expect((await history(app)).steps.slice(-1)).toEqual(['cmd.unlinkLayers']);
    await app.keyboard.press('Control+z');
    await expect.poll(() => chained(app)).toEqual(['B', 'A']);
  });

  test('a layer linked with the selected one inside a folded group: the group\'s row shows the chain and stays folded', async ({ app }) => {
    // A linked with C, C in the folded group G; B linked with the group H
    await picture(app, ['A', 'B', 'C', 'D', 'E'], [['A', 'C']]);
    await group(app, 'G', ['C'], false);
    await group(app, 'H', ['E'], true);
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      d.layers.find(l => l.name === 'B')!.link = 2000;
      d.layers.find(l => l.name === 'H')!.link = 2000;
      pp.app.update('layers');
      await pp.settle();
    });
    expect(await app.locator('.lrow .lrow-name').allTextContents()).toEqual(['H', 'E', 'D', 'G', 'B', 'A', 'Background']);

    await row(app, 'A').click();
    await expect.poll(() => chainTips(app)).toEqual([['G', INSIDE], ['A', SELF]]);
    expect(await app.evaluate(() => window.__photopane.app.doc!.layers.find(l => l.name === 'G')!.expanded)).toBe(false);
    // unfolded: the chain is on C's own row
    await row(app, 'G').locator('.lrow-chev').click();
    await expect.poll(() => chainTips(app)).toEqual([['C', OTHER], ['A', SELF]]);

    // a selected group linked with a layer: the chains of the group and of that layer, not of the layer inside it
    await row(app, 'H').click();
    await expect.poll(() => chainTips(app)).toEqual([['H', SELF], ['B', OTHER]]);
    // and that layer selected: the group's row as the other one
    await row(app, 'B').click();
    await expect.poll(() => chainTips(app)).toEqual([['H', OTHER], ['B', SELF]]);
  });

  test('marks the linked layers that move with the selected ones through groups too, not a selected layer that is not linked', async ({ app }) => {
    // A linked with the group G; C, inside G, linked with X; B inside G, not linked
    await picture(app, ['A', 'B', 'C', 'X', 'D'], [['C', 'X']]);
    await group(app, 'G', ['B', 'C'], true);
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      for (const n of ['A', 'G']) d.layers.find(l => l.name === n)!.link = 2000;
      pp.app.update('layers');
      await pp.settle();
    });
    expect(await app.locator('.lrow .lrow-name').allTextContents()).toEqual(['D', 'X', 'G', 'C', 'B', 'A', 'Background']);
    // A or G: A, G, C (moved by G) and X (linked with C)
    await row(app, 'A').click();
    await expect.poll(() => chainTips(app)).toEqual([['X', OTHER], ['G', OTHER], ['C', OTHER], ['A', SELF]]);
    await row(app, 'G').click();
    await expect.poll(() => chainTips(app)).toEqual([['X', OTHER], ['G', SELF], ['C', OTHER], ['A', OTHER]]);
    // X: C, linked with it, but not the group C is in
    await row(app, 'X').click();
    await expect.poll(() => chainTips(app)).toEqual([['X', SELF], ['C', OTHER]]);
    // B, not linked, inside G: no chain (it moves alone)
    await row(app, 'B').click();
    await expect.poll(() => chained(app)).toEqual([]);

    // G not linked any more: selected, it moves C, and so X, but has no chain itself; folded, its row stands for C
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      d.layers.find(l => l.name === 'G')!.link = 0;
      pp.app.update('layers');
      await pp.settle();
    });
    await row(app, 'G').click();
    await expect.poll(() => chainTips(app)).toEqual([['X', OTHER], ['C', OTHER]]);
    await row(app, 'G').locator('.lrow-chev').click();
    await expect.poll(() => chainTips(app)).toEqual([['X', OTHER], ['G', INSIDE]]);
  });

  test('coming and going moves nothing at the right edge: the fx buttons stay where they were', async ({ app }) => {
    // A and C linked, A with a style (its fx button); C in the folded group G, with a style too
    await picture(app, ['A', 'B', 'C'], [['A', 'C']]);
    await group(app, 'G', ['C'], false);
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      for (const n of ['A', 'G']) { const l = d.layers.find(x => x.name === n)!; l.effects.stroke[0].enabled = true; }
      pp.app.update('layers');
      await pp.settle();
    });
    await row(app, 'B').click();
    await expect.poll(() => chained(app)).toEqual([]);
    const a = await fxAt(app, 'A'), g = await fxAt(app, 'G');
    // no chain shown: no place kept for it, the name reaches fx (at the row's gap of 6 pixels)
    const name = (await measure(app, 'A', '.lrow-name'))!;
    expect(name.x + name.w + 6).toBeCloseTo(a, 0);
    // A selected: the chains of A and of G (C inside it) come, left of the fx buttons, which stay
    await row(app, 'A').click({ position: { x: 150, y: 20 } });
    await expect.poll(() => chained(app)).toEqual(['G', 'A']);
    expect(await fxAt(app, 'A')).toBe(a);
    expect(await fxAt(app, 'G')).toBe(g);
    const chain = (await measure(app, 'A', '.lrow-link'))!;
    expect(chain.x + chain.w).toBeLessThan(a);
    await expect(row(app, 'B').locator('.lrow-link')).toHaveCount(0);
  });

  for (const size of ['normal', 'large', 'xlarge'] as const) {
    test(`the lock, the chain and fx stand at the right edge, only those the layer has, the name taking the rest (text size ${size})`, async ({ app }) => {
      if (size !== 'normal') {
        await app.addInitScript(s => { try { localStorage.setItem('pp.textSize', s); } catch { /* no storage */ } }, size);
        await app.reload();
        await app.waitForFunction(() => !!window.__photopane);
      }
      const LONG = 'A layer whose name is far too long to fit in the panel';
      // A, B, E, F and LONG linked; A, C, F, LONG and the group G with a style; A, D (a text layer), E and LONG with
      // their transparency locked; F in G
      await picture(app, ['F', 'A', 'B', 'C', 'D', 'E', LONG], [['A', 'B', 'E', 'F', LONG]]);
      await group(app, 'G', ['F'], true);
      await app.evaluate(async () => {
        const pp = window.__photopane, d = pp.app.doc!, by = (n: string) => d.layers.find(x => x.name === n)!;
        const long = d.layers.find(x => x.name.length > 20)!;
        for (const l of [by('A'), by('C'), by('F'), by('G'), long]) l.effects.stroke[0].enabled = true;
        for (const l of [by('A'), by('D'), by('E'), long]) l.lockAlpha = true;
        // (shown as a text layer: its row is all that is looked at)
        by('D').kind = 'text';
        pp.app.update('layers');
        await pp.settle();
      });
      await row(app, 'A').click();
      await expect.poll(() => chained(app)).toEqual([LONG, 'E', 'B', 'A', 'F']);
      /** Each row by its name: the icons after the name, whether they follow each other at the row's gap from the name
       *  to the row's end (its right padding), and whether the name is cut short. */
      const rows = await app.evaluate(async () => {
        await window.__photopane.settle();
        const box = (e: Element) => e.getBoundingClientRect();
        return Object.fromEntries([...document.querySelectorAll<HTMLElement>('.lrow')].map(r => {
          const name = r.querySelector<HTMLElement>('.lrow-name')!, kids = [...r.children], s = getComputedStyle(r);
          const after = kids.slice(kids.indexOf(name) + 1), gap = parseFloat(s.columnGap);
          const end = box(r).right - parseFloat(s.paddingRight), label = name.lastElementChild as HTMLElement;
          const chainOf = [name, ...after];
          return [name.textContent, {
            icons: after.map(e => e.classList.contains('lrow-lock') ? 'lock' : e.classList.contains('lrow-link') ? 'chain'
              : e.classList.contains('lrow-fx') ? 'fx' : e.className),
            packed: after.every((e, i) => Math.abs(box(e).left - box(chainOf[i]).right - gap) < 1)
              && Math.abs(box(chainOf[chainOf.length - 1]).right - end) < 1,
            shown: after.every(e => box(e).width > 0 && getComputedStyle(e).visibility === 'visible'),
            cut: label.scrollWidth > label.clientWidth + 1,
          }];
        }));
      });
      const icons = Object.fromEntries(Object.entries(rows).map(([n, r]) => [n, r.icons]));
      expect(icons).toEqual({
        [LONG]: ['lock', 'chain', 'fx'], E: ['lock', 'chain'], D: ['lock'], C: ['fx'], B: ['chain'],
        A: ['lock', 'chain', 'fx'], G: ['fx'], F: ['chain', 'fx'], Background: [],
      });
      for (const [n, r] of Object.entries(rows)) {
        expect(r.packed, `${n}: against the right edge, the name up to them`).toBe(true);
        expect(r.shown, `${n}: every icon seen`).toBe(true);
        expect(r.cut, `${n}: cut short`).toBe(n === LONG);
      }
      // the T of a text layer stays before its name
      expect(await row(app, 'D').locator('.lrow-name > .ico').count()).toBe(1);

      // a double click on fx opens Layer Style for its layer (hittable at its centre, and two clicks sent in one go:
      // the panel takes two clicks within 350 ms, which a busy WebKit worker can exceed between separate Playwright clicks)
      const hit = await row(app, 'C').locator('.lrow-fx').evaluate(e => {
        e.scrollIntoView({ block: 'center' });
        const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        const ok = document.elementFromPoint(x, y)?.closest('.lrow-fx') === e;
        for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail }));
        return ok;
      });
      expect(hit).toBe(true);
      await expect.poll(() => app.evaluate(() => window.__photopane.dialogs())).toEqual(['Layer Style — C']);
    });
  }
});

test.describe('Select Linked Layers', () => {
  test('in the layer menu selects the layer and every layer linked with it, it active, unfolding their groups; not a History step', async ({ app }) => {
    // A–C–E linked (C in the folded group G), B–D linked
    await picture(app, ['A', 'B', 'C', 'D', 'E'], [['A', 'C', 'E'], ['B', 'D']]);
    await group(app, 'G', ['C'], false);
    await row(app, 'D').click();
    await expect.poll(() => selected(app)).toEqual(['D']);
    const steps = await history(app);

    await row(app, 'A').click({ button: 'right' });
    // beside Link Layers (Unlink Layers for a linked layer alone)
    await expect(app.locator('.ctx-menu > .menu-item .mi-label')).toContainText(['Unlink Layers', 'Select Linked Layers']);
    const labels = await app.locator('.ctx-menu > .menu-item .mi-label').allTextContents();
    expect(labels.indexOf('Select Linked Layers')).toBe(labels.indexOf('Unlink Layers') + 1);
    await menuItem(app, 'Select Linked Layers').click();
    await expect.poll(() => selected(app)).toEqual(['A', 'C', 'E']);
    expect(await active(app)).toBe('A');
    expect(await app.evaluate(() => window.__photopane.app.doc!.layers.find(l => l.name === 'G')!.expanded)).toBe(true);
    await expect.poll(() => chained(app)).toEqual(['E', 'C', 'A']);
    expect(await history(app)).toEqual(steps);

    // on another layer: its own link group, that one active
    await row(app, 'D').click({ button: 'right' });
    await menuItem(app, 'Select Linked Layers').click();
    await expect.poll(() => selected(app)).toEqual(['B', 'D']);
    expect(await active(app)).toBe('D');
    expect(await history(app)).toEqual(steps);
  });

  test('is not in the menu of a layer that is not linked', async ({ app }) => {
    await picture(app, ['A', 'B', 'C'], [['A', 'B']]);
    await row(app, 'C').click({ button: 'right' });
    await expect(menuItem(app, 'Link Layers')).toBeVisible();
    await expect(menuItem(app, 'Select Linked Layers')).toHaveCount(0);
    // (another right click puts its own menu in place of this one)
    await row(app, 'B').click({ button: 'right' });
    await expect(menuItem(app, 'Select Linked Layers')).toBeVisible();
  });

  test('is called «Выделить связанные слои» in Russian', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app, ['A', 'B'], [['A', 'B']]);
    await row(app, 'A').click({ button: 'right' });
    await expect(menuItem(app, 'Выделить связанные слои')).toBeVisible();
    await expect(menuItem(app, 'Отвязать слои')).toBeVisible();
    await menuItem(app, 'Выделить связанные слои').click();
    await expect.poll(() => selected(app)).toEqual(['A', 'B']);
    await expect.poll(() => chainTips(app)).toEqual([['B', 'Связан с другими слоями: они перемещаются и трансформируются вместе'], ['A', 'Связан с другими слоями: они перемещаются и трансформируются вместе']]);
    await row(app, 'A').click();
    await expect.poll(() => chainTips(app)).toEqual([['B', 'Связан и перемещается вместе с выбранным слоем'], ['A', 'Связан с другими слоями: они перемещаются и трансформируются вместе']]);
  });
});
