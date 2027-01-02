import type { PrismaClient } from '@prisma/client';
import type { AutoResendRecord } from '../db/types';

export function normalizeReminderId(value?: string): string {
  if (!value) return 'absen_pagi';
  if (value === 'pagi') return 'absen_pagi';
  if (value === 'sore') return 'absen_sore';
  return value;
}

export async function upsertAutoResend(prisma: PrismaClient, record: AutoResendRecord): Promise<void> {
  const reminderId = normalizeReminderId(record.reminderId ?? record.type);
  const reminderTitle = record.reminderTitle ?? reminderId;
  await prisma.autoResendState.upsert({
    where: {
      phone_date_reminderId: {
        phone: record.phone,
        date: record.date,
        reminderId,
      },
    },
    create: {
      phone: record.phone,
      date: record.date,
      reminderId,
      followupCount: record.followupCount,
      maxFollowups: record.maxFollowups,
      nextRunAt: record.nextRunAt,
      name: record.name,
      reminderTitle,
      ...(record.botId !== undefined ? { botId: record.botId } : {}),
    },
    update: {
      followupCount: record.followupCount,
      maxFollowups: record.maxFollowups,
      nextRunAt: record.nextRunAt,
      name: record.name,
      reminderTitle,
      ...(record.botId !== undefined ? { botId: record.botId } : {}),
    },
  });
}

export async function listDueAutoResend(prisma: PrismaClient, nowIso: string): Promise<AutoResendRecord[]> {
  const rows = await prisma.autoResendState.findMany({
    where: { nextRunAt: { lte: nowIso } },
  });
  return rows.map((r) => ({
    phone: r.phone,
    date: r.date,
    reminderId: r.reminderId,
    followupCount: r.followupCount,
    maxFollowups: r.maxFollowups,
    nextRunAt: r.nextRunAt,
    name: r.name,
    reminderTitle: r.reminderTitle,
    botId: r.botId ?? null,
  }));
}

export async function tryClaim(
  prisma: PrismaClient,
  phone: string,
  date: string,
  reminderId: string,
  expectedCount: number,
  nextRunAt: string,
): Promise<boolean> {
  const rid = normalizeReminderId(reminderId);
  const result = await prisma.autoResendState.updateMany({
    where: {
      phone,
      date,
      reminderId: rid,
      followupCount: expectedCount,
    },
    data: { nextRunAt },
  });
  return result.count > 0;
}

export async function removeAutoResend(
  prisma: PrismaClient,
  phone: string,
  date: string,
  reminderId: string,
): Promise<number> {
  const rid = normalizeReminderId(reminderId);
  const { count } = await prisma.autoResendState.deleteMany({
    where: { phone, date, reminderId: rid },
  });
  return count;
}

export async function removeAutoResendForReminder(
  prisma: PrismaClient,
  reminderId: string,
): Promise<number> {
  const rid = normalizeReminderId(reminderId);
  const { count } = await prisma.autoResendState.deleteMany({
    where: { reminderId: rid },
  });
  return count;
}

export async function deleteAutoResendOlderThan(prisma: PrismaClient, currentDate: string): Promise<number> {
  const { count } = await prisma.autoResendState.deleteMany({
    where: { date: { lt: currentDate } },
  });
  return count;
}

export async function clearForPeriod(
  prisma: PrismaClient,
  phone: string,
  startDate: string,
  endDate: string,
): Promise<number> {
  const { count } = await prisma.autoResendState.deleteMany({
    where: { phone, date: { gte: startDate, lte: endDate } },
  });
  return count;
}
