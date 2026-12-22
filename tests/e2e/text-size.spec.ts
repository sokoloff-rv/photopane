import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Edit → Settings → General → Text size (ui/textsize.ts, styles.css --text-d / --line-d / --text-k): Normal (the
 * default, the sizes the interface always had), Large and Extra large. Every text grows, and the rows, fields and
 * buttons that hold one; nothing is cut off or scrolls sideways at any size.
 */

type Size = 'normal' | 'large' | 'xlarge';
/** What each size adds to the text and to a row holding a line of it, in CSS pixels. */
const GROW: Record<Size, { text: number; line: number }> = { normal: { text: 0, line: 0 }, large: { text: 2, line: 3 }, xlarge: { text: 4, line: 5 } };

/**
 * A picture with a second layer (so that the correction and filter windows open) that has a drop shadow (so that the
 * Layers panel lists its effects), fitted in the window.
 */
async function picture(page: Page) {
  await page.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 400, height: 300, name: 'Picture' });
    await pp.addLayer({ name: 'Shape', x: 40, y: 30, width: 200, height: 120, fill: '#cc3333', effects: { dropShadow: [{ enabled: true }] } });
    await pp.setTool('brush');
  });
}
/** The page reloaded with this text size kept (and this language: the Russian labels are the longer ones), as after
 * choosing them and starting again. */
async function startWith(page: Page, size: Size, lang: 'en' | 'ru' = 'en') {
  await page.addInitScript(([s, l]) => {
    try {
      if (s === 'normal') localStorage.removeItem('pp.textSize'); else localStorage.setItem('pp.textSize', s);
      localStorage.setItem('pp.lang', l);
    } catch { /* no storage */ }
  }, [size, lang] as const);
  await page.reload();
  await page.waitForFunction(() => !!window.__photopane);
}
const fontSize = (page: Page, selector: string) => page.locator(selector).first().evaluate(e => parseFloat(getComputedStyle(e).fontSize));
const height = (page: Page, selector: string) => page.locator(selector).first().evaluate(e => e.getBoundingClientRect().height);
// (the layout width: a window opening is drawn a little smaller for a moment)
const width = (page: Page, selector: string) => page.locator(selector).first().evaluate(e => (e as HTMLElement).offsetWidth);

/** Rows, fields and texts whose size the text size changes: [selector, its size at Normal]. */
const HEIGHTS: [string, number][] = [['.menubar', 34], ['.optionsbar', 40], ['.tabs', 32], ['.tab', 24], ['.panel-head', 32], ['.statusbar', 24], ['.optionsbar .num-box', 24], ['.layers-top .select', 24]];
const FONTS: [string, number][] = [['body', 12.5], ['.menu-btn', 12.5], ['.statusbar', 11], ['.panel-head', 12], ['.tab-zoom', 11], ['.lrow-name', 12.5]];

async function expectSizes(page: Page, size: Size) {
  const g = GROW[size];
  for (const [sel, px] of FONTS) expect(await fontSize(page, sel), `text of ${sel}`).toBeCloseTo(px + g.text, 1);
  for (const [sel, px] of HEIGHTS) expect(await height(page, sel), `height of ${sel}`).toBeCloseTo(px + g.line, 0);
}

/**
 * What is wrong in a part of the interface (the last element matching `selector`), at the text size shown:
 * - a box that cuts its content or scrolls it sideways (a field whose value does not fit included), text cut at the
 *   bottom of a box that hides what overflows, text past the edge of the part;
 * - text outside its own element's box (a label running into the field beside it, text out of a button);
 * - text of one element over text of another, or over a field, list or button it is not in;
 * - measured again with the text size switched to Normal for a moment, the same elements: text meant to stay on one
 *   line (a label, a button, a menu's or a list's row, a tab, a heading of a panel or window) that was on one line
 *   there and breaks onto more lines at this size, by more than the few per cent that a font's rounding at another
 *   size can add (a column or window not widened with it); and a line of text (a field's included) left with almost
 *   no room above and below it in its box, or in the box it shares only with icons, where Normal had room (a row,
 *   button or field not made taller with it). Flowing text (a paragraph, a note, Learn's text) may wrap differently
 *   at another size, and more so in other fonts (Linux's are wider or narrower than Windows'): it is not compared.
 * Text that ends with "…" by design (a box that cuts it with an ellipsis: the status bar's hint, a tab's or a layer's
 * long name) is let be; text clipped away by a scrolling box is not compared.
 */
const problems = (page: Page, selector: string) => page.evaluate(selector => {
  const all = document.querySelectorAll(selector);
  const root = all[all.length - 1] as HTMLElement | undefined;
  if (!root) return [`nothing matches ${selector}`];
  const out: string[] = [];
  const els = [root, ...root.querySelectorAll<HTMLElement>('*')].filter(e => e instanceof HTMLElement && !e.closest('.num-pop, .viewport, .nav-view'));
  const shown = (e: HTMLElement) => {
    for (let a: HTMLElement | null = e; a; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.visibility === 'hidden' || cs.opacity === '0' || cs.display === 'none') return false; }
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const name = (e: HTMLElement) => `${e.tagName.toLowerCase()}.${String(e.className).trim().split(/\s+/).join('.')} "${(e.textContent || (e as HTMLInputElement).value || '').trim().slice(0, 30)}"`;
  /** cut short with "…" by design, itself or by the box it is in */
  const ellipsis = (e: HTMLElement) => {
    for (let a: HTMLElement | null = e; a && a !== root.parentElement; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.textOverflow === 'ellipsis' && cs.overflowX !== 'visible') return true; }
    return false;
  };
  /** the rectangles of an element's own text (one per line it takes), as far as the boxes around it let them be seen */
  const textRects = (e: HTMLElement) => {
    const rs: DOMRect[] = [];
    for (const n of e.childNodes) if (n.nodeType === 3 && n.textContent!.trim()) { const g = document.createRange(); g.selectNodeContents(n); for (const r of g.getClientRects()) if (r.width > 0.5 && r.height > 0.5) rs.push(r); }
    return rs;
  };
  const visible = (r: DOMRect, e: HTMLElement) => {
    let x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom;
    for (let a = e.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const b = a.getBoundingClientRect();
      x0 = Math.max(x0, b.left); y0 = Math.max(y0, b.top); x1 = Math.min(x1, b.right); y1 = Math.min(y1, b.bottom);
    }
    return x1 - x0 > 1 && y1 - y0 > 1 ? { x0, y0, x1, y1 } : null;
  };
  /** text meant to stay on one line (its own element or the one it is in) */
  const oneLine = (e: HTMLElement) => !!e.closest('label, button, .btn, .seg-btn, .chip, .menu-item, .tab, .panel-head, .dlg-title, .ls-name, .batch-label, .num-label, .opt-labelled, .guide-link, .hist-row, .adj-section, .prefs-head, .prefs-sub, .form-label, .grad-label, .lfx-row, .ai-model-title, .ai-svc-name');
  const fieldLike = (e: HTMLElement) => e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement || e instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'hidden'].includes(e.type);
  /**
   * now, for each element with text of its own (or a field): how many lines it takes, how much room its box leaves
   * above and below the text, and the same in its parent when the parent holds besides it only boxes without text
   * that are no taller than the text (icons)
   */
  const measure = () => new Map(els.map(e => {
    const rs = textRects(e), tops: number[] = [];
    for (const r of rs) if (!tops.some(t => Math.abs(t - r.top) < r.height / 2)) tops.push(r.top);
    const field = fieldLike(e);
    const th = field ? 1.33 * parseFloat(getComputedStyle(e).fontSize) : rs.length ? Math.max(...rs.map(r => r.bottom)) - Math.min(...rs.map(r => r.top)) : 0;
    const p = e.parentElement!;
    const iconsOnly = [...p.children].every(c => c === e || !c.textContent!.trim() && c.getBoundingClientRect().height <= th + 0.5);
    return [e, { lines: field ? 1 : tops.length, room: e.getBoundingClientRect().height - th, proom: iconsOnly && !field ? p.getBoundingClientRect().height - th : null }] as const;
  }));

  const box = root.getBoundingClientRect();
  const runs: { e: HTMLElement; r: { x0: number; y0: number; x1: number; y1: number } }[] = [];
  for (const e of els) {
    if (!shown(e)) continue;
    const r = e.getBoundingClientRect();
    const cs = getComputedStyle(e);
    const rects = textRects(e);
    const field = e instanceof HTMLInputElement && e.type === 'text';
    if ((cs.overflowX !== 'visible' || field) && !(e instanceof HTMLSelectElement) && !ellipsis(e) && e.scrollWidth > e.clientWidth + 1) out.push(`sideways: ${name(e)} ${e.clientWidth} < ${e.scrollWidth}`);
    if (!rects.length) continue;
    if (cs.overflowY !== 'visible' && cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && e.scrollHeight > e.clientHeight + 1) out.push(`cut below: ${name(e)} ${e.clientHeight} < ${e.scrollHeight}`);
    if (cs.overflowX === 'visible' && (r.right > box.right + 1 || r.left < box.left - 1)) out.push(`past the edge: ${name(e)}`);
    const cut = ellipsis(e);
    for (const t of rects) {
      if (!cut && (t.left < r.left - 1 || t.right > r.right + 1)) { out.push(`text wider than its box: ${name(e)} ${Math.round(t.right - t.left)} > ${Math.round(r.width)}`); break; }
      if (t.top < r.top - 1.5 || t.bottom > r.bottom + 1.5) { out.push(`text taller than its box: ${name(e)} ${Math.round(t.bottom - t.top)} > ${Math.round(r.height)}`); break; }
    }
    for (const t of rects) { const v = visible(t, e); if (v) runs.push({ e, r: v }); }
  }
  const over = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) =>
    Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 2 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 2;
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const a = runs[i], b = runs[j];
    if (a.e !== b.e && over(a.r, b.r)) out.push(`text over text: ${name(a.e)} / ${name(b.e)}`);
  }
  const fields = els.filter(e => shown(e) && (fieldLike(e) || e.matches('.num-box, .seg, .btn')));
  for (const f of fields) {
    const fr = visible(f.getBoundingClientRect(), f);
    if (fr) for (const t of runs) if (!f.contains(t.e) && !t.e.contains(f) && over(t.r, fr)) out.push(`text over a field: ${name(t.e)} / ${name(f)}`);
  }
  // the same elements at Normal
  const html = document.documentElement, size = html.dataset.textSize;
  if (size) {
    const now = measure();
    delete html.dataset.textSize;
    const before = measure();
    html.dataset.textSize = size;
    // (cramped: under 3 px above and below together where Normal had 1.5 px more, or a box of its own that keeps less
    // than 60 % of the room it had)
    const cramped = (n: number | null, was: number | null, own = false) => n !== null && was !== null && (n < 3 && was >= n + 1.5 || own && was >= 4 && n < 0.6 * was);
    // (one line no more: the share of its box's width that the text would take on one line, at this size against at
    // Normal; set on one line for a moment to be measured, its box measured before)
    const broken = els.filter(e => { const a = before.get(e)!, b = now.get(e)!; return a.lines === 1 && b.lines > 1 && oneLine(e) && shown(e); });
    if (broken.length) {
      const share = () => new Map(broken.map(e => {
        const w = e.getBoundingClientRect().width, ws = e.style.whiteSpace;
        e.style.whiteSpace = 'nowrap';
        const rs = textRects(e);
        e.style.whiteSpace = ws;
        return [e, rs.length ? (Math.max(...rs.map(r => r.right)) - Math.min(...rs.map(r => r.left))) / w : 0] as const;
      }));
      const nowShare = share();
      delete html.dataset.textSize;
      const wasShare = share();
      html.dataset.textSize = size;
      for (const e of broken) if (nowShare.get(e)! > wasShare.get(e)! + 0.03) out.push(`breaks onto ${now.get(e)!.lines} lines: ${name(e)} (${Math.round(nowShare.get(e)! * 100)} % of its width on one line, at Normal ${Math.round(wasShare.get(e)! * 100)} %)`);
    }
    for (const e of els) {
      const a = before.get(e)!, b = now.get(e)!;
      if (a.lines !== 1 || b.lines !== 1 || !shown(e)) continue;
      if (cramped(b.room, a.room, true)) out.push(`no room around its text: ${name(e)} (${b.room.toFixed(1)} px, at Normal ${a.room.toFixed(1)})`);
      else if (cramped(b.proom, a.proom)) out.push(`no room around its text in ${name(e.parentElement!)} (${b.proom!.toFixed(1)} px, at Normal ${a.proom!.toFixed(1)})`);
    }
  }
  return [...new Set(out)];
}, selector);

/** Each window, opened by its command and closed again before the next one opens; in groups, one test each. */
const WINDOWS: Record<string, string[]> = {
  'file, edit, image and help': ['new', 'export', 'batch', 'fillDialog', 'settings', 'imageSize', 'canvasSize', 'rotArbitrary', 'metadata', 'colorProfile',
    'applyImage', 'upscale', 'enhanceQuality', 'guide', 'shortcuts', 'about'],
  corrections: ['enhance', 'levels', 'curves', 'hslMixer', 'toning', 'invert', 'desaturate', 'gradientMap', 'sepia', 'posterize', 'threshold', 'lut'],
  filters: ['gaussian', 'motionBlur', 'radialBlur', 'surfaceBlur', 'unsharp', 'highPass', 'dehaze', 'denoise', 'noise', 'glow', 'chromatic', 'pixelate',
    'halftone', 'emboss', 'findEdges'],
};

/**
 * Every open window closed with its ×, the top one first (clicked in the page: closing is not what is tested here, and
 * the mouse would wait for each window to stand still), and gone once it has faded out.
 */
async function closeWindows(page: Page) {
  await page.evaluate(() => { for (const x of [...document.querySelectorAll<HTMLElement>('.dlg-overlay:not(.closing) .dlg-x')].reverse()) x.click(); });
  await page.waitForFunction(() => !document.querySelector('.dlg-overlay'));
}
async function openWindow(page: Page, open: () => Promise<unknown>) {
  await open();
  await page.waitForFunction(() => !!document.querySelector('.dlg-overlay:not(.closing)'));
  await page.evaluate(() => window.__photopane.settle());
}

test.describe('text size', () => {
  test('Normal is the default and keeps the sizes the interface had', async ({ app }) => {
    await picture(app);
    expect(await app.evaluate(() => document.documentElement.hasAttribute('data-text-size'))).toBe(false);
    await expectSizes(app, 'normal');
    await app.evaluate(() => window.__photopane.run('imageSize'));
    expect(await width(app, '.dlg')).toBeCloseTo(420, 0);
    expect(await width(app, '.dlg .form-row > label')).toBeCloseTo(110, 0);
    expect(await height(app, '.dlg .num-box')).toBeCloseTo(24, 0);
    // (a layer's row: its content and background, without the space around the line between layers above and below it)
    expect(await app.locator('.lrow').first().evaluate(e => e.clientHeight)).toBe(40);
  });

  test('a size kept from before is on the page before the app\'s script runs, so that it is laid out once', async ({ page }) => {
    // (the app's own script never comes: what is found is index.html's doing)
    await page.route('**/*.js', r => r.abort());
    await page.goto('/');
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(String(e)));
    for (const [kept, expected] of [['xlarge', 'xlarge'], ['large', 'large'], ['normal', null], ['huge', null], [null, null]] as const) {
      await page.evaluate(v => { if (v === null) localStorage.removeItem('pp.textSize'); else localStorage.setItem('pp.textSize', v); }, kept);
      await page.reload();
      expect(await page.evaluate(() => document.documentElement.getAttribute('data-text-size')), `kept: ${kept}`).toBe(expected);
      expect(await page.evaluate(() => typeof (window as any).__photopane)).toBe('undefined');
    }
    expect(errors).toEqual([]);
  });

  test('a size chosen in Settings applies at once, stays after a restart, and Reset All Settings brings Normal back', async ({ app }) => {
    await picture(app);
    await app.evaluate(() => window.__photopane.run('settings'));
    const prefs = dialog(app, 'Settings');
    const choice = (name: string) => prefs.getByRole('radio', { name, exact: true });
    await expect(prefs.getByRole('radiogroup', { name: 'Text size' }).getByRole('radio')).toHaveText(['Aa', 'Aa', 'Aa']);
    await expect(choice('Normal')).toHaveAttribute('aria-checked', 'true');
    const before = await width(app, '.dlg');

    await choice('Extra large').click();
    await expect(choice('Extra large')).toHaveAttribute('aria-checked', 'true');
    await expect(choice('Normal')).toHaveAttribute('aria-checked', 'false');
    await expectSizes(app, 'xlarge');
    // the window itself, open, grows with its text
    expect(await width(app, '.dlg') / before).toBeCloseTo(1.32, 2);
    // the tool icons keep their size
    expect(await height(app, '.tool-btn')).toBeCloseTo(30, 0);

    await choice('Large').click();
    await expectSizes(app, 'large');

    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await picture(app);
    expect(await app.evaluate(() => document.documentElement.dataset.textSize)).toBe('large');
    await expectSizes(app, 'large');

    await app.evaluate(() => window.__photopane.run('settings'));
    await dialog(app, 'Settings').locator('.btn', { hasText: 'Reset All Settings' }).click();
    await dialog(app, 'PhotoPane').locator('.btn.primary').click();
    await expect.poll(() => app.evaluate(() => document.documentElement.hasAttribute('data-text-size'))).toBe(false);
    await expect(choice('Normal')).toHaveAttribute('aria-checked', 'true');
    await expectSizes(app, 'normal');
    expect(await app.evaluate(() => localStorage.getItem('pp.textSize'))).toBeNull();
  });

  /** The page at this text size in a small window, and what is found wrong, by the part it was found in. */
  async function smallWindow(page: Page, size: Size, lang: 'en' | 'ru') {
    await startWith(page, size, lang);
    await picture(page);
    await expectSizes(page, size);
    await page.setViewportSize({ width: 1024, height: 700 });
    await page.evaluate(() => window.__photopane.settle());
    const found: string[] = [];
    const check = async (what: string, selector: string) => { for (const p of await problems(page, selector)) found.push(`${what}: ${p}`); };
    return { found, check };
  }

  for (const [size, lang] of [['normal', 'ru'], ['large', 'ru'], ['xlarge', 'ru'], ['xlarge', 'en']] as const) {
    test(`at ${size} (${lang}), no bar, menu or panel cuts or overlaps its text, in a small window`, async ({ app }) => {
      // (a sweep of every tool and menu, about 60 calls into the page, as long as the window sweeps below on a busy machine)
      test.setTimeout(180_000);
      const { found, check } = await smallWindow(app, size, lang);
      await check('main window', '#app');
      for (const tool of await app.evaluate(() => window.__photopane.tools().map(t => t.id))) {
        await app.evaluate(id => window.__photopane.setTool(id), tool);
        await check(`options of ${tool}`, '.optionsbar');
      }
      await app.evaluate(() => window.__photopane.setTool('brush'));
      const menus = app.locator('.menu-btn');
      for (let i = 0; i < await menus.count(); i++) {
        await menus.nth(i).click();
        await check(`menu ${await menus.nth(i).textContent()}`, '.menu.open > .menu-drop');
        await app.keyboard.press('Escape');
      }
      expect(found).toEqual([]);
    });

    for (const [group, ids] of Object.entries(WINDOWS)) {
      test(`at ${size} (${lang}), no window (${group}) cuts or overlaps its text, in a small window`, async ({ app }) => {
        test.setTimeout(180_000);
        const { found, check } = await smallWindow(app, size, lang);
        for (const id of ids) {
          await openWindow(app, () => app.evaluate(id => window.__photopane.run(id), id));
          await check(id, '.dlg');
          // (what the window puts in the options bar meanwhile: Adjust's presets)
          await check(`${id}, the options bar`, '.optionsbar');
          await closeWindows(app);
        }
        if (group === 'file, edit, image and help') {
          // Stroke (with a selection) and the colour picker
          await app.evaluate(() => window.__photopane.select('all'));
          await openWindow(app, () => app.evaluate(() => window.__photopane.run('strokeSel')));
          await check('strokeSel', '.dlg');
          await closeWindows(app);
          await openWindow(app, () => app.locator('.swatch.fg').click());
          await check('color picker', '.dlg');
          await closeWindows(app);
          // Crop's «Extend with AI»: a panorama too long for the first service, then one that is sent reduced
          await app.evaluate(() => window.__photopane.newDocument({ width: 5000, height: 300 }));
          for (const w of [5000, 4400]) {
            await openWindow(app, () => app.evaluate(async w => {
              await window.__photopane.setTool('crop');
              const t = window.__photopane.app.tool as unknown as { rect: unknown; o: { fill: string }; apply(): void };
              t.o.fill = 'ai';
              t.rect = { x: 0, y: -60, w, h: 420 };
              t.apply();
            }, w));
            await check(`crop, ${w} px`, '.dlg');
            for (const s of await app.locator('.dlg select').first().locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value))) {
              await app.locator('.dlg select').first().selectOption(s);
              await check(`crop, ${w} px, ${s}`, '.dlg');
            }
            await closeWindows(app);
          }
          // Generative Fill, of all of that panorama: sent reduced, or as it is
          await app.evaluate(() => window.__photopane.select('all'));
          await openWindow(app, () => app.evaluate(() => window.__photopane.run('genFill')));
          await app.locator('.dlg textarea').press('Control+Enter');
          for (const s of await app.locator('.dlg select').first().locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value))) {
            await app.locator('.dlg select').first().selectOption(s);
            await check(`generative fill, ${s}`, '.dlg');
          }
          await closeWindows(app);
          // Batch Processing through two services: the price, a key that is missing, and what they are sent (Bria is asked for no balance)
          await app.evaluate(() => { const a = window.__photopane.app; a.settings.ai = { ...a.settings.ai, briaKey: 'a-key' }; });
          await openWindow(app, () => app.evaluate(() => window.__photopane.run('batch')));
          for (const [n, engine] of [[0, 'bria'], [2, 'recraft']] as const) {
            const row = app.locator('.dlg .batch-row', { has: app.locator('.check') }).nth(n);
            await row.locator('.check').click();
            await row.locator('select').selectOption(engine);
          }
          await check('batch, two services', '.dlg');
          await closeWindows(app);
        }
        expect(found).toEqual([]);
      });
    }

    test(`at ${size} (${lang}), no part of Layer Style cuts or overlaps its text, in a small window`, async ({ app }) => {
      // (a sweep of every part of the window, about 60 calls into the page, as long as the window sweeps above on a busy machine)
      test.setTimeout(180_000);
      const { found, check } = await smallWindow(app, size, lang);
      await openWindow(app, () => app.evaluate(() => window.__photopane.run('layerStyle')));
      const parts = app.locator('.ls-item');
      for (let i = 0; i < await parts.count(); i++) {
        await parts.nth(i).locator('.ls-name').click();
        await app.evaluate(() => window.__photopane.settle());
        await check(`layer style: ${await parts.nth(i).locator('.ls-name').textContent()}`, '.dlg');
      }
      await closeWindows(app);
      expect(found).toEqual([]);
    });
  }
});
