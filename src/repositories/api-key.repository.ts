import type { Prisma, PrismaClient } from '@prisma/client';
import { createHash, timingSafeEqual } from 'node:crypto';

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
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
  },
): Promise<void> {
  await prisma.apiKey.create({
    data: {
      id: params.id,
      name: params.name,
      keyPrefix: params.keyPrefix,
      keyHash: params.keyHash,
      scopes: params.scopes,
      createdByAdminId: params.createdByAdminId ?? null,
    },
  });
}

export async function listActive(prisma: PrismaClient) {
  return prisma.apiKey.findMany({
    where: { revokedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, keyPrefix: true, scopes: true, createdAt: true },
  });
}

export async function findActiveByPrefixAndVerify(
  prisma: PrismaClient,
  rawKey: string,
): Promise<{ id: string; scopes: unknown; name: string } | null> {
  const prefix = rawKey.slice(0, 12);
  const candidates = await prisma.apiKey.findMany({
    where: { keyPrefix: prefix, revokedAt: null },
    select: { id: true, keyHash: true, scopes: true, name: true },
  });
  const buf = Buffer.from(hashApiKey(rawKey), 'hex');
  for (const c of candidates) {
    const h = Buffer.from(c.keyHash, 'hex');
    if (h.length === buf.length && timingSafeEqual(h, buf)) {
      return { id: c.id, scopes: c.scopes, name: c.name };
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

export async function updateLastUsed(prisma: PrismaClient, id: string): Promise<void> {
  await prisma.apiKey.update({ where: { id }, data: { lastUsedAt: new Date() } });
}

export async function findActiveByPrefixAndVerifyWithMeta(
  prisma: PrismaClient,
  rawKey: string,
): Promise<{ id: string; scopes: unknown; name: string; rateLimitMax: number | null } | null> {
  const prefix = rawKey.slice(0, 12);
  const candidates = await prisma.apiKey.findMany({
    where: { keyPrefix: prefix, revokedAt: null },
    select: { id: true, keyHash: true, scopes: true, name: true, rateLimitMax: true },
  });
  const buf = Buffer.from(hashApiKey(rawKey), 'hex');
  for (const c of candidates) {
    const h = Buffer.from(c.keyHash, 'hex');
    if (h.length === buf.length && timingSafeEqual(h, buf)) {
      return { id: c.id, scopes: c.scopes, name: c.name, rateLimitMax: c.rateLimitMax };
    }
  }
  return null;
}
