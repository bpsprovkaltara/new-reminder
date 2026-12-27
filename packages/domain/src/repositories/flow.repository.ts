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

/**
 * Atomically sets or clears a chat-scoped draft inside `flow_state.data.drafts[botId]`
 * so concurrent drafts on two different bots never clobber one another.
 */
export async function updateScopedFlowDraft(
  prisma: PrismaClient,
  phone: string,
  kind: FlowKind,
  botId: string,
  draft: Record<string, unknown> | null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`flow_draft:${kind}:${phone}`}))`;
    const existing = await tx.flowState.findUnique({ where: { phone } });
    const drafts: Record<string, unknown> = {};
    if (existing && existing.kind === kind && existing.data && typeof existing.data === 'object') {
      const raw = existing.data as Record<string, unknown>;
      if (raw.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
        Object.assign(drafts, raw.drafts as Record<string, unknown>);
      } else if ('step' in raw) {
        const legacyBotId = typeof raw.originBotId === 'string' ? raw.originBotId : 'bot_default';
        drafts[legacyBotId] = raw;
      }
    }
    if (draft === null) {
      delete drafts[botId];
    } else {
      drafts[botId] = draft;
    }
    if (Object.keys(drafts).length === 0) {
      if (existing?.kind === kind) {
        await tx.flowState.deleteMany({ where: { phone } });
      }
      return;
    }
    const json = { drafts } as Prisma.InputJsonValue;
    await tx.flowState.upsert({
      where: { phone },
      create: { phone, kind, data: json },
      update: { kind, data: json },
    });
  });
}

/**
 * Atomically reads and deletes a chat-scoped draft once under an advisory lock so
 * duplicate or concurrent confirmations can never trigger a second execution (#128).
 */
export async function consumeScopedFlowDraft(
  prisma: PrismaClient,
  phone: string,
  kind: FlowKind,
  botId: string,
): Promise<Record<string, unknown> | null> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`flow_draft:${kind}:${phone}`}))`;
    const existing = await tx.flowState.findUnique({ where: { phone } });
    if (!existing || existing.kind !== kind || !existing.data || typeof existing.data !== 'object') {
      return null;
    }
    const raw = existing.data as Record<string, unknown>;
    const drafts: Record<string, unknown> = {};
    if (raw.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
      Object.assign(drafts, raw.drafts as Record<string, unknown>);
    } else if ('step' in raw) {
      const legacyBotId = typeof raw.originBotId === 'string' ? raw.originBotId : 'bot_default';
      drafts[legacyBotId] = raw;
    }
    const found = drafts[botId];
    if (!found || typeof found !== 'object' || Array.isArray(found)) {
      return null;
    }
    delete drafts[botId];
    if (Object.keys(drafts).length === 0) {
      await tx.flowState.deleteMany({ where: { phone } });
    } else {
      await tx.flowState.update({
        where: { phone },
        data: { data: { drafts } as Prisma.InputJsonValue },
      });
    }
    return found as Record<string, unknown>;
  });
}
