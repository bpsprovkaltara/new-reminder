/**
 * Rekaman motion untuk review (bukan uji perilaku). Video selalu disimpan di
 * test-results/motion-recording*\/video.webm dan diunggah CI sebagai artefak
 * `motion-recording`. Ini versi ponsel (390x844);
 * versi desktop ada di motion-recording.spec.ts.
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
  viewport: { width: 390, height: 844 },
  video: { mode: 'on', size: { width: 390, height: 844 } },
});

test.describe('ponsel', () => {
  test('menu navigasi mobile buka dan tutup', async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto('/reminders');
    await expect(pageHeading(page, 'Reminder')).toBeVisible();
    await pause(page);

    const openMenu = page.getByRole('button', { name: 'Buka menu' });
    const menu = page.getByRole('dialog', { name: 'Navigasi' });

    await openMenu.click();
    await expect(menu).toBeVisible();
    await pause(page);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await pause(page);

    // Buka lagi dan pindah halaman dari menu; menu menutup sendiri.
    await openMenu.click();
    await expect(menu).toBeVisible();
    await pause(page);
    await menu.getByRole('link', { name: 'Jadwal', exact: true }).click();
    await expect(pageHeading(page, 'Jadwal (hari aktif)')).toBeVisible();
    await expect(menu).toBeHidden();
    await pause(page);
  });
});
