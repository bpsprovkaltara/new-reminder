import type { PrismaClient } from '@prisma/client';

export async function setPending(
  prisma: PrismaClient,
  phone: string,
  reminderId: string,
  date: string,
): Promise<void> {
  await prisma.pendingReminderContext.upsert({
    where: { phone },
    create: { phone, date, reminderId },
    update: { date, reminderId },
  });
}

export async function getPending(
  prisma: PrismaClient,
  phone: string,
  date: string,
): Promise<string | null> {
  const row = await prisma.pendingReminderContext.findUnique({
    where: { phone },
  });
  if (!row || row.date !== date) return null;
  return row.reminderId;
}

export async function clearPending(prisma: PrismaClient, phone: string, date?: string): Promise<void> {
  if (date) {
    await prisma.pendingReminderContext.deleteMany({ where: { phone, date } });
  } else {
    await prisma.pendingReminderContext.deleteMany({ where: { phone } });
  }
}

export async function clearAllPending(prisma: PrismaClient): Promise<void> {
  await prisma.pendingReminderContext.deleteMany();
}

export async function deletePendingOlderThan(prisma: PrismaClient, currentDate: string): Promise<void> {
  await prisma.pendingReminderContext.deleteMany({
    where: { date: { lt: currentDate } },
  });
}
