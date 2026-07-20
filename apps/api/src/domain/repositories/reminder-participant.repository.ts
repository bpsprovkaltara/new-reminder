import type { PrismaClient } from '@prisma/client';

export async function listPhonesForReminder(prisma: PrismaClient, reminderId: string): Promise<string[]> {
  const rows = await prisma.reminderParticipant.findMany({
    where: { reminderId },
    select: { phone: true },
  });
  return rows.map((r) => r.phone);
}

export async function addParticipant(
  prisma: PrismaClient,
  params: { reminderId: string; phone: string; createdByAdminId?: string | null },
): Promise<void> {
  await prisma.reminderParticipant.upsert({
    where: { reminderId_phone: { reminderId: params.reminderId, phone: params.phone } },
    create: {
      reminderId: params.reminderId,
      phone: params.phone,
      createdByAdminId: params.createdByAdminId ?? null,
    },
    update: {},
  });
}

export async function removeParticipant(prisma: PrismaClient, reminderId: string, phone: string): Promise<boolean> {
  try {
    await prisma.reminderParticipant.delete({
      where: { reminderId_phone: { reminderId, phone } },
    });
    return true;
  } catch {
    return false;
  }
}

export async function countForReminder(prisma: PrismaClient, reminderId: string): Promise<number> {
  return prisma.reminderParticipant.count({ where: { reminderId } });
}
