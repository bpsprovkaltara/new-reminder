import type { Prisma, PrismaClient, ReminderDeliveryKind, ReminderDeliveryStatus } from '@prisma/client';

export type CreateReminderDeliveryInput = {
  phone: string;
  date: string;
  reminderId: string;
  kind: ReminderDeliveryKind;
  followupSeq: number | null;
  slotTime: string;
  botId?: string | null;
};

export async function createQueued(
  prisma: PrismaClient,
  input: CreateReminderDeliveryInput,
): Promise<{ id: string }> {
  let botId = input.botId;
  if (botId === undefined) {
    const cfg = await prisma.whatsappSenderConfig
      ?.findUnique({ where: { id: 'default' }, select: { primaryBotId: true } })
      .catch(() => null);
    botId = cfg?.primaryBotId ?? null;
  }
  const row = await prisma.reminderDelivery.create({
    data: {
      phone: input.phone,
      date: input.date,
      reminderId: input.reminderId,
      kind: input.kind,
      followupSeq: input.followupSeq,
      slotTime: input.slotTime,
      ...(botId !== undefined ? { botId } : {}),
      status: 'QUEUED',
    },
    select: { id: true },
  });
  return row;
}

export type UpdateReminderDeliveryInput = {
  status: Exclude<ReminderDeliveryStatus, 'QUEUED'>;
  skipReason?: string;
  lastError?: string;
  sentAt?: Date;
  waMessageId?: string | null;
};

/** Final-status guard: only QUEUED rows may move to a final status. Returns false when the row was already final. */
export async function transitionFromQueued(
  prisma: PrismaClient,
  id: string,
  data: UpdateReminderDeliveryInput,
): Promise<boolean> {
  const { count } = await prisma.reminderDelivery.updateMany({ where: { id, status: 'QUEUED' }, data });
  return count === 1;
}

export async function findStatus(prisma: PrismaClient, id: string): Promise<ReminderDeliveryStatus | null> {
  const row = await prisma.reminderDelivery.findUnique({ where: { id }, select: { status: true } });
  return row?.status ?? null;
}

export async function findForWorker(
  prisma: PrismaClient,
  id: string,
): Promise<{ status: ReminderDeliveryStatus; botId: string | null } | null> {
  return prisma.reminderDelivery.findUnique({
    where: { id },
    select: { status: true, botId: true },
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

export type ListDeliveriesFilter = {
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  reminderId?: string;
  phone?: string;
  status?: ReminderDeliveryStatus;
  botId?: string;
};

export type ReminderDeliveryWithBot = Prisma.ReminderDeliveryGetPayload<{
  include: { bot: { select: { id: true; name: true } } };
}>;

export async function listDeliveriesPaged(
  prisma: PrismaClient,
  filter: ListDeliveriesFilter,
  opts: { take: number; cursor?: string },
): Promise<{ items: ReminderDeliveryWithBot[]; nextCursor: string | null }> {
  const where: Prisma.ReminderDeliveryWhereInput = {};
  if (filter.date) {
    where.date = filter.date;
  } else if (filter.dateFrom || filter.dateTo) {
    where.date = {};
    if (filter.dateFrom) (where.date as Prisma.StringFilter).gte = filter.dateFrom;
    if (filter.dateTo) (where.date as Prisma.StringFilter).lte = filter.dateTo;
  }
  if (filter.reminderId) where.reminderId = filter.reminderId;
  if (filter.phone) where.phone = filter.phone;
  if (filter.status) where.status = filter.status;
  if (filter.botId) where.botId = filter.botId;

  const rows = await prisma.reminderDelivery.findMany({
    where,
    include: { bot: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: opts.take + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
  });
  let nextCursor: string | null = null;
  let items = rows;
  if (rows.length > opts.take) {
    const lastKept = rows[opts.take - 1];
    nextCursor = lastKept?.id ?? null;
    items = rows.slice(0, opts.take);
  }
  return { items, nextCursor };
}

export async function countByDateAndStatus(
  prisma: PrismaClient,
  date: string,
): Promise<{ status: ReminderDeliveryStatus; count: number }[]> {
  const grouped = await prisma.reminderDelivery.groupBy({
    by: ['status'],
    where: { date },
    _count: { status: true },
  });
  return grouped.map((g) => ({ status: g.status, count: g._count.status }));
}

export async function listRecentFailures(prisma: PrismaClient, take: number) {
  return prisma.reminderDelivery.findMany({
    where: { status: { in: ['FAILED', 'SKIPPED'] } },
    orderBy: { updatedAt: 'desc' },
    take,
    select: {
      id: true,
      phone: true,
      date: true,
      reminderId: true,
      status: true,
      lastError: true,
      skipReason: true,
      updatedAt: true,
    },
  });
}

export async function countByDateAndSkipReason(
  prisma: PrismaClient,
  date: string,
  skipReason: string,
): Promise<number> {
  return prisma.reminderDelivery.count({
    where: { date, skipReason },
  });
}

export async function countByReminderId(prisma: PrismaClient, reminderId: string): Promise<number> {
  return prisma.reminderDelivery.count({ where: { reminderId } });
}

const DEFAULT_BOT_ID = 'bot_default';

/** Resolves which reminder a quoted WhatsApp message ID belonged to for this phone, date, and bot conversation. */
export async function findReminderIdByWaMessageId(
  prisma: PrismaClient,
  phone: string,
  date: string,
  waMessageId: string,
  botId?: string | null,
): Promise<string | null> {
  const botFilter =
    botId === DEFAULT_BOT_ID
      ? { OR: [{ botId }, { botId: null }] }
      : botId
        ? { botId }
        : {};
  const row = await prisma.reminderDelivery.findFirst({
    where: { phone, date, waMessageId, ...botFilter },
    orderBy: { createdAt: 'desc' },
    select: { reminderId: true },
  });
  return row?.reminderId ?? null;
}
