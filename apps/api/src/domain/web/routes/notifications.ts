import type { FastifyInstance } from 'fastify';

import { randomUUID } from 'node:crypto';
import type { NotificationStatus } from '@prisma/client';
import { env } from '../../config/env';
import * as db from '../../db/database';
import { enqueueNotification } from '../../queues/notification-queue';
import type { OutboundPriority } from '../../infra/wave-pool';
import {
  assertPublicHttpUrl,
  CallbackDnsUnavailableError,
  isValidCallbackUrl,
} from '../../services/notification-webhook.service';
import { normalizePhone } from '../../services/user-import.service';
import { mapNotificationOut } from '../mappers';
import { requireReadHook, requireWriteHook, type WebRequest } from '../auth';
import { notificationResponseSchema, paginated } from '../response-schemas';

// Type-only: phone_message_required (presence), message_too_long (length),
// invalid_phone (normalizePhone format), and invalid_callback_url (URL format)
// are all already handler-owned specific codes — adding a matching pattern,
// maxLength, or format constraint here would turn each into `validation_error`
// and change docs/api.md's documented error list for POST /notifications.
// This schema exists mainly to stop a non-string phone/message from throwing
// a raw TypeError on `.trim()` (500 internal_error) before the handler runs.
const CreateNotificationBody = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
    message: { type: 'string' },
    callbackUrl: { type: 'string' },
    idempotencyKey: { type: 'string' },
    priority: { type: 'string' },
  },
};

export async function registerNotificationsRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/notifications',
        { schema: { body: CreateNotificationBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          const body = req.body as {
            phone?: string;
            message?: string;
            callbackUrl?: string;
            idempotencyKey?: string;
            priority?: string;
          };
          const rawPriority = body?.priority?.trim();
          let priority: OutboundPriority = 'normal';
          if (rawPriority !== undefined && rawPriority !== '') {
            if (rawPriority !== 'urgent' && rawPriority !== 'normal') {
              reply.code(400).send({ error: 'invalid_priority' });
              return;
            }
            priority = rawPriority;
          }
          const rawPhone = body?.phone?.trim();
          const message = body?.message?.trim();
          if (!rawPhone || !message) {
            reply.code(400).send({ error: 'phone_message_required' });
            return;
          }
          if (message.length > env.NOTIFY_MESSAGE_MAX_LENGTH) {
            reply.code(400).send({
              error: 'message_too_long',
              maxLength: env.NOTIFY_MESSAGE_MAX_LENGTH,
            });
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
          const createdByApiKeyId =
            r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null;
          const idempotencyKey = body?.idempotencyKey?.trim() || null;
          if (idempotencyKey) {
            // Scope dedup to the caller so one actor's key can't surface another's row.
            const existing = await db.getNotificationByIdempotencyKey(
              idempotencyKey,
              createdByApiKeyId,
            );
            if (existing) {
              reply.send({
                ok: true,
                notification: mapNotificationOut(existing),
                deduplicated: true,
              });
              return;
            }
          }
          const callbackUrlRaw =
            body?.callbackUrl?.trim() ||
            env.NOTIFY_DEFAULT_CALLBACK_URL.trim() ||
            null;
          if (callbackUrlRaw && !isValidCallbackUrl(callbackUrlRaw)) {
            reply.code(400).send({ error: 'invalid_callback_url' });
            return;
          }
          if (callbackUrlRaw) {
            // Audit A3: full SSRF guard at request time (loopback/private/
            // metadata/DNS), not only inside the webhook worker. The worker
            // re-checks because DNS can change between accept and send.
            try {
              await assertPublicHttpUrl(callbackUrlRaw, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
            } catch (err) {
              // DNS timeout/outage says nothing about the target: 503 so the caller retries.
              if (err instanceof CallbackDnsUnavailableError) {
                reply.code(503).send({ error: 'callback_dns_unavailable' });
                return;
              }
              reply.code(400).send({ error: 'unsafe_callback_url' });
              return;
            }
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
              priority,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await db.markNotificationFailedEnqueue(row.id, msg);
            reply.code(503).send({ error: 'enqueue_failed', id: row.id });
            return;
          }
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId: createdByApiKeyId,
            action: 'notification_create',
            targetType: 'notification',
            targetId: row.id,
            metadata: { phone },
          });
          const notification = await db.getNotification(row.id);
          reply.send({
            ok: true,
            notification: notification
              ? mapNotificationOut(notification)
              : { id: row.id, status: 'QUEUED' },
          });
        },
      );
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/notifications/:id', { schema: { response: { 200: { type: 'object', properties: { notification: notificationResponseSchema }, additionalProperties: false }, 404: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const r = req as WebRequest;
        const { id } = req.params as { id: string };
        const notification = await db.getNotification(id);
        if (!notification) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        // API-key callers may only read their own notifications; admins see all.
        if (
          r.webAuth?.kind === 'apiKey' &&
          notification.createdByApiKeyId !== r.webAuth.keyId
        ) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        reply.send({ notification: mapNotificationOut(notification) });
      });

      scope.get('/notifications', { schema: { response: { 200: paginated(notificationResponseSchema) } } }, async (req, reply) => {
        const r = req as WebRequest;
        const q = req.query as {
          phone?: string;
          status?: string;
          take?: string;
          cursor?: string;
        };
        const take = Math.min(
          200,
          Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50),
        );
        const st = q.status as NotificationStatus | undefined;
        // API-key callers are confined to their own notifications; admins list all.
        const scopedApiKeyId =
          r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : undefined;
        const { items, nextCursor } = await db.listNotificationsPaged(
          { phone: q.phone, status: st, createdByApiKeyId: scopedApiKeyId },
          take,
          q.cursor,
        );
        reply.send({ items: items.map(mapNotificationOut), nextCursor });
      });
    },
    { prefix: '/api/v1' },
  );
}
