import type { NotificationStatus } from '@prisma/client';
import type { ReminderDefinition, UserRow } from '../db/types';
import type {
  AuditLog,
  Delivery,
  DeliveryFailure,
  Notification,
  Reminder,
  ReminderDeliveryHealth,
  User,
} from '@new-reminder/shared';

export const PERSONAL_REMINDER_MASKED_TITLE = '[Pengingat Pribadi — Konten Disamarkan]';
export const PERSONAL_REMINDER_MASKED_BODY = '[Konten pengingat pribadi disamarkan demi privasi pegawai]';

export function mapReminderOut(
  d: ReminderDefinition,
  opts?: {
    ownerName?: string | null;
    botName?: string | null;
    deliverySummary?: ReminderDeliveryHealth;
  },
): Reminder {
  const isPersonal = d.scope === 'personal';
  return {
    id: d.id,
    scope: d.scope ?? 'organization',
    ownerPhone: isPersonal ? (d.ownerPhone ?? null) : null,
    ...(opts?.ownerName !== undefined ? { ownerName: opts.ownerName } : {}),
    title: isPersonal ? PERSONAL_REMINDER_MASKED_TITLE : d.title,
    time: d.time,
    scheduleType: d.scheduleType ?? 'weekly',
    onceDate: d.onceDate ?? null,
    monthlyDayRule: d.monthlyDayRule ?? null,
    days: parseDays(d.days),
    messageTemplate: isPersonal ? PERSONAL_REMINDER_MASKED_BODY : d.messageTemplate,
    followupTemplate: isPersonal ? null : (d.followupTemplate ?? null),
    confirmedTemplate: isPersonal ? null : (d.confirmedTemplate ?? null),
    ackMode: d.ackMode ?? null,
    ackKeywords: d.ackKeywords ?? null,
    followupStrategy: d.followupStrategy ?? null,
    followupIntervalMinutes: d.followupIntervalMinutes ?? null,
    followupIntervals: d.followupIntervals ?? null,
    target: normalizeTarget(d.target) ?? 'all_active',
    maxFollowups: d.maxFollowups,
    respectHolidays: d.respectHolidays ?? true,
    respectWorkingDays: d.respectWorkingDays ?? true,
    respectMute: d.respectMute ?? true,
    unansweredStreak: d.unansweredStreak ?? 0,
    autoPausedAt: d.autoPausedAt ? d.autoPausedAt.toISOString() : null,
    isActive: d.isActive,
    botId: d.botId ?? null,
    botName: opts?.botName ?? null,
    ...(opts?.deliverySummary ? { deliverySummary: opts.deliverySummary } : {}),
  };
}

function parseDays(value: string): number[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

export function mapUserOut(user: UserRow): User {
  return {
    phone: user.phone,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    contactTrust: user.contactTrust ?? 'cold',
    verifiedAt: user.verifiedAt ? user.verifiedAt.toISOString() : null,
    menaraPegawaiId: user.menaraPegawaiId ?? null,
    reminderPagi: user.reminderPagi ?? '07:25',
    reminderSore: user.reminderSore ?? '16:05',
    hariKerja: parseDays(user.hariKerja ?? '[]'),
    maxFollowups: user.maxFollowups ?? 1,
  };
}

export function mapDeliveryOut(row: {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  kind: Delivery['kind'];
  followupSeq: number | null;
  slotTime: string;
  status: Delivery['status'];
  botId?: string | null;
  bot?: { id: string; name: string } | null;
  bullJobId: string | null;
  lastError: string | null;
  skipReason: string | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): Delivery {
  return {
    id: row.id,
    phone: row.phone,
    date: row.date,
    reminderId: row.reminderId,
    kind: row.kind,
    followupSeq: row.followupSeq,
    slotTime: row.slotTime,
    status: row.status,
    botId: row.botId ?? row.bot?.id ?? null,
    botName: row.bot?.name ?? null,
    bullJobId: row.bullJobId,
    lastError: row.lastError,
    skipReason: row.skipReason,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function mapDeliveryFailureOut(row: {
  id: string;
  phone: string;
  date: string;
  reminderId: string;
  status: DeliveryFailure['status'];
  lastError: string | null;
  skipReason: string | null;
  updatedAt: Date;
}): DeliveryFailure {
  return { ...row, updatedAt: row.updatedAt.toISOString() };
}

export function normalizeTarget(t: unknown): 'all_active' | 'custom' | null {
  if (t === 'all_active' || t === 'custom') return t;
  return null;
}

export function mapNotificationOut(row: {
  id: string;
  phone: string;
  message: string;
  topic?: string | null;
  status: NotificationStatus;
  lastError: string | null;
  sentAt: Date | null;
  idempotencyKey: string | null;
  callbackUrl: string | null;
  callbackStatus: string | null;
  callbackAttempts: number;
  callbackedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): Notification {
  return {
    id: row.id,
    phone: row.phone,
    message: row.message,
    topic: row.topic ?? null,
    status: row.status,
    lastError: row.lastError,
    sentAt: row.sentAt?.toISOString() ?? null,
    idempotencyKey: row.idempotencyKey,
    callbackUrl: row.callbackUrl,
    callbackStatus: row.callbackStatus,
    callbackAttempts: row.callbackAttempts,
    callbackedAt: row.callbackedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Maps a raw prisma AdminAuditLog row to the API AuditLog DTO.
 *  A column added later does not reach the wire unless it is named here. */
export function mapAuditLogOut(row: {
  id: string;
  actorAdminId: string | null;
  actorApiKeyId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  createdAt: Date;
}): AuditLog {
  return {
    id: row.id,
    actorAdminId: row.actorAdminId,
    actorApiKeyId: row.actorApiKeyId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata:
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : new Date(row.createdAt).toISOString(),
  };
}
