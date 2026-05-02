import type { Prisma, PrismaClient } from '@prisma/client';

export async function writeAudit(
  prisma: PrismaClient,
  params: {
    actorAdminId?: string | null;
    actorApiKeyId?: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    metadata?: Prisma.JsonValue;
  },
): Promise<void> {
  await prisma.adminAuditLog.create({
    data: {
      actorAdminId: params.actorAdminId ?? null,
      actorApiKeyId: params.actorApiKeyId ?? null,
      action: params.action,
      targetType: params.targetType,
      targetId: params.targetId ?? null,
      metadata: params.metadata ?? {},
    },
  });
}

export async function listRecent(prisma: PrismaClient, take = 100) {
  return prisma.adminAuditLog.findMany({
    orderBy: { createdAt: 'desc' },
    take,
  });
}
