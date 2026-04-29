"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.configure = configure;
exports.getCurrentDate = getCurrentDate;
exports.getCurrentTime = getCurrentTime;
exports.getCurrentDateTimeIso = getCurrentDateTimeIso;
exports.getCurrentDay = getCurrentDay;
exports.isSimulated = isSimulated;
exports.getStatusLabel = getStatusLabel;
exports.getSpeedMultiplier = getSpeedMultiplier;
let simulated = false;
let simulatedDate = null;
let simulatedTime = null;
let simulatedDay = null;
let startedAtMs = Date.now();
let speedMultiplier = 1;
function formatDateInWita(date) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Makassar',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(date);
}
function formatTimeInWita(date) {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Makassar',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(date);
}
function validateTime(value) {
    if (!/^\d{2}:\d{2}$/.test(value)) {
        throw new Error(`Invalid --time value "${value}", expected HH:MM`);
    }
    const [hour, minute] = value.split(':').map(Number);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        throw new Error(`Invalid --time value "${value}", out of range`);
    }
}
function validateDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`Invalid --date value "${value}", expected YYYY-MM-DD`);
    }
}
function getSimulatedNow() {
    const baseDate = simulatedDate ?? formatDateInWita(new Date());
    const baseTime = simulatedTime ?? '00:00';
    const [hour, minute] = baseTime.split(':').map(Number);
    const base = new Date(`${baseDate}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`);
    const elapsedMs = Date.now() - startedAtMs;
    const advancedMs = elapsedMs * speedMultiplier;
    return new Date(base.getTime() + advancedMs);
}
function configure(options) {
    simulated = Boolean(options.time || options.date || options.day || options.speed);
    startedAtMs = Date.now();
    speedMultiplier = Math.max(1, Number.parseInt(options.speed ?? '1', 10) || 1);
    if (options.time) {
        validateTime(options.time);
        simulatedTime = options.time;
    }
    else {
        simulatedTime = null;
    }
    if (options.date) {
        validateDate(options.date);
        simulatedDate = options.date;
    }
    else {
        simulatedDate = null;
    }
    if (options.day !== undefined) {
        const parsed = Number.parseInt(options.day, 10);
        if (Number.isNaN(parsed) || parsed < 0 || parsed > 6) {
            throw new Error(`Invalid --day value "${options.day}", expected 0..6`);
        }
        simulatedDay = parsed;
    }
    else {
        simulatedDay = null;
    }
}
function getCurrentDate() {
    if (!simulated)
        return formatDateInWita(new Date());
    return formatDateInWita(getSimulatedNow());
}
function getCurrentTime() {
    if (!simulated)
        return formatTimeInWita(new Date());
    return formatTimeInWita(getSimulatedNow());
}
function getCurrentDateTimeIso() {
    const date = getCurrentDate();
    const time = getCurrentTime();
    return `${date}T${time}:00+08:00`;
}
function getCurrentDay() {
    if (simulatedDay !== null)
        return simulatedDay;
    const d = simulated ? getSimulatedNow() : new Date();
    const weekday = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Makassar',
        weekday: 'short',
    }).format(d);
    const map = {
        Sun: 0,
        Mon: 1,
        Tue: 2,
        Wed: 3,
        Thu: 4,
        Fri: 5,
        Sat: 6,
    };
    return map[weekday] ?? 0;
}
function isSimulated() {
    return simulated;
}
function getStatusLabel() {
    if (!simulated)
        return 'production';
    return `simulated x${speedMultiplier}`;
}
function getSpeedMultiplier() {
    return speedMultiplier;
}
