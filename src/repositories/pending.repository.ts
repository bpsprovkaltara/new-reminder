import type { PrismaClient } from '@prisma/client';

export async function setPending(
  prisma: PrismaClient,
  phone: string,
  reminderId: string,
  date: string,
): Promise<void> {
  await prisma.pendingReminderContext.upsert({
    where: { phone_date_reminderId: { phone, date, reminderId } },
    create: { phone, date, reminderId },
    update: {},
  });
}

export async function listPending(
  prisma: PrismaClient,
  phone: string,
  date: string,
): Promise<Array<{ reminderId: string; createdAt: Date }>> {
  return prisma.pendingReminderContext.findMany({
    where: { phone, date },
    orderBy: { createdAt: 'asc' },
    select: { reminderId: true, createdAt: true },
  });
}

export async function getOldestPending(
  prisma: PrismaClient,
  phone: string,
  date: string,
): Promise<string | null> {
  const row = await prisma.pendingReminderContext.findFirst({
    where: { phone, date },
    orderBy: { createdAt: 'asc' },
    select: { reminderId: true },
  });
  return row?.reminderId ?? null;
}

export async function clearPending(
  prisma: PrismaClient,
  phone: string,
  reminderId: string,
  date: string,
): Promise<void> {
  await prisma.pendingReminderContext.deleteMany({
    where: { phone, date, reminderId },
  });
}

export async function clearPendingForPhoneDate(
  prisma: PrismaClient,
  phone: string,
  date: string,
): Promise<void> {
  await prisma.pendingReminderContext.deleteMany({ where: { phone, date } });
}

export async function clearAllPending(prisma: PrismaClient): Promise<void> {
  await prisma.pendingReminderContext.deleteMany();
}

export async function deletePendingOlderThan(
  prisma: PrismaClient,
  currentDate: string,
): Promise<void> {
  await prisma.pendingReminderContext.deleteMany({
    where: { date: { lt: currentDate } },
  });
}
