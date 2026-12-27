import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import type { ContactTrust, Role, UserRow } from '../../db/types';
import { enqueueActivationInvite } from '../../queues/reminder-queue';
import {
  isMenaraSyncConfigured,
  listMenaraAnomalies,
  MenaraSyncError,
  runMenaraIncremental,
  runMenaraSnapshot,
} from '../../services/menara-sync.service';
import {
  parseCsvRows,
  dedupeByPhone,
  normalizePhone,
} from '../../services/user-import.service';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';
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
    phone: { type: 'string' },
    name: { type: 'string' },
    role: { type: 'string', enum: ['user', 'admin'] },
    reminderPagi: { type: 'string', pattern: TIME_PATTERN },
    reminderSore: { type: 'string', pattern: TIME_PATTERN },
    hariKerja: HARI_KERJA_SCHEMA,
    maxFollowups: { type: 'integer', minimum: 0, maximum: 100 },
    isActive: { type: 'boolean' },
  },
};

const nullableString = { type: ['string', 'null'] } as const;

const menaraAnomalySchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    nip: { type: 'string' },
    namaLengkap: { type: 'string' },
    unitKerja: nullableString,
    status: { type: 'string' },
    nomorHp: nullableString,
    reason: { type: 'string', enum: ['missingPhone', 'phoneConflict'] },
    conflictUserPhone: nullableString,
    conflictMenaraPegawaiId: nullableString,
  },
  additionalProperties: false,
} as const;

const menaraAnomaliesResponseSchema = {
  type: 'object',
  properties: {
    anomalies: { type: 'array', items: menaraAnomalySchema },
    counts: {
      type: 'object',
      properties: {
        missingPhone: { type: 'integer', minimum: 0 },
        phoneConflict: { type: 'integer', minimum: 0 },
      },
      required: ['missingPhone', 'phoneConflict'],
      additionalProperties: false,
    },
  },
  required: ['anomalies', 'counts'],
  additionalProperties: false,
} as const;

const menaraPendingInviteCountResponseSchema = {
  type: 'object',
  properties: {
    count: { type: 'integer', minimum: 0 },
  },
  required: ['count'],
  additionalProperties: false,
} as const;

async function findUserByParam(rawParam: string): Promise<UserRow | null> {
  const decoded = decodeURIComponent(rawParam);
  const normalized = normalizePhone(decoded);
  if (normalized) {
    const found = await db.getUser(normalized);
    if (found) return found;
  }
  return db.getUser(decoded);
}

// No maxLength: `csv_too_large` already owns the >65536 case in the handler.
const BulkUsersBody = {
  type: 'object',
  properties: {
    csv: { type: 'string' },
  },
};

const BULK_USER_ACTIONS = ['activate', 'deactivate', 'invite', 'delete'] as const;
type BulkUserAction = (typeof BULK_USER_ACTIONS)[number];
type BulkSkipReason =
  | 'not_found'
  | 'admin'
  | 'already_in_state'
  | 'user_inactive'
  | 'already_verified'
  | 'menara_linked';

const BulkActionBody = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'phones'],
  properties: {
    action: { type: 'string', enum: [...BULK_USER_ACTIONS] },
    phones: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
      items: { type: 'string', minLength: 1 },
    },
  },
};

type BulkActionHandler = {
  auditAction: string;
  skip: (user: UserRow) => BulkSkipReason | null;
  apply: (user: UserRow) => Promise<void>;
};

const bulkActionHandlers: Record<BulkUserAction, BulkActionHandler> = {
  activate: {
    auditAction: 'user_patch',
    skip: (user) => (user.isActive ? 'already_in_state' : null),
    apply: (user) => db.updateUserSetting(user.phone, 'isActive', true),
  },
  deactivate: {
    auditAction: 'user_patch',
    skip: (user) => {
      if (user.role === 'admin') return 'admin';
      if (!user.isActive) return 'already_in_state';
      return null;
    },
    apply: (user) => db.updateUserSetting(user.phone, 'isActive', false),
  },
  invite: {
    auditAction: 'user_activation_invite',
    skip: (user) => {
      if (!user.isActive) return 'user_inactive';
      if (user.contactTrust === 'verified') return 'already_verified';
      return null;
    },
    apply: (user) => enqueueActivationInvite({ phone: user.phone, name: user.name }),
  },
  delete: {
    auditAction: 'user_delete',
    skip: (user) => {
      if (user.menaraPegawaiId) return 'menara_linked';
      if (user.role === 'admin') return 'admin';
      return null;
    },
    apply: async (user) => {
      await db.removeUser(user.phone);
    },
  },
};

function uniqueNormalizedPhones(rawPhones: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawPhones) {
    const key = normalizePhone(raw) || raw;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export async function registerUsersRoutes(app: FastifyInstance): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/users', { schema: { response: { 200: { type: 'object', properties: { users: { type: 'array', items: userResponseSchema } }, additionalProperties: false } } } }, async (req, reply) => {
        const q = req.query as {
          q?: string;
          trust?: string;
          take?: string;
          skip?: string;
          menara?: string;
          active?: string;
        };
        const take = Math.min(
          200,
          Math.max(1, Number.parseInt(q.take ?? '50', 10) || 50),
        );
        const skip = Math.max(0, Number.parseInt(q.skip ?? '0', 10) || 0);
        const trust: ContactTrust | undefined =
          q.trust === 'cold' || q.trust === 'verified' ? q.trust : undefined;
        const menara = q.menara === 'linked' ? 'linked' : undefined;
        const active = q.active === 'true' ? true : undefined;
        const users = await db.listUsersSearchWeb(q.q, take, skip, trust, menara, active);
        reply.send({ users: users.map(mapUserOut) });
      });

      scope.get(
        '/users/menara-pending-invite-count',
        { schema: { response: { 200: menaraPendingInviteCountResponseSchema } } },
        async (_req, reply) => {
          const count = await db.countMenaraPendingInviteWeb();
          reply.send({ count });
        },
      );

      scope.get(
        '/users/menara-anomalies',
        { schema: { response: { 200: menaraAnomaliesResponseSchema } } },
        async (req, reply) => {
          const q = req.query as { reason?: string };
          const filterReason =
            q.reason === 'missingPhone' || q.reason === 'phoneConflict'
              ? q.reason
              : undefined;
          const result = await listMenaraAnomalies(filterReason);
          reply.send(result);
        },
      );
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
          const normalizedPhone = normalizePhone(body.phone);
          if (!normalizedPhone) {
            reply.code(400).send({ error: 'invalid_phone' });
            return;
          }
          if (body.role !== undefined && r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          const existing = await db.getUser(normalizedPhone);
          if (existing?.menaraPegawaiId && existing.name !== body.name) {
            reply.code(409).send({ error: 'menara_managed_field', fields: ['name'] });
            return;
          }
          if (body.role !== undefined) await db.upsertUser(normalizedPhone, body.name, body.role);
          else await db.upsertUserKeepRole(normalizedPhone, body.name);
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'user_upsert',
            targetType: 'user',
            targetId: normalizedPhone,
            metadata: {},
          });
          reply.send({ ok: true, phone: normalizedPhone });
        },
      );

      scope.patch(
        '/users/:phone',
        { schema: { body: PatchUserBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          const rawPhone = (req.params as { phone: string }).phone;
          const body = req.body as Partial<UserRow> & {
            phone?: string;
            name?: string;
            role?: Role;
          };
          const existing = await findUserByParam(rawPhone);
          if (!existing) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          const phone = existing.phone;
          if (body.role !== undefined && r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          if (existing.menaraPegawaiId) {
            const lockedFields: string[] = [];
            if (body.name !== undefined && body.name !== existing.name) {
              lockedFields.push('name');
            }
            if (body.phone !== undefined) {
              const normalizedBodyPhone = normalizePhone(body.phone) ?? body.phone;
              if (normalizedBodyPhone !== existing.phone) {
                lockedFields.push('phone');
              }
            }
            if (lockedFields.length > 0) {
              reply.code(409).send({ error: 'menara_managed_field', fields: lockedFields });
              return;
            }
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
        const rawPhone = (req.params as { phone: string }).phone;
        const existing = await findUserByParam(rawPhone);
        if (!existing) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        if (existing.menaraPegawaiId) {
          reply.code(409).send({ error: 'menara_user_delete_forbidden' });
          return;
        }
        const deleted = await db.removeUser(existing.phone);
        if (!deleted) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        await db.writeAdminAudit({
          actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
          actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
          action: 'user_delete',
          targetType: 'user',
          targetId: existing.phone,
          metadata: {},
        });
        reply.send({ ok: true });
      });

      scope.post(
        '/users/bulk-action',
        { schema: { body: BulkActionBody } },
        async (req, reply) => {
          const r = req as WebRequest;
          if (r.webAuth?.kind !== 'admin') {
            reply.code(403).send({ error: 'forbidden' });
            return;
          }
          const body = req.body as { action: BulkUserAction; phones: string[] };
          const handler = bulkActionHandlers[body.action];
          const lookupPhones = uniqueNormalizedPhones(body.phones);
          const found = await db.listUsersByPhones(lookupPhones);
          const byPhone = new Map(found.map((user) => [user.phone, user]));
          const succeeded: string[] = [];
          const skipped: Array<{ phone: string; reason: BulkSkipReason }> = [];

          for (const phone of lookupPhones) {
            const existing = byPhone.get(phone) ?? (await findUserByParam(phone));
            if (!existing) {
              skipped.push({ phone, reason: 'not_found' });
              continue;
            }
            const skipReason = handler.skip(existing);
            if (skipReason) {
              skipped.push({ phone: existing.phone, reason: skipReason });
              continue;
            }
            await handler.apply(existing);
            await db.writeAdminAudit({
              actorAdminId: r.webAuth.adminId,
              actorApiKeyId: null,
              action: handler.auditAction,
              targetType: 'user',
              targetId: existing.phone,
              metadata: { bulk: true, action: body.action },
            });
            succeeded.push(existing.phone);
          }

          reply.send({ succeeded, skipped });
        },
      );

      scope.post('/users/:phone/activation-invite', async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind !== 'admin') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        const rawPhone = (req.params as { phone: string }).phone;
        const existing = await findUserByParam(rawPhone);
        if (!existing) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        if (!existing.isActive) {
          reply.code(400).send({ error: 'user_inactive' });
          return;
        }
        if (existing.contactTrust === 'verified') {
          reply.code(409).send({ error: 'already_verified' });
          return;
        }
        await enqueueActivationInvite({
          phone: existing.phone,
          name: existing.name,
        });
        await db.writeAdminAudit({
          actorAdminId: r.webAuth.adminId,
          actorApiKeyId: null,
          action: 'user_activation_invite',
          targetType: 'user',
          targetId: existing.phone,
          metadata: {},
        });
        reply.send({ ok: true, queued: true, phone: existing.phone });
      });

      scope.post('/menara/sync', async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind !== 'admin') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        if (!isMenaraSyncConfigured()) {
          reply.code(400).send({ error: 'menara_not_configured' });
          return;
        }
        const body = (req.body ?? {}) as { mode?: 'incremental' | 'snapshot' };
        let summary;
        try {
          if (body.mode === 'snapshot') {
            summary = await runMenaraSnapshot({ dryRun: false });
          } else {
            try {
              summary = await runMenaraIncremental();
            } catch (err) {
              if (err instanceof MenaraSyncError && err.code === 'INITIAL_SNAPSHOT_REQUIRED') {
                summary = await runMenaraSnapshot({ dryRun: false });
              } else {
                throw err;
              }
            }
          }
        } catch (err) {
          if (err instanceof MenaraSyncError) {
            reply.code(502).send({ error: 'menara_sync_failed', code: err.code });
            return;
          }
          throw err;
        }
        await db.writeAdminAudit({
          actorAdminId: r.webAuth.adminId,
          actorApiKeyId: null,
          action: 'menara_sync',
          targetType: 'menara',
          targetId: null,
          metadata: {
            mode: summary.mode,
            roster: summary.roster,
            counts: summary.counts,
          } as never,
        });
        reply.send({ ok: true, summary });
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
