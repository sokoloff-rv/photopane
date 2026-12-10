import { test, expect, expectColor, pixel, dialog, b64 } from './helpers';
import { smartFilterPsdFile, textPsdFile, rawPsd, versionInfo, alphaNames, type RawLayer, type RawPsd } from '../helpers/psd';

/**
 * PSD files PhotoPane cannot read in full: what opens, what it says, and the plain reason when nothing opens
 * (synthetic files, see tests/helpers/psd.ts; the reader itself in tests/unit/psdread.test.ts).
 */
const layer = (name: string, rgb: [number, number, number], o: Partial<RawLayer> = {}): RawLayer =>
  ({ name, left: 1, top: 1, width: 4, height: 2, channels: [[-1, 255], [0, rgb[0]], [1, rgb[1]], [2, rgb[2]]], ...o });
/** An 8 × 6 RGB file whose merged image is (10, 20, 30). */
const rgb = (o: Partial<RawPsd> = {}) => rawPsd({ width: 8, height: 6, mode: 3, composite: [10, 20, 30], ...o });
const toasts = (page: import('@playwright/test').Page) => page.evaluate(() => window.__photopane.toasts());
const docs = (page: import('@playwright/test').Page) => page.evaluate(() => window.__photopane.documents().length);

test.describe('opening a PSD the reader cannot take in full', () => {
  test('a smart filter whose settings lack parts opens with its layers, and Ctrl+S offers a copy naming what is lost', async ({ app }) => {
    const d = await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'cover.psd'); }, b64(smartFilterPsdFile({ bare: true })));
    expect(d).toMatchObject({ fileName: 'cover.psd', width: 40, height: 30, layerCount: 2, psdLosses: ['smart'] });
    expect((await app.evaluate(() => window.__photopane.layers())).map(l => l.name)).toEqual(['Background', 'Smart']);
    expect((await toasts(app)).filter(t => t.error)).toEqual([]);
    expectColor(await pixel(app, 10, 10), [220, 30, 30, 255], 0);
    expectColor(await pixel(app, 30, 25), [200, 200, 200, 255], 0);

    await app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#ffffff'));
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.warn-text')).toContainText('This PSD has things PhotoPane can\'t save: smart objects.');
    await expect(save.locator('input.text-input')).toHaveValue('cover (copy)');
  });

  test('layers that cannot be read: the merged image opens as one layer, and it is said', async ({ app }) => {
    const bytes = rgb({ layers: [layer('A', [200, 30, 30]), layer('B', [30, 200, 30], { signature: 'XXXX' })] });
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'broken.psd'), b64(bytes));
    expect(d).toMatchObject({ fileName: 'broken.psd', width: 8, height: 6, layerCount: 1, psdLosses: ['flat'] });
    expectColor(await pixel(app, 2, 2), [10, 20, 30, 255], 0);
    await expect.poll(() => toasts(app)).toContainEqual({ text: 'The layers of "broken.psd" couldn\'t be read, so its merged image was opened as one layer', error: false });
  });

  test('the merged image opened in place of layers keeps its half-transparent edges\' colour', async ({ app }) => {
    // (a black shape's half-transparent edge: the file keeps it mixed with white, as grey, and says so)
    const bytes = rgb({ composite: [128, 128, 128, 128], mergedAlpha: true, layers: [layer('A', [0, 0, 0]), layer('B', [0, 0, 0], { signature: 'XXXX' })] });
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'edge.psd'), b64(bytes));
    expect(d).toMatchObject({ layerCount: 1, psdLosses: ['flat'] });
    expectColor(await pixel(app, 2, 2), [2, 2, 2, 128], 3);
  });

  test('the merged image of a file of 16 bits opened in place of its layers keeps the transparency its name says', async ({ app }) => {
    // (the layers in the block Lr16, their pixels unreadable; the merged image's extra channel named "Transparency",
    // as Photoshop names it, and nothing else saying so)
    const bytes = rawPsd({
      width: 8, height: 6, mode: 3, bits: 16, composite: [10 * 257, 20 * 257, 30 * 257, 30000], resources: [alphaNames('Transparency')],
      layersIn: 'Lr16', layers: [{ name: 'A', left: 1, top: 1, width: 4, height: 2, channels: [[-1, 30000], [0, 2570], [1, 5140], [2, 7710]], damaged: true }],
    });
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'deep.psd'), b64(bytes));
    expect(d).toMatchObject({ layerCount: 1, psdLosses: ['flat', 'bits16'] });
    expectColor(await pixel(app, 2, 2), [10, 20, 30, 117], 2);
  });

  test('no layer\'s pixels can be read: the merged image opens as one layer, and it is said', async ({ app }) => {
    const bytes = rgb({ layers: [layer('A', [200, 30, 30], { damaged: true }), layer('B', [30, 200, 30], { damaged: true })] });
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'blank.psd'), b64(bytes));
    expect(d).toMatchObject({ fileName: 'blank.psd', width: 8, height: 6, layerCount: 1, psdLosses: ['flat'] });
    expectColor(await pixel(app, 2, 2), [10, 20, 30, 255], 0);
    await expect.poll(() => toasts(app)).toContainEqual({ text: 'The layers of "blank.psd" couldn\'t be read, so its merged image was opened as one layer', error: false });
  });

  test('a PSD whose merged image is compressed with ZIP opens (a valid file without layers, as psd-tools writes it)', async ({ app }) => {
    for (const [compression, bits] of [[2, 8], [3, 16]] as const) {
      const v = (c: number) => (bits === 16 ? c * 257 : c);
      const bytes = rawPsd({ width: 8, height: 6, mode: 3, bits, composite: [v(10), v(20), v(30)], compression });
      const d = await app.evaluate(b => window.__photopane.openFile(b, 'zip.psd'), b64(bytes));
      expect(d, `ZIP ${compression}, ${bits} bits`).toMatchObject({ fileName: 'zip.psd', width: 8, height: 6, layerCount: 1, psdLosses: bits === 16 ? ['bits16'] : [] });
      expectColor(await pixel(app, 5, 3), [10, 20, 30, 255], 0, `ZIP ${compression}, ${bits} bits`);
    }
    expect((await toasts(app)).filter(t => t.error)).toEqual([]);
    expect(await docs(app)).toBe(2);
  });

  test('text whose styling cannot be read opens as its pixels, not as text', async ({ app }) => {
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'words.psd'), b64(textPsdFile({ blankStyle: true })));
    expect(d).toMatchObject({ layerCount: 2, psdLosses: ['textData'] });
    expect((await app.evaluate(() => window.__photopane.layers())).map(l => [l.name, l.kind])).toEqual([['Plain', 'raster'], ['Words', 'raster']]);
    expectColor(await pixel(app, 10, 4), [30, 30, 200, 255], 0);
    // (the file whole: its text is text)
    await app.evaluate(b => window.__photopane.openFile(b, 'words.psd'), b64(textPsdFile()));
    expect((await app.evaluate(() => window.__photopane.layers())).map(l => l.kind)).toEqual(['raster', 'text']);
  });

  test('a layer whose pixels cannot be read opens empty, and is named; so is one whose mask cannot be', async ({ app }) => {
    const bytes = rgb({ layers: [layer('A', [200, 30, 30]), layer('Bad', [30, 200, 30], { damaged: true })] });
    const d = await app.evaluate(b => window.__photopane.openFile(b, 'pixels.psd'), b64(bytes));
    expect(d).toMatchObject({ layerCount: 2, psdLosses: ['pixels'] });
    expectColor(await pixel(app, 2, 2), [200, 30, 30, 255], 0);
    await expect.poll(() => toasts(app)).toContainEqual({ text: 'The pixels or masks of some layers in "pixels.psd" couldn\'t be read: "Bad"', error: false });

    const mask = { left: 0, top: 0, width: 6, height: 4, value: 0, damaged: true };
    const m = await app.evaluate(b => window.__photopane.openFile(b, 'mask.psd'), b64(rgb({ layers: [layer('Masked', [200, 30, 30], { mask })] })));
    expect(m).toMatchObject({ layerCount: 1, psdLosses: ['pixels'] });
    await expect.poll(() => toasts(app)).toContainEqual({ text: 'The pixels or masks of some layers in "mask.psd" couldn\'t be read: "Masked"', error: false });
  });
});

test.describe('a PSD that cannot be opened says why', () => {
  const cases: [string, () => Uint8Array, string][] = [
    ['a colour mode PhotoPane does not read', () => rawPsd({ width: 8, height: 6, mode: 9, composite: [50, 128, 128] }),
      'Could not open "x.psd": PhotoPane can\'t open files in Lab mode yet. Convert the image to RGB and save the file again'],
    ['not a PSD', () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new Array(40).fill(0)]),
      'Could not open "x.psd": it isn\'t a PSD file, or the file is damaged'],
    ['layers that cannot be read, and no merged image kept', () => rgb({ composite: [255, 255, 255], resources: [versionInfo(false)], layers: [layer('A', [1, 2, 3], { signature: 'XXXX' })] }),
      'Could not open "x.psd": its layers couldn\'t be read, and the file has no merged image (it was saved without maximum compatibility)'],
    ['a picture larger than a canvas holds', () => {
      const b = rgb();
      const dv = new DataView(b.buffer);
      dv.setUint32(14, 30000); dv.setUint32(18, 30000);
      return b;
    }, 'Could not open "x.psd". The image would be too large: 30,000 × 30,000 px (900 MP). The maximum is 30,000 px per side'],
    // (a large document's side may be longer than a canvas's, its area small)
    ['a picture wider than a canvas holds', () => rgb({ version: 2, width: 40000, height: 2 }),
      'Could not open "x.psd". The image would be too large: 40,000 × 2 px (0.1 MP). The maximum is 30,000 px per side'],
  ];
  for (const [what, bytes, message] of cases) {
    test(what, async ({ app }) => {
      await app.evaluate(b => window.__photopane.openFile(b, 'x.psd'), b64(bytes())).catch(() => null);
      await expect.poll(async () => (await toasts(app)).filter(t => t.error).map(t => t.text).join(' | ')).toContain(message);
      expect(await docs(app)).toBe(0);
    });
  }
});
