import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { isMenaraSyncConfigured } from '../../services/menara-sync.service';
import {
  operationalSettings,
  toAdminView,
} from '../../services/operational-settings.service';
import { SettingValidationError } from '../../services/operational-settings.registry';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';

const FORBIDDEN = { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } as const;
const BAD_REQUEST = {
  type: 'object',
  properties: { error: { type: 'string' }, key: { type: 'string' }, reason: { type: 'string' } },
  required: ['error'],
  additionalProperties: false,
} as const;

const settingsResponseSchema = {
  type: 'object',
  properties: {
    settings: { type: 'object', additionalProperties: true },
    secrets: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: { configured: { type: 'boolean' }, hint: { type: 'string' } },
        required: ['configured', 'hint'],
        additionalProperties: false,
      },
    },
    status: {
      type: 'object',
      properties: { menaraSyncConfigured: { type: 'boolean' } },
      required: ['menaraSyncConfigured'],
      additionalProperties: false,
    },
    changedKeys: { type: 'array', items: { type: 'string' } },
  },
  required: ['settings', 'secrets', 'status'],
  additionalProperties: false,
} as const;

/** Read-only booleans for the UI; never the underlying secret. */
function configStatus(): { menaraSyncConfigured: boolean } {
  return { menaraSyncConfigured: isMenaraSyncConfigured() };
}

async function view(): Promise<Record<string, unknown>> {
  return { ...toAdminView(await operationalSettings.getAll()), status: configStatus() };
}

export async function registerSettingsRoutes(app: FastifyInstance): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get(
        '/settings',
        { schema: { response: { 200: settingsResponseSchema, 403: FORBIDDEN } } },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          // Always read through the store so a GET after a peer's save is current.
          reply.send(await view());
        },
      );
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.patch(
        '/settings',
        {
          schema: {
            body: {
              type: 'object',
              properties: { settings: { type: 'object' } },
              required: ['settings'],
            },
            response: { 200: settingsResponseSchema, 400: BAD_REQUEST, 403: FORBIDDEN },
          },
        },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          const body = req.body as { settings: Record<string, unknown> };
          try {
            const result = await operationalSettings.update(body.settings);
            if (result.changedKeys.length > 0) {
              await db.writeAdminAudit({
                actorAdminId: r.webAuth.adminId,
                action: 'settings_update',
                targetType: 'settings',
                targetId: null,
                metadata: { changedKeys: result.changedKeys, changes: result.changes } as never,
              });
            }
            reply.send({ ...(await view()), changedKeys: result.changedKeys });
          } catch (error) {
            if (error instanceof SettingValidationError) {
              if (error.reason === 'unknown_setting') {
                reply.code(400).send({ error: 'unknown_setting', key: error.key } as never);
              } else {
                reply.code(400).send({ error: 'invalid_setting', key: error.key, reason: error.reason } as never);
              }
              return;
            }
            throw error;
          }
        },
      );
    },
    { prefix: '/api/v1' },
  );
}
