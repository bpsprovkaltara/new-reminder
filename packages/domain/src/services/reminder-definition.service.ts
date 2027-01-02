import { getCurrentDate } from '../config/time';
import * as db from '../db/database';
import type { ReminderDefinition } from '../db/types';
import { isReachOutBlocked } from '../infra/reachout-suppression';
import { dispatchInitial, stopFollowups } from '../modules/reminder-delivery';
import { auditActor, type WebAuth } from '../web/auth';
import { HttpError } from '../web/http';
import { mapReminderOut } from '../web/mappers';
import { isValidMonthlyDayRule, isValidOnceDate } from './reminder-schedule.service';
import { NO_NUMBER_PREFIX } from './user-import.service';
import { resolveDefaultSenderBotId } from './whatsapp-bot.service';

async function validateAdminBotSelection(rawBotId: string | null, auth: WebAuth): Promise<string> {
  if (auth.kind !== 'admin') throw new HttpError(403, 'forbidden');
  const botId = rawBotId?.trim();
  if (!botId) throw new HttpError(400, 'invalid_bot_id');
  const bot = await db.getWhatsappBotById(botId);
  if (!bot) throw new HttpError(404, 'bot_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');
  if (bot.status !== 'active') throw new HttpError(409, 'bot_pending_pairing');
  return bot.id;
}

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
  const [participantCounts, owners, healthById, bots] = await Promise.all([
    db.countReminderParticipantsForIds(customIds),
    db.listUsersByPhones(ownerPhones),
    db.getDeliveryHealthByReminderIds(personal.map((d) => d.id)),
    db.listWhatsappBots().catch(() => []),
  ]);
  const ownerNames = new Map(owners.map((user) => [user.phone, user.name]));
  const botNames = new Map(bots.map((bot) => [bot.id, bot.name]));

  return definitions.map((d) => {
    const botName = d.botId ? (botNames.get(d.botId) ?? null) : null;
    if (d.scope === 'personal') {
      return mapReminderOut(d, {
        ownerName: ownerNames.get(d.ownerPhone ?? '') ?? null,
        botName,
        deliverySummary: healthById.get(d.id),
      });
    }
    return {
      ...mapReminderOut(d, { ownerName: null, botName }),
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
  const bot = reminder.botId ? await db.getWhatsappBotById(reminder.botId).catch(() => null) : null;
  const botName = bot?.name ?? null;
  if (reminder.scope === 'personal') {
    const [owner, healthById] = await Promise.all([
      reminder.ownerPhone ? db.getUser(reminder.ownerPhone) : null,
      db.getDeliveryHealthByReminderIds([id]),
    ]);
    return {
      reminder: mapReminderOut(reminder, {
        ownerName: owner?.name ?? null,
        botName,
        deliverySummary: healthById.get(id),
      }),
      participants: [],
    };
  }
  return {
    reminder: mapReminderOut(reminder, { ownerName: null, botName }),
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

  let botId: string | null;
  if (input.botId !== undefined) {
    botId = await validateAdminBotSelection(input.botId, auth);
  } else if (existing) {
    // Upsert of a live reminder without a sender preserves its existing choice.
    botId = existing.botId ?? null;
  } else {
    // Legacy creation (or reviving a soft-deleted reminder) binds the current primary once.
    botId = await resolveDefaultSenderBotId();
  }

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
    botId,
  };
  assertValidReminder(reminder);
  const revived = await db.upsertReminderDefinition(reminder);
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_upsert',
    targetType: 'reminder',
    targetId: id,
    metadata: {
      ...(revived ? { revived: true } : {}),
      ...(input.botId !== undefined ? { botId } : {}),
    },
  });
  return { id, revived };
}

/** Changes only the fields that are present; null clears an optional one. */
export async function updateReminder(id: string, input: ReminderInput, auth: WebAuth): Promise<void> {
  const existing = await editableReminder(id);
  const botId =
    input.botId !== undefined
      ? await validateAdminBotSelection(input.botId, auth)
      : (existing.botId ?? null);
  const scheduleType = input.scheduleType ?? existing.scheduleType ?? 'weekly';
  const reminder: ReminderDefinition = {
    ...existing,
    // A date or day rule of the old schedule type goes, unless the client sends one.
    onceDate: scheduleType === 'once' ? existing.onceDate : null,
    monthlyDayRule: scheduleType === 'monthly' ? existing.monthlyDayRule : null,
    ...input,
    id,
    botId,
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
    metadata: input.botId !== undefined ? { botId, previousBotId: existing.botId ?? null } : {},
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

/** Test ad-hoc: queues the initial message now via the reminder's assigned bot only. */
export async function sendTestReminder(id: string, rawPhone: string | undefined, auth: WebAuth): Promise<string> {
  const phone = rawPhone?.trim();
  if (!phone) throw new HttpError(400, 'phone_required');
  const reminder = await editableReminder(id);
  const user = await db.getUser(phone);
  if (!user || phone.startsWith(NO_NUMBER_PREFIX)) throw new HttpError(400, 'unknown_user');

  // Missing or invalid stored sender never falls back to primary.
  if (!reminder.botId) throw new HttpError(409, 'sender_unmatched');
  const bot = await db.getWhatsappBotById(reminder.botId);
  if (!bot) throw new HttpError(409, 'sender_not_found');
  if (bot.status === 'disabled') throw new HttpError(409, 'bot_disabled');
  if (bot.status !== 'active') throw new HttpError(409, 'bot_pending_pairing');

  const verifiedForBot = await db.isUserVerifiedForBot(user.phone, bot.id);
  if (!verifiedForBot) {
    throw new HttpError(409, 'recipient_unverified_for_bot', {
      botId: bot.id,
      botName: bot.name,
      botPhone: bot.phone,
      activationLink: bot.phone ? `https://wa.me/${bot.phone}?text=Halo` : null,
    });
  }
  if (await isReachOutBlocked(user.phone, bot.id)) {
    throw new HttpError(409, 'reachout_restricted', { botId: bot.id });
  }

  const deliveryId = await dispatchInitial({
    mode: 'adhoc',
    phone: user.phone,
    reminderId: id,
    name: user.name,
    maxFollowups: reminder.maxFollowups,
    date: getCurrentDate(),
    botId: bot.id,
  });
  if (!deliveryId) throw new HttpError(503, 'dispatch_failed');
  await db.writeAdminAudit({
    ...auditActor(auth),
    action: 'reminder_test',
    targetType: 'reminder',
    targetId: id,
    metadata: { phone: user.phone, deliveryId, botId: bot.id },
  });
  return deliveryId;
}
