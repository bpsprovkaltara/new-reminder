/**
 * Landing page (halaman masuk): judul dan formulir berdampingan di layar
 * lebar, bertumpuk di ponsel. Tangkapan layar disimpan ke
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
  test('desktop shows the headline beside the form', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');

    const title = page.getByRole('heading', { level: 1 });
    const form = page.getByRole('heading', { name: 'Masuk', exact: true });
    await expect(title).toContainText('balasan yang tercatat');
    await expect(form).toBeVisible();
    await expect(page.getByRole('button', { name: 'Masuk', exact: true })).toBeEnabled();
    await expect(page.getByRole('list', { name: 'Yang dikerjakan New Reminders' })).toBeVisible();
    // Berdampingan: formulir di kanan judul.
    const t = await title.boundingBox();
    const f = await form.boundingBox();
    expect(f!.x).toBeGreaterThan(t!.x + t!.width / 2);

    await settle(page);
    await page.screenshot({ path: `${SHOTS}/01-desktop.png` });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: `${SHOTS}/04-laptop-1280.png` });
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

  test('phone stacks the headline above the form', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/login');

    await expect(page.getByRole('banner').getByText('New Reminders', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Masuk', exact: true })).toBeVisible();
    // Tidak ada gulir ke samping.
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(390);

    await settle(page);
    await page.screenshot({ path: `${SHOTS}/03-ponsel.png`, fullPage: true });
  });
});
