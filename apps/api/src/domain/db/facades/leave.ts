import * as leaveRepo from '../../repositories/leave.repository';
import { p } from './prisma';

export async function getActiveLeaves(phone: string, date: string) {
  return leaveRepo.listActiveForDate(p(), phone, date);
}

export async function addLeaveRequest(
  phone: string,
  startDate: string,
  endDate: string,
  reason: string,
  status: import('../types').LeaveStatus,
): Promise<number> {
  return leaveRepo.createLeave(p(), phone, startDate, endDate, reason, status);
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
