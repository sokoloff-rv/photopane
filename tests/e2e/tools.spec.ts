import { test, expect, clickAt, drag, dialog, paste, quartersFile, QUARTERS, expectColor, pixel } from './helpers';

test.describe('polygonal lasso', () => {
  test('pressing and releasing the middle button keeps the points placed, and pastes nothing', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 300, 200));
    // (something in PhotoPane's clipboard, which the stray paste used to put in as a new layer)
    await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.select({ rect: [10, 10, 30, 30] });
      await pp.run('copy');
      await pp.select(null);
      await pp.setTool('lasso', { type: 'poly', mode: 'new', feather: 0 });
      // On Linux, letting go of the middle button pastes: the system sends a paste event right after the release
      window.addEventListener('mouseup', e => {
        if (e.button === 1) document.body.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
      });
    });
    await clickAt(app, 60, 40);
    await clickAt(app, 220, 50);
    await clickAt(app, 200, 150);
    expect(await app.evaluate(() => window.__photopane.tool().busy)).toBe(true);

    await clickAt(app, 150, 100, { button: 'middle' });
    await app.evaluate(() => window.__photopane.settle());
    expect(await app.evaluate(() => window.__photopane.tool().busy), 'the outline is still open').toBe(true);
    expect((await app.evaluate(() => window.__photopane.document())).layerCount, 'nothing was pasted').toBe(1);

    // one more point, then closed on the first one: the selection is the whole outline
    await clickAt(app, 70, 160);
    await clickAt(app, 60, 40);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).not.toBeNull();
    const sel = (await app.evaluate(() => window.__photopane.document())).selection!;
    expect(Math.abs(sel.x - 60) <= 1 && Math.abs(sel.y - 40) <= 1 && Math.abs(sel.x + sel.w - 220) <= 2 && Math.abs(sel.y + sel.h - 160) <= 2, JSON.stringify(sel)).toBe(true);

    // a paste from the keyboard still pastes
    await app.keyboard.down('Control');
    await paste(app, null);
    await app.keyboard.up('Control');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().layerCount)).toBe(2);
  });

  test('Ctrl+Z takes back the last point, and right after closing opens the outline again', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 300, 200));
    await app.evaluate(() => window.__photopane.setTool('lasso', { type: 'poly', mode: 'new', feather: 0 }));
    const points = () => app.evaluate(() => (window.__photopane.app.tool as unknown as { pts: unknown[] }).pts.length);
    await clickAt(app, 60, 40);
    await clickAt(app, 220, 50);
    await clickAt(app, 200, 150);
    await clickAt(app, 70, 160);
    expect(await points()).toBe(4);
    await app.keyboard.press('Control+z');
    await expect.poll(points).toBe(3);
    await clickAt(app, 60, 40);
    await expect.poll(() => app.evaluate(() => window.__photopane.document().selection)).not.toBeNull();
    await app.keyboard.press('Control+z');
    await expect.poll(points).toBe(3);
    expect((await app.evaluate(() => window.__photopane.document())).selection).toBeNull();
  });
});

test.describe('windows with numeric fields', () => {
  test('New Document: arithmetic in a field is worked out, and a picture too large is refused with the window kept', async ({ app }) => {
    await app.keyboard.press('Control+n');
    const dlg = dialog(app, 'New Document');
    const [w, h] = [dlg.locator('input.num-input').nth(0), dlg.locator('input.num-input').nth(1)];
    await w.fill('1920*2');
    await w.press('Tab');
    await expect(w).toHaveValue('3840');
    await h.fill('abc');
    await h.press('Tab');
    await expect(h).toHaveValue('1080');
    await h.fill('(400-100)/2');
    await h.press('Tab');
    await expect(h).toHaveValue('150');

    // each side allowed, the picture too large in all
    await w.fill('20000');
    await w.press('Tab');
    await h.fill('20000');
    await h.press('Tab');
    await dlg.locator('.btn.primary').click();
    await expect(app.locator('.toast.error')).toContainText('too large');
    await expect(dlg).toBeVisible();
    expect(await app.evaluate(() => window.__photopane.documents().length)).toBe(0);

    await w.fill('64');
    await w.press('Tab');
    await h.fill('48');
    await h.press('Tab');
    await dlg.locator('.btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.documents().map(d => [d.width, d.height]))).toEqual([[64, 48]]);
  });

  test('Image Size refuses a size a canvas cannot hold and keeps the picture as it is', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 400, height: 300 }));
    await app.keyboard.press('Control+Alt+i');
    const dlg = dialog(app, 'Image Size');
    // (the fields: Scale, Width, Height; the height follows the width)
    const w = dlg.locator('input.num-input').nth(1);
    await w.fill('29000');
    await w.press('Tab');
    await dlg.locator('.btn.primary').click();
    await expect(app.locator('.toast.error')).toContainText('too large');
    await expect(dlg).toBeVisible();
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 400, height: 300 });
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new']);
  });
});

test.describe('Adjust sliders', () => {
  test('Contrast has the same dark-to-light grey track gradient as the other Light sliders', async ({ app }) => {
    await app.evaluate(async () => {
      await window.__photopane.newDocument({ width: 100, height: 100 });
      await window.__photopane.run('enhance');
    });
    const dlg = dialog(app, 'Adjust');
    const trackOf = (label: string) => dlg
      .locator('.slider-row', { has: app.locator('label', { hasText: new RegExp(`^${label}$`) }) })
      .locator('input.range')
      .evaluate(e => getComputedStyle(e).backgroundImage);
    const brightness = await trackOf('Brightness');
    const contrast = await trackOf('Contrast');
    expect(contrast).toContain('linear-gradient');
    expect(contrast).toBe(brightness);
  });
});

test.describe('Clone Stamp', () => {
  test('has no Show source option, ignores a saved showSource setting, and clones pixels normally', async ({ app }) => {
    // saved settings from an earlier version carrying showSource: true
    await app.addInitScript(() => {
      localStorage.setItem('pp.settings', JSON.stringify({ tools: { stamp: { size: 42, showSource: true } } }));
    });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);

    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 120));
    await app.evaluate(() => window.__photopane.setTool('stamp'));

    // saved size is kept, saved showSource is dropped
    const opts = await app.evaluate(() => ({ ...window.__photopane.app.tool.o }));
    expect(opts).toMatchObject({ size: 42 });
    expect('showSource' in opts).toBe(false);

    // neither the options bar nor the right-click brush popover has Show source
    await expect(app.locator('.optionsbar .check')).toHaveText(['Aligned', 'Sample All Layers']);
    const mid = await app.evaluate(() => window.__photopane.toScreen(100, 60));
    await app.mouse.click(mid.x, mid.y, { button: 'right' });
    await expect(app.locator('.ctx-pop .ctx-check')).toHaveText(['Aligned', 'Sample All Layers']);
    await app.keyboard.press('Escape');

    // Alt+click in the red quarter, then click in the yellow quarter clones red pixels there
    await app.keyboard.down('Alt');
    await clickAt(app, 40, 30);
    await app.keyboard.up('Alt');
    await clickAt(app, 150, 90);
    await app.evaluate(() => window.__photopane.settle());
    expectColor(await pixel(app, 150, 90), QUARTERS.red, 4, 'cloned red pixel');
  });

  for (const stroke of ['hard click', 'soft drag'] as const) {
    test(`keeps fine colour detail at fractional zoom with a ${stroke}`, async ({ app }) => {
      const soft = stroke === 'soft drag';
      await app.evaluate(async soft => {
        const pp = window.__photopane;
        const c = document.createElement('canvas');
        c.width = 180; c.height = 104;
        const g = c.getContext('2d')!;
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        for (let y = 16; y < 88; y++) {
          for (let x = 12; x < 78; x++) {
            g.fillStyle = ['#dc2828', '#28b450', '#2850dc', '#f0d020'][(y % 2) * 2 + x % 2];
            g.fillRect(x, y, 1, 1);
          }
        }
        await pp.openFile(c.toDataURL().split(',')[1], 'stamp-pattern.png');
        await pp.setTool('stamp', { size: 30, hardness: soft ? 0 : 100, opacity: 100, flow: 100 });
        pp.app.viewport.setDeviceZoom(3.525);
        await pp.settle();
      }, soft);

      const source = [31.45, 40.55] as const;
      const start: [number, number] = [121.55, 40.42];
      await app.keyboard.down('Alt');
      await clickAt(app, ...source);
      await app.keyboard.up('Alt');

      if (soft) {
        await drag(app, start, [151.55, 40.42]);
      } else {
        const pointer = await app.evaluate(([x, y]) => window.__photopane.toScreen(x, y), start);
        await app.mouse.move(pointer.x, pointer.y);
        const preview = await app.evaluate(async () => {
          const pp = window.__photopane, v = pp.app.viewport;
          await pp.settle();
          const p = v.toScreen(121.5, 40.5), g = v.overlay.getContext('2d')!;
          return [...g.getImageData(Math.floor(p.x * v.dpr), Math.floor(p.y * v.dpr), 1, 1).data];
        });
        expectColor(preview, await pixel(app, 31, 40), 3, 'preview pixel');
        await clickAt(app, ...start);
      }

      await app.evaluate(() => window.__photopane.settle());
      const x = soft ? 135 : 120;
      for (const [px, py] of [[x, 40], [x + 1, 40], [x, 41], [x + 1, 41]]) {
        expectColor(await pixel(app, px, py), await pixel(app, px - 90, py), 3, `cloned pixel (${px}, ${py})`);
      }
    });
  }
});

test.describe('tool keys', () => {
  test('a key chooses its one tool (R: Blur, also from Sharpen), and the toolbar and Keyboard Shortcuts show just the keys that work', async ({ app }) => {
    await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120 }));
    const tools = await app.evaluate(() => window.__photopane.app.tools.map(t => ({ id: t.id, key: t.key })));
    const keys = tools.map(t => t.key).filter(Boolean);
    expect(new Set(keys).size, `keys: ${keys}`).toBe(keys.length);

    // each toolbar button's tooltip: the tool's name, and its key when it has one
    const buttons = await app.locator('.tool-btn').evaluateAll(bs => bs.map(b => ({ name: b.getAttribute('aria-label')!, tip: (b as HTMLElement).dataset.tip })));
    expect(buttons.length).toBe(tools.length);
    buttons.forEach((b, i) => expect(b.tip, tools[i].id).toBe(tools[i].key ? `${b.name} (${tools[i].key})` : b.name));
    const tip = async (name: string) => {
      await app.locator(`.tool-btn[aria-label="${name}"]`).hover();
      const t = app.locator('.pp-tip.on');
      await expect(t).toBeVisible();
      return t.textContent();
    };
    expect(await tip('Sharpen')).toBe('Sharpen');
    expect(await tip('Blur')).toBe('Blur (R)');

    // R chooses Blur, whichever tool is on: also Sharpen or Smudge, chosen in the toolbar (it does not keep them)
    const tool = () => app.evaluate(() => window.__photopane.tool().id);
    for (const [from, key, want] of [['Sharpen', 'r', 'blur'], ['Smudge', 'r', 'blur'], ['Smudge', 'Shift+R', 'blur'], ['Burn', 'o', 'dodge'],
      ['Paint Bucket', 'g', 'gradient'], ['Color Replacement', 'b', 'brush'], ['Perspective Crop', 'c', 'crop']] as const) {
      await app.locator(`.tool-btn[aria-label="${from}"]`).click();
      expect(await tool()).not.toBe(want);
      await app.keyboard.press(key);
      expect(await tool(), `${key} from ${from}`).toBe(want);
      await app.keyboard.press(key);
      expect(await tool(), `${key} again`).toBe(want);
    }

    // Help → Keyboard Shortcuts lists the tools with keys, each with its own
    await app.evaluate(() => window.__photopane.run('shortcuts'));
    const rows = await dialog(app, 'Keyboard Shortcuts').locator('.sc-row').evaluateAll(rs => rs.map(r => [r.querySelector('span')!.textContent, r.querySelector('kbd')!.textContent]));
    const listed = Object.fromEntries(rows);
    for (const [i, t] of tools.entries()) expect(listed[buttons[i].name], t.id).toBe(t.key || undefined);
  });
});
