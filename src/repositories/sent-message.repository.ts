import type { PrismaClient } from '@prisma/client';

export async function markDispatchedOnce(prisma: PrismaClient, idempotencyKey: string): Promise<boolean> {
  const result = await prisma.sentMessageLog.createMany({
    data: [{ idempotencyKey }],
    skipDuplicates: true,
  });
  return result.count > 0;
}
