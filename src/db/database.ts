import { env } from '../config/env';
import { getPrisma, disconnectPrisma } from '../infra/prisma';
import * as userRepo from '../repositories/user.repository';
import * as reminderRepo from '../repositories/reminder.repository';
import * as flowRepo from '../repositories/flow.repository';
import * as pendingRepo from '../repositories/pending.repository';
import * as autoResendRepo from '../repositories/auto-resend.repository';
import * as sentRepo from '../repositories/sent-message.repository';
import * as rateRepo from '../repositories/rate-limit.repository';
import * as leaveRepo from '../repositories/leave.repository';
import * as holidayRepo from '../repositories/holiday.repository';
import * as settingsRepo from '../repositories/settings.repository';
import * as reminderDeliveryRepo from '../repositories/reminder-delivery.repository';
import * as reminderParticipantRepo from '../repositories/reminder-participant.repository';
import * as adminUserRepo from '../repositories/admin-user.repository';
import * as adminRefreshRepo from '../repositories/admin-refresh-token.repository';
import * as apiKeyRepo from '../repositories/api-key.repository';
import * as adminAuditRepo from '../repositories/admin-audit.repository';
import * as teamRepo from '../repositories/team.repository';
import * as notificationRepo from '../repositories/notification.repository';

export type {
  ActiveUser,
  Role,
  FlowKind,
  FlowStateRecord,
  UserRow,
  ReminderType,
  AttendanceMethod,
  ReminderDefinition,
  ReminderCompletionRecord,
  AttendanceLogRecord,
  AutoResendRecord,
  LeaveStatus,
  LeaveRecord,
  DefaultReminderResult,
  UserStats,
  TeamRecord,
  TeamMemberRecord,
} from './types';

export type {
  CreateReminderDeliveryInput,
  UpdateReminderDeliveryInput,
} from '../repositories/reminder-delivery.repository';

export type {
  CreateNotificationInput,
  UpdateNotificationInput,
  ListNotificationsFilter,
} from '../repositories/notification.repository';

let defaultReminderPagi = '07:25';
let defaultReminderSore = '16:05';

function p() {
  return getPrisma();
}

export async function connect(): Promise<void> {
  if (!env.DATABASE_URL?.trim()) {
    throw new Error('DATABASE_URL is required');
  }
  await getPrisma().$connect();
  defaultReminderPagi = (await settingsRepo.getSetting(p(), 'default_reminder_pagi')) ?? defaultReminderPagi;
  defaultReminderSore = (await settingsRepo.getSetting(p(), 'default_reminder_sore')) ?? defaultReminderSore;
}

export async function close(): Promise<void> {
  await disconnectPrisma();
}

export async function getUser(phone: string) {
  return userRepo.findUserByPhone(p(), phone);
}

export async function upsertUser(phone: string, name: string, role: import('./types').Role = 'user'): Promise<void> {
  await userRepo.upsertUserRow(p(), phone, name, role);
}

export async function updateUserSetting(
  phone: string,
  field: 'reminder_pagi' | 'reminder_sore' | 'hari_kerja' | 'max_followups' | 'is_active',
  value: string | number | boolean,
): Promise<void> {
  const map = {
    reminder_pagi: 'reminderPagi',
    reminder_sore: 'reminderSore',
    hari_kerja: 'hariKerja',
    max_followups: 'maxFollowups',
    is_active: 'isActive',
  } as const;
  const prismaField = map[field];
  let v: string | number | boolean | object = value;
  if (field === 'hari_kerja' && typeof value === 'string') {
    try {
      v = JSON.parse(value) as object;
    } catch {
      v = value;
    }
  }
  await userRepo.updateUserField(p(), phone, prismaField, v);
}

export async function removeUser(phone: string): Promise<boolean> {
  return userRepo.deleteUserCascade(p(), phone);
}

export async function bulkUpsertUsers(
  rows: Array<{ phone: string; name: string }>,
): Promise<{ inserted: number; updated: number; errors: Array<{ phone: string; reason: string }> }> {
  let inserted = 0;
  let updated = 0;
  const errors: Array<{ phone: string; reason: string }> = [];
  const prisma = p();
  for (const row of rows) {
    try {
      const existing = await prisma.user.findUnique({ where: { phone: row.phone }, select: { phone: true } });
      await userRepo.upsertUserRow(prisma, row.phone, row.name, 'user');
      if (existing) updated += 1;
      else inserted += 1;
    } catch (e) {
      errors.push({ phone: row.phone, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { inserted, updated, errors };
}

export async function getAllUsers() {
  return userRepo.listAllUsers(p());
}

export async function isAdmin(phone: string): Promise<boolean> {
  const user = await getUser(phone);
  return user?.role === 'admin';
}

export async function saveFlowState(
  phone: string,
  kind: import('./types').FlowKind,
  data: Record<string, unknown>,
): Promise<void> {
  await flowRepo.saveFlow(p(), phone, kind, data);
}

export async function getFlowState(phone: string) {
  return flowRepo.getFlow(p(), phone);
}

export async function clearFlowState(phone: string): Promise<void> {
  await flowRepo.clearFlow(p(), phone);
}

export async function checkRateLimit(
  phone: string,
  maxMessages: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; count: number; resetIn: number }> {
  return rateRepo.checkAndRecord(p(), phone, maxMessages, windowSeconds);
}

export async function setPendingReminderContext(
  phone: string,
  reminderId: string,
  date: string,
): Promise<void> {
  await pendingRepo.setPending(p(), phone, reminderId, date);
}

export async function listPendingReminders(
  phone: string,
  date: string,
): Promise<Array<{ reminderId: string; createdAt: Date }>> {
  return pendingRepo.listPending(p(), phone, date);
}

export async function getOldestPendingReminder(
  phone: string,
  date: string,
): Promise<string | null> {
  return pendingRepo.getOldestPending(p(), phone, date);
}

export async function clearPendingReminderContext(
  phone: string,
  reminderId: string,
  date: string,
): Promise<void> {
  await pendingRepo.clearPending(p(), phone, reminderId, date);
}

export async function clearAllPendingForPhone(
  phone: string,
  date: string,
): Promise<void> {
  await pendingRepo.clearPendingForPhoneDate(p(), phone, date);
}

export async function clearAllPendingReminderContexts(): Promise<void> {
  await pendingRepo.clearAllPending(p());
}

export async function clearDailyRuntimeState(currentDate: string): Promise<void> {
  await flowRepo.clearAllFlows(p());
  await pendingRepo.deletePendingOlderThan(p(), currentDate);
  await autoResendRepo.deleteAutoResendOlderThan(p(), currentDate);
}

export async function isHoliday(date: string): Promise<boolean> {
  return holidayRepo.existsOnDate(p(), date);
}

export async function getHoliday(date: string) {
  return holidayRepo.findOne(p(), date);
}

export async function addHoliday(date: string, name: string, isNational = false): Promise<void> {
  await holidayRepo.upsertHoliday(p(), date, name, isNational);
}

export async function replaceNationalHolidays(rows: Array<{ date: string; name: string }>): Promise<void> {
  await holidayRepo.replaceNational(p(), rows);
}

export async function countHolidays(): Promise<{ national: number; manual: number }> {
  return holidayRepo.countByNational(p());
}

export async function getActiveLeaves(phone: string, date: string) {
  return leaveRepo.listActiveForDate(p(), phone, date);
}

export async function addLeaveRequest(
  phone: string,
  startDate: string,
  endDate: string,
  reason: string,
  status: import('./types').LeaveStatus,
): Promise<number> {
  return leaveRepo.createLeave(p(), phone, startDate, endDate, reason, status);
}

export async function findOverlappingLeave(phone: string, startDate: string, endDate: string) {
  return leaveRepo.findOverlap(p(), phone, startDate, endDate);
}

export async function getLeaveById(id: number) {
  return leaveRepo.findById(p(), id);
}

export async function setLeaveStatus(id: number, status: import('./types').LeaveStatus): Promise<void> {
  await leaveRepo.setStatus(p(), id, status);
}

export async function getAllLeaves(phone: string) {
  return leaveRepo.listByPhone(p(), phone);
}

export async function cancelLeave(id: number, phone: string): Promise<void> {
  await leaveRepo.cancelForPhone(p(), id, phone);
}

export async function getDefaultReminderPagi(): Promise<string> {
  const v = await settingsRepo.getSetting(p(), 'default_reminder_pagi');
  return v ?? defaultReminderPagi;
}

export async function getDefaultReminderSore(): Promise<string> {
  const v = await settingsRepo.getSetting(p(), 'default_reminder_sore');
  return v ?? defaultReminderSore;
}

export async function setDefaultReminderTime(
  type: import('./types').ReminderType,
  timeValue: string,
): Promise<import('./types').DefaultReminderResult> {
  const key = type === 'pagi' ? 'default_reminder_pagi' : 'default_reminder_sore';
  const oldDefault = type === 'pagi' ? await getDefaultReminderPagi() : await getDefaultReminderSore();
  await settingsRepo.upsertSetting(p(), key, timeValue);
  if (type === 'pagi') defaultReminderPagi = timeValue;
  else defaultReminderSore = timeValue;
  const updatedCount = await userRepo.updateDefaultReminderTimes(
    p(),
    type === 'pagi' ? 'pagi' : 'sore',
    timeValue,
  );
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

export async function listReminderDefinitions(includeInactive = false) {
  return reminderRepo.listDefinitions(p(), includeInactive);
}

export async function getReminderDefinitionById(id: string) {
  return reminderRepo.findDefinitionById(p(), id);
}

export async function createReminderDeliveryQueued(input: reminderDeliveryRepo.CreateReminderDeliveryInput) {
  return reminderDeliveryRepo.createQueued(p(), input);
}

export async function updateReminderDelivery(id: string, data: reminderDeliveryRepo.UpdateReminderDeliveryInput) {
  await reminderDeliveryRepo.updateById(p(), id, data);
}

export async function markReminderDeliveryFailedEnqueue(id: string, message: string) {
  await reminderDeliveryRepo.markFailedEnqueue(p(), id, message);
}

export async function setReminderDeliveryBullJobId(id: string, bullJobId: string) {
  await reminderDeliveryRepo.setBullJobId(p(), id, bullJobId);
}

export async function markReminderDeliveryFailedIfStillQueued(id: string, message: string) {
  await reminderDeliveryRepo.markFailedIfStillQueued(p(), id, message);
}

export async function upsertReminderDefinition(reminder: import('./types').ReminderDefinition): Promise<void> {
  await reminderRepo.upsertDefinition(p(), reminder);
}

export async function setReminderDefinitionActive(id: string, isActive: boolean): Promise<boolean> {
  return reminderRepo.setDefinitionActive(p(), id, isActive);
}

export async function deleteReminderDefinition(id: string): Promise<boolean> {
  return reminderRepo.deleteDefinition(p(), id);
}

export async function getReminderCompletion(phone: string, reminderId: string, date: string) {
  return reminderRepo.findCompletion(p(), phone, reminderId, date);
}

export async function getReminderHistory(phone: string, limit = 14) {
  return reminderRepo.listCompletionHistory(p(), phone, limit);
}

export async function confirmReminderCompletion(
  phone: string,
  reminderId: string,
  method: import('./types').AttendanceMethod,
  date: string,
  confirmedAt: string,
) {
  return reminderRepo.upsertCompletion(p(), phone, date, reminderId, confirmedAt, method);
}

export async function getAttendanceToday(phone: string, type: import('./types').ReminderType, date: string) {
  return reminderRepo.getAttendanceToday(p(), phone, type, date);
}

export async function getAttendanceHistory(phone: string, limit = 14) {
  const rows = await reminderRepo.listCompletionHistory(p(), phone, limit);
  return rows.map((row) => ({
    phone: row.phone,
    date: row.date,
    type: row.reminder_id === 'absen_pagi' ? 'pagi' : row.reminder_id === 'absen_sore' ? 'sore' : row.reminder_id,
    confirmed_at: row.confirmed_at,
    method: row.method,
  }));
}

export async function confirmAttendance(
  phone: string,
  type: import('./types').ReminderType,
  method: import('./types').AttendanceMethod,
  date: string,
  confirmedAt: string,
) {
  return reminderRepo.confirmAttendanceRecord(p(), phone, type, method, date, confirmedAt);
}

export async function upsertAutoResendState(record: import('./types').AutoResendRecord): Promise<void> {
  await autoResendRepo.upsertAutoResend(p(), record);
}

export async function getDueAutoResendStates(nowIso: string) {
  return autoResendRepo.listDueAutoResend(p(), nowIso);
}

export async function tryClaimAutoResendState(
  phone: string,
  date: string,
  reminderId: string,
  expectedCount: number,
  nextRunAt: string,
): Promise<boolean> {
  return autoResendRepo.tryClaim(p(), phone, date, reminderId, expectedCount, nextRunAt);
}

export async function markMessageDispatched(idempotencyKey: string): Promise<boolean> {
  return sentRepo.markDispatchedOnce(p(), idempotencyKey);
}

export async function removeAutoResendState(phone: string, date: string, reminderId: string): Promise<void> {
  await autoResendRepo.removeAutoResend(p(), phone, date, reminderId);
}

export async function getAllActiveUsers() {
  return userRepo.listActivePhones(p());
}

export async function getAllAdmins() {
  return userRepo.listAdminPhones(p());
}

export async function getUpcomingHolidays(limit = 10) {
  const from = new Date().toISOString().slice(0, 10);
  return holidayRepo.listUpcoming(p(), from, limit);
}

export async function getUserStatsForDate(date: string): Promise<import('./types').UserStats> {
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

export async function listReminderParticipantPhones(reminderId: string): Promise<string[]> {
  return reminderParticipantRepo.listPhonesForReminder(p(), reminderId);
}

export async function addReminderParticipant(
  reminderId: string,
  phone: string,
  createdByAdminId?: string | null,
): Promise<void> {
  await reminderParticipantRepo.addParticipant(p(), { reminderId, phone, createdByAdminId });
}

export async function removeReminderParticipant(reminderId: string, phone: string): Promise<boolean> {
  return reminderParticipantRepo.removeParticipant(p(), reminderId, phone);
}

export async function countReminderParticipants(reminderId: string): Promise<number> {
  return reminderParticipantRepo.countForReminder(p(), reminderId);
}

/** --- Deliveries (dashboard) --- */

export async function listDeliveriesPaged(
  filter: reminderDeliveryRepo.ListDeliveriesFilter,
  take: number,
  cursor?: string,
) {
  return reminderDeliveryRepo.listDeliveriesPaged(p(), filter, { take, cursor });
}

export async function countDeliveriesByDateStatus(date: string) {
  return reminderDeliveryRepo.countByDateAndStatus(p(), date);
}

export async function listRecentDeliveryFailures(take: number) {
  return reminderDeliveryRepo.listRecentFailures(p(), take);
}

/** --- Users search (dashboard) --- */

export async function listUsersSearchWeb(q: string | undefined, take: number, skip: number) {
  return userRepo.listUsersSearch(p(), { q, take, skip });
}

/** --- Admin users / refresh tokens / API keys / audit --- */

export async function findAdminUserByEmail(email: string) {
  return adminUserRepo.findByEmail(p(), email);
}

export async function findAdminUserById(id: string) {
  return adminUserRepo.findById(p(), id);
}

export async function createAdminUser(email: string, passwordHash: string) {
  return adminUserRepo.createAdmin(p(), { email, passwordHash });
}

export async function countAdminUsers() {
  return adminUserRepo.countAdmins(p());
}

export async function createAdminRefreshToken(params: Parameters<typeof adminRefreshRepo.createToken>[1]) {
  return adminRefreshRepo.createToken(p(), params);
}

export async function findAdminRefreshByHash(tokenHash: string) {
  return adminRefreshRepo.findValidByHash(p(), tokenHash);
}

export async function findAdminRefreshAnyByHash(tokenHash: string) {
  return p().adminRefreshToken.findFirst({ where: { tokenHash } });
}

export async function revokeAdminRefreshFamily(familyId: string) {
  return adminRefreshRepo.revokeFamily(p(), familyId);
}

export async function markAdminRefreshRotated(id: string) {
  return adminRefreshRepo.markRotated(p(), id);
}

export async function revokeAdminRefreshById(id: string) {
  return adminRefreshRepo.revokeById(p(), id);
}

export async function listApiKeysActive() {
  return apiKeyRepo.listActive(p());
}

export async function createApiKeyRecord(params: {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: import('@prisma/client').Prisma.InputJsonValue;
  createdByAdminId?: string | null;
}) {
  return apiKeyRepo.createApiKey(p(), params);
}

export async function verifyApiKeyRaw(rawKey: string) {
  return apiKeyRepo.findActiveByPrefixAndVerify(p(), rawKey);
}

export async function revokeApiKeyById(id: string) {
  return apiKeyRepo.revoke(p(), id);
}

export async function writeAdminAudit(params: Parameters<typeof adminAuditRepo.writeAudit>[1]) {
  return adminAuditRepo.writeAudit(p(), params);
}

export async function listAdminAuditRecent(take?: number) {
  return adminAuditRepo.listRecent(p(), take);
}

/** --- Teams (work teams) --- */

export async function listTeams() {
  return teamRepo.listTeams(p());
}

export async function getTeam(id: string) {
  return teamRepo.getTeam(p(), id);
}

export async function upsertTeam(input: { id: string; name: string }) {
  return teamRepo.upsertTeam(p(), input);
}

export async function updateTeamName(id: string, name: string) {
  return teamRepo.updateTeamName(p(), id, name);
}

export async function deleteTeam(id: string): Promise<boolean> {
  return teamRepo.deleteTeam(p(), id);
}

export async function listTeamMembers(teamId: string) {
  return teamRepo.listTeamMembers(p(), teamId);
}

export async function listTeamMemberPhones(teamId: string): Promise<string[]> {
  return teamRepo.listTeamMemberPhones(p(), teamId);
}

export async function addTeamMembers(teamId: string, phones: string[]) {
  return teamRepo.addTeamMembers(p(), teamId, phones);
}

export async function removeTeamMember(teamId: string, phone: string): Promise<boolean> {
  return teamRepo.removeTeamMember(p(), teamId, phone);
}

export async function replaceTeamMembers(teamId: string, phones: string[]) {
  return teamRepo.replaceTeamMembers(p(), teamId, phones);
}

/** --- Notifications (ad-hoc outbound) --- */

export async function createNotificationQueued(input: notificationRepo.CreateNotificationInput) {
  return notificationRepo.createQueued(p(), input);
}

export async function getNotification(id: string) {
  return notificationRepo.findById(p(), id);
}

export async function getNotificationByIdempotencyKey(
  idempotencyKey: string,
  createdByApiKeyId: string | null,
) {
  return notificationRepo.findByIdempotencyKey(p(), idempotencyKey, createdByApiKeyId);
}

export async function updateNotification(id: string, data: notificationRepo.UpdateNotificationInput) {
  await notificationRepo.updateById(p(), id, data);
}

export async function markNotificationFailedEnqueue(id: string, message: string) {
  await notificationRepo.markFailedEnqueue(p(), id, message);
}

export async function setNotificationBullJobId(id: string, bullJobId: string) {
  await notificationRepo.setBullJobId(p(), id, bullJobId);
}

export async function markNotificationFailedIfStillQueued(id: string, message: string) {
  await notificationRepo.markFailedIfStillQueued(p(), id, message);
}

export async function recordNotificationWebhookResult(
  id: string,
  params: { callbackStatus: string; callbackAttempts: number; callbackedAt?: Date | null },
) {
  await notificationRepo.recordWebhookResult(p(), id, params);
}

export async function listNotificationsPaged(
  filter: notificationRepo.ListNotificationsFilter,
  take: number,
  cursor?: string,
) {
  return notificationRepo.listPaged(p(), filter, { take, cursor });
}
