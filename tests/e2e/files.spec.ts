import { test, expect, expectColor, quartersFile, QUARTERS, pixel, pixels, difference, memoryFile, waitForWrites, decode, dialog, b64, unb64, clickAt } from './helpers';
import { exifSegment, withSegment, findExif, readExifSegment } from '../helpers/exif';
import { psdEffects } from '../helpers/psd';

test.describe('opening and saving', () => {
  test('a PNG opens as one layer and Ctrl+S writes it back in place, with its pixels and resolution', async ({ app }) => {
    // (a PNG that states a resolution: made by the app's own export of a 300 ppi picture)
    const src = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 64, height: 48, background: null, ppi: 300 });
      await pp.fillRect(undefined, { x: 0, y: 0, w: 32, h: 48 }, '#e02020');
      await pp.fillRect(undefined, { x: 40, y: 8, w: 16, h: 16 }, 'rgba(32, 64, 224, 0.5)');
      const b = pp.base64(await pp.exportBytes('png'));
      await pp.closeAll();
      return b;
    });
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'picture.png'), src);
    expect(d).toMatchObject({ name: 'picture', fileName: 'picture.png', width: 64, height: 48, ppi: 300, dirty: false, layerCount: 1, hasFile: true });
    expectColor(await pixel(app, 5, 5), QUARTERS.red, 0);
    expect(await pixel(app, 60, 40)).toEqual([0, 0, 0, 0]);
    // (a half-transparent colour is rounded on its way through the canvas, a little differently in each browser)
    expectColor(await pixel(app, 45, 12), [32, 64, 224, 128], 4);

    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 30, w: 10, h: 10 }, '#00ff00'));
    expect((await app.evaluate(() => window.__photopane.document())).dirty).toBe(true);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'picture.png');
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect((await app.evaluate(() => window.__photopane.document())).dirty).toBe(false);

    const saved = (await memoryFile(app, 'picture.png'))!;
    expect([...saved.bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const before = await pixels(app);
    const again = await app.evaluate(b => window.__photopane.openFile(b, 'again.png'), b64(saved.bytes));
    expect(again).toMatchObject({ width: 64, height: 48, ppi: 300 });
    // opaque pixels exactly; the half-transparent square within the rounding of its colour
    expect(await pixel(app, 5, 5)).toEqual([224, 32, 32, 255]);
    expect(await pixel(app, 5, 35)).toEqual([0, 255, 0, 255]);
    expect(await pixel(app, 60, 40)).toEqual([0, 0, 0, 0]);
    expect(difference(await pixels(app), before).max).toBeLessThanOrEqual(3);
  });

  test('a JPEG keeps its metadata through Ctrl+S: turned as its orientation says, the thumbnail dropped, the resolution kept', async ({ app }) => {
    const plain = unb64(await quartersFile(app, 64, 48, 'image/jpeg'));
    // (the camera held on its side: the picture is to be turned a quarter clockwise when shown)
    const src = withSegment(plain, exifSegment({ orientation: 6, ppi: 240, thumbnail: new Uint8Array(300).fill(0xab) }));
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'photo.JPG'), b64(src));
    expect(d).toMatchObject({ width: 48, height: 64, hasExif: true, dirty: false, layerCount: 1 });
    // the top left quarter (red) is at the top right now
    expectColor(await pixel(app, 40, 8), QUARTERS.red, 12);
    expectColor(await pixel(app, 8, 8), QUARTERS.blue, 12);

    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 4, h: 4 }, '#000'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.JPG');
    await expect(app.locator('.dlg')).toHaveCount(0);

    const saved = (await memoryFile(app, 'photo.JPG'))!.bytes;
    expect([...saved.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    const exif = findExif(saved);
    expect(exif, 'the saved file has its EXIF').not.toBeNull();
    const meta = readExifSegment(exif!);
    expect(meta.make).toBe('PhotoPane Test Camera');
    expect(meta.date).toBe('2020:01:02 03:04:05');
    expect(meta.orientation, 'the pixels are turned already').toBe(1);
    expect(meta.nextIfd, 'no thumbnail of the picture as it was').toBe(0);
    expect(saved.length).toBeLessThan(plain.length + exif!.length + 600);
    // the picture in the file is the one on screen
    const dec = await decode(app, saved, [[40, 8], [8, 8], [8, 56]]);
    expect([dec.width, dec.height]).toEqual([48, 64]);
    expectColor(dec.colors[0], QUARTERS.red, 14);
    expectColor(dec.colors[1], QUARTERS.blue, 14);
    expectColor(dec.colors[2], QUARTERS.yellow, 14);
    // and opens with the same resolution it was opened with
    const again = await app.evaluate(b => window.__photopane.openFile(b, 'again.jpg'), b64(saved));
    expect(again.ppi).toBe(d.ppi);
    expect(again).toMatchObject({ width: 48, height: 64, hasExif: true });
  });

  test('Save As: a JPEG under its own name keeps the metadata whatever the box says, a new file follows the box', async ({ app }) => {
    const src = withSegment(unb64(await quartersFile(app, 64, 48, 'image/jpeg')), exifSegment({ orientation: 1 }));
    await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'photo.jpg'); }, b64(src));

    // under another name, the Keep metadata box unticked (as it is at first): a file without it
    await app.keyboard.press('Control+Shift+s');
    const dlg = dialog(app, 'Save');
    await dlg.locator('.seg-btn', { hasText: 'JPEG' }).click();
    await dlg.locator('input.text-input').fill('copy');
    await expect(dlg.locator('input[type=checkbox]')).not.toBeChecked();
    await dlg.locator('.btn.primary').click();
    await waitForWrites(app, 'copy.jpg');
    expect(findExif((await memoryFile(app, 'copy.jpg'))!.bytes)).toBeNull();
    expect((await app.evaluate(() => window.__photopane.document())).hasExif, 'the picture is that new file now').toBe(false);
    await app.evaluate(() => window.__photopane.closeAll());

    // under its own name: no box, the file keeps what it has
    await app.evaluate(b => window.__photopane.openFile(b, 'photo.jpg'), b64(src));
    await app.keyboard.press('Control+Shift+s');
    const own = dialog(app, 'Save');
    await own.locator('.seg-btn', { hasText: 'JPEG' }).click();
    await expect(own.locator('input.text-input')).toHaveValue('photo');
    await expect(own.locator('input[type=checkbox]')).toHaveCount(0);
    await own.locator('.btn.primary').click();
    await waitForWrites(app, 'photo.jpg');
    expect(readExifSegment(findExif((await memoryFile(app, 'photo.jpg'))!.bytes)!).make).toBe('PhotoPane Test Camera');
    expect((await app.evaluate(() => window.__photopane.fileNames())).sort()).toEqual(['copy.jpg', 'photo.jpg']);
  });

  test('a JPEG\'s own file picked in the system\'s save window keeps its metadata, also after Close Others asks about it', async ({ app }) => {
    const src = withSegment(unb64(await quartersFile(app, 64, 48, 'image/jpeg')), exifSegment({ orientation: 1 }));
    // photo.jpg opened twice (one file, two tabs), a different change in each, Keep after them; the box unticked
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      const one = await pp.openFile(b, 'photo.jpg');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
      await pp.openFile(b, 'photo.jpg', { file: false });
      const d1 = pp.app.docs.find(d => d.id === one.id)!, d2 = pp.app.doc!;
      d2.fileHandle = d1.fileHandle; d2.fileName = d1.fileName; d2.exif = d1.exif;
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#10e0a0');
      await pp.newDocument({ width: 80, height: 60, name: 'Keep' });
      // (the system's save window: the user picks photo.jpg itself in it)
      (window as any).showSaveFilePicker = async () => d1.fileHandle;
    }, b64(src));
    const tabName = (name: string) => app.locator('.tab-name', { hasText: new RegExp(`^${name}( •)?$`) });
    await tabName('Keep').click({ button: 'right' });
    await app.locator('.ctx-menu .menu-item', { hasText: 'Close Others' }).click();
    const question = () => dialog(app, 'PhotoPane').filter({ hasText: 'Save changes to the document "photo" before closing?' });
    const saveOver = async () => {
      await question().getByRole('button', { name: 'Save', exact: true }).click();
      const save = dialog(app, 'Save As');
      await save.getByRole('button', { name: 'JPEG', exact: true }).click();
      await expect(save.locator('input.text-input')).toHaveValue('photo');
      await save.getByRole('button', { name: 'Save', exact: true }).click();
    };
    await saveOver();
    await waitForWrites(app, 'photo.jpg');
    await saveOver();
    // the same-file question, then Save As…: the file picked in the system's window is photo.jpg again
    const warn = dialog(app, 'PhotoPane').filter({ hasText: '"photo.jpg" has just been saved from another tab.' });
    await warn.getByRole('button', { name: 'Save As…', exact: true }).click();
    await waitForWrites(app, 'photo.jpg', 2);
    const saved = (await memoryFile(app, 'photo.jpg'))!.bytes;
    expect(findExif(saved), 'written over its own file, the JPEG keeps its EXIF').not.toBeNull();
    expect(readExifSegment(findExif(saved)!).make).toBe('PhotoPane Test Camera');
    expectColor((await decode(app, saved, [[12, 12]])).colors[0], [16, 224, 160, 255], 24);
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().map(d => d.name))).toEqual(['Keep']);
  });

  test('a stored save quality out of range or not a whole number is not used: the format\'s default is', async ({ app }) => {
    const got = await app.evaluate(() => {
      const pp = window.__photopane, files = pp.internals.files as unknown as { qualityFor(f: string): number };
      const at = (q: unknown, jpegQuality?: unknown) => { pp.app.settings.quality = { jpeg: q }; pp.app.settings.jpegQuality = jpegQuality; return files.qualityFor('jpeg'); };
      return [at(80), at(4294967297), at(5), at(1), at(100), at(0), at(101), at('90'), at(90.5), at(undefined, 70), at(-1, 300)];
    });
    // (1 to 100, as the Save window's field takes it)
    expect(got).toEqual([80, 92, 5, 1, 100, 92, 92, 92, 92, 70, 92]);
  });

  test('a PSD keeps layers, groups, masks, blend modes and layer styles through a save and reopen', async ({ app }) => {
    const before = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 120, height: 90, background: '#d8d8d8', ppi: 150 });
      await pp.addLayer({
        name: 'Styled', x: 20, y: 15, width: 50, height: 40, fill: '#3060c0', opacity: 0.8, fillOpacity: 0.9, blend: 'multiply',
        effects: {
          stroke: [{ enabled: true, size: 3, color: { r: 200, g: 30, b: 30 }, position: 'outside' }, { enabled: true, size: 6, color: { r: 20, g: 20, b: 20 }, position: 'outside' }],
          dropShadow: [{ enabled: true, distance: 6, size: 4, angle: 135, opacity: 0.6 }],
          innerShadow: [{ enabled: true, distance: 3, size: 2 }],
          outerGlow: { enabled: true, size: 6, color: { r: 255, g: 240, b: 120 } },
          innerGlow: { enabled: true, size: 4 },
          satin: { enabled: true },
          bevel: { enabled: true, size: 4 },
          colorOverlay: [{ enabled: true, color: { r: 40, g: 160, b: 80 }, opacity: 0.5 }],
          gradientOverlay: [{ enabled: true, opacity: 0.4, angle: 45 }],
        },
      });
      await pp.addLayer({ name: 'Masked', x: 60, y: 30, width: 50, height: 50, fill: '#e0a020', blend: 'screen' });
      await pp.select({ ellipse: [65, 35, 40, 40] });
      await pp.run('maskReveal');
      await pp.select(null);
      await pp.run('newGroup');
      await pp.addLayer({ name: 'In group', x: 5, y: 60, width: 30, height: 20, fill: '#208020', lockAlpha: true, visible: true });
      await pp.addLayer({ name: 'Hidden', x: 0, y: 0, width: 10, height: 10, fill: '#ff00ff', visible: false });
      const psd = pp.base64(await pp.exportBytes('psd'));
      return { psd, layers: pp.layers(), px: Array.from(pp.pixels().data) };
    });
    // every effect that carries a contour is written with a valid curve (not an empty one)
    const linear = { name: 'Linear', curve: [{ x: 0, y: 0 }, { x: 255, y: 255 }] };
    const writtenFx = psdEffects(unb64(before.psd), 'Styled')!;
    expect(writtenFx.dropShadow?.[0].contour).toEqual(linear);
    expect(writtenFx.innerShadow?.[0].contour).toEqual(linear);
    expect(writtenFx.outerGlow?.contour).toEqual(linear);
    expect(writtenFx.innerGlow?.contour).toEqual(linear);
    expect(writtenFx.satin?.contour).toEqual(linear);
    expect(writtenFx.bevel?.contour).toEqual(linear);

    const d = await app.evaluate(b => window.__photopane.openFile(b, 'layers.psd'), before.psd);
    expect(d).toMatchObject({ width: 120, height: 90, ppi: 150, psdLosses: [], dirty: false });
    const after = await app.evaluate(() => window.__photopane.layers());
    const brief = (ls: typeof after) => ls.map(l => ({
      name: l.name, kind: l.kind, depth: l.depth, visible: l.visible, opacity: +l.opacity.toFixed(2), fillOpacity: +l.fillOpacity.toFixed(2),
      blend: l.blend, lockAlpha: l.lockAlpha, mask: !!l.mask,
    }));
    expect(brief(after)).toEqual(brief(before.layers));
    // the styles: every effect that was on is on, with its main settings
    const styled = (ls: typeof after) => ls.find(l => l.name === 'Styled')!.effects;
    const a = styled(after), b = styled(before.layers);
    expect(a.stroke.map(s => [s.enabled, s.size, s.position, s.color])).toEqual(b.stroke.map(s => [s.enabled, s.size, s.position, s.color]));
    expect(a.dropShadow.map(s => [s.enabled, s.distance, s.size, s.angle, +s.opacity.toFixed(2)])).toEqual(b.dropShadow.map(s => [s.enabled, s.distance, s.size, s.angle, +s.opacity.toFixed(2)]));
    for (const k of ['outerGlow', 'innerGlow', 'satin', 'bevel'] as const) expect(a[k].enabled, k).toBe(true);
    for (const k of ['innerShadow', 'colorOverlay', 'gradientOverlay'] as const) expect(a[k][0].enabled, k).toBe(true);
    expect(a.colorOverlay[0].color).toEqual({ r: 40, g: 160, b: 80 });
    // and the picture looks the same
    const diff = difference(await pixels(app), { width: 120, height: 90, data: before.px });
    expect(diff.mean, `the picture after the round trip (max ${diff.max}, mean ${diff.mean})`).toBeLessThan(0.6);
    expect(diff.max).toBeLessThanOrEqual(24);

    // Ctrl+S into the PSD asks nothing and writes a PSD with the layers
    await app.evaluate(() => window.__photopane.setLayer(undefined, { opacity: 0.5 }));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'layers.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
    const saved = (await memoryFile(app, 'layers.psd'))!.bytes;
    expect(String.fromCharCode(...saved.subarray(0, 4))).toBe('8BPS');
    expect(psdEffects(saved, 'Styled')?.dropShadow?.[0].contour).toEqual(linear);
    const reopened = await app.evaluate(b => window.__photopane.openFile(b, 'reopened.psd'), b64(saved));
    expect(reopened.layerCount).toBe(after.length);
  });

  test('a text layer remains editable through Save As PSD and a subsequent resave', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 240, height: 120, name: 'Caption' });
      await pp.setTool('text', { font: 'Arial', size: 20 });
    });
    await clickAt(app, 40, 46);
    const editor = app.locator('.text-input-proxy');
    await expect(editor).toBeFocused();
    await app.keyboard.insertText('Original caption');
    await app.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    const before = await app.evaluate(() => window.__photopane.layer());
    expect(before).toMatchObject({ kind: 'text', text: 'Original caption' });

    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.seg-btn.on')).toHaveText('PSD');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForWrites(app, 'Caption.psd');
    const first = (await memoryFile(app, 'Caption.psd'))!;
    const layerAfterOpen = await app.evaluate(async bytes => {
      const pp = window.__photopane;
      await pp.closeAll();
      await pp.openFile(bytes, 'Caption.psd');
      await pp.setTool('text');
      return pp.layers().find(l => l.kind === 'text');
    }, b64(first.bytes));
    expect(layerAfterOpen).toMatchObject({ name: before.name, text: 'Original caption' });

    await clickAt(app, 45, 43);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue('Original caption');
    await editor.selectText();
    await app.keyboard.insertText('Edited caption');
    await app.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'Caption.psd');
    const edited = (await memoryFile(app, 'Caption.psd'))!;
    expect(edited.bytes).not.toEqual(first.bytes);
    const after = await app.evaluate(async bytes => {
      const pp = window.__photopane;
      await pp.closeAll();
      await pp.openFile(bytes, 'Caption.psd');
      return pp.layers().filter(l => l.kind === 'text');
    }, b64(edited.bytes));
    expect(after.map(l => [l.name, l.text])).toEqual([[before.name, 'Edited caption']]);
  });

  test('a WebP and a PDF are written in their formats', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 64, 48));
    const [webp, pdf] = await app.evaluate(async () => {
      const pp = window.__photopane;
      return [pp.base64(await pp.exportBytes('webp')), pp.base64(await pp.exportBytes('pdf'))];
    });
    const w = unb64(webp), p = unb64(pdf);
    // (a browser that cannot encode WebP gives PNG: the app writes what the browser gives)
    expect(['RIFF', '\x89PNG']).toContain(String.fromCharCode(...w.subarray(0, 4)));
    expect(String.fromCharCode(...p.subarray(0, 8))).toBe('%PDF-1.4');
    expect(Buffer.from(p).toString('latin1')).toContain('/Width 64 /Height 48');
  });
});

test.describe('Save As in the desktop app on a Mac: the file picked in the system\'s save window', () => {
  type Page = import('@playwright/test').Page;
  /**
   * The page as the Mac app has it: the system a Mac, its desktop bridge faked with a disk in memory (read, written
   * through a temporary file and a rename, as safewrite does) and the system's save window giving `__pick`.
   */
  async function macDesktop(app: Page, files: Record<string, string>) {
    await app.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel', configurable: true });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined, configurable: true });
    });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await app.evaluate(files => {
      const w = window as any;
      w.__disk = Object.fromEntries(Object.entries(files).map(([p, b]) => [p, window.__photopane.bytes(b).slice()]));
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
        transformCallback: () => 0,
        invoke: async (cmd: string, args: any, options?: { headers?: Record<string, string> }) => {
          if (cmd === 'plugin:fs|read_file') return w.__disk[args.path].slice().buffer;
          if (cmd === 'plugin:dialog|save') return w.__pick;
          if (cmd === 'plugin:fs|write_file') { w.__disk[decodeURIComponent(options!.headers!.path)] = new Uint8Array(args).slice(); return undefined; }
          if (cmd === 'plugin:fs|rename') { w.__disk[args.newPath] = w.__disk[args.oldPath]; delete w.__disk[args.oldPath]; return undefined; }
          if (cmd === 'plugin:fs|remove') { delete w.__disk[args.path]; return undefined; }
          return undefined;
        },
      };
    }, files);
  }
  const disk = async (app: Page, path: string) => {
    const b = await app.evaluate(p => { const f = (window as any).__disk[p]; return f ? window.__photopane.base64(f) : null; }, path);
    return b ? unb64(b) : null;
  };
  /** Save As with the Keep metadata box left unticked, under a name of the app's window, then `picked` in the system's. */
  async function saveAs(app: Page, path: string, name: string, picked: string) {
    await app.evaluate(p => { (window as any).__pick = p; return window.__photopane.internals.desktop.openPaths([p]); }, path);
    await expect.poll(() => app.evaluate(() => window.__photopane.document()?.hasExif)).toBe(true);
    await app.evaluate(p => { (window as any).__pick = p; }, picked);
    await app.evaluate(() => window.__photopane.run('saveAs'));
    const dlg = dialog(app, 'Save');
    await dlg.locator('.seg-btn', { hasText: 'JPEG' }).click();
    await dlg.locator('input.text-input').fill(name);
    await expect(dlg.locator('input[type=checkbox]')).not.toBeChecked();
    await dlg.locator('.btn.primary').click();
    await expect.poll(() => disk(app, picked).then(b => !!b)).toBe(true);
    await expect(app.locator('.dlg')).toHaveCount(0);
    return (await disk(app, picked))!;
  }

  test('its own JPEG, named with a letter\'s accent written apart, is written with its metadata; a name only in another case is a new file, without it', async ({ app }) => {
    const src = withSegment(unb64(await quartersFile(app, 64, 48, 'image/jpeg')), exifSegment({ orientation: 1 }));
    const cafe = '/Users/me/Pics/Café.jpg', photo = '/Users/me/Pics/Photo.jpg';
    await macDesktop(app, { [cafe]: b64(src), [photo]: b64(src) });

    // «Café.jpg» opened with «é» as one character, picked in the system's window as «e» and its accent: one file on
    // every Mac disk, written over with its EXIF as Save does
    const own = await saveAs(app, cafe, 'Cafe draft', '/Users/me/Pics/Café.jpg');
    expect(findExif(own), 'written over its own file, the JPEG keeps its EXIF').not.toBeNull();
    expect(readExifSegment(findExif(own)!).make).toBe('PhotoPane Test Camera');
    await app.evaluate(() => window.__photopane.closeAll());

    // «photo.jpg» picked for «Photo.jpg»: on a disk telling case apart a new file, written as the box says
    const other = await saveAs(app, photo, 'photo draft', '/Users/me/Pics/photo.jpg');
    expect(findExif(other), 'a new file, the box unticked: no EXIF').toBeNull();
    expect((await app.evaluate(() => window.__photopane.document())).hasExif).toBe(false);
    expect(findExif((await disk(app, photo))!), 'the original is left as it was').not.toBeNull();
  });
});
