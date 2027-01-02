// ReminderDelivery lifecycle module: owns claim → QUEUED row → BullMQ enqueue
// (and the rollback when any step fails) so callers never assemble it themselves.
// It also records worker send outcomes behind the final-status guard and owns the
// Fibonacci Follow-up schedule.
import { logScheduler as logger } from '../../logger';
import { getCurrentDateTimeIso } from '../../config/time';
import { defaults } from '../../config/defaults';
import { getPrisma } from '../../infra/prisma';
import * as db from '../../db/database';
import * as autoResendRepo from '../../repositories/auto-resend.repository';
import * as sentRepo from '../../repositories/sent-message.repository';
import * as deliveryRepo from '../../repositories/reminder-delivery.repository';
import type { AutoResendRecord } from '../../db/types';
import {
  enqueueFollowupReminder,
  enqueueInitialReminder,
  enqueuePersonalAutoPauseNotice,
  initialDispatchKey,
} from '../../queues/reminder-queue';
import { buildFollowupMessage } from '../../services/followup-message.service';
import { operationalSettings } from '../../services/operational-settings.service';
import {
  computeFollowupDelayMinutes,
  resolveEffectiveReminderPolicy,
  type ReminderPolicySettings,
} from '../../services/reminder-schedule.service';
import { resolveDefaultSenderBotId } from '../../services/whatsapp-bot.service';

function addMinutesToIso(iso: string, minutes: number): string {
  const date = new Date(iso);
  date.setMinutes(date.getMinutes() + minutes);
  return date.toISOString();
}

async function rollbackStep(label: string, ctx: Record<string, unknown>, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    // error level: an unreleased dispatch claim blocks this Follow-up for the rest of the day.
    logger.error({ error, ...ctx }, `[ReminderDelivery] Rollback failed: ${label}`);
  }
}

async function dispatchFollowup(
  row: AutoResendRecord,
  reminderId: string,
  nowIso: string,
  followupTemplate?: string | null,
  fallbackBotId?: string | null,
): Promise<void> {
  const prisma = getPrisma();
  const claimed = await autoResendRepo.tryClaim(
    prisma,
    row.phone,
    row.date,
    reminderId,
    row.followupCount,
    addMinutesToIso(nowIso, 1),
  );
  if (!claimed) return;

  const idempotencyKey = `${row.phone}|${row.date}|${reminderId}|${row.followupCount + 1}`;
  // Log context without the phone (PII): the idempotency key embeds it, so it stays out of logs too.
  const logCtx = { date: row.date, reminderId, followupSeq: row.followupCount + 1 };
  const isFirstDispatch = await sentRepo.markDispatchedOnce(prisma, idempotencyKey);
  if (!isFirstDispatch) {
    // Another tick owns this dispatch; leave its claim alone.
    logger.warn(logCtx, '[ReminderDelivery] Skipping duplicate follow-up dispatch');
    return;
  }

  let deliveryId: string | undefined;
  try {
    const senderBotId = row.botId ?? fallbackBotId ?? (await resolveDefaultSenderBotId());
    const d = await deliveryRepo.createQueued(prisma, {
      phone: row.phone,
      date: row.date,
      reminderId,
      kind: 'FOLLOWUP',
      followupSeq: row.followupCount + 1,
      slotTime: 'followup',
      botId: senderBotId,
    });
    deliveryId = d.id;
    await enqueueFollowupReminder({
      phone: row.phone,
      reminderId,
      date: row.date,
      idempotencyKey,
      message: buildFollowupMessage(row, { template: followupTemplate }),
      maxFollowups: row.maxFollowups,
      name: row.name,
      reminderTitle: row.reminderTitle ?? row.reminderId ?? reminderId,
      prevFollowupCount: row.followupCount,
      deliveryId,
      botId: senderBotId,
    });
  } catch (error) {
    const ctx = { ...logCtx, deliveryId };
    logger.error({ error, ...ctx }, '[ReminderDelivery] Failed to enqueue follow-up; rolling back');
    if (deliveryId) {
      const id = deliveryId;
      const message = error instanceof Error ? error.message : String(error);
      // Keep the row as terminal FAILED (audit trail); the retry creates a fresh QUEUED row.
      await rollbackStep('mark row FAILED', ctx, () => deliveryRepo.markFailedEnqueue(prisma, id, message));
    }
    await rollbackStep('release dispatch claim', ctx, () => sentRepo.releaseDispatched(prisma, idempotencyKey));
    // Restore the original due time so the next tick picks this follow-up up again.
    await rollbackStep('restore follow-up claim', ctx, async () => {
      await autoResendRepo.tryClaim(prisma, row.phone, row.date, reminderId, row.followupCount, row.nextRunAt);
    });
  }
}

export type StopReason =
  | 'replied'
  | 'attendance_recorded'
  | 'on_leave'
  | 'limit_reached'
  | 'daily_cleanup'
  | 'reminder_deleted'
  | 'user_inactive';

/** Which Follow-up state a stop removes: one reminder, a leave period, or everything before a date. */
export type StopScope =
  | { phone: string; date: string; reminderId: string }
  | { phone: string; from: string; to: string }
  | { reminderId: string }
  | { olderThan: string };

/** The one way to stop Follow-ups: every trigger comes through here and is logged the same way. */
export async function stopFollowups(reason: StopReason, scope: StopScope): Promise<void> {
  const prisma = getPrisma();
  let removed: number;
  let logScope: Record<string, string>;
  if ('olderThan' in scope) {
    removed = await autoResendRepo.deleteAutoResendOlderThan(prisma, scope.olderThan);
    logScope = { olderThan: scope.olderThan };
  } else if ('from' in scope) {
    removed = await autoResendRepo.clearForPeriod(prisma, scope.phone, scope.from, scope.to);
    logScope = { from: scope.from, to: scope.to };
  } else if ('phone' in scope) {
    removed = await autoResendRepo.removeAutoResend(prisma, scope.phone, scope.date, scope.reminderId);
    logScope = { date: scope.date, reminderId: scope.reminderId };
  } else {
    removed = await autoResendRepo.removeAutoResendForReminder(prisma, scope.reminderId);
    logScope = { reminderId: scope.reminderId };
  }
  // No phone in the log (PII); reason + scope is enough to see why Follow-ups stopped.
  if (removed > 0) logger.info({ reason, ...logScope, removed }, '[ReminderDelivery] Follow-up stopped');
}

/** Marks ad-hoc rows; the scheduled unique index (migration 20261022090000) excludes this slot_time. */
const ADHOC_SLOT_TIME = 'test';

type InitialRecipient = {
  phone: string;
  reminderId: string;
  name: string;
  maxFollowups: number;
  date: string;
  botId?: string | null;
};

/**
 * `scheduled`: the reminder for one slot, deduped per phone/reminder/day.
 * `adhoc`: a test send (dashboard, #remindertest), never deduped and never blocking the scheduled one.
 * It starts no Follow-up: the worker sees the job's `adhoc` flag and records SENT with maxFollowups 0,
 * so here `maxFollowups` only fills {maxpengingat} in the message text.
 */
export type InitialDispatch =
  | (InitialRecipient & {
      mode: 'scheduled';
      /** The reminder slot being dispatched (catch-up ticks pass past minutes). */
      slotTime: string;
    })
  | (InitialRecipient & { mode: 'adhoc' });

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
}

/**
 * Dispatch one initial reminder: (scheduled: claim →) QUEUED row → BullMQ enqueue. Returns the
 * deliveryId, or null when this slot was already dispatched (dispatch log claim, or the partial
 * unique index backstop) or when the dispatch failed and was rolled back (row FAILED, claim
 * released) for the next tick.
 */
export async function dispatchInitial(input: InitialDispatch): Promise<string | null> {
  const prisma = getPrisma();
  const scheduled = input.mode === 'scheduled';
  // Holds across scheduler restarts, after BullMQ has removed the completed job.
  const dispatchKey = initialDispatchKey(input.phone, input.reminderId, input.date);
  const slotTime = scheduled ? input.slotTime : ADHOC_SLOT_TIME;
  const logCtx = { mode: input.mode, reminderId: input.reminderId, date: input.date, slotTime };
  if (scheduled && !(await sentRepo.markDispatchedOnce(prisma, dispatchKey))) return null;

  let deliveryId: string | undefined;
  try {
    let senderBotId = input.botId ?? null;
    if (!senderBotId) {
      const def = await db.getReminderDefinitionById(input.reminderId).catch(() => null);
      senderBotId = def?.botId ?? null;
    }
    if (!senderBotId) {
      senderBotId = await resolveDefaultSenderBotId();
    }
    const row = await deliveryRepo.createQueued(prisma, {
      phone: input.phone,
      date: input.date,
      reminderId: input.reminderId,
      kind: 'INITIAL',
      followupSeq: null,
      slotTime,
      botId: senderBotId,
    });
    deliveryId = row.id;
    await enqueueInitialReminder({
      phone: input.phone,
      reminderId: input.reminderId,
      name: input.name,
      maxFollowups: input.maxFollowups,
      date: input.date,
      deliveryId,
      botId: senderBotId,
      adhoc: !scheduled,
    });
    return deliveryId;
  } catch (error) {
    if (scheduled && isUniqueViolation(error)) {
      // Unique index backstop (migration 20260822120000): this slot already has a live row.
      logger.warn(logCtx, '[ReminderDelivery] Duplicate scheduled initial blocked by unique index');
      return null;
    }
    const ctx = { ...logCtx, deliveryId };
    logger.error({ error, ...ctx }, '[ReminderDelivery] Failed to dispatch initial reminder; rolling back');
    if (deliveryId) {
      const id = deliveryId;
      const message = error instanceof Error ? error.message : String(error);
      // FAILED rows are outside the unique index, so the retry can create a fresh QUEUED row.
      await rollbackStep('mark row FAILED', ctx, () => deliveryRepo.markFailedEnqueue(prisma, id, message));
    }
    if (scheduled) {
      await rollbackStep('release dispatch claim', ctx, () => sentRepo.releaseDispatched(prisma, dispatchKey));
    }
    return null;
  }
}

async function recordUnansweredPersonalOccurrence(
  reminderId: string,
  phone: string,
  botId?: string | null,
): Promise<void> {
  const updated = await db.incrementPersonalReminderStreak(reminderId);
  if (!updated || !updated.isActive) return;

  let threshold = 3;
  try {
    threshold = await operationalSettings.get('personalReminders.unansweredAutoPauseThreshold');
  } catch {
    // Fallback default 3.
  }

  if (updated.unansweredStreak >= threshold) {
    await db.autoPausePersonalReminder(reminderId, new Date());
    await enqueuePersonalAutoPauseNotice({
      phone,
      reminderId,
      title: updated.title,
      streak: updated.unansweredStreak,
      ...(botId ? { botId } : {}),
    }).catch((error: unknown) => {
      logger.warn({ error, reminderId }, '[ReminderDelivery] Failed to enqueue personal auto-pause notice');
    });
    logger.info(
      { reminderId, streak: updated.unansweredStreak, threshold },
      '[ReminderDelivery] Personal reminder auto-paused due to unanswered streak',
    );
  }
}

/** Claim and dispatch every Follow-up due at `nowIso`; failed dispatches are rolled back for the next tick. */
export async function dispatchDueFollowups(nowIso: string = getCurrentDateTimeIso()): Promise<void> {
  const dueRows = await autoResendRepo.listDueAutoResend(getPrisma(), nowIso);
  if (dueRows.length === 0) return;

  let ops: Partial<ReminderPolicySettings> = {};
  try {
    ops = await operationalSettings.getAll();
  } catch {
    // Fall back to defaults when settings store is unavailable.
  }

  for (const row of dueRows) {
    const reminderId = row.reminderId ?? 'absen_pagi';
    const attendance = await db.getReminderCompletion(row.phone, reminderId, row.date);
    const scope = { phone: row.phone, date: row.date, reminderId };
    if (attendance) {
      await stopFollowups('attendance_recorded', scope);
      continue;
    }

    const recipient = await db.getUser(row.phone);
    if (!recipient?.isActive) {
      await stopFollowups('user_inactive', scope);
      continue;
    }

    // undefined = lookup failed (keep the Follow-up); null = definition deleted.
    const def = await db.getReminderDefinitionById(reminderId).catch(() => undefined);
    if (def === null) {
      await stopFollowups('reminder_deleted', scope);
      continue;
    }
    const policy = def ? resolveEffectiveReminderPolicy(def, ops) : null;
    const respectMute = policy ? policy.respectMute : true;

    if (respectMute) {
      const onLeave = await db.getActiveLeaves(row.phone, row.date);
      if (onLeave.length > 0) {
        await stopFollowups('on_leave', scope);
        continue;
      }
    }

    if (policy && (policy.ackMode === 'none' || policy.followupStrategy === 'none')) {
      await stopFollowups('limit_reached', scope);
      if (def?.scope === 'personal' && policy.ackMode !== 'none') {
        await recordUnansweredPersonalOccurrence(reminderId, row.phone, row.botId ?? def?.botId ?? null);
      }
      continue;
    }

    if (row.followupCount >= row.maxFollowups) {
      await stopFollowups('limit_reached', scope);
      if (def?.scope === 'personal') {
        await recordUnansweredPersonalOccurrence(reminderId, row.phone, row.botId ?? def?.botId ?? null);
      }
      continue;
    }

    const followupBotId = row.botId ?? def?.botId ?? null;
    if (followupBotId) {
      const bot = await db.getWhatsappBotById(followupBotId).catch(() => null);
      if (bot && bot.status !== 'active') {
        logger.info(
          { reminderId, botId: followupBotId, botStatus: bot.status },
          '[ReminderDelivery] Skipping due follow-up while assigned bot is paused',
        );
        continue;
      }
    }

    const template = policy?.followupTemplate ?? ops['schedules.defaultFollowupTemplate'] ?? null;
    await dispatchFollowup(row, reminderId, nowIso, template, def?.botId ?? null);
  }
}

/** What a sent message means for the Follow-up chain; `sentCount` is 0 for the initial reminder. */
export type FollowupContext = {
  phone: string;
  date: string;
  reminderId: string;
  maxFollowups: number;
  name: string;
  reminderTitle: string;
  sentCount: number;
  botId?: string | null;
  adhoc?: boolean;
};

export type SkipReason = 'reminder_missing' | 'on_leave' | 'already_completed' | 'reachout_restricted';

export type DeliveryOutcome =
  | { status: 'SENT'; followup: FollowupContext; waMessageId?: string | null }
  | { status: 'SKIPPED'; reason: SkipReason }
  | { status: 'FAILED'; error: string }
  | { status: 'EXPIRED' };

function toUpdate(outcome: DeliveryOutcome): deliveryRepo.UpdateReminderDeliveryInput {
  switch (outcome.status) {
    case 'SENT':
      return {
        status: 'SENT',
        sentAt: new Date(),
        ...(outcome.waMessageId !== undefined ? { waMessageId: outcome.waMessageId } : {}),
      };
    case 'SKIPPED': return { status: 'SKIPPED', skipReason: outcome.reason };
    case 'FAILED': return { status: 'FAILED', lastError: outcome.error.slice(0, 4000) };
    case 'EXPIRED': return { status: 'EXPIRED', skipReason: 'sla_expired' };
  }
}

async function resolveFollowupDelayMinutes(reminderId: string, sentCount: number): Promise<number | null> {
  let ops: Partial<ReminderPolicySettings> = {};
  try {
    ops = await operationalSettings.getAll();
  } catch {
    // Fall back to defaults.
  }
  const def = await db.getReminderDefinitionById(reminderId).catch(() => null);
  if (!def) {
    const intervals = defaults.FIBONACCI_INTERVALS;
    return intervals[Math.min(sentCount, intervals.length - 1)]!;
  }
  const policy = resolveEffectiveReminderPolicy(def, ops);
  return computeFollowupDelayMinutes(policy.followupStrategy, sentCount, {
    intervalMinutes: policy.followupIntervalMinutes,
    intervals: policy.followupIntervals,
  });
}

async function scheduleNextFollowup(ctx: FollowupContext): Promise<void> {
  const def = await db.getReminderDefinitionById(ctx.reminderId).catch(() => null);
  const isPersonalTracked = def?.scope === 'personal' && !ctx.adhoc && def.ackMode !== 'none';

  if (ctx.sentCount >= ctx.maxFollowups) {
    if (isPersonalTracked) {
      // Keep one final unanswered-check row so dispatchDueFollowups can detect
      // a completely unanswered Personal reminder cycle if the employee does not reply.
      const graceDelay = (await resolveFollowupDelayMinutes(ctx.reminderId, ctx.sentCount)) ?? 15;
      await autoResendRepo.upsertAutoResend(getPrisma(), {
        phone: ctx.phone,
        date: ctx.date,
        reminderId: ctx.reminderId,
        followupCount: ctx.sentCount,
        maxFollowups: ctx.maxFollowups,
        nextRunAt: addMinutesToIso(getCurrentDateTimeIso(), graceDelay),
        name: ctx.name,
        reminderTitle: ctx.reminderTitle,
        ...(ctx.botId !== undefined ? { botId: ctx.botId } : {}),
      });
      return;
    }
    // An initial send with maxFollowups 0 (e.g. ad-hoc test) must not stop a chain already running.
    if (ctx.sentCount > 0) {
      await stopFollowups('limit_reached', { phone: ctx.phone, date: ctx.date, reminderId: ctx.reminderId });
    }
    return;
  }
  const delayMinutes = await resolveFollowupDelayMinutes(ctx.reminderId, ctx.sentCount);
  if (delayMinutes === null) {
    if (isPersonalTracked) {
      await autoResendRepo.upsertAutoResend(getPrisma(), {
        phone: ctx.phone,
        date: ctx.date,
        reminderId: ctx.reminderId,
        followupCount: ctx.maxFollowups,
        maxFollowups: ctx.maxFollowups,
        nextRunAt: addMinutesToIso(getCurrentDateTimeIso(), 15),
        name: ctx.name,
        reminderTitle: ctx.reminderTitle,
        ...(ctx.botId !== undefined ? { botId: ctx.botId } : {}),
      });
      return;
    }
    if (ctx.sentCount > 0) {
      await stopFollowups('limit_reached', { phone: ctx.phone, date: ctx.date, reminderId: ctx.reminderId });
    }
    return;
  }
  await autoResendRepo.upsertAutoResend(getPrisma(), {
    phone: ctx.phone,
    date: ctx.date,
    reminderId: ctx.reminderId,
    followupCount: ctx.sentCount,
    maxFollowups: ctx.maxFollowups,
    nextRunAt: addMinutesToIso(getCurrentDateTimeIso(), delayMinutes),
    name: ctx.name,
    reminderTitle: ctx.reminderTitle,
    ...(ctx.botId !== undefined ? { botId: ctx.botId } : {}),
  });
}

/**
 * Record a worker's send outcome. Only QUEUED → final is allowed: returns false and leaves the
 * row unchanged when the delivery was already final (or is gone). A SENT outcome always schedules
 * the next Follow-up, since the message did go out. Without `deliveryId` (legacy payloads) only
 * the scheduling runs.
 */
export async function recordDeliveryOutcome(
  deliveryId: string | undefined,
  outcome: DeliveryOutcome,
): Promise<boolean> {
  let accepted = true;
  if (deliveryId) {
    try {
      accepted = await deliveryRepo.transitionFromQueued(getPrisma(), deliveryId, toUpdate(outcome));
      if (!accepted) {
        // debug: routine when the 'failed' handler follows a send error the job already recorded.
        logger.debug({ deliveryId, status: outcome.status }, '[ReminderDelivery] Rejected write: delivery final or missing');
      }
    } catch (error) {
      // Only a sent message swallows this, so its Follow-up chain continues; otherwise let the job fail.
      if (outcome.status !== 'SENT') throw error;
      logger.warn({ error, deliveryId }, '[ReminderDelivery] Delivery status update failed');
    }
  }
  if (outcome.status === 'SENT') await scheduleNextFollowup(outcome.followup);
  return accepted;
}

/** True when the delivery already has a final status: the job must stop without sending. */
export async function isDeliveryFinal(deliveryId: string | undefined): Promise<boolean> {
  if (!deliveryId) return false;
  const status = await deliveryRepo.findStatus(getPrisma(), deliveryId);
  return status !== null && status !== 'QUEUED';
}

export async function getDeliveryForWorker(
  deliveryId: string | undefined,
): Promise<{ status: string; botId: string | null } | null> {
  if (!deliveryId) return null;
  return deliveryRepo.findForWorker(getPrisma(), deliveryId);
}
