// ReminderDelivery lifecycle module: owns claim → QUEUED row → BullMQ enqueue
// (and the rollback when any step fails) so callers never assemble it themselves.
import { logScheduler as logger } from '../../logger';
import { getCurrentDateTimeIso } from '../../config/time';
import { getPrisma } from '../../infra/prisma';
import * as db from '../../db/database';
import * as autoResendRepo from '../../repositories/auto-resend.repository';
import * as sentRepo from '../../repositories/sent-message.repository';
import * as deliveryRepo from '../../repositories/reminder-delivery.repository';
import type { AutoResendRecord } from '../../db/types';
import { enqueueFollowupReminder } from '../../queues/reminder-queue';
import { buildFollowupMessage } from '../../services/followup-message.service';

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

async function dispatchFollowup(row: AutoResendRecord, reminderId: string, nowIso: string): Promise<void> {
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
  const isFirstDispatch = await sentRepo.markDispatchedOnce(prisma, idempotencyKey);
  if (!isFirstDispatch) {
    // Another tick owns this dispatch; leave its claim alone.
    logger.warn({ idempotencyKey }, '[ReminderDelivery] Skipping duplicate follow-up dispatch');
    return;
  }

  let deliveryId: string | undefined;
  try {
    const d = await deliveryRepo.createQueued(prisma, {
      phone: row.phone,
      date: row.date,
      reminderId,
      kind: 'FOLLOWUP',
      followupSeq: row.followupCount + 1,
      slotTime: 'followup',
    });
    deliveryId = d.id;
    await enqueueFollowupReminder({
      phone: row.phone,
      reminderId,
      date: row.date,
      idempotencyKey,
      message: buildFollowupMessage(row),
      maxFollowups: row.maxFollowups,
      name: row.name,
      reminderTitle: row.reminderTitle ?? row.reminderId ?? reminderId,
      prevFollowupCount: row.followupCount,
      deliveryId,
    });
  } catch (error) {
    logger.error({ error, phone: row.phone }, '[ReminderDelivery] Failed to enqueue follow-up; rolling back');
    const ctx = { idempotencyKey, deliveryId };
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

/** Claim and dispatch every Follow-up due at `nowIso`; failed dispatches are rolled back for the next tick. */
export async function dispatchDueFollowups(nowIso: string = getCurrentDateTimeIso()): Promise<void> {
  const dueRows = await autoResendRepo.listDueAutoResend(getPrisma(), nowIso);
  for (const row of dueRows) {
    const reminderId = row.reminderId ?? 'absen_pagi';
    const attendance = await db.getReminderCompletion(row.phone, reminderId, row.date);
    if (attendance) {
      await db.removeAutoResendState(row.phone, row.date, reminderId);
      continue;
    }

    const onLeave = await db.getActiveLeaves(row.phone, row.date);
    if (onLeave.length > 0) {
      await db.removeAutoResendState(row.phone, row.date, reminderId);
      continue;
    }

    if (row.followupCount >= row.maxFollowups) {
      await db.removeAutoResendState(row.phone, row.date, reminderId);
      continue;
    }

    await dispatchFollowup(row, reminderId, nowIso);
  }
}
