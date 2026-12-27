import type { FastifyInstance } from 'fastify';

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
import { operationalSettings } from '../../services/operational-settings.service';
import {
  formatNotificationEnvelope,
  parseRecipientSelector,
  resolveNotificationRecipient,
} from '../../services/recipient-resolver.service';
import { mapNotificationOut } from '../mappers';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';
import { notificationResponseSchema, paginated } from '../response-schemas';

const MAX_TOPIC_LENGTH = 80;
const MAX_BATCH_ITEMS = 100;

const RecipientBodySchema = {
  type: 'object',
  properties: {
    menaraPegawaiId: { type: 'string' },
    nip: { type: 'string' },
    phone: { type: 'string' },
  },
};

const CreateNotificationBody = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
    recipient: RecipientBodySchema,
    message: { type: 'string' },
    topic: { type: 'string' },
    callbackUrl: { type: 'string' },
    idempotencyKey: { type: 'string' },
    priority: { type: 'string' },
  },
};

const CreateBatchNotificationBody = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          recipient: RecipientBodySchema,
          phone: { type: 'string' },
          message: { type: 'string' },
          topic: { type: 'string' },
          priority: { type: 'string' },
          idempotencyKey: { type: 'string' },
          callbackUrl: { type: 'string' },
        },
      },
    },
    topic: { type: 'string' },
    priority: { type: 'string' },
    callbackUrl: { type: 'string' },
  },
};

function parsePriority(
  raw: string | undefined,
  fallback: OutboundPriority = 'normal',
): { ok: true; value: OutboundPriority } | { ok: false } {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '') {
    return { ok: true, value: fallback };
  }
  if (trimmed === 'urgent' || trimmed === 'normal') {
    return { ok: true, value: trimmed };
  }
  return { ok: false };
}

function parseTopic(
  raw: string | undefined,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_TOPIC_LENGTH) return { ok: false };
  return { ok: true, value: trimmed };
}

async function validateCallbackUrlWithSsrf(
  raw: string | null,
): Promise<
  | { ok: true; value: string | null }
  | { ok: false; status: number; error: string }
> {
  if (!raw) return { ok: true, value: null };
  if (!isValidCallbackUrl(raw)) {
    return { ok: false, status: 400, error: 'invalid_callback_url' };
  }
  try {
    await assertPublicHttpUrl(raw, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
    return { ok: true, value: raw };
  } catch (err) {
    if (err instanceof CallbackDnsUnavailableError) {
      return { ok: false, status: 503, error: 'callback_dns_unavailable' };
    }
    return { ok: false, status: 400, error: 'unsafe_callback_url' };
  }
}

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
          const body = (req.body ?? {}) as {
            phone?: string;
            recipient?: { menaraPegawaiId?: string; nip?: string; phone?: string };
            message?: string;
            topic?: string;
            callbackUrl?: string;
            idempotencyKey?: string;
            priority?: string;
          };

          const parsedPriority = parsePriority(body.priority, 'normal');
          if (!parsedPriority.ok) {
            reply.code(400).send({ error: 'invalid_priority' });
            return;
          }
          const priority = parsedPriority.value;

          const parsedTopic = parseTopic(body.topic);
          if (!parsedTopic.ok) {
            reply.code(400).send({ error: 'invalid_topic' });
            return;
          }
          const topic = parsedTopic.value;

          const message = body.message?.trim();
          const hasAnyTarget =
            (typeof body.phone === 'string' && body.phone.trim().length > 0) ||
            (body.recipient !== undefined && body.recipient !== null);
          if (!hasAnyTarget || !message) {
            reply.code(400).send({ error: 'phone_message_required' });
            return;
          }

          const maxLength = await operationalSettings.get('gateway.maxMessageLength');
          const apiKeyAuth = r.webAuth?.kind === 'apiKey' ? r.webAuth : null;
          const appLabel = apiKeyAuth?.appLabel ?? null;
          const formattedMessage = formatNotificationEnvelope(
            message,
            appLabel,
            topic,
          );
          if (message.length > maxLength || formattedMessage.length > maxLength) {
            reply.code(400).send({
              error: 'message_too_long',
              maxLength,
            });
            return;
          }

          const parsedRecipient = parseRecipientSelector({
            phone: body.phone,
            recipient: body.recipient,
          });
          if (!parsedRecipient.ok) {
            reply.code(400).send({ error: parsedRecipient.error });
            return;
          }

          const resolved = await resolveNotificationRecipient(
            parsedRecipient.selector,
          );
          if (!resolved.ok) {
            reply.code(400).send({ error: resolved.error });
            return;
          }
          const user = resolved.user;
          const phone = user.phone;

          const createdByApiKeyId = apiKeyAuth ? apiKeyAuth.keyId : null;
          const idempotencyKey = body.idempotencyKey?.trim() || null;
          if (idempotencyKey) {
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
            body.callbackUrl?.trim() ||
            apiKeyAuth?.defaultCallbackUrl?.trim() ||
            env.NOTIFY_DEFAULT_CALLBACK_URL.trim() ||
            null;
          const cbCheck = await validateCallbackUrlWithSsrf(callbackUrlRaw);
          if (!cbCheck.ok) {
            reply.code(cbCheck.status).send({ error: cbCheck.error });
            return;
          }
          const callbackUrl = cbCheck.value;

          const row = await db.createNotificationQueued({
            phone,
            message: formattedMessage,
            topic,
            idempotencyKey,
            callbackUrl,
            createdByApiKeyId,
          });
          try {
            await enqueueNotification({
              notificationId: row.id,
              phone,
              message: formattedMessage,
              callbackUrl,
              priority,
              trusted: user.contactTrust === 'verified',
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
            metadata: { phone, topic, priority },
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

      scope.post(
        '/notifications/batch',
        { schema: { body: CreateBatchNotificationBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          const body = (req.body ?? {}) as {
            items?: Array<{
              recipient?: { menaraPegawaiId?: string; nip?: string; phone?: string };
              phone?: string;
              message?: string;
              topic?: string;
              priority?: string;
              idempotencyKey?: string;
              callbackUrl?: string;
            }>;
            topic?: string;
            priority?: string;
            callbackUrl?: string;
          };

          if (!Array.isArray(body.items) || body.items.length === 0) {
            reply.code(400).send({ error: 'batch_items_required' });
            return;
          }
          if (body.items.length > MAX_BATCH_ITEMS) {
            reply.code(400).send({
              error: 'batch_too_large',
              maxItems: MAX_BATCH_ITEMS,
            });
            return;
          }

          const batchPriorityParsed = parsePriority(body.priority, 'normal');
          if (!batchPriorityParsed.ok) {
            reply.code(400).send({ error: 'invalid_priority' });
            return;
          }
          const batchDefaultPriority = batchPriorityParsed.value;

          const batchTopicParsed = parseTopic(body.topic);
          if (!batchTopicParsed.ok) {
            reply.code(400).send({ error: 'invalid_topic' });
            return;
          }
          const batchDefaultTopic = batchTopicParsed.value;

          const apiKeyAuth = r.webAuth?.kind === 'apiKey' ? r.webAuth : null;
          const createdByApiKeyId = apiKeyAuth ? apiKeyAuth.keyId : null;
          const appLabel = apiKeyAuth?.appLabel ?? null;

          const batchCallbackRaw =
            body.callbackUrl?.trim() ||
            apiKeyAuth?.defaultCallbackUrl?.trim() ||
            env.NOTIFY_DEFAULT_CALLBACK_URL.trim() ||
            null;
          const batchCbCheck = await validateCallbackUrlWithSsrf(batchCallbackRaw);
          if (!batchCbCheck.ok) {
            reply.code(batchCbCheck.status).send({ error: batchCbCheck.error });
            return;
          }
          const batchDefaultCallbackUrl = batchCbCheck.value;

          const maxLength = await operationalSettings.get('gateway.maxMessageLength');
          const results: Array<
            | {
                index: number;
                ok: true;
                deduplicated: boolean;
                notification: ReturnType<typeof mapNotificationOut> | { id: string; status: string };
              }
            | {
                index: number;
                ok: false;
                error: string;
                idempotencyKey?: string;
              }
          > = [];

          let queued = 0;
          let deduplicated = 0;
          let failed = 0;

          for (let index = 0; index < body.items.length; index += 1) {
            const item = body.items[index] ?? {};
            const idempotencyKey = item.idempotencyKey?.trim() || '';
            if (!idempotencyKey) {
              failed += 1;
              results.push({ index, ok: false, error: 'idempotency_key_required' });
              continue;
            }

            const rawMessage = item.message?.trim() || '';
            if (!rawMessage) {
              failed += 1;
              results.push({
                index,
                ok: false,
                error: 'message_required',
                idempotencyKey,
              });
              continue;
            }

            const itemPriorityParsed = parsePriority(
              item.priority,
              batchDefaultPriority,
            );
            if (!itemPriorityParsed.ok) {
              failed += 1;
              results.push({
                index,
                ok: false,
                error: 'invalid_priority',
                idempotencyKey,
              });
              continue;
            }
            const itemPriority = itemPriorityParsed.value;

            const itemTopicParsed = parseTopic(item.topic);
            if (!itemTopicParsed.ok) {
              failed += 1;
              results.push({
                index,
                ok: false,
                error: 'invalid_topic',
                idempotencyKey,
              });
              continue;
            }
            const itemTopic = itemTopicParsed.value ?? batchDefaultTopic;

            const formattedMessage = formatNotificationEnvelope(
              rawMessage,
              appLabel,
              itemTopic,
            );
            if (rawMessage.length > maxLength || formattedMessage.length > maxLength) {
              failed += 1;
              results.push({
                index,
                ok: false,
                error: 'message_too_long',
                idempotencyKey,
              });
              continue;
            }

            const parsedRecipient = parseRecipientSelector({
              phone: item.phone,
              recipient: item.recipient,
            });
            if (!parsedRecipient.ok) {
              failed += 1;
              results.push({
                index,
                ok: false,
                error:
                  parsedRecipient.error === 'phone_message_required'
                    ? 'invalid_recipient'
                    : parsedRecipient.error,
                idempotencyKey,
              });
              continue;
            }

            // Idempotency check scoped per API key
            const existing = await db.getNotificationByIdempotencyKey(
              idempotencyKey,
              createdByApiKeyId,
            );
            if (existing) {
              deduplicated += 1;
              results.push({
                index,
                ok: true,
                deduplicated: true,
                notification: mapNotificationOut(existing),
              });
              continue;
            }

            const resolved = await resolveNotificationRecipient(
              parsedRecipient.selector,
            );
            if (!resolved.ok) {
              failed += 1;
              results.push({
                index,
                ok: false,
                error: resolved.error,
                idempotencyKey,
              });
              continue;
            }

            let effectiveCallbackUrl = batchDefaultCallbackUrl;
            const itemCallbackRaw = item.callbackUrl?.trim();
            if (itemCallbackRaw) {
              const itemCbCheck = await validateCallbackUrlWithSsrf(itemCallbackRaw);
              if (!itemCbCheck.ok) {
                failed += 1;
                results.push({
                  index,
                  ok: false,
                  error: itemCbCheck.error,
                  idempotencyKey,
                });
                continue;
              }
              effectiveCallbackUrl = itemCbCheck.value;
            }

            const user = resolved.user;
            const row = await db.createNotificationQueued({
              phone: user.phone,
              message: formattedMessage,
              topic: itemTopic,
              idempotencyKey,
              callbackUrl: effectiveCallbackUrl,
              createdByApiKeyId,
            });
            try {
              await enqueueNotification({
                notificationId: row.id,
                phone: user.phone,
                message: formattedMessage,
                callbackUrl: effectiveCallbackUrl,
                priority: itemPriority,
                trusted: user.contactTrust === 'verified',
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              await db.markNotificationFailedEnqueue(row.id, msg);
              failed += 1;
              results.push({
                index,
                ok: false,
                error: 'enqueue_failed',
                idempotencyKey,
              });
              continue;
            }

            queued += 1;
            const saved = await db.getNotification(row.id);
            results.push({
              index,
              ok: true,
              deduplicated: false,
              notification: saved
                ? mapNotificationOut(saved)
                : { id: row.id, status: 'QUEUED' },
            });
          }

          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId: createdByApiKeyId,
            action: 'notification_batch_create',
            targetType: 'notification',
            targetId: null,
            metadata: {
              total: body.items.length,
              queued,
              deduplicated,
              failed,
            },
          });

          reply.send({
            ok: true,
            summary: {
              total: body.items.length,
              queued,
              deduplicated,
              failed,
            },
            results,
          });
        },
      );
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get(
        '/notifications/:id',
        {
          schema: {
            response: {
              200: {
                type: 'object',
                properties: { notification: notificationResponseSchema },
                additionalProperties: false,
              },
              404: {
                type: 'object',
                properties: { error: { type: 'string' } },
                additionalProperties: false,
              },
            },
          },
        },
        async (req, reply) => {
          const r = req as WebRequest;
          const { id } = req.params as { id: string };
          const notification = await db.getNotification(id);
          if (!notification) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          if (
            r.webAuth?.kind === 'apiKey' &&
            notification.createdByApiKeyId !== r.webAuth.keyId
          ) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          reply.send({ notification: mapNotificationOut(notification) });
        },
      );

      scope.get(
        '/notifications',
        { schema: { response: { 200: paginated(notificationResponseSchema) } } },
        async (req, reply) => {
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
          const scopedApiKeyId =
            r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : undefined;
          const { items, nextCursor } = await db.listNotificationsPaged(
            { phone: q.phone, status: st, createdByApiKeyId: scopedApiKeyId },
            take,
            q.cursor,
          );
          reply.send({ items: items.map(mapNotificationOut), nextCursor });
        },
      );
    },
    { prefix: '/api/v1' },
  );
}
