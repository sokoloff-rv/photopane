import type { Page } from '@playwright/test';
import { test, expect, dialog, everything, expectColor, clickAt, failNextRead } from './helpers';
import { GREEN, go, money, requests, spent as spentAt, standIn, type Outcome } from './cloudstub';

/**
 * Enhance Quality, Remove Background and Select Subject over several layers through a cloud service: what is sent, what
 * the window says of it, what is paid, and what happens when a request fails. The services are stood in for in the page
 * (cloudstub.ts): Recraft here; what each service is sent, and how, is in cloud-services.spec.ts.
 */
const COLORS = { One: [224, 32, 32], Two: [32, 64, 224], Three: [224, 208, 32], Private: [160, 32, 200] } as const;
type Name = keyof typeof COLORS;
const rgb = (n: Name) => `rgb(${COLORS[n].join()})`;
const RECRAFT = { label: 'Recraft (external API)' };
/** Recraft's prices, in its units */
const BG = 10, UP = 4;
const cost = (n: number) => `Cost: ${money('recraft', n)}`;

/** The services stood in for: `plan`, how the paid requests end, in their order (the ones after it are answered). */
const cloud = (page: Page, ...plan: Outcome[]) => standIn(page, plan);
/** The layers the paid requests were sent, by their colours. */
const sent = async (page: Page) => (await requests(page)).map(({ color: [r, g, b] }) =>
  (Object.entries(COLORS) as [string, readonly number[]][]).find(([, v]) => Math.abs(v[0] - r) + Math.abs(v[1] - g) + Math.abs(v[2] - b) < 24)?.[0] ?? `${r},${g},${b}`);
/** What PhotoPane has recorded as spent: [amount, requests]. */
const spent = (page: Page, service = 'recraft') => spentAt(page, service);
const steps = async (page: Page) => (await page.evaluate(() => window.__photopane.history())).steps;
const toasts = (page: Page, text: string | RegExp) => page.locator('.toast', { hasText: text });
const idle = async (page: Page) => { await expect(page.locator('.busy')).toHaveCount(0); await page.evaluate(() => window.__photopane.settle()); };

/** A white 300 × 100 picture with these 60 × 60 layers side by side, each in its own colour. */
const picture = (page: Page, ...names: Name[]) => page.evaluate(async layers => {
  const pp = window.__photopane;
  await pp.newDocument({ width: 300, height: 100, background: '#ffffff' });
  for (const [i, l] of layers.entries()) await pp.addLayer({ name: l.name, x: 10 + i * 70, y: 20, width: 60, height: 60, fill: l.fill });
}, names.map(name => ({ name, fill: rgb(name) })));
const X: Record<number, number> = { 0: 10, 1: 80, 2: 150, 3: 220 };

/** These layers selected in the Layers panel, the last of them active. */
const pick = (page: Page, ...names: string[]) => page.evaluate(async names => {
  const pp = window.__photopane, d = pp.app.doc!, ls = names.map(n => d.layers.find(l => l.name === n)!);
  d.setActive(ls[ls.length - 1]);
  pp.app.layersPanel.setSelected(d, ls);
  d.history.selectionChanged();
  pp.app.update('all');
  await pp.settle();
}, names);
const picked = (page: Page) => page.evaluate(() => window.__photopane.app.layersPanel.selected().map(l => l.name));
/** These layers in a group of this name. */
async function group(page: Page, name: string, ...names: string[]) {
  await pick(page, ...names);
  await page.evaluate(async name => { const pp = window.__photopane; await pp.run('groupLayers'); await pp.setLayer(undefined, { name }); }, name);
}
const setLayer = (page: Page, name: string, props: Record<string, unknown>) => page.evaluate(async ([name, props]) => {
  const pp = window.__photopane;
  await pp.setLayer(pp.layers().find(l => l.name === name)!.id, props);
}, [name, props] as const);
/** The colour in the middle of a layer's own pixels, and whether it has a mask. */
const look = (page: Page, name: string) => page.evaluate(name => {
  const l = window.__photopane.app.doc!.layers.find(x => x.name === name)!;
  return { color: [...l.canvas.getContext('2d', { willReadFrequently: true })!.getImageData(l.canvas.width >> 1, l.canvas.height >> 1, 1, 1).data], mask: !!l.mask };
}, name);
/** How much is selected at these points; null without a selection. */
const selected = (page: Page, ...pts: [number, number][]) => page.evaluate(pts => {
  const s = window.__photopane.app.doc!.selection;
  return s && pts.map(([x, y]) => s.mask.getContext('2d', { willReadFrequently: true })!.getImageData(x, y, 1, 1).data[3]);
}, pts);

/** A command started, its window with Recraft chosen. */
async function open(page: Page, cmd: 'enhanceQuality' | 'removeBg' | 'selectSubject', title: string, engine: { label: string } = RECRAFT) {
  await page.evaluate(c => window.__photopane.run(c), cmd);
  const win = dialog(page, title);
  await expect(win).toBeVisible();
  await win.locator('select').selectOption(engine);
  return win;
}
const ok = (win: ReturnType<typeof dialog>) => win.locator('.dlg-foot .btn.primary').click();

test.describe('Select Subject sends only what is seen of a layer (#12692)', () => {
  /** «Two» clipped to «Base», opaque, over the same place; and «One» by itself. */
  const clipped = async (page: Page, base: Record<string, unknown>) => {
    await picture(page, 'One');
    await page.evaluate(async fill => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Base', x: 150, y: 20, width: 60, height: 60, fill: 'rgb(90,90,90)' });
      await pp.addLayer({ name: 'Two', x: 140, y: 10, width: 80, height: 80, fill, clipped: true });
    }, rgb('Two'));
    await setLayer(page, 'Base', base);
  };

  test('a layer clipped to a base with a transparent fill is not seen: nothing is sent, and it is not in the price', async ({ app }) => {
    await clipped(app, { fillOpacity: 0 });
    await cloud(app);
    await pick(app, 'One', 'Two');
    const win = await open(app, 'selectSubject', 'Select Subject');
    await expect(win).toContainText(cost(BG));
    await ok(win);
    await expect.poll(async () => (await selected(app, [20, 50]))?.[0]).toBe(255);
    await idle(app);
    expect(await sent(app)).toEqual(['One']);
    expect(await spent(app)).toEqual([BG, 1]);

    // by itself: nothing to look at, said at once, without a window
    await app.evaluate(() => window.__photopane.run('deselect'));
    await pick(app, 'Two');
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    await expect(toasts(app, 'The selected layer isn\'t visible on the canvas.')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await sent(app)).toEqual(['One']);
  });

  // (as a PSD may have it: the clipped layer at the bottom has no base, and the clipped one above is drawn within it)
  test('a layer over a clipped one at the bottom of its group is seen within that one: that one hidden, it is not sent', async ({ app }) => {
    await picture(app, 'One');
    await app.evaluate(async fill => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Lower', x: 150, y: 20, width: 60, height: 60, fill: 'rgb(120,120,40)' });
      await pp.addLayer({ name: 'Two', x: 140, y: 10, width: 80, height: 80, fill, clipped: true });
    }, rgb('Two'));
    await group(app, 'Photos', 'Lower', 'Two');
    await setLayer(app, 'Lower', { clipped: true, visible: false });
    expect(await app.evaluate(() => Array.from(window.__photopane.pixel(180, 50)))).toEqual([255, 255, 255, 255]);
    await cloud(app);
    await pick(app, 'Two');
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    await expect(toasts(app, 'The selected layer isn\'t visible on the canvas.')).toBeVisible();
    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('isn\'t visible on the canvas');
    await ok(win);
    await idle(app);
    expect(await sent(app)).toEqual([]);
  });

  test('a base half transparent, by its opacity and its fill: what is clipped to it is sent as faint as it is seen', async ({ app }) => {
    await clipped(app, { opacity: 0.5, fillOpacity: 0.5 });
    await cloud(app);
    await pick(app, 'Two');
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    await expect.poll(async () => (await requests(app)).length).toBe(1);
    await idle(app);
    // (the service is sent an opaque picture; how faint it is comes back in the selection: 0.5 × 0.5)
    expect(await sent(app)).toEqual(['Two']);
    const [a] = (await selected(app, [170, 50]))!;
    expect(Math.abs(a - 64), `selected at ${a} of 255`).toBeLessThanOrEqual(2);
  });
});

test.describe('what the window says is sent to a cloud service (#12693)', () => {
  test('Enhance Quality: layers hidden in a selected group are not sent, and the window names how many are', async ({ app }) => {
    await picture(app, 'One', 'Private', 'Two');
    await setLayer(app, 'Private', { visible: false });
    await group(app, 'Folder', 'One', 'Private');
    await cloud(app);
    await pick(app, 'Two', 'Folder');
    const win = await open(app, 'enhanceQuality', 'Enhance Quality');
    await expect(win).toContainText(`${cost(2 * UP)} · 1,000 units ($1.00) remaining`);
    await expect(win).toContainText('2 layers will be sent to Recraft, and the cost will be charged to your account there. PhotoPane will skip 1 layer not visible on the canvas.');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.enhanceQuality');
    await idle(app);
    expect((await sent(app)).sort()).toEqual(['One', 'Two']);
    expect(await spent(app)).toEqual([2 * UP, 2]);
    expectColor((await look(app, 'One')).color, GREEN, 3);
    expectColor((await look(app, 'Two')).color, GREEN, 3);
    expect((await look(app, 'Private')).color).toEqual([...COLORS.Private, 255]);

    // Topaz, in the desktop app: priced and charged for the same two
    await standIn(app, [], { desktop: true });
    await app.evaluate(() => window.__photopane.undo());
    await pick(app, 'Two', 'Folder');
    const topaz = await open(app, 'enhanceQuality', 'Enhance Quality', { label: 'Topaz Labs (external API)' });
    await expect(topaz).toContainText('Cost: 6 credits');
    await expect(topaz).toContainText('2 layers will be sent to Topaz Labs');
    await ok(topaz);
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await idle(app);
    expect((await sent(app)).sort()).toEqual(['One', 'Two']);
    await expect.poll(() => spent(app, 'topaz')).toEqual([6, 2]);
  });

  test('Remove Background: the same; a local model still takes the hidden layers of a group too', async ({ app }) => {
    await picture(app, 'One', 'Private', 'Two');
    await setLayer(app, 'Private', { visible: false });
    await group(app, 'Folder', 'One', 'Private');
    await app.evaluate(() => { window.__photopane.stubModels(); });
    await cloud(app);
    await pick(app, 'Two', 'Folder');
    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText(`${cost(2 * BG)} · 1,000 units ($1.00) remaining`);
    await expect(win).toContainText('2 layers will be sent to Recraft, and the cost will be charged to your account there. PhotoPane will skip 1 layer not visible on the canvas.');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.removeBg');
    await idle(app);
    expect((await sent(app)).sort()).toEqual(['One', 'Two']);
    expect(await spent(app)).toEqual([2 * BG, 2]);
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Private')).mask]).toEqual([true, true, false]);

    await app.evaluate(() => window.__photopane.undo());
    await pick(app, 'Two', 'Folder');
    const local = await open(app, 'removeBg', 'Remove Background', { label: 'IS-Net' });
    await expect(local).not.toContainText('sent');
    await ok(local);
    await dialog(app, 'Model download').locator('.btn.primary').click();
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.removeBg');
    await idle(app);
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Private')).mask]).toEqual([true, true, true]);
    expect((await requests(app)).length).toBe(2);
  });

  test('a layer is not sent whatever hides it on the canvas, not only its own eye', async ({ app }) => {
    test.setTimeout(120_000);
    // «One» is seen; «Private» lies on «Base» in the same group
    const start = async () => {
      await picture(app, 'One');
      await app.evaluate(async fill => {
        const pp = window.__photopane;
        await pp.addLayer({ name: 'Base', x: 150, y: 20, width: 60, height: 60, fill: 'rgb(90,90,90)' });
        await pp.addLayer({ name: 'Private', x: 150, y: 20, width: 60, height: 60, fill });
      }, rgb('Private'));
      await group(app, 'Folder', 'Base', 'Private');
    };
    const change = (name: string, props: Record<string, unknown>) => () => setLayer(app, name, props);
    const mask = (name: string) => () => app.evaluate(name => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === name)!;
      l.addMask(d.width, d.height, 0);
      pp.app.commit('h.layerProps');
    }, name);
    // (how many of One, Base and Private are left to send)
    const ways: [string, (() => Promise<unknown>)[], number][] = [
      ['nothing hidden', [], 3],
      ['clipped to a base and seen', [change('Private', { clipped: true })], 3],
      ['half transparent', [change('Private', { opacity: 0.5 }), change('Folder', { opacity: 0.5 })], 3],
      ['clipped to a hidden base', [change('Private', { clipped: true }), change('Base', { visible: false })], 1],
      ['clipped to a base of no opacity', [change('Private', { clipped: true }), change('Base', { opacity: 0 })], 1],
      ['clipped to a base with a transparent fill', [change('Private', { clipped: true }), change('Base', { fillOpacity: 0 })], 1],
      ['no opacity', [change('Private', { opacity: 0 })], 2],
      ['a transparent fill', [change('Private', { fillOpacity: 0 })], 2],
      ['a mask that hides it all', [mask('Private')], 2],
      ['a group of no opacity', [change('Folder', { opacity: 0 })], 1],
      ['a group whose mask hides it all', [mask('Folder')], 1],
      ['beyond the canvas', [change('Private', { x: 400 })], 2],
      // (a style of its own is seen, the picture on the layer is not)
      ['a transparent fill with a stroke', [change('Private', { fillOpacity: 0, effects: { stroke: [{ enabled: true, size: 6, position: 'outside' }] } })], 2],
      ['beyond the canvas, its stroke reaching in', [change('Private', { x: 303, effects: { stroke: [{ enabled: true, size: 10, position: 'outside' }] } })], 2],
      ['seen, with a stroke', [change('Private', { effects: { stroke: [{ enabled: true, size: 6, position: 'outside' }] } })], 3],
    ];
    for (const [what, steps, left] of ways) {
      await start();
      for (const s of steps) await s();
      await cloud(app);
      await pick(app, 'One', 'Folder');
      for (const [cmd, title, price] of [['removeBg', 'Remove Background', BG], ['enhanceQuality', 'Enhance Quality', UP]] as const) {
        const win = await open(app, cmd, title);
        await expect(win, what).toContainText(`${left} layer${left > 1 ? 's' : ''} will be sent to Recraft`);
        await expect(win, what).toContainText(cost(left * price));
        if (left < 3) await expect(win, what).toContainText(`PhotoPane will skip ${3 - left} layer${left < 2 ? 's' : ''} not visible on the canvas.`);
        else await expect(win, what).not.toContainText('will skip');
        await win.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(app.locator('.dlg')).toHaveCount(0);
      }
    }

    // and what is sent is what the window says
    await start();
    await change('Private', { clipped: true })();
    await change('Base', { visible: false })();
    await cloud(app);
    for (const [cmd, title, times] of [['removeBg', 'Remove Background', 1], ['enhanceQuality', 'Enhance Quality', 2]] as const) {
      await pick(app, 'One', 'Folder');
      await ok(await open(app, cmd, title));
      await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.' + cmd);
      await idle(app);
      expect(await sent(app)).toEqual(Array(times).fill('One'));
    }
    expect(await spent(app)).toEqual([BG + UP, 2]);
    expect(await look(app, 'Private')).toEqual({ color: [...COLORS.Private, 255], mask: false });
  });

  test('hidden layers selected themselves: alone, no command sends them and each asks to show them; with others, only the others go', async ({ app }) => {
    await picture(app, 'One', 'Private');
    await setLayer(app, 'Private', { visible: false });
    await app.evaluate(() => { window.__photopane.stubModels(); });
    await cloud(app);
    const why = 'This layer\'s image isn\'t visible on the canvas. Make it visible to send it to Recraft.';
    for (const [cmd, title, local, price] of [['removeBg', 'Remove Background', 'IS-Net', BG], ['enhanceQuality', 'Enhance Quality', 'Real-ESRGAN', UP]] as const) {
      const before = await steps(app);
      await pick(app, 'Private');
      const win = await open(app, cmd, title);
      await expect(win.locator('.warn-text', { hasText: why })).toBeVisible();
      await expect(win).not.toContainText('Cost');
      await expect(win).not.toContainText('will be sent');
      await app.keyboard.press('Enter');
      await expect(toasts(app, why).last()).toBeVisible();
      // the engine changed in the open window: a local model may have it (nothing leaves the computer), the cloud not
      await win.locator('select').selectOption({ label: local });
      await expect(win.locator('.warn-text', { hasText: why })).toBeHidden();
      await win.locator('select').selectOption(RECRAFT);
      await expect(win.locator('.warn-text', { hasText: why })).toBeVisible();
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);

      await pick(app, 'One', 'Private');
      const both = await open(app, cmd, title);
      await expect(both).toContainText('1 layer will be sent to Recraft, and the cost will be charged to your account there. PhotoPane will skip 1 layer not visible on the canvas.');
      await expect(both).toContainText(cost(price));
      await both.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await steps(app)).toEqual(before);
    }
    await pick(app, 'Private');
    await app.evaluate(() => window.__photopane.run('selectSubject'));
    await expect(toasts(app, 'The selected layer isn\'t visible on the canvas. To select its subject, make the layer visible first.')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
    // (two of them; and one beside a layer with nothing on it)
    await setLayer(app, 'One', { visible: false });
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Empty' }));
    for (const names of [['One', 'Private'], ['Private', 'Empty']]) {
      await pick(app, ...names);
      await expect(toasts(app, 'None of the selected layers is visible')).toHaveCount(0);
      await app.evaluate(() => window.__photopane.run('selectSubject'));
      await expect(toasts(app, 'None of the selected layers is visible on the canvas. To select a subject, make its layer visible first.')).toBeVisible();
      await expect(toasts(app, 'None of the selected layers is visible')).toHaveCount(0, { timeout: 10_000 });
    }
    await setLayer(app, 'One', { visible: true });
    await pick(app, 'One', 'Private');
    const win = await open(app, 'selectSubject', 'Select Subject');
    await expect(win).toContainText('1 layer will be sent to Recraft, and the cost will be charged to your account there. PhotoPane will skip 1 layer not visible on the canvas.');
    expect(await requests(app)).toEqual([]);
    await ok(win);
    await expect.poll(() => sent(app)).toEqual(['One']);
    await idle(app);
    expect(await spent(app)).toEqual([BG, 1]);
  });

  test('a layer hidden with its group, or beside a type layer: not seen either; what is seen is not «this layer» when more is chosen', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await group(app, 'Folder', 'One');
    await setLayer(app, 'Folder', { visible: false });
    await app.evaluate(() => window.__photopane.setTool('text', { font: 'Arial', size: 30 }));
    await clickAt(app, 200, 60);
    await expect(app.locator('.text-input-proxy')).toBeFocused();
    await app.keyboard.insertText('Text');
    await app.keyboard.press('Escape');
    const text = await app.evaluate(() => window.__photopane.layer().name);
    await cloud(app);
    // (the layer itself chosen, in a hidden group)
    await pick(app, 'One');
    let win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('This layer\'s image isn\'t visible on the canvas.');
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await pick(app, 'One', text);
    win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('None of the selected image layers is visible on the canvas. Make visible the ones you want to send to Recraft.');
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await pick(app, 'Two', text);
    win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('1 layer will be sent to Recraft');
    expect(await requests(app)).toEqual([]);
  });

  test('nothing but hidden layers in the selected groups: said, and OK sends nothing', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await group(app, 'Folder', 'One');
    await setLayer(app, 'One', { visible: false });
    await group(app, 'Other', 'Two');
    await setLayer(app, 'Other', { visible: false });
    await cloud(app);
    const why = 'None of the selected image layers is visible on the canvas.';
    for (const [cmd, title] of [['enhanceQuality', 'Enhance Quality'], ['removeBg', 'Remove Background']] as const) {
      await pick(app, 'Folder', 'Other');
      const win = await open(app, cmd, title), before = (await steps(app)).length;
      await expect(win.locator('.warn-text', { hasText: why })).toBeVisible();
      await expect(win).not.toContainText('Cost');
      await app.keyboard.press('Enter');
      await expect(toasts(app, why).last()).toBeVisible();
      await expect(win).toBeVisible();
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect((await steps(app)).length).toBe(before);
    }
    expect(await requests(app)).toEqual([]);
  });

  const says = 'This includes parts not visible on the canvas: hidden by a mask, covered by other layers, or beyond its edges.';
  /** What is done to «One» (at 10…70 × 20…80, «Two» beside it), a selection, and whether each command's window says that parts not seen go. */
  type Case = [string, (() => Promise<unknown>)[], [number, number, number, number] | null, { removeBg: boolean; enhanceQuality: boolean }];
  const both = { removeBg: true, enhanceQuality: true }, none = { removeBg: false, enhanceQuality: false };
  async function check(app: Page, cases: Case[]) {
    for (const [what, make, rect, want] of cases) {
      await picture(app, 'One', 'Two');
      for (const f of make) await f();
      if (rect) await app.evaluate(rect => window.__photopane.select({ rect }), rect);
      await cloud(app);
      for (const [cmd, title, local] of [['removeBg', 'Remove Background', 'IS-Net'], ['enhanceQuality', 'Enhance Quality', 'Real-ESRGAN']] as const) {
        for (const names of [['One'], ['One', 'Two']]) {
          await pick(app, ...names);
          const win = await open(app, cmd, title);
          await expect(win, what).toContainText(names.length > 1 ? (rect && cmd === 'enhanceQuality' ? '1 layer' : '2 layers') : 'This layer');
          await (want[cmd] ? expect(win, `${what}, ${cmd}, ${names}`) : expect(win, `${what}, ${cmd}, ${names}`).not).toContainText(says);
          await win.locator('select').selectOption({ label: local });
          await expect(win).not.toContainText('not visible on the canvas');
          await win.getByRole('button', { name: 'Cancel', exact: true }).click();
          await expect(app.locator('.dlg')).toHaveCount(0);
        }
      }
    }
  }

  test('parts not seen on the canvas that go with a layer are said, only when there are any', async ({ app }) => {
    test.setTimeout(120_000);
    /** «One» at 10…70 × 20…80, changed so; the parts of a mask of its own or its group's that hide. */
    const change = (props: Record<string, unknown>) => () => setLayer(app, 'One', props);
    const mask = (name: string, hide: [number, number, number, number], enabled = true) => () => app.evaluate(([name, hide, enabled]) => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === name)!, m = l.addMask(d.width, d.height, 255);
      m.ctx.clearRect(...hide);
      m.markDirty(); m.enabled = enabled; l.touch();
      pp.app.commit('h.layerProps');
    }, [name, hide, enabled] as const);
    const inFolder = () => group(app, 'Folder', 'One');
    // (a layer larger than what is on it: nothing but transparent pixels around)
    const padded = () => app.evaluate(async fill => {
      const pp = window.__photopane, d = pp.app.doc!, l = d.layers.find(x => x.name === 'One')!, g = l.content.ctx;
      g.clearRect(0, 0, 60, 60); g.fillStyle = fill; g.fillRect(20, 20, 40, 40);
      l.content.markDirty({ x: 0, y: 0, w: 60, h: 60 }); l.x = -15; l.y = -15; l.touch();
      pp.app.commit('h.layerProps');
      await pp.settle();
    }, rgb('One'));
    const clip = () => app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Base', x: 10, y: 20, width: 30, height: 60, fill: 'rgb(90,90,90)' });
      const d = pp.app.doc!, one = d.layers.find(l => l.name === 'One')!;
      d.move(one, d.root, d.root.children.length);
      one.clipped = true;
      pp.app.commit('h.layerProps');
    });
    await check(app, [
      ['all of it seen', [], null, none],
      ['half transparent', [change({ opacity: 0.3 })], null, none],
      ['its mask hides a part', [mask('One', [0, 0, 30, 100])], null, both],
      ['its mask hides only what is beside it', [mask('One', [80, 0, 50, 100])], null, none],
      ['its mask is turned off', [mask('One', [0, 0, 30, 100], false)], null, none],
      ['the mask of its group hides a part', [inFolder, mask('Folder', [0, 0, 30, 100])], null, both],
      ['clipped to a smaller base', [clip], null, both],
      ['partly beyond the canvas', [change({ x: -20 })], null, both],
      ['only transparent pixels beyond the canvas', [padded], null, none],
      // with a selection Enhance Quality sends only the selected part; Remove Background does not go by it
      ['the hidden part selected', [mask('One', [0, 0, 40, 100])], [15, 25, 40, 40], both],
      ['the hidden part not selected', [mask('One', [0, 0, 30, 100])], [35, 25, 32, 32], { removeBg: true, enhanceQuality: false }],
      ['a selection, and a part beyond the canvas', [change({ x: -20 })], [2, 25, 35, 35], { removeBg: true, enhanceQuality: false }],
    ]);

    // a layer that is not sent has no say in it; and Select Subject sends a layer as it is seen
    await picture(app, 'One', 'Two', 'Private');
    await mask('Private', [0, 0, 170, 100])();
    await setLayer(app, 'Private', { visible: false });
    await cloud(app);
    await pick(app, 'One', 'Two', 'Private');
    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText('PhotoPane will skip 1 layer not visible on the canvas.');
    await expect(win).not.toContainText(says);
    await win.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    await mask('One', [0, 0, 30, 100])();
    await pick(app, 'One');
    const subject = await open(app, 'selectSubject', 'Select Subject');
    await expect(subject).toContainText('This layer will be sent');
    await expect(subject).not.toContainText(says);
    expect(await requests(app)).toEqual([]);
  });

  test('so are parts that other layers cover: a layer above that is seen there, not one that is hidden or shows elsewhere', async ({ app }) => {
    test.setTimeout(120_000);
    const over = (props: Record<string, unknown>) => () => app.evaluate(props => window.__photopane.addLayer({ name: 'Over', x: 10, y: 20, width: 20, height: 60, fill: 'rgb(0,0,0)', ...props }), props);
    // (as large as the canvas, painted on only here)
    const painted = (...at: number[]) => () => app.evaluate(async at => {
      const pp = window.__photopane;
      await pp.addLayer({ name: 'Over' });
      for (const x of at) await pp.fillRect(undefined, { x, y: 0, w: 8, h: 100 }, '#000');
    }, at);
    await check(app, [
      ['another layer covers a part', [over({})], null, both],
      ['a layer clipped to it covers a part', [over({}), () => app.evaluate(() => {
        const pp = window.__photopane, d = pp.app.doc!, [one, l] = ['One', 'Over'].map(n => d.layers.find(l => l.name === n)!);
        d.move(l, d.root, d.root.children.indexOf(one) + 1);
        l.clipped = true;
        pp.app.commit('h.layerProps');
      })], null, both],
      ['a layer beside it', [over({ x: 230 })], null, none],
      ['a hidden layer over it', [over({ visible: false })], null, none],
      ['a layer of no opacity over it', [over({ opacity: 0 })], null, none],
      ['a layer over it in a hidden group', [over({}), () => group(app, 'Folder', 'Over'), () => setLayer(app, 'Folder', { visible: false })], null, none],
      ['a layer painted on only beside it', [painted(230)], null, none],
      ['a layer painted on around it', [painted(0, 290)], null, none],
      ['the covered part selected', [over({})], [15, 25, 40, 40], both],
      ['the covered part not selected', [over({})], [35, 25, 32, 32], { removeBg: true, enhanceQuality: false }],
    ]);
  });

  test('a layer covered by another is sent as it is, which the window says', async ({ app }) => {
    await picture(app, 'One');
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Black', fill: 'rgb(0,0,0)' }));
    expect(await app.evaluate(() => Array.from(window.__photopane.pixel(40, 50)))).toEqual([0, 0, 0, 255]);
    for (const [cmd, title, says] of [
      ['selectSubject', 'Select Subject', 'This includes parts covered by other layers.'],
      ['removeBg', 'Remove Background', 'covered by other layers'], ['enhanceQuality', 'Enhance Quality', 'covered by other layers'],
    ] as const) {
      await cloud(app);
      await pick(app, 'One');
      const win = await open(app, cmd, title);
      await expect(win).toContainText('This layer will be sent to Recraft');
      await expect(win).toContainText(says);
      await ok(win);
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      await idle(app);
      expect(await sent(app)).toEqual(['One']);
      await app.evaluate(() => window.__photopane.run('deselect'));
    }
  });

  test('Select Subject says that covered parts go, not of layers that go as one picture, nor by what lies outside the selection', async ({ app }) => {
    const COVERED = 'This includes parts covered by other layers.';
    await picture(app, 'One', 'Two');
    await app.evaluate(() => window.__photopane.addLayer({ name: 'Over', x: 10, y: 20, width: 20, height: 60, fill: 'rgb(0,0,0)' }));
    await cloud(app);
    const says = async (covered: boolean, ...names: string[]) => {
      await pick(app, ...names);
      const win = await open(app, 'selectSubject', 'Select Subject');
      await expect(win).toContainText('will be sent to Recraft');
      await (covered ? expect(win) : expect(win).not).toContainText(COVERED);
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    };
    await says(true, 'One');
    await says(true, 'One', 'Two');
    await says(false, 'Two');
    await says(false, 'Over');
    await app.evaluate(() => window.__photopane.select({ rect: [40, 25, 25, 40] }));
    await says(false, 'One');
    await app.evaluate(() => window.__photopane.select({ rect: [15, 25, 25, 40] }));
    await says(true, 'One');
    await app.evaluate(() => window.__photopane.run('deselect'));
    // a group, and a clipping mask with its base: one picture, with all that covers in it
    await group(app, 'Folder', 'One', 'Over');
    await says(false, 'Folder');
    await says(true, 'One');
    await setLayer(app, 'Over', { clipped: true });
    await says(false, 'One', 'Over');
    await says(true, 'One');
  });

  test('Select Subject says what goes: this layer, its selected part, or pictures of several layers together', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app);
    const says = async (...texts: string[]) => {
      const win = await open(app, 'selectSubject', 'Select Subject');
      for (const text of texts) await expect(win).toContainText(text);
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    };
    await pick(app, 'One');
    await says('This layer will be sent to Recraft', cost(BG));
    await pick(app, 'One', 'Two');
    await says('2 layers will be sent to Recraft', cost(2 * BG));
    await app.evaluate(() => window.__photopane.select({ rect: [20, 30, 100, 20] }));
    await says('2 layers (only the selected part of each) will be sent to Recraft', cost(2 * BG));
    await pick(app, 'One');
    await says('This layer (only its selected part) will be sent to Recraft', cost(BG));
    await app.evaluate(() => window.__photopane.run('deselect'));
    await group(app, 'Folder', 'One', 'Two');
    await pick(app, 'Folder', 'Three');
    await says('2 images of the selected layers will be sent to Recraft', cost(2 * BG));
    expect(await requests(app)).toEqual([]);
  });

  test('the picture changed behind the window: OK says what is sent and the price anew before anything goes', async ({ app }) => {
    for (const [cmd, title, price] of [['enhanceQuality', 'Enhance Quality', UP], ['removeBg', 'Remove Background', BG], ['selectSubject', 'Select Subject', BG]] as const) {
      await picture(app, 'One', 'Two');
      await cloud(app);
      await pick(app, 'One', 'Two');
      const win = await open(app, cmd, title);
      await expect(win).toContainText(cost(2 * price));
      await app.evaluate(() => {
        const pp = window.__photopane, l = pp.app.doc!.layers.find(x => x.name === 'Two')!;
        l.content.ctx.clearRect(0, 0, 60, 60);
        l.content.markDirty({ x: 0, y: 0, w: 60, h: 60 }); l.touch();
        pp.app.commit('cmd.clear');
      });
      await ok(win);
      await expect(win).toContainText(cost(price));
      await expect(win).toContainText('1 layer will be sent');
      expect(await sent(app)).toEqual([]);
      await ok(win);
      await expect.poll(() => sent(app)).toEqual(['One']);
      await idle(app);
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('Enhance Quality: a layer with nothing to enhance in the selection is neither sent nor in the price', async ({ app }) => {
    await app.evaluate(async fill => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 200, height: 120, background: '#ffffff' });
      // in the selection only pixels too faint to have a colour of their own, opaque ones just outside it
      const w = 200, h = 120, px = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set([224, 32, 32, x >= 40 && x < 104 && y >= 30 && y < 94 ? 20 : 255], (y * w + x) * 4);
      await pp.addLayer({ name: 'One', pixels: px });
      await pp.addLayer({ name: 'Two', fill });
      await pp.select({ rect: [40, 30, 64, 64] });
    }, rgb('Two'));
    await cloud(app);
    await pick(app, 'One', 'Two');
    const win = await open(app, 'enhanceQuality', 'Enhance Quality');
    await expect(win).toContainText(`${cost(UP)} · 1,000 units ($1.00) remaining`);
    await expect(win).toContainText('1 layer (only its selected part) will be sent');
    await ok(win);
    await expect.poll(async () => (await steps(app)).at(-1)).toBe('cmd.enhanceQuality');
    await idle(app);
    expect(await sent(app)).toEqual(['Two']);
    expect(await spent(app)).toEqual([UP, 1]);
  });
});

test.describe('a cloud request fails among others (#12694)', () => {
  test('Enhance Quality: what is ready is applied as one step, and the repeat sends only the layer that failed', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'ok', 'server', 'ok');
    await pick(app, 'One', 'Two', 'Three');
    const before = await steps(app);
    await ok(await open(app, 'enhanceQuality', 'Enhance Quality'));
    // the same window, for the rest alone: what was done, what was not and why, and the price of the one left
    const again = dialog(app, 'Enhance Quality');
    await expect(again).toContainText('Done: 2 of 3. Failed: Two. Recraft: the service isn\'t responding right now — please try again later.');
    await expect(again).toContainText(`${cost(UP)} · 992 units ($0.992) remaining`);
    await expect(again).toContainText('This layer will be sent to Recraft');
    expect(await steps(app)).toEqual([...before, 'cmd.enhanceQuality']);
    expectColor((await look(app, 'One')).color, GREEN, 3);
    expect((await look(app, 'Two')).color).toEqual([...COLORS.Two, 255]);
    expectColor((await look(app, 'Three')).color, GREEN, 3);
    expect(await spent(app)).toEqual([2 * UP, 2]);

    await again.getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(async () => (await steps(app)).length).toBe(before.length + 2);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expectColor((await look(app, 'Two')).color, GREEN, 3);
    expect(await sent(app)).toEqual(['One', 'Two', 'Three', 'Two']);
    expect(await spent(app)).toEqual([3 * UP, 3]);
  });

  test('Remove Background: the offer declined, the command run again by hand takes only the layers that failed', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'ok', 'server', 'moderated');
    await pick(app, 'One', 'Two', 'Three');
    await ok(await open(app, 'removeBg', 'Remove Background'));
    const again = dialog(app, 'Remove Background');
    await expect(again).toContainText('Done: 1 of 3. Failed: Two, Three. Recraft: the service isn\'t responding right now — please try again later. Recraft: the service declined the request due to content moderation.');
    await expect(again).toContainText(cost(2 * BG));
    await again.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect((await steps(app)).at(-1)).toBe('cmd.removeBg');
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Three')).mask]).toEqual([true, false, false]);
    expect(await picked(app)).toEqual(['Two', 'Three']);

    const win = await open(app, 'removeBg', 'Remove Background');
    await expect(win).toContainText(cost(2 * BG));
    await ok(win);
    await expect.poll(async () => (await look(app, 'Two')).mask && (await look(app, 'Three')).mask).toBe(true);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'Three', 'Two', 'Three']);
    expect(await spent(app)).toEqual([3 * BG, 3]);
  });

  test('a repeat that fails too offers the rest once more', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'ok', 'server', 'server', 'ok');
    await pick(app, 'One', 'Two');
    await ok(await open(app, 'removeBg', 'Remove Background'));
    await expect(dialog(app, 'Remove Background')).toContainText('Done: 1 of 2.');
    await dialog(app, 'Remove Background').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect(dialog(app, 'Remove Background')).toContainText('Done: 0 of 1. Failed: Two.');
    await dialog(app, 'Remove Background').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(async () => (await look(app, 'Two')).mask).toBe(true);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await sent(app)).toEqual(['One', 'Two', 'Two', 'Two']);
    expect(await spent(app)).toEqual([2 * BG, 2]);
  });

  test('Select Subject: selected by the layers that are ready, and the repeat adds the rest to that', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'ok', 'server');
    await pick(app, 'One', 'Two');
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    const again = dialog(app, 'Select Subject');
    await expect(again).toContainText('Subject selected on 1 of 2 layers. Failed: Two. Recraft: the service isn\'t responding right now');
    await expect(again).toContainText(cost(BG));
    // the left half of each is its subject
    expect(await selected(app, [X[0] + 10, 50], [X[0] + 50, 50], [X[1] + 10, 50])).toEqual([255, 0, 0]);
    await again.getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(() => selected(app, [X[0] + 10, 50], [X[0] + 50, 50], [X[1] + 10, 50], [X[1] + 50, 50])).toEqual([255, 0, 255, 0]);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'Two']);
    expect(await spent(app)).toEqual([2 * BG, 2]);
  });

  test('a hidden layer a local model failed on is not sent from the window that offers it again', async ({ app }) => {
    await picture(app, 'One', 'Private');
    await setLayer(app, 'Private', { visible: false });
    await app.evaluate(() => { window.__photopane.stubModels({ failRuns: [2] }); });
    await cloud(app);
    await pick(app, 'One', 'Private');
    await ok(await open(app, 'removeBg', 'Remove Background', { label: 'IS-Net' }));
    await dialog(app, 'Model download').locator('.btn.primary').click();
    const again = dialog(app, 'Remove Background');
    await expect(again).toContainText('Done: 1 of 2. Failed: Private.');
    await again.locator('select').selectOption(RECRAFT);
    await expect(again).toContainText('This layer\'s image isn\'t visible on the canvas. Make it visible to send it to Recraft.');
    await expect(again).not.toContainText('Cost');
    await ok(again);
    await expect(toasts(app, 'This layer\'s image isn\'t visible on the canvas.')).toBeVisible();
    await expect(again).toBeVisible();
    await again.locator('select').selectOption({ label: 'IS-Net' });
    await ok(again);
    await expect.poll(async () => (await look(app, 'Private')).mask).toBe(true);
    await idle(app);
    expect(await requests(app)).toEqual([]);
  });

  test('Select Subject: nothing found on the layers that are ready, or none ready again, is said as it is', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'blank', 'server', 'server', 'ok');
    await pick(app, 'One', 'Two');
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    await expect(dialog(app, 'Select Subject')).toContainText('No subject found on 1 of 2 layers. Failed: Two. Recraft:');
    // (not said a second time, of the whole picture)
    await expect(toasts(app, 'No subject could be detected')).toHaveCount(0);
    expect(await selected(app, [20, 50])).toBeNull();
    await dialog(app, 'Select Subject').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect(dialog(app, 'Select Subject')).toContainText('Done: 0 of 1. Failed: Two. Recraft:');
    await dialog(app, 'Select Subject').getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(() => selected(app, [X[0] + 10, 50], [X[1] + 10, 50])).toEqual([0, 255]);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'Two', 'Two']);
  });

  test('another picture opened while the requests run: what is ready goes into its own, and the rest is only said', async ({ app }) => {
    for (const [cmd, title, says] of [['removeBg', 'Remove Background', 'Done: 1 of 2. Failed: Two.'], ['selectSubject', 'Select Subject', 'Subject selected on 1 of 2 layers. Failed: Two.']] as const) {
      await picture(app, 'One', 'Two');
      const own = (await app.evaluate(() => window.__photopane.document())).id;
      await cloud(app, 'wait', 'server');
      await pick(app, 'One', 'Two');
      await ok(await open(app, cmd, title));
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      const other = await app.evaluate(async () => (await window.__photopane.newDocument({ width: 50, height: 50 })).id);
      await go(app);
      // (with no window to say it in, it stays until it is closed)
      await expect(toasts(app, says).getByRole('button', { name: 'Close', exact: true })).toBeVisible();
      await idle(app);
      await expect(app.locator('.dlg')).toHaveCount(0);
      expect(await app.evaluate(() => { const d = window.__photopane.document(); return [d.id, d.selection]; })).toEqual([other, null]);
      expect(await steps(app)).toEqual(['h.new']);
      await app.evaluate(id => window.__photopane.activate(id), own);
      if (cmd === 'removeBg') expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask]).toEqual([true, false]);
      else expect(await selected(app, [X[0] + 10, 50], [X[1] + 10, 50])).toEqual([255, 0]);
    }
  });

  test('Select Subject inside a selection: the repeat looks in the area first selected, not in what was found there', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'server', 'ok');
    await pick(app, 'One', 'Two');
    // the upper part of both layers
    await app.evaluate(() => window.__photopane.select({ rect: [0, 0, 300, 50] }));
    await ok(await open(app, 'selectSubject', 'Select Subject'));
    const again = dialog(app, 'Select Subject');
    await expect(again).toContainText('Subject selected on 1 of 2 layers. Failed: One.');
    await expect(again).toContainText('This layer (only its selected part) will be sent');
    expect(await selected(app, [X[0] + 10, 30], [X[1] + 10, 30], [X[1] + 10, 70])).toEqual([0, 255, 0]);
    await again.getByRole('button', { name: 'Try Again', exact: true }).click();
    await expect.poll(() => selected(app, [X[0] + 10, 30], [X[0] + 10, 70], [X[1] + 10, 30], [X[1] + 10, 70])).toEqual([255, 0, 255, 0]);
    await idle(app);
    expect(await sent(app)).toEqual(['One', 'Two', 'One']);
  });

  test('an error of the account stops the rest at once, and what is ready is applied all the same', async ({ app }) => {
    for (const [outcome, why] of [['credits', 'your account balance there is too low'], ['key', 'the API key was rejected'], ['busy', 'too many requests — wait a minute and try again'], ['offline', 'no answer came from the service']] as const) {
      await picture(app, 'One', 'Two', 'Three');
      await cloud(app, 'ok', outcome);
      await pick(app, 'One', 'Two', 'Three');
      await ok(await open(app, 'enhanceQuality', 'Enhance Quality'));
      const again = dialog(app, 'Enhance Quality');
      await expect(again).toContainText('Done: 1 of 3. Failed: Two, Three. Recraft: ' + why);
      await expect(again).toContainText(cost(2 * UP));
      expect(await sent(app)).toEqual(['One', 'Two']);
      expectColor((await look(app, 'One')).color, GREEN, 3);
      expect((await steps(app)).at(-1)).toBe('cmd.enhanceQuality');
      await again.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('every request refused: an error, nothing changed, nothing charged, no window', async ({ app }) => {
    await picture(app, 'One', 'Two');
    await cloud(app, 'server', 'server');
    await pick(app, 'One', 'Two');
    const before = await steps(app);
    await ok(await open(app, 'removeBg', 'Remove Background'));
    await expect(toasts(app, 'Error: Recraft: the service isn\'t responding right now')).toHaveCount(1);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await steps(app)).toEqual(before);
    expect(await picked(app)).toEqual(['One', 'Two']);
    expect(await spent(app)).toEqual([0, 0]);
  });

  test('an answer charged for that cannot be read is said to be paid, so that trying again is a choice', async ({ app }) => {
    const why = 'the operation was charged, but the returned image couldn\'t be read. If you try again, you\'ll be charged again';
    for (const [cmd, title, engine, service, name, price, how] of [
      ['removeBg', 'Remove Background', RECRAFT, 'recraft', 'Recraft', BG, 'broken'],
      ['removeBg', 'Remove Background', RECRAFT, 'recraft', 'Recraft', BG, 'cut'],
      ['enhanceQuality', 'Enhance Quality', { label: 'Topaz Labs (external API)' }, 'topaz', 'Topaz Labs', 3, 'broken'],
    ] as const) {
      await picture(app, 'One', 'Two');
      await app.evaluate(() => localStorage.removeItem('pp.aiUsage'));
      await standIn(app, ['ok', how], { desktop: service === 'topaz' });
      await pick(app, 'One', 'Two');
      await ok(await open(app, cmd, title, engine));
      const again = dialog(app, title);
      await expect(again).toContainText(`Done: 1 of 2. Failed: Two. ${name}: ${why}.`);
      await expect(again).toContainText(`Cost: ${money(service, price)}`);
      await expect.poll(() => spent(app, service)).toEqual([2 * price, 2]);
      await again.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(app.locator('.dlg')).toHaveCount(0);
    }
  });

  test('every layer failed, each for its own reason: all the reasons are said', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'moderated', 'server', 'credits');
    await pick(app, 'One', 'Two', 'Three');
    await ok(await open(app, 'removeBg', 'Remove Background'));
    await expect(toasts(app, 'Error: Recraft: the service declined the request due to content moderation. Recraft: the service isn\'t responding right now — please try again later. Recraft: your account balance there is too low')).toBeVisible();
    await expect(app.locator('.dlg')).toHaveCount(0);
  });

  test('a long name without spaces is shown whole in the window', async ({ app }) => {
    await picture(app, 'One', 'Two');
    const name = 'IMG_20261216_' + 'holiday_'.repeat(12) + 'final2.jpg';
    await setLayer(app, 'Two', { name });
    await cloud(app, 'ok', 'server');
    await pick(app, 'One', name);
    await ok(await open(app, 'removeBg', 'Remove Background'));
    const text = dialog(app, 'Remove Background').locator('.dlg-text');
    await expect(text).toContainText(name);
    expect(await text.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  });

  test('Cancel applies nothing, as before, though a layer was ready', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await cloud(app, 'ok', 'wait');
    await pick(app, 'One', 'Two', 'Three');
    const before = await steps(app);
    await ok(await open(app, 'enhanceQuality', 'Enhance Quality'));
    await expect.poll(async () => (await requests(app)).length).toBe(2);
    await app.locator('.busy').getByRole('button', { name: 'Cancel', exact: true }).click();
    await go(app);
    await expect(toasts(app, 'Canceled')).toBeVisible();
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    expect(await steps(app)).toEqual(before);
    expect((await look(app, 'One')).color).toEqual([...COLORS.One, 255]);
    expect((await requests(app)).length).toBe(2);
  });

  test('a local model that fails on one layer keeps the others too, and the rest can be tried with another engine', async ({ app }) => {
    await picture(app, 'One', 'Two', 'Three');
    await app.evaluate(() => { window.__photopane.stubModels({ failRuns: [2] }); });
    await cloud(app);
    await pick(app, 'One', 'Two', 'Three');
    await ok(await open(app, 'removeBg', 'Remove Background', { label: 'IS-Net' }));
    await dialog(app, 'Model download').locator('.btn.primary').click();
    const again = dialog(app, 'Remove Background');
    await expect(again).toContainText('Done: 2 of 3. Failed: Two.');
    expect([(await look(app, 'One')).mask, (await look(app, 'Two')).mask, (await look(app, 'Three')).mask]).toEqual([true, false, true]);
    await again.locator('select').selectOption(RECRAFT);
    await expect(again).toContainText(cost(BG));
    await ok(again);
    await expect.poll(async () => (await look(app, 'Two')).mask).toBe(true);
    await idle(app);
    expect(await sent(app)).toEqual(['Two']);
  });
});

test.describe('the memory runs out as the results are put into the document', () => {
  // (Select Subject has one place for all of them, the selection: it is made and then its step)
  for (const [cmd, title, engine, where] of [
    ['enhanceQuality', 'Enhance Quality', 'Recraft (external API)', 'at the second layer'], ['enhanceQuality', 'Enhance Quality', 'Recraft (external API)', 'at the step'], ['enhanceQuality', 'Enhance Quality', 'Real-ESRGAN', 'at the step'],
    ['removeBg', 'Remove Background', 'Recraft (external API)', 'at the second layer'], ['removeBg', 'Remove Background', 'Recraft (external API)', 'at the step'], ['removeBg', 'Remove Background', 'IS-Net', 'at the step'],
    ['selectSubject', 'Select Subject', 'Recraft (external API)', 'at the step'], ['selectSubject', 'Select Subject', 'IS-Net', 'at the step'],
  ] as const) test(`${title}, ${engine}, ${where}: it is said, nothing of it is kept, the document is as it was, and another try goes through`, async ({ app }) => {
    const paid = engine === RECRAFT.label;
    await picture(app, 'One', 'Two', 'Three');
    await app.evaluate(async () => {
      const pp = window.__photopane, d = pp.app.doc!, one = d.layers.find(l => l.name === 'One')!, m = one.addMask(300, 100, 255);
      m.ctx.clearRect(10, 20, 20, 20); m.markDirty(); one.touch();
      await pp.select({ rect: [5, 10, 220, 70] });
      d.guides = { h: [15], v: [60, 130] };
      pp.app.commit('h.select');
    });
    // (the third layer is refused by the service, or by the model)
    if (paid) await cloud(app, 'ok', 'ok', 'server'); else await app.evaluate(() => { window.__photopane.stubModels({ failRuns: [3] }); });
    await pick(app, 'One', 'Two', 'Three');
    await app.evaluate(() => { window.__photopane.app.doc!.dirty = false; });
    const before = await everything(app);
    expect([before.unsaved, before.active[2], before.layers.map(l => !!l.mask), !!before.selection]).toEqual([false, before.layers.slice(1).map(l => l.id), [false, true, false, false], true]);
    const win = await open(app, cmd, title, { label: engine });
    await app.evaluate(where => {
      const d = window.__photopane.app.doc!, h = d.history, [one, two] = ['One', 'Two'].map(n => d.layers.find(l => l.name === n)!), mask = one.mask;
      const fail = () => { throw new RangeError('Array buffer allocation failed'); };
      if (where === 'at the step') { h.push = () => { delete (h as { push?: unknown }).push; fail(); }; return; }
      // Enhance Quality draws on the layer (cleared there by then); Remove Background makes the layer a mask, that of the first is new by then
      const p = CanvasRenderingContext2D.prototype, draw = p.drawImage, make = document.createElement, back = () => { p.drawImage = draw; document.createElement = make; };
      p.drawImage = function (this: CanvasRenderingContext2D, ...a: unknown[]) { if (this.canvas === two.canvas) { back(); fail(); } (draw as (...a: unknown[]) => void).apply(this, a); } as typeof draw;
      document.createElement = function (this: Document, tag: string, o?: ElementCreationOptions) { if (tag === 'canvas' && one.mask && one.mask !== mask) { back(); fail(); } return make.call(this, tag, o); } as typeof make;
    }, where);
    await ok(win);
    if (!paid) await dialog(app, 'Model download').locator('.btn.primary').click();
    // (the reason of the layer refused is said with it)
    const said = toasts(app, paid ? 'Error: Recraft: the operation was charged, but the result couldn\'t be added to the document. If you try again, you\'ll be charged again. Recraft: the service isn\'t responding right now'
      : 'Error: the result couldn\'t be added to the document, which is unchanged. There may not be enough memory. stand-in: the run failed');
    await expect(said).toBeVisible();
    await expect(said.getByRole('button', { name: 'Close', exact: true })).toHaveCount(paid ? 1 : 0);
    await idle(app);
    await expect(app.locator('.dlg')).toHaveCount(0);
    await expect(toasts(app, /^Done/)).toHaveCount(0);
    expect(await everything(app)).toEqual(before);

    await ok(await open(app, cmd, title, { label: engine }));
    await expect.poll(async () => (await steps(app)).length, { timeout: 20_000 }).toBe(before.history.steps.length + 1);
    await idle(app);
    expect([(await steps(app)).at(-1), await picked(app)]).toEqual([cmd === 'selectSubject' ? 'h.select' : `cmd.${cmd}`, ['One', 'Two', 'Three']]);
    if (paid) expect(await spent(app)).toEqual([5 * (cmd === 'enhanceQuality' ? UP : BG), 5]);
  });

  for (const [service, name, price, profile] of [['recraft', 'Recraft', UP, false], ['recraft', 'Recraft', UP, true], ['topaz', 'Topaz Labs', 3, false]] as const)
    test(`Enhance Quality, ${name}, as its answer is ${profile ? 'brought into the document\'s colour profile' : 'scaled back'}: it is said that it was charged for, the document is as it was, and another try goes through`, async ({ app }) => {
      await picture(app, 'One');
      if (profile) await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.setIccProfile(pp.internals.colorspace.makeIcc('p3')); pp.app.commit('cmd.colorProfile'); await pp.settle(); });
      await pick(app, 'One');
      await standIn(app, ['wait'], { desktop: service === 'topaz' });
      const before = await everything(app), begin = async () => ok(await open(app, 'enhanceQuality', 'Enhance Quality', { label: `${name} (external API)` }));
      await begin();
      await expect.poll(async () => (await requests(app)).length).toBe(1);
      await failNextRead(app);
      await go(app);
      await expect(toasts(app, `Error: ${name}: the operation was charged, but the result couldn\'t be added to the document. If you try again, you\'ll be charged again`).getByRole('button', { name: 'Close', exact: true })).toBeVisible();
      await idle(app);
      expect(await everything(app)).toEqual(before);
      await expect.poll(() => spent(app, service)).toEqual([price, 1]);
      await begin();
      await expect.poll(async () => (await steps(app)).at(-1), { timeout: 20_000 }).toBe('cmd.enhanceQuality');
      await idle(app);
    });
});
