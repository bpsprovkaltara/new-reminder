import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { expect, test } from '@playwright/test';
import { databaseUrl, testDatabaseNames, testServerUrl, worktreeSlug } from '../test/support/test-db';
import { storageStatePath } from './steps';

test.use({ storageState: storageStatePath('admin@test.local') });

test('admin membuat pengguna pada database uji', async ({ page }) => {
  const phone = '62800000000456';
  const name = 'Fiktif Verifikasi';
  await page.goto('/users');
  await page.getByRole('button', { name: 'Lainnya' }).click();
  await page.getByRole('button', { name: 'Tambah pengguna manual' }).click();
  const dialog = page.getByRole('dialog', { name: 'Tambah user baru' });
  await dialog.locator('input[type="tel"]').fill(phone);
  await dialog.locator('input').nth(1).fill(name);
  await dialog.getByRole('button', { name: 'Simpan' }).click();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();

  const server = testServerUrl();
  if (!server) throw new Error('TEST_DATABASE_URL wajib tersedia');
  const client = new PrismaClient({ datasourceUrl: databaseUrl(server, testDatabaseNames(worktreeSlug(), '_e2e').run) });
  try {
    const user = await client.user.findUnique({ where: { phone } });
    expect(user?.name).toBe(name);
    const folder = path.resolve('test-results/verify/pengguna');
    await mkdir(folder, { recursive: true });
    await page.screenshot({ path: path.join(folder, 'screenshot.png'), fullPage: true });
    await writeFile(path.join(folder, 'aria.yml'), await page.locator('body').ariaSnapshot());
    await writeFile(path.join(folder, 'db.json'), JSON.stringify({ phone, name: user?.name }, null, 2) + '\n');
  } finally {
    await client.$disconnect();
  }
});
