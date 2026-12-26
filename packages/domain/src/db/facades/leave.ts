import * as leaveRepo from '../../repositories/leave.repository';
import { p } from './prisma';

export async function getActiveLeaves(phone: string, date: string) {
  return leaveRepo.listActiveForDate(p(), phone, date);
}

export async function listActiveMutedPhones(phones: string[], date: string): Promise<Set<string>> {
  return leaveRepo.listActiveMutedPhones(p(), phones, date);
}

export async function addLeaveRequest(
  phone: string,
  startDate: string,
  endDate: string,
  reason: string,
  status: import('../types').LeaveStatus,
  source: import('../types').MuteSource = 'admin',
): Promise<number> {
  return leaveRepo.createLeave(p(), phone, startDate, endDate, reason, status, source);
}

export async function cancelActiveMutesBySource(
  phone: string,
  source: import('../types').MuteSource,
  today: string,
): Promise<number> {
  return leaveRepo.cancelActiveBySource(p(), phone, source, today);
}

export async function cancelOverlappingMutesBySource(
  phone: string,
  source: import('../types').MuteSource,
  startDate: string,
  endDate: string,
): Promise<number> {
  return leaveRepo.cancelOverlappingBySource(p(), phone, source, startDate, endDate);
}

export async function getActiveMutesBySource(
  phone: string,
  source: import('../types').MuteSource,
  date: string,
) {
  return leaveRepo.listActiveBySource(p(), phone, source, date);
}

export async function findOverlappingLeave(phone: string, startDate: string, endDate: string) {
  return leaveRepo.findOverlap(p(), phone, startDate, endDate);
}

export async function getLeaveById(id: number) {
  return leaveRepo.findById(p(), id);
}

export async function setLeaveStatus(id: number, status: import('../types').LeaveStatus): Promise<void> {
  await leaveRepo.setStatus(p(), id, status);
}

export async function decidePendingLeave(id: number, status: 'approved' | 'rejected'): Promise<boolean> {
  return leaveRepo.decidePending(p(), id, status);
}

export async function getAllLeaves(phone: string) {
  return leaveRepo.listByPhone(p(), phone);
}

export async function cancelLeave(id: number, phone: string): Promise<void> {
  await leaveRepo.cancelForPhone(p(), id, phone);
}

export async function listRecentLeaves(take: number) {
  return leaveRepo.listRecent(p(), take);
}
