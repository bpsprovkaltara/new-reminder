import type { PrismaClient } from '@prisma/client';

export async function findByEmail(prisma: PrismaClient, email: string) {
  return prisma.adminUser.findUnique({ where: { email: email.toLowerCase().trim() } });
}

export async function findById(prisma: PrismaClient, id: string) {
  return prisma.adminUser.findUnique({ where: { id } });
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
