import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import type {
  ReminderAckMode,
  ReminderDefinition,
  ReminderFollowupStrategy,
  ReminderScheduleType,
} from '../../db/types';
import { getCurrentDate } from '../../config/time';
import { dispatchInitial, stopFollowups } from '../../modules/reminder-delivery';
import {
  isValidMonthlyDayRule,
  isValidOnceDate,
} from '../../services/reminder-schedule.service';
import { mapReminderOut, normalizeTarget } from '../mappers';
import { reminderResponseSchema, reminderParticipantsResponseSchema } from '../response-schemas';
import { requireReadHook, requireWriteHook, type WebRequest } from '../legacy-auth';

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
    scheduleType: { type: 'string', enum: ['once', 'weekly', 'monthly'] },
    onceDate: { type: ['string', 'null'] },
    monthlyDayRule: { type: ['string', 'null'] },
    days: DAYS_SCHEMA,
    messageTemplate: { type: 'string' },
    followupTemplate: { type: ['string', 'null'] },
    confirmedTemplate: { type: ['string', 'null'] },
    ackMode: { type: ['string', 'null'], enum: ['any_reply', 'keyword', 'none', null] },
    ackKeywords: { type: ['array', 'null'], items: { type: 'string' } },
    followupStrategy: { type: ['string', 'null'], enum: ['none', 'periodic', 'progressive', null] },
    followupIntervalMinutes: { type: ['integer', 'null'], minimum: 1, maximum: 1440 },
    followupIntervals: { type: ['array', 'null'], items: { type: 'integer', minimum: 1, maximum: 1440 } },
    target: { type: 'string', enum: ['all_active', 'custom'] },
    maxFollowups: { type: 'integer', minimum: 0, maximum: 100 },
    respectHolidays: { type: 'boolean' },
    respectWorkingDays: { type: 'boolean' },
    respectMute: { type: 'boolean' },
    isActive: { type: 'boolean' },
  },
};

function validateReminderConfig(rem: ReminderDefinition): string | null {
  const scheduleType: ReminderScheduleType = rem.scheduleType ?? 'weekly';
  if (scheduleType === 'once') {
    if (!isValidOnceDate(rem.onceDate)) return 'invalid_once_date';
  } else if (scheduleType === 'monthly') {
    if (!isValidMonthlyDayRule(rem.monthlyDayRule)) return 'invalid_monthly_day_rule';
  } else {
    try {
      const parsed = JSON.parse(rem.days) as unknown;
      if (!Array.isArray(parsed) || parsed.length === 0) return 'invalid_days';
    } catch {
      return 'invalid_days';
    }
  }

  if (rem.ackMode === 'keyword' && rem.ackKeywords !== null && rem.ackKeywords !== undefined) {
    const cleaned = rem.ackKeywords.map((k) => k.trim()).filter(Boolean);
    if (cleaned.length === 0) return 'invalid_ack_keywords';
  }

  if (
    rem.followupStrategy === 'progressive'
    && rem.followupIntervals !== null
    && rem.followupIntervals !== undefined
    && rem.followupIntervals.length === 0
  ) {
    return 'invalid_followup_intervals';
  }

  return null;
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeKeywords(value: string[] | null | undefined): string[] | null {
  if (value === null || value === undefined) return null;
  return value.map((k) => k.trim()).filter(Boolean);
}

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
          .filter((d) => d.scope !== 'personal' && d.target === 'custom')
          .map((d) => d.id);
        const personalDefs = defs.filter((d) => d.scope === 'personal');
        const ownerPhones = [...new Set(personalDefs.map((d) => d.ownerPhone).filter((p): p is string => Boolean(p)))];
        const personalIds = personalDefs.map((d) => d.id);
        const [counts, owners, healthById] = await Promise.all([
          db.countReminderParticipantsForIds(customIds),
          ownerPhones.length > 0 ? db.listUsersByPhones(ownerPhones) : Promise.resolve([]),
          personalIds.length > 0 ? db.getDeliveryHealthByReminderIds(personalIds) : Promise.resolve(new Map()),
        ]);
        const ownerNameByPhone = new Map(owners.map((u) => [u.phone, u.name]));
        const out = defs.map((d) => ({
          ...mapReminderOut(d, {
            ownerName: d.scope === 'personal' && d.ownerPhone ? (ownerNameByPhone.get(d.ownerPhone) ?? null) : null,
            deliverySummary: d.scope === 'personal' ? healthById.get(d.id) : undefined,
          }),
          participantCount:
            d.scope !== 'personal' && d.target === 'custom' ? (counts.get(d.id) ?? 0) : undefined,
        }));
        reply.send({ reminders: out });
      });

      scope.get('/reminders/:id', { schema: { response: { 200: { type: 'object', properties: { reminder: reminderResponseSchema, participants: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }, 404: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const { id } = req.params as { id: string };
        const d = await db.getReminderDefinitionById(id);
        if (!d) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        const isPersonal = d.scope === 'personal';
        const [participants, owner, healthMap] = await Promise.all([
          !isPersonal && d.target === 'custom' ? db.listReminderParticipantPhones(id) : Promise.resolve([]),
          isPersonal && d.ownerPhone ? db.getUser(d.ownerPhone) : Promise.resolve(null),
          isPersonal ? db.getDeliveryHealthByReminderIds([id]) : Promise.resolve(new Map()),
        ]);
        reply.send({
          reminder: mapReminderOut(d, {
            ownerName: isPersonal ? (owner?.name ?? null) : null,
            deliverySummary: isPersonal ? healthMap.get(id) : undefined,
          }),
          participants,
        });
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
            days?: string | number[];
          };
          const scheduleType: ReminderScheduleType = body?.scheduleType ?? 'weekly';
          if (
            !body?.id ||
            !body.title ||
            !body.time ||
            !body.messageTemplate ||
            (scheduleType === 'weekly' && !body.days)
          ) {
            reply.code(400).send({ error: 'missing_fields' });
            return;
          }
          const existing = await db.getReminderDefinitionById(body.id);
          if (existing?.scope === 'personal') {
            reply.code(403).send({ error: 'personal_reminder_readonly' });
            return;
          }
          const target = normalizeTarget(body.target) ?? 'all_active';
          const daysStr =
            body.days != null
              ? typeof body.days === 'string'
                ? body.days
                : JSON.stringify(body.days)
              : JSON.stringify([1, 2, 3, 4, 5]);
          const ackKeywords = normalizeKeywords(body.ackKeywords);
          const rem: ReminderDefinition = {
            id: body.id,
            scope: 'organization',
            title: body.title,
            time: body.time,
            scheduleType,
            onceDate: scheduleType === 'once' ? (body.onceDate ?? null) : null,
            monthlyDayRule: scheduleType === 'monthly' ? (body.monthlyDayRule ?? null) : null,
            days: daysStr,
            messageTemplate: body.messageTemplate,
            followupTemplate: normalizeOptionalString(body.followupTemplate),
            confirmedTemplate: normalizeOptionalString(body.confirmedTemplate),
            ackMode: (body.ackMode ?? null) as ReminderAckMode | null,
            ackKeywords,
            followupStrategy: (body.followupStrategy ?? null) as ReminderFollowupStrategy | null,
            followupIntervalMinutes: body.followupIntervalMinutes ?? null,
            followupIntervals: body.followupIntervals ?? null,
            target,
            maxFollowups: body.maxFollowups ?? 1,
            respectHolidays: body.respectHolidays ?? true,
            respectWorkingDays: body.respectWorkingDays ?? true,
            respectMute: body.respectMute ?? true,
            isActive: body.isActive !== false,
          };
          const validationError = validateReminderConfig(rem);
          if (validationError) {
            reply.code(400).send({ error: validationError });
            return;
          }
          const revived = await db.upsertReminderDefinition(rem);
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'reminder_upsert',
            targetType: 'reminder',
            targetId: rem.id,
            metadata: revived ? { revived: true } : {},
          });
          reply.send({ ok: true, id: rem.id, revived });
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
          if (existing.scope === 'personal') {
            reply.code(403).send({ error: 'personal_reminder_readonly' });
            return;
          }
          const body = req.body as Partial<ReminderDefinition> & {
            days?: string | number[];
          };
          const nextTarget = normalizeTarget(body.target) ?? existing.target;
          const nextScheduleType: ReminderScheduleType =
            body.scheduleType ?? existing.scheduleType ?? 'weekly';
          const merged: ReminderDefinition = {
            ...existing,
            title: body.title ?? existing.title,
            time: body.time ?? existing.time,
            scheduleType: nextScheduleType,
            onceDate:
              body.onceDate !== undefined
                ? body.onceDate
                : nextScheduleType === 'once'
                  ? existing.onceDate ?? null
                  : null,
            monthlyDayRule:
              body.monthlyDayRule !== undefined
                ? body.monthlyDayRule
                : nextScheduleType === 'monthly'
                  ? existing.monthlyDayRule ?? null
                  : null,
            days:
              body.days != null
                ? typeof body.days === 'string'
                  ? body.days
                  : JSON.stringify(body.days)
                : existing.days,
            messageTemplate: body.messageTemplate ?? existing.messageTemplate,
            followupTemplate:
              body.followupTemplate !== undefined
                ? normalizeOptionalString(body.followupTemplate)
                : existing.followupTemplate ?? null,
            confirmedTemplate:
              body.confirmedTemplate !== undefined
                ? normalizeOptionalString(body.confirmedTemplate)
                : existing.confirmedTemplate ?? null,
            ackMode:
              body.ackMode !== undefined
                ? (body.ackMode as ReminderAckMode | null)
                : existing.ackMode ?? null,
            ackKeywords:
              body.ackKeywords !== undefined
                ? normalizeKeywords(body.ackKeywords)
                : existing.ackKeywords ?? null,
            followupStrategy:
              body.followupStrategy !== undefined
                ? (body.followupStrategy as ReminderFollowupStrategy | null)
                : existing.followupStrategy ?? null,
            followupIntervalMinutes:
              body.followupIntervalMinutes !== undefined
                ? body.followupIntervalMinutes
                : existing.followupIntervalMinutes ?? null,
            followupIntervals:
              body.followupIntervals !== undefined
                ? body.followupIntervals
                : existing.followupIntervals ?? null,
            target: nextTarget,
            maxFollowups: body.maxFollowups ?? existing.maxFollowups,
            respectHolidays: body.respectHolidays ?? existing.respectHolidays ?? true,
            respectWorkingDays: body.respectWorkingDays ?? existing.respectWorkingDays ?? true,
            respectMute: body.respectMute ?? existing.respectMute ?? true,
            isActive: body.isActive ?? existing.isActive,
          };
          const validationError = validateReminderConfig(merged);
          if (validationError) {
            reply.code(400).send({ error: validationError });
            return;
          }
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
        const existing = await db.getReminderDefinitionById(id);
        if (!existing) {
          reply.code(404).send({ error: 'not_found' });
          return;
        }
        if (existing.scope === 'personal') {
          reply.code(403).send({ error: 'personal_reminder_readonly' });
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
          const ok = await db.softDeleteReminderDefinition(id);
          if (!ok) {
            reply.code(404).send({ error: 'not_found' });
            return;
          }
          await stopFollowups('reminder_deleted', { reminderId: id });
          await db.writeAdminAudit({
            actorAdminId:
              r.webAuth?.kind === 'admin' ? r.webAuth.adminId : null,
            actorApiKeyId:
              r.webAuth?.kind === 'apiKey' ? r.webAuth.keyId : null,
            action: 'reminder_soft_delete',
            targetType: 'reminder',
            targetId: id,
            metadata: { deliveryCount, mode: 'deletedAt' },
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
          if (reminder.scope === 'personal') {
            reply.code(403).send({ error: 'personal_reminder_readonly' });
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
        if (reminder.scope === 'personal') {
          reply.code(403).send({ error: 'personal_reminder_readonly' });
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
          if (def.scope === 'personal') {
            reply.code(403).send({ error: 'personal_reminder_readonly' });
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
