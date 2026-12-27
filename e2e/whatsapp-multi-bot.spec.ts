import { PrismaClient } from '@prisma/client';
import { expect, test } from '@playwright/test';
import { databaseUrl, testDatabaseNames, testServerUrl, worktreeSlug } from '../test/support/test-db';
import { storageStatePath } from './steps';

test.use({ storageState: storageStatePath('admin@test.local') });

test('multi-bot dashboard flow: pairing status, per-bot verification, reminder sender edit, API key bot assignment, and simulated test send (#129)', async ({
  page,
}) => {
  const server = testServerUrl();
  if (!server) throw new Error('TEST_DATABASE_URL wajib tersedia');
  const prisma = new PrismaClient({
    datasourceUrl: databaseUrl(server, testDatabaseNames(worktreeSlug(), '_e2e').run),
  });

  const run = Date.now();
  const botBId = `bot_e2e_b_${run}`;
  const botBPhone = `62877${String(run).slice(-7)}`;
  const empPhone = `62878${String(run).slice(-7)}`;
  const remId = `e2e_rem_${run}`;

  try {
    await prisma.whatsappBot.upsert({
      where: { id: 'bot_default' },
      create: {
        id: 'bot_default',
        name: 'Bot Utama E2E',
        sessionId: 'default',
        phone: '6280000000001',
        status: 'active',
        pairedAt: new Date(),
      },
      update: { name: 'Bot Utama E2E', phone: '6280000000001', status: 'active' },
    });
    await prisma.whatsappSenderConfig.upsert({
      where: { id: 'default' },
      create: { id: 'default', primaryBotId: 'bot_default' },
      update: { primaryBotId: 'bot_default' },
    });
    await prisma.whatsappBot.create({
      data: {
        id: botBId,
        name: 'Bot Layanan E2E B',
        sessionId: `session_e2e_b_${run}`,
        phone: botBPhone,
        status: 'active',
        pairedAt: new Date(),
      },
    });
    await prisma.user.create({
      data: {
        phone: empPhone,
        name: 'Pegawai E2E MultiBot',
        role: 'user',
        isActive: true,
        contactTrust: 'verified',
        verifiedAt: new Date(),
      },
    });
    await prisma.userBotTrust.createMany({
      data: [
        { phone: empPhone, botId: 'bot_default', contactTrust: 'verified', verifiedAt: new Date() },
        { phone: empPhone, botId: botBId, contactTrust: 'verified', verifiedAt: new Date() },
      ],
    });
    await prisma.reminderDefinition.create({
      data: {
        id: remId,
        scope: 'organization',
        title: 'Reminder E2E MultiBot',
        time: '09:00',
        days: [1, 2, 3, 4, 5],
        messageTemplate: 'Halo {name}, uji multi-bot',
        target: 'custom',
        maxFollowups: 1,
        isActive: true,
        botId: 'bot_default',
      },
    });

    // 1. Settings -> Akun WhatsApp: inspect pairing/account status for both bots.
    await page.goto('/settings');
    const waTab = page.getByRole('tab', { name: /Akun WhatsApp/i });
    await waTab.click();
    await expect(page.getByText('Bot Utama E2E').first()).toBeVisible();
    await expect(page.getByText('Bot Layanan E2E B').first()).toBeVisible();

    // 2. Users -> per-bot verification status & activation link for Bot B.
    await page.goto('/users');
    await expect(page.getByText('https://wa.me/6280000000001?text=Halo')).toBeVisible();
    await page.getByRole('combobox', { name: 'Pilih akun WhatsApp' }).click();
    await page.getByRole('option', { name: /Bot Layanan E2E B/i }).click();
    await expect(page.getByText(`https://wa.me/${botBPhone}?text=Halo`)).toBeVisible();

    // 3. Reminder detail -> switch sender from Bot A to Bot B, save, and queue a simulated test send.
    await page.goto(`/reminder/${remId}`);
    await expect(page.getByRole('heading', { name: new RegExp(`Reminder: ${remId}`, 'i') })).toBeVisible();
    await page.getByRole('combobox', { name: 'Pilih pengirim WhatsApp' }).click();
    await page.getByRole('option', { name: /Bot Layanan E2E B/i }).click();
    await page.getByRole('button', { name: /Simpan perubahan/i }).click();
    await expect(page.getByText('Perubahan disimpan.').first()).toBeVisible();

    const updatedRem = await prisma.reminderDefinition.findUnique({ where: { id: remId } });
    expect(updatedRem?.botId).toBe(botBId);

    // Queue simulated ad-hoc test send from Tes & Diagnostik tab.
    await page.getByRole('tab', { name: /Tes & Diagnostik/i }).click();
    await page.locator('#reminder-test-phone').fill(empPhone);
    await page.getByRole('button', { name: /Kirim tes/i }).click();
    await expect(page.getByText('Tes diantrekan.').first()).toBeVisible();

    const queuedTestDelivery = await prisma.reminderDelivery.findFirst({
      where: { reminderId: remId, phone: empPhone, slotTime: 'test' },
    });
    expect(queuedTestDelivery?.botId).toBe(botBId);

    // 4. Settings -> Profil Aplikasi & API Keys: create an API key assigned to Bot B.
    await page.goto('/settings');
    await page.getByRole('tab', { name: /API Keys/i }).click();
    await page.getByRole('button', { name: /Buat API Key/i }).click();
    await page.locator('#api-key-name').fill(`E2E App B ${run}`);
    await page.getByRole('combobox', { name: 'Pilih pengirim WhatsApp API key' }).click();
    await page.getByRole('option', { name: /Bot Layanan E2E B/i }).click();
    await page.getByRole('button', { name: /^Buat$/ }).click();
    await expect(page.getByText(/Simpan sekarang/i)).toBeVisible();

    const createdKey = await prisma.apiKey.findFirst({
      where: { name: `E2E App B ${run}` },
    });
    expect(createdKey?.botId).toBe(botBId);
  } finally {
    await prisma.reminderDelivery.deleteMany({ where: { reminderId: remId } }).catch(() => {});
    await prisma.reminderDefinition.deleteMany({ where: { id: remId } }).catch(() => {});
    await prisma.apiKey.deleteMany({ where: { name: `E2E App B ${run}` } }).catch(() => {});
    await prisma.userBotTrust.deleteMany({ where: { phone: empPhone } }).catch(() => {});
    await prisma.user.deleteMany({ where: { phone: empPhone } }).catch(() => {});
    await prisma.whatsappBot.deleteMany({ where: { id: botBId } }).catch(() => {});
    await prisma.$disconnect();
  }
});
