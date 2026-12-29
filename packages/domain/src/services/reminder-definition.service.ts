import { getCurrentDate } from '../config/time';
import * as db from '../db/database';
import type { ReminderDefinition } from '../db/types';
import { dispatchInitial, stopFollowups } from '../modules/reminder-delivery';
import { auditActor, type WebAuth } from '../web/auth';
import { HttpError } from '../web/http';
import { mapReminderOut } from '../web/mappers';
import { isValidMonthlyDayRule, isValidOnceDate } from './reminder-schedule.service';
import { NO_NUMBER_PREFIX } from './user-import.service';

/** What a client may set on an Organizational reminder; a missing field keeps its value or default. */
export type ReminderInput = Partial<
  Omit<ReminderDefinition, 'scope' | 'ownerPhone' | 'unansweredStreak' | 'autoPausedAt'>
>;

/** Every reminder for the dashboard. `mapReminderOut` masks what a Personal reminder says. */
export async function listReminders() {
  const definitions = await db.listReminderDefinitions(true);
  const personal = definitions.filter((d) => d.scope === 'personal');
  const customIds = definitions.filter((d) => d.scope !== 'personal' && d.target === 'custom').map((d) => d.id);
  const ownerPhones = [...new Set(personal.map((d) => d.ownerPhone).filter((phone) => phone != null))];
  const [participantCounts, owners, healthById] = await Promise.all([
    db.countReminderParticipantsForIds(customIds),
    db.listUsersByPhones(ownerPhones),
    db.getDeliveryHealthByReminderIds(personal.map((d) => d.id)),
  ]);
  const ownerNames = new Map(owners.map((user) => [user.phone, user.name]));

  return definitions.map((d) => {
    if (d.scope === 'personal') {
      return mapReminderOut(d, {
        ownerName: ownerNames.get(d.ownerPhone ?? '') ?? null,
        deliverySummary: healthById.get(d.id),
      });
    }
    return {
      ...mapReminderOut(d, { ownerName: null }),
      ...(d.target === 'custom' && { participantCount: participantCounts.get(d.id) ?? 0 }),
    };
  });
}

async function existingReminder(id: string): Promise<ReminderDefinition> {
  const reminder = await db.getReminderDefinitionById(id);
  if (!reminder) throw new HttpError(404, 'not_found');
  return reminder;
}

/** An admin may delete a Personal reminder, but only its owner changes it. */
async function editableReminder(id: string): Promise<ReminderDefinition> {
  const reminder = await existingReminder(id);
  if (reminder.scope === 'personal') throw new HttpError(403, 'personal_reminder_readonly');
  return reminder;
}

export async function getReminder(id: string) {
  const reminder = await existingReminder(id);
  if (reminder.scope === 'personal') {
    const [owner, healthById] = await Promise.all([
      reminder.ownerPhone ? db.getUser(reminder.ownerPhone) : null,
      db.getDeliveryHealthByReminderIds([id]),
    ]);
    return {
      reminder: mapReminderOut(reminder, { ownerName: owner?.name ?? null, deliverySummary: healthById.get(id) }),
      participants: [],
    };
  }
  return {
    reminder: mapReminderOut(reminder, { ownerName: null }),
    participants: reminder.target === 'custom' ? await db.listReminderParticipantPhones(id) : [],
  };
}

function assertValidReminder(reminder: ReminderDefinition): void {
  if (reminder.scheduleType === 'once') {
    if (!isValidOnceDate(reminder.onceDate)) throw new HttpError(400, 'invalid_once_date');
  } else if (reminder.scheduleType === 'monthly') {
    if (!isValidMonthlyDayRule(reminder.monthlyDayRule)) throw new HttpError(400, 'invalid_monthly_day_rule');
  } else if (!isNonEmptyJsonList(reminder.days)) {
    throw new HttpError(400, 'invalid_days');
  }
  if (reminder.ackMode === 'keyword' && cleanKeywords(reminder.ackKeywords)?.length === 0) {
    throw new HttpError(400, 'invalid_ack_keywords');
  }
  if (reminder.followupStrategy === 'progressive' && reminder.followupIntervals?.length === 0) {
    throw new HttpError(400, 'invalid_followup_intervals');
  }
}

function isNonEmptyJsonList(json: string): boolean {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

const blankToNull = (value: string | null | undefined) => value?.trim() || null;
const cleanKeywords = (keywords: string[] | null | undefined) =>
  keywords?.map((keyword) => keyword.trim()).filter(Boolean) ?? null;

/** Creates or replaces an Organizational reminder; also brings back a Deleted reminder with the same id. */
export async function saveReminder(input: ReminderInput, auth: WebAuth) {
  const { id, title, time, messageTemplate, scheduleType = 'weekly' } = input;
  if (!id || !title || !time || !messageTemplate || (scheduleType === 'weekly' && !input.days)) {
    throw new HttpError(400, 'missing_fields');
  }
  const existing = await db.getReminderDefinitionById(id);
  if (existing?.scope === 'personal') throw new HttpError(403, 'personal_reminder_readonly');

  const reminder: ReminderDefinition = {
    id,
    scope: 'organization',
    title,
    time,
    scheduleType,
    onceDate: scheduleType === 'once' ? (input.onceDate ?? null) : null,
    monthlyDayRule: scheduleType === 'monthly' ? (input.monthlyDayRule ?? null) : null,
    days: input.days ?? '[1,2,3,4,5]',
    messageTemplate,
    followupTemplate: blankToNull(input.followupTemplate),
    confirmedTemplate: blankToNull(input.confirmedTemplate),
    ackMode: input.ackMode ?? null,
    ackKeywords: cleanKeywords(input.ackKeywords),
    followupStrategy: input.followupStrategy ?? null,
    followupIntervalMinutes: input.followupIntervalMinutes ?? null,
    followupIntervals: input.followupIntervals ?? null,
    target: input.target ?? 'all_active',
    maxFollowups: input.maxFollowups ?? 1,
    respectHolidays: input.respectHolidays ?? true,
    respectWorkingDays: input.respectWorkingDays ?? true,
    respectMute: input.respectMute ?? true,
    isActive: input.isActive ?? true,
  };
  assertValidReminder(reminder);
  const revived = await db.upsertReminderDefinition(reminder);
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_upsert',
    targetType: 'reminder',
    targetId: id,
    metadata: revived ? { revived: true } : {},
  });
  return { id, revived };
}

/** Changes only the fields that are present; null clears an optional one. */
export async function updateReminder(id: string, input: ReminderInput, auth: WebAuth): Promise<void> {
  const existing = await editableReminder(id);
  const scheduleType = input.scheduleType ?? existing.scheduleType ?? 'weekly';
  const reminder: ReminderDefinition = {
    ...existing,
    // A date or day rule of the old schedule type goes, unless the client sends one.
    onceDate: scheduleType === 'once' ? existing.onceDate : null,
    monthlyDayRule: scheduleType === 'monthly' ? existing.monthlyDayRule : null,
    ...input,
    id,
    scheduleType,
    ...(input.followupTemplate !== undefined && { followupTemplate: blankToNull(input.followupTemplate) }),
    ...(input.confirmedTemplate !== undefined && { confirmedTemplate: blankToNull(input.confirmedTemplate) }),
    ...(input.ackKeywords !== undefined && { ackKeywords: cleanKeywords(input.ackKeywords) }),
  };
  assertValidReminder(reminder);
  await db.upsertReminderDefinition(reminder);
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_patch',
    targetType: 'reminder',
    targetId: id,
    metadata: {},
  });
}

export async function setReminderActive(id: string, isActive: boolean, auth: WebAuth): Promise<void> {
  await editableReminder(id);
  if (!(await db.setReminderDefinitionActive(id, isActive))) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_active',
    targetType: 'reminder',
    targetId: id,
    metadata: { isActive },
  });
}

/** With delivery history it becomes a Deleted reminder; without, the row goes (ADR 0007). */
export async function deleteReminder(id: string, auth: WebAuth) {
  await existingReminder(id);
  const deliveryCount = await db.countDeliveriesForReminder(id);
  if (deliveryCount > 0) {
    if (!(await db.softDeleteReminderDefinition(id))) throw new HttpError(404, 'not_found');
    await stopFollowups('reminder_deleted', { reminderId: id });
    await db.writeAdminAudit({
      ...auditActor(auth),
      action: 'reminder_soft_delete',
      targetType: 'reminder',
      targetId: id,
      metadata: { deliveryCount, mode: 'deletedAt' },
    });
    return { softDeleted: true, deliveryCount };
  }
  if (!(await db.deleteReminderDefinition(id))) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_delete',
    targetType: 'reminder',
    targetId: id,
    metadata: {},
  });
  return { softDeleted: false };
}

export async function listParticipants(id: string): Promise<string[]> {
  await existingReminder(id);
  return db.listReminderParticipantPhones(id);
}

export async function addParticipants(id: string, phones: string[], auth: WebAuth): Promise<void> {
  if (phones.length === 0) throw new HttpError(400, 'phones_required');
  await editableReminder(id);
  // Check every phone before writing, so an unknown one leaves no partial set.
  for (const phone of phones) {
    if (!(await db.getUser(phone))) throw new HttpError(400, 'unknown_user', { phone });
  }
  const actor = auditActor(auth);
  for (const phone of phones) await db.addReminderParticipant(id, phone, actor.actorAdminId);
  await db.writeAdminAudit({
    ...actor,
    action: 'participants_add',
    targetType: 'reminder',
    targetId: id,
    metadata: { count: phones.length },
  });
}

export async function removeParticipant(id: string, phone: string, auth: WebAuth): Promise<void> {
  await editableReminder(id);
  if (!(await db.removeReminderParticipant(id, phone))) throw new HttpError(404, 'not_found');
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'participants_remove',
    targetType: 'reminder',
    targetId: id,
    metadata: { phone },
  });
}

/** Test ad-hoc: queues the initial message now, whatever the schedule says. */
export async function sendTestReminder(id: string, rawPhone: string | undefined, auth: WebAuth): Promise<string> {
  const phone = rawPhone?.trim();
  if (!phone) throw new HttpError(400, 'phone_required');
  const reminder = await editableReminder(id);
  const user = await db.getUser(phone);
  if (!user || phone.startsWith(NO_NUMBER_PREFIX)) throw new HttpError(400, 'unknown_user');
  const deliveryId = await dispatchInitial({
    mode: 'adhoc',
    phone,
    reminderId: id,
    name: user.name,
    maxFollowups: reminder.maxFollowups,
    date: getCurrentDate(),
  });
  if (!deliveryId) throw new HttpError(503, 'dispatch_failed');
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_test',
    targetType: 'reminder',
    targetId: id,
    metadata: { phone, deliveryId },
  });
  return deliveryId;
}
