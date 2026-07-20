import type { NotificationStatus } from '@prisma/client';
import type { ReminderDefinition } from '../db/types';

export function mapReminderOut(d: ReminderDefinition) {
  return {
    id: d.id,
    title: d.title,
    time: d.time,
    days: d.days,
    messageTemplate: d.message_template,
    target: d.target,
    teamId: d.team_id ?? null,
    maxFollowups: d.max_followups,
    isActive: d.is_active,
  };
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
}) {
  return {
    id: row.id,
    phone: row.phone,
    message: row.message,
    status: row.status,
    lastError: row.lastError,
    sentAt: row.sentAt,
    idempotencyKey: row.idempotencyKey,
    callbackUrl: row.callbackUrl,
    callbackStatus: row.callbackStatus,
    callbackAttempts: row.callbackAttempts,
    callbackedAt: row.callbackedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
