import path from 'node:path';
import fs from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { ReminderDeliveryStatus, NotificationStatus } from '@prisma/client';
import { env } from '../config/env';
import { metrics } from '../metrics';
import { getPrisma } from '../infra/prisma';
import { getRedisConnection } from '../infra/redis';
import * as db from '../db/database';
import type { ReminderDefinition, Role, UserRow } from '../db/types';
import { getCurrentDate } from '../config/time';
import { enqueueInitialReminderAdhoc } from '../queues/reminder-queue';
import { enqueueNotification } from '../queues/notification-queue';
import { hashApiKey } from '../repositories/api-key.repository';
import { hasReadScope, hasWriteScope, parseScopes } from './auth-helpers';
import { parseCsvRows, dedupeByPhone, normalizePhone } from '../services/user-import.service';
import { isValidCallbackUrl } from '../services/notification-webhook.service';

const COOKIE_ACCESS = 'web_access';
const COOKIE_REFRESH = 'web_refresh';
const COOKIE_CSRF = 'web_csrf';

export type WebAuth =
  | { kind: 'admin'; adminId: string; email: string }
  | { kind: 'apiKey'; keyId: string; scopes: string[] };

export type WebRequest = FastifyRequest & { webAuth?: WebAuth };

function hashToken(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function assertWebSecrets(): void {
  if (env.WEB_JWT_ACCESS_SECRET.trim().length < 32 || env.WEB_JWT_REFRESH_SECRET.trim().length < 32) {
    throw new Error('WEB_JWT_ACCESS_SECRET and WEB_JWT_REFRESH_SECRET must each be at least 32 characters');
  }
}

function dashboardDir(): string {
  const d = env.WEB_DASHBOARD_STATIC_DIR.trim();
  if (d) return path.resolve(d);
  return path.join(process.cwd(), 'dashboard', 'dist');
}

/** Avoid stale SPA shell after deploy; hashed `/assets/*` can stay long-cache. */
function setDashboardStaticHeaders(res: { setHeader: (name: string, value: string) => void }, filePath: string): void {
  const base = path.basename(filePath);
  const inAssets = filePath.includes(`${path.sep}assets${path.sep}`);
  if (base === 'index.html' || (base.endsWith('.html') && !inAssets)) {
    res.setHeader('Cache-Control', 'no-cache');
  } else if (inAssets) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}

function setAuthCookies(reply: FastifyReply, accessToken: string, refreshRaw: string, csrf: string): void {
  const secure = env.WEB_COOKIE_SECURE;
  const base = { path: '/', sameSite: 'lax' as const, secure };
  reply.setCookie(COOKIE_ACCESS, accessToken, { ...base, httpOnly: true, maxAge: env.WEB_ACCESS_TOKEN_TTL_SECONDS });
  reply.setCookie(COOKIE_REFRESH, refreshRaw, {
    ...base,
    httpOnly: true,
    maxAge: env.WEB_REFRESH_TOKEN_TTL_SECONDS,
  });
  reply.setCookie(COOKIE_CSRF, csrf, { ...base, httpOnly: false, maxAge: env.WEB_REFRESH_TOKEN_TTL_SECONDS });
}

function clearAuthCookies(reply: FastifyReply): void {
  const secure = env.WEB_COOKIE_SECURE;
  const base = { path: '/', sameSite: 'lax' as const, secure };
  reply.clearCookie(COOKIE_ACCESS, base);
  reply.clearCookie(COOKIE_REFRESH, base);
  reply.clearCookie(COOKIE_CSRF, base);
}

function signAccess(adminId: string, email: string): string {
  return jwt.sign({ sub: adminId, email, typ: 'access' }, env.WEB_JWT_ACCESS_SECRET, {
    algorithm: 'HS256',
    expiresIn: env.WEB_ACCESS_TOKEN_TTL_SECONDS,
  });
}

function verifyAccessToken(token: string): { sub: string; email: string } | null {
  try {
    const p = jwt.verify(token, env.WEB_JWT_ACCESS_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (p.typ !== 'access' || typeof p.sub !== 'string' || typeof p.email !== 'string') return null;
    return { sub: p.sub, email: p.email };
  } catch {
    return null;
  }
}

async function requireAuth(req: WebRequest, reply: FastifyReply): Promise<void> {
  const authHeader = req.headers.authorization;
  const headerKey =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : typeof req.headers['x-api-key'] === 'string'
        ? (req.headers['x-api-key'] as string)
        : undefined;
  if (headerKey && headerKey.length > 10) {
    const row = await db.verifyApiKeyRaw(headerKey);
    if (!row) {
      reply.code(401).send({ error: 'invalid_api_key' });
      return;
    }
    req.webAuth = { kind: 'apiKey', keyId: row.id, scopes: parseScopes(row.scopes) };
    return;
  }
  const access = req.cookies[COOKIE_ACCESS];
  if (!access) {
    reply.code(401).send({ error: 'unauthorized' });
    return;
  }
  const v = verifyAccessToken(access);
  if (!v) {
    reply.code(401).send({ error: 'invalid_token' });
    return;
  }
  req.webAuth = { kind: 'admin', adminId: v.sub, email: v.email };
}

function requireCsrfForAdmin(req: WebRequest, reply: FastifyReply): boolean {
  if (req.webAuth?.kind !== 'admin') return true;
  const c = req.cookies[COOKIE_CSRF];
  const h = req.headers['x-csrf-token'];
  if (!c || typeof h !== 'string' || c !== h) {
    reply.code(403).send({ error: 'csrf_required' });
    return false;
  }
  return true;
}

async function requireWrite(req: WebRequest, reply: FastifyReply): Promise<boolean> {
  await requireAuth(req, reply);
  if (reply.sent) return false;
  if (req.webAuth?.kind === 'apiKey' && !hasWriteScope(req.webAuth.scopes)) {
    reply.code(403).send({ error: 'forbidden' });
    return false;
  }
  if (req.webAuth?.kind === 'apiKey') return true;
  return requireCsrfForAdmin(req, reply);
}

async function requireRead(req: WebRequest, reply: FastifyReply): Promise<boolean> {
  await requireAuth(req, reply);
  if (reply.sent) return false;
  if (req.webAuth?.kind === 'apiKey' && !hasReadScope(req.webAuth.scopes)) {
    reply.code(403).send({ error: 'forbidden' });
    return false;
  }
  return true;
}

function mapReminderOut(d: ReminderDefinition) {
  return {
    id: d.id,
    title: d.title,
    time: d.time,
    days: d.days,
    messageTemplate: d.message_template,
    target: d.target,
    teamId: d.team_id ?? null,
    maxFollowups: d.max_followups,
    isActive: d.is_active,
  };
}

function normalizeTarget(t: unknown): 'all_active' | 'team' | 'custom' | null {
  if (t === 'all_active' || t === 'team' || t === 'custom') return t;
  return null;
}

function mapNotificationOut(row: {
  id: string;
  phone: string;
  message: string;
  status: NotificationStatus;
  lastError: string | null;
  sentAt: Date | null;
  idempotencyKey: string | null;
  callbackUrl: string | null;
  callbackStatus: string | null;
  callbackAttempts: number;
  callbackedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    phone: row.phone,
    message: row.message,
    status: row.status,
    lastError: row.lastError,
    sentAt: row.sentAt,
    idempotencyKey: row.idempotencyKey,
    callbackUrl: row.callbackUrl,
    callbackStatus: row.callbackStatus,
    callbackAttempts: row.callbackAttempts,
    callbackedAt: row.callbackedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function buildWebApp(): Promise<ReturnType<typeof Fastify>> {
  assertWebSecrets();

  const app = Fastify({
    logger: false,
    trustProxy: env.WEB_TRUST_PROXY,
    bodyLimit: 1_048_576,
  });

  await app.register(cookie, { hook: 'onRequest' });

  const redis = getRedisConnection();
  await app.register(rateLimit, { global: false, redis });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  app.addHook('onResponse', async (req, reply) => {
    const route = (req as { routerPath?: string }).routerPath ?? req.url.split('?')[0] ?? '';
    metrics.webHttpRequests.inc({
      method: req.method,
      route: route.slice(0, 80),
      status: String(reply.statusCode),
    });
  });

  app.get('/metrics', async (_req, reply) => {
    const body = await metrics.register.metrics();
    reply.type(metrics.register.contentType).send(body);
  });

  app.get('/livez', async (_req, reply) => {
    reply.send({ status: 'live', role: env.REMINDER_ROLE });
  });

  app.get('/readyz', async (_req, reply) => {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({ status: 'ready', role: env.REMINDER_ROLE, checks: { db: 'ok', redis: 'ok', whatsapp: 'skipped_web' } });
    } catch {
      reply.code(503).send({ status: 'not_ready', role: env.REMINDER_ROLE });
    }
  });

  app.get('/health', async (_req, reply) => {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({ status: 'healthy', role: env.REMINDER_ROLE });
    } catch {
      reply.code(503).send({ status: 'unhealthy', role: env.REMINDER_ROLE });
    }
  });

  app.post(
    '/api/v1/auth/login',
    { config: { rateLimit: { max: env.WEB_LOGIN_RATE_MAX, timeWindow: env.WEB_LOGIN_RATE_TIME_WINDOW_MS } } },
    async (req, reply) => {
      const body = req.body as { email?: string; password?: string };
      if (!body?.email || !body?.password) {
        reply.code(400).send({ error: 'email_password_required' });
        return;
      }
      const user = await db.findAdminUserByEmail(body.email);
      if (!user) {
        reply.code(401).send({ error: 'invalid_credentials' });
        return;
      }
      const ok = await argon2.verify(user.passwordHash, body.password);
      if (!ok) {
        reply.code(401).send({ error: 'invalid_credentials' });
        return;
      }
      const refreshRaw = randomBytes(32).toString('hex');
      const refreshHash = hashToken(refreshRaw);
      const familyId = randomUUID();
      const tokenId = randomUUID();
      const exp = new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000);
      await db.createAdminRefreshToken({
        id: tokenId,
        adminUserId: user.id,
        tokenHash: refreshHash,
        familyId,
        expiresAt: exp,
        userAgentHash: null,
        ipHash: null,
      });
      const csrf = randomBytes(16).toString('hex');
      const access = signAccess(user.id, user.email);
      setAuthCookies(reply, access, refreshRaw, csrf);
      await db.writeAdminAudit({
        actorAdminId: user.id,
        action: 'login',
        targetType: 'admin',
        targetId: user.id,
        metadata: {},
      });
      reply.send({ ok: true, email: user.email });
    },
  );

  app.post('/api/v1/auth/refresh', async (req, reply) => {
    const raw = req.cookies[COOKIE_REFRESH];
    if (!raw) {
      reply.code(401).send({ error: 'no_refresh' });
      return;
    }
    const h = hashToken(raw);
    const anyRow = await db.findAdminRefreshAnyByHash(h);
    if (!anyRow) {
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'invalid_refresh' });
      return;
    }
    if (anyRow.revokedAt) {
      await db.revokeAdminRefreshFamily(anyRow.familyId);
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'refresh_reuse' });
      return;
    }
    if (anyRow.expiresAt < new Date()) {
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'expired_refresh' });
      return;
    }
    const admin = await db.findAdminUserById(anyRow.adminUserId);
    if (!admin) {
      clearAuthCookies(reply);
      reply.code(401).send({ error: 'invalid_admin' });
      return;
    }
    await db.markAdminRefreshRotated(anyRow.id);
    const refreshRaw = randomBytes(32).toString('hex');
    const refreshHash = hashToken(refreshRaw);
    const tokenId = randomUUID();
    const exp = new Date(Date.now() + env.WEB_REFRESH_TOKEN_TTL_SECONDS * 1000);
    await db.createAdminRefreshToken({
      id: tokenId,
      adminUserId: admin.id,
      tokenHash: refreshHash,
      familyId: anyRow.familyId,
      expiresAt: exp,
      userAgentHash: null,
      ipHash: null,
    });
    const csrf = randomBytes(16).toString('hex');
    const access = signAccess(admin.id, admin.email);
    setAuthCookies(reply, access, refreshRaw, csrf);
    reply.send({ ok: true });
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const raw = req.cookies[COOKIE_REFRESH];
    if (raw) {
      const row = await db.findAdminRefreshAnyByHash(hashToken(raw));
      if (row && !row.revokedAt) await db.revokeAdminRefreshById(row.id);
    }
    clearAuthCookies(reply);
    reply.send({ ok: true });
  });

  app.get('/api/v1/auth/me', async (req, reply) => {
    const r = req as WebRequest;
    await requireAuth(r, reply);
    if (reply.sent) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.send({ kind: 'apiKey', keyId: r.webAuth.keyId });
      return;
    }
    const admin = await db.findAdminUserById(r.webAuth!.adminId);
    reply.send({ kind: 'admin', id: admin?.id, email: admin?.email });
  });

  app.get('/api/v1/reminders', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const defs = await db.listReminderDefinitions(true);
    const out = [];
    for (const d of defs) {
      const pc = d.target === 'custom' ? await db.countReminderParticipants(d.id) : null;
      out.push({
        ...mapReminderOut(d),
        participantCount: d.target === 'custom' ? pc : undefined,
      });
    }
    reply.send({ reminders: out });
  });

  app.get('/api/v1/reminders/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const d = await db.getReminderDefinitionById(id);
    if (!d) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const participants = d.target === 'custom' ? await db.listReminderParticipantPhones(id) : [];
    const team = d.target === 'team' && d.team_id ? await db.getTeam(d.team_id) : null;
    reply.send({ reminder: mapReminderOut(d), participants, team });
  });

  app.get('/api/v1/teams', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    reply.send({ teams: await db.listTeams() });
  });

  app.get('/api/v1/teams/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const team = await db.getTeam(id);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const members = await db.listTeamMembers(id);
    reply.send({ team, members });
  });

  app.post('/api/v1/teams', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { id?: string; name?: string };
    const id = body?.id?.trim();
    const name = body?.name?.trim();
    if (!id || !name) {
      reply.code(400).send({ error: 'missing_fields' });
      return;
    }
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
      reply.code(400).send({ error: 'invalid_id' });
      return;
    }
    const team = await db.upsertTeam({ id, name });
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_upsert',
      targetType: 'team',
      targetId: id,
      metadata: { name },
    });
    reply.send({ ok: true, team });
  });

  app.patch('/api/v1/teams/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { name?: string };
    const name = body?.name?.trim();
    if (!name) {
      reply.code(400).send({ error: 'name_required' });
      return;
    }
    const team = await db.updateTeamName(id, name);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_patch',
      targetType: 'team',
      targetId: id,
      metadata: { name },
    });
    reply.send({ ok: true, team });
  });

  app.delete('/api/v1/teams/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const ok = await db.deleteTeam(id);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_delete',
      targetType: 'team',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.get('/api/v1/teams/:id/members', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    reply.send({ members: await db.listTeamMembers(id) });
  });

  app.post('/api/v1/teams/:id/members', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phones?: string[] };
    if (!Array.isArray(body?.phones) || body.phones.length === 0) {
      reply.code(400).send({ error: 'phones_required' });
      return;
    }
    const team = await db.getTeam(id);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    for (const phone of body.phones) {
      const u = await db.getUser(phone);
      if (!u) {
        reply.code(400).send({ error: 'unknown_user', phone });
        return;
      }
    }
    const result = await db.addTeamMembers(id, body.phones);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_members_add',
      targetType: 'team',
      targetId: id,
      metadata: { count: body.phones.length, added: result.added },
    });
    reply.send({ ok: true, ...result });
  });

  app.put('/api/v1/teams/:id/members', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phones?: string[] };
    if (!Array.isArray(body?.phones)) {
      reply.code(400).send({ error: 'phones_required' });
      return;
    }
    const team = await db.getTeam(id);
    if (!team) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    for (const phone of body.phones) {
      const u = await db.getUser(phone);
      if (!u) {
        reply.code(400).send({ error: 'unknown_user', phone });
        return;
      }
    }
    const result = await db.replaceTeamMembers(id, body.phones);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_members_replace',
      targetType: 'team',
      targetId: id,
      metadata: { count: result.count },
    });
    reply.send({ ok: true, ...result });
  });

  app.delete('/api/v1/teams/:id/members/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id, phone } = req.params as { id: string; phone: string };
    const decodedPhone = decodeURIComponent(phone);
    const ok = await db.removeTeamMember(id, decodedPhone);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'team_members_remove',
      targetType: 'team',
      targetId: id,
      metadata: { phone: decodedPhone },
    });
    reply.send({ ok: true });
  });

  app.post('/api/v1/reminders', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as Partial<ReminderDefinition> & { id?: string; team_id?: string | null; teamId?: string | null };
    if (!body?.id || !body.title || !body.time || !body.days || !body.message_template) {
      reply.code(400).send({ error: 'missing_fields' });
      return;
    }
    const target = normalizeTarget(body.target) ?? 'all_active';
    const teamId = (body.team_id ?? body.teamId ?? null) || null;
    if (target === 'team') {
      if (!teamId) {
        reply.code(400).send({ error: 'team_id_required' });
        return;
      }
      const team = await db.getTeam(teamId);
      if (!team) {
        reply.code(400).send({ error: 'unknown_team' });
        return;
      }
    }
    const rem: ReminderDefinition = {
      id: body.id,
      title: body.title,
      time: body.time,
      days: typeof body.days === 'string' ? body.days : JSON.stringify(body.days),
      message_template: body.message_template,
      target,
      team_id: target === 'team' ? teamId : null,
      max_followups: body.max_followups ?? 1,
      is_active: body.is_active !== false,
    };
    await db.upsertReminderDefinition(rem);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_upsert',
      targetType: 'reminder',
      targetId: rem.id,
      metadata: {},
    });
    reply.send({ ok: true, id: rem.id });
  });

  app.patch('/api/v1/reminders/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const existing = await db.getReminderDefinitionById(id);
    if (!existing) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const body = req.body as Partial<ReminderDefinition> & { team_id?: string | null; teamId?: string | null };
    const nextTarget = normalizeTarget(body.target) ?? existing.target;
    const nextTeamIdRaw = body.team_id !== undefined ? body.team_id : body.teamId !== undefined ? body.teamId : existing.team_id ?? null;
    const nextTeamId = nextTarget === 'team' ? (nextTeamIdRaw ?? null) : null;
    if (nextTarget === 'team') {
      if (!nextTeamId) {
        reply.code(400).send({ error: 'team_id_required' });
        return;
      }
      const team = await db.getTeam(nextTeamId);
      if (!team) {
        reply.code(400).send({ error: 'unknown_team' });
        return;
      }
    }
    const merged: ReminderDefinition = {
      ...existing,
      title: body.title ?? existing.title,
      time: body.time ?? existing.time,
      days: body.days != null ? (typeof body.days === 'string' ? body.days : JSON.stringify(body.days)) : existing.days,
      message_template: body.message_template ?? existing.message_template,
      target: nextTarget,
      team_id: nextTeamId,
      max_followups: body.max_followups ?? existing.max_followups,
      is_active: body.is_active ?? existing.is_active,
    };
    await db.upsertReminderDefinition(merged);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_patch',
      targetType: 'reminder',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.patch('/api/v1/reminders/:id/active', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { isActive?: boolean };
    if (typeof body?.isActive !== 'boolean') {
      reply.code(400).send({ error: 'isActive_required' });
      return;
    }
    const ok = await db.setReminderDefinitionActive(id, body.isActive);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_active',
      targetType: 'reminder',
      targetId: id,
      metadata: { isActive: body.isActive },
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/reminders/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const ok = await db.deleteReminderDefinition(id);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'reminder_delete',
      targetType: 'reminder',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.get('/api/v1/reminders/:id/participants', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const reminder = await db.getReminderDefinitionById(id);
    if (!reminder) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    reply.send({ phones: await db.listReminderParticipantPhones(id) });
  });

  app.post('/api/v1/reminders/:id/participants', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phones?: string[] };
    if (!body?.phones?.length) {
      reply.code(400).send({ error: 'phones_required' });
      return;
    }
    const reminder = await db.getReminderDefinitionById(id);
    if (!reminder) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const adminId = r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null;
    for (const phone of body.phones) {
      const u = await db.getUser(phone);
      if (!u) {
        reply.code(400).send({ error: 'unknown_user', phone });
        return;
      }
      await db.addReminderParticipant(id, phone, adminId);
    }
    await db.writeAdminAudit({
      actorAdminId: adminId,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'participants_add',
      targetType: 'reminder',
      targetId: id,
      metadata: { count: body.phones.length },
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/reminders/:id/participants/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id, phone } = req.params as { id: string; phone: string };
    const decodedPhone = decodeURIComponent(phone);
    const reminder = await db.getReminderDefinitionById(id);
    if (!reminder) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const ok = await db.removeReminderParticipant(id, decodedPhone);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'participants_remove',
      targetType: 'reminder',
      targetId: id,
      metadata: { phone: decodedPhone },
    });
    reply.send({ ok: true });
  });

  app.post('/api/v1/reminders/:id/test', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { id } = req.params as { id: string };
    const body = req.body as { phone?: string };
    const targetPhone = body?.phone?.trim();
    if (!targetPhone) {
      reply.code(400).send({ error: 'phone_required' });
      return;
    }
    const def = await db.getReminderDefinitionById(id);
    if (!def) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    const u = await db.getUser(targetPhone);
    if (!u) {
      reply.code(400).send({ error: 'unknown_user' });
      return;
    }
    const date = getCurrentDate();
    const row = await db.createReminderDeliveryQueued({
      phone: targetPhone,
      date,
      reminderId: id,
      kind: 'INITIAL',
      followupSeq: null,
      slotTime: 'test',
    });
    await enqueueInitialReminderAdhoc({
      phone: targetPhone,
      reminderId: id,
      name: u.name,
      maxFollowups: def.max_followups ?? u.max_followups ?? 1,
      date,
      deliveryId: row.id,
    });
    reply.send({ ok: true, deliveryId: row.id });
  });

  app.get('/api/v1/users', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const q = req.query as { q?: string; take?: string; skip?: string };
    const take = Math.min(200, Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50));
    const skip = Math.max(0, Number.parseInt(q.skip ?? '0', 10) || 0);
    reply.send({ users: await db.listUsersSearchWeb(q.q, take, skip) });
  });

  app.post('/api/v1/users', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { phone?: string; name?: string; role?: Role };
    if (!body?.phone || !body?.name) {
      reply.code(400).send({ error: 'phone_name_required' });
      return;
    }
    await db.upsertUser(body.phone, body.name, body.role ?? 'user');
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_upsert',
      targetType: 'user',
      targetId: body.phone,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.patch('/api/v1/users/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const { phone } = req.params as { phone: string };
    const body = req.body as Partial<UserRow> & { name?: string; role?: Role };
    const existing = await db.getUser(phone);
    if (!existing) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    if (body.name !== undefined || body.role !== undefined) {
      await db.upsertUser(phone, body.name ?? existing.name, body.role ?? existing.role);
    }
    if (body.reminder_pagi !== undefined) await db.updateUserSetting(phone, 'reminder_pagi', body.reminder_pagi);
    if (body.reminder_sore !== undefined) await db.updateUserSetting(phone, 'reminder_sore', body.reminder_sore);
    if (body.hari_kerja !== undefined) await db.updateUserSetting(phone, 'hari_kerja', body.hari_kerja);
    if (body.max_followups !== undefined) await db.updateUserSetting(phone, 'max_followups', body.max_followups);
    if (body.is_active !== undefined) await db.updateUserSetting(phone, 'is_active', body.is_active);
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_patch',
      targetType: 'user',
      targetId: phone,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.delete('/api/v1/users/:phone', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const phone = decodeURIComponent((req.params as { phone: string }).phone);
    const deleted = await db.removeUser(phone);
    if (!deleted) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_delete',
      targetType: 'user',
      targetId: phone,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.post('/api/v1/users/bulk', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { csv?: string };
    const csv = typeof body?.csv === 'string' ? body.csv : '';
    if (!csv.trim()) {
      reply.code(400).send({ error: 'csv_required' });
      return;
    }
    if (csv.length > 65536) {
      reply.code(413).send({ error: 'csv_too_large' });
      return;
    }
    const { rows, skipped } = parseCsvRows(csv, 'phone,name');
    const deduped = dedupeByPhone(rows);
    const result = await db.bulkUpsertUsers(deduped.map((row) => ({ phone: row.phone, name: row.name })));
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
      action: 'user_bulk_upsert',
      targetType: 'user',
      targetId: null,
      metadata: {
        total: rows.length,
        unique: deduped.length,
        inserted: result.inserted,
        updated: result.updated,
        skipped: skipped.length,
        failed: result.errors.length,
      },
    });
    reply.send({
      ok: true,
      summary: {
        total: rows.length,
        unique: deduped.length,
        inserted: result.inserted,
        updated: result.updated,
        skipped: skipped.length,
        failed: result.errors.length,
        skippedRows: skipped,
        errors: result.errors,
      },
    });
  });

  app.get('/api/v1/deliveries', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const q = req.query as {
      date?: string;
      dateFrom?: string;
      dateTo?: string;
      reminderId?: string;
      phone?: string;
      status?: string;
      take?: string;
      cursor?: string;
    };
    const take = Math.min(200, Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50));
    const st = q.status as ReminderDeliveryStatus | undefined;
    const { items, nextCursor } = await db.listDeliveriesPaged(
      {
        date: q.date,
        dateFrom: q.dateFrom,
        dateTo: q.dateTo,
        reminderId: q.reminderId,
        phone: q.phone,
        status: st,
      },
      take,
      q.cursor,
    );
    reply.send({ items, nextCursor });
  });

  app.post('/api/v1/notifications', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    const body = req.body as { phone?: string; message?: string; callbackUrl?: string; idempotencyKey?: string };
    const rawPhone = body?.phone?.trim();
    const message = body?.message?.trim();
    if (!rawPhone || !message) {
      reply.code(400).send({ error: 'phone_message_required' });
      return;
    }
    if (message.length > env.NOTIFY_MESSAGE_MAX_LENGTH) {
      reply.code(400).send({ error: 'message_too_long', maxLength: env.NOTIFY_MESSAGE_MAX_LENGTH });
      return;
    }
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      reply.code(400).send({ error: 'invalid_phone' });
      return;
    }
    const user = await db.getUser(phone);
    if (!user) {
      reply.code(400).send({ error: 'unknown_user' });
      return;
    }
    const createdByApiKeyId = r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null;
    const idempotencyKey = body?.idempotencyKey?.trim() || null;
    if (idempotencyKey) {
      // Scope dedup to the caller so one actor's key can't surface another's row.
      const existing = await db.getNotificationByIdempotencyKey(idempotencyKey, createdByApiKeyId);
      if (existing) {
        reply.send({ ok: true, notification: mapNotificationOut(existing), deduplicated: true });
        return;
      }
    }
    const callbackUrlRaw = body?.callbackUrl?.trim() || env.NOTIFY_DEFAULT_CALLBACK_URL.trim() || null;
    if (callbackUrlRaw && !isValidCallbackUrl(callbackUrlRaw)) {
      reply.code(400).send({ error: 'invalid_callback_url' });
      return;
    }
    const row = await db.createNotificationQueued({
      phone,
      message,
      idempotencyKey,
      callbackUrl: callbackUrlRaw,
      createdByApiKeyId,
    });
    try {
      await enqueueNotification({
        notificationId: row.id,
        phone,
        message,
        callbackUrl: callbackUrlRaw,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await db.markNotificationFailedEnqueue(row.id, msg);
      reply.code(503).send({ error: 'enqueue_failed', id: row.id });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
      actorApiKeyId: createdByApiKeyId,
      action: 'notification_create',
      targetType: 'notification',
      targetId: row.id,
      metadata: { phone },
    });
    const notification = await db.getNotification(row.id);
    reply.send({ ok: true, notification: notification ? mapNotificationOut(notification) : { id: row.id, status: 'QUEUED' } });
  });

  app.get('/api/v1/notifications/:id', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const { id } = req.params as { id: string };
    const notification = await db.getNotification(id);
    if (!notification) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    // API-key callers may only read their own notifications; admins see all.
    if (r.webAuth?.kind === 'apiKey' && notification.createdByApiKeyId !== r.webAuth.keyId) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    reply.send({ notification: mapNotificationOut(notification) });
  });

  app.get('/api/v1/notifications', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const q = req.query as { phone?: string; status?: string; take?: string; cursor?: string };
    const take = Math.min(200, Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50));
    const st = q.status as NotificationStatus | undefined;
    // API-key callers are confined to their own notifications; admins list all.
    const scopedApiKeyId = r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : undefined;
    const { items, nextCursor } = await db.listNotificationsPaged(
      { phone: q.phone, status: st, createdByApiKeyId: scopedApiKeyId },
      take,
      q.cursor,
    );
    reply.send({ items: items.map(mapNotificationOut), nextCursor });
  });

  app.get('/api/v1/schedule/today', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const date = getCurrentDate();
    const defs = await db.listReminderDefinitions(false);
    reply.send({ date, reminders: defs.map((d) => mapReminderOut(d)) });
  });

  app.get('/api/v1/audit-logs', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    reply.send({ logs: await db.listAdminAuditRecent(100) });
  });

  app.get('/api/v1/api-keys', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    reply.send({ keys: await db.listApiKeysActive() });
  });

  app.post('/api/v1/api-keys', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const adminId = r.webAuth.adminId;
    const body = req.body as { name?: string; scopes?: string[] };
    if (!body?.name) {
      reply.code(400).send({ error: 'name_required' });
      return;
    }
    const raw = `nrk_${randomBytes(24).toString('base64url')}`;
    const prefix = raw.slice(0, 12);
    const id = randomUUID();
    const scopes = body.scopes?.length ? body.scopes : ['read', 'write'];
    await db.createApiKeyRecord({
      id,
      name: body.name,
      keyPrefix: prefix,
      keyHash: hashApiKey(raw),
      scopes,
      createdByAdminId: adminId,
    });
    await db.writeAdminAudit({
      actorAdminId: adminId,
      action: 'api_key_create',
      targetType: 'api_key',
      targetId: id,
      metadata: {},
    });
    reply.send({ id, name: body.name, key: raw, keyPrefix: prefix, scopes });
  });

  app.post('/api/v1/api-keys/:id/revoke', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireWrite(r, reply))) return;
    if (r.webAuth?.kind === 'apiKey') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    const adminActor = r.webAuth.adminId;
    const { id } = req.params as { id: string };
    const ok = await db.revokeApiKeyById(id);
    if (!ok) {
      reply.code(404).send({ error: 'not_found' });
      return;
    }
    await db.writeAdminAudit({
      actorAdminId: adminActor,
      action: 'api_key_revoke',
      targetType: 'api_key',
      targetId: id,
      metadata: {},
    });
    reply.send({ ok: true });
  });

  app.get('/api/v1/overview', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    const date = getCurrentDate();
    const [stats, allDefs, counts, failures] = await Promise.all([
      db.getUserStatsForDate(date),
      db.listReminderDefinitions(true),
      db.countDeliveriesByDateStatus(date),
      db.listRecentDeliveryFailures(20),
    ]);
    const activeList = allDefs.filter((d) => d.is_active);
    const deliveryCounts: Record<string, number> = {};
    for (const row of counts) {
      deliveryCounts[row.status] = row.count;
    }
    reply.send({
      date,
      stats,
      activeReminders: activeList.map((d) => ({
        id: d.id,
        title: d.title,
        time: d.time,
        target: d.target,
      })),
      inactiveReminderCount: allDefs.filter((d) => !d.is_active).length,
      totalReminders: allDefs.length,
      deliveryCounts,
      recentFailures: failures.map((f) => ({
        id: f.id,
        phone: f.phone,
        date: f.date,
        reminderId: f.reminderId,
        status: f.status,
        lastError: f.lastError,
        skipReason: f.skipReason,
        updatedAt: f.updatedAt,
      })),
    });
  });

  app.get('/api/v1/wa/qr', async (req, reply) => {
    const r = req as WebRequest;
    // Admin-only: scanning this QR links a device to the WhatsApp account.
    // Read-scoped API keys must NOT be able to fetch it (account-takeover vector).
    await requireAuth(r, reply);
    if (reply.sent) return;
    if (r.webAuth?.kind !== 'admin') {
      reply.code(403).send({ error: 'forbidden' });
      return;
    }
    try {
      const res = await fetch(`${env.WORKER_HEALTH_URL}/wa/qr`, {
        signal: AbortSignal.timeout(3000),
      });
      const body = (await res.json()) as {
        connected?: boolean;
        qr?: string | null;
        dataUrl?: string | null;
        generatedAt?: string | null;
        pairing?: {
          enabled?: boolean;
          phone?: string | null;
          code?: string | null;
          generatedAt?: string | null;
        };
      };
      reply.send({
        connected: body.connected ?? false,
        qr: body.qr ?? null,
        dataUrl: body.dataUrl ?? null,
        generatedAt: body.generatedAt ?? null,
        pairing: {
          enabled: body.pairing?.enabled ?? false,
          phone: body.pairing?.phone ?? null,
          code: body.pairing?.code ?? null,
          generatedAt: body.pairing?.generatedAt ?? null,
        },
      });
    } catch {
      reply.send({
        connected: false,
        qr: null,
        dataUrl: null,
        generatedAt: null,
        pairing: { enabled: false, phone: null, code: null, generatedAt: null },
      });
    }
  });

  app.get('/api/v1/status', async (req, reply) => {
    const r = req as WebRequest;
    if (!(await requireRead(r, reply))) return;
    try {
      const res = await fetch(`${env.WORKER_HEALTH_URL}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      const body = (await res.json()) as {
        whatsapp?: string;
        reconnectAttempts?: number;
        adminPhone?: string | null;
        pairing?: {
          enabled?: boolean;
          phone?: string | null;
          code?: string | null;
          generatedAt?: string | null;
        };
      };
      reply.send({
        whatsapp: body.whatsapp ?? 'unknown',
        reconnectAttempts: body.reconnectAttempts ?? 0,
        adminPhone: body.adminPhone ?? null,
        pairing: {
          enabled: body.pairing?.enabled ?? false,
          phone: body.pairing?.phone ?? null,
          code: body.pairing?.code ?? null,
          generatedAt: body.pairing?.generatedAt ?? null,
        },
      });
    } catch {
      reply.send({
        whatsapp: 'unreachable',
        reconnectAttempts: 0,
        adminPhone: null,
        pairing: { enabled: false, phone: null, code: null, generatedAt: null },
      });
    }
  });

  const dist = dashboardDir();
  if (fs.existsSync(dist)) {
    await app.register(staticFiles, {
      root: dist,
      prefix: '/',
      decorateReply: false,
      setHeaders: setDashboardStaticHeaders,
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) {
        reply.code(404).send({ error: 'not_found' });
        return;
      }
      const index = path.join(dist, 'index.html');
      if (fs.existsSync(index)) {
        reply.header('Cache-Control', 'no-cache').type('text/html').send(fs.readFileSync(index, 'utf8'));
      } else reply.code(404).send('Dashboard build missing');
    });
  } else {
    app.get('/', async (_req, reply) => {
      reply
        .type('text/html')
        .send(
          '<html><body><h1>new-reminder web</h1><p>Run <code>npm run build:dashboard</code> or set WEB_DASHBOARD_STATIC_DIR.</p></body></html>',
        );
    });
  }

  return app;
}
