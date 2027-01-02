import type { PrismaClient } from '@prisma/client';

export type PendingReminderItem = {
  reminderId: string;
  waMessageId: string | null;
  botId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export async function setPending(
  prisma: PrismaClient,
  phone: string,
  reminderId: string,
  date: string,
  waMessageId?: string | null,
  botId?: string | null,
): Promise<void> {
  const now = new Date();
  await prisma.pendingReminderContext.upsert({
    where: { phone_date_reminderId: { phone, date, reminderId } },
    create: {
      phone,
      date,
      reminderId,
      waMessageId: waMessageId ?? null,
      botId: botId ?? null,
    },
    update: {
      ...(waMessageId !== undefined ? { waMessageId } : {}),
      ...(botId !== undefined ? { botId } : {}),
      updatedAt: now,
    },
  });
}

/**
 * Lists pending reminders for a user on a date ordered LIFO (most recently
 * delivered/updated first) so unquoted natural replies confirm the newest
 * reminder bubble first.
 */
const DEFAULT_BOT_ID = 'bot_default';

export async function listPending(
  prisma: PrismaClient,
  phone: string,
  date: string,
  botId?: string | null,
): Promise<PendingReminderItem[]> {
  const botFilter =
    botId === DEFAULT_BOT_ID
      ? { OR: [{ botId }, { botId: null }] }
      : botId
        ? { botId }
        : {};
  return prisma.pendingReminderContext.findMany({
    where: {
      phone,
      date,
      ...botFilter,
    },
    orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    select: {
      reminderId: true,
      waMessageId: true,
      botId: true,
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
