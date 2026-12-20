import type { PrismaClient } from '@prisma/client';
import type { LeaveRecord, LeaveStatus, MuteSource } from '../db/types';

function mapLeave(row: {
  id: bigint;
  phone: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: string;
  source: string;
}): LeaveRecord {
  return {
    id: Number(row.id),
    phone: row.phone,
    startDate: row.startDate,
    endDate: row.endDate,
    reason: row.reason,
    status: row.status as LeaveStatus,
    source: row.source as MuteSource,
  };
}

export async function listActiveForDate(
  prisma: PrismaClient,
  phone: string,
  date: string,
): Promise<LeaveRecord[]> {
  const rows = await prisma.leaveRequest.findMany({
    where: {
      phone,
      status: 'approved',
      startDate: { lte: date },
      endDate: { gte: date },
    },
  });
  return rows.map(mapLeave);
}

/** Batch lookup of phones with an active approved mute window on `date` (avoids N+1 queries). */
export async function listActiveMutedPhones(
  prisma: PrismaClient,
  phones: string[],
  date: string,
): Promise<Set<string>> {
  if (phones.length === 0) return new Set();
  const rows = await prisma.leaveRequest.findMany({
    where: {
      phone: { in: phones },
      status: 'approved',
      startDate: { lte: date },
      endDate: { gte: date },
    },
    select: { phone: true },
    distinct: ['phone'],
  });
  return new Set(rows.map((r) => r.phone));
}

export async function createLeave(
  prisma: PrismaClient,
  phone: string,
  startDate: string,
  endDate: string,
  reason: string,
  status: LeaveStatus,
  source: MuteSource = 'admin',
): Promise<number> {
  const row = await prisma.leaveRequest.create({
    data: { phone, startDate, endDate, reason, status, source },
  });
  return Number(row.id);
}

/** Cancels active or pending mute windows of a specific source ending on or after `today`. */
export async function cancelActiveBySource(
  prisma: PrismaClient,
  phone: string,
  source: MuteSource,
  today: string,
): Promise<number> {
  const { count } = await prisma.leaveRequest.updateMany({
    where: {
      phone,
      source,
      status: { in: ['approved', 'pending'] },
      endDate: { gte: today },
    },
    data: { status: 'cancelled' },
  });
  return count;
}

/** Cancels active or pending mute windows of a specific source overlapping `[startDate, endDate]`. */
export async function cancelOverlappingBySource(
  prisma: PrismaClient,
  phone: string,
  source: MuteSource,
  startDate: string,
  endDate: string,
): Promise<number> {
  const { count } = await prisma.leaveRequest.updateMany({
    where: {
      phone,
      source,
      status: { in: ['approved', 'pending'] },
      startDate: { lte: endDate },
      endDate: { gte: startDate },
    },
    data: { status: 'cancelled' },
  });
  return count;
}

export async function listActiveBySource(
  prisma: PrismaClient,
  phone: string,
  source: MuteSource,
  date: string,
): Promise<LeaveRecord[]> {
  const rows = await prisma.leaveRequest.findMany({
    where: {
      phone,
      source,
      status: 'approved',
      startDate: { lte: date },
      endDate: { gte: date },
    },
  });
  return rows.map(mapLeave);
}

export async function findOverlap(
  prisma: PrismaClient,
  phone: string,
  startDate: string,
  endDate: string,
): Promise<LeaveRecord | null> {
  const row = await prisma.leaveRequest.findFirst({
    where: {
      phone,
      status: { in: ['approved', 'pending'] },
      startDate: { lte: endDate },
      endDate: { gte: startDate },
    },
  });
  return row ? mapLeave(row) : null;
}

export async function findById(prisma: PrismaClient, id: number): Promise<LeaveRecord | null> {
  const row = await prisma.leaveRequest.findUnique({ where: { id: BigInt(id) } });
  return row ? mapLeave(row) : null;
}

export async function setStatus(prisma: PrismaClient, id: number, status: LeaveStatus): Promise<void> {
  await prisma.leaveRequest.update({
    where: { id: BigInt(id) },
    data: { status },
  });
}

/** Moves a pending leave to its final status; false when another admin already processed it. */
export async function decidePending(
  prisma: PrismaClient,
  id: number,
  status: 'approved' | 'rejected',
): Promise<boolean> {
  const { count } = await prisma.leaveRequest.updateMany({
    where: { id: BigInt(id), status: 'pending' },
    data: { status },
  });
  return count === 1;
}

export async function listByPhone(prisma: PrismaClient, phone: string): Promise<LeaveRecord[]> {
  const rows = await prisma.leaveRequest.findMany({
    where: { phone },
    orderBy: { id: 'desc' },
  });
  return rows.map(mapLeave);
}

export async function cancelForPhone(prisma: PrismaClient, id: number, phone: string): Promise<void> {
  await prisma.leaveRequest.updateMany({
    where: { id: BigInt(id), phone },
    data: { status: 'cancelled' },
  });
}

export async function listRecent(
  prisma: PrismaClient,
  take: number,
): Promise<LeaveRecord[]> {
  const rows = await prisma.leaveRequest.findMany({
    orderBy: { id: 'desc' },
    take,
  });
  return rows.map(mapLeave);
}
