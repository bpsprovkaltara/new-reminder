import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import type { ReminderDefinition } from '../../db/types';
import { getCurrentDate } from '../../config/time';
import { dispatchInitial } from '../../modules/reminder-delivery';
import { mapReminderOut, normalizeTarget } from '../mappers';
import { reminderResponseSchema, reminderParticipantsResponseSchema } from '../response-schemas';
import { requireReadHook, requireWriteHook, type WebRequest } from '../auth';

// HH:MM, zero-padded, matched verbatim against scheduler.ts's formatMinuteLabel()
// output (00:00-23:59) — rejects "24:00" and "9:5".
const TIME_PATTERN = '^([01]\\d|2[0-3]):[0-5]\\d$';

// Handler accepts `days` as either a JSON array or a pre-stringified JSON string
// (`typeof body.days === 'string' ? body.days : JSON.stringify(body.days)`), so the
// schema must allow both shapes rather than narrowing to one. The string branch
// requires a `[...]`-shaped value (not full JSON parsing, still allows any content
// inside) rather than a bare `type: 'string'` — Fastify/AJV's default `coerceTypes`
// otherwise coerces a single-element array like `[7]` down to the scalar `7` and
// then to the string `"7"`, which would quietly satisfy an unconstrained string
// branch and skip the 0-6 range check entirely.
const DAYS_SCHEMA = {
  anyOf: [
    { type: 'string', pattern: '^\\[.*\\]$' },
    { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
  ],
};

// Shared by create + patch. No `required` here on purpose: id/title/time/days/
// message_template already get their own `missing_fields` from the handler —
// promoting them to schema `required` would change that response to
// `validation_error` and break the documented public contract (docs/api.md).
const ReminderBodySchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    time: { type: 'string', pattern: TIME_PATTERN },
    days: DAYS_SCHEMA,
    messageTemplate: { type: 'string' },
    target: { type: 'string', enum: ['all_active', 'team', 'custom'] },
    teamId: { type: ['string', 'null'] },
    maxFollowups: { type: 'integer', minimum: 0, maximum: 100 },
    isActive: { type: 'boolean' },
  },
};

// `phones` items are validated as strings when the value IS an array; if the
// caller sends something other than an array, `items` is a no-op and the
// handler's own `phones_required`/`.length` check still owns that response —
// deliberately not declaring `type: 'array'` here to avoid duplicating it.
const PhonesItemsSchema = {
  type: 'object',
  properties: {
    phones: { items: { type: 'string' } },
  },
};

const TestBodySchema = {
  type: 'object',
  properties: {
    phone: { type: 'string' },
  },
};

export async function registerRemindersRoutes(
  app: FastifyInstance,
): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/reminders', { schema: { response: { 200: { type: 'object', properties: { reminders: { type: 'array', items: reminderResponseSchema } }, additionalProperties: false } } } }, async (_req, reply) => {
        const defs = await db.listReminderDefinitions(true);
        const customIds = defs
          .filter((d) => d.target === 'custom')
          .map((d) => d.id);
        const counts = await db.countReminderParticipantsForIds(customIds);
        const out = defs.map((d) => ({
          ...mapReminderOut(d),
          participantCount:
            d.target === 'custom' ? (counts.get(d.id) ?? 0) : undefined,
        }));
        reply.send({ reminders: out });
      });

      scope.get('/reminders/:id', { schema: { response: { 200: { type: 'object', properties: { reminder: reminderResponseSchema, participants: { type: 'array', items: { type: 'string' } }, team: { type: ['object', 'null'] } }, additionalProperties: false }, 404: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const { id } = req.params as { id: string };
        const d = await db.getReminderDefinitionById(id);
        if (!d) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        const participants =
          d.target === 'custom'
            ? await db.listReminderParticipantPhones(id)
            : [];
        const team =
          d.target === 'team' && d.teamId ? await db.getTeam(d.teamId) : null;
        reply.send({ reminder: mapReminderOut(d), participants, team });
      });

      scope.get('/reminders/:id/participants', { schema: { response: { 200: reminderParticipantsResponseSchema, 404: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const { id } = req.params as { id: string };
        const reminder = await db.getReminderDefinitionById(id);
        if (!reminder) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        reply.send({ phones: await db.listReminderParticipantPhones(id) });
      });
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.post(
        '/reminders',
        { schema: { body: ReminderBodySchema } },
        async (req, reply) => {
          const r = req as WebRequest;
          const body = req.body as Partial<ReminderDefinition> & {
            id?: string;
            teamId?: string | null;
          };
          if (
            !body?.id ||
            !body.title ||
            !body.time ||
            !body.days ||
             !body.messageTemplate
          ) {
            reply.code(400).send({ error: 'missing_fields' });
            return;
          }
          const target = normalizeTarget(body.target) ?? 'all_active';
          const teamId = body.teamId ?? null;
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
            days:
              typeof body.days === 'string'
                ? body.days
                : JSON.stringify(body.days),
            messageTemplate: body.messageTemplate,
            target,
            teamId: target === 'team' ? teamId : null,
            maxFollowups: body.maxFollowups ?? 1,
            isActive: body.isActive !== false,
          };
          await db.upsertReminderDefinition(rem);
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'reminder_upsert',
            targetType: 'reminder',
            targetId: rem.id,
            metadata: {},
          });
          reply.send({ ok: true, id: rem.id });
        },
      );

      scope.patch(
        '/reminders/:id',
        { schema: { body: ReminderBodySchema } },
        async (req, reply) => {
          const r = req as WebRequest;
          const { id } = req.params as { id: string };
          const existing = await db.getReminderDefinitionById(id);
          if (!existing) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          const body = req.body as Partial<ReminderDefinition> & {
            teamId?: string | null;
          };
          const nextTarget = normalizeTarget(body.target) ?? existing.target;
          const nextTeamIdRaw =
            body.teamId !== undefined ? body.teamId : (existing.teamId ?? null);
          const nextTeamId =
            nextTarget === 'team' ? (nextTeamIdRaw ?? null) : null;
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
            days:
              body.days != null
                ? typeof body.days === 'string'
                  ? body.days
                  : JSON.stringify(body.days)
                : existing.days,
            messageTemplate: body.messageTemplate ?? existing.messageTemplate,
            target: nextTarget,
            teamId: nextTeamId,
            maxFollowups: body.maxFollowups ?? existing.maxFollowups,
            isActive: body.isActive ?? existing.isActive,
          };
          await db.upsertReminderDefinition(merged);
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'reminder_patch',
            targetType: 'reminder',
            targetId: id,
            metadata: {},
          });
          reply.send({ ok: true });
        },
      );

      scope.patch('/reminders/:id/active', async (req, reply) => {
        const r = req as WebRequest;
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

      scope.delete('/reminders/:id', async (req, reply) => {
        const r = req as WebRequest;
        const { id } = req.params as { id: string };
        const existing = await db.getReminderDefinitionById(id);
        if (!existing) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        const deliveryCount = await db.countDeliveriesForReminder(id);
        if (deliveryCount > 0) {
          // Soft-delete: reminders with history cannot be hard-deleted (spec MVP).
          const ok = await db.setReminderDefinitionActive(id, false);
          if (!ok) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'reminder_soft_delete',
            targetType: 'reminder',
            targetId: id,
            metadata: { deliveryCount, mode: 'deactivate' },
          });
          reply.send({ ok: true, softDeleted: true, deliveryCount });
          return;
        }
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
        reply.send({ ok: true, softDeleted: false });
      });

      scope.post(
        '/reminders/:id/participants',
        { schema: { body: PhonesItemsSchema } },
        async (req, reply) => {
          const r = req as WebRequest;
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
          const adminId =
            r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null;
          // Validate every phone before writing so an unknown one leaves no partial set.
          for (const phone of body.phones) {
            const u = await db.getUser(phone);
            if (!u) {
              reply.code(400).send({ error: 'unknown_user', phone });
              return;
            }
          }
          for (const phone of body.phones) {
            await db.addReminderParticipant(id, phone, adminId);
          }
          await db.writeAdminAudit({
            actorAdminId: adminId,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'participants_add',
            targetType: 'reminder',
            targetId: id,
            metadata: { count: body.phones.length },
          });
          reply.send({ ok: true });
        },
      );

      scope.delete('/reminders/:id/participants/:phone', async (req, reply) => {
        const r = req as WebRequest;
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

      scope.post(
        '/reminders/:id/test',
        { schema: { body: TestBodySchema } },
        async (req, reply) => {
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
          const deliveryId = await dispatchInitial({
            mode: 'adhoc',
            phone: targetPhone,
            reminderId: id,
            name: u.name,
            maxFollowups: def.maxFollowups ?? u.maxFollowups ?? 1,
            date: getCurrentDate(),
          });
          if (!deliveryId) {
            reply.code(503).send({ error: 'dispatch_failed' });
            return;
          }
          const r = req as WebRequest;
          await db.writeAdminAudit({
            actorAdminId: r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId: r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'reminder_test',
            targetType: 'reminder',
            targetId: id,
            metadata: { phone: targetPhone, deliveryId },
          });
          reply.send({ ok: true, deliveryId });
        },
      );
    },
    { prefix: '/api/v1' },
  );
}
