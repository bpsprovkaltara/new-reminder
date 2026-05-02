"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports._test = void 0;
exports.startScheduler = startScheduler;
exports.stopScheduler = stopScheduler;
exports.getSchedulerHealth = getSchedulerHealth;
exports.onReminderSent = onReminderSent;
exports.stopAutoResend = stopAutoResend;
exports.sendReminder = sendReminder;
const logger_1 = require("../logger");
const defaults_1 = require("../config/defaults");
const env_1 = require("../config/env");
const time_1 = require("../config/time");
const metrics_1 = require("../metrics");
const db = __importStar(require("../db/database"));
const reminder_events_1 = require("./reminder-events");
const reminder_queue_1 = require("../queues/reminder-queue");
const whatsapp_1 = require("./whatsapp");
const reminder_eligibility_service_1 = require("../services/reminder-eligibility.service");
const followup_message_service_1 = require("../services/followup-message.service");
let schedulerRunning = false;
let timer = null;
let lastCheckedMinute = null;
let lastDailyCleanupDate = null;
let lastHealthReportDate = null;
let lastHolidaySyncDate = null;
let lastTickAt = null;
let lastTickDurationMs = 0;
function parseMinuteLabel(label) {
    const [h, m] = label.split(':').map(Number);
    return h * 60 + m;
}
function formatMinuteLabel(totalMinutes) {
    const normalized = ((totalMinutes % 1440) + 1440) % 1440;
    const hour = Math.floor(normalized / 60);
    const minute = normalized % 60;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
function getMinutesSinceLastCheck(currentMinute) {
    if (!lastCheckedMinute) {
        lastCheckedMinute = currentMinute;
        return [currentMinute];
    }
    const previous = parseMinuteLabel(lastCheckedMinute);
    const current = parseMinuteLabel(currentMinute);
    const distance = current >= previous ? current - previous : (1440 - previous + current);
    const boundedDistance = Math.min(5, Math.max(1, distance));
    const minutes = [];
    for (let offset = 1; offset <= boundedDistance; offset += 1) {
        minutes.push(formatMinuteLabel(previous + offset));
    }
    lastCheckedMinute = currentMinute;
    return minutes;
}
async function sendReminder(phone, reminder, name, maxFollowups = 1, ctx) {
    const date = ctx?.date ?? (0, time_1.getCurrentDate)();
    const slotTime = ctx?.slotTime ?? (0, time_1.getCurrentTime)();
    let deliveryId;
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
        await (0, reminder_queue_1.enqueueInitialReminder)({
            phone,
            reminderId: reminder.id,
            name,
            maxFollowups,
            date,
            deliveryId,
        });
        return true;
    }
    catch (error) {
        if (deliveryId) {
            try {
                await db.markReminderDeliveryFailedEnqueue(deliveryId, error instanceof Error ? error.message : String(error));
            }
            catch (markErr) {
                logger_1.logScheduler.warn({ markErr, deliveryId }, '[Scheduler] Failed to mark delivery FAILED');
            }
        }
        logger_1.logScheduler.error({ error, phone }, '[Scheduler] Failed to enqueue reminder');
        return false;
    }
}
function addMinutesToIso(iso, minutes) {
    const date = new Date(iso);
    date.setMinutes(date.getMinutes() + minutes);
    return date.toISOString();
}
async function dispatchRemindersForMinute(minuteLabel) {
    const date = (0, time_1.getCurrentDate)();
    if (await db.isHoliday(date)) {
        return;
    }
    const users = await db.getAllUsers();
    const day = (0, time_1.getCurrentDay)();
    const userByPhone = new Map(users.map((u) => [u.phone, u]));
    const eligible = users.filter((user) => {
        if (!user.is_active)
            return false;
        if (!user.phone || user.phone === defaults_1.defaults.BOT_PHONE)
            return false;
        return (0, reminder_eligibility_service_1.userHasWorkingDay)(user, day);
    });
    const definitions = await db.listReminderDefinitions(false);
    const reminders = [];
    for (const user of eligible) {
        for (const reminder of definitions) {
            if (reminder.target !== 'all_active')
                continue;
            if (reminder.time !== minuteLabel)
                continue;
            try {
                const days = JSON.parse(reminder.days);
                if (!days.includes(day))
                    continue;
            }
            catch {
                continue;
            }
            reminders.push({ user, reminder });
        }
    }
    for (const reminder of definitions) {
        if (reminder.target !== 'custom')
            continue;
        if (reminder.time !== minuteLabel)
            continue;
        let days;
        try {
            days = JSON.parse(reminder.days);
            if (!days.includes(day))
                continue;
        }
        catch {
            continue;
        }
        const phones = await db.listReminderParticipantPhones(reminder.id);
        for (const phone of phones) {
            const user = userByPhone.get(phone);
            if (!user || !user.is_active)
                continue;
            if (!user.phone || user.phone === defaults_1.defaults.BOT_PHONE)
                continue;
            if (!(0, reminder_eligibility_service_1.userHasWorkingDay)(user, day))
                continue;
            reminders.push({ user, reminder });
        }
    }
    for (const reminder of reminders) {
        try {
            const onLeave = await db.getActiveLeaves(reminder.user.phone, date);
            if (onLeave.length > 0)
                continue;
            const existing = await db.getReminderCompletion(reminder.user.phone, reminder.reminder.id, date);
            if (existing)
                continue;
            await sendReminder(reminder.user.phone, reminder.reminder, reminder.user.name, reminder.reminder.max_followups ?? reminder.user.max_followups ?? 1, { date, slotTime: minuteLabel });
        }
        catch (error) {
            logger_1.logScheduler.error({ error, phone: reminder.user.phone }, '[Scheduler] Failed sending reminder');
        }
    }
}
async function processDueAutoResends() {
    const nowIso = (0, time_1.getCurrentDateTimeIso)();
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
        const claimed = await db.tryClaimAutoResendState(row.phone, row.date, reminderId, row.followup_count, claimRunAt);
        if (!claimed)
            continue;
        const idempotencyKey = `${row.phone}|${row.date}|${reminderId}|${row.followup_count + 1}`;
        const isFirstDispatch = await db.markMessageDispatched(idempotencyKey);
        if (!isFirstDispatch) {
            logger_1.logScheduler.warn({ idempotencyKey }, '[Scheduler] Skipping duplicate follow-up dispatch');
            continue;
        }
        let deliveryId;
        try {
            const d = await db.createReminderDeliveryQueued({
                phone: row.phone,
                date: row.date,
                reminderId,
                kind: 'FOLLOWUP',
                followupSeq: row.followup_count + 1,
                slotTime: 'followup',
            });
            deliveryId = d.id;
            await (0, reminder_queue_1.enqueueFollowupReminder)({
                phone: row.phone,
                reminderId,
                date: row.date,
                idempotencyKey,
                message: (0, followup_message_service_1.buildFollowupMessage)(row),
                maxFollowups: row.max_followups,
                name: row.name,
                reminderTitle: row.reminder_title ?? row.reminder_id ?? reminderId,
                prevFollowupCount: row.followup_count,
                deliveryId,
            });
        }
        catch (error) {
            if (deliveryId) {
                try {
                    await db.markReminderDeliveryFailedEnqueue(deliveryId, error instanceof Error ? error.message : String(error));
                }
                catch (markErr) {
                    logger_1.logScheduler.warn({ markErr, deliveryId }, '[Scheduler] Failed to mark follow-up delivery FAILED');
                }
            }
            logger_1.logScheduler.error({ error, phone: row.phone }, '[Scheduler] Failed to enqueue follow-up');
        }
    }
}
async function runHolidaySync() {
    if (!env_1.env.HOLIDAY_SYNC_ENABLED)
        return;
    const years = [new Date().getFullYear(), new Date().getFullYear() + 1];
    const rows = [];
    for (const year of years) {
        try {
            const response = await fetch(`https://libur.deno.dev/api?year=${year}`);
            if (!response.ok)
                continue;
            const data = (await response.json());
            for (const item of data) {
                rows.push({ date: item.date, name: item.summary });
            }
        }
        catch (error) {
            logger_1.logScheduler.warn({ error, year }, '[Scheduler] Holiday sync fetch failed');
        }
    }
    if (rows.length > 0) {
        await db.replaceNationalHolidays(rows);
        logger_1.logScheduler.info({ count: rows.length }, '[Scheduler] National holidays synced');
    }
}
async function processDailyOperations(currentMinute) {
    const currentDate = (0, time_1.getCurrentDate)();
    if (currentMinute === '00:00' && lastDailyCleanupDate !== currentDate) {
        lastDailyCleanupDate = currentDate;
        await db.clearDailyRuntimeState(currentDate);
        logger_1.logScheduler.info({ currentDate }, '[Scheduler] Daily cleanup completed');
    }
    const healthMinute = `${String(env_1.env.HEALTH_REPORT_HOUR).padStart(2, '0')}:${String(env_1.env.HEALTH_REPORT_MINUTE).padStart(2, '0')}`;
    if (currentMinute === healthMinute && lastHealthReportDate !== currentDate) {
        lastHealthReportDate = currentDate;
        const stats = await db.getUserStatsForDate(currentDate);
        const report = defaults_1.defaults.MESSAGES.DAILY_HEALTH_REPORT
            .replace('{date}', currentDate)
            .replace('{time}', (0, time_1.getCurrentTime)())
            .replace('{wa_status}', env_1.env.REMINDER_ROLE === 'scheduler' ? 'delegated_to_worker' : (whatsapp_1.wa.getIsReady() ? 'connected' : 'disconnected'))
            .replace('{db_status}', 'connected')
            .replace('{total_users}', String(stats.totalUsers))
            .replace('{active_users}', String(stats.activeUsers))
            .replace('{on_leave}', String(stats.onLeaveToday))
            .replace('{completion_summary}', stats.completionSummary.length > 0
            ? stats.completionSummary.map((item) => `${item.title}: ${item.count}`).join(', ')
            : '-');
        if (env_1.env.REMINDER_ROLE === 'scheduler') {
            logger_1.logScheduler.info({ report }, '[Scheduler] Daily health report (scheduler role; not sent via WhatsApp)');
        }
        else {
            const { baileysMessaging } = await Promise.resolve().then(() => __importStar(require('../adapters/messaging/baileys.adapter')));
            const admins = await db.getAllAdmins();
            const targets = new Set();
            if (defaults_1.defaults.PRIMARY_ADMIN)
                targets.add(defaults_1.defaults.PRIMARY_ADMIN);
            for (const a of admins)
                targets.add(a.phone);
            for (const to of targets) {
                await baileysMessaging.sendText(to, report);
            }
            logger_1.logScheduler.info('[Scheduler] Daily health report sent');
        }
    }
    const holidayMinute = `${String(env_1.env.HOLIDAY_SYNC_HOUR).padStart(2, '0')}:${String(env_1.env.HOLIDAY_SYNC_MINUTE).padStart(2, '0')}`;
    if (currentMinute === holidayMinute && lastHolidaySyncDate !== currentDate) {
        lastHolidaySyncDate = currentDate;
        await runHolidaySync();
    }
}
async function tickScheduler() {
    const tickTimer = metrics_1.metrics.schedulerTickDuration.startTimer();
    const startedAt = Date.now();
    const currentMinute = (0, time_1.getCurrentTime)();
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
function startScheduler() {
    if (schedulerRunning)
        return;
    schedulerRunning = true;
    lastCheckedMinute = null;
    const speed = (0, time_1.getSpeedMultiplier)();
    const interval = speed > 1
        ? Math.max(1000, Math.floor(60000 / speed))
        : 60000;
    void tickScheduler();
    timer = setInterval(() => {
        void tickScheduler().catch((error) => {
            logger_1.logScheduler.error({ error }, '[Scheduler] Tick error');
        });
    }, interval);
    logger_1.logScheduler.info({ interval }, '[Scheduler] Started');
}
function stopScheduler() {
    schedulerRunning = false;
    if (timer)
        clearInterval(timer);
    timer = null;
    logger_1.logScheduler.info({ date: (0, time_1.getCurrentDate)() }, '[Scheduler] Stopped');
}
function getSchedulerHealth() {
    return {
        running: schedulerRunning,
        lastTickAt,
        lastTickDurationMs,
    };
}
function onReminderSent(callback) {
    return (0, reminder_events_1.onReminderSent)(callback);
}
async function stopAutoResend(phone, reminderId, date) {
    await db.removeAutoResendState(phone, date, reminderId);
}
exports._test = {
    getMinutesSinceLastCheck,
    formatMinuteLabel,
    resetLastCheckedMinute: () => {
        lastCheckedMinute = null;
    },
};
