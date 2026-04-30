import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

export async function checkAndRecord(
  prisma: PrismaClient,
  phone: string,
  maxMessages: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; count: number; resetIn: number }> {
  return prisma.$transaction(
    async (tx) => {
      const windowStart = new Date(Date.now() - windowSeconds * 1000);
      const count = await tx.rateLimit.count({
        where: {
          phone,
          timestamp: { gte: windowStart },
        },
      });
      if (count >= maxMessages) {
        return { allowed: false, count: count + 1, resetIn: windowSeconds };
      }
      await tx.rateLimit.create({
        data: { phone, timestamp: new Date() },
      });
      return { allowed: true, count: count + 1, resetIn: windowSeconds };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}
