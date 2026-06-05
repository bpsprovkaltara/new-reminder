import { randomBytes } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import { duplicateRedis } from '../infra/redis';
import { throttleOutboundPerPhone } from '../infra/outbound-throttle';
import { env } from '../config/env';
import { defaults } from '../config/defaults';
import {
  getCurrentDate,
  getCurrentDateTimeIso,
} from '../config/time';
import * as db from '../db/database';
import type { ReminderDefinition } from '../db/types';
import { wa } from '../modules/whatsapp';
import { emitReminderSent } from '../modules/reminder-events';
import { logQueue as logger } from '../logger';
import { metrics } from '../metrics';

export const REMINDER_QUEUE_NAME = 'reminder-outbound';

let lastFailureAlertAt = 0;

async function notifyAdminDeliveryFailure(phone: string, errorMsg: string): Promise<void> {
  if (!wa.getIsReady()) return;
  const now = Date.now();
  if (now - lastFailureAlertAt < env.FAILURE_ALERT_COOLDOWN_MS) return;
  lastFailureAlertAt = now;
  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  try {
    const admins = await db.getAllAdmins();
    for (const a of admins) targets.add(a.phone);
  } catch { /* ignore */ }
  const text = [
    '⚠️ *Gagal Kirim Reminder*',
    '─────────────────────',
    `📱 Nomor: ${phone}`,
    `❌ Error: ${errorMsg.slice(0, 200)}`,
    '',
    '_Notifikasi berikutnya dikirim paling cepat 10 menit lagi._',
  ].join('\n');
  const { baileysMessaging } = await import('../adapters/messaging/baileys.adapter');
  for (const to of targets) {
    await baileysMessaging.sendText(to, text).catch(() => { /* best-effort */ });
  }
}

export type ReminderJobPayload =
  | {
      kind: 'initial';
      phone: string;
      reminderId: string;
      name: string;
      maxFollowups: number;
      date: string;
      expiresAtMs: number;
      deliveryId?: string;
    }
  | {
      kind: 'followup';
      phone: string;
      reminderId: string;
      date: string;
      idempotencyKey: string;
      message: string;
      expiresAtMs: number;
      maxFollowups: number;
      name: string;
      reminderTitle: string;
      prevFollowupCount: number;
      deliveryId?: string;
    };

function throttleMs(): number {
  if (env.THROTTLE_PROFILE === 'trusted') {
    return env.THROTTLE_MIN_MS_TRUSTED + Math.floor(Math.random() * (env.THROTTLE_JITTER_MS_TRUSTED + 1));
  }
  return env.THROTTLE_MIN_MS + Math.floor(Math.random() * (env.THROTTLE_JITTER_MS + 1));
}

async function throttleSend(phone: string): Promise<void> {
  await throttleOutboundPerPhone(phone, throttleMs());
}

async function touchDelivery(deliveryId: string | undefined, fn: (id: string) => Promise<void>): Promise<void> {
  if (!deliveryId) return;
  try {
    await fn(deliveryId);
  } catch (err) {
    logger.warn({ err, deliveryId }, '[Queue] Reminder delivery status update failed');
  }
}

function buildInitialMessage(reminder: ReminderDefinition, name: string, maxFollowups: number): string {
  return reminder.message_template
    .replace(/\{name\}/g, name || reminder.id)
    .replace(/\{title\}/g, reminder.title)
    .replace(/\{maxpengingat\}/g, String(reminder.max_followups ?? maxFollowups ?? 1));
}

async function processReminderJob(job: Job<ReminderJobPayload>): Promise<void> {
  const payload = job.data;
  const bullJobId = job.id != null ? String(job.id) : undefined;
  if (payload.deliveryId && bullJobId) {
    await touchDelivery(payload.deliveryId, (id) => db.setReminderDeliveryBullJobId(id, bullJobId));
  }

  if (Date.now() > payload.expiresAtMs) {
    logger.warn({ jobId: job.id, kind: payload.kind }, '[Queue] Job expired (SLA), skipping send');
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'EXPIRED', skipReason: 'sla_expired' }),
    );
    return;
  }

  if (!wa.getIsReady()) {
    throw new Error('WhatsApp not ready');
  }

  if (payload.kind === 'initial') {
    const defs = await db.listReminderDefinitions(false);
    const reminder = defs.find((d) => d.id === payload.reminderId);
    if (!reminder) {
      logger.warn({ reminderId: payload.reminderId }, '[Queue] Reminder definition missing');
      await touchDelivery(payload.deliveryId, (id) =>
        db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'reminder_missing' }),
      );
      return;
    }
    const onLeave = await db.getActiveLeaves(payload.phone, payload.date);
    if (onLeave.length > 0) {
      await touchDelivery(payload.deliveryId, (id) =>
        db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'on_leave' }),
      );
      return;
    }
    const existing = await db.getReminderCompletion(payload.phone, payload.reminderId, payload.date);
    if (existing) {
      await touchDelivery(payload.deliveryId, (id) =>
        db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'already_completed' }),
      );
      return;
    }

    await throttleSend(payload.phone);
    const message = buildInitialMessage(reminder, payload.name, payload.maxFollowups);
    try {
      const sent = await wa.sendMessage(payload.phone, message);
      if (!sent) throw new Error('WhatsApp send failed');
    } catch (err) {
      await touchDelivery(payload.deliveryId, (id) =>
        db.updateReminderDelivery(id, { status: 'FAILED', lastError: String(err).slice(0, 4000) }),
      );
      throw err;
    }

    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'SENT', sentAt: new Date() }),
    );

    metrics.remindersSent.inc({ kind: `initial_${payload.reminderId}` });
    emitReminderSent(payload.phone, payload.reminderId);
    const nowIso = getCurrentDateTimeIso();
    if (payload.maxFollowups > 0) {
      const intervals = [...defaults.FIBONACCI_INTERVALS];
      const first = intervals[0] ?? 5;
      await db.upsertAutoResendState({
        phone: payload.phone,
        date: payload.date,
        reminder_id: payload.reminderId,
        followup_count: 0,
        max_followups: payload.maxFollowups,
        next_run_at: addMinutesIso(nowIso, first),
        name: payload.name,
        reminder_title: reminder.title,
      });
    }
    return;
  }

  const onLeaveFollowup = await db.getActiveLeaves(payload.phone, payload.date);
  if (onLeaveFollowup.length > 0) {
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'on_leave' }),
    );
    await db.removeAutoResendState(payload.phone, payload.date, payload.reminderId);
    return;
  }
  const existingFollowup = await db.getReminderCompletion(payload.phone, payload.reminderId, payload.date);
  if (existingFollowup) {
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'already_completed' }),
    );
    await db.removeAutoResendState(payload.phone, payload.date, payload.reminderId);
    return;
  }

  await throttleSend(payload.phone);
  try {
    const sent = await wa.sendMessage(payload.phone, payload.message);
    if (!sent) throw new Error('WhatsApp send failed');
  } catch (err) {
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'FAILED', lastError: String(err).slice(0, 4000) }),
    );
    throw err;
  }

  await touchDelivery(payload.deliveryId, (id) =>
    db.updateReminderDelivery(id, { status: 'SENT', sentAt: new Date() }),
  );

  metrics.remindersSent.inc({ kind: `followup_${payload.reminderId}` });
  const nextCount = payload.prevFollowupCount + 1;
  const nowIso = getCurrentDateTimeIso();
  if (nextCount >= payload.maxFollowups) {
    await db.removeAutoResendState(payload.phone, payload.date, payload.reminderId);
    return;
  }
  const intervals = [...defaults.FIBONACCI_INTERVALS];
  const nextInterval = intervals[nextCount] ?? intervals[intervals.length - 1] ?? 377;
  await db.upsertAutoResendState({
    phone: payload.phone,
    date: payload.date,
    reminder_id: payload.reminderId,
    followup_count: nextCount,
    max_followups: payload.maxFollowups,
    next_run_at: addMinutesIso(nowIso, nextInterval),
    name: payload.name,
    reminder_title: payload.reminderTitle,
  });
}

function addMinutesIso(iso: string, minutes: number): string {
  const d = new Date(iso);
  d.setMinutes(d.getMinutes() + minutes);
  return d.toISOString();
}

let workerInstance: Worker<ReminderJobPayload> | null = null;
let queueInstance: Queue<ReminderJobPayload> | null = null;

export function getReminderQueue(): Queue<ReminderJobPayload> {
  if (!queueInstance) {
    queueInstance = new Queue<ReminderJobPayload>(REMINDER_QUEUE_NAME, {
      connection: duplicateRedis(),
    });
  }
  return queueInstance;
}

export function startReminderWorker(): Worker<ReminderJobPayload> {
  if (workerInstance) return workerInstance;
  workerInstance = new Worker<ReminderJobPayload>(
    REMINDER_QUEUE_NAME,
    async (job) => {
      await processReminderJob(job);
    },
    {
      connection: duplicateRedis(),
      concurrency: Math.max(1, env.OUTBOUND_CONCURRENCY),
    },
  );
  workerInstance.on('failed', (job, err) => {
    logger.error({ err, jobId: job?.id }, '[Queue] Job failed');
    const deliveryId = job?.data?.deliveryId;
    const errMsg = err instanceof Error ? err.message : String(err);
    if (deliveryId) {
      void db.markReminderDeliveryFailedIfStillQueued(deliveryId, errMsg).catch((e: unknown) => {
        logger.warn({ e, deliveryId }, '[Queue] markReminderDeliveryFailedIfStillQueued failed');
      });
    }
    const isSlaExpiry = errMsg.includes('sla_expired') || job?.data?.expiresAtMs != null && Date.now() > (job.data.expiresAtMs ?? 0);
    if (!isSlaExpiry && job?.data?.phone) {
      void notifyAdminDeliveryFailure(job.data.phone, errMsg).catch(() => { /* best-effort */ });
    }
  });
  return workerInstance;
}

export async function closeReminderQueue(): Promise<void> {
  if (workerInstance) {
    await workerInstance.close();
    workerInstance = null;
  }
  if (queueInstance) {
    await queueInstance.close();
    queueInstance = null;
  }
}

export async function pauseReminderWorker(): Promise<void> {
  if (workerInstance) await workerInstance.pause();
}

export async function resumeReminderWorker(): Promise<void> {
  if (workerInstance) await workerInstance.resume();
}

export function reminderSlaMs(): number {
  return env.REMINDER_SLA_MINUTES * 60 * 1000;
}

export async function enqueueInitialReminder(params: {
  phone: string;
  reminderId: string;
  name: string;
  maxFollowups: number;
  date?: string;
  deliveryId?: string;
}): Promise<void> {
  const date = params.date ?? getCurrentDate();
  const planned = Date.now();
  const payload: ReminderJobPayload = {
    kind: 'initial',
    phone: params.phone,
    reminderId: params.reminderId,
    name: params.name,
    maxFollowups: params.maxFollowups,
    date,
    expiresAtMs: planned + reminderSlaMs(),
    deliveryId: params.deliveryId,
  };
  const safePhone = params.phone.replace(/:/g, '_');
  const jobId = `initial|${safePhone}|${params.reminderId}|${date}`;
  await getReminderQueue().add('send', payload, { jobId });
}

/** Same as enqueueInitialReminder but unique Bull job id (for test sends / ad-hoc). */
export async function enqueueInitialReminderAdhoc(params: {
  phone: string;
  reminderId: string;
  name: string;
  maxFollowups: number;
  date?: string;
  deliveryId?: string;
}): Promise<void> {
  const date = params.date ?? getCurrentDate();
  const planned = Date.now();
  const payload: ReminderJobPayload = {
    kind: 'initial',
    phone: params.phone,
    reminderId: params.reminderId,
    name: params.name,
    maxFollowups: params.maxFollowups,
    date,
    expiresAtMs: planned + reminderSlaMs(),
    deliveryId: params.deliveryId,
  };
  const suffix = randomBytes(8).toString('hex');
  const safePhone = params.phone.replace(/:/g, '_');
  const jobId = `initial|${safePhone}|${params.reminderId}|${date}|adhoc_${suffix}`;
  await getReminderQueue().add('send', payload, { jobId });
}

export async function enqueueFollowupReminder(params: {
  phone: string;
  reminderId: string;
  date: string;
  idempotencyKey: string;
  message: string;
  maxFollowups: number;
  name: string;
  reminderTitle: string;
  prevFollowupCount: number;
  deliveryId?: string;
}): Promise<void> {
  const planned = Date.now();
  const payload: ReminderJobPayload = {
    kind: 'followup',
    phone: params.phone,
    reminderId: params.reminderId,
    date: params.date,
    idempotencyKey: params.idempotencyKey,
    message: params.message,
    expiresAtMs: planned + reminderSlaMs(),
    maxFollowups: params.maxFollowups,
    name: params.name,
    reminderTitle: params.reminderTitle,
    prevFollowupCount: params.prevFollowupCount,
    deliveryId: params.deliveryId,
  };
  const jobId = params.idempotencyKey.replace(/:/g, '_');
  await getReminderQueue().add('send', payload, { jobId });
}
