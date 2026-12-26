import type { PrismaClient } from '@prisma/client';

export async function listPhonesForReminder(
  prisma: PrismaClient,
  reminderId: string,
): Promise<string[]> {
  const rows = await prisma.reminderParticipant.findMany({
    where: { reminderId },
    select: { phone: true },
  });
  return rows.map((r) => r.phone);
}

/** Batch lookup of participant phones for multiple custom-target reminders (avoids N+1 queries). */
export async function listPhonesForReminders(
  prisma: PrismaClient,
  reminderIds: string[],
): Promise<Map<string, string[]>> {
  if (reminderIds.length === 0) return new Map();
  const rows = await prisma.reminderParticipant.findMany({
    where: { reminderId: { in: reminderIds } },
    select: { reminderId: true, phone: true },
  });
  const out = new Map<string, string[]>();
  for (const row of rows) {
    const list = out.get(row.reminderId);
    if (list) list.push(row.phone);
    else out.set(row.reminderId, [row.phone]);
  }
  return out;
}

export async function addParticipant(
  prisma: PrismaClient,
  params: {
    reminderId: string;
    phone: string;
    createdByAdminId?: string | null;
  },
): Promise<void> {
  await prisma.reminderParticipant.upsert({
    where: {
      reminderId_phone: { reminderId: params.reminderId, phone: params.phone },
    },
    create: {
      reminderId: params.reminderId,
      phone: params.phone,
      createdByAdminId: params.createdByAdminId ?? null,
    },
    update: {},
  });
}

export async function removeParticipant(
  prisma: PrismaClient,
  reminderId: string,
  phone: string,
): Promise<boolean> {
  try {
    await prisma.reminderParticipant.delete({
      where: { reminderId_phone: { reminderId, phone } },
    });
    return true;
  } catch {
    return false;
  }
}

export async function countForReminder(
  prisma: PrismaClient,
  reminderId: string,
): Promise<number> {
  return prisma.reminderParticipant.count({ where: { reminderId } });
}

/** One aggregate query for a batch of reminder ids, instead of one COUNT per row (N+1). */
export async function countForReminders(
  prisma: PrismaClient,
  reminderIds: string[],
): Promise<Map<string, number>> {
  if (reminderIds.length === 0) return new Map();
  const rows = await prisma.reminderParticipant.groupBy({
    by: ['reminderId'],
    where: { reminderId: { in: reminderIds } },
    _count: { reminderId: true },
  });
  return new Map(rows.map((r) => [r.reminderId, r._count.reminderId]));
}
