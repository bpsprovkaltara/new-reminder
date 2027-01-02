import type { Prisma, PrismaClient, NotificationStatus } from '@prisma/client';

export type CreateNotificationInput = {
  phone: string;
  message: string;
  topic?: string | null;
  idempotencyKey?: string | null;
  callbackUrl?: string | null;
  createdByApiKeyId?: string | null;
  botId?: string | null;
};

export async function createQueued(
  prisma: PrismaClient,
  input: CreateNotificationInput,
): Promise<{ id: string }> {
  let botId = input.botId;
  if (botId === undefined) {
    const cfg = await prisma.whatsappSenderConfig
      ?.findUnique({ where: { id: 'default' }, select: { primaryBotId: true } })
      .catch(() => null);
    botId = cfg?.primaryBotId ?? null;
  }
  const row = await prisma.notification.create({
    data: {
      phone: input.phone,
      message: input.message,
      topic: input.topic ?? null,
      status: 'QUEUED',
      idempotencyKey: input.idempotencyKey ?? null,
      callbackUrl: input.callbackUrl ?? null,
      createdByApiKeyId: input.createdByApiKeyId ?? null,
      ...(botId !== undefined ? { botId } : {}),
    },
    select: { id: true },
  });
  return row;
}

export async function findById(prisma: PrismaClient, id: string) {
  return prisma.notification.findUnique({ where: { id } });
}

/**
 * Idempotency lookup is scoped to the creating principal so one caller's key can
 * never resolve to (or collide with) another caller's notification. `null`
 * createdByApiKeyId is the admin/session actor; those rows are matched only
 * against other admin-created rows.
 */
export async function findByIdempotencyKey(
  prisma: PrismaClient,
  idempotencyKey: string,
  createdByApiKeyId: string | null,
) {
  return prisma.notification.findFirst({ where: { idempotencyKey, createdByApiKeyId } });
}

export type UpdateNotificationInput = {
  status: NotificationStatus;
  lastError?: string | null;
  bullJobId?: string | null;
  sentAt?: Date | null;
};

export async function updateById(
  prisma: PrismaClient,
  id: string,
  data: UpdateNotificationInput,
): Promise<void> {
  await prisma.notification.update({
    where: { id },
    data: {
      status: data.status,
      ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
      ...(data.bullJobId !== undefined ? { bullJobId: data.bullJobId } : {}),
      ...(data.sentAt !== undefined ? { sentAt: data.sentAt } : {}),
    },
  });
}

export async function markFailedEnqueue(prisma: PrismaClient, id: string, message: string): Promise<void> {
  await prisma.notification.update({
    where: { id },
    data: {
      status: 'FAILED',
      lastError: message.slice(0, 4000),
      // Nothing was queued: free the key, or the caller's retry would only get this row back.
      idempotencyKey: null,
    },
  });
}

export async function setBullJobId(prisma: PrismaClient, id: string, bullJobId: string): Promise<void> {
  await prisma.notification.update({
    where: { id },
    data: { bullJobId },
  });
}

export async function markFailedIfStillQueued(
  prisma: PrismaClient,
  id: string,
  message: string,
): Promise<void> {
  await prisma.notification.updateMany({
    where: { id, status: 'QUEUED' },
    data: { status: 'FAILED', lastError: message.slice(0, 4000) },
  });
}

export async function recordWebhookResult(
  prisma: PrismaClient,
  id: string,
  params: { callbackStatus: string; callbackAttempts: number; callbackedAt?: Date | null },
): Promise<void> {
  await prisma.notification.update({
    where: { id },
    data: {
      callbackStatus: params.callbackStatus,
      callbackAttempts: params.callbackAttempts,
      ...(params.callbackedAt !== undefined ? { callbackedAt: params.callbackedAt } : {}),
    },
  });
}

export type ListNotificationsFilter = {
  phone?: string;
  status?: NotificationStatus;
  createdByApiKeyId?: string;
  botId?: string;
};

export async function listPaged(
  prisma: PrismaClient,
  filter: ListNotificationsFilter,
  opts: { take: number; cursor?: string },
): Promise<{ items: Prisma.NotificationGetPayload<object>[]; nextCursor: string | null }> {
  const where: Prisma.NotificationWhereInput = {};
  if (filter.phone) where.phone = filter.phone;
  if (filter.status) where.status = filter.status;
  if (filter.createdByApiKeyId) where.createdByApiKeyId = filter.createdByApiKeyId;
  if (filter.botId) where.botId = filter.botId;

  const rows = await prisma.notification.findMany({
    where,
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

/** Status breakdown for notifications created on the given calendar date (server local). */
export async function countByDateAndStatus(
  prisma: PrismaClient,
  startOfDay: Date,
  endOfDay: Date,
): Promise<{ status: NotificationStatus; count: number }[]> {
  const grouped = await prisma.notification.groupBy({
    by: ['status'],
    where: { createdAt: { gte: startOfDay, lt: endOfDay } },
    _count: { status: true },
  });
  return grouped.map((g) => ({ status: g.status, count: g._count.status }));
}

/** Most recent notifications whose delivery or callback failed, newest first. */
export async function listRecentNotificationFailures(prisma: PrismaClient, take: number) {
  return prisma.notification.findMany({
    where: { OR: [{ status: 'FAILED' }, { callbackStatus: 'exhausted' }, { callbackStatus: 'blocked' }] },
    orderBy: { updatedAt: 'desc' },
    take,
    select: {
      id: true,
      phone: true,
      status: true,
      callbackStatus: true,
      callbackAttempts: true,
      lastError: true,
      updatedAt: true,
    },
  });
}
