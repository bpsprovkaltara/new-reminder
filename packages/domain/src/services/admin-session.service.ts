import { randomBytes, randomUUID } from 'node:crypto';
import { bunPasswordHasher } from '../adapters/auth/bun-password-hasher';
import { env } from '../config/env';
import * as db from '../db/database';
import { hashToken, signAccess } from '../web/auth';

/** Raw tokens for the browser; only the hash of `refresh` is stored. */
export type SessionTokens = { access: string; refresh: string; csrf: string };

type RefreshFailure = 'invalid_refresh' | 'refresh_reuse' | 'expired_refresh' | 'invalid_admin';

function newRefreshToken(adminUserId: string, familyId: string) {
  const refresh = randomBytes(32).toString('hex');
  return {
    refresh,
    row: {
      id: randomUUID(),
      adminUserId,
      tokenHash: hashToken(refresh),
      familyId,
      expiresAt: new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000),
      userAgentHash: null,
      ipHash: null,
    },
  };
}

const tokensFor = (admin: { id: string; email: string }, refresh: string): SessionTokens => ({
  access: signAccess(admin.id, admin.email),
  refresh,
  csrf: randomBytes(16).toString('hex'),
});

// An unknown email is checked against this hash, so response time does not tell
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
  if (!admin || !ok) return null;

  const { refresh, row } = newRefreshToken(admin.id, randomUUID());
  await db.createAdminRefreshToken(row);
  await db.writeAdminAudit({
    actorAdminId: admin.id,
    action: 'login',
    targetType: 'admin',
    targetId: admin.id,
    metadata: {},
  });
  return { email: admin.email, tokens: tokensFor(admin, refresh) };
}

/** Swaps a refresh token for a new one. A token used twice revokes every token descended from its login. */
export async function refreshAdminSession(raw: string): Promise<SessionTokens | RefreshFailure> {
  const current = await db.findAdminRefreshAnyByHash(hashToken(raw));
  if (!current) return 'invalid_refresh';
  if (current.revokedAt) {
    await db.revokeAdminRefreshFamily(current.familyId);
    return 'refresh_reuse';
  }
  if (current.expiresAt < new Date()) return 'expired_refresh';
  const admin = await db.findAdminUserById(current.adminUserId);
  if (!admin) return 'invalid_admin';

  const { refresh, row } = newRefreshToken(admin.id, current.familyId);
  // Conditional update in one transaction: of two parallel refreshes only one rotates the token.
  if (!(await db.rotateAdminRefreshToken({ oldTokenId: current.id, newToken: row }))) {
    await db.revokeAdminRefreshFamily(current.familyId);
    return 'refresh_reuse';
  }
  return tokensFor(admin, refresh);
}

export async function logoutAdmin(raw: string): Promise<void> {
  const current = await db.findAdminRefreshAnyByHash(hashToken(raw));
  if (current && !current.revokedAt) await db.revokeAdminRefreshById(current.id);
}
