import { test, expect, dialog } from './helpers';
import type { Page } from '@playwright/test';

/**
 * A window's first moments (ui/dialog.ts, ui/controls.ts): what is done in it before the window has settled is kept.
 * Its opening animation may still be about to begin, and it gives its first field the focus a moment after it opens;
 * a busy machine draws those first frames late, so a click or a key can come before either.
 */

const row = (page: Page, label: string) => dialog(page, 'Image Size').locator('.form-row', { has: page.locator('label', { hasText: new RegExp(`^${label}$`) }) });

test.describe('a window\'s first moments', () => {
  test('a list opened under a field as the window appears stays open once the window has come up', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    const state = await app.evaluate(async () => {
      const pp = window.__photopane;
      // the window opened and the Resolution arrow clicked in the same moment, before the opening animation has begun
      pp.app.run('imageSize');
      const card = [...document.querySelectorAll<HTMLElement>('.dlg')].pop()!;
      const field = [...card.querySelectorAll('.form-row')].find(r => r.querySelector('label')?.textContent === 'Resolution')!.querySelector<HTMLElement>('.num-field')!;
      const anims = [card, card.parentElement!].flatMap(e => e.getAnimations());
      const pending = anims.some(a => a.pending);
      field.querySelector<HTMLElement>('.num-arrow')!.click();
      // (the start of the window's opening, and of its background's, sent after the list opened; waited for with a
      // listener added after the list's own, so that the list has had it first)
      const names = new Set<string>();
      await new Promise<void>(res => {
        const on = (e: AnimationEvent) => { names.add(e.animationName); if (names.has('dlg') && names.has('fade')) { document.removeEventListener('animationstart', on, true); res(); } };
        document.addEventListener('animationstart', on, true);
      });
      await Promise.all(anims.map(a => a.finished));
      return { pending, open: field.classList.contains('open') };
    });
    expect(state.pending, 'the opening animation had not begun yet when the arrow was clicked').toBe(true);
    expect(state.open).toBe(true);
    // shown under the field once the window stands still, and a value picked from it is taken
    const res = row(app, 'Resolution');
    await expect(res.locator('.num-pop')).toBeVisible();
    await res.locator('.num-preset', { hasText: /^300 / }).click();
    await expect(res.locator('input.num-input')).toHaveValue('300');
  });

  test('a field clicked into as the window appears keeps the focus, and what is typed goes into it', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 100 }));
    const focused = await app.evaluate(async () => {
      const pp = window.__photopane;
      // the timers the window starts as it opens (it gives its first field the focus with one), each run to its end
      const timers: Promise<void>[] = [];
      const own = window.setTimeout;
      (window as any).setTimeout = (f: () => void, ms?: number) => {
        let done!: () => void;
        timers.push(new Promise<void>(r => (done = r)));
        return own(() => { try { f(); } finally { done(); } }, ms);
      };
      try { pp.app.run('imageSize'); } finally { window.setTimeout = own; }
      const card = [...document.querySelectorAll<HTMLElement>('.dlg')].pop()!;
      const input = [...card.querySelectorAll('.form-row')].find(r => r.querySelector('label')?.textContent === 'Resolution')!.querySelector<HTMLInputElement>('input.num-input')!;
      // Resolution clicked into before them, its number selected to be typed over
      input.select();
      await Promise.all(timers);
      return { timers: timers.length, still: document.activeElement === input };
    });
    expect(focused.timers).toBeGreaterThan(0);
    expect(focused.still, 'the focus is still on Resolution').toBe(true);
    // (Enter applies the window)
    await app.keyboard.type('240');
    await app.keyboard.press('Enter');
    await expect(dialog(app, 'Image Size')).toHaveCount(0);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().ppi)).toBe(240);
    expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; })).toEqual([200, 100]);
  });
});
