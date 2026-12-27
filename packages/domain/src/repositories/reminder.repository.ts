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
  ownerPhone?: string | null;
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
  unansweredStreak?: number;
  autoPausedAt?: Date | null;
  isActive: boolean;
  botId?: string | null;
}): ReminderDefinition {
  return {
    id: row.id,
    scope: (row.scope as ReminderScope | undefined) ?? 'organization',
    ownerPhone: row.ownerPhone ?? null,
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
    unansweredStreak: row.unansweredStreak ?? 0,
    autoPausedAt: row.autoPausedAt ?? null,
    isActive: row.isActive,
    botId: row.botId ?? null,
  };
}

const notDeleted = { deletedAt: null } as const;

export async function listDefinitions(
  prisma: PrismaClient,
  includeInactive: boolean,
): Promise<ReminderDefinition[]> {
  const rows = await prisma.reminderDefinition.findMany({
    where: includeInactive ? notDeleted : { isActive: true, ...notDeleted },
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
    where: { isActive: true, time, ...notDeleted },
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
    where: { id: { in: ids }, ...notDeleted },
  });
  return rows.map(mapReminderDefinition);
}

export async function findDefinitionById(
  prisma: PrismaClient,
  id: string,
): Promise<ReminderDefinition | null> {
  const row = await prisma.reminderDefinition.findFirst({
    where: { id, ...notDeleted },
  });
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

/** Returns true when the call re-created a soft-deleted id. */
export async function upsertDefinition(prisma: PrismaClient, reminder: ReminderDefinition): Promise<boolean> {
  const daysJson = parseDaysJson(reminder.days);
  const fields = {
    scope: reminder.scope ?? 'organization',
    ownerPhone: reminder.ownerPhone ?? null,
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
    ...(reminder.unansweredStreak !== undefined ? { unansweredStreak: reminder.unansweredStreak } : {}),
    ...(reminder.autoPausedAt !== undefined ? { autoPausedAt: reminder.autoPausedAt } : {}),
    ...(reminder.botId !== undefined ? { botId: reminder.botId } : {}),
    isActive: reminder.isActive,
    deletedAt: null,
  };
  // Re-creating a soft-deleted id (ADR 0007): delivery history stays, but the
  // old participants and follow-up state must not silently come back.
  const deleted = await prisma.reminderDefinition.findFirst({
    where: { id: reminder.id, deletedAt: { not: null } },
    select: { id: true },
  });
  if (deleted) {
    await prisma.$transaction([
      prisma.reminderParticipant.deleteMany({ where: { reminderId: reminder.id } }),
      prisma.pendingReminderContext.deleteMany({ where: { reminderId: reminder.id } }),
      prisma.autoResendState.deleteMany({ where: { reminderId: reminder.id } }),
      prisma.reminderDefinition.update({
        where: { id: reminder.id },
        data: { ...fields, unansweredStreak: 0, autoPausedAt: null },
      }),
    ]);
    return true;
  }
  await prisma.reminderDefinition.upsert({
    where: { id: reminder.id },
    create: {
      id: reminder.id,
      ...fields,
    },
    update: fields,
  });
  return false;
}

export async function setDefinitionActive(prisma: PrismaClient, id: string, isActive: boolean): Promise<boolean> {
  const result = await prisma.reminderDefinition.updateMany({
    where: { id, ...notDeleted },
    data: { isActive },
  });
  return result.count > 0;
}

export async function softDeleteDefinition(prisma: PrismaClient, id: string): Promise<boolean> {
  const existing = await prisma.reminderDefinition.findFirst({
    where: { id, ...notDeleted },
    select: { id: true },
  });
  if (!existing) return false;

  await prisma.$transaction([
    prisma.pendingReminderContext.deleteMany({ where: { reminderId: id } }),
    prisma.reminderDefinition.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    }),
  ]);
  return true;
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

export async function listPersonalDefinitionsByOwner(
  prisma: PrismaClient,
  ownerPhone: string,
): Promise<ReminderDefinition[]> {
  const rows = await prisma.reminderDefinition.findMany({
    where: { scope: 'personal', ownerPhone, ...notDeleted },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(mapReminderDefinition);
}

export async function countActivePersonalDefinitionsByOwner(
  prisma: PrismaClient,
  ownerPhone: string,
): Promise<number> {
  return prisma.reminderDefinition.count({
    where: { scope: 'personal', ownerPhone, isActive: true, ...notDeleted },
  });
}

export async function listAutoPausedPersonalDefinitionsByOwner(
  prisma: PrismaClient,
  ownerPhone: string,
): Promise<ReminderDefinition[]> {
  const rows = await prisma.reminderDefinition.findMany({
    where: {
      scope: 'personal',
      ownerPhone,
      isActive: false,
      autoPausedAt: { not: null },
      ...notDeleted,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(mapReminderDefinition);
}

export type AtomicPersonalCreateResult =
  | { ok: true; reminder: ReminderDefinition }
  | { ok: false; reason: 'bot_unavailable' | 'bot_unverified' | 'quota_full'; activeCount?: number };

/**
 * Atomically rechecks target bot status, per-bot owner verification, and employee-wide
 * active personal reminder quota under an advisory lock before saving (#125).
 */
export async function createPersonalDefinitionAtomic(
  prisma: PrismaClient,
  params: {
    reminder: ReminderDefinition;
    botId: string;
    maxActivePerUser: number;
  },
): Promise<AtomicPersonalCreateResult> {
  const ownerPhone = params.reminder.ownerPhone;
  if (!ownerPhone) throw new Error('personal reminder requires ownerPhone');

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`personal_quota:${ownerPhone}`}))`;

    const bot = await tx.whatsappBot.findUnique({
      where: { id: params.botId },
      select: { id: true, status: true },
    });
    if (!bot || bot.status !== 'active') {
      return { ok: false, reason: 'bot_unavailable' };
    }

    const trustRow = await tx.userBotTrust.findUnique({
      where: { phone_botId: { phone: ownerPhone, botId: params.botId } },
      select: { contactTrust: true },
    });
    let verified = trustRow?.contactTrust === 'verified';
    if (!verified && !trustRow && params.botId === 'bot_default') {
      const user = await tx.user.findUnique({
        where: { phone: ownerPhone },
        select: { contactTrust: true },
      });
      verified = user?.contactTrust === 'verified';
    }
    if (!verified) {
      return { ok: false, reason: 'bot_unverified' };
    }

    const activeCount = await tx.reminderDefinition.count({
      where: {
        scope: 'personal',
        ownerPhone,
        isActive: true,
        ...notDeleted,
      },
    });
    if (activeCount >= params.maxActivePerUser) {
      return { ok: false, reason: 'quota_full', activeCount };
    }

    let daysJson: Prisma.InputJsonValue = [1, 2, 3, 4, 5];
    try {
      daysJson = JSON.parse(params.reminder.days) as Prisma.InputJsonValue;
    } catch {
      daysJson = [];
    }

    const created = await tx.reminderDefinition.create({
      data: {
        id: params.reminder.id,
        scope: 'personal',
        ownerPhone,
        title: params.reminder.title,
        time: params.reminder.time,
        scheduleType: params.reminder.scheduleType ?? 'once',
        onceDate: params.reminder.onceDate ?? null,
        monthlyDayRule: params.reminder.monthlyDayRule ?? null,
        days: daysJson,
        messageTemplate: params.reminder.messageTemplate,
        ackMode: params.reminder.ackMode ?? 'any_reply',
        target: 'custom',
        maxFollowups: params.reminder.maxFollowups,
        respectHolidays: false,
        respectWorkingDays: false,
        respectMute: params.reminder.respectMute ?? true,
        unansweredStreak: 0,
        autoPausedAt: null,
        isActive: true,
        botId: params.botId,
      },
    });

    return { ok: true, reminder: mapReminderDefinition(created) };
  });
}

export async function incrementPersonalUnansweredStreak(
  prisma: PrismaClient,
  id: string,
): Promise<{
  id: string;
  title: string;
  ownerPhone: string | null;
  unansweredStreak: number;
  isActive: boolean;
} | null> {
  const existing = await prisma.reminderDefinition.findFirst({
    where: { id, ...notDeleted },
    select: { id: true, scope: true },
  });
  if (!existing || existing.scope !== 'personal') return null;
  return prisma.reminderDefinition.update({
    where: { id },
    data: { unansweredStreak: { increment: 1 } },
    select: {
      id: true,
      title: true,
      ownerPhone: true,
      unansweredStreak: true,
      isActive: true,
    },
  });
}

export async function autoPausePersonalDefinition(
  prisma: PrismaClient,
  id: string,
  pausedAt: Date = new Date(),
): Promise<boolean> {
  const result = await prisma.reminderDefinition.updateMany({
    where: { id, scope: 'personal', ...notDeleted },
    data: { isActive: false, autoPausedAt: pausedAt },
  });
  return result.count > 0;
}

export async function resetPersonalUnansweredStreak(
  prisma: PrismaClient,
  id: string,
): Promise<void> {
  await prisma.reminderDefinition.updateMany({
    where: { id, scope: 'personal', ...notDeleted },
    data: { unansweredStreak: 0 },
  });
}

export async function reactivatePersonalDefinition(
  prisma: PrismaClient,
  id: string,
): Promise<boolean> {
  const result = await prisma.reminderDefinition.updateMany({
    where: { id, scope: 'personal', ...notDeleted },
    data: { isActive: true, autoPausedAt: null, unansweredStreak: 0 },
  });
  return result.count > 0;
}

export type ReminderDeliveryHealthCounts = {
  sent: number;
  failed: number;
  skipped: number;
  expired: number;
  completed: number;
};

export async function getDeliveryHealthByReminderIds(
  prisma: PrismaClient,
  reminderIds: string[],
): Promise<Map<string, ReminderDeliveryHealthCounts>> {
  const map = new Map<string, ReminderDeliveryHealthCounts>();
  if (reminderIds.length === 0) return map;
  for (const id of reminderIds) {
    map.set(id, { sent: 0, failed: 0, skipped: 0, expired: 0, completed: 0 });
  }
  const [deliveryGroups, completionGroups] = await Promise.all([
    prisma.reminderDelivery.groupBy({
      by: ['reminderId', 'status'],
      where: { reminderId: { in: reminderIds } },
      _count: { id: true },
    }),
    prisma.reminderCompletion.groupBy({
      by: ['reminderId'],
      where: { reminderId: { in: reminderIds } },
      _count: { reminderId: true },
    }),
  ]);
  for (const row of deliveryGroups) {
    const entry = map.get(row.reminderId);
    if (!entry) continue;
    if (row.status === 'SENT') entry.sent += row._count.id;
    else if (row.status === 'FAILED') entry.failed += row._count.id;
    else if (row.status === 'SKIPPED') entry.skipped += row._count.id;
    else if (row.status === 'EXPIRED') entry.expired += row._count.id;
  }
  for (const row of completionGroups) {
    const entry = map.get(row.reminderId);
    if (!entry) continue;
    entry.completed += row._count.reminderId;
  }
  return map;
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
