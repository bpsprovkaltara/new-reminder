/**
 * Landing page (halaman masuk): panel merek tampil di layar lebar dan
 * tersembunyi di ponsel. Tangkapan layar disimpan ke
 * `test-results/landing-screenshots/` untuk ditinjau dari artefak CI.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const SHOTS = 'test-results/landing-screenshots';

async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  // Animasi masuk selesai dalam 600 ms setelah jeda terlama 320 ms.
  await page.waitForTimeout(1200);
}

test.describe('landing page', () => {
  test('desktop shows the brand panel beside the form', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');

    const brand = page.getByRole('complementary', { name: 'Tentang New Reminders' });
    await expect(brand).toBeVisible();
    await expect(brand.getByRole('heading', { level: 1 })).toContainText('setiap balasan tercatat');
    await expect(page.getByRole('heading', { name: 'Selamat datang' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toBeEnabled();

    await settle(page);
    await page.screenshot({ path: `${SHOTS}/01-desktop.png` });
  });

  test('desktop shows a wrong password as an alert', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await page.getByLabel('Email').fill('contoh@bps.go.id');
    await page.getByLabel('Password').fill('bukan-password-yang-benar');
    await page.getByRole('button', { name: 'Masuk', exact: true }).click();

    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page).toHaveURL(/\/login/);

    await settle(page);
    await page.screenshot({ path: `${SHOTS}/02-desktop-salah-password.png` });
  });

  test('phone hides the brand panel and keeps the logo above the form', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/login');

    await expect(page.getByRole('complementary', { name: 'Tentang New Reminders' })).toBeHidden();
    await expect(page.getByRole('main').getByText('New Reminders', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Selamat datang' })).toBeVisible();

    await settle(page);
    await page.screenshot({ path: `${SHOTS}/03-ponsel.png`, fullPage: true });
  });
});
