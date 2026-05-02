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
exports.connect = connect;
exports.close = close;
exports.getUser = getUser;
exports.upsertUser = upsertUser;
exports.updateUserSetting = updateUserSetting;
exports.removeUser = removeUser;
exports.getAllUsers = getAllUsers;
exports.isAdmin = isAdmin;
exports.saveFlowState = saveFlowState;
exports.getFlowState = getFlowState;
exports.clearFlowState = clearFlowState;
exports.checkRateLimit = checkRateLimit;
exports.setPendingReminderContext = setPendingReminderContext;
exports.getPendingReminderContext = getPendingReminderContext;
exports.clearPendingReminderContext = clearPendingReminderContext;
exports.clearAllPendingReminderContexts = clearAllPendingReminderContexts;
exports.clearDailyRuntimeState = clearDailyRuntimeState;
exports.isHoliday = isHoliday;
exports.getHoliday = getHoliday;
exports.addHoliday = addHoliday;
exports.replaceNationalHolidays = replaceNationalHolidays;
exports.getActiveLeaves = getActiveLeaves;
exports.addLeaveRequest = addLeaveRequest;
exports.findOverlappingLeave = findOverlappingLeave;
exports.getLeaveById = getLeaveById;
exports.setLeaveStatus = setLeaveStatus;
exports.getAllLeaves = getAllLeaves;
exports.cancelLeave = cancelLeave;
exports.getDefaultReminderPagi = getDefaultReminderPagi;
exports.getDefaultReminderSore = getDefaultReminderSore;
exports.setDefaultReminderTime = setDefaultReminderTime;
exports.listReminderDefinitions = listReminderDefinitions;
exports.getReminderDefinitionById = getReminderDefinitionById;
exports.createReminderDeliveryQueued = createReminderDeliveryQueued;
exports.updateReminderDelivery = updateReminderDelivery;
exports.markReminderDeliveryFailedEnqueue = markReminderDeliveryFailedEnqueue;
exports.setReminderDeliveryBullJobId = setReminderDeliveryBullJobId;
exports.markReminderDeliveryFailedIfStillQueued = markReminderDeliveryFailedIfStillQueued;
exports.upsertReminderDefinition = upsertReminderDefinition;
exports.setReminderDefinitionActive = setReminderDefinitionActive;
exports.getReminderCompletion = getReminderCompletion;
exports.getReminderHistory = getReminderHistory;
exports.confirmReminderCompletion = confirmReminderCompletion;
exports.getAttendanceToday = getAttendanceToday;
exports.getAttendanceHistory = getAttendanceHistory;
exports.confirmAttendance = confirmAttendance;
exports.upsertAutoResendState = upsertAutoResendState;
exports.getDueAutoResendStates = getDueAutoResendStates;
exports.tryClaimAutoResendState = tryClaimAutoResendState;
exports.markMessageDispatched = markMessageDispatched;
exports.removeAutoResendState = removeAutoResendState;
exports.getAllActiveUsers = getAllActiveUsers;
exports.getAllAdmins = getAllAdmins;
exports.getUpcomingHolidays = getUpcomingHolidays;
exports.getUserStatsForDate = getUserStatsForDate;
exports.listReminderParticipantPhones = listReminderParticipantPhones;
exports.addReminderParticipant = addReminderParticipant;
exports.removeReminderParticipant = removeReminderParticipant;
exports.countReminderParticipants = countReminderParticipants;
exports.listDeliveriesPaged = listDeliveriesPaged;
exports.countDeliveriesByDateStatus = countDeliveriesByDateStatus;
exports.listRecentDeliveryFailures = listRecentDeliveryFailures;
exports.listUsersSearchWeb = listUsersSearchWeb;
exports.findAdminUserByEmail = findAdminUserByEmail;
exports.findAdminUserById = findAdminUserById;
exports.createAdminUser = createAdminUser;
exports.countAdminUsers = countAdminUsers;
exports.createAdminRefreshToken = createAdminRefreshToken;
exports.findAdminRefreshByHash = findAdminRefreshByHash;
exports.findAdminRefreshAnyByHash = findAdminRefreshAnyByHash;
exports.revokeAdminRefreshFamily = revokeAdminRefreshFamily;
exports.markAdminRefreshRotated = markAdminRefreshRotated;
exports.revokeAdminRefreshById = revokeAdminRefreshById;
exports.listApiKeysActive = listApiKeysActive;
exports.createApiKeyRecord = createApiKeyRecord;
exports.verifyApiKeyRaw = verifyApiKeyRaw;
exports.revokeApiKeyById = revokeApiKeyById;
exports.writeAdminAudit = writeAdminAudit;
exports.listAdminAuditRecent = listAdminAuditRecent;
const env_1 = require("../config/env");
const prisma_1 = require("../infra/prisma");
const userRepo = __importStar(require("../repositories/user.repository"));
const reminderRepo = __importStar(require("../repositories/reminder.repository"));
const flowRepo = __importStar(require("../repositories/flow.repository"));
const pendingRepo = __importStar(require("../repositories/pending.repository"));
const autoResendRepo = __importStar(require("../repositories/auto-resend.repository"));
const sentRepo = __importStar(require("../repositories/sent-message.repository"));
const rateRepo = __importStar(require("../repositories/rate-limit.repository"));
const leaveRepo = __importStar(require("../repositories/leave.repository"));
const holidayRepo = __importStar(require("../repositories/holiday.repository"));
const settingsRepo = __importStar(require("../repositories/settings.repository"));
const reminderDeliveryRepo = __importStar(require("../repositories/reminder-delivery.repository"));
const reminderParticipantRepo = __importStar(require("../repositories/reminder-participant.repository"));
const adminUserRepo = __importStar(require("../repositories/admin-user.repository"));
const adminRefreshRepo = __importStar(require("../repositories/admin-refresh-token.repository"));
const apiKeyRepo = __importStar(require("../repositories/api-key.repository"));
const adminAuditRepo = __importStar(require("../repositories/admin-audit.repository"));
let defaultReminderPagi = '07:25';
let defaultReminderSore = '16:05';
function p() {
    return (0, prisma_1.getPrisma)();
}
async function connect() {
    if (!env_1.env.DATABASE_URL?.trim()) {
        throw new Error('DATABASE_URL is required');
    }
    await (0, prisma_1.getPrisma)().$connect();
    defaultReminderPagi = (await settingsRepo.getSetting(p(), 'default_reminder_pagi')) ?? defaultReminderPagi;
    defaultReminderSore = (await settingsRepo.getSetting(p(), 'default_reminder_sore')) ?? defaultReminderSore;
}
async function close() {
    await (0, prisma_1.disconnectPrisma)();
}
async function getUser(phone) {
    return userRepo.findUserByPhone(p(), phone);
}
async function upsertUser(phone, name, role = 'user') {
    await userRepo.upsertUserRow(p(), phone, name, role);
}
async function updateUserSetting(phone, field, value) {
    const map = {
        reminder_pagi: 'reminderPagi',
        reminder_sore: 'reminderSore',
        hari_kerja: 'hariKerja',
        max_followups: 'maxFollowups',
        is_active: 'isActive',
    };
    const prismaField = map[field];
    let v = value;
    if (field === 'hari_kerja' && typeof value === 'string') {
        try {
            v = JSON.parse(value);
        }
        catch {
            v = value;
        }
    }
    await userRepo.updateUserField(p(), phone, prismaField, v);
}
async function removeUser(phone) {
    await userRepo.deleteUserCascade(p(), phone);
}
async function getAllUsers() {
    return userRepo.listAllUsers(p());
}
async function isAdmin(phone) {
    const user = await getUser(phone);
    return user?.role === 'admin';
}
async function saveFlowState(phone, kind, data) {
    await flowRepo.saveFlow(p(), phone, kind, data);
}
async function getFlowState(phone) {
    return flowRepo.getFlow(p(), phone);
}
async function clearFlowState(phone) {
    await flowRepo.clearFlow(p(), phone);
}
async function checkRateLimit(phone, maxMessages, windowSeconds) {
    return rateRepo.checkAndRecord(p(), phone, maxMessages, windowSeconds);
}
async function setPendingReminderContext(phone, reminderId, date) {
    await pendingRepo.setPending(p(), phone, reminderId, date);
}
async function getPendingReminderContext(phone, date) {
    return pendingRepo.getPending(p(), phone, date);
}
async function clearPendingReminderContext(phone, date) {
    await pendingRepo.clearPending(p(), phone, date);
}
async function clearAllPendingReminderContexts() {
    await pendingRepo.clearAllPending(p());
}
async function clearDailyRuntimeState(currentDate) {
    await flowRepo.clearAllFlows(p());
    await pendingRepo.deletePendingOlderThan(p(), currentDate);
    await autoResendRepo.deleteAutoResendOlderThan(p(), currentDate);
}
async function isHoliday(date) {
    return holidayRepo.existsOnDate(p(), date);
}
async function getHoliday(date) {
    return holidayRepo.findOne(p(), date);
}
async function addHoliday(date, name, isNational = false) {
    await holidayRepo.upsertHoliday(p(), date, name, isNational);
}
async function replaceNationalHolidays(rows) {
    await holidayRepo.replaceNational(p(), rows);
}
async function getActiveLeaves(phone, date) {
    return leaveRepo.listActiveForDate(p(), phone, date);
}
async function addLeaveRequest(phone, startDate, endDate, reason, status) {
    return leaveRepo.createLeave(p(), phone, startDate, endDate, reason, status);
}
async function findOverlappingLeave(phone, startDate, endDate) {
    return leaveRepo.findOverlap(p(), phone, startDate, endDate);
}
async function getLeaveById(id) {
    return leaveRepo.findById(p(), id);
}
async function setLeaveStatus(id, status) {
    await leaveRepo.setStatus(p(), id, status);
}
async function getAllLeaves(phone) {
    return leaveRepo.listByPhone(p(), phone);
}
async function cancelLeave(id, phone) {
    await leaveRepo.cancelForPhone(p(), id, phone);
}
async function getDefaultReminderPagi() {
    const v = await settingsRepo.getSetting(p(), 'default_reminder_pagi');
    return v ?? defaultReminderPagi;
}
async function getDefaultReminderSore() {
    const v = await settingsRepo.getSetting(p(), 'default_reminder_sore');
    return v ?? defaultReminderSore;
}
async function setDefaultReminderTime(type, timeValue) {
    const key = type === 'pagi' ? 'default_reminder_pagi' : 'default_reminder_sore';
    const oldDefault = type === 'pagi' ? await getDefaultReminderPagi() : await getDefaultReminderSore();
    await settingsRepo.upsertSetting(p(), key, timeValue);
    if (type === 'pagi')
        defaultReminderPagi = timeValue;
    else
        defaultReminderSore = timeValue;
    const updatedCount = await userRepo.updateDefaultReminderTimes(p(), type === 'pagi' ? 'pagi' : 'sore', timeValue);
    const rid = type === 'pagi' ? 'absen_pagi' : 'absen_sore';
    await p().reminderDefinition.updateMany({
        where: { id: rid },
        data: { time: timeValue },
    });
    return {
        oldDefault,
        newDefault: timeValue,
        updatedCount,
    };
}
async function listReminderDefinitions(includeInactive = false) {
    return reminderRepo.listDefinitions(p(), includeInactive);
}
async function getReminderDefinitionById(id) {
    return reminderRepo.findDefinitionById(p(), id);
}
async function createReminderDeliveryQueued(input) {
    return reminderDeliveryRepo.createQueued(p(), input);
}
async function updateReminderDelivery(id, data) {
    await reminderDeliveryRepo.updateById(p(), id, data);
}
async function markReminderDeliveryFailedEnqueue(id, message) {
    await reminderDeliveryRepo.markFailedEnqueue(p(), id, message);
}
async function setReminderDeliveryBullJobId(id, bullJobId) {
    await reminderDeliveryRepo.setBullJobId(p(), id, bullJobId);
}
async function markReminderDeliveryFailedIfStillQueued(id, message) {
    await reminderDeliveryRepo.markFailedIfStillQueued(p(), id, message);
}
async function upsertReminderDefinition(reminder) {
    await reminderRepo.upsertDefinition(p(), reminder);
}
async function setReminderDefinitionActive(id, isActive) {
    return reminderRepo.setDefinitionActive(p(), id, isActive);
}
async function getReminderCompletion(phone, reminderId, date) {
    return reminderRepo.findCompletion(p(), phone, reminderId, date);
}
async function getReminderHistory(phone, limit = 14) {
    return reminderRepo.listCompletionHistory(p(), phone, limit);
}
async function confirmReminderCompletion(phone, reminderId, method, date, confirmedAt) {
    return reminderRepo.upsertCompletion(p(), phone, date, reminderId, confirmedAt, method);
}
async function getAttendanceToday(phone, type, date) {
    return reminderRepo.getAttendanceToday(p(), phone, type, date);
}
async function getAttendanceHistory(phone, limit = 14) {
    const rows = await reminderRepo.listCompletionHistory(p(), phone, limit);
    return rows.map((row) => ({
        phone: row.phone,
        date: row.date,
        type: row.reminder_id === 'absen_pagi' ? 'pagi' : row.reminder_id === 'absen_sore' ? 'sore' : row.reminder_id,
        confirmed_at: row.confirmed_at,
        method: row.method,
    }));
}
async function confirmAttendance(phone, type, method, date, confirmedAt) {
    return reminderRepo.confirmAttendanceRecord(p(), phone, type, method, date, confirmedAt);
}
async function upsertAutoResendState(record) {
    await autoResendRepo.upsertAutoResend(p(), record);
}
async function getDueAutoResendStates(nowIso) {
    return autoResendRepo.listDueAutoResend(p(), nowIso);
}
async function tryClaimAutoResendState(phone, date, reminderId, expectedCount, nextRunAt) {
    return autoResendRepo.tryClaim(p(), phone, date, reminderId, expectedCount, nextRunAt);
}
async function markMessageDispatched(idempotencyKey) {
    return sentRepo.markDispatchedOnce(p(), idempotencyKey);
}
async function removeAutoResendState(phone, date, reminderId) {
    await autoResendRepo.removeAutoResend(p(), phone, date, reminderId);
}
async function getAllActiveUsers() {
    return userRepo.listActivePhones(p());
}
async function getAllAdmins() {
    return userRepo.listAdminPhones(p());
}
async function getUpcomingHolidays(limit = 10) {
    const from = new Date().toISOString().slice(0, 10);
    return holidayRepo.listUpcoming(p(), from, limit);
}
async function getUserStatsForDate(date) {
    const prisma = p();
    const [totalUsers, activeUsers, leavePhones, summaryRows] = await Promise.all([
        prisma.user.count(),
        prisma.user.count({ where: { isActive: true } }),
        prisma.leaveRequest.groupBy({
            by: ['phone'],
            where: {
                status: 'approved',
                startDate: { lte: date },
                endDate: { gte: date },
            },
        }),
        prisma.reminderCompletion.groupBy({
            by: ['reminderId'],
            where: { date },
            _count: { reminderId: true },
        }),
    ]);
    const titles = await prisma.reminderDefinition.findMany({
        select: { id: true, title: true },
    });
    const titleById = new Map(titles.map((t) => [t.id, t.title]));
    return {
        totalUsers,
        activeUsers,
        onLeaveToday: leavePhones.length,
        completionSummary: summaryRows.map((row) => ({
            reminderId: row.reminderId,
            title: titleById.get(row.reminderId) ?? row.reminderId,
            count: row._count.reminderId,
        })),
    };
}
/** --- Reminder participants (custom target) --- */
async function listReminderParticipantPhones(reminderId) {
    return reminderParticipantRepo.listPhonesForReminder(p(), reminderId);
}
async function addReminderParticipant(reminderId, phone, createdByAdminId) {
    await reminderParticipantRepo.addParticipant(p(), { reminderId, phone, createdByAdminId });
}
async function removeReminderParticipant(reminderId, phone) {
    return reminderParticipantRepo.removeParticipant(p(), reminderId, phone);
}
async function countReminderParticipants(reminderId) {
    return reminderParticipantRepo.countForReminder(p(), reminderId);
}
/** --- Deliveries (dashboard) --- */
async function listDeliveriesPaged(filter, take, cursor) {
    return reminderDeliveryRepo.listDeliveriesPaged(p(), filter, { take, cursor });
}
async function countDeliveriesByDateStatus(date) {
    return reminderDeliveryRepo.countByDateAndStatus(p(), date);
}
async function listRecentDeliveryFailures(take) {
    return reminderDeliveryRepo.listRecentFailures(p(), take);
}
/** --- Users search (dashboard) --- */
async function listUsersSearchWeb(q, take, skip) {
    return userRepo.listUsersSearch(p(), { q, take, skip });
}
/** --- Admin users / refresh tokens / API keys / audit --- */
async function findAdminUserByEmail(email) {
    return adminUserRepo.findByEmail(p(), email);
}
async function findAdminUserById(id) {
    return adminUserRepo.findById(p(), id);
}
async function createAdminUser(email, passwordHash) {
    return adminUserRepo.createAdmin(p(), { email, passwordHash });
}
async function countAdminUsers() {
    return adminUserRepo.countAdmins(p());
}
async function createAdminRefreshToken(params) {
    return adminRefreshRepo.createToken(p(), params);
}
async function findAdminRefreshByHash(tokenHash) {
    return adminRefreshRepo.findValidByHash(p(), tokenHash);
}
async function findAdminRefreshAnyByHash(tokenHash) {
    return p().adminRefreshToken.findFirst({ where: { tokenHash } });
}
async function revokeAdminRefreshFamily(familyId) {
    return adminRefreshRepo.revokeFamily(p(), familyId);
}
async function markAdminRefreshRotated(id) {
    return adminRefreshRepo.markRotated(p(), id);
}
async function revokeAdminRefreshById(id) {
    return adminRefreshRepo.revokeById(p(), id);
}
async function listApiKeysActive() {
    return apiKeyRepo.listActive(p());
}
async function createApiKeyRecord(params) {
    return apiKeyRepo.createApiKey(p(), params);
}
async function verifyApiKeyRaw(rawKey) {
    return apiKeyRepo.findActiveByPrefixAndVerify(p(), rawKey);
}
async function revokeApiKeyById(id) {
    return apiKeyRepo.revoke(p(), id);
}
async function writeAdminAudit(params) {
    return adminAuditRepo.writeAudit(p(), params);
}
async function listAdminAuditRecent(take) {
    return adminAuditRepo.listRecent(p(), take);
}
