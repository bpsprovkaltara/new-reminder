import type { PrismaClient } from '@prisma/client';

export async function markDispatchedOnce(prisma: PrismaClient, idempotencyKey: string): Promise<boolean> {
  const result = await prisma.sentMessageLog.createMany({
    data: [{ idempotencyKey }],
    skipDuplicates: true,
  });
  return result.count > 0;
}

/** Roll back a dispatch-log claim when the enqueue itself failed, so a retry in the next tick can proceed. */
export async function releaseDispatched(prisma: PrismaClient, idempotencyKey: string): Promise<void> {
  await prisma.sentMessageLog.deleteMany({ where: { idempotencyKey } });
}
