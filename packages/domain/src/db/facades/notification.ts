import * as notificationRepo from '../../repositories/notification.repository';
import { p } from './prisma';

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

export async function countNotificationsByDateStatus(startOfDay: Date, endOfDay: Date) {
  return notificationRepo.countByDateAndStatus(p(), startOfDay, endOfDay);
}

export async function listRecentNotificationFailures(take: number) {
  return notificationRepo.listRecentNotificationFailures(p(), take);
}
