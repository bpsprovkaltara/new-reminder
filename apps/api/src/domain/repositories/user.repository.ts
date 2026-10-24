import type { PrismaClient } from '@prisma/client';
import type { Role, UserRow } from '../db/types';

function jsonToString(value: unknown): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value ?? []);
}

export function mapUserRow(row: {
  phone: string;
  name: string;
  role: string;
  isActive: boolean;
  reminderPagi: string;
  reminderSore: string;
  hariKerja: unknown;
  maxFollowups: number;
}): UserRow {
  return {
    phone: row.phone,
    name: row.name,
    role: row.role as Role,
    isActive: row.isActive,
    reminderPagi: row.reminderPagi,
    reminderSore: row.reminderSore,
    hariKerja: jsonToString(row.hariKerja),
    maxFollowups: row.maxFollowups,
  };
}

export async function findUserByPhone(
  prisma: PrismaClient,
  phone: string,
): Promise<UserRow | null> {
  const row = await prisma.user.findUnique({
    where: { phone },
    select: {
      phone: true,
      name: true,
      role: true,
      isActive: true,
      reminderPagi: true,
      reminderSore: true,
      hariKerja: true,
      maxFollowups: true,
    },
  });
  return row ? mapUserRow(row) : null;
}

export async function upsertUserRow(
  prisma: PrismaClient,
  phone: string,
  name: string,
  role: Role = 'user',
): Promise<void> {
  await prisma.user.upsert({
    where: { phone },
    create: { phone, name, role, isActive: true },
    update: { name, role },
  });
}

/** Creates a `user` or renames an existing one; never touches an existing role. */
export async function upsertUserKeepRole(prisma: PrismaClient, phone: string, name: string): Promise<void> {
  await prisma.user.upsert({
    where: { phone },
    create: { phone, name, role: 'user', isActive: true },
    update: { name },
  });
}

export async function updateUserField(
  prisma: PrismaClient,
  phone: string,
  field:
    'reminderPagi' | 'reminderSore' | 'hariKerja' | 'maxFollowups' | 'isActive',
  value: string | number | boolean | object,
): Promise<void> {
  const data: Record<string, unknown> = { [field]: value };
  await prisma.user.updateMany({
    where: { phone },
    data: data as Record<string, never>,
  });
}

export async function deleteUserCascade(
  prisma: PrismaClient,
  phone: string,
): Promise<boolean> {
  const exists = await prisma.user.findUnique({
    where: { phone },
    select: { phone: true },
  });
  if (!exists) return false;
  await prisma.$transaction([
    prisma.attendanceLog.deleteMany({ where: { phone } }),
    prisma.reminderCompletion.deleteMany({ where: { phone } }),
    prisma.flowState.deleteMany({ where: { phone } }),
    prisma.pendingReminderContext.deleteMany({ where: { phone } }),
    prisma.autoResendState.deleteMany({ where: { phone } }),
    prisma.leaveRequest.deleteMany({ where: { phone } }),
    prisma.rateLimit.deleteMany({ where: { phone } }),
    prisma.user.delete({ where: { phone } }),
  ]);
  return true;
}

export async function listAllUsers(prisma: PrismaClient): Promise<UserRow[]> {
  const rows = await prisma.user.findMany({
    select: {
      phone: true,
      name: true,
      role: true,
      isActive: true,
      reminderPagi: true,
      reminderSore: true,
      hariKerja: true,
      maxFollowups: true,
    },
  });
  return rows.map(mapUserRow);
}

export async function listActivePhones(
  prisma: PrismaClient,
): Promise<Array<{ phone: string }>> {
  return prisma.user.findMany({
    where: { isActive: true },
    select: { phone: true },
  });
}

/**
 * Returns the subset of `phones` that have at least one interaction record
 * (a ReminderCompletion = the user replied/confirmed at least once).
 * Used to detect "cold contacts" that should be skipped during blast.
 */
export async function findPhonesWithInteraction(
  prisma: PrismaClient,
  phones: string[],
): Promise<Set<string>> {
  if (phones.length === 0) return new Set();
  const rows = await prisma.reminderCompletion.findMany({
    where: { phone: { in: phones } },
    select: { phone: true },
    distinct: ['phone'],
  });
  return new Set(rows.map((r) => r.phone));
}

export async function listAdminPhones(
  prisma: PrismaClient,
): Promise<Array<{ phone: string }>> {
  return prisma.user.findMany({
    where: { role: 'admin' },
    select: { phone: true },
  });
}

export async function updateDefaultReminderTimes(
  prisma: PrismaClient,
  type: 'pagi' | 'sore',
  timeValue: string,
): Promise<number> {
  if (type === 'pagi') {
    const r = await prisma.user.updateMany({
      where: { usesDefaultPagi: true },
      data: { reminderPagi: timeValue },
    });
    return r.count;
  }
  const r = await prisma.user.updateMany({
    where: { usesDefaultSore: true },
    data: { reminderSore: timeValue },
  });
  return r.count;
}

export async function listUsersSearch(
  prisma: PrismaClient,
  params: { q?: string; take: number; skip: number },
): Promise<UserRow[]> {
  const q = params.q?.trim();
  const where =
    q && q.length > 0
      ? {
          OR: [
            { phone: { contains: q } },
            { name: { contains: q, mode: 'insensitive' as const } },
          ],
        }
      : {};
  const rows = await prisma.user.findMany({
    where,
    select: {
      phone: true,
      name: true,
      role: true,
      isActive: true,
      reminderPagi: true,
      reminderSore: true,
      hariKerja: true,
      maxFollowups: true,
    },
    orderBy: { phone: 'asc' },
    take: params.take,
    skip: params.skip,
  });
  return rows.map(mapUserRow);
}
