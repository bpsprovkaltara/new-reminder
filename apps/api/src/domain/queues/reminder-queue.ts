import { randomBytes } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import { duplicateRedis } from '../infra/redis';
import { throttleOutboundPerPhone } from '../infra/outbound-throttle';
import { isReachOutBlocked } from '../infra/reachout-suppression';
import { tryAcquireFailureAlertCooldown } from '../infra/failure-alert-cooldown';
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
  return reminder.messageTemplate
    .replace(/\{name\}/g, name || reminder.id)
    .replace(/\{title\}/g, reminder.title)
    .replace(/\{maxpengingat\}/g, String(reminder.maxFollowups ?? maxFollowups ?? 1));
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

    if (await isReachOutBlocked(payload.phone)) {
      logger.warn({ phone: payload.phone, reminderId: payload.reminderId }, '[Queue] Skipping initial reminder: phone is reachout-blocked (ack 463)');
      await touchDelivery(payload.deliveryId, (id) =>
        db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'reachout_restricted' }),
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
      // Next run uses Fibonacci minutes (defaults.FIBONACCI_INTERVALS), not a linear gap.
      const intervals = [...defaults.FIBONACCI_INTERVALS];
      const first = intervals[0] ?? 5;
      await db.upsertAutoResendState({
        phone: payload.phone,
        date: payload.date,
        reminderId: payload.reminderId,
        followupCount: 0,
        maxFollowups: payload.maxFollowups,
        nextRunAt: addMinutesIso(nowIso, first),
        name: payload.name,
        reminderTitle: reminder.title,
      });
    }
    return;
  }

  // Followup path.
  const followupOnLeave = await db.getActiveLeaves(payload.phone, payload.date);
  if (followupOnLeave.length > 0) {
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'on_leave' }),
    );
    return;
  }

  const followupCompletion = await db.getReminderCompletion(payload.phone, payload.reminderId, payload.date);
  if (followupCompletion) {
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'already_completed' }),
    );
    return;
  }

  if (await isReachOutBlocked(payload.phone)) {
    logger.warn({ phone: payload.phone, reminderId: payload.reminderId }, '[Queue] Skipping followup reminder: phone is reachout-blocked (ack 463)');
    await touchDelivery(payload.deliveryId, (id) =>
      db.updateReminderDelivery(id, { status: 'SKIPPED', skipReason: 'reachout_restricted' }),
    );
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
  // Backoff for subsequent follow-ups: Fibonacci index by followup_count (see architecture.md).
  const intervals = [...defaults.FIBONACCI_INTERVALS];
  const nextInterval = intervals[nextCount] ?? intervals[intervals.length - 1] ?? 377;
  await db.upsertAutoResendState({
    phone: payload.phone,
    date: payload.date,
    reminderId: payload.reminderId,
    followupCount: nextCount,
    maxFollowups: payload.maxFollowups,
    nextRunAt: addMinutesIso(nowIso, nextInterval),
    name: payload.name,
    reminderTitle: payload.reminderTitle,
  });
}

function addMinutesIso(iso: string, minutes: number): string {
  // Immutable update (audit C3): never mutate the parsed input date.
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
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

async function notifyAdminDeliveryFailure(
  job: Job<ReminderJobPayload> | undefined,
  err: unknown,
): Promise<void> {
  if (!wa.getIsReady()) return;
  const acquired = await tryAcquireFailureAlertCooldown(env.FAILURE_ALERT_COOLDOWN_MS);
  if (!acquired) return;

  const admins = await db.getAllAdmins();
  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  for (const admin of admins) {
    if (admin.phone) targets.add(admin.phone);
  }
  if (targets.size === 0) return;

  const message = err instanceof Error ? err.message : String(err);
  const text = [
    '⚠️ *Pengiriman reminder gagal*',
    `Job: ${job?.id ?? '-'}`,
    `Error: ${message}`,
  ].join('\n');
  // Audit C4: admin alerts go through the same per-number throttle as normal
  // outbound traffic so an alert burst cannot look like blasting to WhatsApp.
  for (const to of targets) {
    await throttleSend(to);
    await wa.sendMessage(to, text);
  }
}

/**
 * Audit B5: when BullMQ exhausts retries, jobs already past their SLA window
 * end EXPIRED (never sent late) instead of FAILED.
 */
export async function markDeliveryTerminalOnRetryExhaustion(
  deliveryId: string,
  expiresAtMs: number | undefined,
  message: string,
): Promise<void> {
  if (expiresAtMs !== undefined && Date.now() > expiresAtMs) {
    await db.markReminderDeliveryExpiredIfStillQueued(deliveryId);
    return;
  }
  await db.markReminderDeliveryFailedIfStillQueued(deliveryId, message);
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
    if (deliveryId) {
      const msg = err instanceof Error ? err.message : String(err);
      void markDeliveryTerminalOnRetryExhaustion(deliveryId, job?.data?.expiresAtMs, msg).catch((e: unknown) => {
        logger.warn({ e, deliveryId }, '[Queue] terminal status update failed');
      });
    }
    void notifyAdminDeliveryFailure(job, err).catch((e: unknown) => {
      logger.warn({ e, jobId: job?.id }, '[Queue] notifyAdminDeliveryFailure failed');
    });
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

/**
 * Enqueue a follow-up send job. Delay before this runs is planned via
 * `defaults.FIBONACCI_INTERVALS` (see docs/architecture.md § Fibonacci follow-up rationale),
 * not a fixed linear interval — the scheduler claims auto-resend state then calls this.
 */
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

/** Test seam (audit C2): integration tests drive the processor directly with a stubbed transport. */
export const _test = {
  processReminderJob,
};
