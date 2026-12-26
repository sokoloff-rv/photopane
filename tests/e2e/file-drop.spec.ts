import { test, expect, expectColor, pixel, quartersFile, decode, dialog, unb64, holdDecoding, decoded, QUARTERS } from './helpers';
import type { Page } from '@playwright/test';

test('dropping a file on the tab strip opens it with its own canvas', async ({ app }) => {
  await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 100, name: 'Original', background: '#ffffff' }));
  const buffer = Buffer.from(await quartersFile(app, 64, 48), 'base64');
  await app.locator('.tabs').drop({ files: { name: 'Dropped.png', mimeType: 'image/png', buffer } });

  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Original', 'Dropped']);
  await expect(app.locator('.tab.on .tab-name')).toHaveText('Dropped');
  expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 64, height: 48, layerCount: 1 });
  expectColor(await pixel(app, 8, 8), QUARTERS.red);
  await app.locator('.tab-name', { hasText: 'Original' }).click();
  await expect(app.locator('.tab.on .tab-name')).toHaveText('Original');
  expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 120, height: 100, layerCount: 1 });
  expectColor(await pixel(app, 8, 8), [255, 255, 255, 255]);
});

test('dropping a file on the canvas adds a centred layer to the active document', async ({ app }) => {
  await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 100, name: 'Original', background: '#ffffff' }));
  const buffer = Buffer.from(await quartersFile(app, 64, 48), 'base64');
  await app.locator('.viewport:not(.hidden) .vp-overlay').drop({ files: { name: 'Dropped.png', mimeType: 'image/png', buffer } });

  await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'Dropped']);
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Original •']);
  expect(await app.evaluate(() => window.__photopane.layer())).toMatchObject({ x: 28, y: 26, width: 64, height: 48 });
  expectColor(await pixel(app, 36, 34), QUARTERS.red);
  expectColor(await pixel(app, 8, 8), [255, 255, 255, 255]);
  await app.keyboard.press('Control+z');
  await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background']);
  await expect.poll(() => pixel(app, 36, 34)).toEqual([255, 255, 255, 255]);
});

test('files dropped on the canvas, still being read when another tab is chosen, go into the picture they were dropped on, as one step; the tab chosen stays', async ({ app }) => {
  const docs = () => app.evaluate(() => window.__photopane.app.docs.map(d => d.name + (d === window.__photopane.app.doc ? ' (shown)' : '') + ': ' + d.layers.map(l => l.name).join(', ')));
  const psd = await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 40, height: 30, name: 'Card', background: '#ffffff' });
    const b = pp.base64(await pp.exportBytes('psd'));
    await pp.closeAll();
    for (const name of ['Other', 'Original']) await pp.newDocument({ width: 120, height: 100, name });
    return b;
  });
  const buffer = Buffer.from(await quartersFile(app, 64, 48), 'base64');
  const canvas = app.locator('.viewport:not(.hidden) .vp-overlay');
  await holdDecoding(app);
  await canvas.drop({ files: [{ name: 'One.png', mimeType: 'image/png', buffer }, { name: 'Card.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(psd, 'base64') }, { name: 'Two.png', mimeType: 'image/png', buffer }] });
  await app.locator('.tab-name', { hasText: 'Other' }).click();
  await decoded(app);
  await expect.poll(docs).toEqual(['Other (shown): Background', 'Original: Background, One, Card, Two']);
  await app.locator('.tab-name', { hasText: 'Original' }).click();
  await expect.poll(() => app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new', 'h.place']);

  // Ctrl+T right after a drop takes the picture dropped
  await holdDecoding(app);
  await canvas.drop({ files: { name: 'Three.png', mimeType: 'image/png', buffer } });
  await app.keyboard.press('Control+t');
  await decoded(app);
  await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(true);
  await app.keyboard.press('ArrowRight');
  await app.keyboard.press('Enter');
  await expect.poll(() => app.evaluate(() => window.__photopane.app.doc!.layers.slice(-2).map(l => [l.name, l.x]))).toEqual([['Two', 28], ['Three', 29]]);
});

/**
 * The desktop app, stood in for in the page: a disk in memory (read and written as safewrite.ts does, through a
 * temporary file and a rename), and the app telling where dropped files are, `paths` in their order (null: not the
 * user's own file): on Windows by an event after a message through WebView2, on a Mac by a command. What it was asked is
 * kept in `window.__asked`, the paths the system's save window was opened for in `window.__saveWindow`; `window.__pick`:
 * what File → Open picks. Files the system hands over are the user's own unless they lie in the temporary folder. `delay`:
 * how long the app takes to answer about a drop, ms (the files are on a disk that sleeps).
 */
async function desktopApp(page: Page, system: 'Windows' | 'macOS', paths: (string | null)[], delay = 20) {
  await page.evaluate(({ system, paths, delay }) => {
    const w = window as any, callbacks = new Map<number, (e: unknown) => void>();
    let ids = 0;
    w.__disk = {}; w.__asked = []; w.__saveWindow = [];
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: system === 'Windows' ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' });
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_: string, id: number) => { callbacks.delete(id); } };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
      transformCallback: (f: (e: unknown) => void) => { callbacks.set(++ids, f); return ids; },
      invoke: async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
        if (cmd === 'plugin:event|listen') return args.handler;
        if (cmd === 'plugin:fs|write_file') { w.__disk[decodeURIComponent(options!.headers!.path)] = new Uint8Array(args).slice(); return undefined; }
        if (cmd === 'plugin:fs|rename') { w.__disk[args.newPath] = w.__disk[args.oldPath]; delete w.__disk[args.oldPath]; return undefined; }
        if (cmd === 'plugin:fs|read_file') return w.__disk[args.path].slice().buffer;
        if (cmd === 'plugin:dialog|open') return w.__pick;
        if (cmd === 'are_own_files') return args.paths.map((p: string) => !/\\Temp\\|^\/var\/folders\//.test(p));
        if (cmd === 'plugin:dialog|save') { w.__saveWindow.push(args.options.defaultPath); return null; }
        if (cmd === 'dragged_files') { w.__asked.push(cmd); await new Promise(r => setTimeout(r, delay)); return paths; }
        return undefined;
      },
    };
    const webview = { postMessageWithAdditionalObjects: (text: string, files: File[]) => {
      w.__asked.push(files.map(f => f.name));
      const n = Number(text.split(':')[1]);
      setTimeout(() => { for (const f of [...callbacks.values()]) f({ event: 'dropped-files', id: 1, payload: [n, paths] }); }, delay);
    } };
    Object.defineProperty(window, 'chrome', { configurable: true, value: system === 'Windows' ? { webview } : undefined });
  }, { system, paths, delay });
}
const disk = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries((window as any).__disk as Record<string, Uint8Array>).map(([p, b]) => [p, window.__photopane.base64(b)])));
const asked = (page: Page) => page.evaluate(() => (window as any).__asked as unknown[]);
const ext = (page: Page) => page.locator('.tab.on').evaluate(e => e.querySelector('.tab-ext')?.getAttribute('data-ext') ?? null);
/** The extension each tab shows: that of the file Ctrl+S writes into. */
const exts = (page: Page) => page.locator('.tab').evaluateAll(l => l.map(e => e.querySelector('.tab-ext')?.getAttribute('data-ext') ?? ''));
/** The system hands files over (a double click, «Open with»). */
const handOver = (page: Page, ...paths: string[]) => page.evaluate(async paths => { await window.__photopane.internals.desktop.openPaths(paths); await window.__photopane.settle(); }, paths);
const png = async (page: Page, name: string) => ({ name, mimeType: 'image/png', buffer: Buffer.from(await quartersFile(page, 64, 48), 'base64') });
const paint = (page: Page) => page.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 8, h: 8 }, '#000000'));

for (const system of ['Windows', 'macOS'] as const) test.describe(`in the ${system} app`, () => {
  const folder = system === 'Windows' ? 'C:\\Users\\me\\Мои фото, 2026\\' : '/Users/me/Мои фото, 2026/';

  test('a PSD dropped on the window is written back into its file by Ctrl+S, nothing asked', async ({ app }) => {
    const path = folder + 'Card.psd';
    await desktopApp(app, system, [path]);
    const psd = await app.evaluate(async () => {
      await window.__photopane.newDocument({ width: 40, height: 30, name: 'Card', background: '#ffffff' });
      await window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#ff0000' });
      const b = window.__photopane.base64(await window.__photopane.exportBytes('psd'));
      await window.__photopane.closeAll();
      return b;
    });
    // (with no picture open, anywhere)
    await app.locator('.viewport:not(.hidden)').drop({ files: { name: 'Card.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from(psd, 'base64') } });
    await expect(app.locator('.tab.on .tab-name')).toHaveText('Card');
    expect(await ext(app)).toBe('.psd');
    expect(await asked(app)).toEqual([system === 'Windows' ? ['Card.psd'] : 'dragged_files']);
    // (where it is, for the tab's menu and File → Open Recent, as for a file opened by File → Open)
    expect(await app.evaluate(() => window.__photopane.internals.desktop.docPath(window.__photopane.app.doc!))).toBe(path);
    expect(await app.evaluate(() => JSON.parse(localStorage.getItem('pp.recentFiles')!))).toEqual([path]);

    await app.evaluate(() => window.__photopane.setLayer(undefined, { x: 20 }));
    await app.evaluate(() => window.__photopane.run('save'));
    await expect.poll(async () => Object.keys(await disk(app))).toEqual([path]);
    await expect(app.locator('.dlg')).toHaveCount(0);
    await expect(app.locator('.tab.on .tab-name')).toHaveText('Card');
    // (read back: the layers, the moved one where it was moved)
    const saved = (await disk(app))[path];
    await app.evaluate(b => window.__photopane.openFile(b, 'Read.psd'), saved);
    expect(await app.evaluate(() => window.__photopane.layers().map(l => [l.name, l.x]))).toEqual([['Background', 0], ['Mark', 20]]);
  });

  test('several files dropped on the tab strip each keep their own; one that is no file of the user\'s gets the save window', async ({ app }) => {
    await desktopApp(app, system, [folder + 'one.png', null, folder + 'three.png']);
    await app.evaluate(() => window.__photopane.newDocument({ width: 30, height: 20, name: 'Original' }));
    await app.locator('.tabs').drop({ files: [await png(app, 'one.png'), await png(app, 'from a page.png'), await png(app, 'three.png')] });
    const names = app.locator('.tabs-list .tab-name');
    await expect(names).toHaveText(['Original', 'one', 'from a page •', 'three']);
    expect(await exts(app)).toEqual(['', '.png', '', '.png']);
    for (const i of [3, 1]) {
      await names.nth(i).click();
      await paint(app);
      await app.evaluate(() => window.__photopane.run('save'));
      await expect(names.nth(i)).toHaveText(['', 'one', '', 'three'][i]);
    }
    const written = await disk(app);
    expect(Object.keys(written).sort()).toEqual([folder + 'one.png', folder + 'three.png']);
    for (const b of Object.values(written)) {
      const back = await decode(app, unb64(b), [[3, 3], [12, 12]]);
      expectColor(back.colors[0], [0, 0, 0, 255]);
      expectColor(back.colors[1], QUARTERS.red);
    }
    await names.nth(2).click();
    await paint(app);
    void app.evaluate(() => { void window.__photopane.run('save'); });
    await expect(dialog(app, 'Save As')).toBeVisible();
    expect(Object.keys(await disk(app))).toHaveLength(2);
  });

  test('a picture dropped from a letter or a page, in no file of the user\'s, is unsaved: closing it asks', async ({ app }) => {
    // (a Mac names no files then)
    await desktopApp(app, system, system === 'Windows' ? [null] : []);
    await app.locator('.viewport:not(.hidden)').drop({ files: await png(app, 'from a page.png') });
    await expect(app.locator('.tab.on .tab-name')).toHaveText('from a page •');
    await app.locator('.tab.on').getByRole('button', { name: 'Close' }).click();
    const question = dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "from a page" before closing?' });
    await question.getByRole('button', { name: 'Save', exact: true }).click();
    const save = dialog(app, 'Save As');
    await expect(save.locator('input.text-input')).toHaveValue('from a page');
    await save.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.tab.on .tab-name')).toHaveText('from a page •');
  });

  test('a picture opened straight from a letter, a program\'s temporary copy, is not tied to it; one picked in the Open window is', async ({ app }) => {
    const copy = (system === 'Windows' ? 'C:\\Users\\me\\AppData\\Local\\Temp\\' : '/var/folders/zz/T/') + 'from a letter.png', own = folder + 'own.png';
    await desktopApp(app, system, []);
    const bytes = await quartersFile(app, 64, 48);
    await app.evaluate(([b, ...paths]) => { for (const p of paths) (window as any).__disk[p] = window.__photopane.bytes(b).slice(); }, [bytes, copy, own]);
    await handOver(app, copy, own);
    const names = app.locator('.tabs-list .tab-name'), recent = () => app.evaluate(() => JSON.parse(localStorage.getItem('pp.recentFiles')!));
    // (not marked unsaved: attachments are mostly opened to be looked at)
    await expect(names).toHaveText(['from a letter', 'own']);
    expect(await exts(app)).toEqual(['', '.png']);
    await expect.poll(recent).toEqual([own]);

    await names.first().click();
    await paint(app);
    void app.evaluate(() => { void window.__photopane.run('save'); });
    const save = dialog(app, 'Save As');
    await expect(save.locator('input.text-input')).toHaveValue('from a letter');
    expect((await disk(app))[copy]).toBe(bytes);
    await save.getByRole('button', { name: 'Cancel', exact: true }).click();

    await app.evaluate(p => { (window as any).__pick = [p]; }, copy);
    await app.evaluate(() => window.__photopane.run('open'));
    await expect(names).toHaveText(['from a letter •', 'own', 'from a letter']);
    expect(await exts(app)).toEqual(['', '.png', '.png']);
    await expect.poll(recent).toEqual([copy, own]);
    // (handed over by the system now, that tab is shown)
    await names.nth(1).click();
    await handOver(app, copy);
    await expect(app.locator('.tab.on .tab-name')).toHaveText('from a letter');
    await expect(names).toHaveCount(3);
  });

  test('while the app looks for a dropped file on a slow disk the editor takes nothing; the file is tied once found', async ({ app }) => {
    await desktopApp(app, system, [folder + 'slow.png'], 2500);
    await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 100, name: 'Original' }));
    await app.locator('.tabs').drop({ files: await png(app, 'slow.png') });
    // (a window opened now would stay over the new picture, though made for the one shown before)
    await app.keyboard.press('Control+Alt+i');
    await expect(app.locator('.busy-text')).toBeVisible();
    await expect(app.locator('.busy-text')).toHaveText('Opening the file…');
    await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Original']);
    await expect(app.locator('.dlg')).toHaveCount(0);

    await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Original', 'slow']);
    expect(await ext(app)).toBe('.png');
    await expect(app.locator('.busy')).toHaveCount(0);
    await expect(app.locator('.dlg')).toHaveCount(0);
    // (and the editor takes them again)
    await app.keyboard.press('Control+Alt+i');
    await expect(dialog(app, 'Image Size')).toContainText('64 × 48');
  });
});

test('in the desktop app a file dropped where the system tells no paths (Linux) is not unsaved, nor is one dropped into a browser', async ({ app }) => {
  await app.locator('.viewport:not(.hidden)').drop({ files: await png(app, 'one.png') });
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['one']);
  await desktopApp(app, 'macOS', []);
  await app.evaluate(() => Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (X11; Linux x86_64)' }));
  await app.locator('.tabs').drop({ files: await png(app, 'two.png') });
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['one', 'two']);
  expect(await asked(app)).toEqual(['dragged_files']);
});

test('in the desktop app a file dropped on the canvas becomes a layer: the document is not tied to it', async ({ app }) => {
  await desktopApp(app, 'Windows', ['C:\\Pics\\Dropped.png']);
  await app.evaluate(() => window.__photopane.newDocument({ width: 120, height: 100, name: 'Original', background: '#ffffff' }));
  await app.locator('.viewport:not(.hidden) .vp-overlay').drop({ files: await png(app, 'Dropped.png') });
  await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'Dropped']);
  expect(await asked(app)).toEqual([]);
  expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ fileName: null, hasFile: false });
  expect(await ext(app)).toBeNull();
  await app.keyboard.press('Control+s');
  await expect(dialog(app, 'Save As')).toBeVisible();
  expect(await disk(app)).toEqual({});
});

test('in the desktop app a dropped GIF, a format not written, gets the save window, opened in the GIF\'s folder', async ({ app }) => {
  await desktopApp(app, 'Windows', ['C:\\Pics\\anim.gif']);
  // (one white pixel)
  const gif = Buffer.from('R0lGODdhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64');
  await app.locator('.viewport:not(.hidden)').drop({ files: { name: 'anim.gif', mimeType: 'image/gif', buffer: gif } });
  await expect(app.locator('.tab.on .tab-name')).toHaveText('anim');
  expect(await ext(app)).toBeNull();
  await app.keyboard.press('Control+s');
  const save = dialog(app, 'Save As');
  await save.getByRole('button', { name: 'PNG', exact: true }).click();
  await save.locator('.btn.primary').click();
  await expect.poll(() => app.evaluate(() => (window as any).__saveWindow)).toEqual(['C:\\Pics\\anim.png']);
  expect(await disk(app)).toEqual({});
});
