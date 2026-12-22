import { test, expect, dialog, memoryFile, waitForWrites, quartersFile, decode, unb64 } from './helpers';
import type { Page } from '@playwright/test';

/**
 * Edit → Settings → Transfer Settings (ui/settingstransfer.ts, io/settingsfile.ts): Export Settings… writes the
 * settings into photopane-settings.json, Import Settings… reads such a file back, says what it replaces, and applies it
 * at once. The cloud API keys go into the file only encrypted with a password, when asked for.
 */

const FILE = 'photopane-settings.json';
const RECRAFT = 'rc-recraft-e2e-0123456789';
const TOPAZ = 'topaz-e2e-abcdef';

const settings = (page: Page) => dialog(page, /^(Settings|Настройки)$/);
const transfer = (page: Page) => settings(page).locator('.prefs-transfer');

async function openSettings(page: Page) {
  await page.evaluate(() => window.__photopane.run('settings'));
  await expect(transfer(page)).toBeVisible();
}

/** Export Settings… pressed, the save window giving a file in memory; the file's JSON once written. */
async function startExport(page: Page) {
  await page.evaluate(() => window.__photopane.savePicker('memory'));
  await transfer(page).locator('button').nth(0).click();
}
async function exported(page: Page): Promise<{ text: string; json: any }> {
  await waitForWrites(page, FILE);
  const f = await memoryFile(page, FILE);
  const text = new TextDecoder().decode(f!.bytes);
  return { text, json: JSON.parse(text) };
}

/** Import Settings… pressed, this file picked in the browser's file picker. */
async function pickForImport(page: Page, text: string, name = FILE) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), transfer(page).locator('button').nth(1).click()]);
  await chooser.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
}
/** The import's question (its window, the last one open). */
const importAsk = (page: Page) => page.locator('.dlg', { has: page.locator('.xfer') }).last();

const appSettings = (page: Page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__photopane.app.settings)));
const keys = (page: Page) => page.evaluate(() => { const ai = window.__photopane.app.settings.ai || {}; return [ai.recraftKey, ai.topazKey]; });
const setKeys = (page: Page, k: [string | undefined, string | undefined]) => page.evaluate(([s, tz]) => {
  const a = window.__photopane.app;
  a.settings.ai = { ...(a.settings.ai || {}), recraftKey: s, topazKey: tz };
  a.saveSettings();
}, k);
const html = (page: Page) => page.evaluate(() => ({ theme: document.documentElement.dataset.theme ?? 'dark', textSize: document.documentElement.dataset.textSize ?? 'normal', lang: document.documentElement.lang }));
const toasts = (page: Page) => page.locator('.toast');

/** A settings file imported through Settings → Transfer Settings, the Settings window closed after it. */
async function importFile(page: Page, file: object) {
  await openSettings(page);
  await pickForImport(page, JSON.stringify(file));
  await importAsk(page).getByRole('button', { name: 'Import' }).click();
  await expect(toasts(page).last()).toHaveText('Settings imported');
  await page.keyboard.press('Escape');
  await expect(settings(page)).toHaveCount(0);
}
/** The picture saved with Save As as `<name>.psd` (in memory): written, with no error. */
async function savePsd(page: Page, name: string) {
  await page.evaluate(() => window.__photopane.savePicker('memory'));
  await page.keyboard.press('Control+Shift+s');
  const save = dialog(page, 'Save As');
  await save.locator('.seg-btn', { hasText: 'PSD' }).click();
  await save.locator('.btn.primary').click();
  await expect.poll(() => page.evaluate(n => window.__photopane.file(n)?.writes ?? 0, `${name}.psd`)).toBe(1);
  expect(await page.locator('.toast.error').count()).toBe(0);
}

test.describe('Transfer Settings', () => {
  test('exported settings come back as they were after they are changed', async ({ app }) => {
    // the settings to carry: a theme and a text size (chosen in the window), a tool's option, an Adjust preset, a crop
    // preset, the batch options, the history steps, a view toggle, recent colours
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      await pp.setTool('brush', { size: 77, hardness: 0.25 });
      a.settings.adjustPresets = [{ name: 'Warm evening', p: { ...a.settings.adjustPresets?.[0]?.p, exposure: 0.4, warmth: 20 } }];
      a.settings.cropPresets = [{ kind: 'px', w: 1234, h: 567, name: 'Banner' }, { kind: 'ratio', w: 5, h: 4 }];
      a.settings.batch = { format: 'webp', quality: 77, long: 1500, resize: true };
      a.settings.historySteps = 60;
      a.settings.rulers = true;
      a.saveSettings();
      localStorage.setItem('pp.recentColors', JSON.stringify(['#123456', '#abcdef']));
    });
    await openSettings(app);
    await settings(app).getByRole('radio', { name: 'Light' }).first().click();
    await settings(app).getByRole('radio', { name: 'Large', exact: true }).click();
    expect(await html(app)).toEqual({ theme: 'light', textSize: 'large', lang: 'en' });

    // no keys: no question, straight to the save window
    await startExport(app);
    const { json } = await exported(app);
    await expect(toasts(app).last()).toHaveText('Settings exported');
    expect(json).toMatchObject({
      app: 'PhotoPane', kind: 'settings', version: 1, interface: { theme: 'light', textSize: 'large', language: 'en' },
      recentColors: ['#123456', '#abcdef'],
      settings: {
        tools: { brush: { size: 77, hardness: 0.25 } }, historySteps: 60, rulers: true,
        adjustPresets: [{ name: 'Warm evening', p: { exposure: 0.4, warmth: 20 } }],
        cropPresets: [{ kind: 'px', w: 1234, h: 567, name: 'Banner' }, { kind: 'ratio', w: 5, h: 4 }],
        batch: { format: 'webp', quality: 77, long: 1500 },
      },
    });
    expect(Date.parse(json.exported)).toBeGreaterThan(Date.now() - 60_000);
    expect(json.appVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(json.apiKeys).toBeUndefined();

    // changed: Reset All Settings (presets stay through it: removed by hand), the language Russian
    await settings(app).getByRole('button', { name: 'Reset All Settings' }).click();
    await dialog(app).getByRole('button', { name: 'Reset' }).click();
    await app.evaluate(() => {
      const a = window.__photopane.app;
      a.settings.adjustPresets = []; a.settings.cropPresets = []; a.saveSettings();
      localStorage.setItem('pp.recentColors', '[]');
    });
    await settings(app).locator('select').first().selectOption('ru');
    expect(await html(app)).toEqual({ theme: 'dark', textSize: 'normal', lang: 'ru' });
    expect((await app.evaluate(() => window.__photopane.tools().find(t => t.id === 'brush')!.options)).size).not.toBe(77);

    // imported: the question says what is replaced, the file's date, and that there are no keys in it
    await pickForImport(app, JSON.stringify(json));
    const ask = importAsk(app);
    await expect(ask.locator('.dlg-title')).toHaveText('Импорт настроек');
    await expect(ask).toContainText('Настройки из файла «photopane-settings.json» заменят нынешние');
    await expect(ask).toContainText('Пресеты и наборы кадрирования из файла добавятся к вашим; одноимённые заменятся.');
    await expect(ask).toContainText(/Файл создан .* в PhotoPane \d/);
    await expect(ask).toContainText('API-ключей в файле нет: нынешние ключи останутся.');
    await ask.getByRole('button', { name: 'Импортировать' }).click();
    await expect(ask).toHaveCount(0);
    // in English again (the language was in the file), applied at once
    await expect(toasts(app).last()).toHaveText('Settings imported');
    expect(await html(app)).toEqual({ theme: 'light', textSize: 'large', lang: 'en' });
    const s = await appSettings(app);
    expect(s.tools.brush).toMatchObject({ size: 77, hardness: 0.25 });
    expect(await app.evaluate(() => window.__photopane.tools().find(t => t.id === 'brush')!.options)).toMatchObject({ size: 77, hardness: 0.25 });
    expect(s.adjustPresets).toEqual([expect.objectContaining({ name: 'Warm evening', p: expect.objectContaining({ exposure: 0.4, warmth: 20 }) })]);
    expect(s.cropPresets).toEqual([{ kind: 'px', w: 1234, h: 567, name: 'Banner' }, { kind: 'ratio', w: 5, h: 4 }]);
    expect(s.batch).toMatchObject({ format: 'webp', quality: 77, long: 1500 });
    expect([s.historySteps, s.rulers]).toEqual([60, true]);
    expect(await app.evaluate(() => JSON.parse(localStorage.getItem('pp.recentColors') || '[]'))).toEqual(['#123456', '#abcdef']);
    // kept as well (a restart reads them): the theme and the text size under their keys, the settings in theirs
    expect(await app.evaluate(() => [localStorage.getItem('pp.theme'), localStorage.getItem('pp.textSize'), localStorage.getItem('pp.lang')])).toEqual(['light', 'large', 'en']);
    expect(JSON.parse(await app.evaluate(() => localStorage.getItem('pp.settings') || '{}')).cropPresets).toHaveLength(2);
    // the Settings window, drawn anew, shows them: in English, Light and Large chosen
    await expect(settings(app).locator('.dlg-title')).toHaveText('Settings');
    await expect(settings(app).getByRole('radio', { name: 'Light' }).first()).toHaveAttribute('aria-checked', 'true');
    await expect(settings(app).getByRole('radio', { name: 'Large', exact: true })).toHaveAttribute('aria-checked', 'true');
    // the brush's options bar shows its size
    await app.evaluate(() => window.__photopane.setTool('brush'));
    await expect(app.locator('.optionsbar input').first()).toHaveValue('77');
  });

  test('without the option the API keys are not in the file, and importing it leaves the keys there are', async ({ app }) => {
    await setKeys(app, [RECRAFT, TOPAZ]);
    await openSettings(app);
    await startExport(app);
    // there are keys: the question, the box unticked, no password fields
    const ask = dialog(app, 'Export Settings');
    await expect(ask).toContainText('Cloud service API keys are left out by default.');
    await expect(ask.locator('input[type=checkbox]')).not.toBeChecked();
    await expect(ask.locator('input[type=password]').first()).toBeHidden();
    await ask.getByRole('button', { name: 'Export' }).click();
    const { text, json } = await exported(app);
    for (const secret of [RECRAFT, TOPAZ, 'recraftKey', 'topazKey']) expect(text).not.toContain(secret);
    expect(json.apiKeys).toBeUndefined();

    // other keys meanwhile: the import keeps them
    await setKeys(app, ['sk-other', undefined]);
    await pickForImport(app, text);
    await expect(importAsk(app)).toContainText('The file has no API keys, so your current keys stay.');
    await expect(importAsk(app).locator('input[type=password]')).toHaveCount(0);
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    expect(await keys(app)).toEqual(['sk-other', undefined]);
  });

  test('with the option the keys are in the file encrypted, and come back with the right password only', async ({ app }) => {
    await setKeys(app, [RECRAFT, TOPAZ]);
    await openSettings(app);
    await startExport(app);
    const ask = dialog(app, 'Export Settings');
    await ask.locator('label.check').click();
    const [pw, again] = [ask.locator('input[type=password]').nth(0), ask.locator('input[type=password]').nth(1)];
    await expect(pw).toBeFocused();
    // too short, then not the same twice: said, and the window stays
    await pw.fill('short');
    await again.fill('short');
    await ask.getByRole('button', { name: 'Export' }).click();
    await expect(ask.locator('.xfer-error')).toHaveText('The password must be at least 8 characters long');
    await pw.fill('correct horse');
    await again.fill('correct horsf');
    await app.keyboard.press('Enter');
    await expect(ask.locator('.xfer-error')).toHaveText('The passwords don\'t match');
    expect(await app.evaluate(f => window.__photopane.file(f), FILE)).toBeNull();
    await again.fill('correct horse');
    await ask.getByRole('button', { name: 'Export' }).click();
    const { text, json } = await exported(app);
    await expect(toasts(app).last()).toHaveText('Settings exported, with the API keys encrypted');
    for (const secret of [RECRAFT, TOPAZ, 'recraftKey', 'topazKey']) expect(text).not.toContain(secret);
    expect(json.apiKeys).toMatchObject({ cipher: 'AES-GCM', kdf: 'PBKDF2-SHA-256', iterations: 600000 });

    // the keys gone and the theme changed: imported with the right password, both come back, and the key fields show it
    await setKeys(app, [undefined, undefined]);
    await settings(app).getByRole('radio', { name: 'Gray' }).click();
    await pickForImport(app, text);
    const imp = importAsk(app);
    await expect(imp).toContainText('The file includes API keys encrypted with a password.');
    await expect(imp.locator('input[type=password]')).toBeFocused();
    await imp.locator('input[type=password]').fill('correct horse');
    await imp.getByRole('button', { name: 'Import' }).click();
    await expect(imp).toHaveCount(0);
    await expect(toasts(app).last()).toHaveText('Settings imported, including the API keys');
    expect(await keys(app)).toEqual([RECRAFT, TOPAZ]);
    expect((await html(app)).theme).toBe('dark');
    await expect(settings(app).locator('[data-service=recraft] .ai-key input')).toHaveValue(RECRAFT);

    // a wrong password: said, the keys there are stay, the rest is imported (the theme)
    await setKeys(app, ['sk-mine', undefined]);
    await settings(app).getByRole('radio', { name: 'Light' }).first().click();
    await pickForImport(app, text);
    await importAsk(app).locator('input[type=password]').fill('wrong password');
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('The password was wrong, so your API keys didn\'t change. The other settings were imported.');
    await expect(toasts(app).last()).toHaveClass(/error/);
    expect(await keys(app)).toEqual(['sk-mine', undefined]);
    expect((await html(app)).theme).toBe('dark');

    // no password typed: the keys there are stay, as said
    await settings(app).getByRole('radio', { name: 'Light' }).first().click();
    await pickForImport(app, text);
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    expect(await keys(app)).toEqual(['sk-mine', undefined]);
    expect((await html(app)).theme).toBe('dark');
  });

  test('a key imported from a file shows its own account\'s balance, not the one of the key it replaced', async ({ app }) => {
    // (the balance was asked for with the old key still in the field, and the new key put there afterwards)
    const OTHER = 'rc-recraft-e2e-other-account';
    const credits: Record<string, number> = { [RECRAFT]: 111, [OTHER]: 222 };
    const asked: string[] = [];
    await app.route('https://external.api.recraft.ai/**', route => {
      const key = (route.request().headers().authorization ?? '').replace('Bearer ', '');
      if (route.request().method() === 'GET') asked.push(key);
      return route.fulfill({ json: { id: 'x', credits: credits[key] ?? 0 }, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    });
    // a file with the other account's key, encrypted
    await setKeys(app, [OTHER, undefined]);
    await openSettings(app);
    await startExport(app);
    const ask = dialog(app, 'Export Settings');
    await ask.locator('label.check').click();
    await ask.locator('input[type=password]').nth(0).fill('correct horse');
    await ask.locator('input[type=password]').nth(1).fill('correct horse');
    await ask.getByRole('button', { name: 'Export' }).click();
    const { text } = await exported(app);
    await app.keyboard.press('Escape');
    await expect(settings(app)).toHaveCount(0);

    // this computer's key, its balance shown
    await setKeys(app, [RECRAFT, undefined]);
    await app.evaluate(() => window.__photopane.run('settings'));
    const balance = settings(app).locator('[data-service=recraft] .ai-balance');
    await balance.scrollIntoViewIfNeeded();
    await expect(balance).toContainText('111');
    await pickForImport(app, text);
    await importAsk(app).locator('input[type=password]').fill('correct horse');
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported, including the API keys');
    await expect(settings(app).locator('[data-service=recraft] .ai-key input')).toHaveValue(OTHER);
    await expect(balance).toContainText('222');
    await app.waitForTimeout(300);
    await expect(balance).toContainText('222');
    expect(asked.at(-1)).toBe(OTHER);
  });

  test('the key of a service that is gone is dropped at start, and never gets into a file', async ({ app }) => {
    const OLD = 'sk-of-a-closed-service';
    const saved = () => app.evaluate(() => localStorage.getItem('pp.settings')!);
    await app.evaluate(OLD => {
      const s = JSON.parse(localStorage.getItem('pp.settings') || '{}');
      localStorage.setItem('pp.settings', JSON.stringify({ ...s, ai: { stabilityKey: OLD, recraftKey: 'rc-mine', upscaleEngine: 'stability', enhanceEngine: 'stability', subjectEngine: 'stability' } }));
    }, OLD);
    expect(await saved()).toContain(OLD);
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    // (from the storage at once, not at the next change of a setting)
    expect(await saved()).not.toContain(OLD);
    expect((await appSettings(app)).ai).toMatchObject({ recraftKey: 'rc-mine' });

    // put back into the running app (by an older version in another tab, say): still not in the file
    await app.evaluate(OLD => { window.__photopane.app.settings.ai.stabilityKey = OLD; }, OLD);
    await openSettings(app);
    await startExport(app);
    await dialog(app, 'Export Settings').getByRole('button', { name: 'Export' }).click();
    const { text } = await exported(app);
    for (const no of [OLD, 'stabilityKey', 'rc-mine', 'recraftKey']) expect(text).not.toContain(no);
  });

  test('a file with a key of a service that is gone and no other: it is not taken, and no keys are said to be imported', async ({ app }) => {
    const apiKeys = await app.evaluate(async () => {
      const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)), text = (s: string) => new TextEncoder().encode(s);
      const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iterations = 10_000;
      const base = await crypto.subtle.importKey('raw', text('correct horse'), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
      const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, text(JSON.stringify({ stabilityKey: 'sk-of-a-closed-service' }))));
      return { cipher: 'AES-GCM', kdf: 'PBKDF2-SHA-256', iterations, salt: b64(salt), iv: b64(iv), data: b64(data) };
    });
    await openSettings(app);
    await pickForImport(app, JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 1, settings: { historySteps: 33 }, apiKeys }));
    await importAsk(app).locator('input[type=password]').fill('correct horse');
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    const s = await appSettings(app);
    expect([s.historySteps, JSON.stringify(s).includes('stabilityKey')]).toEqual([33, false]);
  });

  test('a browser without a save window gets the file as a download', async ({ app }) => {
    await app.evaluate(() => { const a = window.__photopane.app; a.settings.cropPresets = [{ kind: 'ratio', w: 7, h: 5 }]; a.saveSettings(); });
    await openSettings(app);
    await app.evaluate(() => window.__photopane.savePicker('none'));
    await transfer(app).locator('button').nth(0).click();
    await app.waitForFunction(() => window.__photopane.downloads().some(d => d.bytes.length > 0));
    const [d] = await app.evaluate(() => window.__photopane.downloads().map(x => ({ name: x.name, text: new TextDecoder().decode(x.bytes) })));
    expect(d.name).toBe(FILE);
    expect(JSON.parse(d.text)).toMatchObject({ app: 'PhotoPane', kind: 'settings', settings: { cropPresets: [{ kind: 'ratio', w: 7, h: 5 }] } });
  });

  test('an import adds the file\'s presets to this computer\'s: a same-named one is replaced, the others are kept', async ({ app }) => {
    await app.evaluate(() => {
      const a = window.__photopane.app;
      a.settings.adjustPresets = [{ name: 'Shared', p: { exposure: 0.1 } }, { name: 'From file', p: { exposure: 0.2 } }];
      a.settings.cropPresets = [{ kind: 'px', w: 800, h: 600, name: 'Shared crop' }];
      a.saveSettings();
    });
    await openSettings(app);
    await startExport(app);
    const { json } = await exported(app);
    // on this computer meanwhile: its own presets, one with the same name as the file's but other values
    await app.evaluate(() => {
      const a = window.__photopane.app;
      a.settings.adjustPresets = [{ name: 'Mine only', p: { exposure: -0.5 } }, { name: 'Shared', p: { exposure: 0.9 } }];
      a.settings.cropPresets = [{ kind: 'ratio', w: 3, h: 1, name: 'Mine crop' }, { kind: 'px', w: 10, h: 10, name: 'Shared crop' }];
      a.saveSettings();
    });
    await pickForImport(app, JSON.stringify(json));
    await expect(importAsk(app)).toContainText('Presets and crop presets from the file are added to yours; ones with the same name are replaced.');
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    const s = await appSettings(app);
    expect(s.adjustPresets.map((p: any) => [p.name, p.p.exposure])).toEqual([['Mine only', -0.5], ['Shared', 0.1], ['From file', 0.2]]);
    expect(s.cropPresets).toEqual([{ kind: 'ratio', w: 3, h: 1, name: 'Mine crop' }, { kind: 'px', w: 800, h: 600, name: 'Shared crop' }]);
    expect(JSON.parse(await app.evaluate(() => localStorage.getItem('pp.settings') || '{}')).adjustPresets).toHaveLength(3);
  });

  test('two crop presets of one name and different sizes in a file are both imported, the one chosen in Crop still chosen', async ({ app }) => {
    const BANNERS = [{ kind: 'px', w: 1200, h: 600, name: 'Banner' }, { kind: 'px', w: 1080, h: 720, name: 'Banner' }];
    await app.evaluate(async b => {
      const pp = window.__photopane, a = pp.app;
      a.settings.cropPresets = b; a.saveSettings();
      await pp.setTool('crop', { ratio: 'cpx:1200x600:Banner' });
    }, BANNERS);
    await openSettings(app);
    await startExport(app);
    const { json } = await exported(app);
    expect(json.settings.cropPresets).toEqual(BANNERS);
    await app.keyboard.press('Escape');
    // a fresh profile: no presets of its own, Crop at its usual choice
    await app.evaluate(async () => {
      const pp = window.__photopane, a = pp.app;
      a.settings.cropPresets = []; a.saveSettings();
      await pp.setTool('crop', { ratio: '3:2' });
    });
    await importFile(app, json);
    expect((await appSettings(app)).cropPresets).toEqual(BANNERS);
    expect((await app.evaluate(() => window.__photopane.tools().find(t => t.id === 'crop')!.options)).ratio).toBe('cpx:1200x600:Banner');
    // imported again: nothing doubled
    await importFile(app, json);
    expect((await appSettings(app)).cropPresets).toEqual(BANNERS);
  });

  // (the options showed Full HD while the frame stayed square, and Apply stretched the square to 1920 × 1080)
  test('imported while Crop is up, a preset of other proportions gives the frame of them; the same ones keep the frame', async ({ app }) => {
    const fullHd = { app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [], settings: { tools: { crop: { ratio: 'px:1920x1080' } } } };
    const frame = () => app.evaluate(() => window.__photopane.cropFrame());
    await app.evaluate(async q => { await window.__photopane.openFile(q, 'q.png'); }, await quartersFile(app, 1600, 1200));
    await app.evaluate(() => window.__photopane.setTool('crop'));
    await app.locator('select.crop-preset').selectOption('1:1');
    expect(await frame()).toEqual({ x: 200, y: 0, w: 1200, h: 1200 });
    await importFile(app, fullHd);
    expect((await app.evaluate(() => window.__photopane.tool().options)).ratio).toBe('px:1920x1080');
    await expect(app.locator('select.crop-preset')).toHaveValue('px:1920x1080');
    expect(await frame()).toEqual({ x: 0, y: 150, w: 1600, h: 900 });
    // the frame moved, and the same preset imported again: the frame stays where it was put
    await app.evaluate(() => { const c = window.__photopane.app.tool as any; c.rect = { x: 0, y: 100, w: 1600, h: 900 }; });
    await importFile(app, fullHd);
    expect(await frame()).toEqual({ x: 0, y: 100, w: 1600, h: 900 });
    // Apply: the picture is scaled evenly, its white middle square stays square
    await app.locator('.optionsbar').getByRole('button', { name: 'Apply', exact: true }).click();
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.crop');
    const d = await app.evaluate(() => window.__photopane.document());
    expect([d.width, d.height]).toEqual([1920, 1080]);
    const sq = await app.evaluate(() => {
      const p = window.__photopane.pixels();
      let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
      for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
        const o = (y * p.width + x) * 4;
        if (p.data[o] > 240 && p.data[o + 1] > 240 && p.data[o + 2] > 240) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      }
      return { w: x1 - x0 + 1, h: y1 - y0 + 1 };
    });
    expect(Math.abs(sq.w - sq.h) <= 1 && sq.w >= 8 && sq.w <= 11, JSON.stringify(sq)).toBe(true);
  });

  test('a file over 1 MB is refused as not a settings file, and changes nothing', async ({ app }) => {
    await openSettings(app);
    const before = await app.evaluate(() => ({ ...localStorage }));
    const big = { app: 'PhotoPane', kind: 'settings', version: 1, settings: { historySteps: 33, zzz: 'x'.repeat(1024 * 1024) }, interface: {}, recentColors: [] };
    await pickForImport(app, JSON.stringify(big));
    await expect(toasts(app).last()).toHaveText('Couldn\'t read the file: it\'s damaged or isn\'t a PhotoPane settings file.');
    await expect(importAsk(app)).toHaveCount(0);
    expect(await app.evaluate(() => ({ ...localStorage }))).toEqual(before);
    expect((await appSettings(app)).historySteps).toBeUndefined();
  });

  test('settings that would make a file over 1 MB are not exported: said, nothing written, and nothing asked first', async ({ app }) => {
    // (presets merged from two files could make one the import refuses: the backup could not be restored)
    const many = (n: number) => app.evaluate(n => {
      const a = window.__photopane.app;
      a.settings.adjustPresets = Array.from({ length: n }, (_, i) => ({ name: `Preset ${i} ${'x'.repeat(400)}`, p: { exposure: 0.25, contrast: 10 } }));
      a.saveSettings();
    }, n);
    await many(2500);
    await setKeys(app, [RECRAFT, undefined]);
    await openSettings(app);
    await startExport(app);
    await expect(toasts(app).last()).toHaveText('The settings file would be larger than 1 MB and couldn\'t be imported later. Delete the adjustment presets or crop presets you don\'t need and try again.');
    await expect(toasts(app).last()).toHaveClass(/error/);
    // (not asked about the keys, nor where to save)
    await expect(dialog(app, 'Export Settings')).toHaveCount(0);
    expect(await app.evaluate(f => window.__photopane.file(f), FILE)).toBeNull();

    // fewer presets: written, and the file imports back
    await many(1000);
    await startExport(app);
    await dialog(app, 'Export Settings').getByRole('button', { name: 'Export' }).click();
    const { text } = await exported(app);
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(1024 * 1024);
    await pickForImport(app, text);
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    expect((await appSettings(app)).adjustPresets).toHaveLength(1000);
  });

  test('settings the storage refuses are not applied, and the import says so instead of reporting success', async ({ app }) => {
    await app.evaluate(() => { const a = window.__photopane.app; a.settings.rulers = false; a.saveSettings(); });
    await openSettings(app);
    const before = await app.evaluate(() => ({ ...localStorage }));
    // (the storage full: what writes the settings is refused, as when they exceed its quota)
    await app.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
        if (k === 'pp.settings') throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        return set.call(this, k, v);
      };
    });
    const file = { app: 'PhotoPane', kind: 'settings', version: 1, settings: { rulers: true, historySteps: 33 }, interface: { theme: 'light' }, recentColors: ['#010203'] };
    await pickForImport(app, JSON.stringify(file));
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Couldn\'t import the settings: there isn\'t enough room for them in the app\'s storage. Nothing was changed.');
    await expect(toasts(app).last()).toHaveClass(/error/);
    const s = await appSettings(app);
    expect([s.rulers, s.historySteps]).toEqual([false, undefined]);
    expect((await html(app)).theme).toBe('dark');
    expect(await app.evaluate(() => ({ ...localStorage }))).toEqual(before);
  });

  test('while the password is checked the window says so, and a file asking for too many rounds is refused', async ({ app }) => {
    await setKeys(app, [RECRAFT, undefined]);
    await openSettings(app);
    await startExport(app);
    const ask = dialog(app, 'Export Settings');
    await ask.locator('label.check').click();
    await ask.locator('input[type=password]').nth(0).fill('correct horse');
    await ask.locator('input[type=password]').nth(1).fill('correct horse');
    await ask.getByRole('button', { name: 'Export' }).click();
    const { json } = await exported(app);
    await setKeys(app, ['sk-mine', undefined]);
    // (the most rounds a file may ask for: the right password still opens nothing, the key was made with fewer)
    const slow = { ...json, apiKeys: { ...json.apiKeys, iterations: 2_000_000 } };
    await pickForImport(app, JSON.stringify(slow));
    await importAsk(app).locator('input[type=password]').fill('correct horse');
    const ok = importAsk(app).locator('.dlg-foot .btn.primary');
    await ok.click();
    await expect(ok).toHaveText('Checking password…');
    await expect(ok).toBeDisabled();
    await expect(toasts(app).last()).toHaveText('The password was wrong, so your API keys didn\'t change. The other settings were imported.', { timeout: 30_000 });
    expect(await keys(app)).toEqual(['sk-mine', undefined]);
    // one round more than that: refused at once
    await pickForImport(app, JSON.stringify({ ...json, apiKeys: { ...json.apiKeys, iterations: 2_000_001 } }));
    await importAsk(app).locator('input[type=password]').fill('correct horse');
    const t0 = Date.now();
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(importAsk(app)).toHaveCount(0);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(await keys(app)).toEqual(['sk-mine', undefined]);
  });

  test('a broken, foreign or newer file is refused with a message and changes nothing', async ({ app }) => {
    await app.evaluate(() => { const a = window.__photopane.app; a.settings.cropPresets = [{ kind: 'ratio', w: 3, h: 2 }]; a.settings.rulers = true; a.saveSettings(); });
    await openSettings(app);
    const before = await app.evaluate(() => ({ ...localStorage }));
    const cases: [string, string][] = [
      ['{ "app": "PhotoPane", "kind": "settings", "version": 1, "settings": {', 'Couldn\'t read the file: it\'s damaged or isn\'t a PhotoPane settings file.'],
      [JSON.stringify({ name: 'some-package', version: '1.0.0' }), 'This isn\'t a PhotoPane settings file.'],
      [JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 99, settings: {} }), 'This settings file is from a newer version of PhotoPane. Update the app to import it.'],
    ];
    for (const [text, message] of cases) {
      await pickForImport(app, text, 'settings.json');
      await expect(toasts(app).last()).toHaveText(message);
      await expect(importAsk(app)).toHaveCount(0);
    }
    expect(await app.evaluate(() => ({ ...localStorage }))).toEqual(before);
  });

  test('a damaged value in a file is left out, the rest imported, and the app goes on working', async ({ app }) => {
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, exported: new Date().toISOString(), appVersion: '0.9.2',
      interface: { theme: 'neon', textSize: 'large', language: 'xx' }, recentColors: ['nope', '#00ff00'],
      settings: {
        tools: { brush: { size: 'huge', hardness: 0.5 } }, historySteps: 'all', rulers: 'yes', checker: 'dark',
        cropPresets: [{ kind: 'px', w: -1, h: 5 }, { kind: 'px', w: 640, h: 480 }], fg: { r: 'x' }, bg: { r: 1, g: 2, b: 3 },
        ai: { recraftKey: 'sk-planted' },
      },
    };
    await openSettings(app);
    await pickForImport(app, JSON.stringify(file));
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    const s = await appSettings(app);
    expect(s.tools.brush).toMatchObject({ hardness: 0.5 });
    expect(typeof s.tools.brush.size).toBe('number');
    expect([s.historySteps, s.rulers, s.checker]).toEqual([undefined, undefined, 'dark']);
    expect(s.cropPresets).toEqual([{ kind: 'px', w: 640, h: 480 }]);
    expect([s.fg, s.bg]).toEqual([{ r: 0, g: 0, b: 0 }, { r: 1, g: 2, b: 3 }]);
    // (a key in the open part of a file is never taken)
    expect(s.ai?.recraftKey).toBeUndefined();
    expect(await html(app)).toEqual({ theme: 'dark', textSize: 'large', lang: 'en' });
    // still working: a picture made and drawn on
    await app.evaluate(async () => { await window.__photopane.newDocument({ width: 100, height: 80 }); });
    expect(await app.evaluate(() => window.__photopane.app.docs.length)).toBe(1);
  });

  test('an Adjust preset value beyond its slider in a file is left out: the batch does not write black pictures', async ({ app }) => {
    // (exposure −1000 is accepted as a number, and Batch Processing, which shows no preview, turned every picture
    // black, over the originals with "Replace originals")
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [],
      settings: { adjustPresets: [{ name: 'Dark', p: { exposure: -1000, contrast: 20, saturation: 1e9 } }, { name: 'Ok', p: { exposure: -5, hue: 180 } }] },
    };
    await importFile(app, file);
    const presets = (await appSettings(app)).adjustPresets;
    expect(presets.map((p: any) => [p.name, p.p.exposure, p.p.contrast, p.p.saturation, p.p.hue])).toEqual([['Dark', 0, 20, 0, 0], ['Ok', -5, 0, 0, 180]]);
    const src = await quartersFile(app, 80, 60);
    const out = await app.evaluate(async b => {
      const pp = window.__photopane, { processImage, BATCH_DEFAULTS } = pp.internals.batch;
      const r = await processImage(pp.bytes(b), 'photo.png', { ...BATCH_DEFAULTS, resize: false, adjust: 'Dark' });
      return pp.base64(r.data);
    }, src);
    // the preset's own contrast only: the red quarter stays red
    const d = await decode(app, unb64(out), [[10, 10]]);
    expect(d.colors[0][0] > 180 && d.colors[0][1] < 60, `red quarter: ${d.colors[0]}`).toBe(true);
  });

  test('a crop size below nothing in a file is left out: Crop keeps its 3 : 2 and does not cut the picture to a strip', async ({ app }) => {
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [],
      settings: { tools: { crop: { ratio: 'custom', customKind: 'ratio', customW: -3, customH: 2 }, brush: { size: 1e6 } } },
    };
    await openSettings(app);
    await pickForImport(app, JSON.stringify(file));
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    await app.keyboard.press('Escape');
    await expect(settings(app)).toHaveCount(0);
    await app.evaluate(async () => { await window.__photopane.newDocument({ width: 900, height: 400 }); });
    await app.evaluate(() => window.__photopane.setTool('crop'));
    expect((await app.evaluate(() => window.__photopane.tool().options))).toMatchObject({ ratio: 'custom', customW: 3, customH: 2 });
    // the largest 3 : 2 frame in the middle of the picture, not a line below it
    expect(await app.evaluate(() => window.__photopane.cropFrame())).toEqual({ x: 150, y: 0, w: 600, h: 400 });
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.crop');
    const d = await app.evaluate(() => window.__photopane.document());
    expect([d.width, d.height]).toEqual([600, 400]);
    // (a brush of a million pixels is left out too)
    expect((await appSettings(app)).tools.brush.size).toBe(30);
  });

  test('a crop size in pixels that is not whole in a file is left out: Crop keeps its 3 : 2 and the picture saves as PSD', async ({ app }) => {
    // (640.5 × 0.5 px made the picture 640.5 × 0.5, and Save As PSD failed until Undo)
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [],
      settings: {
        tools: { crop: { ratio: 'custom', customKind: 'px', customW: 640.5, customH: 0.5 } },
        cropPresets: [
          { kind: 'px', w: 640.5, h: 480.5, name: 'typo' }, { kind: 'px', w: 0.4, h: 0.4 }, { kind: 'ratio', w: 0.0001, h: 1000 },
          { kind: 'px', w: 640, h: 480, name: 'VGA' },
        ],
      },
    };
    await importFile(app, file);
    expect((await appSettings(app)).cropPresets).toEqual([{ kind: 'px', w: 640, h: 480, name: 'VGA' }]);
    await app.evaluate(async () => { await window.__photopane.newDocument({ width: 900, height: 400, name: 'Cut' }); });
    await app.evaluate(() => window.__photopane.setTool('crop'));
    expect((await app.evaluate(() => window.__photopane.tool().options))).toMatchObject({ ratio: 'custom', customKind: 'ratio', customW: 3, customH: 2 });
    expect(await app.evaluate(() => window.__photopane.cropFrame())).toEqual({ x: 150, y: 0, w: 600, h: 400 });
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.crop');
    const d = await app.evaluate(() => window.__photopane.document());
    expect([d.width, d.height]).toEqual([600, 400]);
    await savePsd(app, 'Cut');
  });

  test('a ratio preset beyond what the options bar takes in a file is left out: Crop does not start with a 1 px strip', async ({ app }) => {
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [],
      settings: { tools: { crop: { ratio: 'cr:0.0001:1000:' } }, cropPresets: [{ kind: 'ratio', w: 0.0001, h: 1000 }] },
    };
    await importFile(app, file);
    expect((await appSettings(app)).cropPresets ?? []).toEqual([]);
    await app.evaluate(async () => { await window.__photopane.newDocument({ width: 900, height: 400 }); });
    await app.evaluate(() => window.__photopane.setTool('crop'));
    // (no such preset: the frame is the whole picture, not 1 × 400 in its middle)
    expect(await app.evaluate(() => window.__photopane.cropFrame())).toEqual({ x: 0, y: 0, w: 900, h: 400 });
  });

  test('a crop size in pixels that is not whole, already stored, still crops to whole pixels that save as PSD', async ({ app }) => {
    // (kept from before the import checked it: the crop rounds the size, at least 1 px)
    await app.evaluate(async () => { await window.__photopane.newDocument({ width: 900, height: 400, name: 'Strip' }); });
    await app.evaluate(() => window.__photopane.setTool('crop', { ratio: 'custom', customKind: 'px', customW: 640.5, customH: 0.4 }));
    await app.keyboard.press('Enter');
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('tool.crop');
    const d = await app.evaluate(() => window.__photopane.document());
    expect([d.width, d.height]).toEqual([641, 1]);
    await savePsd(app, 'Strip');
  });

  test('a filter\'s parameters damaged in a file fall back to the filter\'s own: Pixelate still pixelates and erases nothing', async ({ app }) => {
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [],
      settings: { gpu: false, filters: { pixelate: { cell: '16 px' }, gradmap: { preset: 99, strength: 'all', dark: [1, 2], nested: { x: 1 } } } },
    };
    await openSettings(app);
    await pickForImport(app, JSON.stringify(file));
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    await app.keyboard.press('Escape');
    await expect(settings(app)).toHaveCount(0);
    // a 64 × 32 opaque picture: left half red, right half blue
    const id = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 64, height: 32 });
      const px = new Uint8ClampedArray(64 * 32 * 4);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) px.set(x < 32 ? [220, 30, 30, 255] : [30, 30, 220, 255], (y * 64 + x) * 4);
      return (await pp.addLayer({ name: 'P', width: 64, height: 32, pixels: px })).id;
    });
    await app.evaluate(() => window.__photopane.run('pixelate'));
    const win = dialog(app, 'Pixelate');
    await expect(win).toBeVisible();
    // the slider shows the default cell, 16 px
    expect.soft(await win.locator('input.range').first().inputValue()).toBe('16');
    await win.locator('.btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.pixelate');
    const alpha = await app.evaluate(id => { const d = window.__photopane.pixels({ layer: id }).data; let min = 255; for (let i = 3; i < d.length; i += 4) min = Math.min(min, d[i]); return min; }, id);
    expect(alpha).toBe(255);
    // and what is kept is the filter's own value now
    expect((await appSettings(app)).filters.pixelate).toEqual({ cell: 16 });
    // Gradient Map opens with its own preset and strength (a preset that does not exist would break it)
    await app.evaluate(() => window.__photopane.run('gradientMap'));
    await expect(dialog(app, 'Gradient Map')).toBeVisible();
    expect((await appSettings(app)).filters.gradmap).toEqual({ preset: 0, strength: 100, dark: [20, 30, 80], light: [255, 200, 120], custom: false });
  });

  test('Apply Image\'s values damaged in a file fall back to its own: the layer is not turned black', async ({ app }) => {
    const file = {
      app: 'PhotoPane', kind: 'settings', version: 1, interface: {}, recentColors: [],
      settings: { gpu: false, applyImageLast: { opacity: 'full', scale: 7, offset: '1', channel: 'x', mode: 'normal', invert: 'yes' } },
    };
    await openSettings(app);
    await pickForImport(app, JSON.stringify(file));
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    await app.keyboard.press('Escape');
    await expect(settings(app)).toHaveCount(0);
    const id = await app.evaluate(async () => {
      const pp = window.__photopane;
      await pp.newDocument({ width: 40, height: 30 });
      const px = new Uint8ClampedArray(40 * 30 * 4);
      for (let i = 0; i < px.length; i += 4) px.set([204, 136, 68, 255], i);
      return (await pp.addLayer({ name: 'P', width: 40, height: 30, pixels: px })).id;
    });
    await app.evaluate(() => window.__photopane.run('applyImage'));
    const win = dialog(app, 'Apply Image');
    await expect(win).toBeVisible();
    // the Opacity field shows the window's own 100 %, not "NaN"
    await expect.soft(win.locator('input.slider-val').first()).toHaveValue('100%');
    // the merged picture blended Normal at 100 % onto the layer it is made of: the layer as it was
    await win.locator('.btn.primary').click();
    await expect.poll(() => app.evaluate(() => window.__photopane.history().steps.at(-1))).toBe('cmd.applyImage');
    const px = await app.evaluate(id => Array.from(window.__photopane.pixels({ layer: id }).data.slice(0, 4)), id);
    for (const [i, v] of [204, 136, 68, 255].entries()) expect(Math.abs(px[i] - v)).toBeLessThanOrEqual(2);
    expect((await appSettings(app)).applyImageLast).toEqual({ channel: 'rgb', invert: false, mode: 'normal', opacity: 1, scale: 1, offset: 0, preserveTransparency: true });
  });

  test('in the desktop app a huge file is refused having read no more than one byte over the limit', async ({ app }) => {
    // the desktop app stood in for: its open window picks a file of `size` bytes (4 GB, then a small settings file);
    // the file is read through an open handle, a piece at a time, and what is read is counted
    const desktop = (size: number, text = '') => app.evaluate(({ size, text }) => {
      const w = window as any, body = new TextEncoder().encode(text);
      w.__log = { read: 0, readFile: 0, closed: 0 };
      let pos = 0;
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
        transformCallback: () => 0,
        invoke: async (cmd: string, args: { len?: number }) => {
          if (cmd === 'plugin:dialog|open') return 'C:/Users/u/settings.json';
          if (cmd === 'plugin:fs|open') { pos = 0; return 7; }
          if (cmd === 'plugin:fs|read') {
            const n = Math.max(0, Math.min(args.len!, 256 * 1024, size - pos));
            const out = new Uint8Array(n + 8);
            for (let i = 0; i < n; i++) out[i] = body.length ? body[pos + i] : 32;
            new DataView(out.buffer).setBigUint64(n, BigInt(n));
            pos += n; w.__log.read += n;
            return out.buffer;
          }
          if (cmd === 'plugin:fs|read_file') { w.__log.readFile++; throw new Error('the whole file was asked for'); }
          if (cmd === 'plugin:resources|close') { w.__log.closed++; return undefined; }
          return undefined;
        },
      };
    }, { size, text });
    const log = () => app.evaluate(() => (window as any).__log as { read: number; readFile: number; closed: number });
    await openSettings(app);
    await desktop(4 * 1024 ** 3);
    await transfer(app).locator('button').nth(1).click();
    await expect(toasts(app).last()).toHaveText('Couldn\'t read the file: it\'s damaged or isn\'t a PhotoPane settings file.');
    expect(await log()).toEqual({ read: 1024 * 1024 + 1, readFile: 0, closed: 1 });
    await expect(importAsk(app)).toHaveCount(0);
    // a settings file is read whole, and imported
    const small = JSON.stringify({ app: 'PhotoPane', kind: 'settings', version: 1, settings: { historySteps: 33 }, interface: {}, recentColors: [] });
    await desktop(small.length, small);
    await transfer(app).locator('button').nth(1).click();
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect.poll(async () => (await appSettings(app)).historySteps).toBe(33);
    expect(await log()).toEqual({ read: small.length, readFile: 0, closed: 1 });
  });
});

test.describe('Transfer Settings without encryption in the system', () => {
  test.beforeEach(async ({ page }) => {
    // (a web view without WebCrypto's subtle, as an old system's may be)
    await page.addInitScript(() => { Object.defineProperty(Crypto.prototype, 'subtle', { get: () => undefined, configurable: true }); });
  });

  test('export says the keys will not be in the file and leaves them out; import says a file\'s keys cannot be read', async ({ app }) => {
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    expect(await app.evaluate(() => !!crypto.subtle)).toBe(false);
    await setKeys(app, [RECRAFT, TOPAZ]);
    await openSettings(app);
    await startExport(app);
    const ask = dialog(app, 'Export Settings');
    await expect(ask).toContainText('Encryption isn\'t available on this version of the system, so API keys won\'t be included in the file.');
    await expect(ask.locator('input')).toHaveCount(0);
    await ask.getByRole('button', { name: 'Export' }).click();
    const { text } = await exported(app);
    await expect(toasts(app).last()).toHaveText('Settings exported');
    for (const secret of [RECRAFT, TOPAZ, 'apiKeys']) expect(text).not.toContain(secret);

    // a file with encrypted keys (made elsewhere): no password field, the reason said, the keys there are kept
    const withKeys = { ...JSON.parse(text), apiKeys: { cipher: 'AES-GCM', kdf: 'PBKDF2-SHA-256', iterations: 600000, salt: 'AAAAAAAAAAAAAAAAAAAAAA==', iv: 'AAAAAAAAAAAAAAAA', data: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAA' } };
    await setKeys(app, ['sk-mine', undefined]);
    await pickForImport(app, JSON.stringify(withKeys));
    await expect(importAsk(app)).toContainText('encryption isn\'t available on this version of the system, so they can\'t be read. Your current keys stay.');
    await expect(importAsk(app).locator('input[type=password]')).toHaveCount(0);
    await importAsk(app).getByRole('button', { name: 'Import' }).click();
    await expect(toasts(app).last()).toHaveText('Settings imported');
    expect(await keys(app)).toEqual(['sk-mine', undefined]);
  });
});
