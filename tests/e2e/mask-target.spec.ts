import { test, expect } from './helpers';
import type { Page } from '@playwright/test';

// What is edited (a layer's pixels or its mask) when another layer is taken in the Layers panel.

/** A layer's row in the Layers panel, by its name. */
const row = (app: Page, name: string) => app.locator('.lrow', { has: app.locator('.lrow-name', { hasText: new RegExp(`^${name}$`) }) });
/** The active layer, whether its mask is edited, and which of its row's thumbnails is marked as the one edited. */
const target = (app: Page) => app.evaluate(() => {
  const d = window.__photopane.app.doc!, r = document.querySelector('.lrow.on');
  return { active: d.active!.name, mask: d.editMask, marked: r?.querySelector('.lthumb.target')?.classList.contains('mask') ? 'mask' : r?.querySelector('.lthumb.target') ? 'pixels' : '' };
});

test('a right click on another layer\'s row while a mask is edited leaves the mask, as a click on that row does', async ({ app }) => {
  // A and B, each with a mask
  await app.evaluate(async () => {
    const pp = window.__photopane;
    await pp.newDocument({ width: 60, height: 40 });
    for (const name of ['A', 'B']) {
      const l = await pp.addLayer({ name, fill: '#c00' });
      await pp.setActiveLayer(l.id);
      await pp.run('maskReveal');
    }
  });
  // A's mask edited (a click on its thumbnail)
  const editA = async () => {
    await row(app, 'A').locator('.lthumb.mask').click();
    await expect.poll(() => target(app)).toEqual({ active: 'A', mask: true, marked: 'mask' });
  };
  await editA();
  // a click on B's row: B's pixels
  await row(app, 'B').locator('.lrow-name').click();
  await expect.poll(() => target(app)).toEqual({ active: 'B', mask: false, marked: 'pixels' });

  // a right click there: the same (the click on A's thumbnail also closes the menu)
  await editA();
  await row(app, 'B').click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
  await expect.poll(() => target(app)).toEqual({ active: 'B', mask: false, marked: 'pixels' });
  // and on the row of the layer whose mask is edited, the mask stays, as after a click on it
  await editA();
  await row(app, 'A').click({ button: 'right' });
  await expect(app.locator('.ctx-menu')).toBeVisible();
  await expect.poll(() => target(app)).toEqual({ active: 'A', mask: true, marked: 'mask' });
});
