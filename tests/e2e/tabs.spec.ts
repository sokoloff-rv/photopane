import { test, expect, dialog, drag, clickAt, quartersFile, memoryFile, waitForWrites, decode, expectColor, pixel, b64 } from './helpers';
import { bmpFile, psdFile } from '../helpers/psd';
import type { Page } from '@playwright/test';

const tab = (page: Page, name: string) =>
  page.locator('.tab', { has: page.locator('.tab-name', { hasText: new RegExp(`^${name}( •)?$`) }) });
const active = (page: Page) => page.locator('.tab.on .tab-name');

test('switching and reordering tabs keeps each document and its pixels', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 80, height: 60, name: 'First', background: '#ff0000' });
    await pp.newDocument({ width: 80, height: 60, name: 'Second', background: '#00ff00' });
    await pp.newDocument({ width: 80, height: 60, name: 'Third', background: '#0000ff' });
  });
  await expect(active(app)).toHaveText('Third');
  await tab(app, 'First').locator('.tab-name').click();
  await expect(active(app)).toHaveText('First');
  expectColor(await pixel(app, 10, 10), [255, 0, 0, 255]);
  const first = (await tab(app, 'First').locator('.tab-name').boundingBox())!;
  const third = (await tab(app, 'Third').boundingBox())!;
  const y = first.y + first.height / 2;
  await app.mouse.move(first.x + first.width / 2, y);
  await app.mouse.down();
  await app.mouse.move(third.x + third.width - 4, y, { steps: 12 });
  await app.mouse.up();
  await expect(app.locator('.tabs-list .tab-name')).toHaveText(['Second', 'Third', 'First']);
  await expect(active(app)).toHaveText('First');
  expectColor(await pixel(app, 10, 10), [255, 0, 0, 255]);
  await tab(app, 'Second').locator('.tab-name').click();
  await expect(active(app)).toHaveText('Second');
  expectColor(await pixel(app, 10, 10), [0, 255, 0, 255]);
});

test('a tab gone back to right after another picture opened keeps its zoom; the new one is fitted to the window when it is shown', async ({ app }) => {
  const [first, second] = await app.evaluate(async () => {
    const pp = window.__photopane, a = pp.app;
    await pp.newDocument({ width: 400, height: 300, name: 'First' });
    a.viewport.setDeviceZoom(1.5);
    await pp.settle();
    const first = a.doc!;
    // (the second picture and the first one's tab within one frame, as on a slow computer)
    const opened = pp.newDocument({ width: 6000, height: 4000, name: 'Second' });
    const second = a.doc!;
    a.setDoc(first);
    await opened;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return [first.id, second.id];
  });
  await expect(active(app)).toHaveText('First');
  const view = () => app.evaluate(() => { const v = window.__photopane.app.viewport; return { zoom: v.deviceZoom(), autoFit: v.doc!.autoFit, wide: v.doc!.width * v.doc!.zoom / v.w }; });
  expect(await view()).toMatchObject({ zoom: 1.5, autoFit: false });

  // (shown in a window made smaller meanwhile: fitted to it as it is now)
  await app.setViewportSize({ width: 1000, height: 640 });
  await app.evaluate(id => window.__photopane.activate(id), second);
  await expect.poll(async () => (await view()).wide).toBeLessThan(1);
  const shown = await view();
  expect(shown.autoFit).toBe(true);
  expect(shown.zoom).toBeLessThan(0.5);
  await app.evaluate(id => window.__photopane.activate(id), first);
  expect(await view()).toMatchObject({ zoom: 1.5, autoFit: false });
});

test.describe('closing a document with unsaved changes', () => {
  const change = [192, 42, 220, 255];
  const question = (page: Page) => dialog(page, 'PhotoPane').filter({ hasText: 'Save changes to the document "Draft" before closing?' });

  test.beforeEach(async ({ app }) => {
    await app.evaluate(async b => {
      const pp = window.__photopane;
      pp.savePicker('memory');
      await pp.newDocument({ width: 80, height: 60, name: 'Other' });
      await pp.openFile(b, 'Draft.png');
      await pp.fillRect(undefined, { x: 8, y: 8, w: 12, h: 12 }, '#c02adc');
    }, await quartersFile(app, 64, 48));
    // Closing an inactive, changed tab names and shows that document in the question.
    await tab(app, 'Other').locator('.tab-name').click();
    await expect(active(app)).toHaveText('Other');
    await tab(app, 'Draft').getByRole('button', { name: 'Close' }).click();
    await expect(question(app)).toBeVisible();
    await expect(active(app)).toHaveText('Draft •');
  });

  test('Cancel leaves the tab and the edit intact', async ({ app }) => {
    await question(app).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(question(app)).toHaveCount(0);
    await expect(active(app)).toHaveText('Draft •');
    expectColor(await pixel(app, 12, 12), change);
    expect((await memoryFile(app, 'Draft.png'))?.writes).toBe(0);
  });

  test("Don't Save closes the tab and preserves the original file", async ({ app }) => {
    const original = await memoryFile(app, 'Draft.png');
    await question(app).getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(tab(app, 'Draft')).toHaveCount(0);
    await expect(active(app)).toHaveText('Other');
    expect(await memoryFile(app, 'Draft.png')).toEqual(original);
  });

  test('Enter chooses Save and the tab closes after the edited file is written', async ({ app }) => {
    await app.keyboard.press('Enter');
    const save = dialog(app, 'Save As');
    await expect(save).toBeVisible();
    await expect(tab(app, 'Draft')).toBeVisible();
    await save.getByRole('button', { name: 'PNG', exact: true }).click();
    await save.locator('input.text-input').fill('Saved draft');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(tab(app, 'Draft')).toHaveCount(0);
    await expect(active(app)).toHaveText('Other');
    const written = (await memoryFile(app, 'Saved draft.png'))!;
    expect(written.writes).toBe(1);
    const saved = await decode(app, written.bytes, [[12, 12]]);
    expect([saved.width, saved.height]).toEqual([64, 48]);
    expectColor(saved.colors[0], change);
    expect((await memoryFile(app, 'Draft.png'))?.writes).toBe(0);
  });
});

test.describe('the tab says the extension of the document\'s file', () => {
  /** What the tab shown says after the name (drawn by the style): null for nothing. */
  const ext = (page: Page) => page.locator('.tab.on').evaluate(e => {
    const x = e.querySelector('.tab-ext');
    return x && JSON.parse(getComputedStyle(x, '::after').content) as string;
  });
  const title = (page: Page) => page.locator('.tab.on').evaluate(e => (e as HTMLElement).dataset.tip ?? (e as HTMLElement).title);

  test('as the name has it; none for a new picture, a copy, a file without access to it, and a format that is not written', async ({ app }) => {
    const png = await quartersFile(app, 64, 48), jpg = await quartersFile(app, 64, 48, 'image/jpeg');
    await app.evaluate(() => window.__photopane.newDocument({ width: 30, height: 20, name: 'Fresh.v2' }));
    expect([await ext(app), await title(app)]).toEqual([null, 'Fresh.v2 — 30×20']);
    await app.evaluate(b => window.__photopane.openFile(b, 'IMG_1.JPG'), jpg);
    expect([await ext(app), await title(app)]).toEqual(['.JPG', 'IMG_1.JPG — 64×48']);
    await app.evaluate(b => window.__photopane.openFile(b, 'plain.psd'), b64(psdFile()));
    expect(await ext(app)).toBe('.psd');
    // the format is chosen in the save window for these: it is not known yet
    await app.evaluate(b => window.__photopane.openFile(b, 'old.bmp'), b64(bmpFile()));
    expect([await ext(app), await title(app)]).toEqual([null, 'old.bmp — 2×2']);
    await app.evaluate(b => window.__photopane.openFile(b, 'lent.png', { file: false }), png);
    expect([await ext(app), await title(app)]).toEqual([null, 'lent — 64×48']);
    await app.evaluate(async b => { await window.__photopane.openFile(b, 'own.png'); }, png);
    expect(await ext(app)).toBe('.png');
    await app.evaluate(() => { const a = window.__photopane.app; a.duplicateDoc(a.doc!); });
    await expect(active(app)).toHaveText('own (copy) •');
    expect(await ext(app)).toBeNull();
  });

  test('Save As changes it at once: a picture in another format, then a PSD, which it stays after a picture is saved; a download has none', async ({ app }) => {
    await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'photo.png'); }, await quartersFile(app, 64, 48));
    const saveAs = async (format: string, name?: string) => {
      await app.keyboard.press('Control+Shift+s');
      const save = dialog(app, 'Save As');
      if (name) await save.locator('input.text-input').fill(name);
      await save.getByRole('button', { name: format, exact: true }).click();
      await save.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    };
    const edit = () => app.evaluate(() => window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#000000'));
    expect(await ext(app)).toBe('.png');
    await saveAs('JPEG');
    expect(await ext(app)).toBe('.jpg');
    // (what it says is where Ctrl+S writes)
    await edit();
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.jpg', 2);
    await saveAs('PSD');
    expect(await ext(app)).toBe('.psd');
    await saveAs('WebP');
    expect([await ext(app), await title(app)]).toEqual(['.psd', 'photo.psd — 64×48']);
    await edit();
    await app.keyboard.press('Control+s');
    await waitForWrites(app, 'photo.psd', 2);
    expect((await memoryFile(app, 'photo.webp'))?.writes).toBe(1);

    await app.evaluate(async b => { const pp = window.__photopane; await pp.closeAll(); pp.savePicker('none'); await pp.openFile(b, 'photo.png'); }, await quartersFile(app, 64, 48));
    await saveAs('WebP', 'cover');
    // (the tab and its tooltip name the same picture, not the file downloaded)
    await expect(active(app)).toHaveText('photo');
    expect([await ext(app), await title(app)]).toEqual([null, 'photo — 64×48']);
  });

  test('a PSD with what is not kept has it too: Ctrl+S opens the save window, with a PSD offered', async ({ app }) => {
    await app.evaluate(b => { window.__photopane.savePicker('memory'); return window.__photopane.openFile(b, 'art.psd'); }, b64(psdFile({ adjustment: true })));
    expect([await ext(app), await title(app)]).toEqual(['.psd', 'art.psd — 40×30']);
    await app.keyboard.press('Control+s');
    const save = dialog(app, 'Save As');
    await expect(save.locator('.seg-btn.on')).toHaveText('PSD');
    await save.locator('.btn.primary').click();
    await waitForWrites(app, 'art (copy).psd');
    await expect(active(app)).toHaveText('art (copy)');
    expect(await ext(app)).toBe('.psd');
    expect((await memoryFile(app, 'art.psd'))?.writes).toBe(0);
  });

  test('it and the mark of unsaved changes stay in view beside a long name cut short, at every text size', async ({ app }) => {
    const long = 'A very long name of a picture taken on a summer evening by the lake';
    await app.evaluate(async ([b, name]) => {
      await window.__photopane.openFile(b, name + '.webp');
      await window.__photopane.fillRect(undefined, { x: 0, y: 0, w: 3, h: 3 }, '#000000');
    }, [await quartersFile(app, 64, 48, 'image/webp'), long]);
    await expect(active(app)).toHaveText(long + ' •');
    for (const size of ['normal', 'large', 'xlarge']) {
      const m = await app.evaluate(size => {
        const html = document.documentElement;
        if (size === 'normal') delete html.dataset.textSize; else html.dataset.textSize = size;
        const tab = document.querySelector('.tab.on') as HTMLElement, box = (s: string) => { const r = tab.querySelector(s)!.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
        const base = tab.querySelector('.tab-base') as HTMLElement, r = tab.getBoundingClientRect();
        // (the extension's own width, set apart from the tab)
        const free = document.createElement('span');
        free.textContent = '.webp';
        free.style.cssText = 'position: absolute; white-space: pre';
        document.body.append(free);
        const own = free.getBoundingClientRect().width;
        free.remove();
        return { cut: base.scrollWidth - base.clientWidth, base: box('.tab-base'), ext: box('.tab-ext'), dot: box('.tab-dirty'), zoom: box('.tab-zoom'), x: box('.tab-x'), right: r.right, own };
      }, size);
      expect(m.cut, `${size}: the name is cut`).toBeGreaterThan(20);
      expect(Math.abs(m.ext.width - m.own), `${size}: the extension whole`).toBeLessThan(1);
      expect(Math.abs(m.ext.left - m.base.right), `${size}: right after the name`).toBeLessThan(1);
      expect(m.dot.width, `${size}: the mark shown`).toBeGreaterThan(4);
      expect(m.dot.left, size).toBeGreaterThanOrEqual(m.ext.right - 0.5);
      expect(m.zoom.left, size).toBeGreaterThanOrEqual(m.dot.right);
      expect(m.x.right, `${size}: all inside the tab`).toBeLessThanOrEqual(m.right);
    }
  });
});

for (const [what, use] of [
  ['painted', app => app.evaluate(() => window.__photopane.stroke([[200, 200], [900, 700]]))],
  ...([
    ['transformed', '', 'mouse', 'Enter'],
    ['transformed with the keys alone', '', 'keys', 'Enter'],
    ['left untransformed', '', '', 'Enter'],
    ['with a text transformed', 'Text', 'keys', 'Enter'],
    ['with a text left untransformed', 'Text', '', 'Escape'],
  ] as const).map(([what, text, move, key]) => [what, async app => {
      if (text) {
        await app.evaluate(() => { const a = window.__photopane.app; a.setTool('text'); (a.tool.o as { size: number }).size = 400; });
        await clickAt(app, 600, 900);
        await expect(app.locator('.text-input-proxy')).toBeFocused();
        await app.keyboard.type(text);
        await app.keyboard.press('ControlOrMeta+Enter');
        await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
      }
      const at = () => app.evaluate(() => { const l = window.__photopane.layer(); return [l.x, l.y, l.width, l.height]; });
      const was = await at();
      await app.evaluate(async () => { window.__photopane.run('freeTransform'); await window.__photopane.settle(); });
      const x = was[0] + was[2] / 2, y = was[1] + was[3] / 2;
      if (move === 'mouse') await drag(app, [x, y], [x + 150, y + 200]);
      if (move === 'keys') await app.keyboard.press('Shift+ArrowRight');
      await app.keyboard.press(key);
      await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
      if (move) expect(await at()).not.toEqual(was);
      else expect(await at()).toEqual(was);
    }] as [string, (app: Page) => Promise<unknown>]),
  ['dragged with Move, given up with Esc,', async app => {
    await app.evaluate(async () => { await window.__photopane.setTool('move'); await window.__photopane.settle(); });
    const b = (await app.locator('.viewport').first().boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2;
    await app.mouse.move(x, y);
    await app.mouse.down();
    await app.mouse.move(x + 60, y + 40, { steps: 4 });
    await app.keyboard.press('Escape');
    await app.mouse.up();
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().busy)).toBe(false);
  }],
  // (a number typed in a window: the field was the last thing reached with the keyboard)
  ['blurred', async app => {
    await app.evaluate(() => { window.__photopane.app.run('gaussian'); });
    const d = dialog(app);
    await d.locator('input.slider-val').first().fill('4');
    await app.keyboard.press('Enter');
    await app.keyboard.press('Enter');
    // (the blur of a large picture takes seconds without a video card)
    await expect(d).toHaveCount(0, { timeout: 30_000 });
  }],
  ['given a gradient', async app => {
    await app.evaluate(() => { window.__photopane.app.setTool('gradient'); });
    await drag(app, [300, 300], [1500, 1200]);
  }],
  // (a field of the Layers panel, drawn anew since)
  ['made half transparent', async app => {
    const field = app.locator('.layers-panel input.num-input, .panel:has(.layers-list) input.num-input').first();
    await field.click();
    await field.fill('50');
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.layer().opacity)).toBe(0.5);
  }],
] as [string, (app: Page) => Promise<unknown>][]) test(`a picture ${what} and closed takes up no memory any more, though no other is opened after it`, async ({ app, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium collects garbage when asked to');
  const cdp = await app.context().newCDPSession(app);
  // (larger than the window: shown reduced, from a copy made for the screen; the Navigator has a copy of its own)
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 2400, height: 1800, name: 'Large', background: '#ffffff' });
    await pp.addLayer({ name: 'A', fill: '#ff0000' });
  });
  await use(app);
  await app.waitForTimeout(500);
  await app.evaluate(async () => {
    const pp = window.__photopane, d = pp.app.doc!, w = window as unknown as { __gone: WeakRef<object>[] };
    w.__gone = [d, ...d.layers].map(x => new WeakRef(x));
    await pp.closeAll();
  });
  await expect(app.locator('.tab')).toHaveCount(0);
  await expect.poll(async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    return app.evaluate(() => (window as unknown as { __gone: WeakRef<object>[] }).__gone.filter(x => x.deref()).length);
  }, 'the document and its layers still held').toBe(0);
});
