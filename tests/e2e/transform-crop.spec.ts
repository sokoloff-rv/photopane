import { test, expect, pixel, pixels, difference, layerContent, drag, clickAt, quartersFile, QUARTERS, expectColor, dialog } from './helpers';
import type { Page } from '@playwright/test';

/** A layer whose every pixel has its own colour, as RGBA of w × h. */
const pattern = (w: number, h: number) => {
  const d: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.push((x * 8) % 256, (y * 12) % 256, (x * 7 + y * 13) % 256, 255);
  return d;
};
type Rows = number[][][];
/** Rows of pixels turned a quarter clockwise, `turns` times. */
function turned(rows: Rows, turns: number): Rows {
  let r = rows;
  for (let t = 0; t < ((turns % 4) + 4) % 4; t++) {
    const h = r.length, w = r[0].length, out: Rows = [];
    for (let y = 0; y < w; y++) { const row: number[][] = []; for (let x = 0; x < h; x++) row.push(r[h - 1 - x][y]); out.push(row); }
    r = out;
  }
  return r;
}
/** Free Transform's field in the options bar, by its label. */
const field = (page: Page, label: string) => page.locator('.optionsbar .num-field', { has: page.locator('.num-label', { hasText: label }) }).locator('input.num-input');
/** Ctrl+T, waited for: the tool is Free Transform and its fields are in the options bar. */
const startTransform = async (page: Page) => {
  await page.keyboard.press('Control+t');
  await expect.poll(() => page.evaluate(() => window.__photopane.tool().id)).toBe('transform');
  await page.evaluate(() => window.__photopane.settle());
};
const applyTransform = async (page: Page) => {
  await page.locator('.optionsbar .opt-end .btn.primary').click();
  await expect.poll(() => page.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
  // (the options bar is redrawn in the next frame: until then the old fields are still on the page)
  await page.evaluate(() => window.__photopane.settle());
};
async function shapeDoc(page: Page, w: number, h: number) {
  await page.evaluate(async ([px, w, h]) => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 160, height: 120, background: null });
    await pp.addLayer({ name: 'Shape', x: 40, y: 30, width: w as number, height: h as number, pixels: px as number[] });
  }, [pattern(w, h), w, h] as const);
}

test.describe('Free Transform', () => {
  // (31 × 20: turned a quarter, a box whose sides differ by an odd number has its corners between pixels)
  for (const [w, h] of [[31, 20], [30, 20]]) {
    for (const angle of [90, 180, -90, 270]) {
      test(`a ${w} × ${h} layer turned by ${angle}° keeps every pixel as it was, without softening`, async ({ app }) => {
        await shapeDoc(app, w, h);
        const before = await layerContent(app);
        await startTransform(app);
        await field(app, 'Angle').fill(String(angle));
        await field(app, 'Angle').press('Enter');
        await applyTransform(app);
        const after = await layerContent(app);
        const want = turned(before.rows, Math.round(angle / 90));
        expect([after.w, after.h]).toEqual([want[0].length, want.length]);
        expect(after.rows).toEqual(want);
        // about the same middle (a corner between pixels goes to the nearest one)
        expect(Math.abs(after.x + after.w / 2 - (before.x + before.w / 2))).toBeLessThanOrEqual(1);
        expect(Math.abs(after.y + after.h / 2 - (before.y + before.h / 2))).toBeLessThanOrEqual(1);
        expect(await app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.freeTransform');
      });
    }
  }

  test('four quarter turns bring the layer back exactly', async ({ app }) => {
    await shapeDoc(app, 31, 20);
    const before = await layerContent(app);
    for (let i = 0; i < 4; i++) {
      await startTransform(app);
      await field(app, 'Angle').fill('90');
      await field(app, 'Angle').press('Enter');
      await applyTransform(app);
    }
    const after = await layerContent(app);
    expect(after.rows).toEqual(before.rows);
    // (each turn of a box with corners between pixels goes to the nearest whole pixel: up to half a pixel a turn)
    expect(Math.abs(after.x - before.x) <= 2 && Math.abs(after.y - before.y) <= 2, `moved by ${after.x - before.x}, ${after.y - before.y}`).toBe(true);
  });

  test('a flip by a width of -100 % mirrors the layer exactly, and Undo leaves no ghost', async ({ app }) => {
    await shapeDoc(app, 31, 20);
    const before = await layerContent(app), picture = await pixels(app);
    await startTransform(app);
    await field(app, 'W').fill('-100');
    await field(app, 'W').press('Enter');
    await applyTransform(app);
    const after = await layerContent(app);
    expect([after.x, after.y]).toEqual([before.x, before.y]);
    expect(after.rows).toEqual(before.rows.map(r => [...r].reverse()));
    await app.evaluate(() => window.__photopane.undo());
    // (a step undone is drawn in the next frame, which may come late on a busy machine)
    await expect.poll(async () => difference(await pixels(app), picture).max).toBe(0);
  });

  test('a layer only moved with the mouse stays sharp: the same pixels, moved by whole pixels', async ({ app }) => {
    await shapeDoc(app, 91, 60);
    // (View > Snap off: the box would stick to the middle of the picture on its way)
    await app.evaluate(() => window.__photopane.run('snap'));
    const before = await layerContent(app);
    await startTransform(app);
    await drag(app, [85, 60], [112, 83]);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    const after = await layerContent(app);
    expect(after.rows).toEqual(before.rows);
    // (on a screen of two device pixels to one the pointer stops between picture pixels: the nearest whole one)
    expect(Math.abs(after.x - before.x - 27) <= 1 && Math.abs(after.y - before.y - 23) <= 1, `moved by ${after.x - before.x}, ${after.y - before.y}`).toBe(true);
  });

  test('Esc drops the transform, and Enter in a field does not apply it by itself', async ({ app }) => {
    await shapeDoc(app, 31, 20);
    const before = await pixels(app);
    await startTransform(app);
    await field(app, 'Angle').fill('45');
    await field(app, 'Angle').press('Enter');
    expect(await app.evaluate(() => window.__photopane.tool())).toMatchObject({ id: 'transform', busy: true });
    await app.keyboard.press('Escape');
    await expect.poll(() => app.evaluate(() => window.__photopane.tool().id)).not.toBe('transform');
    // (the picture is put together again in the next frame: until then it still holds the turned preview)
    await expect.poll(async () => difference(await pixels(app), before).max).toBe(0);
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.new', 'cmd.newLayer']);
  });

  test('a turn by 45° is a real resampling: the layer grows and stays centred', async ({ app }) => {
    await shapeDoc(app, 30, 20);
    await startTransform(app);
    await field(app, 'Angle').fill('45');
    await field(app, 'Angle').press('Enter');
    await applyTransform(app);
    const after = await layerContent(app);
    // the box of a 30 × 20 rectangle turned by 45° is 35.4 px a side
    expect(Math.abs(after.w - 35.4)).toBeLessThanOrEqual(2);
    expect(Math.abs(after.h - 35.4)).toBeLessThanOrEqual(2);
    expect(Math.abs(after.x + after.w / 2 - 55)).toBeLessThanOrEqual(1);
    expect(Math.abs(after.y + after.h / 2 - 40)).toBeLessThanOrEqual(1);
  });
});

test.describe('Image > Rotate and Flip', () => {
  test('quarter turns of the picture swap its sides and move every part where it belongs', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 80, 60));
    await app.evaluate(() => window.__photopane.run('rotCW'));
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 60, height: 80 });
    expectColor(await pixel(app, 50, 10), QUARTERS.red, 0, 'red, from the top left to the top right');
    expectColor(await pixel(app, 50, 70), QUARTERS.green, 0);
    expectColor(await pixel(app, 10, 10), QUARTERS.blue, 0);
    expectColor(await pixel(app, 10, 70), QUARTERS.yellow, 0);
    await app.evaluate(() => window.__photopane.run('rotCCW'));
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 80, height: 60 });
    expectColor(await pixel(app, 10, 10), QUARTERS.red, 0);
    await app.evaluate(() => window.__photopane.run('flipCanvasV'));
    expectColor(await pixel(app, 10, 10), QUARTERS.blue, 0);
    expectColor(await pixel(app, 70, 50), QUARTERS.green, 0);
  });
});

test.describe('Crop', () => {
  test('a frame dragged with the mouse and applied with Enter cuts the picture to it; Undo brings it back', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    const before = await pixels(app);
    await app.evaluate(() => window.__photopane.setTool('crop'));
    // (the tool starts with a frame around the whole picture: Esc takes it away, a new one is dragged)
    await clickAt(app, 100, 75);
    await app.keyboard.press('Escape');
    await drag(app, [62, 43], [143, 124]);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).not.toBe(200);
    const d = await app.evaluate(() => window.__photopane.document());
    // (the pointer is on a whole screen pixel, which may be half a picture pixel off: a pixel either way)
    expect(Math.abs(d.width - 81) <= 1 && Math.abs(d.height - 81) <= 1, `${d.width} × ${d.height}`).toBe(true);
    // what was around (62, 43) is the corner now: the four quarters, with the white square between them
    expectColor(await pixel(app, 3, 3), QUARTERS.red, 0);
    expectColor(await pixel(app, d.width - 4, 3), QUARTERS.green, 0);
    expectColor(await pixel(app, 3, d.height - 4), QUARTERS.blue, 0);
    expectColor(await pixel(app, d.width - 4, d.height - 4), QUARTERS.yellow, 0);
    expectColor(await pixel(app, 38, 32), QUARTERS.white, 0);
    expect(await app.evaluate(() => window.__photopane.history().steps)).toEqual(['h.open', 'tool.crop']);

    await app.keyboard.press('Control+z');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).toBe(200);
    // (a step undone is drawn in the next frame)
    await expect.poll(async () => difference(await pixels(app), before).max).toBe(0);
  });

  test('a frame dragged beyond the picture extends it with transparent pixels', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await app.evaluate(() => window.__photopane.setTool('crop', { fill: 'transparent', ratio: 'free' }));
    await clickAt(app, 100, 75);
    await app.keyboard.press('Escape');
    await drag(app, [-30, -20], [60, 50]);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).not.toBe(200);
    const d = await app.evaluate(() => window.__photopane.document());
    expect(Math.abs(d.width - 90) <= 1 && Math.abs(d.height - 70) <= 1, `${d.width} × ${d.height}`).toBe(true);
    expect(await pixel(app, 10, 10)).toEqual([0, 0, 0, 0]);
    expectColor(await pixel(app, 40, 30), QUARTERS.red, 0);
  });

  test('cropping to the selection keeps what is selected', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 150));
    await app.evaluate(async () => { await window.__photopane.select({ rect: [100, 0, 100, 75] }); await window.__photopane.run('cropToSel'); });
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 100, height: 75, selection: null });
    expectColor(await pixel(app, 50, 30), QUARTERS.green, 0);
  });

  test('Swap orientation in Free mode swaps the width and height fields and turns the frame', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 120));
    await app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'free' }));
    const fields = () => app.locator('.optionsbar .crop-size input.num-input').evaluateAll(es => es.map(e => (e as HTMLInputElement).value));
    const rect = () => app.evaluate(() => (window.__photopane.app.tool as unknown as { rect: { x: number; y: number; w: number; h: number } | null }).rect);
    const swap = app.locator('.optionsbar button[aria-label="Swap orientation"]');

    await expect.poll(fields).toEqual(['200', '120']);
    await swap.click();
    await expect.poll(fields).toEqual(['120', '200']);
    expect(await rect()).toEqual({ x: 40, y: -40, w: 120, h: 200 });
    expect(await app.locator('.optionsbar select.crop-preset').inputValue()).toBe('free');

    // swapping back restores the original frame
    await swap.click();
    await expect.poll(fields).toEqual(['200', '120']);
    expect(await rect()).toEqual({ x: 0, y: 0, w: 200, h: 120 });

    // a smaller frame inside the picture turns about its centre, stays inside, and applies as turned
    // (View > Snap off: the frame's edge would stick to the middle of the picture while dragged)
    await app.evaluate(() => window.__photopane.run('snap'));
    await clickAt(app, 100, 60);
    await app.keyboard.press('Escape');
    await drag(app, [20, 20], [120, 70]);
    await app.evaluate(() => window.__photopane.settle());
    const before = (await rect())!;
    expect(Math.abs(before.w - 100) <= 1 && Math.abs(before.h - 50) <= 1, JSON.stringify(before)).toBe(true);
    await swap.click();
    await expect.poll(fields).toEqual([String(before.h), String(before.w)]);
    const after = (await rect())!;
    expect([after.w, after.h]).toEqual([before.h, before.w]);
    expect(after.x >= 0 && after.y >= 0 && after.x + after.w <= 200 && after.y + after.h <= 120, JSON.stringify(after)).toBe(true);
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.document().width)).toBe(before.h);
    expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: before.h, height: before.w });
  });

  test('two orientation swaps in Free mode restore the exact frame at an edge and with odd dimensions', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 120));
    await app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'free' }));
    const setRect = (r: { x: number; y: number; w: number; h: number }) => app.evaluate(async r => {
      (window.__photopane.app.tool as unknown as { rect: typeof r }).rect = r;
      window.__photopane.app.update('overlay', 'options');
      await window.__photopane.settle();
    }, r);
    const rect = () => app.evaluate(() => (window.__photopane.app.tool as unknown as { rect: { x: number; y: number; w: number; h: number } | null }).rect);
    const swap = app.locator('.optionsbar button[aria-label="Swap orientation"]');

    // 100 × 60 flush with the top edge: stays inside on first turn, returns verbatim on second
    const edge = { x: 50, y: 0, w: 100, h: 60 };
    await setRect(edge);
    await swap.click();
    await expect.poll(rect).toEqual({ x: 70, y: 0, w: 60, h: 100 });
    await swap.click();
    await expect.poll(rect).toEqual(edge);

    // 101 × 50 in the middle of the canvas: no half-pixel rounding drift after two turns
    const odd = { x: 50, y: 35, w: 101, h: 50 };
    await setRect(odd);
    await swap.click();
    await expect.poll(() => rect().then(r => [r?.w, r?.h])).toEqual([50, 101]);
    await swap.click();
    await expect.poll(rect).toEqual(odd);
  });

  test('saved crop presets show Edit Presets beside Delete, use updated labels, and give the name field generous width', async ({ app }) => {
    await app.evaluate(b => window.__photopane.openFile(b, 'q.png'), await quartersFile(app, 200, 120));
    await app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'free' }));

    const preset = app.locator('.optionsbar select.crop-preset');
    const editBtn = app.locator('.optionsbar button[aria-label="Edit Presets"]');
    const delBtn = app.locator('.optionsbar button[aria-label="Delete preset"]');

    // menu label without ellipsis; no Edit or Delete button for Free or built-in presets
    await expect(preset.locator('option[value="__new"]')).toHaveText('Create New Preset');
    await expect(editBtn).toHaveCount(0);
    await expect(delBtn).toHaveCount(0);
    await preset.selectOption('16:9');
    await expect(editBtn).toHaveCount(0);
    await expect(delBtn).toHaveCount(0);

    // create a saved preset
    await preset.selectOption('__new');
    const createDlg = dialog(app, 'New crop preset');
    await createDlg.locator('input.text-input:not(.num)').fill('Social cover banner');
    await createDlg.locator('.btn.primary').click();
    await expect(createDlg).toHaveCount(0);

    // with the saved preset selected, both Edit Presets (pencil) and Delete (trash) appear, and Edit Presets is in the menu
    await expect(preset.locator('option[value="__edit"]')).toHaveText('Edit Presets');
    await expect(editBtn).toHaveCount(1);
    await expect(delBtn).toHaveCount(1);

    // clicking the pencil opens the Edit Presets dialog with a wide name field
    await editBtn.click();
    const editDlg = dialog(app, 'Crop presets');
    const nameInput = editDlg.locator('.crop-presets input.text-input:not(.num)').first();
    await expect(nameInput).toHaveValue('Social cover banner');
    const box = (await nameInput.boundingBox())!;
    expect(box.width, `name field width ${box.width}`).toBeGreaterThanOrEqual(240);

    // renaming via the dialog updates the selected preset
    await nameInput.fill('Wide cover');
    await editDlg.locator('.btn.primary').click();
    await expect(editDlg).toHaveCount(0);
    await expect(preset.locator('option:checked')).toContainText('Wide cover');
  });
});

test('Perspective Crop straightens a trapezoid using its four moved corners', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const g = canvas.getContext('2d')!;
    g.beginPath();
    g.moveTo(40, 24); g.lineTo(120, 24); g.lineTo(144, 104); g.lineTo(16, 104);
    g.closePath();
    g.clip();
    g.fillStyle = '#5080a0';
    g.fillRect(0, 0, 160, 120);
    // For this trapezoid, source y = 55 is halfway down the straightened rectangle.
    g.fillStyle = '#e0c040';
    g.fillRect(0, 52, 160, 6);
    await pp.newDocument({ width: canvas.width, height: canvas.height, background: null });
    await pp.addLayer({ pixels: Array.from(g.getImageData(0, 0, canvas.width, canvas.height).data) });
    await pp.setTool('perspCrop');
  });
  const before = await pixels(app);
  await drag(app, [16, 12], [40, 24]);
  await drag(app, [144, 12], [120, 24]);
  await drag(app, [144, 108], [144, 104]);
  await drag(app, [16, 108], [16, 104]);
  await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.perspCrop');
  expect(await app.evaluate(() => window.__photopane.document())).toMatchObject({ width: 104, height: 84 });
  for (const [x, y] of [[8, 8], [95, 8], [8, 75], [95, 75]]) {
    expectColor(await pixel(app, x, y), [80, 128, 160, 255]);
  }
  for (const x of [18, 86]) expectColor(await pixel(app, x, 42), [224, 192, 64, 255]);
  await app.keyboard.press('Control+z');
  await expect.poll(async () => (await pixels(app)).width).toBe(160);
  await expect.poll(async () => difference(await pixels(app), before).max).toBe(0);
});
