/**
 * Audit CRUD dasbor (#80): setiap entitas dibuat, dibaca, diubah, dan dihapus
 * lewat UI terhadap DB E2E. Server berjalan dengan role `web`, jadi tidak ada
 * sesi WhatsApp dan tidak ada pesan yang terkirim.
 */
import { PrismaClient } from '@prisma/client';
import { expect, test, type Page } from '@playwright/test';
import { databaseUrl, testDatabaseNames, testServerUrl, worktreeSlug } from '../test/support/test-db';
import { storageStatePath } from './steps';

test.use({ storageState: storageStatePath('admin@test.local') });
test.describe.configure({ mode: 'serial' });

let db: PrismaClient;
test.beforeAll(() => {
  const server = testServerUrl();
  if (!server) throw new Error('TEST_DATABASE_URL wajib tersedia');
  db = new PrismaClient({ datasourceUrl: databaseUrl(server, testDatabaseNames(worktreeSlug(), '_e2e').run) });
});
test.afterAll(async () => {
  await db.$disconnect();
});

/** Dialog konfirmasi yang sedang terbuka (ConfirmDialog BPS). */
function confirmBox(page: Page) {
  return page.locator('[role="alertdialog"], [role="dialog"]').last();
}

function bulkBar(page: Page) {
  return page.getByRole('region', { name: 'Aksi massal' });
}

/** Pilih tanggal ke-`day` di bulan yang sedang tampil pada DatePicker BPS. */
async function pickDay(page: Page, trigger: string, day: number, nextMonth = false) {
  await page.getByRole('button', { name: trigger }).click();
  if (nextMonth) await page.getByRole('button', { name: /next month/i }).click();
  await page.getByRole('grid').getByRole('button', { name: new RegExp(`(^|\\D)${day}(\\D|$)`) }).first().click();
}

test('pengguna: tambah, ubah, nonaktifkan/aktifkan massal, hapus massal', async ({ page }) => {
  const phone = '62800000000501';
  await page.goto('/users');
  await page.getByRole('button', { name: 'Lainnya' }).click();
  await page.getByRole('button', { name: 'Tambah pengguna manual' }).click();
  const create = page.getByRole('dialog', { name: 'Tambah user baru' });
  await create.getByRole('textbox', { name: 'Nomor (tanpa +)' }).fill(phone);
  await create.getByRole('textbox', { name: 'Nama' }).fill('CRUD Satu');
  await create.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: 'CRUD Satu', exact: true })).toBeVisible();

  // Update lewat drawer edit; nomor read-only.
  await page.getByRole('row', { name: /CRUD Satu/ }).getByRole('button', { name: /edit|ubah/i }).click();
  const edit = page.getByRole('dialog');
  await expect(edit.getByRole('textbox', { name: 'Nomor' })).toBeDisabled();
  await edit.getByRole('textbox', { name: 'Nama' }).fill('CRUD Dua');
  await edit.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: 'CRUD Dua', exact: true })).toBeVisible();
  expect((await db.user.findUnique({ where: { phone } }))?.name).toBe('CRUD Dua');

  // Nonaktifkan massal (dengan konfirmasi), lalu aktifkan lagi.
  const row = page.getByRole('row', { name: /CRUD Dua/ });
  await row.getByRole('checkbox').check();
  await bulkBar(page).getByRole('button', { name: 'Nonaktifkan', exact: true }).click();
  await confirmBox(page).getByRole('button', { name: /Nonaktifkan/ }).click();
  await expect.poll(async () => (await db.user.findUnique({ where: { phone } }))?.isActive).toBe(false);
  await expect(bulkBar(page)).toHaveCount(0);
  await page.getByRole('row', { name: /CRUD Dua/ }).getByRole('checkbox').check();
  await bulkBar(page).getByRole('button', { name: 'Aktifkan', exact: true }).click();
  await expect.poll(async () => (await db.user.findUnique({ where: { phone } }))?.isActive).toBe(true);
  await expect(bulkBar(page)).toHaveCount(0);

  // Hapus massal.
  await page.getByRole('row', { name: /CRUD Dua/ }).getByRole('checkbox').check();
  await bulkBar(page).getByRole('button', { name: 'Hapus', exact: true }).click();
  await confirmBox(page).getByRole('button', { name: /Hapus/ }).click();
  await expect.poll(async () => db.user.findUnique({ where: { phone } })).toBeNull();
  await expect(page.getByRole('cell', { name: 'CRUD Dua', exact: true })).toHaveCount(0);
});

test('reminder: buat, ubah, peserta, hapus termasuk Absen Pagi', async ({ page }) => {
  const id = 'crud_audit';
  await page.goto('/reminders');
  await page.getByRole('button', { name: 'Buat Reminder' }).click();
  const create = page.getByRole('dialog', { name: 'Buat reminder baru' });
  await create.getByRole('textbox', { name: 'ID (unik, tanpa spasi)' }).fill(id);
  await create.getByRole('textbox', { name: 'Judul' }).fill('Audit CRUD');
  await create.getByRole('combobox', { name: 'Target' }).click();
  await page.getByRole('option', { name: 'Kustom (peserta)' }).click();
  await create.getByRole('button', { name: /^(Simpan|Buat)/ }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/reminder/${id}`);

  // Update judul.
  await page.getByRole('textbox', { name: 'Judul' }).fill('Audit CRUD Ubah');
  await page.getByRole('button', { name: /^Simpan/ }).first().click();
  await expect.poll(async () => (await db.reminderDefinition.findUnique({ where: { id } }))?.title).toBe('Audit CRUD Ubah');

  // Peserta: tambah satu pengguna, lalu hapus.
  const phone = '62800000000502';
  await db.user.upsert({ where: { phone }, create: { phone, name: 'Peserta Audit' }, update: {} });
  await page.getByRole('tab', { name: 'Peserta' }).click();
  await page.getByRole('textbox', { name: 'Tambah nomor (pisahkan koma/spasi)' }).fill(phone);
  await page.getByRole('button', { name: 'Tambah peserta' }).click();
  await expect.poll(async () => db.reminderParticipant.count({ where: { reminderId: id } })).toBe(1);
  await page.getByRole('row', { name: new RegExp(phone) }).getByRole('button', { name: 'Hapus peserta' }).click();
  await confirmBox(page).getByRole('button', { name: /Hapus|Konfirmasi/ }).click();
  await expect.poll(async () => db.reminderParticipant.count({ where: { reminderId: id } })).toBe(0);
  expect(await db.reminderDefinition.findUnique({ where: { id } })).not.toBeNull();

  // Hapus dari daftar: reminder baru dan Absen Pagi.
  for (const rid of [id, 'absen_pagi']) {
    await page.goto('/reminders');
    await page.getByRole('row', { name: new RegExp(rid) }).getByRole('button', { name: 'Hapus reminder' }).click();
    await confirmBox(page).getByRole('button', { name: /Hapus/ }).click();
    await expect
      .poll(async () => {
        const left = await db.reminderDefinition.findUnique({ where: { id: rid } });
        return left === null || left.deletedAt !== null;
      })
      .toBe(true);
    await expect(page.getByRole('button', { name: rid, exact: true })).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Semua', exact: true }).click();
  await expect(page.getByRole('button', { name: 'absen_pagi', exact: true })).toHaveCount(0);
});

test('mute window: tambah lalu batalkan', async ({ page }) => {
  const phone = '62800000000503';
  await db.user.upsert({ where: { phone }, create: { phone, name: 'Mute Audit' }, update: {} });
  await page.goto('/leaves');
  await page.getByRole('button', { name: 'Tambah mute' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tambah mute window' });
  await dialog.getByRole('textbox', { name: 'Nomor WhatsApp' }).fill(phone);
  await pickDay(page, 'Mulai', 20);
  await pickDay(page, 'Selesai', 22);
  await dialog.getByRole('textbox', { name: 'Alasan' }).fill('Audit CRUD');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: 'Audit CRUD' })).toBeVisible();
  const created = await db.leaveRequest.findFirst({ where: { phone } });
  expect(created?.startDate.slice(8, 10)).toBe('20');
  expect(created?.endDate.slice(8, 10)).toBe('22');

  await page.getByRole('row', { name: /Audit CRUD/ }).getByRole('button', { name: /Batalkan/ }).click();
  await confirmBox(page).getByRole('button', { name: 'Batalkan', exact: true }).click();
  await expect.poll(async () => (await db.leaveRequest.findFirst({ where: { phone } }))?.status).toBe('cancelled');
});

test('hari libur: tambah lalu hapus', async ({ page }) => {
  await page.goto('/holidays');
  await page.getByRole('button', { name: 'Tambah libur' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tambah hari libur' });
  // Daftar hanya menampilkan hari libur mendatang, jadi pakai bulan depan.
  await pickDay(page, 'Tanggal', 15, true);
  await dialog.getByRole('textbox', { name: 'Nama' }).fill('Libur Audit');
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name: 'Libur Audit' })).toBeVisible();
  await expect(page.getByText(/Nasional \d+ · Manual \d+/)).toBeVisible();
  const created = await db.holiday.findFirst({ where: { name: 'Libur Audit' } });
  expect(created?.date.slice(8, 10)).toBe('15');

  await page.getByRole('row', { name: /Libur Audit/ }).getByRole('button', { name: /Hapus/ }).click();
  await confirmBox(page).getByRole('button', { name: /Hapus|Konfirmasi/ }).click();
  await expect.poll(async () => db.holiday.count({ where: { name: 'Libur Audit' } })).toBe(0);
});

test('hari libur: filter Tahun menampilkan tanggal yang sudah lewat', async ({ page }) => {
  // Tahun lalu, supaya tanggalnya sudah lewat juga saat test berjalan pada 1-2 Januari.
  const year = String(new Date().getFullYear() - 1);
  const date = `${year}-01-02`;
  await db.holiday.upsert({
    where: { date },
    create: { date, name: 'Libur Lampau Audit', isNational: false },
    update: { name: 'Libur Lampau Audit' },
  });
  try {
    await page.goto('/holidays');
    await expect(page.getByText(/Nasional \d+ · Manual \d+/)).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Libur Lampau Audit' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('combobox', { name: 'Tahun' }).click();
    await page.getByRole('option', { name: year }).click();
    await expect(page.getByRole('cell', { name: 'Libur Lampau Audit' })).toBeVisible();
  } finally {
    await db.holiday.deleteMany({ where: { date, name: 'Libur Lampau Audit' } });
  }
});

test('API key: buat lalu cabut', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Profil Aplikasi & API Keys' }).click();
  await page.getByRole('button', { name: 'Buat API Key' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').first().fill('Aplikasi Audit');
  await dialog.getByRole('button', { name: /^(Simpan|Buat)/ }).click();
  await expect.poll(async () => db.apiKey.count({ where: { name: 'Aplikasi Audit' } })).toBe(1);
  await expect(page.getByText('Simpan sekarang — hanya ditampilkan sekali')).toBeVisible();
  await expect(page.getByRole('row', { name: /Aplikasi Audit/ })).toBeVisible();

  await page.getByRole('row', { name: /Aplikasi Audit/ }).getByRole('button', { name: /Cabut|Hapus|Revoke/ }).click();
  await confirmBox(page).getByRole('button', { name: /Cabut|Konfirmasi/ }).click();
  await expect
    .poll(async () => {
      const key = await db.apiKey.findFirst({ where: { name: 'Aplikasi Audit' } });
      return key === null || key.revokedAt !== null;
    })
    .toBe(true);
});

test('pengaturan: simpan lalu muat ulang', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Jadwal & Mute' }).click();
  const field = page.getByRole('spinbutton', { name: 'Maksimal durasi mute mandiri (hari)' });
  await field.fill('9');
  await page.getByRole('combobox', { name: 'Kebijakan persetujuan #cuti mandiri' }).click();
  await page.getByRole('option', { name: /admin_approval/ }).click();
  await page.getByRole('button', { name: 'Simpan Kebijakan Mute' }).click();
  await expect(page.getByText(/tersimpan|disimpan/i).first()).toBeVisible();

  await page.reload();
  await page.getByRole('tab', { name: 'Jadwal & Mute' }).click();
  await expect(page.getByRole('spinbutton', { name: 'Maksimal durasi mute mandiri (hari)' })).toHaveValue('9');
  await expect(page.getByRole('combobox', { name: 'Kebijakan persetujuan #cuti mandiri' })).toContainText('admin_approval');
});

test('pengiriman: hanya baca, filter status mengubah URL', async ({ page }) => {
  await page.goto('/deliveries');
  await expect(page.getByRole('heading', { level: 1, name: 'Riwayat Pengiriman' })).toBeVisible();
  await page.getByRole('group', { name: 'Status pengiriman' }).getByRole('button', { name: 'Gagal' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('status') === 'FAILED');
  await expect(page.getByRole('button', { name: 'Reset' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page).toHaveURL((url) => !url.searchParams.has('status'));
  await expect(page.getByRole('button', { name: /Hapus|Edit|Ubah/ })).toHaveCount(0);
});
