import * as reminderDeliveryRepo from '../../repositories/reminder-delivery.repository';
import { p } from './prisma';

export async function setReminderDeliveryBullJobId(id: string, bullJobId: string) {
  await reminderDeliveryRepo.setBullJobId(p(), id, bullJobId);
}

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

export async function countDeliveriesByDateSkipReason(date: string, skipReason: string) {
  return reminderDeliveryRepo.countByDateAndSkipReason(p(), date, skipReason);
}

export async function countDeliveriesForReminder(reminderId: string) {
  return reminderDeliveryRepo.countByReminderId(p(), reminderId);
}

export async function listRecentDeliveryFailures(take: number) {
  return reminderDeliveryRepo.listRecentFailures(p(), take);
}

export async function findReminderIdByWaMessageId(
  phone: string,
  date: string,
  waMessageId: string,
  botId?: string | null,
): Promise<string | null> {
  return reminderDeliveryRepo.findReminderIdByWaMessageId(p(), phone, date, waMessageId, botId);
}
