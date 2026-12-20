import { logScheduler as logger } from '../logger';
import { defaults } from '../config/defaults';
import { env } from '../config/env';
import {
  getCurrentDate,
  getCurrentDay,
  getCurrentTime,
  getSpeedMultiplier,
} from '../config/time';
import { metrics } from '../metrics';
import * as db from '../db/database';
import { onReminderSent as registerReminderSent } from './reminder-events';
import { dispatchDueFollowups, dispatchInitial, stopFollowups } from './reminder-delivery';
import { enqueueHealthReport } from '../queues/reminder-queue';
import { userHasWorkingDay } from '../services/reminder-eligibility.service';
import { syncIfStale, syncNationalHolidays } from '../services/holiday-sync.service';
import { operationalSettings } from '../services/operational-settings.service';
import { acquireOrRenewSchedulerLock, releaseSchedulerLock } from '../infra/scheduler-lock';
import { deterministicDailyShuffle } from '../infra/wave-pool';
import { isMenaraSyncConfigured, runMenaraIncremental } from '../services/menara-sync.service';

let schedulerRunning = false;
let timer: NodeJS.Timeout | null = null;
let lastCheckedMinute: string | null = null;
/** 90s lock TTL + one 60s tick ≈ 3 minutes a dead leader can miss; 4 stays under the 5-minute catch-up cap. */
const FOLLOWER_LOOKBACK_MINUTES = 4;
let lastDailyCleanupDate: string | null = null;
let lastHealthReportSlot: string | null = null;
let lastHolidaySyncDate: string | null = null;
let lastTickAt: string | null = null;
let lastTickDurationMs = 0;
let lastMenaraSyncAt = 0;
let menaraSyncInFlight: Promise<void> | null = null;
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

/**
 * Follower bookkeeping: keep lastCheckedMinute a few minutes behind so a takeover
 * catches up the minutes a dead leader missed (its lock outlives it by up to LOCK_TTL_MS).
 * Re-checking minutes the old leader already handled is safe: dispatch is deduped per day.
 */
function noteFollowerTick(currentMinute: string): void {
  lastCheckedMinute = formatMinuteLabel(parseMinuteLabel(currentMinute) - FOLLOWER_LOOKBACK_MINUTES);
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
    if (user.contactTrust !== 'verified') return false;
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
      if (user.contactTrust !== 'verified') continue;
      if (!user.phone || user.phone === defaults.BOT_PHONE) continue;
      if (!userHasWorkingDay(user, day)) continue;
      reminders.push({ user, reminder });
    }
  };

  for (const reminder of definitions) {
    if (reminder.target !== 'custom') continue;
    if (reminder.time !== minuteLabel) continue;
    let days: number[];
    try {
      days = JSON.parse(reminder.days) as number[];
      if (!days.includes(day)) continue;
    } catch {
      continue;
    }
    const phones = await db.listReminderParticipantPhones(reminder.id);
    pushPhonesForReminder(reminder, phones);
  }

  // Shuffle simultaneous recipients per reminder deterministically each day
  // so the same employees are not always placed in the last 5-minute wave.
  const groupedByReminder = new Map<string, Array<{ user: db.UserRow; reminder: db.ReminderDefinition }>>();
  for (const item of reminders) {
    const list = groupedByReminder.get(item.reminder.id);
    if (list) list.push(item);
    else groupedByReminder.set(item.reminder.id, [item]);
  }
  const orderedReminders: Array<{ user: db.UserRow; reminder: db.ReminderDefinition }> = [];
  for (const [reminderId, group] of groupedByReminder) {
    orderedReminders.push(
      ...deterministicDailyShuffle(group, {
        date,
        reminderId,
        getPhone: (entry) => entry.user.phone,
      }),
    );
  }

  for (const reminder of orderedReminders) {
    try {
      const onLeave = await db.getActiveLeaves(reminder.user.phone, date);
      if (onLeave.length > 0) continue;
      const existing = await db.getReminderCompletion(reminder.user.phone, reminder.reminder.id, date);
      if (existing) continue;

      await dispatchInitial({
        mode: 'scheduled',
        phone: reminder.user.phone,
        reminderId: reminder.reminder.id,
        name: reminder.user.name,
        maxFollowups: reminder.reminder.maxFollowups ?? reminder.user.maxFollowups ?? 1,
        date,
        slotTime: minuteLabel,
      });
    } catch (error) {
      logger.error({ error, phone: reminder.user.phone }, '[Scheduler] Failed sending reminder');
    }
  }
}

function resolveHealthReportSlot(
  currentDate: string,
  currentMinute: string,
  mode: 'off' | 'daily' | 'interval_hours',
  reportTime: string,
  intervalHours: number,
): string | null {
  if (mode === 'off') return null;
  if (mode === 'daily') {
    return currentMinute === reportTime ? `daily:${currentDate}:${reportTime}` : null;
  }
  const [hour, minute] = currentMinute.split(':').map(Number);
  if (minute !== 0 || intervalHours < 1) return null;
  if (hour % intervalHours !== 0) return null;
  return `interval:${currentDate}:${currentMinute}`;
}

async function runHolidaySync(enabled: boolean): Promise<void> {
  if (!enabled) return;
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
    await stopFollowups('daily_cleanup', { olderThan: currentDate });
    logger.info({ currentDate }, '[Scheduler] Daily cleanup completed');
  }

  let reportMode: 'off' | 'daily' | 'interval_hours' = 'daily';
  let reportTime = `${String(env.HEALTH_REPORT_HOUR).padStart(2, '0')}:${String(env.HEALTH_REPORT_MINUTE).padStart(2, '0')}`;
  let reportIntervalHours = 6;
  let holidaySyncEnabled = env.HOLIDAY_SYNC_ENABLED;
  let holidaySyncTime = `${String(env.HOLIDAY_SYNC_HOUR).padStart(2, '0')}:${String(env.HOLIDAY_SYNC_MINUTE).padStart(2, '0')}`;

  try {
    const ops = await operationalSettings.getAll();
    reportMode = ops['botHealth.reportMode'];
    reportTime = ops['botHealth.reportTime'];
    reportIntervalHours = ops['botHealth.reportIntervalHours'];
    holidaySyncEnabled = ops['externalSync.holidaySyncEnabled'];
    holidaySyncTime = ops['externalSync.holidaySyncTime'];
  } catch {
    // Fall back to environment defaults if settings store is temporarily unreachable.
  }

  const slotKey = resolveHealthReportSlot(
    currentDate,
    currentMinute,
    reportMode,
    reportTime,
    reportIntervalHours,
  );
  if (slotKey && lastHealthReportSlot !== slotKey) {
    lastHealthReportSlot = slotKey;
    const [stats, deliveryCounts] = await Promise.all([
      db.getUserStatsForDate(currentDate),
      db.countDeliveriesByDateStatus(currentDate),
    ]);
    const countFor = (status: string): number =>
      deliveryCounts.find((c) => c.status === status)?.count ?? 0;
    // Leave `{wa_status}` for the worker role to resolve against the live WhatsApp socket.
    const report = defaults.MESSAGES.DAILY_HEALTH_REPORT
      .replace('{date}', currentDate)
      .replace('{time}', getCurrentTime())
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
    await enqueueHealthReport({ date: currentDate, slotKey, report });
    logger.info({ slotKey }, '[Scheduler] Scheduled health report enqueued for worker delivery');
  }

  if (holidaySyncEnabled && currentMinute === holidaySyncTime && lastHolidaySyncDate !== currentDate) {
    lastHolidaySyncDate = currentDate;
    await runHolidaySync(holidaySyncEnabled);
  }
}

/** Runs Menara incremental sync in the background so a slow Menara never delays reminder dispatch. */
async function maybeRunMenaraSync(): Promise<void> {
  if (!isMenaraSyncConfigured() || menaraSyncInFlight) return;
  let intervalMinutes = env.MENARA_SYNC_INTERVAL_MINUTES;
  try {
    intervalMinutes = await operationalSettings.get('externalSync.menaraSyncIntervalMinutes');
  } catch {
    // Fall back to environment default.
  }
  if (Date.now() - lastMenaraSyncAt < intervalMinutes * 60_000) return;
  lastMenaraSyncAt = Date.now();
  menaraSyncInFlight = runMenaraIncremental()
    .then(() => undefined)
    .catch((error: unknown) => {
      // Codes/messages only: Prisma errors can carry phone values.
      const code = error instanceof Error && 'code' in error ? String(error.code) : 'MENARA_SYNC_FAILED';
      logger.error({ code }, '[Scheduler] Menara sync failed');
    })
    .finally(() => {
      menaraSyncInFlight = null;
    });
}

async function tickScheduler(): Promise<void> {
  // Audit B2: follower replicas stay idle (only advancing minute bookkeeping)
  // so a second scheduler cannot double-dispatch deliveries or reports.
  if (!(await acquireOrRenewSchedulerLock())) {
    noteFollowerTick(getCurrentTime());
    return;
  }
  const tickTimer = metrics.schedulerTickDuration.startTimer();
  const startedAt = Date.now();
  const currentMinute = getCurrentTime();
  const minutesToCheck = getMinutesSinceLastCheck(currentMinute);
  await processDailyOperations(currentMinute);
  await maybeRunMenaraSync();
  for (const minuteLabel of minutesToCheck) {
    await dispatchRemindersForMinute(minuteLabel);
  }
  await dispatchDueFollowups();
  tickTimer();
  lastTickAt = new Date().toISOString();
  lastTickDurationMs = Date.now() - startedAt;
}

let inFlightTick: Promise<void> | null = null;

function runTick(): void {
  const tick: Promise<void> = tickScheduler()
    .catch((error: unknown) => {
      logger.error({ error }, '[Scheduler] Tick error');
    })
    .finally(() => {
      if (inFlightTick === tick) inFlightTick = null;
    });
  inFlightTick = tick;
}

export function startScheduler(): void {
  if (schedulerRunning) return;
  schedulerRunning = true;
  lastCheckedMinute = null;
  const speed = getSpeedMultiplier();
  const interval = speed > 1
    ? Math.max(1000, Math.floor(60000 / speed))
    : 60000;
  runTick();
  void syncIfStale().catch((error: unknown) => {
    logger.warn({ error }, '[Scheduler] Startup holiday sync failed');
  });
  timer = setInterval(runTick, interval);
  logger.info({ interval }, '[Scheduler] Started');
}

export async function stopScheduler(): Promise<void> {
  schedulerRunning = false;
  if (timer) clearInterval(timer);
  timer = null;
  if (inFlightTick) await inFlightTick;
  if (menaraSyncInFlight) await menaraSyncInFlight;
  await releaseSchedulerLock().catch((error: unknown) => {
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

export const _test = {
  getMinutesSinceLastCheck,
  formatMinuteLabel,
  noteFollowerTick,
  resetLastCheckedMinute: () => {
    lastCheckedMinute = null;
  },
  resetHealthReportState: () => {
    lastHealthReportSlot = null;
    lastHolidaySyncDate = null;
    lastDailyCleanupDate = null;
  },
  dispatchRemindersForMinute,
  processDailyOperations,
};
