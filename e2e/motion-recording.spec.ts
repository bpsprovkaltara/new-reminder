/**
 * Rekaman motion untuk review (bukan uji perilaku). Video selalu disimpan di
 * test-results/motion-recording*\/video.webm dan diunggah CI sebagai artefak
 * `motion-recording`. Versi ponsel (390x844) ada di
 * motion-recording-mobile.spec.ts.
 * Jeda ~700ms supaya animasi terlihat. Hanya memakai akun uji dan data seed;
 * tidak menyimpan apa pun.
 */
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { storageStatePath } from './steps';

const PAUSE_MS = 700;

async function pause(page: Page): Promise<void> {
  await page.waitForTimeout(PAUSE_MS);
}

function pageHeading(page: Page, name: string) {
  return page.getByRole('heading', { level: 1, name, exact: true });
}

test.use({
  storageState: storageStatePath('admin@test.local'),
  viewport: { width: 1280, height: 720 },
  video: { mode: 'on', size: { width: 1280, height: 720 } },
});

test.describe('desktop', () => {
  test('navigasi, sidebar, sheet, select, popover, dialog, tab', async ({ page }) => {
    test.setTimeout(90_000);
    const sidebarNav = page.getByRole('navigation', { name: 'Menu' });

    await page.goto('/dashboard');
    await expect(pageHeading(page, 'Ringkasan')).toBeVisible();
    await pause(page);

    // Pindah halaman lewat sidebar: konten fade + naik, sidebar diam.
    await sidebarNav.getByRole('link', { name: 'Pengiriman', exact: true }).click();
    await expect(pageHeading(page, 'Riwayat Pengiriman')).toBeVisible();
    await pause(page);
    await sidebarNav.getByRole('link', { name: 'Jadwal', exact: true }).click();
    await expect(pageHeading(page, 'Jadwal (hari aktif)')).toBeVisible();
    await pause(page);
    await sidebarNav.getByRole('link', { name: 'Reminder', exact: true }).click();
    await expect(pageHeading(page, 'Reminder')).toBeVisible();
    await pause(page);

    // Sidebar ciut lalu buka lagi.
    await page.getByRole('button', { name: 'Tutup sidebar' }).click();
    await pause(page);
    await page.getByRole('button', { name: 'Buka sidebar' }).click();
    await pause(page);

    // Sheet (drawer) + select di dalamnya.
    await page.getByRole('button', { name: 'Buat Reminder' }).click();
    const sheet = page.getByRole('dialog', { name: 'Buat reminder baru' });
    await expect(sheet).toBeVisible();
    await pause(page);
    await sheet.getByRole('combobox', { name: 'Target' }).click();
    await expect(page.getByRole('option', { name: 'Kustom (peserta)' })).toBeVisible();
    await pause(page);
    await page.getByRole('option', { name: 'Kustom (peserta)' }).click();
    await pause(page);
    await sheet.getByRole('button', { name: 'Batal' }).click();
    await expect(sheet).toBeHidden();
    await pause(page);

    // Popover lalu dialog.
    await sidebarNav.getByRole('link', { name: 'Pengguna', exact: true }).click();
    await expect(pageHeading(page, 'Pengguna')).toBeVisible();
    await pause(page);
    await page.getByRole('button', { name: 'Lainnya' }).click();
    await expect(page.getByRole('button', { name: 'Impor CSV' })).toBeVisible();
    await pause(page);
    await page.getByRole('button', { name: 'Impor CSV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Bulk Add Pengguna (CSV)' });
    await expect(dialog).toBeVisible();
    await pause(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await pause(page);

    // Tab.
    await sidebarNav.getByRole('link', { name: 'Pengaturan', exact: true }).click();
    await expect(pageHeading(page, 'Pengaturan')).toBeVisible();
    await pause(page);
    await page.getByRole('tab', { name: 'Sinkronisasi Eksternal' }).click();
    await pause(page);
    await page.getByRole('tab', { name: 'Jadwal & Mute' }).click();
    await pause(page);
  });
});
