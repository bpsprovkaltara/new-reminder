import * as reminderRepo from '../../repositories/reminder.repository';
import * as reminderParticipantRepo from '../../repositories/reminder-participant.repository';
import { resolveDefaultSenderBotId } from '../../services/whatsapp-bot.service';
import { p } from './prisma';

export async function listReminderDefinitions(includeInactive = false) {
  return reminderRepo.listDefinitions(p(), includeInactive);
}

export async function listActiveRemindersByTime(time: string) {
  return reminderRepo.listActiveDefinitionsByTime(p(), time);
}

export async function listReminderDefinitionsByIds(ids: string[]) {
  return reminderRepo.listDefinitionsByIds(p(), ids);
}

export async function getReminderDefinitionById(id: string) {
  return reminderRepo.findDefinitionById(p(), id);
}

export async function upsertReminderDefinition(
  reminder: import('../types').ReminderDefinition,
): Promise<boolean> {
  if (reminder.botId === undefined) {
    const existing = await reminderRepo.findDefinitionById(p(), reminder.id).catch(() => null);
    if (existing) {
      return reminderRepo.upsertDefinition(p(), { ...reminder, botId: existing.botId ?? undefined });
    }
    const defaultBotId = await resolveDefaultSenderBotId().catch(() => undefined);
    return reminderRepo.upsertDefinition(p(), {
      ...reminder,
      ...(defaultBotId ? { botId: defaultBotId } : {}),
    });
  }
  return reminderRepo.upsertDefinition(p(), reminder);
}

export async function setReminderDefinitionActive(
  id: string,
  isActive: boolean,
): Promise<boolean> {
  return reminderRepo.setDefinitionActive(p(), id, isActive);
}

export async function softDeleteReminderDefinition(id: string): Promise<boolean> {
  return reminderRepo.softDeleteDefinition(p(), id);
}

export async function deleteReminderDefinition(id: string): Promise<boolean> {
  return reminderRepo.deleteDefinition(p(), id);
}

export async function listPersonalRemindersByOwner(ownerPhone: string) {
  return reminderRepo.listPersonalDefinitionsByOwner(p(), ownerPhone);
}

export async function countActivePersonalRemindersByOwner(ownerPhone: string) {
  return reminderRepo.countActivePersonalDefinitionsByOwner(p(), ownerPhone);
}

export async function listAutoPausedPersonalRemindersByOwner(ownerPhone: string) {
  return reminderRepo.listAutoPausedPersonalDefinitionsByOwner(p(), ownerPhone);
}

export async function createPersonalReminderAtomic(params: {
  reminder: import('../types').ReminderDefinition;
  botId: string;
  maxActivePerUser: number;
}) {
  return reminderRepo.createPersonalDefinitionAtomic(p(), params);
}

export async function incrementPersonalReminderStreak(id: string) {
  return reminderRepo.incrementPersonalUnansweredStreak(p(), id);
}

export async function autoPausePersonalReminder(id: string, pausedAt: Date = new Date()) {
  return reminderRepo.autoPausePersonalDefinition(p(), id, pausedAt);
}

export async function resetPersonalReminderStreak(id: string) {
  return reminderRepo.resetPersonalUnansweredStreak(p(), id);
}

export async function reactivatePersonalReminder(id: string) {
  return reminderRepo.reactivatePersonalDefinition(p(), id);
}

export async function getDeliveryHealthByReminderIds(reminderIds: string[]) {
  return reminderRepo.getDeliveryHealthByReminderIds(p(), reminderIds);
}

export async function getReminderCompletion(
  phone: string,
  reminderId: string,
  date: string,
) {
  return reminderRepo.findCompletion(p(), phone, reminderId, date);
}

export async function listCompletedKeysForDate(
  phones: string[],
  reminderIds: string[],
  date: string,
): Promise<Set<string>> {
  return reminderRepo.listCompletedKeysForDate(p(), phones, reminderIds, date);
}

export async function getReminderHistory(phone: string, limit = 14) {
  return reminderRepo.listCompletionHistory(p(), phone, limit);
}

export async function confirmReminderCompletion(
  phone: string,
  reminderId: string,
  method: import('../types').AttendanceMethod,
  date: string,
  confirmedAt: string,
) {
  return reminderRepo.upsertCompletion(
    p(),
    phone,
    date,
    reminderId,
    confirmedAt,
    method,
  );
}

export async function getAttendanceToday(
  phone: string,
  type: import('../types').ReminderType,
  date: string,
) {
  return reminderRepo.getAttendanceToday(p(), phone, type, date);
}

export async function getAttendanceHistory(phone: string, limit = 14) {
  const rows = await reminderRepo.listCompletionHistory(p(), phone, limit);
  return rows.map((row) => ({
    phone: row.phone,
    date: row.date,
    type:
      row.reminderId === 'absen_pagi'
        ? 'pagi'
        : row.reminderId === 'absen_sore'
          ? 'sore'
          : row.reminderId,
    confirmedAt: row.confirmedAt,
    method: row.method,
  }));
}

export async function confirmAttendance(
  phone: string,
  type: import('../types').ReminderType,
  method: import('../types').AttendanceMethod,
  date: string,
  confirmedAt: string,
) {
  return reminderRepo.confirmAttendanceRecord(
    p(),
    phone,
    type,
    method,
    date,
    confirmedAt,
  );
}

export async function listReminderParticipantPhones(
  reminderId: string,
): Promise<string[]> {
  return reminderParticipantRepo.listPhonesForReminder(p(), reminderId);
}

export async function listReminderParticipantPhonesForIds(
  reminderIds: string[],
): Promise<Map<string, string[]>> {
  return reminderParticipantRepo.listPhonesForReminders(p(), reminderIds);
}

export async function addReminderParticipant(
  reminderId: string,
  phone: string,
  createdByAdminId?: string | null,
): Promise<void> {
  await reminderParticipantRepo.addParticipant(p(), {
    reminderId,
    phone,
    createdByAdminId,
  });
}

export async function removeReminderParticipant(
  reminderId: string,
  phone: string,
): Promise<boolean> {
  return reminderParticipantRepo.removeParticipant(p(), reminderId, phone);
}

export async function countReminderParticipants(
  reminderId: string,
): Promise<number> {
  return reminderParticipantRepo.countForReminder(p(), reminderId);
}

export async function countReminderParticipantsForIds(
  reminderIds: string[],
): Promise<Map<string, number>> {
  return reminderParticipantRepo.countForReminders(p(), reminderIds);
}
