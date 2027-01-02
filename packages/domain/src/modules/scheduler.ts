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
import {
  isReminderDueOnDate,
  resolveEffectiveReminderPolicy,
  type ReminderPolicySettings,
} from '../services/reminder-schedule.service';
import { syncIfStale, syncNationalHolidays } from '../services/holiday-sync.service';
import { operationalSettings } from '../services/operational-settings.service';
import { acquireOrRenewSchedulerLock, releaseSchedulerLock } from '../infra/scheduler-lock';
import { deterministicDailyShuffle } from '../infra/wave-pool';
import { MenaraSyncError, isMenaraSyncConfigured, runMenaraIncremental, runMenaraSnapshot } from '../services/menara-sync.service';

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
let lastMenaraSnapshotDate: string | null = null;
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
  // Definition-first lookup: on idle minutes with no active reminders at this HH:MM,
  // perform zero user/holiday/mute/completion queries.
  const matchingByTime = await db.listActiveRemindersByTime(minuteLabel);
  if (matchingByTime.length === 0) {
    return;
  }

  const date = getCurrentDate();
  const day = getCurrentDay();
  const needsMonthHolidays = matchingByTime.some(
    (def) =>
      def.scheduleType === 'monthly'
      && (def.monthlyDayRule === 'first_workday' || def.monthlyDayRule === 'last_workday'),
  );
  const [todayIsHoliday, monthHolidays] = await Promise.all([
    db.isHoliday(date),
    needsMonthHolidays ? db.listHolidaysInMonth(date.slice(0, 7)) : Promise.resolve(new Set<string>()),
  ]);

  const dueDefinitions = matchingByTime.filter((def) => {
    const respectHolidays = def.respectHolidays !== false;
    if (respectHolidays && todayIsHoliday) return false;
    return isReminderDueOnDate(def, date, monthHolidays);
  });

  if (dueDefinitions.length === 0) {
    return;
  }

  let ops: Partial<ReminderPolicySettings> = {};
  try {
    ops = await operationalSettings.getAll();
  } catch {
    // Fall back to definition defaults if settings store is temporarily unavailable.
  }

  const [botsList, primaryBotId] = await Promise.all([
    typeof db.listWhatsappBots === 'function' ? db.listWhatsappBots().catch(() => null) : Promise.resolve(null),
    typeof db.getPrimaryWhatsappBotId === 'function' ? db.getPrimaryWhatsappBotId().catch(() => null) : Promise.resolve(null),
  ]);
  const botById = botsList ? new Map(botsList.map((b) => [b.id, b])) : null;
  const excludedBotPhones = new Set<string>();
  if (defaults.BOT_PHONE) excludedBotPhones.add(defaults.BOT_PHONE);
  if (botsList) {
    for (const bot of botsList) {
      if (bot.phone) excludedBotPhones.add(bot.phone);
    }
  }

  const hasAllActive = dueDefinitions.some(
    (def) => def.scope !== 'personal' && def.target === 'all_active',
  );
  const customIds = dueDefinitions
    .filter((def) => def.scope !== 'personal' && def.target === 'custom')
    .map((def) => def.id);
  const personalOwnerPhones = dueDefinitions
    .filter((def) => def.scope === 'personal' && Boolean(def.ownerPhone))
    .map((def) => def.ownerPhone!);
  const customParticipantsById =
    customIds.length > 0
      ? await db.listReminderParticipantPhonesForIds(customIds)
      : new Map<string, string[]>();

  const distinctSenderBotIds = new Set<string>();
  for (const reminder of dueDefinitions) {
    const senderBotId = botById ? (reminder.botId ?? undefined) : (reminder.botId ?? primaryBotId ?? undefined);
    if (senderBotId) distinctSenderBotIds.add(senderBotId);
  }

  const verifiedUsersByBot = new Map<string, db.UserRow[]>();
  const verifiedPhonesByBot = new Map<string, Set<string>>();
  let fallbackVerifiedUsers: db.UserRow[] = [];
  let customAndPersonalUsers: db.UserRow[] = [];

  if (hasAllActive) {
    if (distinctSenderBotIds.size > 0 && typeof db.listActiveVerifiedUsersForBot === 'function') {
      for (const botId of distinctSenderBotIds) {
        const list = (await db.listActiveVerifiedUsersForBot(botId)).filter(
          (u) => u.isActive && Boolean(u.phone) && !excludedBotPhones.has(u.phone),
        );
        verifiedUsersByBot.set(botId, list);
        verifiedPhonesByBot.set(botId, new Set(list.map((u) => u.phone)));
      }
    } else {
      const legacyUsers = await db.listActiveVerifiedUsers();
      fallbackVerifiedUsers = legacyUsers.filter(
        (u) => u.isActive && u.contactTrust === 'verified' && Boolean(u.phone) && !excludedBotPhones.has(u.phone),
      );
    }
  }

  const targetedPhones = new Set<string>(personalOwnerPhones);
  for (const phones of customParticipantsById.values()) {
    for (const phone of phones) targetedPhones.add(phone);
  }
  if (targetedPhones.size > 0) {
    const loaded = await db.listUsersByPhones([...targetedPhones]);
    customAndPersonalUsers = loaded.filter(
      (u) => u.isActive && Boolean(u.phone) && !excludedBotPhones.has(u.phone),
    );
    if (distinctSenderBotIds.size > 0 && typeof db.listVerifiedPhonesForBot === 'function') {
      const targetPhoneList = customAndPersonalUsers.map((u) => u.phone);
      for (const botId of distinctSenderBotIds) {
        if (!verifiedPhonesByBot.has(botId)) {
          verifiedPhonesByBot.set(botId, await db.listVerifiedPhonesForBot(botId, targetPhoneList));
        } else {
          const extra = await db.listVerifiedPhonesForBot(botId, targetPhoneList);
          const existing = verifiedPhonesByBot.get(botId)!;
          for (const ph of extra) existing.add(ph);
        }
      }
    }
  }

  const userByPhone = new Map<string, db.UserRow>();
  for (const u of fallbackVerifiedUsers) userByPhone.set(u.phone, u);
  for (const list of verifiedUsersByBot.values()) {
    for (const u of list) userByPhone.set(u.phone, u);
  }
  for (const u of customAndPersonalUsers) userByPhone.set(u.phone, u);

  const candidatePhones = [...userByPhone.keys()];
  const dueIds = dueDefinitions.map((d) => d.id);
  const [mutedPhones, completedKeys] = await Promise.all([
    db.listActiveMutedPhones(candidatePhones, date),
    db.listCompletedKeysForDate(candidatePhones, dueIds, date),
  ]);

  for (const reminder of dueDefinitions) {
    // Capture one sender for this scheduled occurrence before recipient fan-out.
    // Missing or invalid stored assignments never silently fall back to primary.
    let senderBotId: string | undefined;
    if (botById) {
      if (!reminder.botId) {
        logger.error(
          { reminderId: reminder.id, error: 'sender_unmatched' },
          '[Scheduler] Skipping due reminder because stored sender bot assignment is missing',
        );
        continue;
      }
      const assignedBot = botById.get(reminder.botId);
      if (!assignedBot) {
        logger.error(
          { reminderId: reminder.id, botId: reminder.botId, error: 'sender_not_found' },
          '[Scheduler] Skipping due reminder because assigned bot does not exist',
        );
        continue;
      }
      if (assignedBot.status !== 'active') {
        logger.info(
          { reminderId: reminder.id, botId: reminder.botId, botStatus: assignedBot.status },
          '[Scheduler] Skipping due reminder because assigned bot is not active',
        );
        continue;
      }
      senderBotId = assignedBot.id;
    } else {
      senderBotId = reminder.botId ?? primaryBotId ?? undefined;
    }

    const verifiedSetForBot = senderBotId ? verifiedPhonesByBot.get(senderBotId) : undefined;
    const isVerifiedForSender = (u: db.UserRow): boolean =>
      verifiedSetForBot ? verifiedSetForBot.has(u.phone) : u.contactTrust === 'verified';

    const policy = resolveEffectiveReminderPolicy(reminder, ops);
    let pool: db.UserRow[];
    if (reminder.scope === 'personal') {
      const owner = reminder.ownerPhone ? userByPhone.get(reminder.ownerPhone) : undefined;
      pool = owner && isVerifiedForSender(owner) ? [owner] : [];
    } else if (reminder.target === 'custom') {
      pool = (customParticipantsById.get(reminder.id) ?? [])
        .map((phone) => userByPhone.get(phone))
        .filter((u): u is db.UserRow => Boolean(u && isVerifiedForSender(u)));
    } else {
      pool = senderBotId && verifiedUsersByBot.has(senderBotId)
        ? verifiedUsersByBot.get(senderBotId)!
        : fallbackVerifiedUsers;
    }

    const eligibleForReminder = pool.filter((user) => {
      if (policy.respectWorkingDays && !userHasWorkingDay(user, day)) return false;
      if (policy.respectMute && mutedPhones.has(user.phone)) return false;
      if (completedKeys.has(`${user.phone}|${reminder.id}`)) return false;
      return true;
    });

    // Shuffle simultaneous recipients per reminder deterministically each day
    // so the same employees are not always placed in the last 5-minute wave.
    const shuffled = deterministicDailyShuffle(eligibleForReminder, {
      date,
      reminderId: reminder.id,
      getPhone: (user) => user.phone,
    });

    for (const user of shuffled) {
      try {
        await dispatchInitial({
          mode: 'scheduled',
          phone: user.phone,
          reminderId: reminder.id,
          name: user.name,
          maxFollowups: policy.maxFollowups,
          date,
          slotTime: minuteLabel,
          ...(senderBotId ? { botId: senderBotId } : {}),
        });
      } catch (error) {
        logger.error({ error, phone: user.phone }, '[Scheduler] Failed sending reminder');
      }
    }

    if (reminder.scheduleType === 'once') {
      await db.setReminderDefinitionActive(reminder.id, false).catch((error: unknown) => {
        logger.warn({ error, reminderId: reminder.id }, '[Scheduler] Failed to auto-deactivate once reminder');
      });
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
  const today = getCurrentDate();
  menaraSyncInFlight = runMenaraIncremental()
    .then(() => undefined, (error: unknown) => error)
    .then(async (failure) => {
      const unreadableEvent = failure instanceof MenaraSyncError && failure.code === 'CONTRACT_ERROR';
      // Any other failure (no first snapshot yet, a cursor Menara rejects) needs a person: a
      // snapshot here could replace newer data with an older roster.
      if (failure && (!unreadableEvent || lastMenaraSnapshotDate === today)) throw failure;
      if (lastMenaraSnapshotDate === today) return;
      if (unreadableEvent) logger.error({ code: failure.code }, '[Scheduler] Menara event unreadable; running a full snapshot');
      // Once a day (and after a restart), a full pass retries phone conflicts solved elsewhere
      // and gets past an event the incremental sync cannot read.
      await runMenaraSnapshot({ dryRun: false });
      lastMenaraSnapshotDate = today;
    })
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
  maybeRunMenaraSync,
};
