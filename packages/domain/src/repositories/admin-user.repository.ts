import type { PrismaClient } from '@prisma/client';

const eligible = {
  isActive: true,
  OR: [
    { menaraPegawaiId: null },
    { menaraPegawai: { deleted: false, status: { in: ['AKTIF', 'CUTI'] } } },
  ],
};

export async function findByEmail(prisma: PrismaClient, email: string) {
  return prisma.adminUser.findUnique({ where: { ...eligible, email: email.toLowerCase().trim() } });
}

export async function findEligibleAdmin(
  prisma: PrismaClient,
  key: { id: string } | { menaraPegawaiId: string },
  familyId?: string,
  sso = false,
) {
  return prisma.adminUser.findUnique({
    where: {
      ...eligible,
      ...key,
      ...(sso && { AND: { menaraPegawaiId: { not: null } } }),
      ...(familyId && { refreshTokens: { some: { familyId, revokedAt: null, expiresAt: { gt: new Date() } } } }),
    },
    select: { id: true, email: true },
  });
}

export async function createAdmin(
  prisma: PrismaClient,
  params: { email: string; passwordHash: string },
): Promise<{ id: string; email: string }> {
  const row = await prisma.adminUser.create({
    data: {
      email: params.email.toLowerCase().trim(),
      passwordHash: params.passwordHash,
    },
    select: { id: true, email: true },
  });
  return row;
}

export async function countAdmins(prisma: PrismaClient): Promise<number> {
  return prisma.adminUser.count();
}
