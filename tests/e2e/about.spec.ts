import { test, expect, dialog } from './helpers';

const SUPPORT_URL = 'https://boosty.to/sokoloff_rv/donate';

test.describe('About PhotoPane', () => {
  test('has a Support button opening the donate page in a new tab and no Close button', async ({ app }) => {
    await app.evaluate(() => window.__photopane.run('about'));
    const dlg = dialog(app, 'About PhotoPane');
    const buttons = dlg.locator('.dlg-foot .btn');
    await expect(buttons).toHaveCount(1);
    const support = buttons.first();
    await expect(support).toHaveText('Support');
    await expect(support).toHaveAttribute('href', SUPPORT_URL);
    await expect(support).toHaveAttribute('target', '_blank');
    await expect(support).toHaveAttribute('rel', 'noopener');

    // Russian label
    await app.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await app.addInitScript(() => { localStorage.setItem('pp.lang', 'ru'); });
    await app.reload();
    await app.waitForFunction(() => !!window.__photopane);
    await app.evaluate(() => window.__photopane.run('about'));
    const ruDlg = dialog(app, 'О программе');
    await expect(ruDlg.locator('.dlg-foot .btn')).toHaveCount(1);
    await expect(ruDlg.locator('.dlg-foot .btn').first()).toHaveText('Поддержать');
  });

  test('in the desktop app, Support opens the page in the external browser via open_support_page', async ({ app }) => {
    await app.evaluate(() => {
      const calls: string[] = [];
      (window as any).__invoked = calls;
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (cmd: string) => { calls.push(cmd); return Promise.resolve(); },
      };
      window.__photopane.run('about');
    });
    const dlg = dialog(app, 'About PhotoPane');
    let popupOpened = false;
    app.on('popup', () => { popupOpened = true; });
    await dlg.locator('.dlg-foot .btn').click();
    await expect.poll(() => app.evaluate(() => (window as any).__invoked)).toEqual(['open_support_page']);
    expect(popupOpened).toBe(false);
  });
});
