import type { PrismaClient } from '@prisma/client';
import type { AutoResendRecord } from '../db/types';

export function normalizeReminderId(value?: string): string {
  if (!value) return 'absen_pagi';
  if (value === 'pagi') return 'absen_pagi';
  if (value === 'sore') return 'absen_sore';
  return value;
}

export async function upsertAutoResend(prisma: PrismaClient, record: AutoResendRecord): Promise<void> {
  const reminderId = normalizeReminderId(record.reminder_id ?? record.type);
  const reminderTitle = record.reminder_title ?? reminderId;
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
      followupCount: record.followup_count,
      maxFollowups: record.max_followups,
      nextRunAt: record.next_run_at,
      name: record.name,
      reminderTitle,
    },
    update: {
      followupCount: record.followup_count,
      maxFollowups: record.max_followups,
      nextRunAt: record.next_run_at,
      name: record.name,
      reminderTitle,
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
    reminder_id: r.reminderId,
    followup_count: r.followupCount,
    max_followups: r.maxFollowups,
    next_run_at: r.nextRunAt,
    name: r.name,
    reminder_title: r.reminderTitle,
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
): Promise<void> {
  const rid = normalizeReminderId(reminderId);
  await prisma.autoResendState.deleteMany({
    where: { phone, date, reminderId: rid },
  });
}

export async function clearForPeriod(
  prisma: PrismaClient,
  phone: string,
  startDate: string,
  endDate: string,
): Promise<void> {
  await prisma.autoResendState.deleteMany({
    where: { phone, date: { gte: startDate, lte: endDate } },
  });
}

export async function deleteAutoResendOlderThan(prisma: PrismaClient, currentDate: string): Promise<void> {
  await prisma.autoResendState.deleteMany({
    where: { date: { lt: currentDate } },
  });
}
