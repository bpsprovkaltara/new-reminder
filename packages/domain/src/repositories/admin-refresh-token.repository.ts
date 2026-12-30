import type { PrismaClient } from '@prisma/client';

type NewToken = {
  id: string;
  adminUserId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  sessionExpiresAt: Date | null;
  userAgentHash?: string | null;
  ipHash?: string | null;
};

export async function createToken(
  prisma: PrismaClient,
  params: NewToken,
): Promise<void> {
  await prisma.adminRefreshToken.create({
    data: {
      id: params.id,
      adminUserId: params.adminUserId,
      tokenHash: params.tokenHash,
      familyId: params.familyId,
      expiresAt: params.expiresAt,
      sessionExpiresAt: params.sessionExpiresAt,
      userAgentHash: params.userAgentHash ?? null,
      ipHash: params.ipHash ?? null,
    },
  });
}

export async function findValidByHash(prisma: PrismaClient, tokenHash: string) {
  const now = new Date();
  return prisma.adminRefreshToken.findFirst({
    where: {
      tokenHash,
      revokedAt: null,
      expiresAt: { gt: now },
    },
  });
}

export async function revokeFamily(
  prisma: PrismaClient,
  familyId: string,
): Promise<void> {
  await prisma.adminRefreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/**
 * Atomically rotate a refresh token: mark the old one rotated and create its
 * successor in one transaction. The mark-rotated step is a conditional
 * `WHERE revokedAt: null` update — if a concurrent rotation already claimed
 * this token (updateMany affects 0 rows), the transaction aborts before the
 * new token is created and this returns `false`.
 */
export async function rotateToken(
  prisma: PrismaClient,
  params: {
    oldTokenId: string;
    newToken: NewToken;
  },
): Promise<boolean> {
  try {
    await prisma.$transaction(async (tx) => {
      const claimed = await tx.adminRefreshToken.updateMany({
        where: { id: params.oldTokenId, revokedAt: null },
        data: { rotatedAt: new Date(), revokedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new Error('ALREADY_ROTATED');
      }
      await tx.adminRefreshToken.create({
        data: {
          id: params.newToken.id,
          adminUserId: params.newToken.adminUserId,
          tokenHash: params.newToken.tokenHash,
          familyId: params.newToken.familyId,
          expiresAt: params.newToken.expiresAt,
          sessionExpiresAt: params.newToken.sessionExpiresAt,
          userAgentHash: params.newToken.userAgentHash ?? null,
          ipHash: params.newToken.ipHash ?? null,
        },
      });
    });
    return true;
  } catch (err) {
    if (err instanceof Error && err.message === 'ALREADY_ROTATED') return false;
    throw err;
  }
}

export async function revokeById(
  prisma: PrismaClient,
  id: string,
): Promise<void> {
  await prisma.adminRefreshToken.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
