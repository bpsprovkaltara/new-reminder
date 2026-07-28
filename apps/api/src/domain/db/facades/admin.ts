import * as adminAuditRepo from '../../repositories/admin-audit.repository';
import * as adminRefreshRepo from '../../repositories/admin-refresh-token.repository';
import * as adminUserRepo from '../../repositories/admin-user.repository';
import * as apiKeyRepo from '../../repositories/api-key.repository';
import { p } from './prisma';

export async function findAdminUserByEmail(email: string) {
  return adminUserRepo.findByEmail(p(), email);
}

export async function findAdminUserById(id: string) {
  return adminUserRepo.findById(p(), id);
}

export async function createAdminUser(email: string, passwordHash: string) {
  return adminUserRepo.createAdmin(p(), { email, passwordHash });
}

export async function countAdminUsers() {
  return adminUserRepo.countAdmins(p());
}

export async function createAdminRefreshToken(
  params: Parameters<typeof adminRefreshRepo.createToken>[1],
) {
  return adminRefreshRepo.createToken(p(), params);
}

export async function findAdminRefreshByHash(tokenHash: string) {
  return adminRefreshRepo.findValidByHash(p(), tokenHash);
}

export async function findAdminRefreshAnyByHash(tokenHash: string) {
  return p().adminRefreshToken.findFirst({ where: { tokenHash } });
}

export async function revokeAdminRefreshFamily(familyId: string) {
  return adminRefreshRepo.revokeFamily(p(), familyId);
}

export async function rotateAdminRefreshToken(
  params: Parameters<typeof adminRefreshRepo.rotateToken>[1],
) {
  return adminRefreshRepo.rotateToken(p(), params);
}

export async function revokeAdminRefreshById(id: string) {
  return adminRefreshRepo.revokeById(p(), id);
}

export async function listApiKeysActive() {
  return apiKeyRepo.listActive(p());
}

export async function createApiKeyRecord(params: {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: import('@prisma/client').Prisma.InputJsonValue;
  createdByAdminId?: string | null;
}) {
  return apiKeyRepo.createApiKey(p(), params);
}

export async function verifyApiKeyRaw(rawKey: string) {
  return apiKeyRepo.findActiveByPrefixAndVerify(p(), rawKey);
}

export async function revokeApiKeyById(id: string) {
  return apiKeyRepo.revoke(p(), id);
}

export async function writeAdminAudit(
  params: Parameters<typeof adminAuditRepo.writeAudit>[1],
) {
  return adminAuditRepo.writeAudit(p(), params);
}

export async function listAdminAuditRecent(take?: number) {
  return adminAuditRepo.listRecent(p(), take);
}
