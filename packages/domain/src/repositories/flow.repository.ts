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

function extractDraftsByKind(
  existing: { kind: string; data: unknown } | null,
): Partial<Record<FlowKind, Record<string, unknown>>> {
  const byKind: Partial<Record<FlowKind, Record<string, unknown>>> = {};
  if (!existing || !existing.data || typeof existing.data !== 'object' || Array.isArray(existing.data)) {
    return byKind;
  }
  const raw = existing.data as Record<string, unknown>;
  if (raw.draftsByKind && typeof raw.draftsByKind === 'object' && !Array.isArray(raw.draftsByKind)) {
    for (const [k, v] of Object.entries(raw.draftsByKind as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const entries = { ...(v as Record<string, unknown>) };
        if (Object.keys(entries).length > 0) {
          byKind[k as FlowKind] = entries;
        }
      }
    }
    return byKind;
  }
  const existingKind = existing.kind as FlowKind;
  if (raw.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
    const entries = { ...(raw.drafts as Record<string, unknown>) };
    if (Object.keys(entries).length > 0) {
      byKind[existingKind] = entries;
    }
  } else if ('step' in raw) {
    const legacyBotId = typeof raw.originBotId === 'string' ? raw.originBotId : 'bot_default';
    byKind[existingKind] = { [legacyBotId]: raw };
  }
  return byKind;
}

/**
 * Atomically sets or clears a chat-scoped draft inside `flow_state.data.draftsByKind[kind][botId]`
 * so concurrent drafts on two different bots or different flow kinds (`#ingatkan` vs `#broadcast`)
 * never clobber one another.
 */
export async function updateScopedFlowDraft(
  prisma: PrismaClient,
  phone: string,
  kind: FlowKind,
  botId: string,
  draft: Record<string, unknown> | null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`flow_draft:${phone}`}))`;
    const existing = await tx.flowState.findUnique({ where: { phone } });
    const byKind = extractDraftsByKind(existing);
    const kindDrafts: Record<string, unknown> = { ...(byKind[kind] ?? {}) };
    if (draft === null) {
      delete kindDrafts[botId];
    } else {
      kindDrafts[botId] = draft;
    }
    if (Object.keys(kindDrafts).length === 0) {
      delete byKind[kind];
    } else {
      byKind[kind] = kindDrafts;
    }

    const remainingKinds = Object.keys(byKind) as FlowKind[];
    if (remainingKinds.length === 0) {
      if (existing && existing.kind !== 'registration') {
        await tx.flowState.deleteMany({ where: { phone } });
      }
      return;
    }
    const nextKind = byKind[kind] ? kind : remainingKinds[0]!;
    const json = { draftsByKind: byKind } as Prisma.InputJsonValue;
    await tx.flowState.upsert({
      where: { phone },
      create: { phone, kind: nextKind, data: json },
      update: { kind: nextKind, data: json },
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
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`flow_draft:${phone}`}))`;
    const existing = await tx.flowState.findUnique({ where: { phone } });
    if (!existing || !existing.data || typeof existing.data !== 'object') {
      return null;
    }
    const byKind = extractDraftsByKind(existing);
    const kindDrafts = byKind[kind];
    if (!kindDrafts) return null;
    const found = kindDrafts[botId];
    if (!found || typeof found !== 'object' || Array.isArray(found)) {
      return null;
    }
    delete kindDrafts[botId];
    if (Object.keys(kindDrafts).length === 0) {
      delete byKind[kind];
    }
    const remainingKinds = Object.keys(byKind) as FlowKind[];
    if (remainingKinds.length === 0) {
      await tx.flowState.deleteMany({ where: { phone } });
    } else {
      await tx.flowState.update({
        where: { phone },
        data: {
          kind: byKind[kind] ? kind : remainingKinds[0]!,
          data: { draftsByKind: byKind } as Prisma.InputJsonValue,
        },
      });
    }
    return found as Record<string, unknown>;
  });
}
