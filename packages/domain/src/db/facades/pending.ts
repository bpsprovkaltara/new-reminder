import * as flowRepo from '../../repositories/flow.repository';
import * as pendingRepo from '../../repositories/pending.repository';
import { p } from './prisma';

export async function setPendingReminderContext(
  phone: string,
  reminderId: string,
  date: string,
  waMessageId?: string | null,
  botId?: string | null,
): Promise<void> {
  await pendingRepo.setPending(p(), phone, reminderId, date, waMessageId, botId);
}

export async function listPendingReminders(
  phone: string,
  date: string,
  botId?: string | null,
): Promise<pendingRepo.PendingReminderItem[]> {
  return pendingRepo.listPending(p(), phone, date, botId);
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

export async function clearDailyRuntimeState(currentDate: string): Promise<void> {
  await flowRepo.clearAllFlows(p());
  await pendingRepo.deletePendingOlderThan(p(), currentDate);
}
