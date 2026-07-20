import type { PrismaClient } from '@prisma/client';

export async function createToken(
  prisma: PrismaClient,
  params: {
    id: string;
    adminUserId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
    userAgentHash?: string | null;
    ipHash?: string | null;
  },
): Promise<void> {
  await prisma.adminRefreshToken.create({
    data: {
      id: params.id,
      adminUserId: params.adminUserId,
      tokenHash: params.tokenHash,
      familyId: params.familyId,
      expiresAt: params.expiresAt,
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

export async function revokeFamily(prisma: PrismaClient, familyId: string): Promise<void> {
  await prisma.adminRefreshToken.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function markRotated(prisma: PrismaClient, id: string): Promise<void> {
  await prisma.adminRefreshToken.update({
    where: { id },
    data: { rotatedAt: new Date(), revokedAt: new Date() },
  });
}

export async function revokeById(prisma: PrismaClient, id: string): Promise<void> {
  await prisma.adminRefreshToken.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}
