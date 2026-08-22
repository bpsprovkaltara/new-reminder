import * as reminderDeliveryRepo from '../../repositories/reminder-delivery.repository';
import { p } from './prisma';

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

export async function markReminderDeliveryExpiredIfStillQueued(id: string) {
  await reminderDeliveryRepo.markExpiredIfStillQueued(p(), id);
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
