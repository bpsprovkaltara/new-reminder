import type { NotificationStatus } from '@prisma/client';
import type { ReminderDefinition, TeamRecord, TeamMemberRecord, UserRow } from '../db/types';
import type {
  AuditLog,
  Delivery,
  DeliveryFailure,
  Notification,
  Reminder,
  Team,
  TeamMember,
  User,
} from '@new-reminder/shared';

export function mapReminderOut(d: ReminderDefinition): Reminder {
  return {
    id: d.id,
    title: d.title,
    time: d.time,
    days: parseDays(d.days),
    messageTemplate: d.messageTemplate,
    target: normalizeTarget(d.target) ?? 'all_active',
    teamId: d.teamId ?? null,
    maxFollowups: d.maxFollowups,
    isActive: d.isActive,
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
    reminderPagi: user.reminderPagi ?? '07:25',
    reminderSore: user.reminderSore ?? '16:05',
    hariKerja: parseDays(user.hariKerja ?? '[]'),
    maxFollowups: user.maxFollowups ?? 1,
  };
}

export function mapTeamOut(team: TeamRecord): Team {
  return { ...team };
}

export function mapTeamMemberOut(member: TeamMemberRecord): TeamMember {
  return { ...member, name: member.name ?? '' };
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
  bullJobId: string | null;
  lastError: string | null;
  skipReason: string | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): Delivery {
  return {
    ...row,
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

export function normalizeTarget(t: unknown): 'all_active' | 'team' | 'custom' | null {
  if (t === 'all_active' || t === 'team' || t === 'custom') return t;
  return null;
}

export function mapNotificationOut(row: {
  id: string;
  phone: string;
  message: string;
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
 *  Today the /audit-logs route passes prisma rows straight to reply.send; a
 *  future column added upstream (e.g. a new field for instrumentation) would
 *  leak onto the wire. Going through this mapper keeps the boundary explicit
 *  and lets the response schema serializer treat createdAt as string. */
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
