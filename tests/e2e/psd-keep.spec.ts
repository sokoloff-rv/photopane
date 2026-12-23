import { readPsd } from 'ag-psd';
import { test, expect, expectColor, quartersFile, QUARTERS, pixel, memoryFile, waitForWrites, dialog, drag, b64, unb64 } from './helpers';
import { psdFile, psdGlow, psdGuides, psdResource, GLOW_GRADIENT } from '../helpers/psd';
import { exifSegment, withSegment, findExif, readExifSegment, overlappingIfdsTiff } from '../helpers/exif';

/**
 * What a PSD keeps through PhotoPane: guides, the picture's EXIF, and the gradient of a glow (shown in one colour).
 * Synthetic files (tests/helpers/psd.ts), opened and saved as the user does it; the saved bytes are read back with
 * ag-psd and byte by byte. The same through the reader and the writer alone: tests/unit/psdkeep.test.ts.
 */
type Page = import('@playwright/test').Page;
const doc = (page: Page) => page.evaluate(() => window.__photopane.document());
const open = (page: Page, bytes: Uint8Array, name: string) => page.evaluate(([b, n]) => window.__photopane.openFile(b, n), [b64(bytes), name] as const);
const saved = async (page: Page, name: string) => (await memoryFile(page, name))!.bytes;
const change = (page: Page) => page.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
/** The most opaque pixel drawn over the picture within a few screen pixels of a document point, along a row or a column. */
const drawnAt = (page: Page, x: number, y: number, along: 'x' | 'y') => page.evaluate(([x, y, along]) => {
  const pp = window.__photopane, n = Math.ceil(3 * pp.dpr());
  let a = 0;
  for (let k = -n; k <= n; k++) a = Math.max(a, pp.overlayPixel(x as number, y as number, along === 'x' ? k : 0, along === 'y' ? k : 0)[3]);
  return a;
}, [x, y, along] as const);
const EXIF = 1058;
/** What a PSD's EXIF resource (a TIFF structure) says, read as the segment a JPEG would carry it in. */
const exifOf = (psd: Uint8Array) => {
  const tiff = psdResource(psd, EXIF);
  return tiff ? readExifSegment(new Uint8Array([0xff, 0xe1, 0, 0, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff])) : null;
};

test.describe('guides in a PSD', () => {
  test('open with the file, are drawn, and are saved where they are after one is dragged', async ({ app }) => {
    const file = psdFile({ guides: { grid: { horizontal: 320, vertical: 320 }, guides: [{ location: 10, direction: 'vertical' }, { location: 22.5, direction: 'horizontal' }] } });
    const d = await open(app, file, 'guides.psd');
    expect(d).toMatchObject({ guides: { v: [10], h: [22.5] }, dirty: false, psdLosses: [] });
    expect(await drawnAt(app, 10, 3, 'x'), 'the vertical guide').toBeGreaterThan(100);
    expect(await drawnAt(app, 35, 22.5, 'y'), 'the horizontal guide').toBeGreaterThan(100);
    expect(await drawnAt(app, 30, 3, 'x'), 'no guide here').toBe(0);

    // dragged with the Move tool (to about 30: where the pointer's whole screen pixel falls): the picture has unsaved
    // changes, and Ctrl+S writes the guides as they are now (View → Snap off: a guide dragged sticks to the picture's
    // middle, 25, which is not what is looked at here)
    await app.evaluate(() => { const pp = window.__photopane; pp.app.settings.snap = false; return pp.setTool('move'); });
    await drag(app, [10, 12], [30, 12]);
    await expect.poll(async () => (await doc(app)).guides.v[0]).toBeGreaterThan(27);
    const at = (await doc(app)).guides.v[0];
    expect(at).toBeLessThan(33);
    expect(await doc(app)).toMatchObject({ guides: { v: [at], h: [22.5] }, dirty: true });
    expect(await drawnAt(app, at, 3, 'x')).toBeGreaterThan(100);
    expect(await drawnAt(app, 10, 3, 'x')).toBe(0);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'guides.psd');
    await expect(app.locator('.dlg')).toHaveCount(0);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    const out = psdGuides(await saved(app, 'guides.psd'))!;
    expect(out.grid, 'the grid of the file').toEqual({ horizontal: 320, vertical: 320 });
    expect(out.guides!.map(g => [g.direction, g.location])).toEqual([['vertical', at], ['horizontal', 22.5]]);

    // a click on the guide that does not move it leaves the picture saved
    await drag(app, [at, 12], [at, 12]);
    await app.evaluate(() => window.__photopane.settle());
    expect(await doc(app)).toMatchObject({ guides: { v: [at], h: [22.5] }, dirty: false });
    expect((await open(app, await saved(app, 'guides.psd'), 'again.psd')).guides).toEqual({ v: [at], h: [22.5] });
  });

  test('a guide moved while the PSD is being written leaves the picture unsaved: the file has it where it was', async ({ app }) => {
    await open(app, psdFile({ guides: { guides: [{ location: 10, direction: 'vertical' }] } }), 'slow.psd');
    // (each write takes a while, as a large PSD on a slow disk; `__writing`: the file is encoded and being written)
    await app.evaluate(() => {
      const f = window.__photopane.file('slow.psd')!, begin = f.handle.createWritable;
      f.writeDelay = 1000;
      f.handle.createWritable = async () => { (window as any).__writing = true; return begin(); };
    });
    // (View → Snap off, as above)
    await app.evaluate(() => { const pp = window.__photopane; pp.app.settings.snap = false; return pp.setTool('move'); });
    await change(app);
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writing === true);
    await drag(app, [10, 12], [30, 12]);
    expect(await app.evaluate(() => window.__photopane.file('slow.psd')!.writes), 'still being written').toBe(0);
    const at = (await doc(app)).guides.v[0];
    expect(at).toBeGreaterThan(27);
    await waitForWrites(app, 'slow.psd');
    await expect(app.locator('.toast', { hasText: 'Saved' })).toBeVisible();
    expect((await doc(app)).dirty).toBe(true);
    expect(psdGuides(await saved(app, 'slow.psd'))!.guides!.map(g => g.location)).toEqual([10]);
    // saved again with nothing moved meanwhile: the file has the guide where it is, and the picture is saved
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'slow.psd', 2);
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    expect(psdGuides(await saved(app, 'slow.psd'))!.guides!.map(g => g.location)).toEqual([at]);
  });

  test('a guide pulled out and undone while the PSD is being written: the file has the picture as it is, which is saved', async ({ app }) => {
    await open(app, psdFile({ guides: { guides: [{ location: 10, direction: 'vertical' }] } }), 'slow.psd');
    await app.evaluate(() => {
      const f = window.__photopane.file('slow.psd')!, begin = f.handle.createWritable;
      f.writeDelay = 3000;
      f.handle.createWritable = async () => { (window as any).__writing = true; return begin(); };
    });
    await change(app);
    await app.keyboard.press('Control+s');
    await app.waitForFunction(() => (window as any).__writing === true);
    await app.evaluate(() => { const a = window.__photopane.app, d = a.doc!; d.addGuide('v', 30); a.guidesEdited(d, 'h.newGuide'); });
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await doc(app)).guides.v).toEqual([10]);
    expect(await app.evaluate(() => window.__photopane.file('slow.psd')!.writes), 'still being written').toBe(0);
    await waitForWrites(app, 'slow.psd');
    await expect(app.locator('.toast', { hasText: 'Saved' })).toBeVisible();
    expect((await doc(app)).dirty).toBe(false);
    expect(psdGuides(await saved(app, 'slow.psd'))!.guides!.map(g => g.location)).toEqual([10]);
  });

  test('a coloured guide cleared and an ordinary one put in its place: the file saved has the ordinary one', async ({ app }) => {
    const red = { r: 255, g: 0, b: 0 };
    await open(app, psdFile({ guides: { guides: [{ location: 10, direction: 'vertical', color: red }, { location: 20, direction: 'vertical', color: red }] } }), 'red.psd');
    expect((await doc(app)).guideColors.v).toEqual([red, red]);
    await app.evaluate(() => window.__photopane.run('clearGuides'));
    await app.evaluate(() => window.__photopane.run('newGuide'));
    await dialog(app, 'Create Guide').locator('input.text-input').fill('10');
    await dialog(app, 'Create Guide').locator('.btn.primary').click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect((await doc(app)).guides.v).toEqual([10]);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'red.psd');
    const g = psdGuides(await saved(app, 'red.psd'))!.guides!;
    expect(g.map(x => x.location)).toEqual([10]);
    expect(g[0].color).not.toEqual(red);
    expect((await open(app, await saved(app, 'red.psd'), 'again.psd')).guideColors.v[0]).not.toEqual(red);
  });

  test('a guide lying outside the picture stays when it is clicked; a guide dragged out of the picture is removed', async ({ app }) => {
    const file = psdFile({ guides: { guides: [{ location: -6, direction: 'vertical' }, { location: 36, direction: 'horizontal' }, { location: 10, direction: 'vertical' }] } });
    expect((await open(app, file, 'outside.psd')).guides).toEqual({ v: [-6, 10], h: [36] });
    await app.evaluate(() => window.__photopane.setTool('move'));
    // (a press and a release in place, on each of the guides outside the picture)
    for (const [x, y] of [[-6, 12], [20, 36]]) {
      const p = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), [x, y] as const);
      await app.mouse.move(p.x, p.y);
      await app.mouse.down();
      await app.mouse.up();
    }
    await app.evaluate(() => window.__photopane.settle());
    expect(await doc(app)).toMatchObject({ guides: { v: [-6, 10], h: [36] }, dirty: false });
    // the guide inside, dragged out past the picture's left edge, is gone; the others stay
    await drag(app, [10, 12], [-15, 12]);
    await expect.poll(() => doc(app)).toMatchObject({ guides: { v: [-6], h: [36] }, dirty: true });
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'outside.psd');
    expect(psdGuides(await saved(app, 'outside.psd'))!.guides!.map(g => [g.direction, g.location])).toEqual([['vertical', -6], ['horizontal', 36]]);
  });

  test('View → Clear Guides in a picture kept in a PSD leaves it unsaved: closing it asks, and saving writes a file without guides', async ({ app }) => {
    await open(app, psdFile({ guides: { guides: [{ location: 10, direction: 'vertical' }, { location: 5, direction: 'horizontal' }] } }), 'clear.psd');
    expect((await doc(app)).dirty).toBe(false);
    await app.evaluate(() => window.__photopane.run('clearGuides'));
    expect(await doc(app)).toMatchObject({ guides: { v: [], h: [] }, dirty: true });
    await expect(app.locator('.tab-name', { hasText: 'clear' })).toContainText('•');
    await app.evaluate(() => window.__photopane.run('close'));
    const ask = dialog(app, 'PhotoPane');
    await expect(ask.locator('.dlg-text')).toContainText('clear');
    await ask.locator('.btn', { hasText: 'Cancel' }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await app.evaluate(() => window.__photopane.documents().length)).toBe(1);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'clear.psd');
    await expect.poll(async () => (await doc(app)).dirty).toBe(false);
    expect(psdGuides(await saved(app, 'clear.psd'))!.guides).toEqual([]);
  });

  test('pulled out of a ruler in a new picture, they are saved in a PSD as the picture has them: scaled by Image Size, gone after a crop', async ({ app }) => {
    await app.evaluate(async () => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 200, height: 120 });
      if (!pp.app.settings.rulers) await pp.run('rulers');
    });
    // from the ruler along the top, down to the middle of the picture
    const [from, to] = await app.evaluate(() => {
      const pp = window.__photopane, r = pp.app.viewport.el.getBoundingClientRect(), p = pp.toScreen(100, 60);
      return [{ x: p.x, y: r.top + 6 }, p];
    });
    await app.mouse.move(from.x, from.y);
    await app.mouse.down();
    await app.mouse.move(to.x, to.y, { steps: 6 });
    await app.mouse.up();
    await expect.poll(async () => (await doc(app)).guides).toEqual({ h: [60], v: [] });
    // (a guide alone does not make a picture that is not kept in a PSD one with unsaved changes: no file would keep it)
    expect((await doc(app)).dirty).toBe(false);

    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!;
      pp.internals.docdialogs.resizeDocument(d, 300, 180, 'bicubic');
      pp.app.commit('cmd.imageSize');
      await pp.settle();
    });
    expect((await doc(app)).guides).toEqual({ h: [90], v: [] });
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    await save.locator('.seg-btn', { hasText: 'PSD' }).click();
    await save.locator('input.text-input').fill('made');
    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'made.psd');
    expect(psdGuides(await saved(app, 'made.psd'))!.guides!.map(g => [g.direction, g.location])).toEqual([['horizontal', 90]]);
    expect((await open(app, await saved(app, 'made.psd'), 'reopened.psd')).guides).toEqual({ h: [90], v: [] });

    // (a crop that cuts the guide off takes it away: the file written after it has none)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [10, 10, 100, 70] });
      await pp.run('cropToSel');
    });
    await expect.poll(async () => (await doc(app)).guides).toEqual({ h: [], v: [] });
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'reopened.psd');
    expect(psdGuides(await saved(app, 'reopened.psd'))?.guides ?? []).toEqual([]);
  });
});

test.describe('EXIF in a PSD', () => {
  test('a photo saved as PSD carries its EXIF, with no box to tick, and a JPEG exported from it then can have it; the PSD shows it in Metadata and keeps it through Ctrl+S', async ({ app }) => {
    // (the camera held on its side: the JPEG is turned upright as it opens)
    const src = withSegment(unb64(await quartersFile(app, 64, 48, 'image/jpeg')), exifSegment({ orientation: 6, make: 'Synthetic Cam', thumbnail: new Uint8Array(300).fill(0xab) }));
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    expect(await open(app, src, 'photo.jpg')).toMatchObject({ width: 48, height: 64, hasExif: true });
    await app.keyboard.press('Control+Shift+s');
    const save = dialog(app, 'Save As');
    // a JPEG under another name has the box, unticked as it is at first; a PSD has none: it says the metadata stays
    await save.locator('.seg-btn', { hasText: 'JPEG' }).click();
    await save.locator('input.text-input').fill('work');
    await expect(save.locator('label', { hasText: 'Keep metadata' }).locator('input[type=checkbox]')).not.toBeChecked();
    await save.locator('.seg-btn', { hasText: 'PSD' }).click();
    await expect(save.locator('input[type=checkbox]')).toHaveCount(0);
    await expect(save).toContainText('The file keeps its metadata');
    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'work.psd');
    const psd = await saved(app, 'work.psd');
    expect(exifOf(psd)).toMatchObject({ make: 'Synthetic Cam', date: '2020:01:02 03:04:05', orientation: 1, nextIfd: 0 });
    // the picture still has it: Export As offers it for a JPEG, and the JPEG gets it once the box is ticked
    expect(await doc(app)).toMatchObject({ fileName: 'work.psd', hasExif: true, dirty: false });
    await app.evaluate(() => window.__photopane.run('export'));
    const exp = dialog(app, 'Export As');
    await exp.locator('.seg-btn', { hasText: 'JPEG' }).click();
    await exp.locator('input.text-input').fill('out');
    const box = exp.locator('label', { hasText: 'Keep metadata' }).locator('input[type=checkbox]');
    await expect(box).not.toBeChecked();
    await exp.locator('label', { hasText: 'Keep metadata' }).click();
    await expect(box).toBeChecked();
    await exp.locator('.btn.primary').click();
    await waitForWrites(app, 'out.jpg');
    expect(readExifSegment(findExif(await saved(app, 'out.jpg'))!)).toMatchObject({ make: 'Synthetic Cam', orientation: 1 });
    await app.evaluate(() => window.__photopane.closeAll());

    // the PSD opens upright as it was saved (its EXIF does not turn it again), with the shooting data shown
    expect(await open(app, psd, 'work.psd')).toMatchObject({ width: 48, height: 64, hasExif: true, psdLosses: [] });
    expectColor(await pixel(app, 40, 8), QUARTERS.red, 14);
    expectColor(await pixel(app, 8, 8), QUARTERS.blue, 14);
    await app.evaluate(() => window.__photopane.run('metadata'));
    const meta = dialog(app, 'Metadata');
    await expect(meta.locator('.meta-row', { hasText: 'Camera' })).toContainText('Synthetic Cam');
    await expect(meta.locator('.meta-row', { hasText: 'Taken' })).toContainText('2020');
    await meta.locator('.dlg-x').click();

    // Ctrl+S over the PSD keeps it
    await change(app);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'work.psd');   // (the file opened anew: its first write)
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(psdResource(await saved(app, 'work.psd'), EXIF)).toEqual(psdResource(psd, EXIF));
    // and a JPEG exported from the PSD with its metadata has it
    const jpeg = unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('jpeg', { keepExif: true }))));
    expect(readExifSegment(findExif(jpeg)!)).toMatchObject({ make: 'Synthetic Cam', date: '2020:01:02 03:04:05', orientation: 1 });
    expect(findExif(unb64(await app.evaluate(async () => window.__photopane.base64(await window.__photopane.exportBytes('jpeg'))))), 'not without being asked').toBeNull();
  });

  test('Save As: a PSD is written with the picture\'s EXIF over its own file and under a new name alike, no box either way', async ({ app }) => {
    const file = psdFile({ exif: exifSegment({ orientation: 1, thumbnail: null }).slice(10) });
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    expect(await open(app, file, 'shot.psd')).toMatchObject({ hasExif: true, psdLosses: [] });
    await app.keyboard.press('Control+Shift+s');
    const own = dialog(app, 'Save As');
    await expect(own.locator('.seg-btn.on')).toHaveText('PSD');
    await expect(own.locator('input.text-input')).toHaveValue('shot');
    await expect(own.locator('input[type=checkbox]')).toHaveCount(0);
    await expect(own).toContainText('The file keeps its metadata');
    await own.locator('input.text-input').fill('copy');
    await expect(own.locator('input[type=checkbox]')).toHaveCount(0);
    await expect(own).toContainText('The file keeps its metadata');
    await own.locator('.btn.primary').click();
    await waitForWrites(app, 'copy.psd');
    expect(psdResource(await saved(app, 'copy.psd'), EXIF)).toEqual(psdResource(file, EXIF));
    expect(await doc(app)).toMatchObject({ fileName: 'copy.psd', hasExif: true });
    expect((await app.evaluate(() => window.__photopane.file('shot.psd')!.writes))).toBe(0);
    await app.evaluate(() => window.__photopane.closeAll());

    await open(app, file, 'shot.psd');
    await app.keyboard.press('Control+Shift+s');
    await dialog(app, 'Save As').locator('.btn.primary').click();
    await waitForWrites(app, 'shot.psd');
    expect(psdResource(await saved(app, 'shot.psd'), EXIF)).toEqual(psdResource(file, EXIF));
  });

  test('a PSD whose EXIF is too long to be kept with the picture gets a copy offered by Ctrl+S, naming it', async ({ app }) => {
    const tiff = new Uint8Array(65528);
    tiff.set(exifSegment({ orientation: 1, thumbnail: null }).slice(10));
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    expect(await open(app, psdFile({ exif: tiff }), 'long.psd')).toMatchObject({ hasExif: false, psdLosses: ['exif'] });
    await change(app);
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('shooting data (EXIF)');
    await expect(save.locator('input.text-input')).toHaveValue('long (copy)');
    expect(await app.evaluate(() => window.__photopane.file('long.psd')!.writes)).toBe(0);
  });

  test('a PSD whose EXIF directories are crafted to be read over and over opens at once, without it, and Ctrl+S offers a copy', async ({ app }) => {
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    const t0 = Date.now();
    expect(await open(app, psdFile({ exif: overlappingIfdsTiff(5456) }), 'crafted.psd')).toMatchObject({ hasExif: false, psdLosses: ['exif'] });
    expect(Date.now() - t0).toBeLessThan(1500);
    await change(app);
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('shooting data (EXIF)');
    expect(await app.evaluate(() => window.__photopane.file('crafted.psd')!.writes)).toBe(0);
  });
});

test.describe('a glow drawn with a gradient in a PSD', () => {
  for (const inner of [false, true]) {
    test(`is no loss: Ctrl+S writes the file in place with the gradient as it came (${inner ? 'inner' : 'outer'} glow)`, async ({ app }) => {
      const d = await open(app, psdFile({ glow: 'gradient', inner }), 'glow.psd');
      expect(d.psdLosses).toEqual([]);
      const fx = (await app.evaluate(() => window.__photopane.layer())).effects;
      expect(inner ? fx.innerGlow : fx.outerGlow).toMatchObject({ enabled: true, color: { r: 255, g: 230, b: 40 } });
      await change(app);
      await app.keyboard.press('Control+s');
      await waitForWrites(app, 'glow.psd');
      await expect(app.locator('.dlg')).toHaveCount(0);
      const glow = psdGlow(await saved(app, 'glow.psd'), inner)!;
      expect(glow.gradient).toEqual(GLOW_GRADIENT);
      expect(glow.interpolationMethod).toBe('classic');
      expect(glow.color).toBeUndefined();
    });
  }

  test('with a contour, jitter, noise or anti-aliasing it is not written with, it is a loss: Ctrl+S offers a copy, naming it', async ({ app }) => {
    await app.evaluate(() => window.__photopane.savePicker('memory'));
    const glowSettings = { contour: { name: 'Cone', curve: [{ x: 0, y: 0 }, { x: 128, y: 255 }, { x: 255, y: 0 }] }, jitter: 0.5 };
    expect(await open(app, psdFile({ glow: 'gradient', glowSettings }), 'cone.psd')).toMatchObject({ psdLosses: ['fx'] });
    await change(app);
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('some layer effects');
    await expect(save.locator('input.text-input')).toHaveValue('cone (copy)');
    expect(await app.evaluate(() => window.__photopane.file('cone.psd')!.writes)).toBe(0);
  });

  test('Layer Style says so; another setting leaves the gradient, a colour picked makes the glow that colour, Undo brings the gradient back, a duplicate has it too', async ({ app }) => {
    await open(app, psdFile({ glow: 'gradient' }), 'glow.psd');
    await app.evaluate(() => window.__photopane.run('layerStyle'));
    const style = dialog(app, 'Layer Style — Blue');
    await style.locator('.ls-item', { hasText: 'Outer Glow' }).click();
    const note = style.locator('.ls-note');
    await expect(note).toContainText('drawn with a gradient');
    // the glow's size typed: the gradient stays
    const size = style.locator('.slider-row', { hasText: 'Size' }).locator('.slider-val');
    await size.fill('12');
    await size.press('Tab');
    await expect(note).toBeVisible();
    await style.locator('.btn.primary').click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'glow.psd');
    expect(psdGlow(await saved(app, 'glow.psd'))).toMatchObject({ gradient: GLOW_GRADIENT, size: { value: 12 } });

    // a colour picked for the glow: the note goes, and the file gets a glow of that colour
    await app.evaluate(() => window.__photopane.run('layerStyle'));
    await style.locator('.ls-item', { hasText: 'Outer Glow' }).click();
    await expect(note).toBeVisible();
    await style.locator('.ls-pane .opt-swatch').click();
    const picker = dialog(app, 'Color');
    const hex = picker.locator('.cp-field', { hasText: '#' }).locator('input');
    await hex.fill('#10c85a');
    await hex.press('Tab');
    await picker.locator('.btn.primary').click();
    await expect(note).toHaveCount(0);
    await style.locator('.btn.primary').click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'glow.psd', 2);
    await expect(app.locator('.dlg')).toHaveCount(0);
    const solid = psdGlow(await saved(app, 'glow.psd'))!;
    expect(solid.color).toEqual({ r: 16, g: 200, b: 90 });
    expect(solid.gradient).toBeUndefined();

    // the pick undone: the gradient is the glow's again, in the picture and in the file
    await app.keyboard.press('Control+z');
    await expect.poll(async () => (await app.evaluate(() => window.__photopane.layer())).effects.outerGlow.color).toEqual({ r: 255, g: 230, b: 40 });
    await app.evaluate(() => window.__photopane.run('duplicate'));
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'glow.psd', 3);
    const layers = readPsd(await saved(app, 'glow.psd'), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true }).children!;
    expect(layers.map(l => l.effects?.outerGlow?.gradient)).toEqual([undefined, GLOW_GRADIENT, GLOW_GRADIENT]);
    expect(layers.map(l => l.effects?.outerGlow?.color)).toEqual([undefined, undefined, undefined]);
  });

  test('a colour picker closed with Cancel, or Layer Style cancelled after a pick, leaves the gradient', async ({ app }) => {
    await open(app, psdFile({ glow: 'gradient', inner: true }), 'inner.psd');
    await app.evaluate(() => window.__photopane.run('layerStyle'));
    const style = dialog(app, 'Layer Style — Blue');
    await style.locator('.ls-item', { hasText: 'Inner Glow' }).click();
    await style.locator('.ls-pane .opt-swatch').click();
    const picker = dialog(app, 'Color');
    await picker.locator('.btn', { hasText: 'Cancel' }).click();
    await expect(style.locator('.ls-note')).toBeVisible();
    await style.locator('.ls-pane .opt-swatch').click();
    await dialog(app, 'Color').locator('.btn.primary').click();
    await expect(style.locator('.ls-note')).toHaveCount(0);
    await style.locator('.btn', { hasText: 'Cancel' }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await change(app);
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'inner.psd');
    expect(psdGlow(await saved(app, 'inner.psd'), true)!.gradient).toEqual(GLOW_GRADIENT);
  });
});
