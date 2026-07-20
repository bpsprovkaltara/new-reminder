import type { FastifyInstance } from 'fastify';

import { randomUUID } from 'node:crypto';
import type { NotificationStatus } from '@prisma/client';
import { env } from '../../config/env';
import * as db from '../../db/database';
import { enqueueNotification } from '../../queues/notification-queue';
import { isValidCallbackUrl } from '../../services/notification-webhook.service';
import { normalizePhone } from '../../services/user-import.service';
import { mapNotificationOut } from '../mappers';
import { requireRead, requireWrite, type WebRequest } from '../auth';


export async function registerNotificationsRoutes(app: FastifyInstance): Promise<void> {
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
}
