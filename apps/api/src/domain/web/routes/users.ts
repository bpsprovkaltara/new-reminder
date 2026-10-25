import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import type { Role, UserRow } from '../../db/types';
import {
  parseCsvRows,
  dedupeByPhone,
  normalizePhone,
} from '../../services/user-import.service';
import { requireReadHook, requireWriteHook, type WebRequest } from '../auth';
import { mapUserOut } from '../mappers';
import { userResponseSchema } from '../response-schemas';

// Same format as reminders.ts's HH:MM check — reminder_pagi/reminder_sore are
// plain `String` columns (default "07:25"/"16:05" in prisma/schema.prisma).
const TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';

// hari_kerja mirrors reminders.days: array of weekday ints or a JSON string
// (db/facades/user.ts JSON.parse()s a string value before storing). The string
// branch requires `[...]` shape rather than bare `type: 'string'` — see the
// matching comment on DAYS_SCHEMA in routes/reminders.ts for why (AJV coerceTypes
// otherwise turns a single-element out-of-range array like `[7]` into the
// unconstrained string "7").
const HARI_KERJA_SCHEMA = {
  anyOf: [
    { type: 'string', pattern: '^\\[.*\\]$' },
    { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
  ],
};

// No minLength on phone/name: `phone_name_required` already owns the
// missing/empty case in the handler.
const CreateUserBody = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', enum: ['user', 'admin'] },
  },
};

const PatchUserBody = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    role: { type: 'string', enum: ['user', 'admin'] },
    reminderPagi: { type: 'string', pattern: TIME_PATTERN },
    reminderSore: { type: 'string', pattern: TIME_PATTERN },
    hariKerja: HARI_KERJA_SCHEMA,
    maxFollowups: { type: 'integer', minimum: 0, maximum: 100 },
    isActive: { type: 'boolean' },
  },
};

// No maxLength: `csv_too_large` already owns the >65536 case in the handler.
const BulkUsersBody = {
  type: 'object',
  properties: {
    csv: { type: 'string' },
  },
};

export async function registerUsersRoutes(app: FastifyInstance): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/users', { schema: { response: { 200: { type: 'object', properties: { users: { type: 'array', items: userResponseSchema } }, additionalProperties: false } } } }, async (req, reply) => {
        const q = req.query as { q?: string; take?: string; skip?: string };
        const take = Math.min(
          200,
          Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50),
        );
        const skip = Math.max(0, Number.parseInt(q.skip ?? '0', 10) || 0);
        const users = await db.listUsersSearchWeb(q.q, take, skip);
        reply.send({ users: users.map(mapUserOut) });
      });
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/users',
        { schema: { body: CreateUserBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          const body = req.body as {
            phone?: string;
            name?: string;
            role?: Role;
          };
          if (!body?.phone || !body?.name) {
            reply.code(400).send({ error: 'phone_name_required' });
            return;
          }
          if (body.role !== undefined && r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          if (body.role !== undefined) await db.upsertUser(body.phone, body.name, body.role);
          else await db.upsertUserKeepRole(body.phone, body.name);
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'user_upsert',
            targetType: 'user',
            targetId: body.phone,
            metadata: {},
          });
          reply.send({ ok: true });
        },
      );

      scope.patch(
        '/users/:phone',
        { schema: { body: PatchUserBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          const { phone } = req.params as { phone: string };
          const body = req.body as Partial<UserRow> & {
            name?: string;
            role?: Role;
          };
          const existing = await db.getUser(phone);
          if (!existing) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          if (body.role !== undefined && r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          if (body.name !== undefined || body.role !== undefined) {
            await db.upsertUser(
              phone,
              body.name ?? existing.name,
              body.role ?? existing.role,
            );
          }
          if (body.reminderPagi !== undefined)
            await db.updateUserSetting(
              phone,
              'reminderPagi',
              body.reminderPagi,
            );
          if (body.reminderSore !== undefined)
            await db.updateUserSetting(
              phone,
              'reminderSore',
              body.reminderSore,
            );
          if (body.hariKerja !== undefined)
            await db.updateUserSetting(phone, 'hariKerja', body.hariKerja);
          if (body.maxFollowups !== undefined)
            await db.updateUserSetting(
              phone,
              'maxFollowups',
              body.maxFollowups,
            );
          if (body.isActive !== undefined)
            await db.updateUserSetting(phone, 'isActive', body.isActive);
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'user_patch',
            targetType: 'user',
            targetId: phone,
            metadata: {},
          });
          reply.send({ ok: true });
        },
      );

      scope.delete('/users/:phone', async (req, reply) => {
        const r = req as WebRequest;
        const phone = decodeURIComponent(
          (req.params as { phone: string }).phone,
        );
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

      scope.post(
        '/users/bulk',
        { schema: { body: BulkUsersBody } },
        async (req, reply) => {
          const r = req as WebRequest;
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
          const result = await db.bulkUpsertUsers(
            deduped.map((row) => ({ phone: row.phone, name: row.name })),
          );
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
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
        },
      );
    },
    { prefix: '/api/v1' },
  );
}
