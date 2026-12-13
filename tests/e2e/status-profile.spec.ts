import type { Page } from '@playwright/test';
import { test, expect, dialog, quartersFile } from './helpers';

/*
 * The status bar names the working colour profile of the picture shown (ui/statusbar.ts), beside its size: sRGB too
 * (a new document, a picture without a profile of its own, one whose embedded profile is sRGB), and the profile's own
 * name for Display P3, Adobe RGB and others. It follows the tab chosen, Image → Color Profile, its undo and redo, and
 * the active pane in Compare; with no picture it is empty.
 */

const profile = (page: Page) => page.locator('.statusbar .st-profile');
const tab = (page: Page, name: string) => page.locator('.tab', { has: page.locator('.tab-name', { hasText: new RegExp(`^${name}( •)?$`) }) });
const settle = (page: Page) => page.evaluate(() => window.__photopane.settle());

/**
 * A synthetic PSD with an embedded profile ('srgb': the profile named "sRGB IEC61966-2.1"), opened as a file: only a
 * PSD brings its profile into the editor (the browser decodes other formats into sRGB itself).
 */
const openPsd = (page: Page, id: 'srgb' | 'p3' | 'adobe', name: string) => page.evaluate(async ([id, name]) => {
  const pp = window.__photopane, { psd, colorspace } = pp.internals;
  await pp.newDocument({ width: 64, height: 48, background: '#c04020' });
  pp.app.doc!.setIccProfile(colorspace.makeIcc(id as 'srgb' | 'p3' | 'adobe'));
  const bytes = new Uint8Array(psd.docToPsd(pp.app.doc!));
  await pp.closeDocument();
  const d = await pp.openFile(bytes, name);
  return { id: d.id, embedded: !!pp.app.doc!.iccProfile };
}, [id, name] as const);

test('a new document and a picture without a profile are named sRGB', async ({ app }) => {
  await expect(profile(app), 'no picture, no profile').toHaveText('');
  await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120, name: 'New' }));
  await expect(profile(app)).toHaveText('sRGB');

  const png = await quartersFile(app, 80, 60);
  await app.evaluate(b => window.__photopane.openFile(b, 'plain.png'), png);
  await expect(app.locator('.tab.on .tab-name')).toHaveText('plain');
  await expect(profile(app)).toHaveText('sRGB');

  // what the word is, in the tooltip
  await profile(app).hover();
  await expect(app.locator('.pp-tip.on')).toHaveText('Document color profile: sRGB');
});

test('the profile of a PSD is shown by its name, an embedded sRGB profile as plain sRGB, and the tab chosen is followed', async ({ app }) => {
  await app.evaluate(() => window.__photopane.newDocument({ width: 200, height: 120, name: 'Plain' }));
  await expect(profile(app)).toHaveText('sRGB');

  expect((await openPsd(app, 'p3', 'wide.psd')).embedded).toBe(true);
  await expect(profile(app)).toHaveText('Display P3');
  await profile(app).hover();
  await expect(app.locator('.pp-tip.on')).toHaveText('Document color profile: Display P3');

  expect((await openPsd(app, 'adobe', 'print.psd')).embedded).toBe(true);
  await expect(profile(app)).toHaveText('Compatible with Adobe RGB (1998)');

  // the profile kept with the file is "sRGB IEC61966-2.1": the picture works in sRGB, and that is what is said
  expect((await openPsd(app, 'srgb', 'web.psd')).embedded, 'the sRGB profile is kept with the picture').toBe(true);
  await expect(profile(app)).toHaveText('sRGB');

  // the tabs, by real clicks
  for (const [name, shown] of [['wide', 'Display P3'], ['Plain', 'sRGB'], ['print', 'Compatible with Adobe RGB (1998)'], ['web', 'sRGB'], ['wide', 'Display P3']]) {
    await tab(app, name).locator('.tab-name').click();
    await expect(profile(app), `with ${name} shown`).toHaveText(shown);
  }

  // the tab closed: the next one's profile; the empty tab and no picture at all: nothing, and no tooltip
  await app.evaluate(() => window.__photopane.closeDocument());
  await expect(profile(app)).toHaveText(await app.evaluate(() => (window.__photopane.app.doc!.colorProfile ? window.__photopane.app.doc!.colorProfile.name : 'sRGB')));
  await app.locator('.tab-add').click();
  await expect(profile(app), 'the empty tab').toHaveText('');
  await tab(app, 'print').locator('.tab-name').click();
  await expect(profile(app)).toHaveText('Compatible with Adobe RGB (1998)');
  await app.evaluate(() => window.__photopane.closeAll());
  await expect(profile(app), 'the last picture closed').toHaveText('');
  expect(await profile(app).getAttribute('data-tip'), 'no tooltip over the empty place').toBeNull();
  expect(await profile(app).evaluate(e => e.getBoundingClientRect().width), 'the empty place takes no room').toBe(0);
});

test('Image → Color Profile changes the name at once, and undo and redo bring it back', async ({ app }) => {
  await app.evaluate(async () => { const pp = window.__photopane; await pp.newDocument({ width: 120, height: 80, background: '#30a060' }); await pp.run('colorProfile'); });
  const win = dialog(app, 'Color Profile');
  const [convert, assign] = [win.locator('.prof-section').nth(0), win.locator('.prof-section').nth(1)];
  await expect(profile(app)).toHaveText('sRGB');

  await assign.getByRole('button', { name: 'Display P3' }).click();
  await expect(profile(app)).toHaveText('Display P3');
  await expect(win.locator('.dlg-text').first()).toHaveText('Document profile: Display P3');

  await convert.getByRole('button', { name: 'Adobe RGB' }).click();
  await expect(profile(app)).toHaveText('Compatible with Adobe RGB (1998)');

  // (History is held while the window is open: it is closed first)
  await win.locator('.dlg-x').click();
  await expect(app.locator('.dlg')).toHaveCount(0);
  await app.evaluate(() => window.__photopane.undo());
  await expect(profile(app), 'the conversion undone').toHaveText('Display P3');
  await app.evaluate(() => window.__photopane.undo());
  await expect(profile(app), 'the assignment undone').toHaveText('sRGB');
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.run('redo'); await pp.settle(); });
  await expect(profile(app), 'the assignment done again').toHaveText('Display P3');

  await app.evaluate(() => window.__photopane.run('colorProfile'));
  await expect(dialog(app, 'Color Profile').locator('.dlg-text').first()).toHaveText('Document profile: Display P3');
  await dialog(app, 'Color Profile').locator('.prof-section').nth(0).getByRole('button', { name: 'sRGB' }).click();
  await expect(profile(app)).toHaveText('sRGB');
});

test('in Compare the active pane\'s picture is the one named', async ({ app }) => {
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 300, height: 200, name: 'Pair' });
    await pp.run('compare');
  });
  await settle(app);
  await expect(profile(app)).toHaveText('sRGB');
  const pane = async (i: number) => { const b = (await app.locator('.viewport').nth(i).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + 20 }; };
  // the right pane's copy given another profile (as Image → Color Profile assigns it)
  const right = await pane(1);
  await app.mouse.click(right.x, right.y);
  await app.evaluate(async () => {
    const pp = window.__photopane, a = pp.app;
    if (a.viewport !== a.viewportB) throw new Error('the right pane is not the active one');
    a.doc!.setIccProfile(pp.internals.colorspace.makeIcc('p3'));
    a.commit('cmd.colorProfile');
    await pp.settle();
  });
  await expect(profile(app)).toHaveText('Display P3');
  const left = await pane(0);
  await app.mouse.click(left.x, left.y);
  await expect(profile(app), 'the left pane is the active one').toHaveText('sRGB');
  await app.mouse.click(right.x, right.y);
  await expect(profile(app), 'the right pane is the active one').toHaveText('Display P3');
});

test('in a window 1000 pixels wide a long profile name is cut short, given whole in the tooltip, and the hint still fits', async ({ app }) => {
  await app.setViewportSize({ width: 1000, height: 700 });
  const long = 'Studio camera profile, calibrated 2024-05-06 for the daylight lamps, version 4 (matrix)';
  await app.evaluate(async long => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 3000, height: 2000 });
    await pp.setTool('lasso');
    // (a profile under a name longer than any the editor writes itself)
    const d = pp.app.doc!;
    d.setIccProfile(pp.internals.colorspace.makeIcc('p3'));
    d.colorProfile = { ...d.colorProfile!, name: long };
    pp.app.update('status');
    await pp.settle();
  }, long);
  await expect(profile(app)).toHaveText(long);
  const box = await app.evaluate(() => {
    const r = (s: string) => { const e = document.querySelector(s) as HTMLElement; const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, width: b.width, cut: e.scrollWidth > e.clientWidth, text: e.textContent || '' }; };
    const bar = document.querySelector('.statusbar') as HTMLElement;
    return { bar: { ...r('.statusbar'), overflows: bar.scrollWidth > bar.clientWidth }, profile: r('.st-profile'), hint: r('.st-hint'), size: r('.statusbar .st-item') };
  });
  expect(box.profile.cut, 'the name is cut short with an ellipsis').toBe(true);
  expect(box.profile.width).toBeLessThanOrEqual(260);
  expect(box.profile.left, 'after the picture\'s size').toBeGreaterThanOrEqual(box.size.right);
  expect(box.hint.text.length, 'the tool\'s hint is there').toBeGreaterThan(40);
  expect(box.hint.left, 'the hint begins after the profile').toBeGreaterThanOrEqual(box.profile.right);
  expect(box.hint.width, 'the hint has room').toBeGreaterThan(300);
  expect(box.hint.right, 'the hint ends inside the window').toBeLessThanOrEqual(1000);
  expect(box.bar.overflows, 'nothing is pushed out of the status bar').toBe(false);
  await profile(app).hover();
  await expect(app.locator('.pp-tip.on')).toHaveText('Document color profile: ' + long);

  // the longest name the editor writes itself is shown whole
  await app.evaluate(async () => { const pp = window.__photopane; pp.app.doc!.setIccProfile(pp.internals.colorspace.makeIcc('adobe')); pp.app.commit('cmd.colorProfile'); await pp.settle(); });
  await expect(profile(app)).toHaveText('Compatible with Adobe RGB (1998)');
  expect(await profile(app).evaluate(e => e.scrollWidth > e.clientWidth), 'Adobe RGB\'s name is not cut').toBe(false);
});
