import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { NotificationStatus } from '@prisma/client';
import * as db from '../db/database';
import { enqueueNotification } from '../queues/notification-queue';
import { enqueueWebhook } from '../queues/webhook-queue';
import { hasNotifySendScope, hasNotifyReadScope, parseScopes } from './auth-helpers';
import { checkApiKeyRateLimit } from '../infra/api-key-rate-limit';
import { env } from '../config/env';
import type { WebAuth, WebRequest } from './server';

type NotifyAuth = WebAuth & { rateLimitMax?: number | null };

type SingleInput = {
  id: string;
  message: string;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  ref?: string | null;
};

async function requireNotifySend(
  req: WebRequest,
  reply: FastifyReply,
  requireAuth: (r: WebRequest, rep: FastifyReply) => Promise<void>,
): Promise<boolean> {
  await requireAuth(req, reply);
  if (reply.sent) return false;

  if (!req.webAuth) {
    reply.code(401).send({ error: 'unauthorized' });
    return false;
  }

  if (req.webAuth.kind === 'apiKey') {
    const scopes = parseScopes(req.webAuth.scopes);
    if (!hasNotifySendScope(scopes)) {
      reply.code(403).send({ error: 'forbidden' });
      return false;
    }
    const auth = req.webAuth as NotifyAuth;
    const max = auth.rateLimitMax ?? env.API_KEY_RATE_MAX;
    const allowed = await checkApiKeyRateLimit(req.webAuth.keyId, max, env.API_KEY_RATE_WINDOW_MS);
    if (!allowed) {
      reply.code(429).send({ error: 'rate_limit_exceeded' });
      return false;
    }
  }
  return true;
}

async function requireNotifyRead(
  req: WebRequest,
  reply: FastifyReply,
  requireAuth: (r: WebRequest, rep: FastifyReply) => Promise<void>,
): Promise<boolean> {
  await requireAuth(req, reply);
  if (reply.sent) return false;

  if (!req.webAuth) {
    reply.code(401).send({ error: 'unauthorized' });
    return false;
  }

  if (req.webAuth.kind === 'apiKey') {
    const scopes = parseScopes(req.webAuth.scopes);
    if (!hasNotifyReadScope(scopes)) {
      reply.code(403).send({ error: 'forbidden' });
      return false;
    }
  }
  return true;
}

async function dispatchItems(
  items: SingleInput[],
  apiKeyId: string | undefined,
): Promise<Array<{ id: string; externalId: string; status: string } | { error: string; id: string }>> {
  const ids = items.map((i) => i.id);
  const userMap = await db.findUsersByExternalIds(ids);

  const results: Array<{ id: string; externalId: string; status: string } | { error: string; id: string }> = [];
  for (const item of items) {
    const user = userMap.get(item.id);
    if (!user) {
      results.push({ error: 'unknown_recipient', id: item.id });
      continue;
    }
    const notifId = randomUUID();
    try {
      await db.createNotification({
        id: notifId,
        apiKeyId: apiKeyId ?? null,
        phone: user.phone,
        externalId: item.id,
        ref: item.ref ?? null,
        message: item.message,
        webhookUrl: item.webhookUrl ?? null,
        webhookSecret: item.webhookSecret ?? null,
      });
      await enqueueNotification({
        notificationId: notifId,
        phone: user.phone,
        externalId: item.id,
        ref: item.ref ?? null,
        message: item.message,
        webhookUrl: item.webhookUrl ?? null,
        webhookSecret: item.webhookSecret ?? null,
      });
      results.push({ id: notifId, externalId: item.id, status: 'QUEUED' });
    } catch {
      results.push({ error: 'enqueue_failed', id: item.id });
    }
  }
  return results;
}

export function setupNotificationRoutes(
  app: FastifyInstance,
  requireAuth: (req: WebRequest, reply: FastifyReply) => Promise<void>,
): void {
  /** Send one or many notifications */
  app.post('/api/v1/notifications', async (req: WebRequest, reply) => {
    if (!(await requireNotifySend(req, reply, requireAuth))) return;

    const body = req.body as Record<string, unknown>;
    const apiKeyId = req.webAuth?.kind === 'apiKey' ? req.webAuth.keyId : undefined;

    // Bulk: { notifications: [...] }
    if (Array.isArray(body?.notifications)) {
      const raw = body.notifications as unknown[];
      if (raw.length === 0 || raw.length > 100) {
        return reply.code(400).send({ error: 'invalid_input', message: 'notifications must be 1–100 items' });
      }
      const items: SingleInput[] = [];
      for (const r of raw) {
        const i = r as Record<string, unknown>;
        if (!i.id || typeof i.id !== 'string' || !i.message || typeof i.message !== 'string' || i.message.length > 4096) {
          return reply.code(400).send({ error: 'invalid_input', message: 'each item needs id (string) and message (string, max 4096)' });
        }
        items.push({ id: i.id, message: i.message, webhookUrl: (i.webhookUrl as string) ?? null, webhookSecret: (i.webhookSecret as string) ?? null, ref: (i.ref as string) ?? null });
      }
      const notifications = await dispatchItems(items, apiKeyId);
      return reply.code(201).send({ ok: true, notifications });
    }

    // Single: { id, message, ... }
    const { id, message, webhookUrl, webhookSecret, ref } = body as Record<string, unknown>;
    if (!id || typeof id !== 'string' || !message || typeof message !== 'string' || message.length > 4096) {
      return reply.code(400).send({ error: 'missing_fields', message: 'id and message are required' });
    }
    const results = await dispatchItems(
      [{ id, message, webhookUrl: (webhookUrl as string) ?? null, webhookSecret: (webhookSecret as string) ?? null, ref: (ref as string) ?? null }],
      apiKeyId,
    );
    const first = results[0];
    if (!first) return reply.code(500).send({ error: 'internal_error' });
    if ('error' in first) {
      return reply.code(first.error === 'unknown_recipient' ? 404 : 500).send(first);
    }
    return reply.code(201).send({ ok: true, data: first });
  });

  /** List notifications with filters + cursor pagination */
  app.get('/api/v1/notifications', async (req: WebRequest, reply) => {
    if (!(await requireNotifyRead(req, reply, requireAuth))) return;

    const q = req.query as Record<string, string>;
    const take = Math.min(100, Math.max(1, parseInt(q.take ?? '50', 10) || 50));
    const cursor = q.cursor ?? undefined;

    // Keys with only notify:send scope see only their own notifications
    let filterApiKeyId: string | undefined;
    if (req.webAuth?.kind === 'apiKey') {
      const scopes = parseScopes(req.webAuth.scopes);
      const isNotifyOnly = scopes.every((s) => s === 'notify:send');
      filterApiKeyId = isNotifyOnly ? req.webAuth.keyId : (q.apiKeyId ?? undefined);
    } else {
      filterApiKeyId = q.apiKeyId ?? undefined;
    }

    const { items, nextCursor } = await db.listNotificationsPaged(
      {
        status: (q.status as NotificationStatus) || undefined,
        phone: q.phone || undefined,
        apiKeyId: filterApiKeyId,
        dateFrom: q.dateFrom || undefined,
        dateTo: q.dateTo || undefined,
      },
      take,
      cursor,
    );
    return reply.send({ ok: true, data: items, nextCursor: nextCursor ?? null });
  });

  /** Single notification status */
  app.get('/api/v1/notifications/:id', async (req: WebRequest, reply) => {
    if (!(await requireNotifyRead(req, reply, requireAuth))) return;

    const { id } = req.params as { id: string };
    const notif = await db.findNotificationById(id);
    if (!notif) return reply.code(404).send({ error: 'not_found' });

    // API-key with only notify:send scope: verify ownership
    if (req.webAuth?.kind === 'apiKey') {
      const scopes = parseScopes(req.webAuth.scopes);
      const isNotifyOnly = scopes.every((s) => s === 'notify:send');
      if (isNotifyOnly && notif.apiKeyId !== req.webAuth.keyId) {
        return reply.code(403).send({ error: 'forbidden' });
      }
    }

    return reply.send({ ok: true, data: notif });
  });

  /** Manual webhook retry */
  app.post('/api/v1/notifications/:id/webhook/retry', async (req: WebRequest, reply) => {
    if (!(await requireNotifySend(req, reply, requireAuth))) return;

    const { id } = req.params as { id: string };
    const notif = await db.findNotificationById(id);
    if (!notif) return reply.code(404).send({ error: 'not_found' });
    if (!notif.webhookUrl) return reply.code(400).send({ error: 'no_webhook_configured' });
    if (notif.status === 'QUEUED') return reply.code(400).send({ error: 'notification_not_complete' });

    await enqueueWebhook({
      notificationId: notif.id,
      webhookUrl: notif.webhookUrl,
      webhookSecret: notif.webhookSecret,
      phone: notif.phone,
      externalId: notif.externalId,
      ref: notif.ref,
      status: notif.status as 'SENT' | 'FAILED',
      sentAt: notif.sentAt?.toISOString() ?? null,
      attempt: (notif.webhookAttempts ?? 0) + 1,
    });

    await db.updateNotification(notif.id, { webhookStatus: 'PENDING' });
    return reply.send({ ok: true });
  });
}
