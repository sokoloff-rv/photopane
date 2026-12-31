import { test, expect, expectColor, dialog, quartersFile, QUARTERS, memoryFile, waitForWrites, decode, pixel, toastText, clickAt, startInDesktopApp, b64, unb64 } from './helpers';
import { psdFile } from '../helpers/psd';
import { readPsd } from 'ag-psd';
import type { Page } from '@playwright/test';

/*
 * One file, one tab. A file a document is tied to is not opened again: its tab is shown, with the document in it as it
 * is; one that another program has changed since is read again into that tab. And a file saved over from another tab
 * belongs to the document written into it: the one that had it is left whole, with no file and unsaved.
 */

const tab = (page: Page, name: string) =>
  page.locator('.tab', { has: page.locator('.tab-name', { hasText: new RegExp(`^${name}( •)?$`) }) });
const tabNames = (page: Page) => page.locator('.tabs-list .tab-name').allTextContents();
const active = (page: Page) => page.locator('.tab.on .tab-name');
/** The extension a tab shows: that of the file Ctrl+S writes into (null: it has none). */
const ext = (page: Page, name: string) => tab(page, name).evaluate(e => e.querySelector<HTMLElement>('.tab-ext')?.dataset.ext ?? null);
const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());
const info = (page: Page, id: number) => page.evaluate(id => ({ ...window.__photopane.document(id), steps: window.__photopane.history(id).steps }), id);
const paint = (page: Page, color: string, x = 0) => page.evaluate(([color, x]) => window.__photopane.fillRect(undefined, { x: x as number, y: 0, w: 6, h: 6 }, color as string), [color, x] as const);
const newDocument = (page: Page, name: string, background = '#ffffff') =>
  page.evaluate(([name, background]) => window.__photopane.newDocument({ width: 64, height: 48, name, background }).then(d => d.id), [name, background] as const);
const show = (page: Page, id: number) => page.evaluate(id => window.__photopane.activate(id), id);
const question = (page: Page, name: string) => dialog(page, 'PhotoPane').filter({ hasText: `Save changes to the document "${name}" before closing?` });
const message = (page: Page, text: string) => page.locator('.toast', { hasText: text });
const GIVEN = 'was open in another tab. The document there is unchanged but no longer linked to this file, so PhotoPane will ask where to save it.';
const RED = [255, 0, 0, 255], BLACK = [0, 0, 0, 255];

async function openRecent(page: Page, name: string) {
  await page.locator('.menu-btn', { hasText: 'File' }).click();
  await page.locator('.menu.open .menu-item.has-sub', { hasText: 'Open Recent' }).hover();
  await page.locator('.recent-item', { hasText: name }).click();
}
/** The save window that is open: another format or name chosen, then Save. */
async function confirmSave(page: Page, format?: string, name?: string) {
  const save = dialog(page, 'Save As');
  await expect(save).toBeVisible();
  if (format) await save.getByRole('button', { name: format, exact: true }).click();
  if (name) await save.locator('input.text-input').fill(name);
  await save.getByRole('button', { name: 'Save', exact: true }).click();
}

/** File → Batch Processing, its files chosen in the system's window, over the originals: made 32 px by the long side. */
async function batchOver(page: Page) {
  await page.evaluate(() => { window.__photopane.app.settings.batch = { resize: true, long: 32 }; void window.__photopane.run('batch'); });
  const batch = dialog(page, 'Batch Processing');
  await batch.getByRole('button', { name: 'Choose files' }).click();
  await expect(batch.getByText('Files chosen:')).toBeVisible();
  await expect(batch.locator('.batch-note')).not.toContainText('Open in tabs');
  await batch.getByRole('button', { name: 'Replace originals' }).click();
}

/* ---------------- the desktop app ---------------- */

/**
 * The desktop app stood in for, with a disk in memory (`window.__disk`, by path; no case is told apart, and either slash
 * will do). `__reads`: the files read, in turn; `__pick`, `__saveTo`: what the system's windows give; `__dropped`: where
 * the files dropped next are; `__slow`: a file on a slow disk, read only once `__release` is called; `__slowWrites`: so is
 * writing any; `__full`: nothing more can be written; `__changed`: when each file was changed last,
 * told after `__slowStat` ms; `__careToQuit`: what the app was told last of whether quitting has to wait.
 */
async function desktop(page: Page, system: 'Windows' | 'macOS', files: Record<string, string>) {
  await startInDesktopApp(page, system);
  await page.evaluate(files => {
    const w = window as any, bridge = w.__TAURI_INTERNALS__, base = bridge.invoke, callback = bridge.transformCallback, callbacks = new Map<number, (e: unknown) => void>(), listening: ((e: unknown) => void)[] = [];
    w.__disk = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, window.__photopane.bytes(b).slice()]));
    w.__changed = Object.fromEntries(Object.keys(files).map(p => [p, 1000]));
    w.__reads = [];
    const held = new Promise<void>(r => { w.__release = r; });
    const one = (p: string) => p.replace(/\//g, '\\').toLowerCase().normalize('NFC');
    const at = (p: string) => Object.keys(w.__disk).find(k => one(k) === one(p)) ?? p;
    bridge.transformCallback = (f: (e: unknown) => void) => { const id = callback(f); callbacks.set(id, f); return id; };
    bridge.invoke = async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
      // (each event to those who listen for it: the page, started slowly, may begin to listen for others only now)
      if (cmd === 'plugin:event|listen' && args.event === 'dropped-files') listening.push(callbacks.get(args.handler)!);
      if (cmd === 'plugin:fs|read_file') {
        w.__reads.push(args.path);
        if (args.path === w.__slow) await held;
        if (!w.__disk[at(args.path)]) throw new Error('The system cannot find the file specified.');
        return w.__disk[at(args.path)].slice().buffer;
      }
      if (cmd === 'plugin:fs|exists') return !!w.__disk[at(args.path)];
      if (cmd === 'plugin:fs|stat') {
        await new Promise(r => setTimeout(r, w.__slowStat ?? 0));
        return { size: w.__disk[at(args.path)].length, mtime: w.__changed[at(args.path)], atime: null, birthtime: null };
      }
      if (cmd === 'plugin:dialog|open') return w.__pick;
      if (cmd === 'plugin:dialog|save') return w.__saveTo;
      if (cmd === 'plugin:fs|write_file') {
        if (w.__slowWrites) await held;
        if (w.__full) throw new Error('The disk is full');
        w.__disk[decodeURIComponent(options!.headers!.path)] = new Uint8Array(args).slice();
        return undefined;
      }
      if (cmd === 'plugin:fs|rename') { const b = w.__disk[at(args.oldPath)]; delete w.__disk[at(args.oldPath)]; w.__changed[at(args.newPath)] = (w.__changed[at(args.newPath)] ?? 0) + 1; w.__disk[at(args.newPath)] = b; return undefined; }
      if (cmd === 'plugin:fs|remove') { delete w.__disk[at(args.path)]; return undefined; }
      if (cmd === 'dragged_files') return w.__dropped;
      if (cmd === 'set_unsaved') w.__careToQuit = args.unsaved;
      if (cmd === 'plugin:path|dirname') return args.path.replace(/[\\/][^\\/]*$/, '');
      if (cmd === 'plugin:path|basename') return args.path.split(/[\\/]/).pop();
      if (cmd === 'plugin:path|join') return args.paths.join('\\');
      return base(cmd, args);
    };
    // (WebView2, asked where dropped files are, answers with an event)
    const webview = { postMessageWithAdditionalObjects: (text: string) => {
      setTimeout(() => { for (const f of listening) f({ event: 'dropped-files', id: 1, payload: [Number(text.split(':')[1]), w.__dropped] }); }, 10);
    } };
    Object.defineProperty(window, 'chrome', { configurable: true, value: { webview } });
  }, files);
}
const set = (page: Page, what: Record<string, unknown>) => page.evaluate(what => { Object.assign(window, what); }, what);
const reads = (page: Page) => page.evaluate(() => (window as any).__reads as string[]);
const disk = (page: Page, path: string) => page.evaluate(p => window.__photopane.base64((window as any).__disk[p]), path).then(unb64);
/** Another program writes a file anew. */
const rewrite = (page: Page, path: string, bytes: string) => page.evaluate(([p, b]) => {
  const w = window as any;
  w.__disk[p] = window.__photopane.bytes(b).slice();
  w.__changed[p] += 1000;
}, [path, bytes] as const);
/** The system hands files over (a double click, «Open with»). */
const handOver = (page: Page, ...paths: string[]) => page.evaluate(async paths => { await window.__photopane.internals.desktop.openPaths(paths); await window.__photopane.settle(); }, paths);
const nameOf = (path: string) => path.split(/[\\/]/).pop()!;
async function drop(page: Page, where: string, paths: string[], bytes: string) {
  await set(page, { __dropped: paths });
  await page.locator(where).drop({ files: paths.map(p => ({ name: nameOf(p), mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64') })) });
}

for (const system of ['Windows', 'macOS'] as const) test.describe(`in the ${system} app, a file open already`, () => {
  const dir = system === 'Windows' ? 'C:\\Мои фото, 2026\\' : '/Users/me/Мои фото, 2026/';
  /** The same path as another program may write it. */
  const other = (path: string) => (system === 'Windows' ? path.replace(/\\/g, '/').replace('C:', 'c:') : path).replace('Photo.psd', 'PHOTO.PSD');
  const photo = dir + 'Photo.psd';
  /** Photo.psd open, changed and zoomed; Other after it, shown. */
  async function photoAndOther(page: Page) {
    const png = await quartersFile(page, 64, 48);
    await desktop(page, system, { [photo]: b64(psdFile()), [dir + 'one.png']: png, [dir + 'two.png']: png });
    await handOver(page, photo);
    await paint(page, '#ff0000');
    await page.evaluate(() => window.__photopane.run('zoomIn'));
    const id = await page.evaluate(() => window.__photopane.document().id);
    await newDocument(page, 'Other');
    expect(await tabNames(page)).toEqual(['Photo •', 'Other']);
    return { id, png, was: await info(page, id) };
  }

  const WAYS: Record<string, (page: Page) => Promise<unknown>> = {
    'File → Open': async page => { await set(page, { __pick: [other(photo)] }); await page.evaluate(() => window.__photopane.run('open')); },
    'the system': page => handOver(page, other(photo)),
    'a drop on the tab bar': page => drop(page, '.tabs', [other(photo)], b64(psdFile())),
  };
  // (on a Mac the menu is the system's own)
  if (system === 'Windows') WAYS['Open Recent'] = page => openRecent(page, 'Photo.psd');
  for (const [way, open] of Object.entries(WAYS)) {
    test(`asked for by ${way}: its tab is shown, the document as it was, the file not read`, async ({ app }) => {
      const { id, was } = await photoAndOther(app);
      await open(app);
      await expect(active(app)).toHaveText('Photo •');
      await expect(app.locator('.toast')).toHaveText('"Photo.psd" is already open');
      await settle(app);
      expect(await tabNames(app)).toEqual(['Photo •', 'Other']);
      expect(await info(app, id)).toEqual({ ...was, active: true });
      expectColor(await pixel(app, 2, 2), RED);
      expect(await reads(app)).toEqual([photo]);
      // (its keys are the editor's again, and Ctrl+S writes into the file as before)
      await app.keyboard.press(system === 'macOS' ? 'Meta+s' : 'Control+s');
      await expect(message(app, 'Saved')).toBeVisible();
      expect(await disk(app, photo)).not.toEqual(psdFile());
    });
  }

  test('among several: the others are opened, the last one is shown wherever it is, and one message names those open', async ({ app }) => {
    const { id } = await photoAndOther(app);
    await handOver(app, dir + 'one.png', other(photo), dir + 'two.png');
    expect(await tabNames(app)).toEqual(['Photo •', 'Other', 'one', 'two']);
    await expect(active(app)).toHaveText('two');
    expect(await toastText(app)).toEqual(['"Photo.psd" is already open']);
    expect(await reads(app)).toEqual([photo, dir + 'one.png', dir + 'two.png']);
    await expect(app.locator('.toast')).toHaveCount(0, { timeout: 10_000 });

    await set(app, { __pick: [dir + 'two.png', dir + 'one.png', other(photo)] });
    await app.evaluate(() => window.__photopane.run('open'));
    await expect(active(app)).toHaveText('Photo •');
    await expect(app.locator('.toast')).toHaveText('These files are already open: two.png, one.png, Photo.psd');
    expect(await tabNames(app)).toEqual(['Photo •', 'Other', 'one', 'two']);
    expect((await info(app, id)).dirty).toBe(true);
    expect(await reads(app)).toHaveLength(3);
    // (asked for last, first in File → Open Recent, as a file opened)
    expect(await app.evaluate(() => (JSON.parse(localStorage.getItem('pp.recentFiles')!) as string[]).map(p => p.split(/[\\/]/).pop()))).toEqual([nameOf(other(photo)), 'one.png', 'two.png']);
  });

  test('of the same name in another folder is another file', async ({ app }) => {
    await photoAndOther(app);
    await app.evaluate(([a, b]) => { const w = window as any; w.__disk[b] = w.__disk[a]; }, [photo, dir + (system === 'Windows' ? 'old\\' : 'old/') + 'Photo.psd']);
    await handOver(app, dir + (system === 'Windows' ? 'old\\' : 'old/') + 'Photo.psd');
    expect(await tabNames(app)).toEqual(['Photo •', 'Other', 'Photo']);
    expect(await toastText(app)).toEqual([]);
  });
});

const A = 'C:\\Pics\\a.png', B = 'C:\\Pics\\b.png', C = 'C:\\Pics\\c.png';
/** The Windows app with three pictures on its disk, none of them open. */
const start = async (page: Page) => { const png = await quartersFile(page, 64, 48); await desktop(page, 'Windows', { [A]: png, [B]: png, [C]: png }); return png; };
/** A picture of one colour, as another program saves it. */
const flatFile = (page: Page, w: number, h: number, color: string) => page.evaluate(([w, h, color]) => {
  const c = document.createElement('canvas');
  c.width = w as number; c.height = h as number;
  const g = c.getContext('2d')!;
  g.fillStyle = color as string; g.fillRect(0, 0, c.width, c.height);
  return c.toDataURL('image/png').split(',')[1];
}, [w, h, color] as const);

test.describe('in the desktop app, a file open already that another program has changed', () => {
  const REOPENED = '"a.png" has changed on the disk, the new version is open';
  const changedQuestion = (page: Page) => dialog(page, 'PhotoPane').filter({ hasText: '"a.png" has changed on the disk, and its tab has unsaved changes. If you open the version on the disk, they will be lost.' });
  const ASK: Record<string, (page: Page, bytes: string) => Promise<unknown>> = {
    'File → Open': async page => { await set(page, { __pick: [A] }); await page.evaluate(() => window.__photopane.run('open')); },
    'the system': page => handOver(page, A),
    'a drop on the tab bar': (page, bytes) => drop(page, '.tabs', [A], bytes),
    'Open Recent': page => openRecent(page, 'a.png'),
  };
  /** a, open and shown larger, then b, shown. */
  async function open(page: Page) {
    await start(page);
    await handOver(page, A);
    await page.evaluate(async () => { await window.__photopane.run('zoomIn'); await window.__photopane.settle(); });
    const was = await page.evaluate(() => window.__photopane.document());
    await handOver(page, B);
    return was;
  }

  for (const [way, ask] of Object.entries(ASK)) {
    test(`asked for by ${way}, is read again into its tab; asked for once more, it is just shown`, async ({ app }) => {
      const was = await open(app);
      const now = await flatFile(app, 64, 48, '#ff0000');
      await rewrite(app, A, now);
      await ask(app, now);
      await expect(app.locator('.toast')).toHaveText(REOPENED);
      await settle(app);
      expect(await tabNames(app)).toEqual(['a', 'b']);
      await expect(active(app)).toHaveText('a');
      expectColor(await pixel(app, 40, 30), RED);
      const d = await info(app, await app.evaluate(() => window.__photopane.document().id));
      expect(d).toMatchObject({ dirty: false, hasFile: true, fileName: 'a.png', zoom: was.zoom, steps: ['h.open'] });
      await expect(app.locator('.dlg, .busy')).toHaveCount(0);
      const read = await reads(app);
      await ask(app, now);
      await expect(message(app, '"a.png" is already open')).toBeVisible();
      expect(await info(app, d.id)).toEqual(d);
      expect(await reads(app)).toEqual(read);
    });
  }

  test('to another size, is fitted to the window; Ctrl+S then writes into it', async ({ app }) => {
    const was = await open(app);
    await rewrite(app, A, await flatFile(app, 3000, 2000, '#ff0000'));
    await handOver(app, A);
    const d = await app.evaluate(() => window.__photopane.document());
    expect(d).toMatchObject({ width: 3000, height: 2000, dirty: false });
    expect(d.zoom).toBeLessThan(was.zoom);
    await paint(app, '#000000');
    await app.keyboard.press('Control+s');
    await expect(message(app, 'Saved')).toBeVisible();
    expectColor((await decode(app, await disk(app, A), [[2, 2]])).colors[0], BLACK);
  });

  test('with unsaved changes in its tab: asked about, Enter and Esc keep the tab as it is; or the file\'s version is opened', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await paint(app, '#000000');
    const was = await info(app, await app.evaluate(() => window.__photopane.document().id));
    await handOver(app, B);
    await rewrite(app, A, await flatFile(app, 64, 48, '#ff0000'));
    for (const key of ['Enter', 'Escape']) {
      await show(app, (await app.evaluate(() => window.__photopane.documents()[1])).id);
      const done = handOver(app, A);
      await expect(changedQuestion(app)).toBeVisible();
      await expect(active(app)).toHaveText('a •');
      await expect(changedQuestion(app).locator('.dlg-foot button')).toHaveText(['Open the Version on the Disk', 'Keep the Tab As It Is']);
      await app.keyboard.press(key);
      await done;
      expect(await info(app, was.id), key).toEqual(was);
      await expect(active(app), key).toHaveText('a •');
      expect(await toastText(app)).toEqual([]);
    }
    const done = handOver(app, A);
    await changedQuestion(app).getByRole('button', { name: 'Open the Version on the Disk' }).click();
    await done;
    await expect(app.locator('.toast')).toHaveText(REOPENED);
    expect(await tabNames(app)).toEqual(['a', 'b']);
    await expect(active(app)).toHaveText('a');
    expectColor(await pixel(app, 2, 2), RED);
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.open']);
  });

  test('with layers in its tab that a flat file does not have, saved and nothing changed since: asked about all the same', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await app.evaluate(async () => { const l = await window.__photopane.addLayer({ name: 'Sticker' }); await window.__photopane.fillRect(l.id, { x: 0, y: 0, w: 6, h: 6 }, '#000000'); });
    await app.keyboard.press('Control+s');
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Flatten and Save' }).click();
    await expect(message(app, 'Saved')).toBeVisible();
    const was = await info(app, await app.evaluate(() => window.__photopane.document().id));
    expect(was).toMatchObject({ dirty: false, hasFile: true });
    // (nothing changed: just shown)
    await handOver(app, B);
    await handOver(app, A);
    await expect(message(app, '"a.png" is already open')).toBeVisible();
    await rewrite(app, A, await flatFile(app, 64, 48, '#ff0000'));
    const asked = dialog(app, 'PhotoPane').filter({ hasText: '"a.png" has changed on the disk, and its tab has layers that are not in the file. If you open the version on the disk, they will be lost.' });
    let done = handOver(app, A);
    await expect(asked).toBeVisible();
    await app.keyboard.press('Enter');
    await done;
    expect(await info(app, was.id)).toEqual(was);
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'Sticker']);
    done = handOver(app, A);
    await asked.getByRole('button', { name: 'Open the Version on the Disk' }).click();
    await done;
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background']);
    expectColor(await pixel(app, 2, 2), RED);
  });

  test('another file being saved meanwhile does not hold back the tab of one that did not change', async ({ app }) => {
    await start(app);
    await handOver(app, A, B);
    await paint(app, '#ff0000');
    await set(app, { __slowWrites: true });
    await app.keyboard.press('Control+s');
    await handOver(app, A);
    await expect(message(app, '"a.png" is already open')).toBeVisible();
    await expect(active(app)).toHaveText('a');
    // (b's save is not over yet)
    expect((await app.evaluate(() => window.__photopane.documents())).map(d => d.dirty)).toEqual([false, true]);
    await app.evaluate(() => (window as any).__release());
    await expect.poll(async () => (await app.evaluate(() => window.__photopane.documents()))[1].dirty).toBe(false);
  });

  test('while a text is typed in it: asked about, and the typing goes on; or the text goes with the changes', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 12 }));
    await clickAt(app, 10, 20);
    await app.keyboard.type('one');
    await rewrite(app, A, await flatFile(app, 64, 48, '#ff0000'));
    let done = handOver(app, A);
    await expect(changedQuestion(app)).toBeVisible();
    await app.keyboard.press('Enter');
    await done;
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.type(' two');
    done = handOver(app, A);
    await changedQuestion(app).getByRole('button', { name: 'Open the Version on the Disk' }).click();
    await done;
    expect(await app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background']);
    expect(await app.evaluate(() => window.__photopane.document().dirty)).toBe(false);
    expectColor(await pixel(app, 40, 30), RED);
  });

  test('by PhotoPane itself is no change: saved by Ctrl+S or Save As, or being saved just then', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await paint(app, '#ff0000');
    await app.keyboard.press('Control+s');
    await expect(message(app, 'Saved')).toBeVisible();
    await set(app, { __saveTo: C });
    await handOver(app, B);
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PNG', 'c');
    await expect.poll(() => tabNames(app)).toEqual(['a', 'c']);
    await handOver(app, C, A);
    await expect(message(app, 'These files are already open: c.png, a.png')).toBeVisible();
    // (a slow save: asked for before it is over, then with the file in place and the save not yet over)
    await paint(app, '#0000ff');
    await set(app, { __slowWrites: true });
    await app.keyboard.press('Control+s');
    const done = handOver(app, A);
    await app.waitForTimeout(300);
    await app.evaluate(() => (window as any).__release());
    await done;
    const before = await disk(app, A);
    await paint(app, '#000000');
    await set(app, { __slowStat: 700 });
    await app.keyboard.press('Control+s');
    await expect.poll(async () => b64(await disk(app, A))).not.toBe(b64(before));
    await handOver(app, A);
    expect(await toastText(app)).not.toContain(REOPENED);
    await expect(message(app, '"a.png" is already open').last()).toBeVisible();
    expect(await reads(app)).toEqual([A, B]);
    expect(await tabNames(app)).toEqual(['a', 'c']);
    expectColor(await pixel(app, 2, 2), BLACK);
    await expect(app.locator('.dlg')).toHaveCount(0);
  });

  test('into what cannot be read: said, the tab stays as it was', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await paint(app, '#000000');
    const was = await info(app, await app.evaluate(() => window.__photopane.document().id));
    await rewrite(app, A, b64(new Uint8Array([1, 2, 3])));
    await handOver(app, A);
    await expect(app.locator('.toast.error')).toContainText('a.png');
    await expect(app.locator('.dlg, .busy')).toHaveCount(0);
    expect(await tabNames(app)).toEqual(['a •']);
    expect(await info(app, was.id)).toEqual(was);
  });

  test('shown in Compare: the comparison ends, the file\'s version takes the tab, the copy keeps its own', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await app.evaluate(async () => { window.__photopane.app.startCompare(); await window.__photopane.settle(); });
    await rewrite(app, A, await flatFile(app, 64, 48, '#ff0000'));
    await handOver(app, A);
    expect(await app.evaluate(() => !!window.__photopane.app.split)).toBe(false);
    expect(await tabNames(app)).toEqual(['a', 'a (copy) •']);
    await expect(active(app)).toHaveText('a');
    expectColor(await pixel(app, 2, 2), RED);
    await show(app, (await app.evaluate(() => window.__photopane.documents()[1])).id);
    expectColor(await pixel(app, 2, 2), QUARTERS.red);
  });
});

test.describe('in the desktop app', () => {

  test('a file given twice at once, or asked for again while it is being read, gets one tab', async ({ app }) => {
    await start(app);
    await handOver(app, A, 'c:/pics/A.png');
    expect(await tabNames(app)).toEqual(['a']);
    expect(await toastText(app)).toEqual([]);
    // File → Open and a double click in the system, the readings going on side by side and ending together
    await set(app, { __slow: B, __pick: [B] });
    await app.evaluate(b => {
      const w = window as any, pp = window.__photopane;
      pp.run('open');
      w.__opened = pp.internals.desktop.openPaths([b]);
    }, B);
    await expect.poll(() => reads(app)).toEqual([A, B, B]);
    await app.evaluate(async () => { const w = window as any; w.__release(); await w.__opened; await window.__photopane.settle(); });
    await expect(active(app)).toHaveText('b');
    // (both are over: a file opened after them comes last)
    await handOver(app, C);
    expect(await tabNames(app)).toEqual(['a', 'b', 'c']);
    expect(await toastText(app)).toEqual([]);
  });

  test('a file on a slow disk holds up no other, nor the editor', async ({ app }) => {
    await start(app);
    await set(app, { __slow: B, __pick: [B] });
    await app.evaluate(() => { window.__photopane.run('open'); });
    await expect.poll(() => reads(app)).toEqual([B]);
    await handOver(app, A);
    expect(await tabNames(app)).toEqual(['a']);
    await expect(app.locator('.busy')).toHaveCount(0);
    await app.keyboard.press('Control+i');
    await expect.poll(() => tabNames(app)).toEqual(['a •']);
    await set(app, { __pick: [C] });
    await app.evaluate(() => window.__photopane.run('open'));
    await expect.poll(() => tabNames(app)).toEqual(['a •', 'c']);
    await app.evaluate(() => (window as any).__release());
    await expect.poll(() => tabNames(app)).toEqual(['a •', 'c', 'b']);
    await expect(active(app)).toHaveText('b');
  });

  test('one closed while the others asked for with it are still being read is not said to be open', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await set(app, { __slow: B, __pick: [A, C, B] });
    await handOver(app, C);
    await app.evaluate(() => { window.__photopane.run('open'); });
    await expect.poll(() => reads(app)).toEqual([A, C, B]);
    await tab(app, 'a').getByRole('button', { name: 'Close' }).click();
    await app.evaluate(() => (window as any).__release());
    await expect.poll(() => tabNames(app)).toEqual(['c', 'b']);
    await expect(app.locator('.toast')).toHaveText('"c.png" is already open');
  });

  test('another document saved over a file while it is being read: that one has the file, and is shown', async ({ app }) => {
    await start(app);
    await newDocument(app, 'Fresh', '#ff0000');
    await paint(app, '#ff0000');
    await set(app, { __slow: B, __pick: [B], __saveTo: B });
    await app.evaluate(() => { window.__photopane.run('open'); });
    await expect.poll(() => reads(app)).toEqual([B]);
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PNG', 'b');
    await expect.poll(() => tabNames(app)).toEqual(['b']);
    await newDocument(app, 'Other');
    await app.evaluate(() => (window as any).__release());
    await expect(message(app, '"b.png" is already open')).toBeVisible();
    await expect(active(app)).toHaveText('b');
    expect(await tabNames(app)).toEqual(['b', 'Other']);
    expectColor(await pixel(app, 2, 2), RED);
  });

  test('a file opened by another request while it was slowly read is not shown again over what is done since', async ({ app }) => {
    await start(app);
    await set(app, { __slow: B, __pick: [B] });
    await app.evaluate(() => { window.__photopane.run('open'); });
    await expect.poll(() => reads(app)).toEqual([B]);
    // (the disk is quick again for the second one)
    await set(app, { __slow: null });
    await handOver(app, B);
    expect(await tabNames(app)).toEqual(['b']);
    await newDocument(app, 'Other');
    await app.evaluate(() => (window as any).__release());
    await app.waitForTimeout(500);
    await settle(app);
    expect(await tabNames(app)).toEqual(['b', 'Other']);
    await expect(active(app)).toHaveText('Other');
    expect(await toastText(app)).toEqual([]);
  });

  test('one closed is opened anew; one asked for while its tab is closing, once it has closed, with what was saved', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await app.evaluate(() => window.__photopane.closeAll());
    await handOver(app, A);
    expect(await tabNames(app)).toEqual(['a']);
    expect(await reads(app)).toEqual([A, A]);
    expect(await toastText(app)).toEqual([]);

    await paint(app, '#000000');
    await app.evaluate(() => window.__photopane.run('close'));
    await expect(question(app, 'a')).toBeVisible();
    await app.evaluate(a => { void window.__photopane.internals.desktop.openPaths([a]); }, A);
    await set(app, { __saveTo: A });
    await question(app, 'a').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'PNG');
    await expect.poll(() => reads(app)).toEqual([A, A, A]);
    await expect.poll(() => tabNames(app)).toEqual(['a']);
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.open']);
    expectColor(await pixel(app, 2, 2), BLACK);
  });

  test('a file open in a tab, dropped on the canvas or placed, is still added as a layer', async ({ app }) => {
    const png = await start(app);
    await handOver(app, A);
    await newDocument(app, 'Other');
    await drop(app, '.viewport:not(.hidden) .vp-overlay', [A], png);
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'a']);
    await set(app, { __pick: [A, B] });
    await app.evaluate(() => window.__photopane.run('place'));
    await expect.poll(() => app.evaluate(() => window.__photopane.layers().map(l => l.name))).toEqual(['Background', 'a', 'a', 'b']);
    expect(await tabNames(app)).toEqual(['a', 'Other •']);
    expect(await toastText(app)).toEqual([]);
  });

  test('the file of the document shown, handed over while a text is typed in it: the typing goes on', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 12 }));
    await clickAt(app, 10, 20);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.type('one');
    await handOver(app, A);
    await expect(app.locator('.toast')).toHaveText('"a.png" is already open');
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.type(' two');
    await app.keyboard.press('Escape');
    expect(await app.evaluate(() => window.__photopane.layer().text)).toBe('one two');
  });

  test('a duplicate, a Compare copy and a document saved under another name have not the file: it opens', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    const first = await app.evaluate(() => window.__photopane.document().id);
    // (its copies: not the file's)
    await app.evaluate(() => { const a = window.__photopane.app; a.duplicateDoc(a.doc!); a.startCompare(); a.endCompare(); });
    await settle(app);
    await handOver(app, A);
    expect(await app.evaluate(() => window.__photopane.document().id)).toBe(first);
    await app.evaluate(() => window.__photopane.closeAll());

    await handOver(app, A);
    await set(app, { __saveTo: 'C:\\Pics\\c.png' });
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PNG', 'c');
    await expect.poll(() => tabNames(app)).toEqual(['c']);
    await handOver(app, A);
    expect(await tabNames(app)).toEqual(['c', 'a']);
    await handOver(app, 'C:\\Pics\\c.png');
    await expect(active(app)).toHaveText('c');
    expect(await tabNames(app)).toEqual(['c', 'a']);
  });

  test('Save As over the file of another tab, its path written differently: that document stays whole, with no file and unsaved', async ({ app }) => {
    await start(app);
    await handOver(app, B);
    const b = await app.evaluate(() => window.__photopane.document().id);
    await handOver(app, A);
    await paint(app, '#ff0000');
    await set(app, { __saveTo: 'c:/pics/B.png' });
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PNG', 'b');
    await expect(message(app, `"B.png" ${GIVEN}`)).toBeVisible();
    // (the tabs are drawn in the frame after the message)
    await expect.poll(() => tabNames(app)).toEqual(['b •', 'B']);
    expect([await ext(app, 'b'), await ext(app, 'B')]).toEqual([null, '.png']);
    expect(await info(app, b)).toMatchObject({ hasFile: false, dirty: true, steps: ['h.open'] });
    expectColor((await decode(app, await disk(app, B), [[2, 2]])).colors[0], RED);
    // the file is the other document's now: asked for again, that one is shown
    await show(app, b);
    await handOver(app, B);
    await expect(active(app)).toHaveText('B');
    // and it is offered another place by Ctrl+S
    await show(app, b);
    expectColor(await pixel(app, 2, 2), QUARTERS.red);
    await set(app, { __saveTo: 'C:\\Pics\\b2.png' });
    await app.keyboard.press('Control+s');
    await confirmSave(app, 'PNG', 'b2');
    await expect.poll(() => tabNames(app)).toEqual(['b2', 'B']);
    expectColor((await decode(app, await disk(app, 'C:\\Pics\\b2.png'), [[2, 2]])).colors[0], QUARTERS.red);
  });

  test('a save over the file of another tab that fails leaves the file and that document as they were', async ({ app }) => {
    const png = await start(app);
    await handOver(app, B);
    const b = await app.evaluate(() => window.__photopane.document().id);
    await handOver(app, A);
    await set(app, { __saveTo: B, __full: true });
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PNG', 'b');
    await expect(message(app, 'The disk is full')).toBeVisible();
    await expect(app.locator('.toast.error')).toHaveCount(1);
    await dialog(app, 'Save As').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await info(app, b)).toMatchObject({ hasFile: true, dirty: false });
    expect(b64(await disk(app, B))).toBe(png);
  });

  test('quitting: a document saved already, then another over its file, is asked about again', async ({ app }) => {
    await start(app);
    await handOver(app, B);
    await paint(app, '#000000');
    await newDocument(app, 'Fresh', '#ff0000');
    await paint(app, '#ff0000');
    await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
    await set(app, { __saveTo: B });
    await question(app, 'b').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'PNG');
    await question(app, 'Fresh').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'PNG', 'b');
    await expect(question(app, 'b')).toBeVisible();
    await set(app, { __saveTo: 'C:\\Pics\\b2.png' });
    await question(app, 'b').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'PNG', 'b2');
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
    expectColor((await decode(app, await disk(app, B), [[2, 2]])).colors[0], RED);
    expectColor((await decode(app, await disk(app, 'C:\\Pics\\b2.png'), [[2, 2]])).colors[0], BLACK);
  });

  test('a batch over a file open in a tab, its path written differently: the window says so, the document stays whole, with no file and unsaved', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    const a = await app.evaluate(() => window.__photopane.document().id);
    await handOver(app, B);
    await set(app, { __pick: ['c:/pics/A.png', C] });
    await batchOver(app);
    await expect(dialog(app, 'Batch Processing').locator('.batch-note')).toContainText('Open in tabs: A.png. The documents there stay unchanged but will no longer be linked to these files.');
    await dialog(app, 'Batch Processing').getByRole('button', { name: 'Process', exact: true }).click();
    await expect(message(app, `"A.png" ${GIVEN}`)).toBeVisible({ timeout: 30_000 });
    await expect(message(app, 'Done. Images processed: 2')).toBeVisible();
    expect((await decode(app, await disk(app, A))).width).toBe(32);
    await expect.poll(() => tabNames(app)).toEqual(['a •', 'b']);
    expect(await info(app, a)).toMatchObject({ width: 64, hasFile: false, dirty: true, steps: ['h.open'] });
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ name: 'b', hasFile: true, dirty: false });
    // the file's new picture opens beside it, and Ctrl+S in the document asks where to
    await handOver(app, A);
    expect(await tabNames(app)).toEqual(['a •', 'b', 'a']);
    await show(app, a);
    await app.keyboard.press('Control+s');
    await expect(dialog(app, 'Save As')).toBeVisible();
    expect((await decode(app, await disk(app, A))).width).toBe(32);
  });

  test('Export over the document\'s own file: it stays the document\'s, unsaved, as the file has the copy now; Ctrl+S writes the document', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    const was = await info(app, await app.evaluate(() => window.__photopane.document().id));
    const exportOver = async (path: string) => {
      await set(app, { __saveTo: path });
      await app.evaluate(() => { void window.__photopane.run('export'); });
      await dialog(app, 'Export').getByRole('button', { name: 'PNG', exact: true }).click();
      await dialog(app, 'Export').locator('.save-dims input').first().fill('32');
      await app.keyboard.press('Tab');
      await dialog(app, 'Export').locator('.btn.primary').click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    };
    await exportOver('C:\\Pics\\copy.png');
    expect(await info(app, was.id)).toEqual(was);
    await exportOver('c:/pics/A.png');
    expect((await decode(app, await disk(app, A))).width).toBe(32);
    await expect.poll(() => tabNames(app)).toEqual(['a •']);
    expect(await info(app, was.id)).toEqual({ ...was, dirty: true });
    // (PhotoPane's own export is no change made by another program)
    await handOver(app, A);
    await expect(message(app, '"a.png" is already open')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await app.keyboard.press('Control+s');
    await expect.poll(() => tabNames(app)).toEqual(['a']);
    expect((await decode(app, await disk(app, A))).width).toBe(64);
  });

  const ART = 'C:\\Pics\\art.psd', ART2 = 'C:\\Pics\\art 2.psd';
  const layerNames = async (page: Page, path: string) => readPsd(await disk(page, path), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).children!.map(l => l.name);
  /** The window's × pressed while a file is being written; `__quit`: whether the app may close. */
  const closeWindow = (page: Page) => page.evaluate(() => { (window as any).__quit = window.__photopane.closeWindow(); });

  test('quitting with a number typed and not entered: it counts, and the picture is asked about', async ({ app }) => {
    await start(app);
    await handOver(app, A);
    await app.locator('.layers-top .num-input').click();
    await app.locator('.layers-top .num-input').fill('40');
    expect((await app.evaluate(() => window.__photopane.document())).dirty).toBe(false);
    await app.evaluate(() => { (window as any).__quit = window.__photopane.app.windowCloseRequested(() => {}); });
    await question(app, 'a').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await app.evaluate(() => (window as any).__quit)).toBe(false);
    expect(await app.evaluate(() => [window.__photopane.layer().opacity, window.__photopane.document().dirty])).toEqual([0.4, true]);
  });

  // (told of the pictures' changes alone, the Mac app quit at once with ⌘Q, and what was typed was lost)
  test('the Mac app is told of what is typed in a field and not entered yet, a number or a layer\'s name, and quitting asks; not of a field only gone to', async ({ app, browserName }) => {
    const mine = '/Users/me/a.png';
    await desktop(app, 'macOS', { [mine]: await quartersFile(app, 64, 48) });
    await handOver(app, mine);
    const care = () => app.evaluate(() => !!(window as any).__careToQuit);
    const dirty = () => app.evaluate(() => window.__photopane.document().dirty);
    const opacity = app.locator('.layers-top .num-input'), size = app.locator('.optionsbar .num-input').first();
    const type = async (text: string) => { await app.keyboard.press('ControlOrMeta+a'); await app.keyboard.type(text); await settle(app); };
    const asked = async () => {
      await closeWindow(app);
      await question(app, 'a').getByRole('button', { name: 'Cancel', exact: true }).click();
      expect(await app.evaluate(() => (window as any).__quit)).toBe(false);
      expect(await dirty()).toBe(true);
    };
    const saved = () => app.evaluate(async () => { window.__photopane.app.doc!.dirty = false; window.__photopane.app.update('all'); await window.__photopane.settle(); });
    await opacity.click();
    await settle(app);
    expect(await care()).toBe(false);
    await type('30');
    expect(await dirty()).toBe(false);
    await expect.poll(care).toBe(true);
    // (the number it had typed again, and the field left: nothing to take care of, nor when it is gone to again)
    await type('100');
    await app.keyboard.press('Enter');
    await expect.poll(care).toBe(false);
    await opacity.click();
    await settle(app);
    expect(await care()).toBe(false);
    await type('30');
    await expect.poll(care).toBe(true);
    await asked();
    expect(await app.evaluate(() => window.__photopane.layer().opacity)).toBe(0.3);
    await saved();
    await expect.poll(care).toBe(false);
    await opacity.click();
    await settle(app);
    expect(await care()).toBe(false);

    // a tool's number: nothing to save, the window closes at once
    await size.click();
    await type('33');
    await expect.poll(care).toBe(true);
    expect(await app.evaluate(() => window.__photopane.closeWindow())).toBe(true);
    await expect.poll(care).toBe(false);

    // a name
    await app.locator('.lrow-name').evaluate(e => {
      const r = e.getBoundingClientRect();
      for (const detail of [1, 2]) e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.x + 5, clientY: r.y + 5, detail }));
    });
    await settle(app);
    expect(await care()).toBe(false);
    await type('Sky');
    await expect.poll(care).toBe(true);
    // (its row drawn anew meanwhile: in WebKit, the Mac app's own engine, the field taken out for it is not left)
    if (browserName === 'webkit') {
      await app.evaluate(async () => { window.__photopane.app.update('all'); await window.__photopane.settle(); });
      expect(await care()).toBe(true);
    }
    await asked();
    expect(await app.evaluate(() => window.__photopane.layer().name)).toBe('Sky');
  });

  test('quitting while another document is still being written over a PSD: Save for the PSD\'s own asks for a place, and both are kept', async ({ app }) => {
    await desktop(app, 'Windows', { [ART]: b64(psdFile()) });
    await handOver(app, ART);
    await paint(app, '#000000');
    await newDocument(app, 'Fresh', '#ff0000');
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#00ff00' }));
    await set(app, { __saveTo: ART, __slowWrites: true });
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PSD', 'art');
    await closeWindow(app);
    await question(app, 'art').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(question(app, 'art')).toHaveCount(0);
    await app.evaluate(() => (window as any).__release());
    await expect(message(app, `"art.psd" ${GIVEN}`)).toBeVisible();
    // the save window, for the one left without a file; the app waits for it
    await expect(dialog(app, 'Save As').locator('input.text-input')).toHaveValue('art');
    await expect(app.locator('.dlg')).toHaveCount(1);
    expect(await layerNames(app, ART)).toEqual(['Background', 'Mark']);
    expect(await app.evaluate(() => Promise.race([(window as any).__quit, 'not yet']))).toBe('not yet');
    await set(app, { __saveTo: ART2 });
    await confirmSave(app);
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
    expect(await layerNames(app, ART)).toEqual(['Background', 'Mark']);
    expect(await layerNames(app, ART2)).toEqual(readPsd(psdFile(), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).children!.map(l => l.name));
  });

  test('quitting while a PSD is still being saved as another one: Save writes there, with no window, and not into the first', async ({ app }) => {
    await desktop(app, 'Windows', { [ART]: b64(psdFile()) });
    await handOver(app, ART);
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Mark', x: 2, y: 2, width: 10, height: 10, fill: '#00ff00' }));
    await set(app, { __saveTo: ART2, __slowWrites: true });
    await app.evaluate(() => window.__photopane.run('saveAs'));
    await confirmSave(app, 'PSD', 'art 2');
    await closeWindow(app);
    await question(app, 'art').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(question(app, 'art')).toHaveCount(0);
    await app.evaluate(() => (window as any).__release());
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
    expect(await layerNames(app, ART2)).toContain('Mark');
    expect(b64(await disk(app, ART))).toBe(b64(psdFile()));
  });

  /** A copy of the document shown is being written on a slow disk, with nothing unsaved; the window's × is pressed. */
  async function closeWhileWriting(page: Page, command: 'export' | 'saveAs') {
    await start(page);
    await handOver(page, A);
    await set(page, { __saveTo: 'C:\\Pics\\copy.png', __slowWrites: true });
    await page.evaluate(id => { void window.__photopane.run(id); }, command);
    const win = dialog(page, command === 'export' ? 'Export' : 'Save As');
    await win.getByRole('button', { name: 'PNG', exact: true }).click();
    await win.locator('input.text-input').first().fill('copy');
    expect(await page.evaluate(() => !!(window as any).__careToQuit)).toBe(false);
    await win.locator('.btn.primary').click();
    await expect.poll(() => page.evaluate(() => (window as any).__careToQuit)).toBe(true);
    await closeWindow(page);
    // (it is said what is waited for; pressed again, the × closes nothing either)
    await expect(page.locator('.busy-text')).toBeVisible();
    await expect(page.locator('.busy-text')).toHaveText('Saving the file…');
    for (let i = 0; i < 2; i++) expect(await page.evaluate(() => window.__photopane.closeWindow())).toBe(false);
    expect(await page.evaluate(() => Promise.race([(window as any).__quit, 'not yet']))).toBe('not yet');
    return win;
  }
  for (const command of ['export', 'saveAs'] as const) {
    test(`closing the window while a file is being written (${command}): it closes once the file is there`, async ({ app }) => {
      await closeWhileWriting(app, command);
      await app.evaluate(() => (window as any).__release());
      expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
      expect((await decode(app, await disk(app, 'C:\\Pics\\copy.png'))).width).toBe(64);
      await expect.poll(() => app.evaluate(() => (window as any).__careToQuit)).toBe(false);
    });
  }

  test('closing the window while a file is being written, which fails: the app stays open, with the error and the window to try again', async ({ app }) => {
    const win = await closeWhileWriting(app, 'export');
    await set(app, { __full: true });
    await app.evaluate(() => (window as any).__release());
    expect(await app.evaluate(() => (window as any).__quit)).toBe(false);
    await expect(message(app, 'The disk is full')).toBeVisible();
    await expect(app.locator('.busy')).toHaveCount(0);
    await expect(win).toBeVisible();
    // (nothing is left to wait for: once the window is cancelled the app closes at once)
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await app.evaluate(() => (window as any).__careToQuit)).toBe(false);
    expect(await app.evaluate(() => window.__photopane.closeWindow())).toBe(true);
  });

  test('closing the window while a file is being written, which fails while another document is asked about: the app stays open', async ({ app }) => {
    await start(app);
    await newDocument(app, 'Other');
    await paint(app, '#ff0000');
    await handOver(app, A);
    await set(app, { __saveTo: 'C:\\Pics\\copy.png', __slowWrites: true, __full: true });
    await app.evaluate(() => { void window.__photopane.run('export'); });
    await dialog(app, 'Export').getByRole('button', { name: 'PNG', exact: true }).click();
    await dialog(app, 'Export').locator('.btn.primary').click();
    await closeWindow(app);
    await expect(question(app, 'Other')).toBeVisible();
    await app.evaluate(() => (window as any).__release());
    await expect(message(app, 'The disk is full')).toBeVisible();
    await question(app, 'Other').getByRole('button', { name: "Don't Save", exact: true }).click();
    expect(await app.evaluate(() => (window as any).__quit)).toBe(false);
  });

  test('quitting: a document not to be saved is asked about once', async ({ app }) => {
    await start(app);
    for (const name of ['One', 'Two']) { await newDocument(app, name); await paint(app, '#ff0000'); }
    await app.evaluate(() => { (window as any).__quit = window.__photopane.quit(); });
    for (const name of ['One', 'Two']) await question(app, name).getByRole('button', { name: "Don't Save", exact: true }).click();
    expect(await app.evaluate(() => (window as any).__quit)).toBe(true);
  });
});

/* ---------------- a browser ---------------- */

/** A file kept in memory (as the page's disk), no document of it open. */
async function onDisk(page: Page, file: string | Uint8Array, name: string) {
  await page.evaluate(async ([b, n]) => { await window.__photopane.openFile(b, n); await window.__photopane.closeDocument(); }, [typeof file === 'string' ? file : b64(file), name] as const);
}
/**
 * The browser's own windows: File → Open gives the files `open`, a save goes over the file `save`, which is emptied as the
 * window closes. Each time a file is picked it has a handle of its own.
 */
const browserWindows = (page: Page, o: { open?: string[]; save?: string }) => page.evaluate(o => {
  const w = window as any, again = (name: string) => ({ ...window.__photopane.file(name)!.handle });
  if (o.open) w.showOpenFilePicker = async () => o.open!.map(again);
  if (o.save) w.showSaveFilePicker = async () => { window.__photopane.file(o.save!)!.bytes = new Uint8Array(0); return again(o.save!); };
}, o);
const runOpen = (page: Page) => page.evaluate(() => window.__photopane.run('open'));
const colorAt = async (page: Page, name: string) => (await decode(page, (await memoryFile(page, name))!.bytes, [[2, 2]])).colors[0];

test.describe('in a browser that gives a page the files themselves', () => {
  test('File → Open of a file open already shows its tab, with its changes; another of the same name opens', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    await onDisk(app, png, 'photo.png');
    await browserWindows(app, { open: ['photo.png'] });
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['photo']);
    await paint(app, '#ff0000');
    const id = await app.evaluate(() => window.__photopane.document().id), was = await info(app, id);
    await newDocument(app, 'Other');
    await runOpen(app);
    await expect(active(app)).toHaveText('photo •');
    await expect(app.locator('.toast')).toHaveText('"photo.png" is already open');
    await settle(app);
    expect(await tabNames(app)).toEqual(['photo •', 'Other']);
    expect(await info(app, id)).toEqual(was);

    // (another file in the page's memory under that name)
    await onDisk(app, png, 'photo.png');
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['photo •', 'Other', 'photo']);
  });

  test('a file open already that another program has changed is read again into its tab, asked about with unsaved changes there', async ({ app }) => {
    await onDisk(app, await quartersFile(app, 64, 48), 'photo.png');
    await browserWindows(app, { open: ['photo.png'] });
    const change = async (color: string) => app.evaluate(b => { const f = window.__photopane.file('photo.png')!; f.bytes = window.__photopane.bytes(b); f.modified += 1000; }, await flatFile(app, 64, 48, color));
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['photo']);
    await newDocument(app, 'Other');
    await change('#ff0000');
    await runOpen(app);
    await expect(app.locator('.toast')).toHaveText('"photo.png" has changed on the disk, the new version is open');
    await settle(app);
    expect(await tabNames(app)).toEqual(['photo', 'Other']);
    expectColor(await pixel(app, 40, 30), RED);

    await paint(app, '#00ff00');
    await app.evaluate(() => window.__photopane.run('save'));
    await waitForWrites(app, 'photo.png');
    await runOpen(app);
    await expect(message(app, '"photo.png" is already open')).toBeVisible();
    await paint(app, '#0000ff');
    await change('#000000');
    await runOpen(app);
    await dialog(app, 'PhotoPane').getByRole('button', { name: 'Open the Version on the Disk' }).click();
    await expect.poll(() => tabNames(app)).toEqual(['photo', 'Other']);
    expectColor(await pixel(app, 2, 2), BLACK);
  });

  test('a batch over files open in tabs: the window names them, the documents stay whole, with no file and unsaved', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    for (const name of ['one.png', 'two.png', 'three.png', 'four.png', 'five.png']) await onDisk(app, png, name);
    await browserWindows(app, { open: ['one.png', 'two.png', 'three.png', 'four.png'] });
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['one', 'two', 'three', 'four']);
    await browserWindows(app, { open: ['five.png', 'four.png', 'three.png', 'two.png', 'one.png'] });
    // (Safari's engine has no such windows)
    await app.evaluate(() => { (window as any).showDirectoryPicker ??= () => {}; });
    await batchOver(app);
    await expect(dialog(app, 'Batch Processing').locator('.batch-note')).toContainText('Open in tabs: four.png, three.png, two.png …and 1 more. The');
    await dialog(app, 'Batch Processing').getByRole('button', { name: 'Process', exact: true }).click();
    await expect(message(app, 'These files were open in tabs: four.png, three.png, two.png …and 1 more. The documents there are unchanged but no longer linked to the files, so PhotoPane will ask where to save them.')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => tabNames(app)).toEqual(['one •', 'two •', 'three •', 'four •']);
    for (const d of await app.evaluate(() => window.__photopane.documents())) expect(d).toMatchObject({ width: 64, height: 48, hasFile: false, dirty: true });
    for (const name of ['one.png', 'two.png', 'three.png', 'four.png', 'five.png']) expect((await decode(app, (await memoryFile(app, name))!.bytes)).width).toBe(32);
  });

  test('leaving the page while a file is being exported is asked about by the browser, and no more once it is written', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    await onDisk(app, png, 'copy.png');
    await app.evaluate(b => window.__photopane.openFile(b, 'photo.png'), png);
    await browserWindows(app, { save: 'copy.png' });
    const asks = () => app.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    await app.evaluate(() => { window.__photopane.file('copy.png')!.writeDelay = 1500; void window.__photopane.run('export'); });
    await dialog(app, 'Export').getByRole('button', { name: 'PNG', exact: true }).click();
    expect(await asks()).toBe(false);
    await dialog(app, 'Export').locator('.btn.primary').click();
    await expect.poll(asks).toBe(true);
    await waitForWrites(app, 'copy.png');
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await asks()).toBe(false);
  });

  test('Open Recent of a file open already shows its tab', async ({ app }) => {
    await onDisk(app, await quartersFile(app, 64, 48), 'photo.png');
    await browserWindows(app, { open: ['photo.png'] });
    await app.evaluate(() => { Object.assign(window.__photopane.file('photo.png')!.handle, { kind: 'file' }); });
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['photo']);
    await newDocument(app, 'Other');
    await openRecent(app, 'photo.png');
    await expect(active(app)).toHaveText('photo');
    await expect(app.locator('.toast')).toHaveText('"photo.png" is already open');
    expect(await tabNames(app)).toEqual(['photo', 'Other']);
  });

  test('the empty tab gives its place to a file opened with one that is open already', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    for (const name of ['one.png', 'two.png']) await onDisk(app, png, name);
    await browserWindows(app, { open: ['one.png'] });
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['one']);
    await app.locator('.tab-add').click();
    await expect.poll(() => tabNames(app)).toEqual(['one', 'New Tab']);
    await browserWindows(app, { open: ['one.png', 'two.png'] });
    await runOpen(app);
    await expect.poll(() => tabNames(app)).toEqual(['one', 'two']);
    await expect(active(app)).toHaveText('two');
  });

  test('a file dropped into its window is not known to be the one open: it opens in a tab of its own, as before', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    await app.evaluate(b => window.__photopane.openFile(b, 'photo.png'), png);
    const file = { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
    await app.locator('.tabs').drop({ files: file });
    await expect.poll(() => tabNames(app)).toEqual(['photo', 'photo']);
    await app.locator('.tabs').drop({ files: file });
    await expect.poll(() => tabNames(app)).toEqual(['photo', 'photo', 'photo']);
    expect(await toastText(app)).toEqual([]);
  });
});

test('in a browser that gives no files (Safari, Firefox) the same file opens again, as before', async ({ app }) => {
  // (its window for files stood in for: the picture is picked in it each time)
  await app.evaluate(b => {
    (window as any).showOpenFilePicker = undefined;
    HTMLInputElement.prototype.click = function () {
      const picked = new DataTransfer();
      picked.items.add(new File([window.__photopane.bytes(b) as BlobPart], 'photo.png', { type: 'image/png' }));
      this.files = picked.files;
      this.dispatchEvent(new Event('change'));
    };
  }, await quartersFile(app, 64, 48));
  for (const names of [['photo'], ['photo', 'photo']]) {
    await app.keyboard.press('Control+o');
    await expect.poll(() => tabNames(app)).toEqual(names);
  }
  expect(await toastText(app)).toEqual([]);
});

test.describe('in the installed web version, a file the system hands over', () => {
  test.beforeEach(async ({ app }) => {
    await app.addInitScript(() => {
      Object.defineProperty(window, 'launchQueue', { configurable: true, value: { setConsumer: (f: unknown) => { (window as any).__consumer = f; } } });
    });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await onDisk(app, await quartersFile(app, 64, 48), 'photo.png');
  });
  const launch = (page: Page) => page.evaluate(() => { void (window as any).__consumer({ files: [{ ...window.__photopane.file('photo.png')!.handle }] }); });

  test('twice at once gets one tab; open already, it is shown', async ({ app }) => {
    // (a browser takes a moment to tell whether two handles are of one file: both readings are over by then)
    await app.evaluate(async b => {
      const pp = window.__photopane;
      await pp.openFile(b, 'first.png');
      const h = pp.file('first.png')!.handle, same = h.isSameEntry;
      h.isSameEntry = async (o: unknown) => { await new Promise(r => setTimeout(r, 100)); return same(o); };
      const twice = () => (window as any).__consumer({ files: [{ ...pp.file('photo.png')!.handle }] });
      await Promise.all([twice(), twice()]);
    }, await quartersFile(app, 64, 48));
    await settle(app);
    expect(await tabNames(app)).toEqual(['first', 'photo']);
    await newDocument(app, 'Other');
    await launch(app);
    await expect(active(app)).toHaveText('photo');
    expect(await tabNames(app)).toEqual(['first', 'photo', 'Other']);
  });

  for (const answer of ['Save', 'Cancel'] as const) test(`while its tab is closing, answered with ${answer}`, async ({ app }) => {
    await launch(app);
    await expect.poll(() => tabNames(app)).toEqual(['photo']);
    await paint(app, '#000000');
    await app.evaluate(() => window.__photopane.run('close'));
    await expect(question(app, 'photo')).toBeVisible();
    await launch(app);
    await settle(app);
    expect(await tabNames(app)).toEqual(['photo •']);
    await question(app, 'photo').getByRole('button', { name: answer, exact: true }).click();
    if (answer === 'Save') { await browserWindows(app, { save: 'photo.png' }); await confirmSave(app, 'PNG'); }
    else await expect(app.locator('.toast')).toHaveText('"photo.png" is already open');
    // saved and closed, it is opened anew; not closed, it is shown
    await expect.poll(() => tabNames(app)).toEqual([answer === 'Save' ? 'photo' : 'photo •']);
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps)).toEqual(answer === 'Save' ? ['h.open'] : ['h.open', 'cmd.fill']);
    expectColor(await pixel(app, 2, 2), BLACK);
  });
});

test.describe('a file saved over from another tab, in a browser', () => {
  /** Two documents, the file of the first about to be picked in the second's save window. */
  async function two(page: Page, first: [string, string | Uint8Array], second: [string, string | Uint8Array]) {
    const ids: number[] = [];
    for (const [name, file] of [first, second]) ids.push(await page.evaluate(([b, n]) => window.__photopane.openFile(b, n).then(d => d.id), [typeof file === 'string' ? file : b64(file), name] as const));
    await paint(page, '#ff0000');
    await browserWindows(page, { save: first[0] });
    return ids;
  }
  /** Writing into the file ends only once `__release` is called; `__writing`: it has begun. */
  const holdWrite = (page: Page, name: string) => page.evaluate(name => {
    const w = window as any, h = window.__photopane.file(name)!.handle, begin = h.createWritable, held = new Promise<void>(r => { w.__release = r; });
    h.createWritable = async () => { const ws = await begin(); w.__writing = true; return { write: ws.write, close: async () => { await held; await ws.close(); } }; };
  }, name);
  /** The first document as it is left: whole, unsaved, with no file; Ctrl+S in it opens the save window, closing it asks. */
  async function leftWhole(page: Page, id: number, name: string, color: number[] = QUARTERS.red) {
    expect(await info(page, id)).toMatchObject({ name, hasFile: false, dirty: true, steps: ['h.open'] });
    await expect(tab(page, name).first().locator('.tab-name')).toHaveText(`${name} •`);
    await show(page, id);
    expectColor(await pixel(page, 2, 2), color, 6);
    await page.keyboard.press('Control+s');
    await expect(dialog(page, 'Save As').locator('input.text-input')).toHaveValue(name);
    await page.keyboard.press('Escape');
    await expect(page.locator('.dlg')).toHaveCount(0);
    await page.evaluate(() => window.__photopane.run('close'));
    await question(page, name).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('.dlg')).toHaveCount(0);
  }

  test('Save As: the file is the document\'s written into it, and Ctrl+S goes on writing there', async ({ app }) => {
    const png = await quartersFile(app, 64, 48);
    const [one, second] = await two(app, ['one.png', png], ['two.png', png]);
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PNG', 'one');
    await expect(message(app, `"one.png" ${GIVEN}`)).toHaveCount(1);
    expect(await info(app, second)).toMatchObject({ name: 'one', fileName: 'one.png', hasFile: true, dirty: false });
    expectColor(await colorAt(app, 'one.png'), RED);
    await paint(app, '#000000');
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'one.png', 2);
    expectColor(await colorAt(app, 'one.png'), BLACK);
    await leftWhole(app, one, 'one');
    // each of the two is saved by itself as the tabs are closed
    await browserWindows(app, { save: 'two.png' });
    await newDocument(app, 'Keep');
    await tab(app, 'Keep').click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Close Others' }).click();
    await question(app, 'one').getByRole('button', { name: 'Save', exact: true }).click();
    await confirmSave(app, 'PNG', 'two');
    await expect.poll(() => tabNames(app)).toEqual(['Keep']);
    expectColor(await colorAt(app, 'one.png'), BLACK);
    expectColor(await colorAt(app, 'two.png'), QUARTERS.red);
  });

  test('a JPEG saved apart from a PSD: the JPEG\'s own document is left with no file, the PSD\'s stays with its PSD', async ({ app }) => {
    const [one, second] = await two(app, ['one.jpg', await quartersFile(app, 64, 48, 'image/jpeg')], ['art.psd', psdFile()]);
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'JPEG', 'one');
    await expect(message(app, 'Saved to one.jpg. Ctrl+S still saves to art.psd')).toHaveCount(1);
    await expect(message(app, `"one.jpg" ${GIVEN}`)).toHaveCount(1);
    expect(await info(app, second)).toMatchObject({ fileName: 'art.psd', hasFile: true, dirty: true });
    await leftWhole(app, one, 'one');
  });

  test('Export: the picture is nobody\'s, the document of that file is left with none', async ({ app }) => {
    const [one, second] = await two(app, ['one.png', await quartersFile(app, 64, 48)], ['two.png', await quartersFile(app, 64, 48)]);
    await app.evaluate(() => window.__photopane.run('export'));
    const win = dialog(app, 'Export');
    await win.getByRole('button', { name: 'PNG', exact: true }).click();
    await win.locator('.btn.primary').click();
    await expect(message(app, 'Exported')).toHaveCount(1);
    await expect(message(app, `"one.png" ${GIVEN}`)).toHaveCount(1);
    expect(await info(app, second)).toMatchObject({ fileName: 'two.png', hasFile: true, dirty: true });
    expectColor(await colorAt(app, 'one.png'), RED);
    await leftWhole(app, one, 'one');
  });

  test('a PSD written over the JPEG of another tab, and one over a PSD with what PhotoPane does not keep', async ({ app }) => {
    const [one] = await two(app, ['one.jpg', await quartersFile(app, 64, 48, 'image/jpeg')], ['art.psd', psdFile()]);
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PSD', 'second');
    await expect(message(app, 'The PSD was written to one.jpg.')).toHaveCount(1);
    await expect(message(app, `"one.jpg" ${GIVEN}`)).toHaveCount(1);
    await leftWhole(app, one, 'one');
    await app.evaluate(() => window.__photopane.closeAll());

    const [losing] = await two(app, ['losing.psd', psdFile({ adjustment: true })], ['two.png', await quartersFile(app, 64, 48)]);
    expect((await info(app, losing)).psdLosses).not.toEqual([]);
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PSD', 'losing');
    await expect(message(app, `"losing.psd" ${GIVEN}`)).toHaveCount(1);
    // (the PSD that had it is gone: the document is offered under its own name, no copy to spare the original)
    await leftWhole(app, losing, 'losing', [200, 200, 200, 255]);
  });

  test('a write that fails: the file picked is empty by then, so the document that had it is unsaved, and still tied to it', async ({ app }) => {
    const [one] = await two(app, ['one.png', await quartersFile(app, 64, 48)], ['two.png', await quartersFile(app, 64, 48)]);
    await app.evaluate(() => { window.__photopane.file('one.png')!.failWith = 'The disk is full'; });
    await holdWrite(app, 'one.png');
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PNG', 'one');
    // (at once: the page may be closed before the file is written)
    await app.waitForFunction(() => (window as any).__writing === true);
    expect((await info(app, one)).dirty).toBe(true);
    await app.evaluate(() => (window as any).__release());
    await expect(message(app, 'The disk is full')).toHaveCount(1);
    await expect(message(app, '"one.png" couldn\'t be written and is empty now. It is open in another tab too. Save both documents again: they are marked as unsaved.')).toHaveCount(1);
    await expect(tab(app, 'one').locator('.tab-name')).toHaveText('one •');
    await dialog(app, 'Save As').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await info(app, one)).toMatchObject({ hasFile: true, dirty: true });
    expect(await message(app, GIVEN).count()).toBe(0);
    await app.evaluate(() => { window.__photopane.file('one.png')!.failWith = null; });
    await show(app, one);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'one.png');
    expectColor(await colorAt(app, 'one.png'), QUARTERS.red);
  });

  test('while that tab\'s own Ctrl+S is still being written: the picture saved over it last is the one in the file', async ({ app }) => {
    const [one, second] = await two(app, ['one.png', await quartersFile(app, 64, 48)], ['two.png', await quartersFile(app, 64, 48)]);
    await show(app, one);
    await paint(app, '#000000');
    await holdWrite(app, 'one.png');
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writing === true);
    await show(app, second);
    await app.keyboard.press('Control+Shift+s');
    await confirmSave(app, 'PNG', 'one');
    await settle(app);
    await app.evaluate(() => (window as any).__release());
    await expect(message(app, `"one.png" ${GIVEN}`)).toHaveCount(1);
    expect((await memoryFile(app, 'one.png'))!.writes).toBe(2);
    expectColor(await colorAt(app, 'one.png'), RED);
    expect(await info(app, one)).toMatchObject({ hasFile: false, dirty: true });
    expect(await info(app, second)).toMatchObject({ hasFile: true, dirty: false });
  });
});
