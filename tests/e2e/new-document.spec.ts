import { test, expect, dialog, paste, toastText, quartersFile } from './helpers';
import type { Page } from '@playwright/test';

/**
 * File → New with a picture in the clipboard: its size is the first preset, «Clipboard 250×40», and the window opens
 * with it where the clipboard can be read without asking the user (the desktop app, which reads it itself; Chromium,
 * once reading it is allowed). Where reading would ask (Chromium before it is allowed, Safari, which shows a Paste
 * button), opening the window reads nothing: the preset («Clipboard», first too) reads the clipboard when clicked. The
 * window waits a moment for the answer before it opens; one slower than that comes into a place kept at the end of the
 * row, where it moves no other preset.
 */

/**
 * With `on`, the window waits as long as it takes for an answer that comes by itself: on a busy machine one of a few
 * milliseconds took longer than the wait (CLIP_WAIT_MS, 400), and its preset came last, as that of a slow answer does.
 */
const patient = (page: Page, on: boolean) => page.evaluate(on => {
  const w = window as any, real: typeof setTimeout = (w.__realTimeout ??= window.setTimeout.bind(window));
  w.setTimeout = on ? (f: TimerHandler, ms?: number, ...rest: unknown[]) => real(f, ms === 400 ? 20_000 : ms, ...rest) : real;
}, on);

/**
 * The browser's clipboard, replaced in the page where the app reads it: what it holds (a w × h PNG, text only, or
 * 'refused': reading fails, as when Safari's Paste button is dismissed), whether reading it is allowed already
 * (`allowed`: the permission query answers 'granted'; otherwise the browser's own answer stays: 'prompt' in Chromium,
 * an error in WebKit), and `held`: the answer waits until `window.__releaseClipboard()`. Counts the reads in
 * `window.__clipboardReads`.
 */
async function clipboard(page: Page, o: { holds: [number, number] | 'text' | 'refused'; allowed?: boolean; held?: boolean }) {
  await patient(page, !o.held);
  return page.evaluate(async ({ holds, allowed, held }) => {
    const w = window as any;
    let blob: Blob | null = null;
    if (holds === 'text') blob = new Blob(['words'], { type: 'text/plain' });
    else if (holds !== 'refused') {
      const c = document.createElement('canvas');
      [c.width, c.height] = holds;
      c.getContext('2d')!.fillRect(0, 0, 4, 4);
      blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
    }
    const gate = held ? new Promise<void>(res => { w.__releaseClipboard = res; }) : null;
    w.__clipboardReads = 0;
    navigator.clipboard.read = async () => {
      w.__clipboardReads++;
      await gate;
      if (!blob) throw new DOMException('The request is not allowed by the user agent.', 'NotAllowedError');
      return [{ types: [blob.type], getType: async () => blob, presentationStyle: 'unspecified' } as unknown as ClipboardItem];
    };
    if (allowed) {
      const query = navigator.permissions?.query?.bind(navigator.permissions);
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: { query: async (d: PermissionDescriptor) => (d.name === ('clipboard-read' as PermissionName) ? { state: 'granted' } : query!(d)) },
      });
    }
  }, o);
}
const reads = (page: Page) => page.evaluate(() => (window as any).__clipboardReads as number);
/**
 * How the system clipboard takes what PhotoPane copies: true the write goes through, false it is refused (as WebKit may
 * refuse it), 'held' it is under way until `window.__finishWrite()`.
 */
const systemWrites = (page: Page, ok: boolean | 'held') => page.evaluate(ok => {
  navigator.clipboard.write = async () => {
    if (ok === 'held') await new Promise(res => { (window as any).__finishWrite = res; });
    else if (!ok) throw new DOMException('The request is not allowed by the user agent.', 'NotAllowedError');
  };
}, ok);
/** Copies (30, 20) 50 × 40 of the picture open in PhotoPane (PhotoPane's own copy kept). */
const copyPart = (page: Page) => page.evaluate(async () => {
  const pp = window.__photopane;
  await pp.select({ rect: [30, 20, 50, 40] });
  await pp.run('copy');
});

/**
 * Ctrl+N, and the window standing still (its opening animation over, its first field focused). (The window opens a
 * moment after the keys, once the clipboard has answered: a window closed just before is gone first, not taken for it.)
 */
async function newDocument(page: Page) {
  await expect(page.locator('.dlg-overlay.closing')).toHaveCount(0);
  await page.keyboard.press('Control+n');
  const dlg = dialog(page, 'New Document');
  await expect(dlg).toBeVisible();
  await dlg.evaluate(card => Promise.all([card, card.parentElement!].flatMap(e => e.getAnimations()).map(a => a.finished)));
  await expect(dlg.locator('input:focus')).toHaveCount(1);
  return dlg;
}
const field = (page: Page, label: string) => dialog(page, 'New Document').locator('.form-row', { has: page.locator('label', { hasText: new RegExp(`^${label}$`) }) }).locator('input.num-input');
/** The presets shown, the chosen ones marked with *. */
const presets = (page: Page) => dialog(page, 'New Document').locator('.preset-row button.chip').evaluateAll(cs =>
  cs.filter(c => getComputedStyle(c).visibility !== 'hidden').map(c => c.textContent + (c.classList.contains('on') ? ' *' : '')));
const preset = (page: Page, label: string) => dialog(page, 'New Document').locator('.preset-row button.chip', { hasText: label });
const clipPreset = (page: Page) => dialog(page, 'New Document').locator('.preset-row .chip.clip');
const size = (page: Page) => page.evaluate(() => { const d = window.__photopane.document(); return [d.width, d.height]; });
const docCount = (page: Page) => page.evaluate(() => window.__photopane.documents().length);
/** Where the other presets and the window are on the screen. */
const layout = (page: Page) => dialog(page, 'New Document').evaluate(card => ({
  card: (({ top, height }) => ({ top, height }))(card.getBoundingClientRect()),
  presets: [...card.querySelectorAll('.preset-row button.chip:not(.clip)')].map(c => (({ left, top }) => [left, top])(c.getBoundingClientRect())),
}));
const STANDARD = ['Full HD 1920×1080', '4K 3840×2160', 'Instagram 1080×1080', 'Instagram Story 1080×1920', 'YouTube 1280×720', 'A4 300 dpi 2480×3508', '800×600'];

test.describe('New Document and the clipboard', () => {
  test('Ctrl+N opens with the size of the picture in the clipboard and its preset chosen; Create makes it', async ({ app }) => {
    await clipboard(app, { holds: [250, 40], allowed: true });
    await newDocument(app);
    await expect(field(app, 'Width')).toHaveValue('250');
    await expect(field(app, 'Height')).toHaveValue('40');
    expect(await presets(app)).toEqual(['Clipboard 250×40 *', ...STANDARD]);
    expect(await reads(app)).toBe(1);
    await app.keyboard.press('Enter');
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([250, 40]);
    expect(await app.evaluate(() => window.__photopane.document().ppi)).toBe(72);
    // another preset is chosen as before, and the clipboard's again
    await newDocument(app);
    await expect(clipPreset(app)).toHaveText('Clipboard 250×40');
    await preset(app, '800×600').click();
    await expect(field(app, 'Width')).toHaveValue('800');
    expect((await presets(app)).filter(p => p.endsWith('*'))).toEqual(['800×600 *']);
    await clipPreset(app).click();
    await expect(field(app, 'Width')).toHaveValue('250');
    await expect(field(app, 'Height')).toHaveValue('40');
    expect((await presets(app)).filter(p => p.endsWith('*'))).toEqual(['Clipboard 250×40 *']);
  });

  test('with no picture in the clipboard, the window keeps the size used last and shows no Clipboard preset', async ({ app }) => {
    await clipboard(app, { holds: 'text', allowed: true });
    await newDocument(app);
    await expect(field(app, 'Width')).toHaveValue('1920');
    await expect(field(app, 'Height')).toHaveValue('1080');
    await expect.poll(() => reads(app)).toBe(1);
    await app.evaluate(() => window.__photopane.settle());
    await expect(clipPreset(app)).toBeHidden();
    expect(await presets(app)).toEqual(['Full HD 1920×1080 *', ...STANDARD.slice(1)]);
    // the size used last
    await field(app, 'Width').fill('640');
    await field(app, 'Width').press('Tab');
    await field(app, 'Height').fill('480');
    await field(app, 'Height').press('Tab');
    await dialog(app, 'New Document').locator('.btn.primary').click();
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([640, 480]);
    await newDocument(app);
    await expect(field(app, 'Width')).toHaveValue('640');
    await expect(field(app, 'Height')).toHaveValue('480');
    await expect.poll(() => reads(app)).toBe(2);
    await app.evaluate(() => window.__photopane.settle());
    await expect(clipPreset(app)).toBeHidden();
  });

  test('where reading the clipboard would ask, opening the window reads nothing; the Clipboard preset reads it when clicked', async ({ app }) => {
    // (the browser's own permission: 'prompt' in Chromium, none in WebKit, where reading shows a Paste button)
    await clipboard(app, { holds: [250, 40] });
    await newDocument(app);
    await expect(clipPreset(app)).toHaveText('Clipboard');
    await expect(clipPreset(app)).toBeVisible();
    await app.evaluate(() => window.__photopane.settle());
    expect(await reads(app)).toBe(0);
    await expect(field(app, 'Width')).toHaveValue('1920');
    expect(await presets(app)).toEqual(['Clipboard', 'Full HD 1920×1080 *', ...STANDARD.slice(1)]);
    await clipPreset(app).click();
    await expect(field(app, 'Width')).toHaveValue('250');
    await expect(field(app, 'Height')).toHaveValue('40');
    expect(await reads(app)).toBe(1);
    expect(await presets(app)).toEqual(['Clipboard 250×40 *', ...STANDARD]);
    await dialog(app, 'New Document').locator('.btn.primary').click();
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([250, 40]);
  });

  test('the Clipboard preset with no picture in the clipboard says so and changes nothing', async ({ app }) => {
    await clipboard(app, { holds: 'text' });
    await newDocument(app);
    await clipPreset(app).click();
    await expect.poll(() => toastText(app)).toContain('There is no image in the clipboard');
    await expect(field(app, 'Width')).toHaveValue('1920');
    await expect(field(app, 'Height')).toHaveValue('1080');
    await expect(clipPreset(app)).toHaveText('Clipboard');
  });

  test('the Clipboard preset says nothing when reading is refused (Safari\'s Paste button dismissed), as Edit → Paste', async ({ app }) => {
    await clipboard(app, { holds: 'refused' });
    await newDocument(app);
    await clipPreset(app).click();
    await expect.poll(() => reads(app)).toBe(1);
    await app.evaluate(() => window.__photopane.settle());
    expect(await toastText(app)).toEqual([]);
    await expect(field(app, 'Width')).toHaveValue('1920');
    await expect(clipPreset(app)).toHaveText('Clipboard');
  });

  test('the Clipboard preset takes no picture copied in PhotoPane once the clipboard holds something newer; it does where reading is refused, or where the copy never reached the clipboard', async ({ app }) => {
    // a 50 × 40 part of a picture copied in PhotoPane (its own copy kept, and written into the system clipboard), then
    // text copied in another program
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await systemWrites(app, true);
    await copyPart(app);
    expect(await app.evaluate(() => [window.__photopane.app.clipboard!.canvas.width, window.__photopane.app.clipboard!.canvas.height])).toEqual([50, 40]);
    await clipboard(app, { holds: 'text' });
    await newDocument(app);
    await clipPreset(app).click();
    await expect.poll(() => toastText(app)).toContain('There is no image in the clipboard');
    await expect(field(app, 'Width')).toHaveValue('1920');
    await expect(field(app, 'Height')).toHaveValue('1080');
    await expect(clipPreset(app)).toHaveText('Clipboard');
    await app.keyboard.press('Escape');
    await expect(dialog(app, 'New Document')).toHaveCount(0);

    // the system clipboard not read (Safari's Paste button dismissed): PhotoPane's own copy, as Edit → Paste takes it
    await clipboard(app, { holds: 'refused' });
    await newDocument(app);
    await clipPreset(app).click();
    await expect(field(app, 'Width')).toHaveValue('50');
    await expect(field(app, 'Height')).toHaveValue('40');
    await expect(clipPreset(app)).toHaveText('Clipboard 50×40');
    await app.keyboard.press('Escape');
    await expect(dialog(app, 'New Document')).toHaveCount(0);

    // copied again, its write into the system clipboard refused (as WebKit may refuse it): the text there is older
    // than PhotoPane's copy, which is taken, as Edit → Paste takes it
    await systemWrites(app, false);
    await copyPart(app);
    await clipboard(app, { holds: 'text' });
    await newDocument(app);
    await clipPreset(app).click();
    await expect(field(app, 'Width')).toHaveValue('50');
    await expect(field(app, 'Height')).toHaveValue('40');
    await expect(clipPreset(app)).toHaveText('Clipboard 50×40');
  });

  test('a size typed before the clipboard answers is kept; the preset still offers the picture\'s size', async ({ app }) => {
    await clipboard(app, { holds: [250, 40], allowed: true, held: true });
    await newDocument(app);
    await expect.poll(() => reads(app)).toBe(1);
    // typed, not yet taken by the field (no Enter, no Tab)
    await field(app, 'Width').fill('64');
    await app.evaluate(() => (window as any).__releaseClipboard());
    await expect(clipPreset(app)).toHaveText('Clipboard 250×40');
    await expect(field(app, 'Width')).toHaveValue('64');
    await expect(field(app, 'Height')).toHaveValue('1080');
    await expect(clipPreset(app)).not.toHaveClass(/\bon\b/);
    await field(app, 'Width').press('Tab');
    await dialog(app, 'New Document').locator('.btn.primary').click();
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([64, 1080]);
  });

  test('a preset clicked before the clipboard answers is kept', async ({ app }) => {
    await clipboard(app, { holds: [250, 40], allowed: true, held: true });
    await newDocument(app);
    await expect.poll(() => reads(app)).toBe(1);
    await preset(app, '800×600').click();
    await app.evaluate(() => (window as any).__releaseClipboard());
    await expect(clipPreset(app)).toHaveText('Clipboard 250×40');
    await expect(field(app, 'Width')).toHaveValue('800');
    await expect(field(app, 'Height')).toHaveValue('600');
    expect((await presets(app)).filter(p => p.endsWith('*'))).toEqual(['800×600 *']);
  });

  test('the window closed before the clipboard answers stays closed, and nothing is made', async ({ app }) => {
    await clipboard(app, { holds: [250, 40], allowed: true, held: true });
    await newDocument(app);
    await expect.poll(() => reads(app)).toBe(1);
    await app.keyboard.press('Escape');
    await expect(dialog(app, 'New Document')).toHaveCount(0);
    await app.evaluate(() => (window as any).__releaseClipboard());
    await app.evaluate(() => window.__photopane.settle());
    expect(await docCount(app)).toBe(0);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
  });

  test('an answer slower than the window\'s wait: the window opens without it, and the answer, last, moves no other preset and leaves the window\'s size as it is', async ({ app }) => {
    for (const holds of [[3840, 2160], 'text'] as const) {
      await clipboard(app, { holds: holds as [number, number] | 'text', allowed: true, held: true });
      await newDocument(app);
      await expect.poll(() => reads(app)).toBe(1);
      await expect(clipPreset(app)).toBeHidden();
      expect(await presets(app)).toEqual(['Full HD 1920×1080 *', ...STANDARD.slice(1)]);
      const before = await layout(app);
      await app.evaluate(() => (window as any).__releaseClipboard());
      if (holds === 'text') { await app.evaluate(() => window.__photopane.settle()); await expect(clipPreset(app)).toBeHidden(); }
      else {
        await expect(clipPreset(app)).toHaveText('Clipboard 3840×2160');
        // (last; «4K» is of the same size)
        expect(await presets(app)).toEqual(['Full HD 1920×1080', '4K 3840×2160 *', ...STANDARD.slice(2), 'Clipboard 3840×2160 *']);
      }
      expect(await layout(app), String(holds)).toEqual(before);
      await app.keyboard.press('Escape');
      await expect(dialog(app, 'New Document')).toHaveCount(0);
    }
  });

  test('an answer in time: the window opens with the Clipboard preset first, or with none and no gap for it, and nothing moves after', async ({ app }) => {
    // (the permission allowed once stays so in the page: asking first)
    for (const holds of ['ask', [3840, 2160], 'text'] as const) {
      await clipboard(app, holds === 'ask' ? { holds: [250, 40] } : { holds: holds as [number, number] | 'text', allowed: true });
      await newDocument(app);
      const row = dialog(app, 'New Document').locator('.preset-row');
      const first = await row.evaluate(r => {
        const c = r.firstElementChild!;
        return { text: c.textContent, left: c.getBoundingClientRect().left - r.getBoundingClientRect().left, slots: r.querySelectorAll('.chip-slot').length };
      });
      expect(first, String(holds)).toEqual({ text: holds === 'text' ? STANDARD[0] : holds === 'ask' ? 'Clipboard' : 'Clipboard 3840×2160', left: 0, slots: 0 });
      const before = await layout(app);
      await app.evaluate(() => window.__photopane.settle());
      await app.waitForTimeout(300);
      expect(await layout(app), String(holds)).toEqual(before);
      await app.keyboard.press('Escape');
      await expect(dialog(app, 'New Document')).toHaveCount(0);
    }
  });

  test('Enter creates the document right after a preset is clicked', async ({ app }) => {
    await clipboard(app, { holds: 'text', allowed: true });
    await newDocument(app);
    await preset(app, '800×600').click();
    await expect(field(app, 'Width')).toHaveValue('800');
    await app.keyboard.press('Enter');
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([800, 600]);
  });

  test('Enter creates the document after a preset clicked with the mouse while another preset has the focus from Tab', async ({ app }) => {
    await clipboard(app, { holds: 'text', allowed: true });
    await newDocument(app);
    // Tab to «4K» (Safari's way to buttons with Tab may be off: then it is given the focus as Tab would)
    const fourK = preset(app, '4K 3840×2160');
    for (let i = 0; i < 12 && !(await fourK.evaluate(b => b === document.activeElement)); i++) await app.keyboard.press('Tab');
    if (!(await fourK.evaluate(b => b === document.activeElement))) await fourK.focus();
    await preset(app, '800×600').click();
    await expect(field(app, 'Width')).toHaveValue('800');
    await app.keyboard.press('Enter');
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([800, 600]);
    await expect(dialog(app, 'New Document')).toHaveCount(0);
    // a preset chosen with the keyboard keeps the focus, and Enter on it chooses it again, as before
    await newDocument(app);
    for (let i = 0; i < 12 && !(await fourK.evaluate(b => b === document.activeElement)); i++) await app.keyboard.press('Tab');
    if (!(await fourK.evaluate(b => b === document.activeElement))) await fourK.focus();
    await app.keyboard.press('Space');
    await expect(field(app, 'Width')).toHaveValue('3840');
    expect(await fourK.evaluate(b => b === document.activeElement)).toBe(true);
  });

  test('New from Clipboard with no picture in the clipboard says so', async ({ app }) => {
    await clipboard(app, { holds: 'text' });
    // (not waited for: on a slow machine its message, shown for three seconds, was gone by then)
    await app.evaluate(() => { void window.__photopane.run('newFromClipboard'); });
    await expect.poll(() => toastText(app)).toContain('There is no image in the clipboard');
    expect(await docCount(app)).toBe(0);
  });

  test('a picture pasted with nothing open, or opened by New from Clipboard, is in no file: it is marked unsaved and closing asks; an empty document or an opened file closes at once', async ({ app }) => {
    const mark = app.locator('.tab .tab-dirty'), question = dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "Untitled" before closing?' });
    const close = () => app.evaluate(() => { void window.__photopane.run('close'); });
    await clipboard(app, { holds: [250, 40] });
    const file = await quartersFile(app, 80, 30);
    for (const [what, make, w] of [
      ['Ctrl+V', () => paste(app, file), 80],
      ['Edit → Paste', () => app.evaluate(() => window.__photopane.run('paste')), 250],
      ['New from Clipboard', () => app.evaluate(() => window.__photopane.run('newFromClipboard')), 250],
    ] as const) {
      await make();
      await expect.poll(() => docCount(app), what).toBe(1);
      expect((await size(app))[0], what).toBe(w);
      await expect(mark, what).toHaveCount(1);
      await close();
      await expect(question, what).toBeVisible();
      await question.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await docCount(app), what).toBe(1);
      await close();
      await question.getByRole('button', { name: 'Don\'t Save', exact: true }).click();
      await expect.poll(() => docCount(app), what).toBe(0);
      await expect(app.locator('.dlg')).toHaveCount(0);
    }

    for (const [what, make] of [
      ['File → New', async () => { await newDocument(app); await app.keyboard.press('Enter'); }],
      ['a file opened', () => app.evaluate(b => window.__photopane.openFile(b, 'q.png'), file)],
    ] as const) {
      await make();
      await expect.poll(() => docCount(app), what).toBe(1);
      await expect(mark, what).toHaveCount(0);
      await close();
      await expect.poll(() => docCount(app), what).toBe(0);
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('New from Clipboard opens no picture copied in PhotoPane once the clipboard holds something newer; it opens one that never reached the clipboard', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await systemWrites(app, true);
    await copyPart(app);
    // text copied in another program since
    await clipboard(app, { holds: 'text' });
    // (not waited for: on a slow machine its message, shown for three seconds, was gone by then)
    await app.evaluate(() => { void window.__photopane.run('newFromClipboard'); });
    await expect.poll(() => toastText(app)).toContain('There is no image in the clipboard');
    expect(await docCount(app)).toBe(1);

    // copied again, its write into the system clipboard refused (as WebKit may refuse it): PhotoPane's copy is newer
    await systemWrites(app, false);
    await copyPart(app);
    await app.evaluate(() => window.__photopane.run('newFromClipboard'));
    await expect.poll(() => docCount(app)).toBe(2);
    expect(await size(app)).toEqual([50, 40]);
  });

  test('while PhotoPane\'s copy is still being written into the clipboard, New from Clipboard and the Clipboard preset take it, not the picture copied before', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await clipboard(app, { holds: [250, 40] });
    await systemWrites(app, 'held');
    await copyPart(app);
    await newDocument(app);
    await clipPreset(app).click();
    await expect(field(app, 'Width')).toHaveValue('50');
    await expect(field(app, 'Height')).toHaveValue('40');
    await app.keyboard.press('Escape');
    await expect(dialog(app, 'New Document')).toHaveCount(0);
    await app.evaluate(() => window.__photopane.run('newFromClipboard'));
    await expect.poll(() => docCount(app)).toBe(2);
    expect(await size(app)).toEqual([50, 40]);
    // (the clipboard not read for either)
    expect(await reads(app)).toBe(0);
  });

  test('Chromium\'s own clipboard, once reading it is allowed: the copied picture\'s size', async ({ app, browserName }) => {
    test.skip(browserName !== 'chromium', 'only Chromium lets a page be allowed to read the clipboard');
    await app.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await app.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 333; c.height = 77;
      c.getContext('2d')!.fillRect(0, 0, 4, 4);
      const blob = await new Promise<Blob>(res => c.toBlob(b => res(b!), 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    });
    await newDocument(app);
    await expect(field(app, 'Width')).toHaveValue('333');
    await expect(field(app, 'Height')).toHaveValue('77');
    await expect(clipPreset(app)).toHaveText('Clipboard 333×77');
    await dialog(app, 'New Document').locator('.btn.primary').click();
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([333, 77]);
  });
});

/**
 * The desktop app (its bridge, window.__TAURI_INTERNALS__, stood in for in the page already loaded): the app reads the
 * system clipboard itself (clipboard_image_size, main.rs), without the Paste button of the macOS and Linux web views or
 * WebView2's permission prompt, and answers what it holds: a picture and its size, 'undecoded' (a picture it could not
 * decode, of a size not known), 'other' (text), 'nothing', or fails ('fails': held by another program). `held`: the
 * answer waits until `window.__releaseApp()`. The commands sent are recorded in `window.__sent`.
 */
async function desktopApp(page: Page, o: { answer: { width: number; height: number } | 'undecoded' | 'other' | 'nothing' | 'fails'; held?: boolean }) {
  await patient(page, !o.held);
  return page.evaluate(({ answer, held }) => {
    const w = window as any;
    const sent: string[] = (w.__sent = []);
    const gate = held ? new Promise<void>(res => { w.__releaseApp = res; }) : null;
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: () => 0,
      invoke: async (cmd: string) => {
        // (the window's own requests through the plugins left out)
        if (cmd.startsWith('plugin:')) return undefined;
        sent.push(cmd);
        if (cmd !== 'clipboard_image_size') return undefined;
        await gate;
        if (answer === 'fails') throw 'The native clipboard is not accessible due to being held by another party.';
        if (answer === 'undecoded') return { kind: 'image' };
        return typeof answer === 'string' ? { kind: answer } : { kind: 'image', ...answer };
      },
    };
  }, o);
}
const asked = (page: Page) => page.evaluate(() => ((window as any).__sent as string[]).filter(c => c === 'clipboard_image_size').length);

test.describe('New Document in the desktop app', () => {
  test('opens with the size of the picture in the clipboard, its preset first and chosen, the page reading nothing; Enter creates it', async ({ app }) => {
    // (the page's own clipboard holds another picture: it is not read)
    await clipboard(app, { holds: [640, 480], allowed: true });
    await desktopApp(app, { answer: { width: 250, height: 40 } });
    await newDocument(app);
    await expect(field(app, 'Width')).toHaveValue('250');
    await expect(field(app, 'Height')).toHaveValue('40');
    expect(await presets(app)).toEqual(['Clipboard 250×40 *', ...STANDARD]);
    expect(await asked(app)).toBe(1);
    expect(await reads(app)).toBe(0);
    await app.keyboard.press('Enter');
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([250, 40]);
    // another preset, then the clipboard's again, by mouse
    await newDocument(app);
    await preset(app, '800×600').click();
    await expect(field(app, 'Width')).toHaveValue('800');
    await clipPreset(app).click();
    await expect(field(app, 'Width')).toHaveValue('250');
    await expect(field(app, 'Height')).toHaveValue('40');
    expect((await presets(app)).filter(p => p.endsWith('*'))).toEqual(['Clipboard 250×40 *']);
    await app.keyboard.press('Enter');
    await expect.poll(() => docCount(app)).toBe(2);
    expect(await size(app)).toEqual([250, 40]);
    expect(await asked(app)).toBe(2);
    expect(await reads(app)).toBe(0);
  });

  test('with no picture in the clipboard: no Clipboard preset and no gap for it; the size used last', async ({ app }) => {
    await clipboard(app, { holds: [640, 480], allowed: true });
    for (const answer of ['other', 'nothing', 'fails'] as const) {
      await desktopApp(app, { answer });
      await newDocument(app);
      await expect(field(app, 'Width')).toHaveValue('1920');
      await expect(clipPreset(app)).toHaveCount(0);
      expect(await presets(app), answer).toEqual(['Full HD 1920×1080 *', ...STANDARD.slice(1)]);
      expect(await dialog(app, 'New Document').locator('.preset-row').evaluate(r => r.firstElementChild!.getBoundingClientRect().left - r.getBoundingClientRect().left)).toBe(0);
      await app.keyboard.press('Escape');
      await expect(dialog(app, 'New Document')).toHaveCount(0);
    }
    expect(await reads(app)).toBe(0);
  });

  test('the picture copied in PhotoPane: taken as Edit → Paste takes it, by what the app finds in the clipboard', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await clipboard(app, { holds: [640, 480], allowed: true });
    /** The window's presets for what the app finds, then closed. */
    const offered = async (answer: Parameters<typeof desktopApp>[1]['answer']) => {
      await desktopApp(app, { answer });
      await newDocument(app);
      const shown = await presets(app);
      const width = await field(app, 'Width').inputValue();
      await app.keyboard.press('Escape');
      await expect(dialog(app, 'New Document')).toHaveCount(0);
      return [shown[0], width];
    };
    // the copy reached the system clipboard: text there was copied after it (none); nothing at all there, or the
    // clipboard not read, leaves the copy (as some systems hand over nothing of what PhotoPane wrote)
    await systemWrites(app, true);
    await copyPart(app);
    expect(await offered('other')).toEqual(['Full HD 1920×1080 *', '1920']);
    expect(await offered('nothing')).toEqual(['Clipboard 50×40 *', '50']);
    expect(await offered('fails')).toEqual(['Clipboard 50×40 *', '50']);
    // a picture there is newer than the copy
    expect(await offered({ width: 300, height: 200 })).toEqual(['Clipboard 300×200 *', '300']);
    // the copy never reached the clipboard (its write refused, as WebKit may refuse it): newer than the text there
    await systemWrites(app, false);
    await copyPart(app);
    expect(await offered('other')).toEqual(['Clipboard 50×40 *', '50']);
    // while the copy is still being written there, the clipboard holds what was copied before: not asked
    await systemWrites(app, 'held');
    await copyPart(app);
    expect(await offered({ width: 300, height: 200 })).toEqual(['Clipboard 50×40 *', '50']);
    expect(await asked(app)).toBe(0);
    expect(await reads(app)).toBe(0);
  });

  test('an answer slower than the window\'s wait: the window opens without it; a size typed meanwhile is kept, the preset comes last', async ({ app }) => {
    await desktopApp(app, { answer: { width: 250, height: 40 }, held: true });
    // (Ctrl+N twice while the window waits for the answer: the one window)
    await app.keyboard.press('Control+n');
    await newDocument(app);
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual(['New Document']);
    expect(await asked(app)).toBe(1);
    await expect(clipPreset(app)).toBeHidden();
    const before = await layout(app);
    // typed, not yet taken by the field (no Enter, no Tab)
    await field(app, 'Width').fill('64');
    await app.evaluate(() => (window as any).__releaseApp());
    await expect(clipPreset(app)).toHaveText('Clipboard 250×40');
    // (the width typed counts once the field takes it)
    expect(await presets(app)).toEqual(['Full HD 1920×1080 *', ...STANDARD.slice(1), 'Clipboard 250×40']);
    expect(await layout(app)).toEqual(before);
    await expect(field(app, 'Width')).toHaveValue('64');
    await expect(field(app, 'Height')).toHaveValue('1080');
    await field(app, 'Width').press('Tab');
    await dialog(app, 'New Document').locator('.btn.primary').click();
    await expect.poll(() => docCount(app)).toBe(1);
    expect(await size(app)).toEqual([64, 1080]);
  });

  test('a picture the app could not decode: «Clipboard» first, its size read through the page when clicked, also over a picture copied in PhotoPane', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    for (const ownCopy of [false, true]) {
      if (ownCopy) { await systemWrites(app, true); await copyPart(app); }
      await clipboard(app, { holds: [250, 40] });
      await desktopApp(app, { answer: 'undecoded' });
      await newDocument(app);
      expect(await presets(app), String(ownCopy)).toEqual(['Clipboard', 'Full HD 1920×1080 *', ...STANDARD.slice(1)]);
      await expect(field(app, 'Width')).toHaveValue('1920');
      expect(await reads(app)).toBe(0);
      await clipPreset(app).click();
      await expect(field(app, 'Width')).toHaveValue('250');
      await expect(field(app, 'Height')).toHaveValue('40');
      expect(await presets(app)).toEqual(['Clipboard 250×40 *', ...STANDARD]);
      expect(await reads(app)).toBe(1);
      await app.keyboard.press('Escape');
      await expect(dialog(app, 'New Document')).toHaveCount(0);
    }
  });

  test('keys pressed while the window waits for the clipboard\'s answer do not reach the editor under it', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await app.evaluate(() => window.__photopane.setTool('brush'));
    await desktopApp(app, { answer: { width: 250, height: 40 }, held: true });
    await app.keyboard.press('Control+n');
    // V (the Move tool), Ctrl+Alt+I (Image Size), still before the window opens
    await app.keyboard.press('v');
    await app.keyboard.press('Control+Alt+i');
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual([]);
    await expect(dialog(app, 'New Document')).toBeVisible();
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.dialogs())).toEqual(['New Document']);
    expect(await app.evaluate(() => window.__photopane.tool().id)).toBe('brush');
    await app.evaluate(() => (window as any).__releaseApp());
    await expect(clipPreset(app)).toHaveText('Clipboard 250×40');
    await app.keyboard.press('Escape');
    await expect(dialog(app, 'New Document')).toHaveCount(0);
    // the editor's keys work again once the window is gone
    await app.keyboard.press('v');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).toBe('move');
  });

  test('Russian: «Буфер обмена 250×40» first', async ({ app }) => {
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await desktopApp(app, { answer: { width: 250, height: 40 } });
    await app.keyboard.press('Control+n');
    const dlg = dialog(app, 'Новый документ');
    await expect(dlg.locator('.preset-row .chip').first()).toHaveText('Буфер обмена 250×40');
    await expect(dlg.locator('.preset-row .chip.clip')).toHaveAttribute('data-tip', 'Размер изображения из буфера обмена');
  });
});
