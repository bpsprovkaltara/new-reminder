import type { NotificationStatus, PrismaClient, WebhookStatus } from '@prisma/client';

export type CreateNotificationInput = {
  id: string;
  apiKeyId?: string | null;
  phone: string;
  externalId?: string | null;
  ref?: string | null;
  message: string;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
};

export type UpdateNotificationInput = {
  status?: NotificationStatus;
  bullJobId?: string | null;
  lastError?: string | null;
  sentAt?: Date | null;
  webhookStatus?: WebhookStatus | null;
  webhookAttempts?: number;
  webhookLastAt?: Date | null;
  webhookLastError?: string | null;
};

export type ListNotificationsFilter = {
  status?: NotificationStatus;
  phone?: string;
  apiKeyId?: string;
  dateFrom?: string;
  dateTo?: string;
};

export async function createNotification(prisma: PrismaClient, input: CreateNotificationInput) {
  return prisma.notification.create({
    data: {
      id: input.id,
      apiKeyId: input.apiKeyId ?? null,
      phone: input.phone,
      externalId: input.externalId ?? null,
      ref: input.ref ?? null,
      message: input.message,
      status: 'QUEUED',
      webhookUrl: input.webhookUrl ?? null,
      webhookSecret: input.webhookSecret ?? null,
    },
  });
}

export async function findNotificationById(prisma: PrismaClient, id: string) {
  return prisma.notification.findUnique({ where: { id } });
}

export async function updateNotification(
  prisma: PrismaClient,
  id: string,
  data: UpdateNotificationInput,
): Promise<void> {
  await prisma.notification.update({ where: { id }, data });
}

export async function listNotificationsPaged(
  prisma: PrismaClient,
  filter: ListNotificationsFilter,
  opts: { take: number; cursor?: string },
) {
  const dateFilter: { gte?: Date; lt?: Date } = {};
  if (filter.dateFrom) dateFilter.gte = new Date(filter.dateFrom);
  if (filter.dateTo) {
    const d = new Date(filter.dateTo);
    d.setDate(d.getDate() + 1);
    dateFilter.lt = d;
  }

  const rows = await prisma.notification.findMany({
    where: {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.phone ? { phone: filter.phone } : {}),
      ...(filter.apiKeyId ? { apiKeyId: filter.apiKeyId } : {}),
      ...(filter.dateFrom || filter.dateTo ? { createdAt: dateFilter } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: opts.take + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true,
      apiKeyId: true,
      phone: true,
      externalId: true,
      ref: true,
      message: true,
      status: true,
      bullJobId: true,
      lastError: true,
      sentAt: true,
      webhookUrl: true,
      webhookStatus: true,
      webhookAttempts: true,
      webhookLastAt: true,
      webhookLastError: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  const hasMore = rows.length > opts.take;
  const items = hasMore ? rows.slice(0, opts.take) : rows;
  const nextCursor = hasMore ? items[items.length - 1]?.id : undefined;
  return { items, nextCursor };
}
