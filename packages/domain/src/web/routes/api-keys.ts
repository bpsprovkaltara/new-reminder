import type { FastifyInstance } from 'fastify';

import { randomBytes, randomUUID } from 'node:crypto';
import { env } from '../../config/env';
import * as db from '../../db/database';
import { hashApiKey, toPublicApiKey } from '../../repositories/api-key.repository';
import {
  assertPublicHttpUrl,
  CallbackDnsUnavailableError,
  isValidCallbackUrl,
} from '../../services/notification-webhook.service';
import {
  encryptWebhookSecret,
  generateWebhookSecret,
} from '../../services/webhook-secret-crypto';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';
import { apiKeyResponseSchema } from '../response-schemas';

const APP_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const CreateApiKeyBody = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    scopes: { type: 'array', items: { type: 'string' } },
    appCode: { type: ['string', 'null'] },
    appLabel: { type: ['string', 'null'] },
    defaultCallbackUrl: { type: ['string', 'null'] },
    generateWebhookSecret: { type: 'boolean' },
  },
};

const UpdateApiKeyBody = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    scopes: { type: 'array', items: { type: 'string' } },
    appCode: { type: ['string', 'null'] },
    appLabel: { type: ['string', 'null'] },
    defaultCallbackUrl: { type: ['string', 'null'] },
  },
};

function parseAppCode(raw: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { ok: true, value: null };
  if (!APP_CODE_RE.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function parseAppLabel(raw: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 40) return { ok: false };
  return { ok: true, value: trimmed };
}

async function validateDefaultCallbackUrl(
  raw: string | null | undefined,
): Promise<
  | { ok: true; value: string | null }
  | { ok: false; status: number; error: string }
> {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!isValidCallbackUrl(trimmed)) {
    return { ok: false, status: 400, error: 'invalid_callback_url' };
  }
  try {
    await assertPublicHttpUrl(trimmed, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
    return { ok: true, value: trimmed };
  } catch (err) {
    if (err instanceof CallbackDnsUnavailableError) {
      return { ok: false, status: 503, error: 'callback_dns_unavailable' };
    }
    return { ok: false, status: 400, error: 'unsafe_callback_url' };
  }
}

export async function registerApiKeysRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get(
        '/api-keys',
        {
          schema: {
            response: {
              200: {
                type: 'object',
                properties: {
                  keys: { type: 'array', items: apiKeyResponseSchema },
                },
                additionalProperties: false,
              },
              403: {
                type: 'object',
                properties: { error: { type: 'string' } },
                additionalProperties: false,
              },
            },
          },
        },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind === 'apiKey') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          reply.send({ keys: await db.listApiKeysActive() });
        },
      );
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/api-keys',
        { schema: { body: CreateApiKeyBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          const adminId = r.webAuth.adminId;
          const body = req.body as {
            name?: string;
            scopes?: string[];
            appCode?: string | null;
            appLabel?: string | null;
            defaultCallbackUrl?: string | null;
            generateWebhookSecret?: boolean;
          };
          const name = body?.name?.trim();
          if (!name) {
            reply.code(400).send({ error: 'name_required' });
            return;
          }
          const parsedCode = parseAppCode(body.appCode);
          if (!parsedCode.ok) {
            reply.code(400).send({ error: 'invalid_app_code' });
            return;
          }
          const parsedLabel = parseAppLabel(body.appLabel);
          if (!parsedLabel.ok) {
            reply.code(400).send({ error: 'invalid_app_label' });
            return;
          }
          const cbCheck = await validateDefaultCallbackUrl(body.defaultCallbackUrl);
          if (!cbCheck.ok) {
            reply.code(cbCheck.status).send({ error: cbCheck.error });
            return;
          }

          const appCode = parsedCode.value;
          const appLabel = parsedLabel.value ?? (appCode ? appCode.toUpperCase() : null);
          const defaultCallbackUrl = cbCheck.value;
          const shouldGenerateSecret =
            body.generateWebhookSecret === true ||
            (Boolean(appCode) && body.generateWebhookSecret !== false);

          const rawWebhookSecret = shouldGenerateSecret
            ? generateWebhookSecret()
            : null;
          const webhookSecretEnc = rawWebhookSecret
            ? encryptWebhookSecret(rawWebhookSecret)
            : null;
          const webhookSecretUpdatedAt = rawWebhookSecret ? new Date() : null;

          const raw = `nrk_${randomBytes(24).toString('base64url')}`;
          const prefix = raw.slice(0, 12);
          const id = randomUUID();
          const scopes = body.scopes?.length ? body.scopes : ['read', 'write'];
          const created = await db.createApiKeyRecord({
            id,
            name,
            keyPrefix: prefix,
            keyHash: hashApiKey(raw),
            scopes,
            createdByAdminId: adminId,
            appCode,
            appLabel,
            defaultCallbackUrl,
            webhookSecretEnc,
            webhookSecretUpdatedAt,
          });
          await db.writeAdminAudit({
            actorAdminId: adminId,
            action: 'api_key_create',
            targetType: 'api_key',
            targetId: id,
            metadata: {
              appCode,
              appLabel,
              hasWebhookSecret: Boolean(webhookSecretEnc),
            },
          });
          const pub = toPublicApiKey(created);
          reply.send({
            ...pub,
            key: raw,
            ...(rawWebhookSecret ? { webhookSecret: rawWebhookSecret } : {}),
          });
        },
      );

      scope.patch(
        '/api-keys/:id',
        { schema: { body: UpdateApiKeyBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          const adminId = r.webAuth.adminId;
          const { id } = req.params as { id: string };
          const body = (req.body ?? {}) as {
            name?: string;
            scopes?: string[];
            appCode?: string | null;
            appLabel?: string | null;
            defaultCallbackUrl?: string | null;
          };

          const updateData: {
            name?: string;
            scopes?: string[];
            appCode?: string | null;
            appLabel?: string | null;
            defaultCallbackUrl?: string | null;
          } = {};

          if (body.name !== undefined) {
            const trimmed = body.name.trim();
            if (!trimmed) {
              reply.code(400).send({ error: 'name_required' });
              return;
            }
            updateData.name = trimmed;
          }
          if (body.scopes !== undefined) {
            if (!Array.isArray(body.scopes) || body.scopes.length === 0) {
              reply.code(400).send({ error: 'scopes_required' });
              return;
            }
            updateData.scopes = body.scopes;
          }
          if (body.appCode !== undefined) {
            const parsedCode = parseAppCode(body.appCode);
            if (!parsedCode.ok) {
              reply.code(400).send({ error: 'invalid_app_code' });
              return;
            }
            updateData.appCode = parsedCode.value;
          }
          if (body.appLabel !== undefined) {
            const parsedLabel = parseAppLabel(body.appLabel);
            if (!parsedLabel.ok) {
              reply.code(400).send({ error: 'invalid_app_label' });
              return;
            }
            updateData.appLabel = parsedLabel.value;
          }
          if (body.defaultCallbackUrl !== undefined) {
            const cbCheck = await validateDefaultCallbackUrl(body.defaultCallbackUrl);
            if (!cbCheck.ok) {
              reply.code(cbCheck.status).send({ error: cbCheck.error });
              return;
            }
            updateData.defaultCallbackUrl = cbCheck.value;
          }

          const updated = await db.updateApiKeyProfile(id, updateData);
          if (!updated) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          await db.writeAdminAudit({
            actorAdminId: adminId,
            action: 'api_key_update',
            targetType: 'api_key',
            targetId: id,
            metadata: { changedFields: Object.keys(updateData) },
          });
          reply.send({ ok: true, key: toPublicApiKey(updated) });
        },
      );

      scope.post('/api-keys/:id/rotate-webhook-secret', async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind !== 'admin') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        const adminId = r.webAuth.adminId;
        const { id } = req.params as { id: string };
        const rawWebhookSecret = generateWebhookSecret();
        const encrypted = encryptWebhookSecret(rawWebhookSecret);
        const now = new Date();
        const updated = await db.rotateApiKeyWebhookSecret(id, encrypted, now);
        if (!updated) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        await db.writeAdminAudit({
          actorAdminId: adminId,
          action: 'api_key_rotate_webhook_secret',
          targetType: 'api_key',
          targetId: id,
          metadata: { appCode: updated.appCode },
        });
        reply.send({
          ok: true,
          id: updated.id,
          webhookSecret: rawWebhookSecret,
          webhookSecretUpdatedAt: now.toISOString(),
        });
      });

      scope.post('/api-keys/:id/revoke', async (req, reply) => {
        const r = req as WebRequest;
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
    },
    { prefix: '/api/v1' },
  );
}
