/**
 * Smoke matriks peran. Dashboard hanya punya satu peran (AdminUser), jadi
 * "halaman peran lain" diwakili pengunjung tanpa sesi: halaman dashboard
 * apa pun harus mengembalikannya ke /login.
 */
import { expect, test } from '@playwright/test';
import { TEST_PASSWORD } from '../prisma/test-accounts';
import { logIn, storageStatePath } from './steps';

test.describe('admin@test.local', () => {
  test.use({ storageState: storageStatePath('admin@test.local') });

  test('halaman utama dan halaman admin terbuka', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL((url) => url.pathname === '/dashboard');
    await expect(page.getByRole('heading', { level: 1, name: 'Ringkasan' })).toBeVisible();
    await page.goto('/users');
    await expect(page).toHaveURL((url) => url.pathname === '/users');
  });

  test('dashboard menawarkan target reminder yang masih didukung', async ({ page }) => {
    await page.goto('/reminders');
    await expect(page.getByRole('link', { name: 'Tim Kerja' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Buat Reminder' }).click();
    const dialog = page.getByRole('dialog', { name: 'Buat reminder baru' });
    const targetCombobox = dialog.getByRole('combobox', { name: 'Target' });
    await targetCombobox.click();
    await expect(page.getByRole('option')).toHaveText(['Semua user aktif', 'Kustom (peserta)']);
    await page.getByRole('option', { name: 'Kustom (peserta)' }).click();
    await expect(targetCombobox).toHaveText('Kustom (peserta)');
  });
});

test('tanpa sesi: / menampilkan landing page yang menuju /login', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Biar tidak terlewat' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Masuk' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/login');
});

test('tanpa sesi: halaman dashboard dikembalikan ke /login', async ({ page }) => {
  await page.goto('/users');
  await expect(page).toHaveURL((url) => url.pathname === '/login' && url.searchParams.get('redirect') === '/users');
});

test('sandi salah ditolak', async ({ page }) => {
  await logIn(page, 'admin@test.local', `${TEST_PASSWORD}-salah`);
  await expect(page.getByRole('alert')).toHaveText('Email atau password salah. Coba lagi.');
  await expect(page).toHaveURL((url) => url.pathname === '/login');
});
