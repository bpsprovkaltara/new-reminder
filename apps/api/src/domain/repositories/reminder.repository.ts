import { Prisma, type PrismaClient } from '@prisma/client';
import type {
  AttendanceLogRecord,
  ReminderAckMode,
  ReminderCompletionRecord,
  ReminderDefinition,
  ReminderFollowupStrategy,
  ReminderScheduleType,
  ReminderScope,
  ReminderType,
} from '../db/types';

function jsonToString(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? []);
}

function parseStringArray(value: unknown): string[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return null;
}

function parseNumberArray(value: unknown): number[] | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    return value.map(Number).filter((item) => Number.isInteger(item));
  }
  return null;
}

export function mapReminderDefinition(row: {
  id: string;
  scope?: string;
  title: string;
  time: string;
  scheduleType?: string;
  onceDate?: string | null;
  monthlyDayRule?: string | null;
  days: unknown;
  messageTemplate: string;
  followupTemplate?: string | null;
  confirmedTemplate?: string | null;
  ackMode?: string | null;
  ackKeywords?: unknown;
  followupStrategy?: string | null;
  followupIntervalMinutes?: number | null;
  followupIntervals?: unknown;
  target: string;
  maxFollowups: number;
  respectHolidays?: boolean;
  respectWorkingDays?: boolean;
  respectMute?: boolean;
  isActive: boolean;
}): ReminderDefinition {
  return {
    id: row.id,
    scope: (row.scope as ReminderScope | undefined) ?? 'organization',
    title: row.title,
    time: row.time,
    scheduleType: (row.scheduleType as ReminderScheduleType | undefined) ?? 'weekly',
    onceDate: row.onceDate ?? null,
    monthlyDayRule: row.monthlyDayRule ?? null,
    days: jsonToString(row.days),
    messageTemplate: row.messageTemplate,
    followupTemplate: row.followupTemplate ?? null,
    confirmedTemplate: row.confirmedTemplate ?? null,
    ackMode: (row.ackMode as ReminderAckMode | null | undefined) ?? null,
    ackKeywords: parseStringArray(row.ackKeywords),
    followupStrategy: (row.followupStrategy as ReminderFollowupStrategy | null | undefined) ?? null,
    followupIntervalMinutes: row.followupIntervalMinutes ?? null,
    followupIntervals: parseNumberArray(row.followupIntervals),
    target: row.target,
    maxFollowups: row.maxFollowups,
    respectHolidays: row.respectHolidays ?? true,
    respectWorkingDays: row.respectWorkingDays ?? true,
    respectMute: row.respectMute ?? true,
    isActive: row.isActive,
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

/** Definition-first lookup for a single HH:MM slot so idle minutes never scan users. */
export async function listActiveDefinitionsByTime(
  prisma: PrismaClient,
  time: string,
): Promise<ReminderDefinition[]> {
  const rows = await prisma.reminderDefinition.findMany({
    where: { isActive: true, time },
    orderBy: [{ id: 'asc' }],
  });
  return rows.map(mapReminderDefinition);
}

export async function listDefinitionsByIds(
  prisma: PrismaClient,
  ids: string[],
): Promise<ReminderDefinition[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.reminderDefinition.findMany({
    where: { id: { in: ids } },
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

function toNullableJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === null || value === undefined) return Prisma.DbNull;
  return value as Prisma.InputJsonValue;
}

export async function upsertDefinition(prisma: PrismaClient, reminder: ReminderDefinition): Promise<void> {
  const daysJson = parseDaysJson(reminder.days);
  const fields = {
    scope: reminder.scope ?? 'organization',
    title: reminder.title,
    time: reminder.time,
    scheduleType: reminder.scheduleType ?? 'weekly',
    onceDate: reminder.onceDate ?? null,
    monthlyDayRule: reminder.monthlyDayRule ?? null,
    days: daysJson,
    messageTemplate: reminder.messageTemplate,
    followupTemplate: reminder.followupTemplate ?? null,
    confirmedTemplate: reminder.confirmedTemplate ?? null,
    ackMode: reminder.ackMode ?? null,
    ackKeywords: toNullableJson(reminder.ackKeywords),
    followupStrategy: reminder.followupStrategy ?? null,
    followupIntervalMinutes: reminder.followupIntervalMinutes ?? null,
    followupIntervals: toNullableJson(reminder.followupIntervals),
    target: reminder.target,
    maxFollowups: reminder.maxFollowups,
    respectHolidays: reminder.respectHolidays ?? true,
    respectWorkingDays: reminder.respectWorkingDays ?? true,
    respectMute: reminder.respectMute ?? true,
    isActive: reminder.isActive,
  };
  await prisma.reminderDefinition.upsert({
    where: { id: reminder.id },
    create: {
      id: reminder.id,
      ...fields,
    },
    update: fields,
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
  if (!row) return null;
  return {
    phone: row.phone,
    date: row.date,
    reminderId: row.reminderId,
    confirmedAt: row.confirmedAt,
    method: row.method as ReminderCompletionRecord['method'],
  };
}

/** Batch lookup of today's completions for scheduler dispatch (avoids N+1 queries). */
export async function listCompletedKeysForDate(
  prisma: PrismaClient,
  phones: string[],
  reminderIds: string[],
  date: string,
): Promise<Set<string>> {
  if (phones.length === 0 || reminderIds.length === 0) return new Set();
  const rows = await prisma.reminderCompletion.findMany({
    where: {
      date,
      phone: { in: phones },
      reminderId: { in: reminderIds },
    },
    select: { phone: true, reminderId: true },
  });
  const out = new Set<string>();
  for (const row of rows) {
    out.add(`${row.phone}|${row.reminderId}`);
  }
  return out;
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
    reminderId: r.reminderId,
    confirmedAt: r.confirmedAt,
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
    reminderId: row.reminderId,
    confirmedAt: row.confirmedAt,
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
    confirmedAt: completion.confirmedAt,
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
    confirmedAt: completion.confirmedAt,
    method: completion.method,
  };
}
