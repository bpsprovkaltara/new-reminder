import type { Prisma, PrismaClient } from '@prisma/client';
import { createHash, timingSafeEqual } from 'node:crypto';

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export type ApiKeyProfileRow = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: Prisma.JsonValue;
  appCode: string | null;
  appLabel: string | null;
  defaultCallbackUrl: string | null;
  webhookSecretEnc: string | null;
  webhookSecretUpdatedAt: Date | null;
  botId: string | null;
  bot?: { id: string; name: string } | null;
  createdAt: Date;
};

const PUBLIC_SELECT = {
  id: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  appCode: true,
  appLabel: true,
  defaultCallbackUrl: true,
  webhookSecretEnc: true,
  webhookSecretUpdatedAt: true,
  botId: true,
  bot: { select: { id: true, name: true } },
  createdAt: true,
} as const;

export function toPublicApiKey(row: ApiKeyProfileRow) {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
    appCode: row.appCode ?? null,
    appLabel: row.appLabel ?? null,
    defaultCallbackUrl: row.defaultCallbackUrl ?? null,
    hasWebhookSecret: Boolean(row.webhookSecretEnc),
    webhookSecretUpdatedAt: row.webhookSecretUpdatedAt
      ? row.webhookSecretUpdatedAt.toISOString()
      : null,
    botId: row.botId ?? row.bot?.id ?? null,
    botName: row.bot?.name ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createApiKey(
  prisma: PrismaClient,
  params: {
    id: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    scopes: Prisma.InputJsonValue;
    createdByAdminId?: string | null;
    appCode?: string | null;
    appLabel?: string | null;
    defaultCallbackUrl?: string | null;
    webhookSecretEnc?: string | null;
    webhookSecretUpdatedAt?: Date | null;
    botId?: string | null;
  },
): Promise<ApiKeyProfileRow> {
  return prisma.apiKey.create({
    data: {
      id: params.id,
      name: params.name,
      keyPrefix: params.keyPrefix,
      keyHash: params.keyHash,
      scopes: params.scopes,
      createdByAdminId: params.createdByAdminId ?? null,
      appCode: params.appCode ?? null,
      appLabel: params.appLabel ?? null,
      defaultCallbackUrl: params.defaultCallbackUrl ?? null,
      webhookSecretEnc: params.webhookSecretEnc ?? null,
      webhookSecretUpdatedAt: params.webhookSecretUpdatedAt ?? null,
      ...(params.botId !== undefined ? { botId: params.botId } : {}),
    },
    select: PUBLIC_SELECT,
  });
}

export async function listActive(prisma: PrismaClient) {
  const rows = await prisma.apiKey.findMany({
    where: { revokedAt: null },
    orderBy: { createdAt: 'desc' },
    select: PUBLIC_SELECT,
  });
  return rows.map(toPublicApiKey);
}

export async function findActiveById(
  prisma: PrismaClient,
  id: string,
): Promise<ApiKeyProfileRow | null> {
  return prisma.apiKey.findFirst({
    where: { id, revokedAt: null },
    select: PUBLIC_SELECT,
  });
}

export async function findByIdForWebhook(
  prisma: PrismaClient,
  id: string,
): Promise<{ id: string; webhookSecretEnc: string | null } | null> {
  return prisma.apiKey.findUnique({
    where: { id },
    select: { id: true, webhookSecretEnc: true },
  });
}

export async function updateProfile(
  prisma: PrismaClient,
  id: string,
  data: {
    name?: string;
    scopes?: Prisma.InputJsonValue;
    appCode?: string | null;
    appLabel?: string | null;
    defaultCallbackUrl?: string | null;
    botId?: string;
  },
): Promise<ApiKeyProfileRow | null> {
  const existing = await prisma.apiKey.findFirst({
    where: { id, revokedAt: null },
    select: { id: true },
  });
  if (!existing) return null;
  return prisma.apiKey.update({
    where: { id },
    data: {
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.scopes !== undefined ? { scopes: data.scopes } : {}),
      ...(data.appCode !== undefined ? { appCode: data.appCode } : {}),
      ...(data.appLabel !== undefined ? { appLabel: data.appLabel } : {}),
      ...(data.defaultCallbackUrl !== undefined
        ? { defaultCallbackUrl: data.defaultCallbackUrl }
        : {}),
      ...(data.botId !== undefined ? { botId: data.botId } : {}),
    },
    select: PUBLIC_SELECT,
  });
}

export async function rotateWebhookSecret(
  prisma: PrismaClient,
  id: string,
  webhookSecretEnc: string,
  updatedAt: Date,
): Promise<ApiKeyProfileRow | null> {
  const existing = await prisma.apiKey.findFirst({
    where: { id, revokedAt: null },
    select: { id: true },
  });
  if (!existing) return null;
  return prisma.apiKey.update({
    where: { id },
    data: {
      webhookSecretEnc,
      webhookSecretUpdatedAt: updatedAt,
    },
    select: PUBLIC_SELECT,
  });
}

export async function findActiveByPrefixAndVerify(
  prisma: PrismaClient,
  rawKey: string,
): Promise<{
  id: string;
  scopes: unknown;
  name: string;
  appCode: string | null;
  appLabel: string | null;
  defaultCallbackUrl: string | null;
  botId: string | null;
} | null> {
  const prefix = rawKey.slice(0, 12);
  const candidates = await prisma.apiKey.findMany({
    where: { keyPrefix: prefix, revokedAt: null },
    select: {
      id: true,
      keyHash: true,
      scopes: true,
      name: true,
      appCode: true,
      appLabel: true,
      defaultCallbackUrl: true,
      botId: true,
    },
  });
  const buf = Buffer.from(hashApiKey(rawKey), 'hex');
  for (const c of candidates) {
    const h = Buffer.from(c.keyHash, 'hex');
    if (h.length === buf.length && timingSafeEqual(h, buf)) {
      return {
        id: c.id,
        scopes: c.scopes,
        name: c.name,
        appCode: c.appCode ?? null,
        appLabel: c.appLabel ?? null,
        defaultCallbackUrl: c.defaultCallbackUrl ?? null,
        botId: c.botId ?? null,
      };
    }
  }
  return null;
}

export async function revoke(prisma: PrismaClient, id: string): Promise<boolean> {
  const r = await prisma.apiKey.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return r.count > 0;
}
