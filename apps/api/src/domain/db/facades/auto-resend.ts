import * as autoResendRepo from '../../repositories/auto-resend.repository';
import * as sentRepo from '../../repositories/sent-message.repository';
import { p } from './prisma';

export async function upsertAutoResendState(record: import('../types').AutoResendRecord): Promise<void> {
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

export async function releaseMessageDispatched(idempotencyKey: string): Promise<void> {
  await sentRepo.releaseDispatched(p(), idempotencyKey);
}

export async function removeAutoResendState(phone: string, date: string, reminderId: string): Promise<void> {
  await autoResendRepo.removeAutoResend(p(), phone, date, reminderId);
}

export async function clearAutoResendForPeriod(phone: string, startDate: string, endDate: string): Promise<void> {
  await autoResendRepo.clearForPeriod(p(), phone, startDate, endDate);
}
