/** SEMENTARA: tangkapan layar logo untuk ditinjau, dihapus sebelum PR siap. */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { storageStatePath } from './steps';

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results-logo/logo-${name}.jpg`, type: 'jpeg', quality: 88, animations: 'disabled', caret: 'hide' });
const logo = (page: Page) => page.getByRole('img', { name: 'New Reminders', exact: true });

for (const [device, viewport] of [
  ['laptop', { width: 1440, height: 900 }],
  ['ponsel', { width: 390, height: 844 }],
] as const) {
  test(`tamu ${device}`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, viewport, deviceScaleFactor: 1.5 });
    const page = await context.newPage();
    for (const [name, path] of [['landing', '/'], ['login', '/login']] as const) {
      await page.goto(path);
      await expect(logo(page).first()).toBeVisible();
      await page.waitForTimeout(2000);
      await shot(page, `${name}-${device}`);
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/');
    await expect(logo(page).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await context.close();
  });
}

test('masuk', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    storageState: storageStatePath('admin@test.local'),
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.5,
  });
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect(logo(page).first()).toBeVisible();
  await page.waitForTimeout(2500);
  await shot(page, 'sidebar-laptop');
  await page.getByRole('button', { name: 'Tutup sidebar' }).click();
  await page.waitForTimeout(800);
  await shot(page, 'sidebar-terlipat');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: 'Buka menu' }).click();
  await expect(page.getByRole('dialog', { name: 'Navigasi' })).toBeVisible();
  await page.waitForTimeout(1000);
  await shot(page, 'menu-ponsel');
  await context.close();
});
