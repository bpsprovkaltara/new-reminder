import type { Prisma, PrismaClient } from '@prisma/client';
import type { FlowKind, FlowStateRecord } from '../db/types';

export async function saveFlow(
  prisma: PrismaClient,
  phone: string,
  kind: FlowKind,
  data: Record<string, unknown>,
): Promise<void> {
  const json = data as Prisma.InputJsonValue;
  await prisma.flowState.upsert({
    where: { phone },
    create: { phone, kind, data: json },
    update: { kind, data: json },
  });
}

export async function getFlow(prisma: PrismaClient, phone: string): Promise<FlowStateRecord | null> {
  const row = await prisma.flowState.findUnique({ where: { phone } });
  if (!row) return null;
  return {
    phone: row.phone,
    kind: row.kind as FlowKind,
    data: row.data as Record<string, unknown>,
    updatedAt: row.updatedAt,
  };
}

export async function clearFlow(prisma: PrismaClient, phone: string): Promise<void> {
  await prisma.flowState.deleteMany({ where: { phone } });
}

export async function clearAllFlows(prisma: PrismaClient): Promise<void> {
  await prisma.flowState.deleteMany();
}
