import * as adminAuditRepo from '../../repositories/admin-audit.repository';
import * as adminRefreshRepo from '../../repositories/admin-refresh-token.repository';
import * as adminUserRepo from '../../repositories/admin-user.repository';
import * as apiKeyRepo from '../../repositories/api-key.repository';
import { p } from './prisma';

export async function findAdminUserByEmail(email: string) {
  return adminUserRepo.findByEmail(p(), email);
}

export async function findAdminByMenaraId(menaraPegawaiId: string) {
  return adminUserRepo.findEligibleAdmin(p(), { menaraPegawaiId });
}

export async function findAdminUserById(id: string, familyId?: string, sso = false) {
  return adminUserRepo.findEligibleAdmin(p(), { id }, familyId, sso);
}

const cutoverId = 'accounts-sso-cutover';

export async function hasSsoCutover() {
  return !!await p().adminAuditLog.findUnique({ where: { id: cutoverId }, select: { id: true } });
}

/** A unique audit entry serializes the first enabled boot across web replicas. */
export async function cutOverAdminSessions() {
  await p().$transaction(async (tx) => {
    const marker = await tx.adminAuditLog.createMany({
      data: [{ id: cutoverId, action: 'sso_cutover', targetType: 'admin_sessions' }],
      skipDuplicates: true,
    });
    if (marker.count) {
      await tx.adminRefreshToken.updateMany({ where: { revokedAt: null }, data: { revokedAt: new Date() } });
    }
  });
}

export async function bootstrapMenaraAdmin(email: string, menaraPegawaiId: string) {
  return p().adminUser.upsert({
    where: { email, AND: { menaraPegawaiId: null } },
    create: { email, menaraPegawaiId },
    update: { menaraPegawaiId },
    select: { id: true },
  });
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

export async function listApiKeysActive() {
  return apiKeyRepo.listActive(p());
}

export async function createApiKeyRecord(
  params: Parameters<typeof apiKeyRepo.createApiKey>[1],
) {
  return apiKeyRepo.createApiKey(p(), params);
}

export async function findActiveApiKeyById(id: string) {
  return apiKeyRepo.findActiveById(p(), id);
}

export async function findApiKeyForWebhook(id: string) {
  return apiKeyRepo.findByIdForWebhook(p(), id);
}

export async function updateApiKeyProfile(
  id: string,
  data: Parameters<typeof apiKeyRepo.updateProfile>[2],
) {
  return apiKeyRepo.updateProfile(p(), id, data);
}

export async function rotateApiKeyWebhookSecret(
  id: string,
  webhookSecretEnc: string,
  updatedAt: Date,
) {
  return apiKeyRepo.rotateWebhookSecret(p(), id, webhookSecretEnc, updatedAt);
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
