import type { PrismaClient, ReminderDeliveryKind, ReminderDeliveryStatus } from '@prisma/client';

export type CreateReminderDeliveryInput = {
  phone: string;
  date: string;
  reminderId: string;
  kind: ReminderDeliveryKind;
  followupSeq: number | null;
  slotTime: string;
};

export async function createQueued(
  prisma: PrismaClient,
  input: CreateReminderDeliveryInput,
): Promise<{ id: string }> {
  const row = await prisma.reminderDelivery.create({
    data: {
      phone: input.phone,
      date: input.date,
      reminderId: input.reminderId,
      kind: input.kind,
      followupSeq: input.followupSeq,
      slotTime: input.slotTime,
      status: 'QUEUED',
    },
    select: { id: true },
  });
  return row;
}

export type UpdateReminderDeliveryInput = {
  status: ReminderDeliveryStatus;
  skipReason?: string | null;
  lastError?: string | null;
  bullJobId?: string | null;
  sentAt?: Date | null;
};

export async function updateById(
  prisma: PrismaClient,
  id: string,
  data: UpdateReminderDeliveryInput,
): Promise<void> {
  await prisma.reminderDelivery.update({
    where: { id },
    data: {
      status: data.status,
      ...(data.skipReason !== undefined ? { skipReason: data.skipReason } : {}),
      ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
      ...(data.bullJobId !== undefined ? { bullJobId: data.bullJobId } : {}),
      ...(data.sentAt !== undefined ? { sentAt: data.sentAt } : {}),
    },
  });
}

export async function markFailedEnqueue(prisma: PrismaClient, id: string, message: string): Promise<void> {
  await prisma.reminderDelivery.update({
    where: { id },
    data: {
      status: 'FAILED',
      lastError: message.slice(0, 4000),
    },
  });
}

export async function setBullJobId(prisma: PrismaClient, id: string, bullJobId: string): Promise<void> {
  await prisma.reminderDelivery.update({
    where: { id },
    data: { bullJobId },
  });
}

/** When BullMQ exhausts retries (e.g. repeated "WhatsApp not ready"), avoid leaving rows stuck in QUEUED. */
export async function markFailedIfStillQueued(
  prisma: PrismaClient,
  id: string,
  message: string,
): Promise<void> {
  await prisma.reminderDelivery.updateMany({
    where: { id, status: 'QUEUED' },
    data: { status: 'FAILED', lastError: message.slice(0, 4000) },
  });
}
