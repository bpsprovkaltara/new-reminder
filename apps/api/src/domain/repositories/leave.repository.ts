import type { PrismaClient } from '@prisma/client';
import type { LeaveRecord, LeaveStatus } from '../db/types';

function mapLeave(row: {
  id: bigint;
  phone: string;
  startDate: string;
  endDate: string;
  reason: string;
  status: string;
}): LeaveRecord {
  return {
    id: Number(row.id),
    phone: row.phone,
    startDate: row.startDate,
    endDate: row.endDate,
    reason: row.reason,
    status: row.status as LeaveStatus,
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

export async function createLeave(
  prisma: PrismaClient,
  phone: string,
  startDate: string,
  endDate: string,
  reason: string,
  status: LeaveStatus,
): Promise<number> {
  const row = await prisma.leaveRequest.create({
    data: { phone, startDate, endDate, reason, status },
  });
  return Number(row.id);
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
