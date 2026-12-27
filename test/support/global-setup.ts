/**
 * globalSetup project Vitest `integration`: siapkan templat dan DB run
 * worktree ini sekali per run. Tanpa `TEST_DATABASE_URL` (env atau
 * `.env.test`) project integration gagal, bukan skip hijau.
 */
import { PrismaClient } from '@prisma/client';
import { prepareLocalTestDatabase } from './test-db';

export default async function setup(): Promise<void> {
  const url = await prepareLocalTestDatabase();
  if (!url) {
    throw new Error('[test-db] TEST_DATABASE_URL kosong: project integration butuh DB uji (lihat docs/testing.md).');
  }
  // Activate the adopted default bot in the isolated run DB so single-account tests observe a paired primary bot.
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    await prisma.whatsappBot.upsert({
      where: { sessionId: 'default' },
      create: {
        id: 'bot_default',
        name: 'Bot Utama',
        sessionId: 'default',
        phone: '6280000000001',
        status: 'active',
        pairedAt: new Date(),
      },
      update: {
        phone: '6280000000001',
        status: 'active',
        pairedAt: new Date(),
      },
    });
    const bot = await prisma.whatsappBot.findUnique({ where: { sessionId: 'default' }, select: { id: true } });
    if (bot) {
      await prisma.whatsappSenderConfig.upsert({
        where: { id: 'default' },
        create: { id: 'default', primaryBotId: bot.id },
        update: { primaryBotId: bot.id },
      });
    }
  } finally {
    await prisma.$disconnect();
  }
  console.log(`[test-db] ${new URL(url).pathname.slice(1)} siap`);
}
