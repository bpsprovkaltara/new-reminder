import { randomBytes, randomUUID } from 'node:crypto';
import { bunPasswordHasher } from '../adapters/auth/bun-password-hasher';
import { env } from '../config/env';
import * as db from '../db/database';
import { hashToken, signAccess } from '../web/auth';

/** Raw tokens for the browser; only the hash of `refresh` is stored. */
export type SessionTokens = { familyId: string; access: string; refresh: string; csrf: string; sessionExpiresAt: Date | null };

type RefreshFailure = 'invalid_refresh' | 'refresh_reuse' | 'expired_refresh' | 'invalid_admin';

function newRefreshToken(adminUserId: string, familyId: string, sessionExpiresAt: Date | null) {
  const refresh = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000);
  return {
    refresh,
    row: {
      id: randomUUID(),
      adminUserId,
      tokenHash: hashToken(refresh),
      familyId,
      sessionExpiresAt,
      expiresAt: sessionExpiresAt && sessionExpiresAt < expiresAt ? sessionExpiresAt : expiresAt,
      userAgentHash: null,
      ipHash: null,
    },
  };
}

const tokensFor = (
  admin: { id: string; email: string },
  refresh: string,
  { familyId, sessionExpiresAt }: ReturnType<typeof newRefreshToken>['row'],
): SessionTokens => ({
  familyId,
  sessionExpiresAt,
  access: signAccess(admin.id, admin.email, sessionExpiresAt, familyId),
  refresh,
  csrf: randomBytes(16).toString('hex'),
});

// An unknown email or passwordless account is checked against this hash, so response time does not tell
// which emails are registered.
let dummyPasswordHash: Promise<string> | undefined;

/** Null when the email or the password is wrong; the caller must not learn which. */
export async function loginAdmin(
  email: string,
  password: string,
): Promise<{ email: string; tokens: SessionTokens } | null> {
  // Awaited for every login: the first one pays for the hash whether or not its email exists.
  const dummyHash = await (dummyPasswordHash ??= bunPasswordHasher.hash(randomBytes(32).toString('hex')));
  const admin = await db.findAdminUserByEmail(email);
  const ok = await bunPasswordHasher.verify(password, admin?.passwordHash ?? dummyHash);
  if (!admin?.passwordHash || !ok) return null;
  if (admin.menaraPegawaiId !== null && env.ACCOUNTS_ALLOW_PASSWORD_LOGIN !== 'true') return null;

  return startSession(admin, env.ACCOUNTS_SSO_ENABLED ? 'emergency_local_login' : 'login');
}

/** Called only with the verified Accounts menara_id claim. */
export async function loginAdminByMenaraId(menaraPegawaiId: string) {
  if (!menaraPegawaiId?.trim()) return null;
  const admin = await db.findAdminByMenaraId(menaraPegawaiId);
  return admin ? startSession(admin, 'sso_login') : null;
}

async function startSession(
  admin: { id: string; email: string },
  action: 'login' | 'emergency_local_login' | 'sso_login',
) {
  const sessionExpiresAt = action === 'sso_login' ? new Date(Date.now() + 43_200_000) : null;
  const { refresh, row } = newRefreshToken(admin.id, randomUUID(), sessionExpiresAt);
  await db.createAdminRefreshToken(row);
  await db.writeAdminAudit({
    actorAdminId: admin.id,
    action,
    targetType: 'admin',
    targetId: admin.id,
    metadata: {},
  });
  return { email: admin.email, tokens: tokensFor(admin, refresh, row) };
}

/** Swaps a refresh token for a new one. A token used twice revokes every token descended from its login. */
export async function refreshAdminSession(raw: string): Promise<SessionTokens | RefreshFailure> {
  const current = await db.findAdminRefreshAnyByHash(hashToken(raw));
  if (!current) return 'invalid_refresh';
  if (current.revokedAt) {
    await db.revokeAdminRefreshFamily(current.familyId);
    return 'refresh_reuse';
  }
  if (current.expiresAt <= new Date()) return 'expired_refresh';
  const admin = await db.findAdminUserById(current.adminUserId, undefined, !!current.sessionExpiresAt);
  if (!admin) {
    // Otherwise a copied token works again once the admin is reactivated.
    await db.revokeAdminRefreshFamily(current.familyId);
    return 'invalid_admin';
  }

  const { refresh, row } = newRefreshToken(admin.id, current.familyId, current.sessionExpiresAt);
  // Conditional update in one transaction: of two parallel refreshes only one rotates the token.
  if (!(await db.rotateAdminRefreshToken({ oldTokenId: current.id, newToken: row }))) {
    await db.revokeAdminRefreshFamily(current.familyId);
    return 'refresh_reuse';
  }
  return tokensFor(admin, refresh, row);
}

export async function logoutAdmin(raw: string) {
  const current = await db.findAdminRefreshAnyByHash(hashToken(raw));
  if (!current) return null;
  await db.revokeAdminRefreshFamily(current.familyId);
  return current;
}
