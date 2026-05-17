import type { PrismaClient } from '@prisma/client';
import type { AttendanceLogRecord, ReminderCompletionRecord, ReminderDefinition, ReminderType } from '../db/types';

function jsonToString(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? []);
}

export function mapReminderDefinition(row: {
  id: string;
  title: string;
  time: string;
  days: unknown;
  messageTemplate: string;
  target: string;
  teamId?: string | null;
  maxFollowups: number;
  isActive: boolean;
}): ReminderDefinition {
  return {
    id: row.id,
    title: row.title,
    time: row.time,
    days: jsonToString(row.days),
    message_template: row.messageTemplate,
    target: row.target,
    team_id: row.teamId ?? null,
    max_followups: row.maxFollowups,
    is_active: row.isActive,
  };
}

export async function listDefinitions(
  prisma: PrismaClient,
  includeInactive: boolean,
): Promise<ReminderDefinition[]> {
  const rows = await prisma.reminderDefinition.findMany({
    where: includeInactive ? undefined : { isActive: true },
    orderBy: [{ time: 'asc' }, { id: 'asc' }],
  });
  return rows.map(mapReminderDefinition);
}

export async function findDefinitionById(
  prisma: PrismaClient,
  id: string,
): Promise<ReminderDefinition | null> {
  const row = await prisma.reminderDefinition.findUnique({ where: { id } });
  return row ? mapReminderDefinition(row) : null;
}

function parseDaysJson(days: string): object {
  try {
    return JSON.parse(days) as object;
  } catch {
    return [1, 2, 3, 4, 5];
  }
}

export async function upsertDefinition(prisma: PrismaClient, reminder: ReminderDefinition): Promise<void> {
  const daysJson = parseDaysJson(reminder.days);
  const teamId = reminder.target === 'team' ? reminder.team_id ?? null : null;
  await prisma.reminderDefinition.upsert({
    where: { id: reminder.id },
    create: {
      id: reminder.id,
      title: reminder.title,
      time: reminder.time,
      days: daysJson,
      messageTemplate: reminder.message_template,
      target: reminder.target,
      teamId,
      maxFollowups: reminder.max_followups,
      isActive: reminder.is_active,
    },
    update: {
      title: reminder.title,
      time: reminder.time,
      days: daysJson,
      messageTemplate: reminder.message_template,
      target: reminder.target,
      teamId,
      maxFollowups: reminder.max_followups,
      isActive: reminder.is_active,
    },
  });
}

export async function setDefinitionActive(prisma: PrismaClient, id: string, isActive: boolean): Promise<boolean> {
  const result = await prisma.reminderDefinition.updateMany({
    where: { id },
    data: { isActive },
  });
  return result.count > 0;
}

export async function deleteDefinition(prisma: PrismaClient, id: string): Promise<boolean> {
  const existing = await prisma.reminderDefinition.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return false;

  await prisma.$transaction([
    prisma.pendingReminderContext.deleteMany({ where: { reminderId: id } }),
    prisma.autoResendState.deleteMany({ where: { reminderId: id } }),
    prisma.reminderDefinition.delete({ where: { id } }),
  ]);
  return true;
}

export async function findCompletion(
  prisma: PrismaClient,
  phone: string,
  reminderId: string,
  date: string,
): Promise<ReminderCompletionRecord | null> {
  const row = await prisma.reminderCompletion.findUnique({
    where: {
      phone_date_reminderId: { phone, date, reminderId },
    },
  });
  if (row) {
    return {
      phone: row.phone,
      date: row.date,
      reminder_id: row.reminderId,
      confirmed_at: row.confirmedAt,
      method: row.method as ReminderCompletionRecord['method'],
    };
  }
  const legacyType = reminderId === 'absen_pagi' ? 'pagi' : reminderId === 'absen_sore' ? 'sore' : reminderId;
  const legacy = await prisma.attendanceLog.findUnique({
    where: {
      phone_date_type: { phone, date, type: legacyType },
    },
  });
  if (!legacy) return null;
  return {
    phone: legacy.phone,
    date: legacy.date,
    reminder_id: reminderId,
    confirmed_at: legacy.confirmedAt,
    method: legacy.method as ReminderCompletionRecord['method'],
  };
}

export async function listCompletionHistory(
  prisma: PrismaClient,
  phone: string,
  limit: number,
): Promise<ReminderCompletionRecord[]> {
  const rows = await prisma.reminderCompletion.findMany({
    where: { phone },
    orderBy: [{ date: 'desc' }, { confirmedAt: 'desc' }],
    take: limit,
  });
  return rows.map((r) => ({
    phone: r.phone,
    date: r.date,
    reminder_id: r.reminderId,
    confirmed_at: r.confirmedAt,
    method: r.method as ReminderCompletionRecord['method'],
  }));
}

export async function upsertCompletion(
  prisma: PrismaClient,
  phone: string,
  date: string,
  reminderId: string,
  confirmedAt: string,
  method: ReminderCompletionRecord['method'],
): Promise<ReminderCompletionRecord> {
  const row = await prisma.reminderCompletion.upsert({
    where: {
      phone_date_reminderId: { phone, date, reminderId },
    },
    create: { phone, date, reminderId, confirmedAt, method },
    update: { confirmedAt, method },
  });
  return {
    phone: row.phone,
    date: row.date,
    reminder_id: row.reminderId,
    confirmed_at: row.confirmedAt,
    method: row.method as ReminderCompletionRecord['method'],
  };
}

export function reminderIdFromType(type: ReminderType): string {
  if (type === 'pagi') return 'absen_pagi';
  if (type === 'sore') return 'absen_sore';
  return type;
}

export async function getAttendanceToday(
  prisma: PrismaClient,
  phone: string,
  type: ReminderType,
  date: string,
): Promise<AttendanceLogRecord | null> {
  const reminderId = reminderIdFromType(type);
  const completion = await findCompletion(prisma, phone, reminderId, date);
  if (!completion) return null;
  return {
    phone: completion.phone,
    date: completion.date,
    type,
    confirmed_at: completion.confirmed_at,
    method: completion.method,
  };
}

export async function confirmAttendanceRecord(
  prisma: PrismaClient,
  phone: string,
  type: ReminderType,
  method: ReminderCompletionRecord['method'],
  date: string,
  confirmedAt: string,
): Promise<AttendanceLogRecord> {
  const reminderId = reminderIdFromType(type);
  const completion = await upsertCompletion(prisma, phone, date, reminderId, confirmedAt, method);
  return {
    phone: completion.phone,
    date: completion.date,
    type,
    confirmed_at: completion.confirmed_at,
    method: completion.method,
  };
}
