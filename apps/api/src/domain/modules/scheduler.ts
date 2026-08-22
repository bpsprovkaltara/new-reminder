import { logScheduler as logger } from '../logger';
import { defaults } from '../config/defaults';
import { env } from '../config/env';
import {
  getCurrentDate,
  getCurrentDateTimeIso,
  getCurrentDay,
  getCurrentTime,
  getSpeedMultiplier,
} from '../config/time';
import { metrics } from '../metrics';
import * as db from '../db/database';
import { onReminderSent as registerReminderSent } from './reminder-events';
import { enqueueFollowupReminder, enqueueInitialReminder } from '../queues/reminder-queue';
import { wa } from './whatsapp';
import { userHasWorkingDay } from '../services/reminder-eligibility.service';
import { buildFollowupMessage } from '../services/followup-message.service';
import { syncIfStale, syncNationalHolidays } from '../services/holiday-sync.service';
import { acquireOrRenewSchedulerLock, releaseSchedulerLock } from '../infra/scheduler-lock';

let schedulerRunning = false;
let timer: NodeJS.Timeout | null = null;
let lastCheckedMinute: string | null = null;
let lastDailyCleanupDate: string | null = null;
let lastHealthReportDate: string | null = null;
let lastHolidaySyncDate: string | null = null;
let lastTickAt: string | null = null;
let lastTickDurationMs = 0;
function parseMinuteLabel(label: string): number {
  const [h, m] = label.split(':').map(Number);
  return h * 60 + m;
}

function formatMinuteLabel(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const hour = Math.floor(normalized / 60);
  const minute = normalized % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function getMinutesSinceLastCheck(currentMinute: string): string[] {
  if (!lastCheckedMinute) {
    lastCheckedMinute = currentMinute;
    return [currentMinute];
  }

  const previous = parseMinuteLabel(lastCheckedMinute);
  const current = parseMinuteLabel(currentMinute);
  const distance = current >= previous ? current - previous : (1440 - previous + current);
  const boundedDistance = Math.min(5, Math.max(1, distance));
  const minutes: string[] = [];
  for (let offset = 1; offset <= boundedDistance; offset += 1) {
    minutes.push(formatMinuteLabel(previous + offset));
  }
  lastCheckedMinute = currentMinute;
  return minutes;
}

async function sendReminder(
  phone: string,
  reminder: db.ReminderDefinition,
  name: string,
  maxFollowups = 1,
  ctx?: { date: string; slotTime: string },
): Promise<boolean> {
  const date = ctx?.date ?? getCurrentDate();
  const slotTime = ctx?.slotTime ?? getCurrentTime();
  // Audit B1: dispatch-log dedup keyed identically to the BullMQ jobId
  // (see reminder-queue.ts enqueueInitialReminder). Survives scheduler restarts
  // where lastCheckedMinute resets and BullMQ may have already completed and
  // removed the original job.
  const safePhone = phone.replace(/:/g, '_');
  const dispatchKey = `initial|${safePhone}|${reminder.id}|${date}`;
  const isFirstDispatch = await db.markMessageDispatched(dispatchKey);
  if (!isFirstDispatch) return false;
  let deliveryId: string | undefined;
  try {
    const row = await db.createReminderDeliveryQueued({
      phone,
      date,
      reminderId: reminder.id,
      kind: 'INITIAL',
      followupSeq: null,
      slotTime,
    });
    deliveryId = row.id;
    await enqueueInitialReminder({
      phone,
      reminderId: reminder.id,
      name,
      maxFollowups,
      date,
      deliveryId,
    });
    return true;
  } catch (error) {
    // Partial unique index backstop (migration 20260822120000): a duplicate
    // scheduled initial already exists — treat as already dispatched, not failed.
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      logger.warn({ phone, reminderId: reminder.id, date }, '[Scheduler] Duplicate scheduled initial blocked by unique index');
      return false;
    }
    // Roll back the claim so the next tick can retry this delivery.
    await db.releaseMessageDispatched(dispatchKey).catch((releaseErr) => {
      logger.warn({ releaseErr, dispatchKey }, '[Scheduler] Failed to release dispatch claim');
    });
    if (deliveryId) {
      try {
        await db.markReminderDeliveryFailedEnqueue(
          deliveryId,
          error instanceof Error ? error.message : String(error),
        );
      } catch (markErr) {
        logger.warn({ markErr, deliveryId }, '[Scheduler] Failed to mark delivery FAILED');
      }
    }
    logger.error({ error, phone }, '[Scheduler] Failed to enqueue reminder');
    return false;
  }
}

function addMinutesToIso(iso: string, minutes: number): string {
  const date = new Date(iso);
  date.setMinutes(date.getMinutes() + minutes);
  return date.toISOString();
}

async function dispatchRemindersForMinute(minuteLabel: string): Promise<void> {
  const date = getCurrentDate();
  // Hari libur nasional override `user.hariKerja`: tidak ada reminder yang dikirim hari ini.
  if (await db.isHoliday(date)) {
    return;
  }

  const users = await db.getAllUsers();
  const day = getCurrentDay();
  const userByPhone = new Map(users.map((u) => [u.phone, u]));
  const eligible = users.filter((user) => {
    if (!user.isActive) return false;
    if (!user.phone || user.phone === defaults.BOT_PHONE) return false;
    return userHasWorkingDay(user, day);
  });

  const definitions = await db.listReminderDefinitions(false);
  const reminders: Array<{ user: db.UserRow; reminder: db.ReminderDefinition }> = [];
  for (const user of eligible) {
    for (const reminder of definitions) {
      if (reminder.target !== 'all_active') continue;
      if (reminder.time !== minuteLabel) continue;
      try {
        const days = JSON.parse(reminder.days) as number[];
        if (!days.includes(day)) continue;
      } catch {
        continue;
      }
      reminders.push({ user, reminder });
    }
  }

  const pushPhonesForReminder = (
    reminder: db.ReminderDefinition,
    phones: string[],
  ): void => {
    for (const phone of phones) {
      const user = userByPhone.get(phone);
      if (!user || !user.isActive) continue;
      if (!user.phone || user.phone === defaults.BOT_PHONE) continue;
      if (!userHasWorkingDay(user, day)) continue;
      reminders.push({ user, reminder });
    }
  };

  for (const reminder of definitions) {
    if (reminder.target !== 'custom' && reminder.target !== 'team') continue;
    if (reminder.time !== minuteLabel) continue;
    let days: number[];
    try {
      days = JSON.parse(reminder.days) as number[];
      if (!days.includes(day)) continue;
    } catch {
      continue;
    }
    if (reminder.target === 'custom') {
      const phones = await db.listReminderParticipantPhones(reminder.id);
      pushPhonesForReminder(reminder, phones);
    } else {
      if (!reminder.teamId) {
        logger.warn({ reminderId: reminder.id }, '[Scheduler] Skip team reminder without team_id');
        continue;
      }
      const phones = await db.listTeamMemberPhones(reminder.teamId);
      pushPhonesForReminder(reminder, phones);
    }
  }

  for (const reminder of reminders) {
    try {
      const onLeave = await db.getActiveLeaves(reminder.user.phone, date);
      if (onLeave.length > 0) continue;
      const existing = await db.getReminderCompletion(reminder.user.phone, reminder.reminder.id, date);
      if (existing) continue;

      await sendReminder(
        reminder.user.phone,
        reminder.reminder,
        reminder.user.name,
        reminder.reminder.maxFollowups ?? reminder.user.maxFollowups ?? 1,
        { date, slotTime: minuteLabel },
      );
    } catch (error) {
      logger.error({ error, phone: reminder.user.phone }, '[Scheduler] Failed sending reminder');
    }
  }
}

async function processDueAutoResends(): Promise<void> {
  const nowIso = getCurrentDateTimeIso();
  const dueRows = await db.getDueAutoResendStates(nowIso);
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

    const claimRunAt = addMinutesToIso(nowIso, 1);
    const claimed = await db.tryClaimAutoResendState(
      row.phone,
      row.date,
      reminderId,
      row.followupCount,
      claimRunAt,
    );
    if (!claimed) continue;

    const idempotencyKey = `${row.phone}|${row.date}|${reminderId}|${row.followupCount + 1}`;
    const isFirstDispatch = await db.markMessageDispatched(idempotencyKey);
    if (!isFirstDispatch) {
      logger.warn({ idempotencyKey }, '[Scheduler] Skipping duplicate follow-up dispatch');
      continue;
    }

    let deliveryId: string | undefined;
    try {
      const d = await db.createReminderDeliveryQueued({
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
      if (deliveryId) {
        try {
          await db.markReminderDeliveryFailedEnqueue(
            deliveryId,
            error instanceof Error ? error.message : String(error),
          );
        } catch (markErr) {
          logger.warn({ markErr, deliveryId }, '[Scheduler] Failed to mark follow-up delivery FAILED');
        }
      }
      logger.error({ error, phone: row.phone }, '[Scheduler] Failed to enqueue follow-up');
    }
  }
}

async function runHolidaySync(): Promise<void> {
  if (!env.HOLIDAY_SYNC_ENABLED) return;
  try {
    await syncNationalHolidays();
  } catch (error) {
    logger.error({ error }, '[Scheduler] Holiday sync unexpected error');
  }
}

async function processDailyOperations(currentMinute: string): Promise<void> {
  const currentDate = getCurrentDate();
  if (currentMinute === '00:00' && lastDailyCleanupDate !== currentDate) {
    lastDailyCleanupDate = currentDate;
    await db.clearDailyRuntimeState(currentDate);
    logger.info({ currentDate }, '[Scheduler] Daily cleanup completed');
  }

  const healthMinute = `${String(env.HEALTH_REPORT_HOUR).padStart(2, '0')}:${String(env.HEALTH_REPORT_MINUTE).padStart(2, '0')}`;
  if (currentMinute === healthMinute && lastHealthReportDate !== currentDate) {
    lastHealthReportDate = currentDate;
    const [stats, deliveryCounts] = await Promise.all([
      db.getUserStatsForDate(currentDate),
      db.countDeliveriesByDateStatus(currentDate),
    ]);
    const countFor = (status: string): number =>
      deliveryCounts.find((c) => c.status === status)?.count ?? 0;
    const report = defaults.MESSAGES.DAILY_HEALTH_REPORT
      .replace('{date}', currentDate)
      .replace('{time}', getCurrentTime())
      .replace(
        '{wa_status}',
        env.REMINDER_ROLE === 'scheduler' ? 'delegated_to_worker' : (wa.getIsReady() ? 'connected' : 'disconnected'),
      )
      .replace('{db_status}', 'connected')
      .replace('{total_users}', String(stats.totalUsers))
      .replace('{active_users}', String(stats.activeUsers))
      .replace('{on_leave}', String(stats.onLeaveToday))
      .replace(
        '{completion_summary}',
        stats.completionSummary.length > 0
          ? stats.completionSummary.map((item) => `${item.title}: ${item.count}`).join(', ')
          : '-',
      )
      .replace('{sent}', String(countFor('SENT')))
      .replace('{failed}', String(countFor('FAILED')))
      .replace('{expired}', String(countFor('EXPIRED')))
      .replace('{skipped}', String(countFor('SKIPPED')));
    if (env.REMINDER_ROLE === 'scheduler') {
      logger.info({ report }, '[Scheduler] Daily health report (scheduler role; not sent via WhatsApp)');
    } else {
      const { baileysMessaging } = await import('../adapters/messaging/baileys.adapter');
      const admins = await db.getAllAdmins();
      const targets = new Set<string>();
      if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
      for (const a of admins) targets.add(a.phone);
      for (const to of targets) {
        await baileysMessaging.sendText(to, report);
      }
      logger.info('[Scheduler] Daily health report sent');
    }
  }

  const holidayMinute = `${String(env.HOLIDAY_SYNC_HOUR).padStart(2, '0')}:${String(env.HOLIDAY_SYNC_MINUTE).padStart(2, '0')}`;
  if (currentMinute === holidayMinute && lastHolidaySyncDate !== currentDate) {
    lastHolidaySyncDate = currentDate;
    await runHolidaySync();
  }
}

async function tickScheduler(): Promise<void> {
  // Audit B2: follower replicas stay idle (only advancing minute bookkeeping)
  // so a second scheduler cannot double-dispatch deliveries or reports.
  if (!(await acquireOrRenewSchedulerLock())) {
    lastCheckedMinute = getCurrentTime();
    return;
  }
  const tickTimer = metrics.schedulerTickDuration.startTimer();
  const startedAt = Date.now();
  const currentMinute = getCurrentTime();
  const minutesToCheck = getMinutesSinceLastCheck(currentMinute);
  await processDailyOperations(currentMinute);
  for (const minuteLabel of minutesToCheck) {
    await dispatchRemindersForMinute(minuteLabel);
  }
  await processDueAutoResends();
  tickTimer();
  lastTickAt = new Date().toISOString();
  lastTickDurationMs = Date.now() - startedAt;
}

export function startScheduler(): void {
  if (schedulerRunning) return;
  schedulerRunning = true;
  lastCheckedMinute = null;
  const speed = getSpeedMultiplier();
  const interval = speed > 1
    ? Math.max(1000, Math.floor(60000 / speed))
    : 60000;
  void tickScheduler();
  void syncIfStale().catch((error: unknown) => {
    logger.warn({ error }, '[Scheduler] Startup holiday sync failed');
  });
  timer = setInterval(() => {
    void tickScheduler().catch((error: unknown) => {
      logger.error({ error }, '[Scheduler] Tick error');
    });
  }, interval);
  logger.info({ interval }, '[Scheduler] Started');
}

export function stopScheduler(): void {
  schedulerRunning = false;
  if (timer) clearInterval(timer);
  timer = null;
  void releaseSchedulerLock().catch((error: unknown) => {
    logger.warn({ error }, '[Scheduler] Failed to release leader lock');
  });
  logger.info({ date: getCurrentDate() }, '[Scheduler] Stopped');
}

export function getSchedulerHealth(): {
  running: boolean;
  lastTickAt: string | null;
  lastTickDurationMs: number;
} {
  return {
    running: schedulerRunning,
    lastTickAt,
    lastTickDurationMs,
  };
}

export function onReminderSent(callback: (phone: string, reminderId: string) => void): () => void {
  return registerReminderSent(callback);
}

export async function stopAutoResend(phone: string, reminderId: string, date: string): Promise<void> {
  await db.removeAutoResendState(phone, date, reminderId);
}

export async function clearAutoResendForPeriod(phone: string, startDate: string, endDate: string): Promise<void> {
  await db.clearAutoResendForPeriod(phone, startDate, endDate);
}

export { sendReminder };

export const _test = {
  getMinutesSinceLastCheck,
  formatMinuteLabel,
  resetLastCheckedMinute: () => {
    lastCheckedMinute = null;
  },
  dispatchRemindersForMinute,
};
