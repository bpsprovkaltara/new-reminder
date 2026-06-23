import type { PrismaClient } from '@prisma/client';
import { getPrisma } from '../infra/prisma';

function prisma(): PrismaClient {
  return getPrisma();
}

export async function waAuthGet(sessionId: string, key: string): Promise<string | null> {
  const row = await prisma().whatsappAuthState.findUnique({
    where: { sessionId_key: { sessionId, key } },
    select: { data: true },
  });
  return row?.data ?? null;
}

export async function waAuthSet(sessionId: string, key: string, data: string): Promise<void> {
  await prisma().whatsappAuthState.upsert({
    where: { sessionId_key: { sessionId, key } },
    create: { sessionId, key, data },
    update: { data },
  });
}

export async function waAuthDel(sessionId: string, key: string): Promise<void> {
  await prisma().whatsappAuthState.deleteMany({
    where: { sessionId, key },
  });
}

export async function waAuthClear(sessionId: string): Promise<void> {
  await prisma().whatsappAuthState.deleteMany({
    where: { sessionId },
  });
}
