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
const whatsapp_1 = require("./whatsapp");
let schedulerRunning = false;
let timer = null;
let lastCheckedMinute = null;
let lastDailyCleanupDate = null;
let lastHealthReportDate = null;
let lastHolidaySyncDate = null;
let lastTickAt = null;
let lastTickDurationMs = 0;
const reminderSentCallbacks = new Set();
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
function userHasWorkingDay(user, day) {
    try {
        const days = JSON.parse(user.hari_kerja ?? JSON.stringify(defaults_1.defaults.HARI_KERJA));
        return days.includes(day);
    }
    catch {
        return defaults_1.defaults.HARI_KERJA.includes(day);
    }
}
function buildReminderMessage(user, type) {
    const template = type === 'pagi' ? defaults_1.defaults.MESSAGES.REMINDER_PAGI : defaults_1.defaults.MESSAGES.REMINDER_SORE;
    return template
        .replace(/\{name\}/g, user.name || user.phone)
        .replace(/\{maxpengingat\}/g, String(user.max_followups ?? 1));
}
async function sendReminder(phone, type, name, maxFollowups = 1) {
    const message = buildReminderMessage({ phone, name, role: 'user', is_active: true, max_followups: maxFollowups }, type);
    const sent = await whatsapp_1.wa.sendMessage(phone, message);
    if (!sent)
        return false;
    metrics_1.metrics.remindersSent.inc({ kind: `initial_${type}` });
    const date = (0, time_1.getCurrentDate)();
    const nowIso = (0, time_1.getCurrentDateTimeIso)();
    if (maxFollowups > 0) {
        await db.upsertAutoResendState({
            phone,
            date,
            type,
            followup_count: 0,
            max_followups: maxFollowups,
            next_run_at: addMinutesToIso(nowIso, defaults_1.defaults.FIBONACCI_INTERVALS[0]),
            name,
        });
    }
    for (const callback of reminderSentCallbacks) {
        callback(phone, type);
    }
    return true;
}
function pickFollowupTemplate(count) {
    if (count <= 2)
        return defaults_1.defaults.MESSAGES.FOLLOWUP_TIER1;
    if (count <= 5)
        return defaults_1.defaults.MESSAGES.FOLLOWUP_TIER2;
    return defaults_1.defaults.MESSAGES.FOLLOWUP_TIER3;
}
function buildFollowupMessage(row) {
    const count = row.followup_count + 1;
    const template = pickFollowupTemplate(count);
    return template
        .replace(/\{count\}/g, String(count))
        .replace(/\{max\}/g, String(row.max_followups))
        .replace(/\{type\}/g, row.type)
        .replace(/\{name\}/g, row.name);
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
    const eligible = users.filter((user) => {
        if (!user.is_active)
            return false;
        if (!user.phone || user.phone === defaults_1.defaults.BOT_PHONE)
            return false;
        return userHasWorkingDay(user, day);
    });
    const reminders = [];
    for (const user of eligible) {
        const pagi = user.reminder_pagi ?? defaults_1.defaults.REMINDER_PAGI;
        const sore = user.reminder_sore ?? defaults_1.defaults.REMINDER_SORE;
        if (pagi === minuteLabel)
            reminders.push({ user, type: 'pagi' });
        if (sore === minuteLabel)
            reminders.push({ user, type: 'sore' });
    }
    for (const reminder of reminders) {
        try {
            const onLeave = await db.getActiveLeaves(reminder.user.phone, date);
            if (onLeave.length > 0)
                continue;
            const existing = await db.getAttendanceToday(reminder.user.phone, reminder.type, date);
            if (existing)
                continue;
            await sendReminder(reminder.user.phone, reminder.type, reminder.user.name, reminder.user.max_followups ?? 1);
        }
        catch (error) {
            logger_1.logger.error({ error, phone: reminder.user.phone }, '[Scheduler] Failed sending reminder');
        }
    }
}
async function processDueAutoResends() {
    const nowIso = (0, time_1.getCurrentDateTimeIso)();
    const dueRows = await db.getDueAutoResendStates(nowIso);
    for (const row of dueRows) {
        const attendance = await db.getAttendanceToday(row.phone, row.type, row.date);
        if (attendance) {
            await db.removeAutoResendState(row.phone, row.date, row.type);
            continue;
        }
        if (row.followup_count >= row.max_followups) {
            await db.removeAutoResendState(row.phone, row.date, row.type);
            continue;
        }
        const claimRunAt = addMinutesToIso(nowIso, 1);
        const claimed = await db.tryClaimAutoResendState(row.phone, row.date, row.type, row.followup_count, claimRunAt);
        if (!claimed)
            continue;
        const idempotencyKey = `${row.phone}|${row.date}|${row.type}|${row.followup_count + 1}`;
        const isFirstDispatch = await db.markMessageDispatched(idempotencyKey);
        if (!isFirstDispatch) {
            logger_1.logger.warn({ idempotencyKey }, '[Scheduler] Skipping duplicate follow-up dispatch');
            continue;
        }
        const sent = await whatsapp_1.wa.sendMessage(row.phone, buildFollowupMessage(row));
        if (!sent)
            continue;
        metrics_1.metrics.remindersSent.inc({ kind: `followup_${row.type}` });
        const nextCount = row.followup_count + 1;
        if (nextCount >= row.max_followups) {
            await db.removeAutoResendState(row.phone, row.date, row.type);
            continue;
        }
        const nextInterval = defaults_1.defaults.FIBONACCI_INTERVALS[nextCount] ?? defaults_1.defaults.FIBONACCI_INTERVALS.at(-1) ?? 377;
        await db.upsertAutoResendState({
            ...row,
            followup_count: nextCount,
            next_run_at: addMinutesToIso(nowIso, nextInterval),
        });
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
            logger_1.logger.warn({ error, year }, '[Scheduler] Holiday sync fetch failed');
        }
    }
    if (rows.length > 0) {
        await db.replaceNationalHolidays(rows);
        logger_1.logger.info({ count: rows.length }, '[Scheduler] National holidays synced');
    }
}
async function processDailyOperations(currentMinute) {
    const currentDate = (0, time_1.getCurrentDate)();
    if (currentMinute === '00:00' && lastDailyCleanupDate !== currentDate) {
        lastDailyCleanupDate = currentDate;
        await db.clearDailyRuntimeState(currentDate);
        logger_1.logger.info({ currentDate }, '[Scheduler] Daily cleanup completed');
    }
    const healthMinute = `${String(env_1.env.HEALTH_REPORT_HOUR).padStart(2, '0')}:${String(env_1.env.HEALTH_REPORT_MINUTE).padStart(2, '0')}`;
    if (currentMinute === healthMinute && lastHealthReportDate !== currentDate) {
        lastHealthReportDate = currentDate;
        const stats = await db.getUserStatsForDate(currentDate);
        const report = defaults_1.defaults.MESSAGES.DAILY_HEALTH_REPORT
            .replace('{date}', currentDate)
            .replace('{time}', (0, time_1.getCurrentTime)())
            .replace('{wa_status}', whatsapp_1.wa.getIsReady() ? 'connected' : 'disconnected')
            .replace('{db_status}', env_1.env.DATABASE_URL ? 'connected' : 'memory-mode')
            .replace('{total_users}', String(stats.totalUsers))
            .replace('{active_users}', String(stats.activeUsers))
            .replace('{on_leave}', String(stats.onLeaveToday))
            .replace('{pagi_count}', String(stats.attendancePagiToday))
            .replace('{sore_count}', String(stats.attendanceSoreToday));
        await whatsapp_1.wa.sendToAdmins(report);
        logger_1.logger.info('[Scheduler] Daily health report sent');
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
            logger_1.logger.error({ error }, '[Scheduler] Tick error');
        });
    }, interval);
    logger_1.logger.info({ interval }, '[Scheduler] Started');
}
function stopScheduler() {
    schedulerRunning = false;
    if (timer)
        clearInterval(timer);
    timer = null;
    logger_1.logger.info({ date: (0, time_1.getCurrentDate)() }, '[Scheduler] Stopped');
}
function getSchedulerHealth() {
    return {
        running: schedulerRunning,
        lastTickAt,
        lastTickDurationMs,
    };
}
function onReminderSent(callback) {
    reminderSentCallbacks.add(callback);
    return () => reminderSentCallbacks.delete(callback);
}
async function stopAutoResend(phone, type, date) {
    await db.removeAutoResendState(phone, date, type);
}
exports._test = {
    getMinutesSinceLastCheck,
    formatMinuteLabel,
    resetLastCheckedMinute: () => {
        lastCheckedMinute = null;
    },
};
