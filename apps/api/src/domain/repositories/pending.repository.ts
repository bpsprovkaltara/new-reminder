import type { PrismaClient } from '@prisma/client';

export type PendingReminderItem = {
  reminderId: string;
  waMessageId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export async function setPending(
  prisma: PrismaClient,
  phone: string,
  reminderId: string,
  date: string,
  waMessageId?: string | null,
): Promise<void> {
  const now = new Date();
  await prisma.pendingReminderContext.upsert({
    where: { phone_date_reminderId: { phone, date, reminderId } },
    create: {
      phone,
      date,
      reminderId,
      waMessageId: waMessageId ?? null,
    },
    update: {
      ...(waMessageId !== undefined ? { waMessageId } : {}),
      updatedAt: now,
    },
  });
}

/**
 * Lists pending reminders for a user on a date ordered LIFO (most recently
 * delivered/updated first) so unquoted natural replies confirm the newest
 * reminder bubble first.
 */
export async function listPending(
  prisma: PrismaClient,
  phone: string,
  date: string,
): Promise<PendingReminderItem[]> {
  return prisma.pendingReminderContext.findMany({
    where: { phone, date },
    orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    select: {
      reminderId: true,
      waMessageId: true,
      createdAt: true,
      updatedAt: true,
    },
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

export async function deletePendingOlderThan(
  prisma: PrismaClient,
  currentDate: string,
): Promise<void> {
  await prisma.pendingReminderContext.deleteMany({
    where: { date: { lt: currentDate } },
  });
}
