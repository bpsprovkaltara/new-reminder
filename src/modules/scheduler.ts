import { logger } from '../logger';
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
import { wa } from './whatsapp';

let schedulerRunning = false;
let timer: NodeJS.Timeout | null = null;
let lastCheckedMinute: string | null = null;
let lastDailyCleanupDate: string | null = null;
let lastHealthReportDate: string | null = null;
let lastHolidaySyncDate: string | null = null;
let lastTickAt: string | null = null;
let lastTickDurationMs = 0;
const reminderSentCallbacks = new Set<(phone: string, reminderId: string) => void>();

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

function userHasWorkingDay(user: db.UserRow, day: number): boolean {
  try {
    const days = JSON.parse(user.hari_kerja ?? JSON.stringify(defaults.HARI_KERJA)) as number[];
    return days.includes(day);
  } catch {
    return (defaults.HARI_KERJA as readonly number[]).includes(day);
  }
}

function buildReminderMessage(user: db.UserRow, reminder: db.ReminderDefinition): string {
  return reminder.message_template
    .replace(/\{name\}/g, user.name || user.phone)
    .replace(/\{title\}/g, reminder.title)
    .replace(/\{maxpengingat\}/g, String(reminder.max_followups ?? user.max_followups ?? 1));
}

async function sendReminder(
  phone: string,
  reminder: db.ReminderDefinition,
  name: string,
  maxFollowups = 1,
): Promise<boolean> {
  const message = buildReminderMessage(
    { phone, name, role: 'user', is_active: true, max_followups: maxFollowups },
    reminder,
  );
  const sent = await wa.sendMessage(phone, message);
  if (!sent) return false;

  metrics.remindersSent.inc({ kind: `initial_${reminder.id}` });
  const date = getCurrentDate();
  const nowIso = getCurrentDateTimeIso();
  if (maxFollowups > 0) {
    await db.upsertAutoResendState({
      phone,
      date,
      reminder_id: reminder.id,
      followup_count: 0,
      max_followups: maxFollowups,
      next_run_at: addMinutesToIso(nowIso, defaults.FIBONACCI_INTERVALS[0]),
      name,
      reminder_title: reminder.title,
    });
  }
  for (const callback of reminderSentCallbacks) {
    callback(phone, reminder.id);
  }
  return true;
}

function pickFollowupTemplate(count: number): string {
  if (count <= 2) return defaults.MESSAGES.FOLLOWUP_TIER1;
  if (count <= 5) return defaults.MESSAGES.FOLLOWUP_TIER2;
  return defaults.MESSAGES.FOLLOWUP_TIER3;
}

function buildFollowupMessage(row: db.AutoResendRecord): string {
  const count = row.followup_count + 1;
  const template = pickFollowupTemplate(count);
  return template
    .replace(/\{count\}/g, String(count))
    .replace(/\{max\}/g, String(row.max_followups))
    .replace(/\{type\}/g, row.reminder_title ?? row.reminder_id ?? 'reminder')
    .replace(/\{name\}/g, row.name);
}

function addMinutesToIso(iso: string, minutes: number): string {
  const date = new Date(iso);
  date.setMinutes(date.getMinutes() + minutes);
  return date.toISOString();
}

async function dispatchRemindersForMinute(minuteLabel: string): Promise<void> {
  const date = getCurrentDate();
  if (await db.isHoliday(date)) {
    return;
  }

  const users = await db.getAllUsers();
  const day = getCurrentDay();
  const eligible = users.filter((user) => {
    if (!user.is_active) return false;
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
        reminder.reminder.max_followups ?? reminder.user.max_followups ?? 1,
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
    const reminderId = row.reminder_id ?? 'absen_pagi';
    const attendance = await db.getReminderCompletion(row.phone, reminderId, row.date);
    if (attendance) {
      await db.removeAutoResendState(row.phone, row.date, reminderId);
      continue;
    }

    if (row.followup_count >= row.max_followups) {
      await db.removeAutoResendState(row.phone, row.date, reminderId);
      continue;
    }

    const claimRunAt = addMinutesToIso(nowIso, 1);
    const claimed = await db.tryClaimAutoResendState(
      row.phone,
      row.date,
      reminderId,
      row.followup_count,
      claimRunAt,
    );
    if (!claimed) continue;

    const idempotencyKey = `${row.phone}|${row.date}|${reminderId}|${row.followup_count + 1}`;
    const isFirstDispatch = await db.markMessageDispatched(idempotencyKey);
    if (!isFirstDispatch) {
      logger.warn({ idempotencyKey }, '[Scheduler] Skipping duplicate follow-up dispatch');
      continue;
    }

    const sent = await wa.sendMessage(row.phone, buildFollowupMessage(row));
    if (!sent) continue;

    metrics.remindersSent.inc({ kind: `followup_${reminderId}` });
    const nextCount = row.followup_count + 1;
    if (nextCount >= row.max_followups) {
      await db.removeAutoResendState(row.phone, row.date, reminderId);
      continue;
    }

    const nextInterval = defaults.FIBONACCI_INTERVALS[nextCount] ?? defaults.FIBONACCI_INTERVALS.at(-1) ?? 377;
    await db.upsertAutoResendState({
      ...row,
      followup_count: nextCount,
      next_run_at: addMinutesToIso(nowIso, nextInterval),
    });
  }
}

async function runHolidaySync(): Promise<void> {
  if (!env.HOLIDAY_SYNC_ENABLED) return;
  const years = [new Date().getFullYear(), new Date().getFullYear() + 1];
  const rows: Array<{ date: string; name: string }> = [];
  for (const year of years) {
    try {
      const response = await fetch(`https://libur.deno.dev/api?year=${year}`);
      if (!response.ok) continue;
      const data = (await response.json()) as Array<{ date: string; summary: string }>;
      for (const item of data) {
        rows.push({ date: item.date, name: item.summary });
      }
    } catch (error) {
      logger.warn({ error, year }, '[Scheduler] Holiday sync fetch failed');
    }
  }
  if (rows.length > 0) {
    await db.replaceNationalHolidays(rows);
    logger.info({ count: rows.length }, '[Scheduler] National holidays synced');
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
    const stats = await db.getUserStatsForDate(currentDate);
    const report = defaults.MESSAGES.DAILY_HEALTH_REPORT
      .replace('{date}', currentDate)
      .replace('{time}', getCurrentTime())
      .replace('{wa_status}', wa.getIsReady() ? 'connected' : 'disconnected')
      .replace('{db_status}', env.DATABASE_URL ? 'connected' : 'memory-mode')
      .replace('{total_users}', String(stats.totalUsers))
      .replace('{active_users}', String(stats.activeUsers))
      .replace('{on_leave}', String(stats.onLeaveToday))
      .replace(
        '{completion_summary}',
        stats.completionSummary.length > 0
          ? stats.completionSummary.map((item) => `${item.title}: ${item.count}`).join(', ')
          : '-',
      );
    await wa.sendToAdmins(report);
    logger.info('[Scheduler] Daily health report sent');
  }

  const holidayMinute = `${String(env.HOLIDAY_SYNC_HOUR).padStart(2, '0')}:${String(env.HOLIDAY_SYNC_MINUTE).padStart(2, '0')}`;
  if (currentMinute === holidayMinute && lastHolidaySyncDate !== currentDate) {
    lastHolidaySyncDate = currentDate;
    await runHolidaySync();
  }
}

async function tickScheduler(): Promise<void> {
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
  reminderSentCallbacks.add(callback);
  return () => reminderSentCallbacks.delete(callback);
}

export async function stopAutoResend(phone: string, reminderId: string, date: string): Promise<void> {
  await db.removeAutoResendState(phone, date, reminderId);
}

export { sendReminder };

export const _test = {
  getMinutesSinceLastCheck,
  formatMinuteLabel,
  resetLastCheckedMinute: () => {
    lastCheckedMinute = null;
  },
};

